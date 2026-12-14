/*
 * 클로징 후 후속조치: 보장분석표 엑셀(전·후·보장차이)과 가입제안서 PDF로
 *  - 구성원별 전·후·차이 캡처 대상 시트
 *  - 카톡 공지 본문(청구서류 + 구성원별 월 납부 보험료 + 감액·면책 기간)
 *  - 인사 멘트
 * 를 만듭니다.
 */
'use strict';
const { loadWorkbook, cellValue } = require('./extract');
const { makeEvaluator } = require('./xlformat');
const { cleanCoverageName, organize } = require('./organize');
const RULES = require('../defaults/rules.json');

const KIND_RE = { before: /보장분석표\s*\(\s*전\s*\)/, after: /보장분석표\s*\(\s*후\s*\)/, diff: /보장\s*차이/ };

const text = v => (v == null ? '' : String(v)).replace(/\s+/g, ' ').trim();
const won = n => Math.round(n).toLocaleString('ko-KR');

// ── 회사 이름 ────────────────────────────────────────────────
function shortCompany(name) {
  return text(name)
    .replace(/(주식회사|\(주\)|㈜)/g, '')
    .replace(/화재해상보험$/, '화재')
    .replace(/손해보험$/, '손해')
    .replace(/생명보험$/, '생명')
    .trim();
}
const normCompany = s => shortCompany(s).replace(/\s/g, '').toUpperCase();

// "KB라이프" ↔ "KB라이프생명"처럼 짧게 적은 이름도 같은 회사로 봄
function sameCompany(a, b) {
  const x = normCompany(a), y = normCompany(b);
  if (!x || !y) return false;
  if (x === y) return true;
  const [s, l] = x.length < y.length ? [x, y] : [y, x];
  return s.length >= 3 && l.startsWith(s) && /^(생명|손해|화재|보험|라이프)/.test(l.slice(s.length));
}

function cardPayOf(company, cfg) {
  if ((cfg.cardPayNo || []).some(x => sameCompany(x, company))) return false;
  if ((cfg.cardPayOk || []).some(x => sameCompany(x, company))) return true;
  return null; // 모름
}

// ── 보장분석표 시트 읽기 ─────────────────────────────────────
function sheetMember(ws, ev) {
  for (let r = 1; r <= 4; r++) {
    const cells = [];
    for (let c = 1; c <= Math.min(ws.columnCount, 12); c++) cells.push(text(ev.cellResult(ws, r, c)));
    for (let i = 0; i < cells.length; i++) {
      const m = cells[i].match(/^([가-힣]{2,5})\s*님/);
      if (m) return m[1];
      if (/^님/.test(cells[i])) {
        for (let j = i - 1; j >= 0; j--) if (cells[j]) return cells[j].replace(/님$/, '');
      }
    }
  }
  return '';
}

// 표 구조: 왼쪽 열들에 "보험회사/보험료/계약자" 같은 항목 이름, 그 오른쪽에 합산 열, 그 뒤가 회사별 열
function parseCoverageSheet(ws, ev) {
  const val = (r, c) => ev.cellResult(ws, r, c);
  const maxR = Math.min(ws.rowCount, 80);
  const maxC = ws.columnCount;
  let labelCol = null, sumCol = null, companyRow = null, productRow = null, premiumRow = null;
  for (let r = 1; r <= Math.min(maxR, 20) && premiumRow == null; r++) {
    for (let c = 1; c <= Math.min(maxC, 6); c++) {
      const t = text(val(r, c));
      if (t === '보험회사' && companyRow == null) { companyRow = r; labelCol = c; }
      else if (t === '보험회사' && companyRow != null && productRow == null) productRow = r;
      else if (/^(월\s*)?보험료$/.test(t) && labelCol === c) premiumRow = r;
    }
  }
  if (companyRow == null || premiumRow == null) return null;
  for (let c = labelCol + 1; c <= maxC; c++) {
    if (/보장\s*합산|합계|합산/.test(text(val(companyRow, c)))) { sumCol = c; break; }
  }
  const firstCompanyCol = (sumCol || labelCol) + 1;
  const firstCovRow = premiumRow + 1;
  // 담보 행: 항목 이름 열에 글자가 있고 회사 열 어딘가에 숫자가 있을 수 있는 행
  const covRows = [];
  for (let r = firstCovRow; r <= maxR; r++) {
    const label = text(val(r, labelCol));
    const cat = labelCol > 1 ? text(val(r, labelCol - 1)) : '';
    if (!label || /^(계약자|피보험자|보험기간|납입기간|기타)/.test(label)) continue;
    covRows.push({ r, label, cat });
  }
  const sv = sumCol ? val(premiumRow, sumCol) : null;
  const sumPremium = typeof sv === 'number' ? sv : null;
  const columns = [];
  for (let c = firstCompanyCol; c <= maxC; c++) {
    if (ws.getColumn(c).hidden) continue;
    const company = text(val(companyRow, c));
    if (!company) continue;
    const pv = val(premiumRow, c);
    const premium = typeof pv === 'number' ? pv : Number(String(pv || '').replace(/[^\d.]/g, '')) || 0;
    const coverages = covRows
      .map(x => ({ label: x.label, cat: x.cat, value: val(x.r, c) }))
      .filter(x => typeof x.value === 'number' ? x.value > 0 : text(x.value) !== '');
    columns.push({ company, product: productRow ? text(val(productRow, c)) : '', premium, coverages });
  }
  return { columns, sumPremium };
}

// ── 한 줄 요약 ("~ 위주!") ───────────────────────────────────
const GROUPS = [
  ['실손', x => /실비|실손/.test(x.cat + x.label)],
  ['일상배상', x => /배상/.test(x.label)],
  ['운전자', x => /운전자/.test(x.cat) || /교통사고|벌금|변호사/.test(x.label)],
  ['암 진단비', x => /암/.test(x.label) && /진단/.test(x.label)],
  ['암 치료비', x => /암/.test(x.label) && /치료|수술|일당/.test(x.label)],
  ['뇌심 진단비', x => /^(뇌|심장)$/.test(x.cat) || /(뇌|심근|심장|허혈|부정맥).*진단/.test(x.label)],
  ['뇌심 치료비', x => /뇌\s*,?\s*심/.test(x.label) || /뇌,심/.test(x.cat)],
  ['수술비', x => /수술/.test(x.cat + x.label)],
  ['후유장해', x => /후유장해/.test(x.label)],
  ['사망', x => /사망/.test(x.label)],
  ['골절', x => /골절|깁스|화상/.test(x.label)],
  ['입원일당', x => /입원/.test(x.cat) || /입원\s*일당|간병/.test(x.label)],
];

function summarize(coverages) {
  const hits = new Map();
  coverages.forEach(x => {
    const g = GROUPS.find(([, test]) => test(x));
    if (g) hits.set(g[0], (hits.get(g[0]) || 0) + 1);
  });
  if (!hits.size) return '';
  if (hits.has('실손')) {
    const parts = ['실손', '일상배상', '운전자'].filter(k => hits.has(k));
    return `${parts.join('·')}${parts.length === 3 ? '까지' : ' 포함'} 종합 보장!`;
  }
  const order = GROUPS.map(g => g[0]);
  const top = Array.from(hits.entries()).sort((a, b) => b[1] - a[1] || order.indexOf(a[0]) - order.indexOf(b[0])).slice(0, 2).map(e => e[0]);
  // "암 진단비, 암 치료비" → "암 진단비·치료비"
  if (top.length === 2 && top[0].split(' ')[0] === top[1].split(' ')[0]) return `${top[0]}·${top[1].split(' ')[1]} 위주!`;
  return `${top.join(', ')} 위주!`;
}

// ── 구성원별 월 납부 보험료 ──────────────────────────────────
function memberPremiums(sheet, cfg) {
  const byCompany = new Map();
  let paidUp = 0;
  sheet.columns.forEach(col => {
    if (!(col.premium > 0)) { paidUp++; return; }
    const key = shortCompany(col.company);
    const g = byCompany.get(key) || { company: key, count: 0, premium: 0, coverages: [], products: [] };
    g.count++;
    g.premium += col.premium;
    g.coverages.push(...col.coverages);
    g.products.push(col.product);
    byCompany.set(key, g);
  });
  const items = Array.from(byCompany.values()).map(g => Object.assign(g, { cardPay: cardPayOf(g.company, cfg), summary: summarize(g.coverages) }));
  const total = items.reduce((a, g) => a + g.premium, 0);
  const cardTotal = items.filter(g => g.cardPay === true).reduce((a, g) => a + g.premium, 0);
  return { items, total, cardTotal, paidUp };
}

function premiumBlock(name, p) {
  const lines = [`✔️${name}님 월 납부 보험료!!`, ''];
  p.items.forEach(g => {
    const cnt = g.count > 1 ? ` (${g.count}건)` : '';
    const card = g.cardPay === true ? ' 카드납 가능!' : g.cardPay == null ? ' (카드납 확인 필요)' : '';
    lines.push(`ㅡ${g.company}${cnt} ${won(g.premium)}원${card}`);
    lines.push(`-${g.summary || '(주요 보장 입력)'}`);
    lines.push('');
  });
  lines.push(`ㅡ총 금액 ${won(p.total)}원`);
  lines.push(`-카드납부 가능 금액 ${won(p.cardTotal)}원`);
  return lines.join('\n');
}

// ── 감액·면책 (가입제안서·증권 PDF) ──────────────────────────
function addDays(iso, n) {
  const d = new Date(iso + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
function addYears(iso, n) {
  const d = new Date(iso + 'T00:00:00Z');
  d.setUTCFullYear(d.getUTCFullYear() + n);
  return d.toISOString().slice(0, 10);
}
const yymmdd = iso => (iso ? iso.slice(2).replace(/-/g, '.') : '');

function extractTerms(extracted, opts = {}) {
  const { contractDate, company, product } = opts;
  const lines = extracted.pages.flatMap(p => p.lines);
  const compact = lines.join('').replace(/\s+/g, '');
  const terms = { company: company || '', product: product || '', contractDate: contractDate || '', exempt: null, reduction: null, proposal: /가입설계|가입제안|상품설명서/.test(compact) };

  const em = compact.match(/계약일(?:로)?부터그날을포함하여(\d+)일이지난날의다음날/);
  if (em) terms.exempt = { days: Number(em[1]), target: /암보장개시일/.test(compact) ? '암' : '' };

  // "계약일부터 1년이 지난 … 전일 이전" / "1년 이내" + "50%"
  const re = /계약일(?:로)?부터(\d+)년(?:이지난[^()%]{0,20}?전일이전|이내|미만)[^%]{0,40}?(\d+)%/g;
  const counts = new Map();
  let m;
  while ((m = re.exec(compact))) {
    const k = m[1] + '|' + m[2];
    counts.set(k, (counts.get(k) || 0) + 1);
  }
  if (counts.size) {
    const [years, pct] = Array.from(counts.entries()).sort((a, b) => b[1] - a[1])[0][0].split('|').map(Number);
    // 감액 문구가 들어 있는 특약 이름 모으기
    const names = [];
    let current = '';
    const flat = lines.map(l => l.replace(/\s+/g, ''));
    flat.forEach((t, i) => {
      if (/^(?:\(무\)|무배당).*(특약|보험)\(/.test(t) && !/임\*|\d+년\d+년/.test(t)) current = cleanCoverageName(t);
      else if (current && t.includes(pct + '%') && flat.slice(Math.max(0, i - 2), i + 1).join('').includes(years + '년')) {
        if (!names.includes(current)) names.push(current);
      }
    });
    const allowed = (opts.coverageNames || []).map(n => cleanCoverageName(n));
    const picked = allowed.length ? names.filter(n => allowed.includes(n)) : names;
    terms.reduction = { years, pct, coverages: picked.map(n => n.replace(/^간편고지/, '')) };
  }
  if (terms.contractDate) {
    if (terms.exempt) {
      terms.exempt.until = addDays(terms.contractDate, terms.exempt.days - 1);
      terms.exempt.start = addDays(terms.contractDate, terms.exempt.days);
    }
    if (terms.reduction) terms.reduction.until = addDays(addYears(terms.contractDate, terms.reduction.years), -1);
  }
  return terms;
}

function termsBlock(list) {
  const out = ['✔️감액·면책 기간 안내!!', ''];
  list.forEach(t => {
    out.push(`ㅡ${[t.company, t.product].filter(Boolean).join(' ')}${t.contractDate ? ` (계약일 ${yymmdd(t.contractDate)})` : ''}`);
    if (t.exempt) {
      out.push(`-면책기간: ${t.contractDate ? `${yymmdd(t.contractDate)} ~ ${yymmdd(t.exempt.until)} ` : ''}(${t.exempt.days}일)`);
      out.push(` → ${t.exempt.start ? yymmdd(t.exempt.start) + '부터 ' : ''}${t.exempt.target ? t.exempt.target + ' ' : ''}보장 시작!`);
    }
    if (t.reduction) {
      out.push(`-감액기간: ${t.contractDate ? `${yymmdd(t.contractDate)} ~ ${yymmdd(t.reduction.until)} ` : ''}(${t.reduction.years}년)`);
      out.push(` → 이 기간 청구 시 ${t.reduction.pct}%만 지급!`);
      if (t.reduction.coverages.length) out.push(` (해당: ${t.reduction.coverages.join(', ')})`);
    }
    if (!t.exempt && !t.reduction) out.push('-문서에서 감액·면책 문구를 찾지 못했습니다. 증권에서 확인해 주세요.');
    out.push('');
  });
  return out.join('\n').trimEnd();
}

// ── 전체 ─────────────────────────────────────────────────────
/**
 * opts: { workbook: Buffer, pdfs: [{ name, extracted }], config, today(YYYY-MM-DD), vars: { 기준월, 계약일, 대표이름 } }
 */
async function build(opts) {
  const cfg = Object.assign({ cardPayOk: [], cardPayNo: [] }, opts.config || {});
  const vars = opts.vars || {};
  const warnings = [];
  const wb = await loadWorkbook(opts.workbook);
  const ev = makeEvaluator(wb, cellValue);

  // 구성원별 시트 묶기
  const members = [];
  const memberOf = name => {
    let m = members.find(x => x.name === name);
    if (!m) { m = { name, sheets: {} }; members.push(m); }
    return m;
  };
  wb.worksheets.forEach(ws => {
    const kind = Object.keys(KIND_RE).find(k => KIND_RE[k].test(ws.name));
    if (!kind) return;
    const name = sheetMember(ws, ev) || '(이름 없음)';
    const m = memberOf(name);
    if (!m.sheets[kind]) m.sheets[kind] = ws.name;
  });
  if (!members.length) throw new Error('보장분석표(전)·(후)·보장차이 시트를 찾지 못했습니다. 시트 이름에 "보장분석표(전)", "보장분석표(후)", "보장차이"가 들어가야 합니다.');

  const blocks = [];
  members.forEach(m => {
    ['before', 'after', 'diff'].forEach(k => { if (!m.sheets[k]) warnings.push(`${m.name}님: ${{ before: '보장분석표(전)', after: '보장분석표(후)', diff: '보장차이' }[k]} 시트가 없습니다.`); });
    let sheet = m.sheets.after && parseCoverageSheet(wb.getWorksheet(m.sheets.after), ev);
    let basis = '후';
    if (!sheet || !sheet.columns.some(c => c.premium > 0)) {
      const before = m.sheets.before && parseCoverageSheet(wb.getWorksheet(m.sheets.before), ev);
      if (before && before.columns.length) {
        warnings.push(`${m.name}님: 보장분석표(후)에 보험사·보험료가 비어 있어 (전) 기준으로 보험료를 정리했습니다. (후)를 채운 뒤 다시 만들면 정확합니다.`);
        sheet = before;
        basis = '전';
      }
    }
    if (!sheet) { warnings.push(`${m.name}님: 보험회사·보험료 행을 찾지 못했습니다.`); return; }
    const p = memberPremiums(sheet, cfg);
    m.basis = basis;
    m.premiums = p;
    const unknown = p.items.filter(g => g.cardPay == null).map(g => g.company);
    if (unknown.length) warnings.push(`${m.name}님: 카드납 가능 여부를 모르는 보험사 — ${unknown.join(', ')}. 채널·설정의 "카드납 가능/불가 보험사"에 넣어 주세요 (지금은 카드납 금액에서 뺐습니다).`);
    if (sheet.sumPremium != null && Math.round(sheet.sumPremium) !== Math.round(p.total)) warnings.push(`${m.name}님: 회사별 보험료를 더한 값(${won(p.total)}원)이 엑셀 합산 칸(${won(sheet.sumPremium)}원)과 다릅니다. 확인해 주세요.`);
    if (p.paidUp) warnings.push(`${m.name}님: 보험료가 비어 있는(납입완료 등) 계약 ${p.paidUp}건은 월 납부 목록에서 뺐습니다.`);
    blocks.push(premiumBlock(m.name, p));
  });

  // 감액·면책
  const terms = (opts.pdfs || []).map(f => {
    const sum = organize(RULES.find(r => r.id === 'policy-pdf-summary'), [f]).objects[0] || {};
    const table = organize(RULES.find(r => r.id === 'proposal-contract-table'), [f]).objects.map(o => o.담보명);
    const t = extractTerms(f.extracted, { contractDate: vars.계약일 || sum.계약일, company: sum.보험사, product: sum.상품명, coverageNames: table });
    if (t.proposal && !vars.계약일) warnings.push(`${f.name}: 가입제안서 기준 날짜입니다. 실제 계약일은 증권에서 확인하고, 다르면 "계약일=YYYY-MM-DD"로 다시 만드세요.`);
    if (!t.contractDate) warnings.push(`${f.name}: 계약일을 찾지 못했습니다. "계약일=YYYY-MM-DD"로 알려 주세요.`);
    return t;
  });
  if (terms.length) blocks.push(termsBlock(terms));
  else warnings.push('감액·면책 기간: 새로 가입한 보험의 가입제안서나 증권 PDF를 함께 넣으면 날짜까지 계산해 넣습니다.');

  const rep = vars.대표이름 || members[0].name;
  const today = opts.today || new Date().toISOString().slice(0, 10);
  const month = vars.기준월 || `${today.slice(2, 4)}.${today.slice(5, 7)}`;
  if (!vars.기준월) warnings.push(`기준월을 이번 달(${month})로 넣었습니다. 다르면 "기준월=26.11"처럼 입력하세요.`);
  const header = String(cfg.header || '')
    .replace(/\{대표이름\}/g, rep)
    .replace(/\{가정\}/g, members.length > 1 ? ' 가정' : '')
    .replace(/\{기준월\}/g, month);
  const notice = [header].concat(blocks).join('\n\n\n\n');
  const greeting = String(cfg.greeting || '').replace(/\{호칭\}/g, rep.slice(-2) + '님');

  return {
    representative: rep,
    members: members.map(m => ({ name: m.name, sheets: m.sheets, basis: m.basis, premiums: m.premiums && { total: m.premiums.total, cardTotal: m.premiums.cardTotal, items: m.premiums.items.map(g => ({ company: g.company, count: g.count, premium: g.premium, cardPay: g.cardPay, summary: g.summary })) } })),
    terms,
    notice,
    greeting,
    warnings,
  };
}

module.exports = { build, extractTerms, summarize, shortCompany, cardPayOf, parseCoverageSheet };
