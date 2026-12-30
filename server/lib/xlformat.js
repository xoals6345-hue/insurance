/*
 * 엑셀 표시 형식(numFmt) 적용과 간단한 수식 계산
 *  - 형식: #,##0 / #,###"원" / #,##0"만""원" / 0.0% / [Red](#,##0) / 양수;음수;0 구역 / ₩ 통화 등
 *  - 수식: 다른 프로그램이 만든 파일처럼 계산 결과가 저장되지 않은 수식을
 *          SUM·AVERAGE·MIN·MAX·COUNT·ROUND·ABS, 셀·범위 참조(다른 시트 포함), 사칙연산까지 계산
 */
'use strict';

// ── 표시 형식 ────────────────────────────────────────────────
function splitSections(fmt) {
  const out = [];
  let cur = '', q = false;
  for (let i = 0; i < fmt.length; i++) {
    const ch = fmt[i];
    if (ch === '"') q = !q;
    if (ch === '\\' && !q) { cur += ch + (fmt[i + 1] || ''); i++; continue; }
    if (ch === ';' && !q) { out.push(cur); cur = ''; continue; }
    cur += ch;
  }
  out.push(cur);
  return out;
}

// 구역 하나를 [접두 글자, 숫자 자리 표시, 접미 글자] 로 나눔
function tokenize(section) {
  let s = section
    .replace(/\[\$([^\]-]*)(-[^\]]*)?\]/g, (_, sym) => (sym ? '"' + sym + '"' : '')) // [$₩-412]
    .replace(/\[[^\]]*\]/g, '');                                                      // [Red] [>=100] 등
  const parts = []; // {lit} 또는 {ph}
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (ch === '"') {
      const end = s.indexOf('"', i + 1);
      parts.push({ lit: s.slice(i + 1, end < 0 ? s.length : end) });
      i = end < 0 ? s.length : end;
    } else if (ch === '\\') { parts.push({ lit: s[i + 1] || '' }); i++; }
    else if (ch === '_') { parts.push({ lit: '' }); i++; }        // 너비 맞춤 공백 → 무시
    else if (ch === '*') { i++; }                                 // 채움 문자 → 무시
    else if ('0#?,.'.includes(ch)) parts.push({ ph: ch });
    else if (ch === '%') parts.push({ lit: '%', pct: true });
    else parts.push({ lit: ch });
  }
  const first = parts.findIndex(p => p.ph);
  let last = -1;
  parts.forEach((p, i) => { if (p.ph) last = i; });
  if (first < 0) return { prefix: parts.map(p => p.lit || '').join(''), num: null, suffix: '', pct: parts.some(p => p.pct) };
  return {
    prefix: parts.slice(0, first).map(p => p.lit || '').join(''),
    num: parts.slice(first, last + 1).map(p => p.ph || '').join(''),
    suffix: parts.slice(last + 1).map(p => p.lit || '').join(''),
    pct: parts.some(p => p.pct),
  };
}

function formatNumber(v, fmt) {
  if (!fmt || /^general$/i.test(fmt)) {
    return Number.isInteger(v) ? String(v) : String(Math.round(v * 1e9) / 1e9);
  }
  const secs = splitSections(fmt);
  let sec = secs[0];
  let val = v;
  if (v < 0 && secs.length > 1) { sec = secs[1]; val = -v; }
  else if (v === 0 && secs.length > 2) sec = secs[2];
  const t = tokenize(sec);
  if (t.num == null) return t.prefix; // 숫자 자리 없는 구역 (예: 0 일 때 "-")
  let num = t.num;
  if (t.pct) val *= 100;
  // 끝의 쉼표는 1000 단위로 나눔 (#,##0, → 천 단위)
  while (num.endsWith(',')) { val /= 1000; num = num.slice(0, -1); }
  const [intPh, decPh = ''] = num.split('.');
  const minDec = (decPh.match(/0/g) || []).length;
  const maxDec = decPh.replace(/,/g, '').length;
  const minInt = (intPh.match(/0/g) || []).length;
  const grouping = intPh.includes(',');
  const neg = val < 0;
  let abs = Math.abs(val);
  let fixed = abs.toFixed(maxDec);
  let [ip, dp = ''] = fixed.split('.');
  // 소수 끝의 # 자리 0 제거
  while (dp.length > minDec && dp.endsWith('0')) dp = dp.slice(0, -1);
  if (ip === '0' && minInt === 0) ip = '';
  ip = ip.padStart(minInt, '0');
  if (grouping && ip) ip = ip.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const body = ip + (dp ? '.' + dp : (decPh.includes('0') ? '' : ''));
  return (neg && secs.length < 2 ? '-' : '') + t.prefix + body + t.suffix;
}

// ── 수식 계산 ────────────────────────────────────────────────
const ERR = { error: '#VALUE!' };

function colNum(s) {
  let n = 0;
  for (const ch of s.toUpperCase()) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n;
}

function tokenizeFormula(src) {
  const toks = [];
  let i = 0;
  const re = {
    space: /^\s+/,
    sheetRef: /^(?:'((?:[^']|'')+)'|([A-Za-z0-9_가-힣.]+))!\$?([A-Za-z]{1,3})\$?(\d+)(?::\$?([A-Za-z]{1,3})\$?(\d+))?/,
    ref: /^\$?([A-Za-z]{1,3})\$?(\d+)(?::\$?([A-Za-z]{1,3})\$?(\d+))?(?![A-Za-z0-9(])/,
    num: /^\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/,
    str: /^"((?:[^"]|"")*)"/,
    func: /^([A-Za-z][A-Za-z0-9.]*)\(/,
    op: /^(<>|<=|>=|[-+*/^&(),<>=%])/,
  };
  while (i < src.length) {
    const rest = src.slice(i);
    let m;
    if ((m = rest.match(re.space))) { i += m[0].length; continue; }
    if ((m = rest.match(re.sheetRef))) {
      toks.push({ t: 'ref', sheet: (m[1] || m[2]).replace(/''/g, "'"), c1: colNum(m[3]), r1: +m[4], c2: m[5] ? colNum(m[5]) : null, r2: m[6] ? +m[6] : null });
    } else if ((m = rest.match(re.func))) toks.push({ t: 'func', name: m[1].toUpperCase() });
    else if ((m = rest.match(re.ref))) toks.push({ t: 'ref', sheet: null, c1: colNum(m[1]), r1: +m[2], c2: m[3] ? colNum(m[3]) : null, r2: m[4] ? +m[4] : null });
    else if ((m = rest.match(re.num))) toks.push({ t: 'num', v: Number(m[0]) });
    else if ((m = rest.match(re.str))) toks.push({ t: 'str', v: m[1].replace(/""/g, '"') });
    else if ((m = rest.match(re.op))) toks.push({ t: 'op', v: m[1] });
    else throw new Error('지원하지 않는 수식: ' + src);
    i += m[0].length;
  }
  return toks;
}

/**
 * wb: exceljs Workbook, 계산 결과가 없는 수식을 계산하는 함수를 돌려줌
 */
function makeEvaluator(wb, rawValue) {
  const cache = new Map();
  const visiting = new Set();

  function sheetOf(name, fallback) {
    if (!name) return fallback;
    return wb.getWorksheet(name) || wb.worksheets.find(w => w.name.toLowerCase() === String(name).toLowerCase());
  }

  function cellResult(ws, r, c) {
    const key = ws.id + ':' + r + ':' + c;
    if (cache.has(key)) return cache.get(key);
    if (visiting.has(key)) return ERR; // 순환 참조
    visiting.add(key);
    let out;
    try {
      const cell = ws.getCell(r, c);
      const v = cell.value;
      if (v && typeof v === 'object' && !(v instanceof Date) && ('formula' in v || 'sharedFormula' in v)) {
        if (v.result !== undefined && v.result !== null && !(typeof v.result === 'object' && v.result.error)) out = v.result;
        else {
          const f = cell.formula || v.formula;
          out = f ? evaluate(String(f).replace(/^=/, ''), ws) : '';
        }
      } else out = rawValue(v);
    } catch (e) {
      out = ERR;
    }
    visiting.delete(key);
    cache.set(key, out);
    return out;
  }

  function evaluate(src, ws) {
    const toks = tokenizeFormula(src);
    let p = 0;
    const peek = () => toks[p];
    const isOp = v => peek() && peek().t === 'op' && peek().v === v;

    function refValues(tok) {
      const sh = sheetOf(tok.sheet, ws);
      if (!sh) return [ERR];
      const r2 = tok.r2 || tok.r1, c2 = tok.c2 || tok.c1;
      const vals = [];
      for (let r = Math.min(tok.r1, r2); r <= Math.max(tok.r1, r2); r++) {
        for (let c = Math.min(tok.c1, c2); c <= Math.max(tok.c1, c2); c++) vals.push(cellResult(sh, r, c));
      }
      return vals;
    }

    function args() {
      const list = [];
      if (isOp(')')) { p++; return list; }
      for (;;) {
        const tok = peek();
        if (tok && tok.t === 'ref' && tok.c2 != null) { p++; list.push({ range: refValues(tok) }); }
        else list.push({ value: expr() });
        if (isOp(',')) { p++; continue; }
        if (isOp(')')) { p++; return list; }
        throw new Error('괄호 오류');
      }
    }

    const nums = list => list.flatMap(a => (a.range ? a.range.filter(x => typeof x === 'number') : [toNum(a.value)]));
    const FUNCS = {
      SUM: l => nums(l).reduce((s, x) => s + x, 0),
      AVERAGE: l => { const n = nums(l); return n.length ? n.reduce((s, x) => s + x, 0) / n.length : ERR; },
      MIN: l => { const n = nums(l); return n.length ? Math.min(...n) : 0; },
      MAX: l => { const n = nums(l); return n.length ? Math.max(...n) : 0; },
      COUNT: l => nums(l).length,
      ABS: l => Math.abs(toNum(l[0].value)),
      ROUND: l => { const d = l[1] ? toNum(l[1].value) : 0; const f = Math.pow(10, d); return Math.round(toNum(l[0].value) * f) / f; },
    };

    function primary() {
      const tok = toks[p++];
      if (!tok) throw new Error('수식이 끝났습니다');
      if (tok.t === 'num' || tok.t === 'str') return tok.v;
      if (tok.t === 'ref') {
        if (tok.c2 != null) throw new Error('범위는 함수 안에서만');
        return refValues(tok)[0];
      }
      if (tok.t === 'func') {
        const fn = FUNCS[tok.name];
        if (!fn) throw new Error('지원하지 않는 함수: ' + tok.name);
        return fn(args());
      }
      if (tok.t === 'op' && tok.v === '(') { const v = expr(); if (!isOp(')')) throw new Error('괄호 오류'); p++; return v; }
      if (tok.t === 'op' && tok.v === '-') return -toNum(primary());
      if (tok.t === 'op' && tok.v === '+') return toNum(primary());
      throw new Error('수식 오류');
    }
    function postfix() { let v = primary(); while (isOp('%')) { p++; v = toNum(v) / 100; } return v; }
    function power() { let v = postfix(); while (isOp('^')) { p++; v = Math.pow(toNum(v), toNum(postfix())); } return v; }
    function term() {
      let v = power();
      while (isOp('*') || isOp('/')) {
        const op = toks[p++].v; const r = toNum(power());
        v = op === '*' ? toNum(v) * r : (r === 0 ? ERR : toNum(v) / r);
      }
      return v;
    }
    function add() {
      let v = term();
      while (isOp('+') || isOp('-')) { const op = toks[p++].v; const r = toNum(term()); v = op === '+' ? toNum(v) + r : toNum(v) - r; }
      return v;
    }
    function concat() { let v = add(); while (isOp('&')) { p++; v = String(v == null ? '' : v) + String(add()); } return v; }
    function expr() { return concat(); }

    const v = expr();
    if (p !== toks.length) throw new Error('수식 오류');
    if (typeof v === 'number' && !isFinite(v)) return ERR;
    return v;
  }

  function toNum(v) {
    if (v === ERR || (v && v.error)) throw new Error('#VALUE!');
    if (v === '' || v == null) return 0;
    if (typeof v === 'number') return v;
    if (typeof v === 'boolean') return v ? 1 : 0;
    const n = Number(v);
    if (isNaN(n)) throw new Error('#VALUE!');
    return n;
  }

  return { cellResult };
}

module.exports = { formatNumber, makeEvaluator, splitSections, tokenize };
