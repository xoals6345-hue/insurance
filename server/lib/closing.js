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
const { cleanCoverageName, numberedCoverageName, organize } = require('./organize');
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
      .filter(x => isCovered(x.value));
    columns.push({ company, product: productRow ? text(val(productRow, c)) : '', premium, coverages });
  }
  return { columns, sumPremium };
}

// ── 한 줄 요약 ("~ 위주!") ───────────────────────────────────
// 칸에 금액(숫자)이 있거나 "지원/가입/O" 같은 짧은 표시만 가입으로 본다.
// "28년 이후 해지", "교통사고 한정"처럼 칸에 적어 둔 메모나 옆에서 넘친 설명 글은 가입이 아님.
function isCovered(v) {
  if (typeof v === 'number') return v > 0;
  return /^(지원|가입|O|○|◯|V|✔|✔️|있음)$/i.test(text(v));
}

// 담보 하나를 종류·이름·크기로 분류. score = 금액 ÷ 그 종류의 보통 금액(만원)
const DISEASES = [
  ['유사암', /유사암|소액암/], ['암', /암/], ['뇌졸중', /뇌졸중/], ['뇌출혈', /뇌출혈/], ['뇌혈관', /뇌혈관/],
  ['허혈성', /허혈/], ['심근경색', /심근/], ['부정맥', /부정맥/],
];
function classify(x) {
  const l = x.label.replace(/\s+/g, ''), cat = x.cat || '';
  const v = typeof x.value === 'number' ? x.value : 0;
  const r = (kind, name, base) => ({ kind, name, v, score: base ? v / base : 1 });
  if (/실비|실손/.test(cat + l)) return r('실손', '실손');
  if (/배상/.test(l)) return r('배상', '일상배상');
  if (/운전자/.test(cat) || /교통사고|벌금|변호사/.test(l)) return Object.assign(r('운전자', '운전자'), { score: /교통사고처리/.test(l) ? 1.5 : 0.2 });
  if (/진단/.test(l) && !/골절|화상/.test(l)) {
    if (/외상성/.test(l)) return null;
    const d = DISEASES.find(([, re]) => re.test(l));
    if (d) return r('진단', d[0], d[0] === '유사암' ? 1500 : 1000);
  }
  if (/외상성뇌출혈/.test(l)) return null;
  if (/중입자/.test(l)) return r('치료', '중입자', 3000);
  if (/표적/.test(l)) return r('치료', '표적항암', 3000);
  if (/항암방사선/.test(l)) return r('치료', '항암방사선', 3000);
  if (/뇌,?심/.test(cat + l) && /치료/.test(l)) return r('치료', '뇌심 주요치료비', 1000);
  if (/암/.test(l) && /주요치료|통합치료/.test(l)) return r('치료', '암주요치료비', 1000);
  if (/암/.test(l) && /수술/.test(l)) return r('치료', '암 수술비', 300);
  if (/사망/.test(l)) return r('상해', /질병/.test(l) ? '질병사망' : '상해사망', 5000);
  if (/후유장해/.test(l)) return r('상해', /질병/.test(l) ? '질병후유장해' : '상해후유장해', 3000);
  if (/수술/.test(cat + l)) return r('수술', /상해/.test(l) ? '상해 수술비' : /질병/.test(l) ? '질병 수술비' : '수술비', 150);
  if (/입원일당|일당/.test(l)) return r('입원', '입원일당', 2);
  if (/간병/.test(l)) return Object.assign(r('입원', '간병인'), { score: 0.3 });
  if (/골절|깁스|화상/.test(l)) return Object.assign(r('골절', '골절·화상'), { score: Math.min(1, v / 300) });
  return null;
}

function amountText(v) {
  if (!(v > 0)) return '';
  if (v >= 10000) return `${+(v / 10000).toFixed(1)}억`;
  if (v >= 1000 && v % 1000 === 0) return `${v / 1000}천`;
  return v.toLocaleString('en-US');
}

function joinNames(names, suffix) {
  // "암·뇌졸중·심근경색 진단비" / 하나면 "암 진단비"
  return names.join('·') + (suffix ? ' ' + suffix : '');
}

function summarize(coverages) {
  const items = coverages.map(classify).filter(Boolean);
  if (!items.length) return '';
  const kinds = new Set(items.map(i => i.kind));
  if (kinds.has('실손')) {
    const parts = ['실손', '일상배상', '운전자'].filter(k => k === '실손' || kinds.has(k === '일상배상' ? '배상' : k));
    return `${parts.join('·')}${parts.length === 3 ? '까지' : ' 포함'} 종합 보장!`;
  }
  // 종류별로 묶어 점수 합산, 이름은 금액 큰 순
  const groups = new Map();
  for (const i of items) {
    const g = groups.get(i.kind) || { kind: i.kind, score: 0, names: new Map() };
    g.score += i.score;
    const n = g.names.get(i.name) || { name: i.name, v: 0, score: 0 };
    n.v = Math.max(n.v, i.v); n.score += i.score;
    g.names.set(i.name, n);
    groups.set(i.kind, g);
  }
  const ranked = Array.from(groups.values()).filter(g => g.score > 0).sort((a, b) => b.score - a.score);
  const all = ranked.length ? ranked : Array.from(groups.values());
  // 두 번째 묶음은 어느 정도 비중이 있을 때만 붙임 (100만원 같은 기본 담보는 빼고)
  const top = all.slice(0, 2).filter((g, i) => i === 0 || g.score >= Math.max(0.5, all[0].score * 0.15));
  const phrase = g => {
    const names = Array.from(g.names.values()).sort((a, b) => b.score - a.score);
    switch (g.kind) {
      case '진단': {
        const main = names.filter(n => n.name !== '유사암');
        const list = (main.length ? main : names).slice(0, 3);
        if (list.length === 1) {
          const sim = names.find(n => n.name === '유사암');
          return `${list[0].name} 진단비 ${amountText(list[0].v)}` + (sim && list[0].name === '암' ? `, 유사암 ${amountText(sim.v)}` : '');
        }
        const order = DISEASES.map(d => d[0]);
        return joinNames(list.map(n => n.name).sort((a, b) => order.indexOf(a) - order.indexOf(b)), '진단비');
      }
      case '치료': {
        const brainHeart = names.some(n => n.name === '뇌심 주요치료비');
        const cancer = names.filter(n => n.name !== '뇌심 주요치료비' && n.name !== '암 수술비');
        if (brainHeart && cancer.length) {
          const extra = cancer.find(n => n.name === '중입자' || n.name === '표적항암');
          return `암·뇌심 ${cancer.some(n => n.name === '암주요치료비') ? '주요' : ''}치료비` + (extra ? `, ${extra.name}` : '');
        }
        if (brainHeart) return '뇌심 주요치료비';
        return joinNames(cancer.slice(0, 2).map(n => n.name)) || names[0].name;
      }
      case '상해': return joinNames(names.slice(0, 2).map(n => n.name));
      case '수술': return names.length > 1 ? '수술비' : names[0].name;
      case '입원': return names.map(n => n.name).join('·');
      default: return names[0].name;
    }
  };
  const phrases = top.map(phrase);
  // 첫 묶음이 이미 두 가지(쉼표)를 말하면, 운전자처럼 따로 알려야 할 것만 덧붙임
  if (phrases.length === 2 && phrases[0].includes(',') && top[1].kind !== '운전자') phrases.pop();
  return `${phrases.join(', ')} 위주!`;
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

// 메리츠식 담보 줄: "71 갱신형 뇌혈관질환진단및치료비Ⅱ[뇌혈관질환진단비Ⅱ](31간편가입)"
const NUMBERED_COVERAGE = /^\d{1,3}\s+(?!\d)(?:갱신형\s*)?[가-힣A-Za-z(]/;
// 가입제안서·증권 첫 장에서 상품명·계약일·보험료
function proposalBasics(lines) {
  const out = {};
  const prod = lines.find(l => /^\(무\)\s*\S/.test(l.trim()) && /보험/.test(l));
  if (prod) out.product = prod.trim();
  const flat = lines.join('\n');
  const dm = flat.match(/계약사항\s*:[^\n]*?(\d{4})년\s*(\d{1,2})월\s*(\d{1,2})일\s*~/);
  if (dm) out.contractDate = `${dm[1]}-${dm[2].padStart(2, '0')}-${dm[3].padStart(2, '0')}`;
  const pm = flat.match(/(?:^|\n)\s*(?:합계\s*)?보험료\s+([\d,]{4,})\s*원/);
  if (pm) out.premium = Number(pm[1].replace(/,/g, ''));
  return out;
}

// "(무) 메리츠통합간편건강보험(연만기형)2610(…)" → "메리츠통합간편건강보험"
function shortProduct(name) {
  return String(name || '').replace(/^\(무\)\s*/, '').replace(/\s+/g, '').replace(/\(.*$/, '').replace(/\d{4}$/, '') || String(name || '');
}

function extractTerms(extracted, opts = {}) {
  const { company } = opts;
  const lines = extracted.pages.flatMap(p => p.lines);
  const compact = lines.join('').replace(/\s+/g, '');
  const basics = proposalBasics(lines);
  const contractDate = opts.contractDate || basics.contractDate || '';
  const terms = { company: company || '', product: opts.product || shortProduct(basics.product), contractDate, premium: basics.premium || null, exempt: null, reduction: null, early: null, proposal: /가입설계|가입제안|상품설명서/.test(compact) };

  // 담보별 덩어리 나누기 (라이나식 "(무)…특약(" / 메리츠식 번호 줄)
  const blocks = [];
  let cur = null, numbered = false;
  lines.forEach((line, i) => {
    const t = line.replace(/\s+/g, '');
    const trimmed = line.trim();
    let name = null;
    if (/^(?:\(무\)|무배당).*(특약|보험)\(/.test(t) && !/임\*|\d+년\d+년/.test(t)) name = cleanCoverageName(t);
    else if (NUMBERED_COVERAGE.test(trimmed) && !/^\d+(년|세|만|원|회|%|일|백|천|억)/.test(trimmed)) {
      let raw = trimmed;
      if ((raw.split('[').length !== raw.split(']').length || raw.split('(').length !== raw.split(')').length) && lines[i + 1]) raw += lines[i + 1].trim();
      name = numberedCoverageName(raw);
      numbered = true;
    }
    if (name) { cur = { name, text: '' }; blocks.push(cur); return; }
    if (cur) cur.text += t;
  });

  // 면책 (암보장개시일 등): "(최초)계약일 (또는 부활일(효력회복일))부터 그 날을 포함하여 90일이 지난날의 다음날"
  const EXEMPT = /(?:최초)?계약일(?:또는부활일\(효력회복일\))?(?:로)?부터그날을포함하여(\d+)일이지난날의다음날/;
  // 메리츠는 '보험료 납입면제 사유'의 암보장개시일 설명이 앞 담보 밑에 붙어 나오므로, 담보 이름이 암 담보인 것만 봄
  const exemptBlocks = blocks.filter(b => /보장개시일/.test(b.text) && EXEMPT.test(b.text) && /암/.test(b.name.replace(/유사암/g, '')));
  const em = numbered ? (exemptBlocks[0] && exemptBlocks[0].text.match(EXEMPT)) : compact.match(EXEMPT);
  if (em) terms.exempt = { days: Number(em[1]), target: /암(?:통합치료)?보장개시일/.test(numbered ? exemptBlocks.map(b => b.text).join('') : compact) ? '암' : '' };

  // 감액: "계약일부터 1년이 지난 … 전일 이전 … 50%" (라이나) / "최초계약일부터 1년경과시점 전일 이전 … 50%" (메리츠)
  const YEAR_RE = /계약일(?:로)?부터(\d+)년(?:이지난[^()%]{0,20}?전일이전|경과시점전일이[전내]|이내|미만)[^%]{0,60}?(\d+)%/g;
  const DAY_RE = /계약일(?:로)?부터(\d+)일경과시점전일이전[^%]{0,40}?(\d+)%/;
  const counts = new Map();
  let m;
  while ((m = YEAR_RE.exec(compact))) {
    const k = m[1] + '|' + m[2];
    counts.set(k, (counts.get(k) || 0) + 1);
  }
  const allowed = (opts.coverageNames || []).map(n => cleanCoverageName(n));
  const pick = names => (allowed.length && !numbered ? names.filter(n => allowed.includes(n)) : names).map(n => n.replace(/^간편고지/, ''));
  if (counts.size) {
    const [years, pct] = Array.from(counts.entries()).sort((a, b) => b[1] - a[1])[0][0].split('|').map(Number);
    let names = [];
    if (numbered) {
      names = blocks.filter(b => { YEAR_RE.lastIndex = 0; const x = YEAR_RE.exec(b.text); return x && Number(x[1]) === years; }).map(b => b.name);
    } else {
      // 감액 문구가 들어 있는 특약 이름 모으기 (줄 단위: "N년"이 현재 줄이나 위 2줄 안에 있어야 함)
      let current = '';
      const flat = lines.map(l => l.replace(/\s+/g, ''));
      flat.forEach((t, i) => {
        if (/^(?:\(무\)|무배당).*(특약|보험)\(/.test(t) && !/임\*|\d+년\d+년/.test(t)) current = cleanCoverageName(t);
        else if (current && t.includes(pct + '%') && flat.slice(Math.max(0, i - 2), i + 1).join('').includes(years + '년')) {
          if (!names.includes(current)) names.push(current);
        }
      });
    }
    terms.reduction = { years, pct, coverages: pick(Array.from(new Set(names))) };
  }
  // 메리츠: "최초계약일부터 90일경과시점 전일 이전 진단시 … (가입금액의 10%)"
  const dm = compact.match(DAY_RE);
  if (dm) {
    const names = blocks.filter(b => DAY_RE.test(b.text)).map(b => b.name);
    terms.early = { days: Number(dm[1]), pct: Number(dm[2]), coverages: Array.from(new Set(names)) };
  }
  if (terms.contractDate) {
    if (terms.exempt) {
      terms.exempt.until = addDays(terms.contractDate, terms.exempt.days - 1);
      terms.exempt.start = addDays(terms.contractDate, terms.exempt.days);
    }
    if (terms.reduction) terms.reduction.until = addDays(addYears(terms.contractDate, terms.reduction.years), -1);
    if (terms.early) terms.early.until = addDays(terms.contractDate, terms.early.days - 1);
  }
  return terms;
}

function shortList(names, max = 5) {
  return names.length > max ? `${names.slice(0, max).join(', ')} 외 ${names.length - max}개` : names.join(', ');
}

function termsBlock(list) {
  const out = ['✔️감액·면책 기간 안내!!', ''];
  list.forEach(t => {
    out.push(`ㅡ${[t.company, t.label || t.product].filter(Boolean).join(' ')}${t.contractDate ? ` (계약일 ${yymmdd(t.contractDate)})` : ''}`);
    if (t.exempt) {
      out.push(`-면책기간: ${t.contractDate ? `${yymmdd(t.contractDate)} ~ ${yymmdd(t.exempt.until)} ` : ''}(${t.exempt.days}일)`);
      out.push(` → ${t.exempt.start ? yymmdd(t.exempt.start) + '부터 ' : ''}${t.exempt.target ? t.exempt.target + ' ' : ''}보장 시작!`);
    }
    if (t.reduction) {
      out.push(`-감액기간: ${t.contractDate ? `${yymmdd(t.contractDate)} ~ ${yymmdd(t.reduction.until)} ` : ''}(${t.reduction.years}년)`);
      out.push(` → 이 기간 청구 시 ${t.reduction.pct}%만 지급!`);
      if (t.reduction.coverages.length) out.push(` (해당: ${shortList(t.reduction.coverages)})`);
    }
    if (t.early) {
      out.push(`-${t.early.days}일 이내: ${t.contractDate ? `${yymmdd(t.contractDate)} ~ ${yymmdd(t.early.until)} ` : ''}청구 시 ${t.early.pct}%만 지급!`);
      if (t.early.coverages.length) out.push(` (해당: ${shortList(t.early.coverages)})`);
    }
    if (!t.exempt && !t.reduction && !t.early) out.push('-감액·면책 기간 없음 (문서에 해당 문구가 없습니다. 증권에서 한 번 확인해 주세요)');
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
    // (전)→(후) 바뀐 계약: 새로 든 것·없어진 것
    const before = m.sheets.before && basis === '후' ? parseCoverageSheet(wb.getWorksheet(m.sheets.before), ev) : null;
    if (before) {
      const key = c => shortCompany(c.company) + '|' + c.product.replace(/\s+/g, '') + '|' + Math.round(c.premium);
      const bk = new Set(before.columns.map(key)), ak = new Set(sheet.columns.map(key));
      m.changes = {
        added: sheet.columns.filter(c => c.premium > 0 && !bk.has(key(c))).map(c => ({ company: shortCompany(c.company), product: c.product, premium: c.premium })),
        removed: before.columns.filter(c => c.premium > 0 && !ak.has(key(c))).map(c => ({ company: shortCompany(c.company), product: c.product, premium: c.premium })),
      };
    }
  });
  const added = members.flatMap(m => (m.changes ? m.changes.added.map(a => Object.assign({ member: m.name }, a)) : []));

  // 감액·면책
  const proposalFiles = [];
  const terms = (opts.pdfs || []).map(f => {
    const sum = organize(RULES.find(r => r.id === 'policy-pdf-summary'), [f]).objects[0] || {};
    const table = organize(RULES.find(r => r.id === 'proposal-contract-table'), [f]).objects.map(o => o.담보명);
    const t = extractTerms(f.extracted, { contractDate: vars.계약일 || sum.계약일, company: sum.보험사, product: sum.상품명, coverageNames: table });
    if (t.proposal && !vars.계약일) proposalFiles.push(f.name);
    if (!t.contractDate) warnings.push(`${f.name}: 계약일을 찾지 못했습니다. "계약일=YYYY-MM-DD"로 알려 주세요.`);
    return t;
  });
  if (proposalFiles.length) warnings.push(`가입제안서 기준 날짜입니다 (${proposalFiles.join(', ')}). 실제 계약일은 증권에서 확인하고, 다르면 "계약일=YYYY-MM-DD"로 다시 만드세요.`);
  // PDF ↔ (후)의 새 계약 짝짓기: 같은 보험사 중 보험료가 가장 가까운 것
  const used = new Set();
  terms.forEach((t, i) => {
    const cands = added.filter((a, j) => !used.has(j) && sameCompany(a.company, t.company || ''));
    if (!cands.length) return;
    const best = cands.slice().sort((a, b) => Math.abs(a.premium - (t.premium || 0)) - Math.abs(b.premium - (t.premium || 0)))[0];
    used.add(added.indexOf(best));
    t.label = best.product;
    t.matched = best;
    if (t.premium && Math.abs(best.premium - t.premium) > best.premium * 0.02) warnings.push(`${opts.pdfs[i].name}: PDF 보험료 ${won(t.premium)}원 ≠ 보장분석표(후) ${best.company} ${best.product} ${won(best.premium)}원 — 같은 계약(최종 설계안)이 맞는지 확인해 주세요.`);
  });
  const missingPdf = added.filter((a, j) => !used.has(j));
  if (terms.length) blocks.push(termsBlock(terms));
  if (missingPdf.length) warnings.push(`감액·면책: 새로 가입한 계약 ${missingPdf.length}건(${missingPdf.map(a => `${a.company} ${a.product}`).join(', ')})의 가입제안서·증권 PDF가 없습니다. 넣으면 날짜까지 계산합니다.`);
  else if (!terms.length) warnings.push('감액·면책 기간: 새로 가입한 보험의 가입제안서나 증권 PDF를 함께 넣으면 날짜까지 계산해 넣습니다.');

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
    members: members.map(m => ({ name: m.name, sheets: m.sheets, basis: m.basis, changes: m.changes || null, premiums: m.premiums && { total: m.premiums.total, cardTotal: m.premiums.cardTotal, items: m.premiums.items.map(g => ({ company: g.company, count: g.count, premium: g.premium, cardPay: g.cardPay, summary: g.summary })) } })),
    terms,
    notice,
    greeting,
    warnings,
  };
}

module.exports = { isCovered, classify, proposalBasics, shortProduct, build, extractTerms, summarize, shortCompany, cardPayOf, parseCoverageSheet };
