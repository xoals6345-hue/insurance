/*
 * 규칙(룰셋)에 따라 추출한 데이터를 양식 열에 맞춰 정리하고 엑셀로 저장
 *
 * 룰셋 예시는 server/defaults/rules.json 참고.
 */
'use strict';
const ExcelJS = require('exceljs');
const { loadWorkbook, cellValue } = require('./extract');

// ── 값 변환 ──────────────────────────────────────────────────
// "1억 5,000만원" "5천만원" "3,000만원" "300,000원" → 원
function parseKoreanMoney(input) {
  if (input == null || input === '') return null;
  if (typeof input === 'number') return input;
  let s = String(input).replace(/[,\s]/g, '').replace(/원$/, '');
  if (!s) return null;
  const units = { '조': 1e12, '억': 1e8, '천만': 1e7, '백만': 1e6, '십만': 1e5, '만': 1e4, '천': 1e3 };
  if (/^-?\d+(\.\d+)?$/.test(s)) return Number(s);
  let total = 0;
  let matched = false;
  const re = /(\d+(?:\.\d+)?)(조|억|천만|백만|십만|만|천)/g;
  let m;
  let last = 0;
  while ((m = re.exec(s))) {
    total += Number(m[1]) * units[m[2]];
    matched = true;
    last = re.lastIndex;
  }
  const rest = s.slice(last);
  if (rest && /^\d+(\.\d+)?$/.test(rest)) { total += Number(rest); matched = true; }
  else if (rest) return matched ? total : null;
  return matched ? total : null;
}

function pad(n) { return String(n).padStart(2, '0'); }

function toDateString(v) {
  if (v instanceof Date && !isNaN(v)) {
    // 엑셀 날짜는 UTC 자정으로 들어옴
    return v.getUTCFullYear() + '-' + pad(v.getUTCMonth() + 1) + '-' + pad(v.getUTCDate());
  }
  if (typeof v === 'number' && v > 59 && v < 80000) {
    // 엑셀 일련번호
    const d = new Date(Date.UTC(1899, 11, 30) + v * 86400000);
    return toDateString(d);
  }
  const s = String(v == null ? '' : v).trim();
  let m = s.match(/^(\d{4})[.\-/년\s]+(\d{1,2})[.\-/월\s]+(\d{1,2})/);
  if (m) return m[1] + '-' + pad(m[2]) + '-' + pad(m[3]);
  m = s.match(/^(\d{2})(\d{2})(\d{2})$/); // 880412
  if (m) {
    const yy = Number(m[1]);
    const year = yy > (new Date().getFullYear() % 100) ? 1900 + yy : 2000 + yy;
    return year + '-' + m[2] + '-' + m[3];
  }
  m = s.match(/^(\d{4})(\d{2})(\d{2})$/);
  if (m) return m[1] + '-' + m[2] + '-' + m[3];
  return s;
}

function toPhone(v) {
  let d = String(v == null ? '' : v).replace(/\D/g, '');
  if (d.length === 10 && d.startsWith('10')) d = '0' + d; // 엑셀이 앞 0을 지운 경우
  if (d.length === 11) return d.slice(0, 3) + '-' + d.slice(3, 7) + '-' + d.slice(7);
  if (d.length === 10) return d.startsWith('02') ? d.slice(0, 2) + '-' + d.slice(2, 6) + '-' + d.slice(6) : d.slice(0, 3) + '-' + d.slice(3, 6) + '-' + d.slice(6);
  return String(v == null ? '' : v).trim();
}

function transform(value, type) {
  const v = cellValue(value);
  switch (type) {
    case 'number': {
      if (typeof v === 'number') return v;
      const n = Number(String(v).replace(/[^\d.\-]/g, ''));
      return String(v).trim() === '' || isNaN(n) ? '' : n;
    }
    case 'won': { const n = parseKoreanMoney(v); return n == null ? '' : Math.round(n); }
    case 'manwon': { const n = parseKoreanMoney(v); return n == null ? '' : Math.round(n / 1e4 * 100) / 100; }
    case 'phone': return toPhone(v);
    case 'coverage': return cleanCoverageName(v);
    case 'date': return v === '' ? '' : toDateString(v);
    case 'gender': {
      const s = String(v).trim();
      if (/^(남|남자|M|male|1|3)$/i.test(s)) return '남';
      if (/^(여|여자|F|female|2|4)$/i.test(s)) return '여';
      return s;
    }
    default:
      if (v instanceof Date) return toDateString(v);
      return typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : v;
  }
}

// 담보·상품명 정리: 무배당/버전표기/(해약환급금…) 꼬리 제거. 줄바꿈으로 잘린 꼬리도 지움
function cleanCoverageName(v) {
  let s = String(v == null ? '' : v).replace(/\s+/g, ' ').trim();
  s = s.replace(/^\(?무\)?\s*배당\s*|^\(무\)\s*/, '');
  s = s.replace(/\((?:해약|무해약|저해약|납입면제|갱신|비갱신|세만기|년만기)[^)]*\)?.*$/, '');
  s = s.replace(/\(\s*\d+(?:\.\d+)+\s*\)/g, '');
  s = s.replace(/[_\s(]+$/, '');
  return s.trim();
}

const norm = s => String(s == null ? '' : s).replace(/[\s_\-·.()\[\]]/g, '').toLowerCase();

// ── 엑셀 입력 ────────────────────────────────────────────────
function pickSheet(extracted, sheetRule) {
  const sheets = extracted.sheets;
  if (sheetRule == null || sheetRule === '' || sheetRule === 'first') return sheets[0];
  if (typeof sheetRule === 'number') return sheets[sheetRule - 1];
  return sheets.find(s => s.name === sheetRule) || sheets.find(s => s.name.includes(sheetRule));
}

function findHeaderRow(rows, fields, explicit) {
  if (explicit) return explicit - 1;
  const aliasSet = new Set();
  Object.entries(fields).forEach(([name, f]) => [name].concat(f.aliases || []).forEach(a => aliasSet.add(norm(a))));
  let best = -1, bestScore = 0;
  rows.slice(0, 30).forEach((row, i) => {
    const score = (row || []).filter(c => aliasSet.has(norm(cellValue(c)))).length;
    if (score > bestScore) { best = i; bestScore = score; }
  });
  return best;
}

function organizeExcel(rule, extracted, fileName) {
  const ex = rule.excel || {};
  const fields = ex.fields || {};
  const warnings = [];
  const sheet = pickSheet(extracted, ex.sheet);
  if (!sheet) throw new Error(`시트를 찾지 못했습니다: ${ex.sheet}`);
  const hIdx = findHeaderRow(sheet.rows, fields, ex.headerRow);
  if (hIdx < 0) throw new Error('제목(헤더) 행을 찾지 못했습니다. 규칙의 aliases(열 이름 후보)를 파일의 열 이름에 맞게 추가하세요.');
  const header = (sheet.rows[hIdx] || []).map(c => norm(cellValue(c)));

  const colOf = {};
  Object.entries(fields).forEach(([name, f]) => {
    if (f.value != null || f.from === 'fileName') return;
    const cands = [name].concat(f.aliases || []).map(norm);
    let idx = header.findIndex(h => cands.includes(h));
    if (idx < 0) idx = header.findIndex(h => h && cands.some(c => c && (h.includes(c) || c.includes(h))));
    if (idx >= 0) colOf[name] = idx;
    else if (f.required) warnings.push(`필수 열 "${name}"을(를) 찾지 못했습니다.`);
  });

  const rows = [];
  for (let r = hIdx + 1; r < sheet.rows.length; r++) {
    const src = sheet.rows[r] || [];
    if (src.every(c => cellValue(c) === '' || cellValue(c) == null)) continue;
    const out = {};
    Object.entries(fields).forEach(([name, f]) => {
      if (f.value != null) out[name] = f.value;
      else if (f.from === 'fileName') out[name] = fileName || '';
      else out[name] = colOf[name] != null ? transform(src[colOf[name]], f.type) : '';
    });
    rows.push(out);
  }
  return { rows, warnings, matchedColumns: Object.fromEntries(Object.entries(colOf).map(([k, i]) => [k, cellValue(sheet.rows[hIdx][i])])) };
}

// ── PDF 입력 ─────────────────────────────────────────────────
function compile(pattern, flags) {
  try {
    return new RegExp(pattern, flags);
  } catch (e) {
    throw new Error(`정규식 오류 "${pattern}": ${e.message}`);
  }
}

// pattern 은 문자열 또는 배열(앞에서부터 처음 맞는 것 사용)
function matchFirst(text, pattern, flags) {
  for (const p of [].concat(pattern || [])) {
    const m = text.match(compile(p, flags));
    if (m) return m;
  }
  return null;
}

function organizePdf(rule, extracted, fileName) {
  const pr = rule.pdf || {};
  const warnings = [];
  const lines = extracted.pages.flatMap(p => p.lines);
  const text = lines.join('\n');

  // 문서 단위 값 (모든 행에 공통으로 들어감)
  const docValues = {};
  Object.entries(pr.fields || {}).forEach(([name, f]) => {
    if (f.from === 'fileName') { docValues[name] = fileName || ''; return; }
    if (f.value != null) { docValues[name] = f.value; return; }
    const m = matchFirst(text, f.pattern, 'm');
    const raw = m ? (m.groups && m.groups.value != null ? m.groups.value : (m[1] != null ? m[1] : m[0])) : '';
    if (!m && f.required) warnings.push(`"${name}" 값을 문서에서 찾지 못했습니다.`);
    docValues[name] = transform(raw, f.type);
  });

  const rows = [];
  if (pr.items && pr.items.pattern) {
    const it = pr.items;
    const res = [].concat(it.pattern).map(p => compile(p, ''));
    // 표 칸 안에서 줄바꿈된 행: 이 패턴에 맞는 줄은 바로 앞 줄(항목이 아닌 줄)을 앞에 붙여 읽음
    const joinRe = it.joinPrevious ? compile(it.joinPrevious, '') : null;
    const joinIf = it.joinPreviousIf ? compile(it.joinPreviousIf, '') : null;
    const coalesce = it.coalesce || {};
    const include = (it.include || []).map(s => compile(s, ''));
    const exclude = (it.exclude || []).map(s => compile(s, ''));
    const types = it.types || {};
    const seen = new Set();
    let prevUnmatched = null;
    lines.forEach(orig => {
      let line = orig;
      if (joinRe && prevUnmatched != null && joinRe.test(orig) && (!joinIf || joinIf.test(prevUnmatched))) {
        line = prevUnmatched + ' ' + orig;
      }
      const skip = (include.length && !include.some(r => r.test(line))) || exclude.some(r => r.test(line));
      let m = null;
      if (!skip) for (const re of res) { m = line.match(re); if (m && m.groups) break; m = null; }
      if (!m) { prevUnmatched = orig; return; }
      prevUnmatched = null;
      const groups = Object.assign({}, m.groups);
      Object.entries(coalesce).forEach(([k, srcs]) => {
        const hit = [].concat(srcs).map(x => groups[x]).find(v => v != null && v !== '');
        [].concat(srcs).forEach(x => { if (x !== k) delete groups[x]; });
        groups[k] = hit == null ? '' : hit;
      });
      const row = Object.assign({}, docValues);
      Object.entries(groups).forEach(([k, v]) => { row[k] = transform(v == null ? '' : v, types[k]); });
      const key = JSON.stringify(row);
      if (it.dedupe !== false && seen.has(key)) return;
      seen.add(key);
      rows.push(row);
    });
    if (!rows.length) warnings.push('규칙에 맞는 항목 줄을 찾지 못했습니다. "원문 보기"로 줄 모양을 확인하고 items.pattern 을 조정하세요.');
  } else {
    rows.push(docValues);
  }
  return { rows, warnings };
}

// ── 공통 ─────────────────────────────────────────────────────
function postProcess(rule, rows) {
  const post = rule.post || {};
  let out = rows;
  if (post.skipEmpty) {
    const keys = [].concat(post.skipEmpty);
    out = out.filter(r => keys.every(k => r[k] !== '' && r[k] != null));
  }
  if (post.dedupeBy) {
    const keys = [].concat(post.dedupeBy);
    const seen = new Set();
    out = out.filter(r => {
      const k = keys.map(x => r[x]).join('|');
      if (!k.replace(/\|/g, '')) return true;
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    });
  }
  if (post.sortBy) {
    const k = post.sortBy;
    out = out.slice().sort((a, b) => String(a[k]).localeCompare(String(b[k]), 'ko', { numeric: true }));
  }
  return out;
}

function columnsOf(rule) {
  if (rule.output && Array.isArray(rule.output.columns) && rule.output.columns.length) return rule.output.columns;
  const src = rule.input === 'pdf'
    ? Object.keys((rule.pdf || {}).fields || {}).concat(Object.keys(((rule.pdf || {}).items || {}).types || {}))
    : Object.keys((rule.excel || {}).fields || {});
  return Array.from(new Set(src));
}

/**
 * files: [{ name, extracted }]  (extract.readFile 결과)
 */
function organize(rule, files) {
  if (!rule) throw new Error('규칙을 선택하세요.');
  const columns = columnsOf(rule);
  let rows = [];
  const warnings = [];
  const details = [];
  files.forEach(f => {
    if (rule.input && rule.input !== f.extracted.type) {
      warnings.push(`${f.name}: 이 규칙은 ${rule.input === 'pdf' ? 'PDF' : '엑셀'} 전용입니다.`);
      return;
    }
    const res = f.extracted.type === 'pdf' ? organizePdf(rule, f.extracted, f.name) : organizeExcel(rule, f.extracted, f.name);
    res.warnings.forEach(w => warnings.push(`${f.name}: ${w}`));
    details.push({ file: f.name, rows: res.rows.length, matchedColumns: res.matchedColumns });
    rows = rows.concat(res.rows);
  });
  rows = postProcess(rule, rows);
  const labels = (rule.output && rule.output.labels) || {};
  const headers = columns.map(c => labels[c] || c);
  return { columns, headers, rows: rows.map(r => columns.map(c => (r[c] == null ? '' : r[c]))), objects: rows, warnings, details };
}

// ── 엑셀 출력 ────────────────────────────────────────────────
/**
 * templateBuffer 가 있으면 그 양식 파일의 제목 행 아래에 값을 채웁니다.
 * (열 순서는 양식의 제목 글자와 규칙의 열 이름을 맞춰서 결정)
 */
async function writeExcel(rule, result, templateBuffer) {
  const out = rule.output || {};
  let wb, ws, colIndex, startRow;
  if (templateBuffer) {
    wb = await loadWorkbook(templateBuffer);
    ws = out.templateSheet ? wb.getWorksheet(out.templateSheet) : wb.worksheets[0];
    if (!ws) throw new Error('양식 파일에서 시트를 찾지 못했습니다: ' + out.templateSheet);
    const headerRow = out.headerRow || 1;
    const header = [];
    ws.getRow(headerRow).eachCell({ includeEmpty: true }, (cell, c) => { header[c] = norm(cellValue(cell.value)); });
    const headers = result.headers || result.columns;
    colIndex = result.columns.map((name, j) => {
      const i = header.findIndex(h => h && (h === norm(name) || h === norm(headers[j])));
      return i > 0 ? i : null;
    });
    const missing = result.columns.filter((_, i) => colIndex[i] == null);
    if (missing.length === result.columns.length) throw new Error('양식의 제목 행에서 규칙의 열 이름을 하나도 찾지 못했습니다. headerRow 를 확인하세요.');
    result.warnings.push(...missing.map(m => `양식에 "${m}" 열이 없어 해당 값은 넣지 않았습니다.`));
    startRow = out.startRow || headerRow + 1;
    const styleRow = ws.getRow(startRow);
    const styles = {};
    styleRow.eachCell({ includeEmpty: true }, (cell, c) => { styles[c] = JSON.parse(JSON.stringify(cell.style || {})); });
    result.rows.forEach((vals, i) => {
      const row = ws.getRow(startRow + i);
      vals.forEach((v, j) => {
        if (colIndex[j] == null) return;
        const cell = row.getCell(colIndex[j]);
        cell.value = v === '' ? null : v;
        if (styles[colIndex[j]]) cell.style = JSON.parse(JSON.stringify(styles[colIndex[j]]));
      });
      if (styleRow.height) row.height = styleRow.height;
      row.commit();
    });
  } else {
    wb = new ExcelJS.Workbook();
    ws = wb.addWorksheet(out.sheetName || '정리결과');
    ws.addRow(result.headers || result.columns);
    const h = ws.getRow(1);
    h.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    h.alignment = { vertical: 'middle', horizontal: 'center' };
    h.eachCell(c => {
      c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1F5FBF' } };
      c.border = { bottom: { style: 'thin', color: { argb: 'FF999999' } } };
    });
    result.rows.forEach(r => ws.addRow(r.map(v => (v === '' ? null : v))));
    const types = Object.assign({}, ((rule.excel || {}).fields) ? Object.fromEntries(Object.entries(rule.excel.fields).map(([k, f]) => [k, f.type])) : {},
      ((rule.pdf || {}).fields) ? Object.fromEntries(Object.entries(rule.pdf.fields).map(([k, f]) => [k, f.type])) : {},
      (((rule.pdf || {}).items) || {}).types || {});
    result.columns.forEach((name, i) => {
      const col = ws.getColumn(i + 1);
      const maxLen = Math.max(String(name).length * 2, ...result.rows.map(r => String(r[i] == null ? '' : r[i]).length * 1.6));
      col.width = Math.min(Math.max(8, maxLen + 2), 60);
      if (types[name] === 'won' || types[name] === 'number') col.numFmt = '#,##0';
      if (types[name] === 'manwon') col.numFmt = '#,##0.##';
    });
    ws.views = [{ state: 'frozen', ySplit: 1 }];
    if (result.rows.length) ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: result.columns.length } };
  }
  return Buffer.from(await wb.xlsx.writeBuffer());
}

function validateRule(rule) {
  const errs = [];
  if (!rule || typeof rule !== 'object') return ['규칙이 비어 있습니다.'];
  if (!rule.id || !/^[\w\-가-힣]+$/.test(rule.id)) errs.push('id 는 영문·숫자·한글·-·_ 만 쓸 수 있습니다.');
  if (!rule.name) errs.push('name(이름)을 입력하세요.');
  if (!['excel', 'pdf'].includes(rule.input)) errs.push('input 은 "excel" 또는 "pdf" 입니다.');
  if (rule.input === 'excel' && !(rule.excel && rule.excel.fields && Object.keys(rule.excel.fields).length)) errs.push('excel.fields 에 열 규칙을 넣으세요.');
  if (rule.input === 'pdf' && !(rule.pdf && (rule.pdf.fields || rule.pdf.items))) errs.push('pdf.fields 또는 pdf.items 를 넣으세요.');
  const patterns = [];
  if (rule.pdf) {
    Object.values(rule.pdf.fields || {}).forEach(f => f.pattern && patterns.push(...[].concat(f.pattern)));
    const it = rule.pdf.items;
    if (it) patterns.push(...[].concat(it.pattern || []), ...(it.include || []), ...(it.exclude || []), it.joinPrevious, it.joinPreviousIf);
  }
  patterns.filter(Boolean).forEach(p => { try { new RegExp(p); } catch (e) { errs.push(`정규식 오류: ${p}`); } });
  return errs;
}

module.exports = {
  cleanCoverageName, organize, writeExcel, parseKoreanMoney, transform, toDateString, toPhone, validateRule, columnsOf };
