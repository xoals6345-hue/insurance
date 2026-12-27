/*
 * 보험영업 기반관리 - 핵심 로직 (화면과 분리된 순수 함수)
 * 브라우저에서는 window.Core, Node 테스트에서는 module.exports 로 사용합니다.
 */
(function (root) {
  'use strict';

  // ── 기준 데이터 ─────────────────────────────────────────────
  const STAGES = [
    { id: 'prospect', label: '가망', desc: '명단에 올린 사람' },
    { id: 'contact', label: '접촉', desc: '연락이 닿고 관계 형성 중' },
    { id: 'meeting', label: '상담', desc: '보장 점검 약속·상담 진행' },
    { id: 'proposal', label: '제안', desc: '설계안 제시' },
    { id: 'application', label: '청약', desc: '청약·심사 진행' },
    { id: 'contract', label: '계약', desc: '계약 성립, 사후관리' },
    { id: 'hold', label: '보류', desc: '지금은 아님, 다시 연락할 사람' },
  ];

  const SOURCES = ['지인', '소개', '병원', '개척', '블로그', 'SNS', '카톡채널', '온라인', 'DB', '기존고객', '기타'];
  // 온라인으로 들어온 문의 (24시간 안에 첫 연락할 대상)
  const ONLINE_SOURCES = ['블로그', 'SNS', '카톡채널', '온라인'];

  // 상담 니즈: 고객 태그에 이 이름을 넣으면 나이대·성별 표에 집계됩니다.
  const NEEDS = ['보장 점검', '보험료 조정', '미청구 보험금', '청구 도움', '새 보험'];

  const ACTIVITY_TYPES = [
    { id: 'call', label: '전화·문자' },
    { id: 'meet', label: '만남' },
    { id: 'consult', label: '보장상담' },
    { id: 'proposal', label: '설계제안' },
    { id: 'contract', label: '계약' },
    { id: 'referral', label: '소개받음' },
    { id: 'ask', label: '소개요청' },
    { id: 'claim', label: '청구지원' },
    { id: 'care', label: '사후관리' },
  ];

  // 월 활동 목표 기본값 (설정에서 수정)
  const DEFAULT_GOALS = {
    call: 120, meet: 40, consult: 20, proposal: 12, contract: 6, referral: 10, ask: 20, claim: 4, care: 20,
  };

  // 보장점검 담보 (금액 단위: 만원, bool = 가입 여부)
  // 권장값은 출발점일 뿐이며 고객 소득·부양가족·기존 보장에 맞춰 설정에서 조정합니다.
  const COVERAGE_ITEMS = [
    { id: 'cancer', label: '일반암 진단비', type: 'amount', rec: 3000 },
    { id: 'brain', label: '뇌혈관질환 진단비', type: 'amount', rec: 1000 },
    { id: 'heart', label: '허혈성심장질환 진단비', type: 'amount', rec: 1000 },
    { id: 'death', label: '사망보장(일반·질병)', type: 'amount', rec: 5000 },
    { id: 'disability', label: '후유장해(질병·상해)', type: 'amount', rec: 3000 },
    { id: 'diseaseSurgery', label: '질병 수술비(1회)', type: 'amount', rec: 100 },
    { id: 'injurySurgery', label: '상해 수술비(1회)', type: 'amount', rec: 100 },
    { id: 'hospital', label: '입원일당(1일)', type: 'amount', rec: 3 },
    { id: 'care', label: '간병·치매', type: 'amount', rec: 1000 },
    { id: 'medical', label: '실손의료비', type: 'bool', rec: 1 },
    { id: 'driver', label: '운전자보험(벌금·합의금)', type: 'bool', rec: 1 },
    { id: 'liability', label: '일상생활배상책임', type: 'bool', rec: 1 },
  ];

  // ── 날짜 유틸 (로컬 날짜 기준 YYYY-MM-DD) ─────────────────────
  function pad(n) { return String(n).padStart(2, '0'); }

  function toISODate(d) {
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
  }

  function parseDate(s) {
    if (!s || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return null;
    const [y, m, d] = s.split('-').map(Number);
    const date = new Date(y, m - 1, d);
    if (date.getFullYear() !== y || date.getMonth() !== m - 1 || date.getDate() !== d) return null;
    return date;
  }

  function daysBetween(fromISO, toISO) {
    const a = parseDate(fromISO), b = parseDate(toISO);
    if (!a || !b) return null;
    return Math.round((b - a) / 86400000);
  }

  function addDays(iso, n) {
    const d = parseDate(iso);
    if (!d) return null;
    d.setDate(d.getDate() + n);
    return toISODate(d);
  }

  function monthKey(iso) { return iso ? iso.slice(0, 7) : ''; }

  // 만 나이
  function age(birthISO, todayISO) {
    const b = parseDate(birthISO), t = parseDate(todayISO);
    if (!b || !t) return null;
    let a = t.getFullYear() - b.getFullYear();
    if (t.getMonth() < b.getMonth() || (t.getMonth() === b.getMonth() && t.getDate() < b.getDate())) a--;
    return a;
  }

  // 보험나이 (계약일 기준 만 나이에서 6개월 이상 지났으면 +1)
  function insuranceAge(birthISO, todayISO) {
    const b = parseDate(birthISO), t = parseDate(todayISO);
    if (!b || !t) return null;
    let months = (t.getFullYear() - b.getFullYear()) * 12 + (t.getMonth() - b.getMonth());
    if (t.getDate() < b.getDate()) months--;
    if (months < 0) return null;
    return Math.floor(months / 12) + (months % 12 >= 6 ? 1 : 0);
  }

  // 보험나이가 바뀌는 날 (상령일): 생일 + 6개월 기준, 오늘 이후 가장 가까운 날
  function nextInsuranceAgeChange(birthISO, todayISO) {
    const b = parseDate(birthISO), t = parseDate(todayISO);
    if (!b || !t) return null;
    for (let y = t.getFullYear() - 1; y <= t.getFullYear() + 1; y++) {
      const d = new Date(y, b.getMonth() + 6, 1);
      const lastDay = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
      d.setDate(Math.min(b.getDate(), lastDay));
      if (d >= t) return toISODate(d);
    }
    return null;
  }

  // 오늘부터 다음 생일까지 남은 일수 (2/29 생일은 평년엔 2/28)
  function daysUntilBirthday(birthISO, todayISO) {
    const b = parseDate(birthISO), t = parseDate(todayISO);
    if (!b || !t) return null;
    function bdayIn(year) {
      const lastDay = new Date(year, b.getMonth() + 1, 0).getDate();
      return new Date(year, b.getMonth(), Math.min(b.getDate(), lastDay));
    }
    let next = bdayIn(t.getFullYear());
    if (next < t) next = bdayIn(t.getFullYear() + 1);
    return Math.round((next - t) / 86400000);
  }

  // ── 고객 ────────────────────────────────────────────────────
  function uid(prefix) {
    return (prefix || 'id') + '_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  }

  function normalizeCustomer(input) {
    const c = Object.assign({
      id: uid('c'), name: '', phone: '', birth: '', gender: '', job: '', address: '',
      source: '지인', referrer: '', stage: 'prospect', nextContact: '', memo: '',
      coverage: {}, premium: 0, contractDate: '', createdAt: '', tags: [],
    }, input || {});
    c.name = String(c.name).trim();
    c.premium = Number(c.premium) || 0;
    if (!STAGES.some(s => s.id === c.stage)) c.stage = 'prospect';
    if (!Array.isArray(c.tags)) c.tags = String(c.tags || '').split(',').map(s => s.trim()).filter(Boolean);
    return c;
  }

  function validateCustomer(c) {
    const errors = [];
    if (!c.name || !String(c.name).trim()) errors.push('이름을 입력하세요.');
    if (c.birth && !parseDate(c.birth)) errors.push('생년월일 형식이 올바르지 않습니다.');
    if (c.nextContact && !parseDate(c.nextContact)) errors.push('다음 연락일 형식이 올바르지 않습니다.');
    if (c.phone && !/^[0-9+\-\s()]{7,20}$/.test(c.phone)) errors.push('연락처는 숫자와 - 만 입력하세요.');
    return errors;
  }

  function searchCustomers(customers, query, stage) {
    const q = (query || '').trim().toLowerCase();
    return customers.filter(c => {
      if (stage && stage !== 'all' && c.stage !== stage) return false;
      if (!q) return true;
      return [c.name, c.phone, c.job, c.referrer, c.memo, c.source, (c.tags || []).join(' ')]
        .some(v => String(v || '').toLowerCase().includes(q));
    });
  }

  // ── 보장 점검 ───────────────────────────────────────────────
  function coverageGap(coverage, recOverrides) {
    const have = coverage || {};
    const recs = recOverrides || {};
    const rows = COVERAGE_ITEMS.map(item => {
      const rec = recs[item.id] != null && recs[item.id] !== '' ? Number(recs[item.id]) : item.rec;
      const val = Number(have[item.id]) || 0;
      let status;
      if (item.type === 'bool') status = val > 0 ? 'ok' : 'none';
      else if (val <= 0) status = 'none';
      else if (val >= rec) status = 'ok';
      else status = 'short';
      const ratio = item.type === 'bool' ? (val > 0 ? 1 : 0) : (rec > 0 ? Math.min(val / rec, 1) : 1);
      return { id: item.id, label: item.label, type: item.type, have: val, rec, status, ratio, gap: item.type === 'bool' ? 0 : Math.max(rec - val, 0) };
    });
    const score = Math.round(rows.reduce((s, r) => s + r.ratio, 0) / rows.length * 100);
    return {
      rows,
      score,
      okCount: rows.filter(r => r.status === 'ok').length,
      shortCount: rows.filter(r => r.status === 'short').length,
      noneCount: rows.filter(r => r.status === 'none').length,
    };
  }

  function formatManwon(v) {
    v = Number(v) || 0;
    if (v >= 10000) {
      const eok = Math.floor(v / 10000), rest = v % 10000;
      return eok + '억' + (rest ? ' ' + rest.toLocaleString('ko-KR') + '만' : '') + '원';
    }
    return v.toLocaleString('ko-KR') + '만원';
  }

  // ── 활동량 / KPI ────────────────────────────────────────────
  function countActivities(activities, month) {
    const counts = {};
    ACTIVITY_TYPES.forEach(t => { counts[t.id] = 0; });
    activities.forEach(a => {
      if (month && monthKey(a.date) !== month) return;
      if (counts[a.type] != null) counts[a.type]++;
    });
    return counts;
  }

  // 월 목표 대비 진행률 + 오늘까지 기대 진행률(페이스)
  function goalProgress(counts, goals, todayISO) {
    const t = parseDate(todayISO);
    const daysInMonth = t ? new Date(t.getFullYear(), t.getMonth() + 1, 0).getDate() : 30;
    const pace = t ? t.getDate() / daysInMonth : 1;
    return ACTIVITY_TYPES.map(type => {
      const goal = Number(goals[type.id]) || 0;
      const done = counts[type.id] || 0;
      const pct = goal > 0 ? Math.round(done / goal * 100) : 0;
      const expected = Math.round(goal * pace);
      return { id: type.id, label: type.label, goal, done, pct, expected, behind: done < expected };
    });
  }

  // 단계 전환율: 단계별 누적 도달 고객 수 기준
  function funnel(customers) {
    const order = STAGES.filter(s => s.id !== 'hold').map(s => s.id);
    const reached = order.map((id, idx) =>
      customers.filter(c => {
        const i = order.indexOf(c.maxStage || c.stage);
        return i >= idx;
      }).length);
    return order.map((id, idx) => ({
      id,
      label: STAGES.find(s => s.id === id).label,
      current: customers.filter(c => c.stage === id).length,
      reached: reached[idx],
      rate: idx === 0 ? 100 : (reached[idx - 1] ? Math.round(reached[idx] / reached[idx - 1] * 100) : 0),
    }));
  }

  function stageIndex(id) {
    const order = STAGES.filter(s => s.id !== 'hold').map(s => s.id);
    return order.indexOf(id);
  }

  // 고객이 도달했던 가장 높은 단계를 기록 (보류로 바뀌어도 전환율 계산에 남도록)
  function updateMaxStage(c) {
    const cur = stageIndex(c.stage);
    const prev = stageIndex(c.maxStage);
    if (cur > prev) c.maxStage = c.stage;
    else if (!c.maxStage) c.maxStage = c.stage === 'hold' ? 'prospect' : c.stage;
    return c;
  }

  // ── 오늘 할 일 ──────────────────────────────────────────────
  function todayTasks(customers, todayISO, opts) {
    const o = Object.assign({ birthdayDays: 7, ageChangeDays: 30, anniversaryDays: 14, staleDays: 30 }, opts || {});
    const tasks = [];
    customers.forEach(c => {
      if (ONLINE_SOURCES.includes(c.source) && c.stage === 'prospect' && !c.lastActivity && c.createdAt) {
        const age = daysBetween(c.createdAt, todayISO);
        if (age != null && age >= 0 && age <= 7) {
          tasks.push({ kind: 'newLead', priority: 0, customerId: c.id, name: c.name, days: -1 - age,
            text: age === 0 ? `${c.source} 문의 — 오늘 안에 첫 연락` : `${c.source} 문의 ${age}일째 미연락 — 바로 연락하세요` });
        }
      }
      if (c.nextContact) {
        const d = daysBetween(todayISO, c.nextContact);
        if (d != null && d <= 0) {
          tasks.push({ kind: 'followup', priority: d < 0 ? 0 : 1, customerId: c.id, name: c.name,
            text: d < 0 ? `약속한 연락이 ${-d}일 지났습니다` : '오늘 연락 약속', days: d });
        }
      }
      if (c.birth) {
        const bd = daysUntilBirthday(c.birth, todayISO);
        if (bd != null && bd <= o.birthdayDays) {
          tasks.push({ kind: 'birthday', priority: 2, customerId: c.id, name: c.name,
            text: bd === 0 ? '오늘 생일 — 축하 메시지' : `생일 D-${bd}`, days: bd });
        }
        if (c.stage !== 'contract' && c.stage !== 'hold') {
          const change = nextInsuranceAgeChange(c.birth, todayISO);
          const dd = change ? daysBetween(todayISO, change) : null;
          if (dd != null && dd <= o.ageChangeDays) {
            tasks.push({ kind: 'ageChange', priority: 1, customerId: c.id, name: c.name,
              text: `보험나이 변경(상령일) D-${dd} · ${change} 이전 가입 시 보험료 유리`, days: dd });
          }
        }
      }
      if (c.stage === 'contract' && c.contractDate) {
        const cd = parseDate(c.contractDate), t = parseDate(todayISO);
        if (cd && t) {
          let ann = new Date(t.getFullYear(), cd.getMonth(), cd.getDate());
          if (ann < t) ann = new Date(t.getFullYear() + 1, cd.getMonth(), cd.getDate());
          const ad = Math.round((ann - t) / 86400000);
          const years = ann.getFullYear() - cd.getFullYear();
          if (years >= 1 && ad <= o.anniversaryDays) {
            tasks.push({ kind: 'anniversary', priority: 2, customerId: c.id, name: c.name,
              text: `계약 ${years}주년 D-${ad} — 보장 재점검·소개 요청`, days: ad });
          }
        }
      }
      if (!c.nextContact && c.stage !== 'contract' && c.stage !== 'hold') {
        const last = c.lastActivity || c.createdAt;
        const sd = last ? daysBetween(last, todayISO) : null;
        if (sd != null && sd >= o.staleDays) {
          tasks.push({ kind: 'stale', priority: 3, customerId: c.id, name: c.name,
            text: `${sd}일째 연락 없음 — 다음 연락일을 잡으세요`, days: sd });
        }
      }
    });
    return tasks.sort((a, b) => a.priority - b.priority || a.days - b.days);
  }


  // 나이대·성별 분류. 생년월일·성별이 없으면 '미입력'으로 모읍니다.
  function segments(customers, todayISO) {
    const groups = new Map();
    customers.forEach(c => {
      const a = age(c.birth, todayISO);
      const band = a == null ? '나이 미입력' : a < 30 ? '20대 이하' : a >= 60 ? '60대 이상' : Math.floor(a / 10) * 10 + '대';
      const gender = c.gender || '미입력';
      const key = band + '|' + gender;
      if (!groups.has(key)) groups.set(key, { band, gender, n: 0, needs: {} });
      const g = groups.get(key);
      g.n++;
      NEEDS.filter(x => (c.tags || []).includes(x)).forEach(x => { g.needs[x] = (g.needs[x] || 0) + 1; });
    });
    const order = ['20대 이하', '30대', '40대', '50대', '60대 이상', '나이 미입력'];
    return Array.from(groups.values())
      .sort((x, y) => order.indexOf(x.band) - order.indexOf(y.band) || x.gender.localeCompare(y.gender));
  }

  // ── 고객유치: 목표 역산 ──────────────────────────────────────
  // 각 단계의 "이전 단계 대비 전환율(%)" 시작값. 내 데이터가 쌓이면 그 값을 씁니다.
  const DEFAULT_RATES = { contact: 50, meeting: 40, proposal: 70, contract: 50 };
  const PLAN_STAGES = ['prospect', 'contact', 'meeting', 'proposal', 'contract'];

  // 내 고객 데이터의 전환율. 이전 단계 도달 고객이 minSample 명 미만이면 시작값을 씁니다.
  function ratesFromFunnel(customers, overrides, minSample) {
    const min = minSample == null ? 5 : minSample;
    const f = funnel(customers);
    const rates = {}, origin = {};
    PLAN_STAGES.slice(1).forEach((id, i) => {
      const prev = f[i], cur = f[i + 1];
      const o = overrides && overrides[id];
      if (o != null && o !== '' && Number(o) > 0) { rates[id] = Math.min(100, Number(o)); origin[id] = '직접 입력'; }
      else if (prev.reached >= min && cur.rate > 0) { rates[id] = cur.rate; origin[id] = `내 데이터 (${cur.reached}/${prev.reached}명)`; }
      else { rates[id] = DEFAULT_RATES[id]; origin[id] = '시작값'; }
    });
    return { rates, origin };
  }

  // 월 계약 목표 → 단계별로 필요한 인원 (뒤에서부터 나눠 올라감)
  function reversePlan(target, rates) {
    const t = Math.max(0, Math.round(Number(target) || 0));
    const r = Object.assign({}, DEFAULT_RATES, rates || {});
    const need = { contract: t };
    for (let i = PLAN_STAGES.length - 1; i > 0; i--) {
      const id = PLAN_STAGES[i], prev = PLAN_STAGES[i - 1];
      const rate = Math.max(1, Math.min(100, Number(r[id]) || DEFAULT_RATES[id])) / 100;
      need[prev] = Math.ceil(need[id] / rate - 1e-9);
    }
    return PLAN_STAGES.map(id => ({
      id, label: STAGES.find(s => s.id === id).label,
      month: need[id], week: Math.ceil(need[id] / 4.3 - 1e-9),
      rate: id === 'prospect' ? null : Number(r[id]),
    }));
  }

  // 이번 달 단계별 실제 숫자 (명단 = 이번 달 새로 올린 고객, 나머지 = 활동기록)
  function monthActuals(customers, activities, month) {
    const counts = countActivities(activities, month);
    return {
      prospect: customers.filter(c => monthKey(c.createdAt) === month).length,
      contact: counts.call + counts.meet,
      meeting: counts.consult,
      proposal: counts.proposal,
      // 목표가 '명'이므로 한 고객이 여러 건을 계약해도 1명으로 셉니다.
      contract: new Set(activities.filter(a => a.type === 'contract' && monthKey(a.date) === month)
        .map((a, i) => a.customerId || 'none' + i)).size,
    };
  }

  // ── 고객유치: 소개 엔진 ──────────────────────────────────────
  // 소개를 부탁하기 좋은 순간(계약 직후·청구 도움 직후)인데 아직 요청하지 않은 고객
  function referralCandidates(customers, activities, todayISO, windowDays) {
    const win = windowDays == null ? 30 : windowDays;
    const askedSince = (cid, since) => activities.some(a => a.customerId === cid && a.type === 'ask' && a.date >= since);
    const out = new Map();
    activities.forEach(a => {
      if (a.type !== 'claim' || !a.customerId) return;
      const d = daysBetween(a.date, todayISO);
      if (d == null || d < 0 || d > win || askedSince(a.customerId, a.date)) return;
      const c = customers.find(x => x.id === a.customerId);
      const prev = out.get(a.customerId);
      if (c && (!prev || prev.kind !== 'afterClaim' || prev.since < a.date)) {
        out.set(c.id, { customerId: c.id, name: c.name, kind: 'afterClaim', since: a.date, days: d,
          text: `보험금 청구를 도운 지 ${d}일 — 고객 만족이 가장 큰 때입니다` });
      }
    });
    customers.forEach(c => {
      if (c.stage !== 'contract' || !c.contractDate || out.has(c.id)) return;
      const d = daysBetween(c.contractDate, todayISO);
      if (d == null || d < 0 || d > win || askedSince(c.id, c.contractDate)) return;
      out.set(c.id, { customerId: c.id, name: c.name, kind: 'afterContract', since: c.contractDate, days: d,
        text: `계약 ${d}일째 — 증권 전달·감사 연락 때 소개를 부탁하세요` });
    });
    return [...out.values()].sort((a, b) => (a.kind === b.kind ? 0 : a.kind === 'afterClaim' ? -1 : 1) || a.days - b.days);
  }

  function referralStats(customers, activities, month) {
    const counts = countActivities(activities, month);
    const byRef = new Map();
    customers.forEach(c => {
      const ref = String(c.referrer || '').trim();
      if (!ref) return;
      const r = byRef.get(ref) || { name: ref, referred: 0, contracts: 0, premium: 0 };
      r.referred++;
      if (c.stage === 'contract') { r.contracts++; r.premium += Number(c.premium) || 0; }
      byRef.set(ref, r);
    });
    const newFromReferral = customers.filter(c => monthKey(c.createdAt) === month && (c.source === '소개' || c.referrer)).length;
    return {
      asks: counts.ask, received: counts.referral, claims: counts.claim, newFromReferral,
      yieldPct: counts.ask ? Math.round(counts.referral / counts.ask * 100) : null,
      topReferrers: [...byRef.values()].sort((a, b) => b.contracts - a.contracts || b.referred - a.referred).slice(0, 10),
    };
  }

  // ── 고객유치: 콘텐츠(블로그·SNS) 관리 ────────────────────────
  const CHANNELS = ['네이버 블로그', '인스타그램', '스레드', '유튜브 쇼츠', '카카오톡 채널', '당근', '기타'];
  const CONTENT_STATUS = [
    { id: 'idea', label: '아이디어' },
    { id: 'draft', label: '초안' },
    { id: 'review', label: '심의 요청' },
    { id: 'approved', label: '심의 완료' },
    { id: 'posted', label: '게시' },
  ];

  function normalizeContent(input) {
    const x = Object.assign({ id: uid('k'), date: '', channel: CHANNELS[0], topic: '', target: '', status: 'idea',
      hasContact: true, reviewNo: '', url: '', memo: '' }, input || {});
    x.topic = String(x.topic).trim();
    x.reviewNo = String(x.reviewNo || '').trim();
    x.hasContact = !!x.hasContact;
    if (!CONTENT_STATUS.some(s => s.id === x.status)) x.status = 'idea';
    return x;
  }

  // 게시 전 준법 확인. 연락처·카톡ID·상담 신청 안내가 있으면 업무광고 → 심의필 번호 필요.
  function contentIssues(x) {
    const issues = [];
    if (!x.topic) issues.push('주제를 적어 주세요.');
    const live = x.status === 'approved' || x.status === 'posted';
    if (live && x.hasContact && !x.reviewNo) {
      issues.push('연락처·카톡ID·상담 안내가 들어간 글은 업무광고입니다. 준법감시인(필요 시 협회) 심의를 받고 심의번호를 적은 뒤 게시하세요.');
    }
    if (x.status === 'posted' && x.hasContact && x.reviewNo) {
      issues.push('게시물에 대리점·설계사 이름, "계약 전 상품설명서·약관을 읽어 보세요", 심의필 표시가 들어갔는지 확인하세요.');
    }
    return issues;
  }

  function contentStats(contents, customers, month) {
    const inMonth = contents.filter(x => monthKey(x.date) === month);
    const byStatus = {};
    CONTENT_STATUS.forEach(s => { byStatus[s.id] = inMonth.filter(x => x.status === s.id).length; });
    const online = customers.filter(c => ONLINE_SOURCES.includes(c.source));
    return {
      byStatus,
      blocked: contents.filter(x => contentIssues(x).some(m => /업무광고/.test(m))).length,
      leadsThisMonth: online.filter(c => monthKey(c.createdAt) === month).length,
      leadsTotal: online.length,
      contractsTotal: online.filter(c => c.stage === 'contract').length,
    };
  }

  // ── 백업 / 내보내기 ─────────────────────────────────────────
  function csvEscape(v) {
    const s = v == null ? '' : String(v);
    return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  }

  function customersToCSV(customers) {
    const header = ['이름', '연락처', '생년월일', '성별', '직업', '유입경로', '소개자', '단계', '다음연락일', '월보험료', '계약일', '메모'];
    const stageLabel = id => (STAGES.find(s => s.id === id) || {}).label || id;
    const lines = [header.join(',')];
    customers.forEach(c => {
      lines.push([c.name, c.phone, c.birth, c.gender, c.job, c.source, c.referrer, stageLabel(c.stage),
        c.nextContact, c.premium || '', c.contractDate, c.memo].map(csvEscape).join(','));
    });
    return '﻿' + lines.join('\r\n');
  }

  function validateBackup(data) {
    if (!data || typeof data !== 'object') return '백업 파일 형식이 아닙니다.';
    if (!Array.isArray(data.customers) || !Array.isArray(data.activities)) return '고객·활동 데이터가 없습니다.';
    return null;
  }

  function emptyState() {
    return { version: 1, customers: [], activities: [], goals: Object.assign({}, DEFAULT_GOALS), coverageRec: {}, profile: { name: '' },
      contents: [], growth: { target: 10, rates: {} } };
  }

  const Core = {
    STAGES, SOURCES, ACTIVITY_TYPES, DEFAULT_GOALS, COVERAGE_ITEMS,
    toISODate, parseDate, daysBetween, addDays, monthKey, age, insuranceAge, nextInsuranceAgeChange, daysUntilBirthday,
    uid, normalizeCustomer, validateCustomer, searchCustomers, updateMaxStage, stageIndex,
    coverageGap, formatManwon, countActivities, goalProgress, funnel, todayTasks,
    customersToCSV, csvEscape, validateBackup, emptyState,
    NEEDS, segments, ONLINE_SOURCES, DEFAULT_RATES, PLAN_STAGES, ratesFromFunnel, reversePlan, monthActuals,
    referralCandidates, referralStats, CHANNELS, CONTENT_STATUS, normalizeContent, contentIssues, contentStats,
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = Core;
  else root.Core = Core;
})(typeof window !== 'undefined' ? window : globalThis);
