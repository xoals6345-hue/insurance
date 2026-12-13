/*
 * 파일 읽기: 엑셀(xlsx) → 셀 값 2차원 배열, PDF → 줄 단위 텍스트
 */
'use strict';
const ExcelJS = require('exceljs');

// exceljs 셀 값을 사람이 보는 값으로
function cellValue(v) {
  if (v == null) return '';
  if (v instanceof Date) return v;
  if (typeof v === 'object') {
    if ('result' in v) return cellValue(v.result);           // 수식
    if (Array.isArray(v.richText)) return v.richText.map(t => t.text).join('');
    if ('text' in v) return String(v.text);                    // 하이퍼링크
    if ('error' in v) return '';
    if ('sharedFormula' in v || 'formula' in v) return '';
  }
  return v;
}

async function loadWorkbook(buffer) {
  const wb = new ExcelJS.Workbook();
  try {
    await wb.xlsx.load(buffer);
  } catch (e) {
    throw new Error('엑셀(xlsx) 파일을 읽을 수 없습니다. .xls 파일은 엑셀에서 "다른 이름으로 저장 → .xlsx"로 바꿔 주세요. (' + e.message + ')');
  }
  return wb;
}

async function readExcel(buffer) {
  const wb = await loadWorkbook(buffer);
  return {
    type: 'excel',
    sheets: wb.worksheets.map(ws => {
      const rows = [];
      const colCount = ws.columnCount;
      ws.eachRow({ includeEmpty: true }, (row, r) => {
        const arr = [];
        for (let c = 1; c <= colCount; c++) arr.push(cellValue(row.getCell(c).value));
        rows[r - 1] = arr;
      });
      for (let i = 0; i < rows.length; i++) if (!rows[i]) rows[i] = [];
      return { name: ws.name, rows };
    }),
  };
}

let pdfjsPromise = null;
function pdfjs() {
  if (!pdfjsPromise) pdfjsPromise = import('pdfjs-dist/legacy/build/pdf.mjs');
  return pdfjsPromise;
}

// PDF 텍스트를 줄 단위로 재구성 (같은 높이의 글자 조각을 왼쪽→오른쪽으로 이어 붙임)
async function readPdf(buffer) {
  const lib = await pdfjs();
  let doc;
  let task;
  try {
    task = lib.getDocument({
      data: new Uint8Array(buffer),
      isEvalSupported: false,
      disableFontFace: true,
      useSystemFonts: false,
      verbosity: 0,
    });
    doc = await task.promise;
  } catch (e) {
    throw new Error('PDF 파일을 읽을 수 없습니다 (암호가 걸린 파일이면 해제 후 넣어 주세요): ' + e.message);
  }
  const pages = [];
  for (let p = 1; p <= doc.numPages; p++) {
    const page = await doc.getPage(p);
    const content = await page.getTextContent();
    const items = content.items
      .filter(it => it.str && it.str.trim() !== '')
      .map(it => ({ str: it.str, x: it.transform[4], y: it.transform[5], w: it.width || 0, h: Math.abs(it.transform[3]) || 10 }));
    items.sort((a, b) => b.y - a.y || a.x - b.x);
    const lines = [];
    for (const it of items) {
      const line = lines.find(l => Math.abs(l.y - it.y) <= Math.max(2, it.h * 0.4));
      if (line) line.items.push(it);
      else lines.push({ y: it.y, items: [it] });
    }
    lines.sort((a, b) => b.y - a.y);
    pages.push({
      page: p,
      lines: lines.map(l => {
        l.items.sort((a, b) => a.x - b.x);
        let out = '';
        let prevEnd = null;
        for (const it of l.items) {
          if (prevEnd != null) {
            const gap = it.x - prevEnd;
            out += gap > it.h * 1.5 ? '  ' : gap > it.h * 0.15 ? ' ' : '';
          }
          out += it.str;
          prevEnd = it.x + it.w;
        }
        return out.replace(/\s+$/, '');
      }).filter(Boolean),
    });
    page.cleanup();
  }
  await task.destroy();
  if (pages.every(p => p.lines.length === 0)) {
    throw new Error('PDF에서 글자를 찾지 못했습니다. 스캔(사진) PDF는 글자 인식(OCR)이 된 파일이 필요합니다.');
  }
  return { type: 'pdf', pages, text: pages.map(p => p.lines.join('\n')).join('\n') };
}

function detectType(filename, buffer) {
  const name = String(filename || '').toLowerCase();
  if (name.endsWith('.pdf') || buffer.slice(0, 4).toString() === '%PDF') return 'pdf';
  if (name.endsWith('.xlsx') || name.endsWith('.xlsm') || (buffer[0] === 0x50 && buffer[1] === 0x4b)) return 'excel';
  if (name.endsWith('.xls')) throw new Error('.xls(구버전) 파일은 엑셀에서 .xlsx로 저장한 뒤 넣어 주세요.');
  throw new Error('PDF 또는 엑셀(.xlsx) 파일만 넣을 수 있습니다.');
}

async function readFile(filename, buffer) {
  return detectType(filename, buffer) === 'pdf' ? readPdf(buffer) : readExcel(buffer);
}

module.exports = { readExcel, readPdf, readFile, detectType, loadWorkbook, cellValue };
