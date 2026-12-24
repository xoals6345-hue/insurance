#!/usr/bin/env node
/*
 * 보험영업 업무도우미 MCP 서버 (stdio)
 * Claude Code / Claude Desktop 에서 규칙 정리·엑셀 캡처·키워드 메시지를 쓸 수 있게 합니다.
 * 데이터는 로컬 서버(npm start)와 같은 data 폴더를 씁니다.
 */
'use strict';
const fs = require('fs');
const path = require('path');
const { McpServer } = require('@modelcontextprotocol/sdk/server/mcp.js');
const { StdioServerTransport } = require('@modelcontextprotocol/sdk/server/stdio.js');
const { z } = require('zod');
const store = require('./lib/store');
const extract = require('./lib/extract');
const organize = require('./lib/organize');
const capture = require('./lib/capture');
const messaging = require('./lib/messaging');
const customersLib = require('./lib/customers');
const closing = require('./lib/closing');
const closingAssets = require('./lib/closing-assets');
const consult = require('./lib/consult');
const transcriber = require('./lib/transcribe');
const Core = require('../js/core.js');

const today = () => Core.toISODate(new Date());
const text = (obj) => ({ content: [{ type: 'text', text: typeof obj === 'string' ? obj : JSON.stringify(obj, null, 2) }] });
const fail = (msg) => ({ isError: true, content: [{ type: 'text', text: msg }] });

function readLocal(p, exts) {
  const abs = path.resolve(p);
  if (exts && !exts.some(e => abs.toLowerCase().endsWith(e))) throw new Error(`${exts.join('/')} 파일만 읽을 수 있습니다: ${abs}`);
  if (!fs.existsSync(abs)) throw new Error('파일이 없습니다: ' + abs);
  return { abs, buffer: fs.readFileSync(abs) };
}

function wrap(fn) {
  return async (args) => {
    try { return await fn(args || {}); } catch (e) { return fail(e.message || String(e)); }
  };
}

const server = new McpServer({ name: 'insurance-workbench', version: '1.0.0' });

// ── 고객 ────────────────────────────────────────────────────
server.registerTool('find_customers', {
  title: '고객 찾기',
  description: '업무도우미 고객 데이터에서 이름·연락처·태그로 고객을 찾습니다. query 를 비우면 전체(최대 200명)를 돌려줍니다.',
  inputSchema: { query: z.string().optional().describe('이름, 연락처 일부, 또는 태그') },
  annotations: { readOnlyHint: true },
}, wrap(async ({ query }) => {
  const q = String(query || '').trim();
  const list = store.read('customers').filter(c => !q || [c.name, c.phone, (c.tags || []).join(' ')].some(v => String(v || '').includes(q)));
  return text(list.slice(0, 200).map(c => ({ name: c.name, phone: c.phone, birth: c.birth, stage: c.stage, contractDate: c.contractDate, nextContact: c.nextContact, tags: c.tags })));
}));

server.registerTool('import_customers', {
  title: '고객 데이터 가져오기',
  description: '보험영업 기반관리(index.html)에서 저장한 백업 JSON 파일을 업무도우미 고객 데이터로 가져옵니다. 같은 연락처는 합칩니다.',
  inputSchema: { path: z.string().describe('백업 JSON 파일 경로'), mode: z.enum(['merge', 'replace']).optional() },
}, wrap(async ({ path: p, mode }) => {
  const { buffer } = readLocal(p, ['.json']);
  const backup = JSON.parse(buffer.toString('utf8'));
  const r = customersLib.importCustomers(store.read('customers'), { backup }, { mode: mode || 'merge', today: today() });
  store.write('customers', r.customers);
  return text({ added: r.added, updated: r.updated, total: r.customers.length, warnings: r.warnings });
}));

// ── 키워드 메시지 ─────────────────────────────────────────────
server.registerTool('list_message_keywords', {
  title: '메시지 키워드 목록',
  description: '키워드 메시지 양식(생일, 상령, 청구 등) 목록과 각 양식의 키워드·자동 대상·내용을 보여줍니다.',
  inputSchema: {},
  annotations: { readOnlyHint: true },
}, wrap(async () => text(store.read('message-templates').map(t => ({
  id: t.id, title: t.title, keywords: t.keywords,
  autoTarget: t.autoTarget ? messaging.AUTO_TARGETS[t.autoTarget].label : null, text: t.text,
})))));

server.registerTool('prepare_messages', {
  title: '키워드로 메시지 만들기',
  description: '키워드 명령(예: "생일", "상령", "청구 김하나", "지급 김하나 금액=30만원", "안부 #VIP")으로 고객별 메시지를 양식에 맞춰 만듭니다. 보내지는 않습니다. 결과의 text 와 phone 을 다른 MCP(메일·메신저 등)로 보낼 때 쓸 수 있습니다.',
  inputSchema: { command: z.string().describe('키워드 명령') },
  annotations: { readOnlyHint: true },
}, wrap(async ({ command }) => {
  const r = messaging.prepare(command, {
    templates: store.read('message-templates'), customers: store.read('customers'), today: today(), agent: store.read('settings').agent,
  });
  if (r.workflow === 'closing') r.next = `클로징 후속조치는 파일로 만듭니다. closing_followup 도구에 ${r.subject ? r.subject + '님의 ' : ''}보장분석표 엑셀 경로(와 새 계약 PDF 경로)를 넣어 실행하세요.`;
  return text(r);
}));

server.registerTool('send_messages', {
  title: '키워드 메시지 보내기',
  description: '키워드 명령으로 만든 메시지를 설정된 채널(kakaoMemo=카카오톡 나에게 보내기, solapi=알림톡·문자, webhook)로 보냅니다. 반드시 먼저 prepare_messages 결과를 사용자에게 보여주고 보내도 된다는 확인을 받은 뒤 confirm=true 로 호출하세요. confirm 이 없으면 미리보기만 합니다.',
  inputSchema: {
    command: z.string().describe('prepare_messages 에 썼던 키워드 명령'),
    channel: z.enum(['preview', 'kakaoMemo', 'solapi', 'webhook']).optional().describe('비우면 설정의 기본 채널'),
    only: z.array(z.string()).optional().describe('이 이름의 고객에게만 보냄'),
    confirm: z.boolean().optional().describe('사용자가 발송을 확인했을 때만 true'),
  },
  annotations: { destructiveHint: true, openWorldHint: true },
}, wrap(async ({ command, channel, only, confirm }) => {
  const settings = store.read('settings');
  const prepared = messaging.prepare(command, { templates: store.read('message-templates'), customers: store.read('customers'), today: today(), agent: settings.agent });
  let msgs = prepared.messages;
  if (only && only.length) msgs = msgs.filter(m => only.includes(m.name));
  const unfilled = msgs.filter(m => m.missing.length);
  if (unfilled.length) return fail(`채워지지 않은 빈칸이 있어 보내지 않았습니다: ${unfilled.map(m => m.name + ' ' + m.missing.join(',')).join(' / ')}. 명령에 "빈칸=값"을 추가하세요.`);
  if (!msgs.length) return fail('보낼 고객이 없습니다. ' + prepared.warnings.join(' '));
  const ch = channel || settings.defaultChannel || 'preview';
  const out = await messaging.send({
    messages: msgs, channel: ch, settings, confirm: confirm === true, templateId: prepared.template.id,
    onKakaoTokens: tokens => {
      const s = store.read('settings');
      s.channels.kakaoMemo = Object.assign({}, s.channels.kakaoMemo, { accessToken: tokens.access_token }, tokens.refresh_token ? { refreshToken: tokens.refresh_token } : {});
      store.write('settings', s);
    },
  });
  store.appendLog(out.log);
  return text({ channel: ch, confirmed: confirm === true, sent: out.sent, failed: out.failed, results: out.results, warnings: prepared.warnings,
    note: confirm === true ? undefined : '미리보기만 했습니다. 사용자 확인 후 confirm=true 로 다시 호출하세요.' });
}));

// ── 파일 정리 ────────────────────────────────────────────────
server.registerTool('list_rules', {
  title: '정리 규칙 목록',
  description: 'PDF·엑셀 정리 규칙 목록(id, 이름, 입력 종류, 출력 열)을 보여줍니다.',
  inputSchema: {},
  annotations: { readOnlyHint: true },
}, wrap(async () => text(store.read('rules').map(r => ({ id: r.id, name: r.name, input: r.input, description: r.description, columns: organize.columnsOf(r) })))));

server.registerTool('read_file_text', {
  title: '파일 원문 읽기',
  description: 'PDF는 줄 단위 텍스트, 엑셀은 시트별 처음 60행을 돌려줍니다. 정리 규칙(정규식·열 이름)을 만들거나 고칠 때 씁니다.',
  inputSchema: { path: z.string() },
  annotations: { readOnlyHint: true },
}, wrap(async ({ path: p }) => {
  const { abs, buffer } = readLocal(p, ['.pdf', '.xlsx', '.xlsm']);
  const ex = await extract.readFile(abs, buffer);
  return text(ex.type === 'pdf' ? { type: 'pdf', lines: ex.pages.flatMap(pg => pg.lines) }
    : { type: 'excel', sheets: ex.sheets.map(s => ({ name: s.name, rows: s.rows.slice(0, 60).map(r => r.map(v => (v instanceof Date ? organize.toDateString(v) : v))) })) });
}));

server.registerTool('organize_files', {
  title: 'PDF·엑셀 규칙대로 정리',
  description: '여러 PDF·엑셀 파일을 선택한 규칙으로 정리해 엑셀 파일로 저장합니다. formTemplate 에 data/templates 의 양식 파일 이름을 주면 그 양식에 채웁니다.',
  inputSchema: {
    ruleId: z.string(),
    paths: z.array(z.string()).min(1),
    outputPath: z.string().optional().describe('저장할 .xlsx 경로 (비우면 data/outputs)'),
    formTemplate: z.string().optional(),
    importToCustomers: z.boolean().optional().describe('결과에 "이름" 열이 있으면 고객 데이터로도 가져오기'),
  },
}, wrap(async ({ ruleId, paths, outputPath, formTemplate, importToCustomers }) => {
  const rule = store.read('rules').find(r => r.id === ruleId);
  if (!rule) throw new Error('규칙이 없습니다: ' + ruleId + ' (list_rules 로 확인)');
  const files = [];
  for (const p of paths) {
    const { abs, buffer } = readLocal(p, ['.pdf', '.xlsx', '.xlsm']);
    files.push({ name: path.basename(abs), extracted: await extract.readFile(abs, buffer) });
  }
  const result = organize.organize(rule, files);
  const tplName = formTemplate || (rule.output && rule.output.templateFile);
  const tplBuf = tplName ? fs.readFileSync(path.join(store.templatesDir(), store.safeName(tplName))) : null;
  const xlsx = await organize.writeExcel(rule, result, tplBuf);
  const out = outputPath ? path.resolve(outputPath) : path.join(store.outputsDir(), `${today()}_${ruleId}_${Date.now().toString(36)}.xlsx`);
  if (!out.toLowerCase().endsWith('.xlsx')) throw new Error('outputPath 는 .xlsx 로 끝나야 합니다.');
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, xlsx);
  let imported = null;
  if (importToCustomers && result.headers.includes('이름')) {
    const r = customersLib.importCustomers(store.read('customers'), { rows: result.objects }, { today: today() });
    store.write('customers', r.customers);
    imported = { added: r.added, updated: r.updated, total: r.customers.length };
  }
  return text({ output: out, total: result.rows.length, headers: result.headers, preview: result.rows.slice(0, 30), warnings: result.warnings, imported });
}));

// ── 엑셀 캡처 ────────────────────────────────────────────────
server.registerTool('list_capture_presets', {
  title: '엑셀 캡처 설정 목록',
  description: '카테고리별 엑셀 고정 캡처 설정(시트·범위·고정 파일 경로)을 보여줍니다.',
  inputSchema: {},
  annotations: { readOnlyHint: true },
}, wrap(async () => text(store.read('capture-presets'))));

const CAPTURE_CSS = () => fs.readFileSync(path.join(__dirname, '..', 'workbench', 'workbench.css'), 'utf8');
const pageHtml = (inner, css) => `<!DOCTYPE html><html><head><meta charset="utf-8"><style>${css} body{margin:0;background:#fff} #s{display:inline-block;padding:8px;background:#fff}</style></head><body><div id="s">${inner}</div></body></html>`;
function loadPlaywright() {
  try { return require('playwright'); } catch (e) { return null; }
}

server.registerTool('analyze_consultation', {
  title: '상담 녹음 분석',
  description: '상담 녹취를 8가지 항목(고객 니즈, 불만점, 이전 설계사에 대한 불만, 보험에 대한 생각, 가족력, 경제적인 상황, 보험료 납입 가능 금액, 원하는 방향)으로 정리합니다. path 에 .txt(녹취 글자) 또는 .wav(이 컴퓨터에서 Whisper로 변환, 밖으로 보내지 않음)를 주거나 text 로 녹취를 직접 줍니다. 결과의 draftCard 는 단어 규칙으로 찾은 초안이므로, transcript 를 읽고 항목마다 근거 문장을 확인해 다듬은 뒤 사용자에게 보여 주세요. 녹취에 없는 내용은 지어내지 말고 "녹음에 없음 — 다음 상담 때 확인"으로 두세요. mp3·m4a 는 업무도우미 화면 ④ 상담 녹음에서 변환하세요.',
  inputSchema: {
    path: z.string().optional().describe('녹취 .txt 또는 녹음 .wav 경로'),
    text: z.string().optional().describe('녹취 글자 (path 대신)'),
    customer: z.string().optional().describe('고객 이름'),
  },
}, wrap(async ({ path: p, text: t, customer }) => {
  let transcript = t || '';
  if (p) {
    if (/\.txt$/i.test(p)) transcript = readLocal(p, ['.txt']).buffer.toString('utf8');
    else if (/\.wav$/i.test(p)) transcript = await transcriber.transcribe(consult.decodeWav(readLocal(p, ['.wav']).buffer), { model: store.read('settings').consultModel || 'small' });
    else throw new Error('.txt 또는 .wav 만 읽을 수 있습니다. mp3·m4a 는 업무도우미 화면 ④ 상담 녹음에서 변환하세요.');
  }
  if (!transcript.trim()) throw new Error('녹취가 비어 있습니다. path 나 text 를 주세요.');
  const analysis = consult.analyze(transcript);
  return text({ customer: customer || '', draftCard: consult.formatCard(customer || '', analysis, today()), items: analysis.items, transcript });
}));

server.registerTool('save_consultation_summary', {
  title: '상담 요약 저장',
  description: '사용자가 확인한 상담 요약 카드를 업무도우미의 상담 기록에 저장하고, 같은 이름의 고객이 있으면 고객 메모에 한 줄 남깁니다. 사용자가 저장하라고 했을 때만 호출하세요.',
  inputSchema: { customer: z.string(), card: z.string() },
}, wrap(async ({ customer, card }) => {
  const list = store.read('consultations');
  const custs = store.read('customers');
  const c = custs.find(x => x.name === customer);
  list.push({ id: Date.now().toString(36), date: today(), name: customer, customerId: c ? c.id : null, card, transcript: '' });
  store.write('consultations', list.slice(-2000));
  if (c) {
    c.memo = [c.memo, `[상담 ${today()}] 요약은 업무도우미 ④ 상담 녹음 기록`].filter(Boolean).join('\n');
    store.write('customers', custs);
  }
  return text({ saved: true, customerFound: !!c });
}));

server.registerTool('closing_followup', {
  title: '클로징 후 후속조치',
  description: '"OOO님 클로징 후속조치" 요청에 씁니다. 보장분석표 엑셀(.xlsx)에서 구성원별 보장분석표(전)·(후)·보장차이 시트를 PNG로 저장하고, 카톡 공지 본문(청구서류 + 구성원별 월 납부 보험료·카드납 가능 금액 + 감액·면책 기간)과 인사 멘트를 만듭니다. 새 계약의 가입제안서·증권 PDF를 pdfPaths 로 주면 면책·감액 날짜를 계산합니다. 엑셀 원본은 고치지 않습니다. 결과의 warnings 를 사용자에게 꼭 알려 주세요.',
  inputSchema: {
    path: z.string().describe('보장분석표 엑셀(.xlsx) 경로'),
    pdfPaths: z.array(z.string()).optional().describe('새로 가입한 보험의 가입제안서·증권 PDF 경로들'),
    customer: z.string().optional().describe('요청한 고객 이름 (파일과 맞는지 확인용)'),
    outputDir: z.string().optional().describe('이미지를 저장할 폴더 (기본: 데이터 폴더/outputs/OOO님가정_후속조치_YYMMDD)'),
    baseMonth: z.string().optional().describe('기준월. 예: 26.11 (기본: 이번 달)'),
    contractDate: z.string().optional().describe('새 계약의 실제 계약일 YYYY-MM-DD (가입제안서 날짜와 다를 때)'),
  },
}, wrap(async ({ path: p, pdfPaths, customer, outputDir, baseMonth, contractDate }) => {
  const { abs, buffer } = readLocal(p, ['.xlsx', '.xlsm']);
  const pdfs = [];
  for (const pp of pdfPaths || []) {
    const f = readLocal(pp, ['.pdf']);
    pdfs.push({ name: path.basename(f.abs), extracted: await extract.readPdf(f.buffer) });
  }
  const vars = {};
  if (baseMonth) vars.기준월 = baseMonth;
  if (contractDate) vars.계약일 = contractDate;
  const r = await closing.build({ workbook: buffer, pdfs, config: store.read('closing'), today: today(), vars });
  if (customer && !path.basename(abs).includes(customer) && !r.members.some(m => m.name === customer)) {
    r.warnings.unshift(`요청한 고객(${customer}님)과 파일(${path.basename(abs)})이 맞지 않는 것 같습니다.`);
  }
  const stamp = today().slice(2).replace(/-/g, '');
  const dir = outputDir ? path.resolve(outputDir) : path.join(store.outputsDir(), `${r.representative}님${r.members.length > 1 ? '가정' : ''}_후속조치_${stamp}`);
  fs.mkdirSync(dir, { recursive: true });
  const css = CAPTURE_CSS();
  const LABEL = { before: '전', after: '후', diff: '차이' };
  const files = [];
  const pw = loadPlaywright();
  const browser = pw ? await pw.chromium.launch() : null;
  try {
    for (const m of r.members) {
      for (const k of ['before', 'after', 'diff']) {
        if (!m.sheets[k]) continue;
        const cap = await capture.renderRange(buffer, { sheet: m.sheets[k], range: 'print' });
        const stem = path.join(dir, `${m.name}님_보장분석_${LABEL[k]}_${stamp}`);
        if (browser) {
          const page = await browser.newPage({ deviceScaleFactor: 2 });
          await page.setContent(pageHtml(cap.html, css));
          await (await page.$('#s')).screenshot({ path: stem + '.png' });
          await page.close();
          files.push(stem + '.png');
        } else {
          fs.writeFileSync(stem + '.html', pageHtml(cap.html, css));
          files.push(stem + '.html');
        }
      }
    }
  } finally { if (browser) await browser.close(); }
  const fixed = closingAssets.ordered();
  const assetFiles = fixed.items.map(a => { const to = path.join(dir, a.fileName); fs.copyFileSync(a.file, to); return to; });
  const mw = closingAssets.missingWarning(fixed.missing);
  if (mw) r.warnings.push(mw);
  fs.writeFileSync(path.join(dir, '공지_본문.txt'), r.notice + '\n');
  fs.writeFileSync(path.join(dir, '인사_멘트.txt'), r.greeting + '\n');
  return text({
    folder: dir, images: [...assetFiles, ...files], notice: r.notice, greeting: r.greeting, warnings: r.warnings,
    members: r.members.map(m => ({ name: m.name, basis: m.basis, total: m.premiums && m.premiums.total, cardTotal: m.premiums && m.premiums.cardTotal, changes: m.changes })),
    order: '카톡 공지: 보험사 전화번호 → 명함 → 구성원별 전·후·차이 이미지 → 공지 본문, 그다음 인사 멘트',
  });
}));

server.registerTool('set_closing_asset', {
  title: '클로징 고정 이미지 등록',
  description: '클로징 후속조치 공지 세트 맨 앞에 매번 붙는 고정 이미지(phone=보험사 전화번호, cardFront=명함 앞, cardBack=명함 뒤)를 등록합니다. PNG·JPG·WEBP. 한 번 등록하면 closing_followup 결과 폴더에 순서대로 복사됩니다. path 를 비우면 등록 상태만 보여 줍니다.',
  inputSchema: {
    slot: z.enum(['phone', 'cardFront', 'cardBack']).optional(),
    path: z.string().optional().describe('이미지 파일 경로'),
  },
}, wrap(async ({ slot, path: p }) => {
  if (slot && p) {
    const { buffer } = readLocal(p, ['.png', '.jpg', '.jpeg', '.webp']);
    closingAssets.save(slot, buffer);
  } else if (slot || p) {
    return fail('slot 과 path 를 함께 주세요.');
  }
  return text(closingAssets.list());
}));

server.registerTool('capture_excel', {
  title: '엑셀 고정 범위 캡처',
  description: '캡처 설정(presetId) 또는 직접 지정한 시트·범위로 엑셀의 고정 영역을 PNG 이미지로 저장합니다. 파일 경로를 비우면 설정의 고정 파일을 씁니다. 이 PC에 Playwright(크로미움)가 없으면 HTML 파일로 저장합니다.',
  inputSchema: {
    presetId: z.string().optional(),
    path: z.string().optional().describe('엑셀 파일 경로'),
    sheet: z.string().optional(),
    range: z.string().optional().describe('예: A1:H54'),
    outputPath: z.string().optional().describe('저장할 .png 경로'),
  },
}, wrap(async ({ presetId, path: p, sheet, range, outputPath }) => {
  const base = presetId ? store.read('capture-presets').find(x => x.id === presetId) : {};
  if (presetId && !base) throw new Error('캡처 설정이 없습니다: ' + presetId);
  const preset = Object.assign({ sheet: 'first', range: 'auto', scale: 2 }, base, sheet ? { sheet } : {}, range ? { range } : {});
  const src = p || preset.filePath;
  if (!src) throw new Error('엑셀 파일 경로(path)를 주거나 캡처 설정에 고정 파일 경로를 넣으세요.');
  const { abs, buffer } = readLocal(src, ['.xlsx', '.xlsm']);
  const r = await capture.renderRange(buffer, preset);
  const css = fs.readFileSync(path.join(__dirname, '..', 'workbench', 'workbench.css'), 'utf8');
  const html = `<!DOCTYPE html><html><head><meta charset="utf-8"><style>${css} body{margin:0;background:#fff} #s{display:inline-block;padding:8px;background:#fff}</style></head><body><div id="s">${r.html}</div></body></html>`;
  const stem = `${today()}_${(preset.name || path.basename(abs, path.extname(abs))).replace(/[\\/:*?"<>|\s]+/g, '_')}`;
  let out = outputPath ? path.resolve(outputPath) : path.join(store.outputsDir(), stem + '.png');
  let playwright = null;
  try { playwright = require('playwright'); } catch (e) { /* 없음 */ }
  if (playwright) {
    const browser = await playwright.chromium.launch();
    try {
      const page = await browser.newPage({ deviceScaleFactor: preset.scale || 2 });
      await page.setContent(html);
      await (await page.$('#s')).screenshot({ path: out });
    } finally { await browser.close(); }
    return text({ image: out, sheet: r.sheet, range: r.range, source: abs });
  }
  out = out.replace(/\.png$/i, '') + '.html';
  fs.writeFileSync(out, html);
  return text({ html: out, sheet: r.sheet, range: r.range, source: abs, note: 'Playwright 가 없어 HTML 로 저장했습니다. 업무도우미 화면(② 엑셀 캡처)에서 PNG 로 받을 수 있습니다.' });
}));

if (require.main === module) {
  server.connect(new StdioServerTransport()).catch(e => {
    console.error(e);
    process.exit(1);
  });
}

module.exports = { server };
