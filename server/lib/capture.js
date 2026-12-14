/*
 * 엑셀 시트의 고정 범위(예: A1:H54)를 서식(병합·글꼴·배경·테두리·열너비)을 살린 HTML 표로 변환
 * 화면에서 이 HTML 을 이미지(PNG)로 떠서 카톡·문자에 붙여 넣습니다.
 */
'use strict';
const { loadWorkbook, cellValue } = require('./extract');
const { formatNumber, makeEvaluator } = require('./xlformat');

// 기본 Office 테마 색 (theme 인덱스 0~9)
const THEME = ['FFFFFF', '000000', 'E7E6E6', '44546A', '4472C4', 'ED7D31', 'A5A5A5', 'FFC000', '5B9BD5', '70AD47'];
const INDEXED = { 8: '000000', 9: 'FFFFFF', 10: 'FF0000', 11: '00FF00', 12: '0000FF', 13: 'FFFF00', 14: 'FF00FF', 15: '00FFFF', 22: 'C0C0C0', 23: '808080', 64: null };

function colLetterToNum(s) {
  let n = 0;
  for (const ch of s.toUpperCase()) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n;
}

function numToColLetter(n) {
  let s = '';
  while (n > 0) { const m = (n - 1) % 26; s = String.fromCharCode(65 + m) + s; n = Math.floor((n - 1) / 26); }
  return s;
}

function parseRange(range) {
  const m = String(range || '').trim().toUpperCase().match(/^\$?([A-Z]{1,3})\$?(\d+)\s*:\s*\$?([A-Z]{1,3})\$?(\d+)$/);
  if (!m) throw new Error(`범위 형식이 올바르지 않습니다: "${range}" (예: A1:H54)`);
  const r = { c1: colLetterToNum(m[1]), r1: Number(m[2]), c2: colLetterToNum(m[3]), r2: Number(m[4]) };
  if (r.c1 > r.c2) [r.c1, r.c2] = [r.c2, r.c1];
  if (r.r1 > r.r2) [r.r1, r.r2] = [r.r2, r.r1];
  if ((r.r2 - r.r1 + 1) * (r.c2 - r.c1 + 1) > 20000) throw new Error('범위가 너무 큽니다 (최대 2만 칸).');
  return r;
}

function tint(hex, t) {
  if (!t) return hex;
  const rgb = [0, 2, 4].map(i => parseInt(hex.slice(i, i + 2), 16));
  const out = rgb.map(v => Math.round(t < 0 ? v * (1 + t) : v + (255 - v) * t));
  return out.map(v => Math.max(0, Math.min(255, v)).toString(16).padStart(2, '0')).join('').toUpperCase();
}

function color(c) {
  if (!c) return null;
  if (c.argb) {
    const a = c.argb.length === 8 ? c.argb.slice(2) : c.argb;
    return '#' + a;
  }
  if (c.theme != null && THEME[c.theme]) return '#' + tint(THEME[c.theme], c.tint);
  if (c.indexed != null && INDEXED[c.indexed]) return '#' + INDEXED[c.indexed];
  return null;
}

const BORDER = { thin: '1px solid', hair: '1px solid', dotted: '1px dotted', dashed: '1px dashed', dashDot: '1px dashed', dashDotDot: '1px dashed', mediumDashed: '2px dashed', mediumDashDot: '2px dashed', slantDashDot: '2px dashed', medium: '2px solid', thick: '3px solid', double: '3px double' };

function esc(s) {
  return String(s).replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
}

function pad(n) { return String(n).padStart(2, '0'); }

// 표시 형식 적용. v 는 이미 계산된 값(수식이면 결과)
function formatValue(v, numFmt) {
  v = cellValue(v);
  if (v && typeof v === 'object' && v.error) return v.error === '#VALUE!' ? '' : v.error;
  if (v instanceof Date) {
    const y = v.getUTCFullYear(), m = v.getUTCMonth() + 1, d = v.getUTCDate();
    const f = String(numFmt || '');
    if (/[년월일]/.test(f)) return `${y}년 ${m}월 ${d}일`;
    if (/yyyy\.mm\.dd|yyyy\\?\.mm/i.test(f)) return `${y}.${pad(m)}.${pad(d)}`;
    if (/yy\/m|m\/d/i.test(f)) return `${y}/${pad(m)}/${pad(d)}`;
    return `${y}-${pad(m)}-${pad(d)}`;
  }
  if (typeof v === 'number') return formatNumber(v, numFmt);
  if (typeof v === 'boolean') return v ? 'TRUE' : 'FALSE';
  return v == null ? '' : String(v);
}

function cellCss(cell, isNumber) {
  const st = cell.style || {};
  const css = [];
  const f = st.font || {};
  if (f.bold) css.push('font-weight:700');
  if (f.italic) css.push('font-style:italic');
  if (f.underline) css.push('text-decoration:underline');
  if (f.strike) css.push('text-decoration:line-through');
  if (f.size) css.push(`font-size:${(f.size * 4 / 3).toFixed(1)}px`);
  const fc = color(f.color);
  if (fc) css.push('color:' + fc);
  const fill = st.fill;
  if (fill && fill.type === 'pattern' && fill.pattern && fill.pattern !== 'none') {
    const bg = color(fill.fgColor) || color(fill.bgColor);
    if (bg) css.push('background:' + bg);
  } else if (fill && fill.type === 'gradient' && fill.stops && fill.stops[0]) {
    const bg = color(fill.stops[0].color);
    if (bg) css.push('background:' + bg);
  }
  const al = st.alignment || {};
  const h = al.horizontal === 'centerContinuous' ? 'center' : al.horizontal;
  css.push('text-align:' + (h && h !== 'general' && h !== 'fill' && h !== 'justify' && h !== 'distributed' ? h : (isNumber ? 'right' : 'left')));
  css.push('vertical-align:' + (al.vertical === 'top' ? 'top' : al.vertical === 'middle' || al.vertical === 'center' ? 'middle' : 'bottom'));
  css.push(al.wrapText ? 'white-space:pre-wrap;word-break:break-all' : 'white-space:nowrap');
  if (al.indent) css.push(`padding-left:${4 + al.indent * 8}px`);
  const b = st.border || {};
  [['top', b.top], ['right', b.right], ['bottom', b.bottom], ['left', b.left]].forEach(([side, bd]) => {
    if (bd && bd.style && BORDER[bd.style]) css.push(`border-${side}:${BORDER[bd.style]} ${color(bd.color) || '#000'}`);
  });
  return css.join(';');
}

/**
 * buffer: xlsx, preset: { sheet, range, gridlines }
 * 반환: { html, width, height, sheet, range }
 */
async function renderRange(buffer, preset) {
  const wb = await loadWorkbook(buffer);
  let ws;
  if (preset.sheet == null || preset.sheet === '' || preset.sheet === 'first') ws = wb.worksheets[0];
  else if (/^\d+$/.test(String(preset.sheet))) ws = wb.worksheets[Number(preset.sheet) - 1];
  else ws = wb.getWorksheet(preset.sheet) || wb.worksheets.find(w => w.name.includes(preset.sheet));
  if (!ws) throw new Error(`시트를 찾지 못했습니다: "${preset.sheet}". 파일의 시트: ${wb.worksheets.map(w => w.name).join(', ')}`);

  let rangeStr = preset.range;
  if (!rangeStr || rangeStr === 'auto' || rangeStr === 'print') {
    const pa = ws.pageSetup && ws.pageSetup.printArea;
    if (pa) rangeStr = pa.split(',')[0].replace(/^.*!/, '');
    else rangeStr = 'A1:' + numToColLetter(Math.max(ws.columnCount, 1)) + Math.max(ws.rowCount, 1);
  }
  const R = parseRange(rangeStr);
  const evaluator = makeEvaluator(wb, cellValue);
  const isFormula = v => v && typeof v === 'object' && !(v instanceof Date) && ('formula' in v || 'sharedFormula' in v);
  const valueOf = cell => (isFormula(cell.value) ? evaluator.cellResult(ws, Number(cell.row), Number(cell.col)) : cellValue(cell.value));

  // 병합 정보
  const merges = (ws.model.merges || []).map(parseRange);
  const covered = new Set();
  const spanAt = {};
  merges.forEach(m => {
    if (m.r2 < R.r1 || m.r1 > R.r2 || m.c2 < R.c1 || m.c1 > R.c2) return;
    const r1 = Math.max(m.r1, R.r1), c1 = Math.max(m.c1, R.c1), r2 = Math.min(m.r2, R.r2), c2 = Math.min(m.c2, R.c2);
    spanAt[r1 + ':' + c1] = { rows: r2 - r1 + 1, cols: c2 - c1 + 1, master: m.r1 + ':' + m.c1 };
    for (let r = r1; r <= r2; r++) for (let c = c1; c <= c2; c++) if (r !== r1 || c !== c1) covered.add(r + ':' + c);
  });

  const cols = [];
  for (let c = R.c1; c <= R.c2; c++) {
    const col = ws.getColumn(c);
    if (col.hidden) continue;
    const w = col.width || ws.properties.defaultColWidth || 8.43;
    cols.push({ c, px: Math.round(w * 7 + 5) });
  }
  const visibleCols = new Set(cols.map(x => x.c));
  const defaultRowPt = ws.properties.defaultRowHeight || 15;

  let height = 0;
  const trs = [];
  for (let r = R.r1; r <= R.r2; r++) {
    const row = ws.getRow(r);
    if (row.hidden) continue;
    const hpx = Math.round((row.height || defaultRowPt) * 4 / 3);
    height += hpx;
    const tds = [];
    for (const { c } of cols) {
      const key = r + ':' + c;
      if (covered.has(key)) continue;
      const span = spanAt[key];
      const cell = span ? ws.getCell(...span.master.split(':').map(Number)) : row.getCell(c);
      const raw = valueOf(cell);
      const text = formatValue(raw, cell.numFmt || (cell.style && cell.style.numFmt));
      let colspan = 1;
      if (span) {
        colspan = 0;
        for (let cc = c; cc < c + span.cols; cc++) if (visibleCols.has(cc)) colspan++;
      }
      const attrs = (span && span.rows > 1 ? ` rowspan="${span.rows}"` : '') + (colspan > 1 ? ` colspan="${colspan}"` : '');
      let css = cellCss(cell, typeof raw === 'number');
      // 엑셀처럼 줄바꿈 없는 글자는 오른쪽 빈 칸으로 넘쳐 보이게
      if (!span && typeof raw === 'string' && text && !/white-space:pre-wrap/.test(css) && /text-align:left/.test(css)) {
        const next = row.getCell(c + 1);
        const nextEmpty = c < R.c2 && !covered.has(r + ':' + (c + 1)) && !spanAt[r + ':' + (c + 1)] && (valueOf(next) === '' || valueOf(next) == null);
        if (nextEmpty) css += ';overflow:visible;position:relative;z-index:1';
        // 캡처 범위의 오른쪽 끝 칸이면 잘리지 않게 칸 안에서 줄바꿈
        else if (c === R.c2) css += ';white-space:normal;word-break:keep-all';
      }
      tds.push(`<td${attrs} style="${css}">${esc(text)}</td>`);
    }
    trs.push(`<tr style="height:${hpx}px">${tds.join('')}</tr>`);
  }
  const width = cols.reduce((s, x) => s + x.px, 0);
  const grid = preset.gridlines ? ' xl-grid' : '';
  const html = `<table class="xl-capture${grid}" style="width:${width}px">` +
    `<colgroup>${cols.map(x => `<col style="width:${x.px}px">`).join('')}</colgroup>` +
    `<tbody>${trs.join('')}</tbody></table>`;
  return { html, width, height, sheet: ws.name, range: rangeStr.toUpperCase(), sheets: wb.worksheets.map(w => w.name) };
}

module.exports = { renderRange, parseRange, formatValue, colLetterToNum, numToColLetter, color };
