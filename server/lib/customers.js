/*
 * 고객 데이터 가져오기·내보내기
 *  - 보험영업 기반관리(index.html) 백업 JSON
 *  - "고객명단 엑셀 → 표준 고객명단" 정리 결과 (이름/연락처/생년월일/... 열)
 */
'use strict';
const Core = require('../../js/core.js');

const COLUMN_MAP = {
  이름: 'name', 연락처: 'phone', 생년월일: 'birth', 성별: 'gender', 직업: 'job', 유입경로: 'source',
  소개자: 'referrer', 메모: 'memo', 단계: 'stage', 다음연락일: 'nextContact', 계약일: 'contractDate', 태그: 'tags',
};

const digits = s => String(s || '').replace(/\D/g, '');

function keyOf(c) {
  const d = digits(c.phone);
  return d.length >= 9 ? 'p:' + d : 'n:' + String(c.name || '').trim() + '|' + (c.birth || '');
}

function fromRow(row, today) {
  const c = {};
  Object.entries(row).forEach(([k, v]) => {
    const key = COLUMN_MAP[k] || (Object.values(COLUMN_MAP).includes(k) ? k : null);
    if (key && v !== '' && v != null) c[key] = typeof v === 'string' ? v.trim() : v;
  });
  if (c.stage) {
    const st = Core.STAGES.find(s => s.id === c.stage || s.label === c.stage);
    c.stage = st ? st.id : 'prospect';
  }
  if (c.source && !Core.SOURCES.includes(c.source)) { c.memo = [c.memo, '유입: ' + c.source].filter(Boolean).join(' / '); c.source = '기타'; }
  if (c.birth && !Core.parseDate(c.birth)) { c.memo = [c.memo, '생년월일: ' + c.birth].filter(Boolean).join(' / '); delete c.birth; }
  const customer = Core.updateMaxStage(Core.normalizeCustomer(Object.assign({ createdAt: today }, c)));
  // 합칠 때는 행에 실제로 있던 값만 덮어씀 (기본값이 기존 단계 등을 지우지 않게)
  Object.defineProperty(customer, '_provided', { value: Object.keys(c), enumerable: false });
  return customer;
}

/**
 * body: { backup } 또는 { rows } (+ mode: 'merge' | 'replace')
 */
function importCustomers(existing, body, opts) {
  const today = (opts && opts.today) || Core.toISODate(new Date());
  const mode = (opts && opts.mode) || body.mode || 'merge';
  const warnings = [];
  let incoming;
  if (body.backup) {
    const err = Core.validateBackup(body.backup);
    if (err) throw new Error(err);
    incoming = body.backup.customers.map(c => Core.updateMaxStage(Core.normalizeCustomer(c)));
  } else if (Array.isArray(body.rows)) {
    incoming = body.rows.map(r => fromRow(r, today));
  } else {
    throw new Error('가져올 고객 데이터가 없습니다.');
  }
  incoming = incoming.filter(c => {
    if (!c.name) { warnings.push('이름이 없는 행은 건너뛰었습니다.'); return false; }
    return true;
  });

  const base = mode === 'replace' ? [] : existing.slice();
  const index = new Map(base.map((c, i) => [keyOf(c), i]));
  let added = 0, updated = 0;
  incoming.forEach(c => {
    const k = keyOf(c);
    if (index.has(k)) {
      const i = index.get(k);
      const merged = Object.assign({}, base[i]);
      const provided = c._provided ? new Set(c._provided) : null;
      Object.entries(c).forEach(([field, v]) => {
        if (field === 'id' || field === 'createdAt' || field === 'maxStage') return;
        if (provided && !provided.has(field)) return;
        if (v !== '' && v != null && !(Array.isArray(v) && !v.length) && !(typeof v === 'object' && !Array.isArray(v) && !Object.keys(v).length)) merged[field] = v;
      });
      base[i] = Core.updateMaxStage(merged);
      updated++;
    } else {
      index.set(k, base.length);
      base.push(c);
      added++;
    }
  });
  return { customers: base, added, updated, warnings: Array.from(new Set(warnings)) };
}

function toBackup(customers) {
  return Object.assign(Core.emptyState(), { customers, exportedFrom: 'workbench', exportedAt: new Date().toISOString() });
}

module.exports = { importCustomers, toBackup, fromRow, keyOf };
