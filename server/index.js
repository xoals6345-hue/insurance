#!/usr/bin/env node
/*
 * 보험영업 업무도우미 — 로컬 서버
 *   npm start  →  http://localhost:3939
 * 이 컴퓨터(127.0.0.1)에서만 접속됩니다.
 */
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const store = require('./lib/store');
const extract = require('./lib/extract');
const organize = require('./lib/organize');
const capture = require('./lib/capture');
const messaging = require('./lib/messaging');
const customers = require('./lib/customers');
const closing = require('./lib/closing');
const closingAssets = require('./lib/closing-assets');
const consult = require('./lib/consult');
const transcriber = require('./lib/transcribe');
const Core = require('../js/core.js');

const PORT = Number(process.env.PORT) || 3939;
const HOST = '127.0.0.1';
const ROOT = path.join(__dirname, '..');
const MAX_BODY = 80 * 1024 * 1024;
const today = () => Core.toISODate(new Date());

const STATIC = {
  '/': path.join(ROOT, 'workbench', 'index.html'),
  '/style.css': path.join(ROOT, 'css', 'style.css'),
  '/workbench.css': path.join(ROOT, 'workbench', 'workbench.css'),
  '/workbench.js': path.join(ROOT, 'workbench', 'workbench.js'),
  '/vendor/html2canvas.min.js': path.join(ROOT, 'node_modules', 'html2canvas', 'dist', 'html2canvas.min.js'),
};
const MIME = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8' };

// ── 응답 도우미 ─────────────────────────────────────────────
function send(res, status, body, headers) {
  const isBuf = Buffer.isBuffer(body);
  const data = isBuf || typeof body === 'string' ? body : JSON.stringify(body);
  res.writeHead(status, Object.assign({
    'Content-Type': isBuf ? 'application/octet-stream' : typeof body === 'string' ? 'text/plain; charset=utf-8' : 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  }, headers || {}));
  res.end(data);
}

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', ch => {
      size += ch.length;
      if (size > MAX_BODY) { reject(new HttpError(413, '파일이 너무 큽니다 (최대 약 60MB).')); req.destroy(); return; }
      chunks.push(ch);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      if (!raw) return resolve({});
      try { resolve(JSON.parse(raw)); } catch (e) { reject(new HttpError(400, '요청 형식(JSON)이 올바르지 않습니다.')); }
    });
    req.on('error', reject);
  });
}

function decodeFiles(files) {
  if (!Array.isArray(files) || !files.length) throw new HttpError(400, '파일을 넣어 주세요.');
  return files.map(f => ({ name: store.safeName(f.name), buffer: Buffer.from(String(f.base64 || ''), 'base64') }));
}

// ── 보안: 다른 웹사이트가 이 서버를 몰래 호출하지 못하게 ──────────
function allowedHost(req) {
  const host = String(req.headers.host || '');
  return host === `localhost:${PORT}` || host === `127.0.0.1:${PORT}`;
}

function checkApiRequest(req) {
  if (!allowedHost(req)) throw new HttpError(403, '허용되지 않은 주소입니다.');
  const origin = req.headers.origin;
  if (origin && origin !== `http://localhost:${PORT}` && origin !== `http://127.0.0.1:${PORT}`) throw new HttpError(403, '허용되지 않은 출처입니다.');
  if (req.method !== 'GET' && req.headers['x-workbench'] !== '1') throw new HttpError(403, '업무도우미 화면에서만 호출할 수 있습니다.');
}

// ── 설정 (비밀값은 화면에 가려서 보냄) ─────────────────────────
const SECRET_KEYS = ['accessToken', 'refreshToken', 'apiSecret', 'clientSecret', 'apiKey', 'restApiKey'];
const MASK = '••••••';

function maskedSettings() {
  const s = JSON.parse(JSON.stringify(store.read('settings')));
  Object.values(s.channels || {}).forEach(ch => {
    SECRET_KEYS.forEach(k => { if (ch[k]) ch[k] = MASK + String(ch[k]).slice(-4); });
    if (ch.headers) ch.headers = Object.fromEntries(Object.keys(ch.headers).map(k => [k, MASK]));
  });
  return s;
}

function mergeSettings(incoming) {
  const cur = store.read('settings');
  const next = JSON.parse(JSON.stringify(cur));
  if (incoming.agent) next.agent = Object.assign({}, cur.agent, incoming.agent);
  if (incoming.defaultChannel) next.defaultChannel = incoming.defaultChannel;
  if (['base', 'small', 'medium'].includes(incoming.consultModel)) next.consultModel = incoming.consultModel;
  next.channels = next.channels || {};
  Object.entries(incoming.channels || {}).forEach(([name, ch]) => {
    if (!['kakaoMemo', 'solapi', 'webhook'].includes(name)) return;
    const base = Object.assign({}, next.channels[name]);
    Object.entries(ch || {}).forEach(([k, v]) => {
      if (typeof v === 'string' && v.startsWith(MASK)) return; // 가려진 값은 그대로 둠
      if (k === 'headers' && v && typeof v === 'object') {
        const h = Object.assign({}, base.headers);
        Object.entries(v).forEach(([hk, hv]) => { if (hv !== MASK) h[hk] = hv; });
        base.headers = h;
        return;
      }
      base[k] = v;
    });
    next.channels[name] = base;
  });
  return store.write('settings', next);
}

function state() {
  const settings = store.read('settings');
  return {
    rules: store.read('rules'),
    templates: messaging.withWorkflows(store.read('message-templates')),
    closing: store.read('closing'),
    closingAssets: closingAssets.list(),
    presets: store.read('capture-presets'),
    formTemplates: fs.readdirSync(store.templatesDir()).filter(f => f.endsWith('.xlsx')),
    customerCount: store.read('customers').length,
    channels: messaging.channelStatus(settings),
    settings: maskedSettings(),
    autoTargets: Object.fromEntries(Object.entries(messaging.AUTO_TARGETS).map(([k, v]) => [k, v.label])),
    dataDir: store.dataDir(),
    today: today(),
  };
}

const oauthStates = new Map();

// ── 라우터 ──────────────────────────────────────────────────
async function api(req, res, url) {
  checkApiRequest(req);
  const p = url.pathname;
  const m = req.method;
  const body = m === 'GET' ? {} : await readBody(req);

  if (p === '/api/state' && m === 'GET') return send(res, 200, state());

  // 규칙
  if (p === '/api/rules' && m === 'PUT') {
    if (!Array.isArray(body.rules)) throw new HttpError(400, 'rules 목록이 필요합니다.');
    const errs = body.rules.flatMap(r => organize.validateRule(r).map(e => `${r.name || r.id}: ${e}`));
    const ids = body.rules.map(r => r.id);
    if (new Set(ids).size !== ids.length) errs.push('id 가 겹치는 규칙이 있습니다.');
    if (errs.length) throw new HttpError(400, errs.join('\n'));
    return send(res, 200, store.write('rules', body.rules));
  }
  if (p === '/api/rules/reset' && m === 'POST') return send(res, 200, store.write('rules', store.readDefault('rules')));

  // 원문 보기
  if (p === '/api/extract' && m === 'POST') {
    const files = decodeFiles(body.files);
    const out = [];
    for (const f of files) {
      const ex = await extract.readFile(f.name, f.buffer);
      out.push(ex.type === 'pdf'
        ? { name: f.name, type: 'pdf', lines: ex.pages.flatMap(pg => pg.lines) }
        : { name: f.name, type: 'excel', sheets: ex.sheets.map(s => ({ name: s.name, rows: s.rows.slice(0, 60).map(r => r.map(v => (v instanceof Date ? organize.toDateString(v) : v))) })) });
    }
    return send(res, 200, { files: out });
  }

  // 정리
  if (p === '/api/organize' && m === 'POST') {
    const rule = (body.rule && typeof body.rule === 'object') ? body.rule : store.read('rules').find(r => r.id === body.ruleId);
    if (!rule) throw new HttpError(400, '규칙을 찾지 못했습니다.');
    const errs = organize.validateRule(rule);
    if (errs.length) throw new HttpError(400, errs.join('\n'));
    const files = decodeFiles(body.files);
    const extracted = [];
    for (const f of files) extracted.push({ name: f.name, extracted: await extract.readFile(f.name, f.buffer) });
    const result = organize.organize(rule, extracted);
    let templateBuffer = null;
    const tpl = body.formTemplate || (rule.output && rule.output.templateFile);
    if (tpl) {
      const tp = path.join(store.templatesDir(), store.safeName(tpl));
      if (!fs.existsSync(tp)) throw new HttpError(400, `양식 파일이 없습니다: ${tpl}`);
      templateBuffer = fs.readFileSync(tp);
    }
    const xlsx = await organize.writeExcel(rule, result, templateBuffer);
    const id = `${today()}_${store.safeName(rule.id).slice(0, 40)}_${crypto.randomBytes(3).toString('hex')}.xlsx`;
    fs.writeFileSync(path.join(store.outputsDir(), id), xlsx);
    return send(res, 200, { outputId: id, headers: result.headers, rows: result.rows.slice(0, 500), total: result.rows.length, objects: result.objects, warnings: result.warnings, details: result.details });
  }
  const outMatch = p.match(/^\/api\/outputs\/([^/]+)$/);
  if (outMatch && m === 'GET') {
    const name = store.safeName(decodeURIComponent(outMatch[1]));
    const fp = path.join(store.outputsDir(), name);
    if (!fs.existsSync(fp)) throw new HttpError(404, '파일이 없습니다.');
    return send(res, 200, fs.readFileSync(fp), {
      'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'Content-Disposition': `attachment; filename="${name.replace(/[^\x20-\x7e]/g, '_').replace(/"/g, '')}"; filename*=UTF-8''${encodeURIComponent(name)}`,
    });
  }

  // 양식(템플릿) 파일
  if (p === '/api/form-templates' && m === 'POST') {
    const [f] = decodeFiles([body.file]);
    if (extract.detectType(f.name, f.buffer) !== 'excel') throw new HttpError(400, '양식은 엑셀(.xlsx) 파일이어야 합니다.');
    await extract.readExcel(f.buffer);
    const name = f.name.toLowerCase().endsWith('.xlsx') ? f.name : f.name + '.xlsx';
    fs.writeFileSync(path.join(store.templatesDir(), name), f.buffer);
    return send(res, 200, { name });
  }
  if (p === '/api/form-templates/headers' && m === 'POST') {
    const fp = path.join(store.templatesDir(), store.safeName(body.name));
    if (!fs.existsSync(fp)) throw new HttpError(404, '양식 파일이 없습니다.');
    const ex = await extract.readExcel(fs.readFileSync(fp));
    const sheet = body.sheet ? ex.sheets.find(s => s.name === body.sheet) : ex.sheets[0];
    const row = (sheet.rows[(Number(body.headerRow) || 1) - 1] || []).map(v => String(extract.cellValue(v) || '').trim()).filter(Boolean);
    return send(res, 200, { sheet: sheet.name, sheets: ex.sheets.map(s => s.name), headers: row });
  }
  if (p === '/api/form-templates' && m === 'DELETE') {
    const fp = path.join(store.templatesDir(), store.safeName(body.name));
    if (fs.existsSync(fp)) fs.unlinkSync(fp);
    return send(res, 200, { ok: true });
  }

  // 캡처
  if (p === '/api/presets' && m === 'PUT') {
    if (!Array.isArray(body.presets)) throw new HttpError(400, 'presets 목록이 필요합니다.');
    body.presets.forEach(pr => {
      if (!pr.id || !pr.name) throw new HttpError(400, '프리셋마다 id 와 이름이 필요합니다.');
      if (pr.range && !['auto', 'print'].includes(pr.range)) capture.parseRange(pr.range);
      if (pr.filePath && !/\.xlsx$/i.test(pr.filePath)) throw new HttpError(400, `${pr.name}: 고정 파일 경로는 .xlsx 파일이어야 합니다.`);
    });
    return send(res, 200, store.write('capture-presets', body.presets));
  }
  if (p === '/api/capture' && m === 'POST') {
    const preset = body.preset || store.read('capture-presets').find(x => x.id === body.presetId);
    if (!preset) throw new HttpError(400, '캡처 설정을 선택하세요.');
    let buffer, source;
    if (body.file) {
      const [f] = decodeFiles([body.file]);
      buffer = f.buffer; source = f.name;
    } else if (preset.filePath) {
      if (!/\.xlsx$/i.test(preset.filePath)) throw new HttpError(400, '고정 파일 경로는 .xlsx 파일이어야 합니다.');
      if (!fs.existsSync(preset.filePath)) throw new HttpError(400, `고정 파일을 찾지 못했습니다: ${preset.filePath}`);
      buffer = fs.readFileSync(preset.filePath);
      source = path.basename(preset.filePath);
      const st = fs.statSync(preset.filePath);
      return send(res, 200, Object.assign(await capture.renderRange(buffer, preset), { source, modified: st.mtime.toISOString() }));
    } else {
      throw new HttpError(400, '엑셀 파일을 넣거나, 캡처 설정에 고정 파일 경로를 지정하세요.');
    }
    return send(res, 200, Object.assign(await capture.renderRange(buffer, preset), { source }));
  }

  // 고객
  if (p === '/api/customers' && m === 'GET') return send(res, 200, store.read('customers'));
  if (p === '/api/customers/import' && m === 'POST') {
    const result = customers.importCustomers(store.read('customers'), body, { mode: body.mode, today: today() });
    store.write('customers', result.customers);
    return send(res, 200, { added: result.added, updated: result.updated, total: result.customers.length, warnings: result.warnings });
  }
  if (p === '/api/customers/export' && m === 'GET') {
    return send(res, 200, JSON.stringify(customers.toBackup(store.read('customers')), null, 2), {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent('업무도우미_고객_' + today() + '.json')}`,
    });
  }
  if (p === '/api/customers' && m === 'DELETE') {
    store.write('customers', []);
    return send(res, 200, { ok: true });
  }

  // 메시지
  if (p === '/api/message-templates' && m === 'PUT') {
    if (!Array.isArray(body.templates)) throw new HttpError(400, 'templates 목록이 필요합니다.');
    const kw = new Map();
    body.templates.forEach(t => {
      if (!t.id || !t.title || !t.text) throw new HttpError(400, '템플릿마다 id, 제목, 내용이 필요합니다.');
      if (!Array.isArray(t.keywords) || !t.keywords.length) throw new HttpError(400, `${t.title}: 키워드를 하나 이상 넣으세요.`);
      t.keywords.forEach(k => {
        if (kw.has(k)) throw new HttpError(400, `키워드 "${k}"가 "${kw.get(k)}"와 "${t.title}"에 겹칩니다.`);
        kw.set(k, t.title);
      });
      if (t.autoTarget && !messaging.AUTO_TARGETS[t.autoTarget]) throw new HttpError(400, `${t.title}: 알 수 없는 자동 대상 ${t.autoTarget}`);
    });
    return send(res, 200, store.write('message-templates', body.templates));
  }
  if (p === '/api/message-templates/reset' && m === 'POST') return send(res, 200, store.write('message-templates', store.readDefault('message-templates')));
  if (p === '/api/messages/prepare' && m === 'POST') {
    try {
      return send(res, 200, messaging.prepare(body.command, {
        templates: store.read('message-templates'), customers: store.read('customers'), today: today(), agent: store.read('settings').agent,
      }));
    } catch (e) { throw new HttpError(400, e.message); }
  }
  if (p === '/api/messages/send' && m === 'POST') {
    const settings = store.read('settings');
    const out = await messaging.send({
      messages: body.messages, channel: body.channel, settings, confirm: body.confirm === true, templateId: body.templateId,
      onKakaoTokens: tokens => saveKakaoTokens(tokens),
    }).catch(e => { throw new HttpError(400, e.message); });
    store.appendLog(out.log);
    return send(res, 200, { results: out.results, sent: out.sent, failed: out.failed });
  }
  if (p === '/api/messages/log' && m === 'GET') return send(res, 200, store.read('send-log').slice(-300).reverse());

  // 상담 녹음 → 글자 → 8가지 항목 요약
  if (p === '/api/consult/transcribe' && m === 'POST') {
    const pcm = transcriber.pcm16ToFloat(body.pcm16);
    if (!pcm.length) throw new HttpError(400, '녹음 데이터가 비어 있습니다.');
    const text = await transcriber.transcribe(pcm, { model: body.model || (store.read('settings').consultModel || 'small') })
      .catch(e => { throw new HttpError(400, e.message); });
    return send(res, 200, { text });
  }
  if (p === '/api/consult/analyze' && m === 'POST') {
    const text = String(body.text || '');
    if (!text.trim()) throw new HttpError(400, '녹취 글자가 비어 있습니다.');
    const analysis = consult.analyze(text);
    return send(res, 200, { analysis, card: consult.formatCard(String(body.name || '').trim(), analysis, today()) });
  }
  if (p === '/api/consult/save' && m === 'POST') {
    const name = String(body.name || '').trim();
    if (!name) throw new HttpError(400, '고객 이름을 넣어 주세요.');
    const card = String(body.card || '');
    const list = store.read('consultations');
    const custs = store.read('customers');
    const c = custs.find(x => x.name === name);
    list.push({ id: crypto.randomBytes(6).toString('hex'), date: today(), name, customerId: c ? c.id : null, card, transcript: body.saveTranscript ? String(body.text || '') : '' });
    store.write('consultations', list.slice(-2000));
    if (c) {
      const budget = /보험료 납입 가능 금액 — ([^\n]+)/.exec(card);
      const line = `[상담 ${today()}] 요약은 업무도우미 ④ 상담 녹음 기록${budget ? ' / 납입 가능: ' + budget[1] : ''}`;
      c.memo = [c.memo, line].filter(Boolean).join('\n');
      store.write('customers', custs);
    }
    return send(res, 200, { saved: true, customerFound: !!c });
  }
  if (p === '/api/consult' && m === 'GET') return send(res, 200, store.read('consultations').slice(-200).reverse().map(x => ({ id: x.id, date: x.date, name: x.name, card: x.card })));

  // 클로징 후속조치
  if (p === '/api/closing' && m === 'POST') {
    if (!body.file) throw new HttpError(400, '보장분석표 엑셀(.xlsx)을 넣어 주세요.');
    const [wbFile] = decodeFiles([body.file]);
    if (!/\.xlsx$/i.test(wbFile.name)) throw new HttpError(400, '보장분석표는 .xlsx 파일이어야 합니다.');
    const pdfs = [];
    for (const f of (Array.isArray(body.pdfs) && body.pdfs.length ? decodeFiles(body.pdfs) : [])) {
      const ex = await extract.readFile(f.name, f.buffer).catch(e => { throw new HttpError(400, `${f.name}: ${e.message}`); });
      if (ex.type !== 'pdf') throw new HttpError(400, `${f.name}: PDF 파일만 넣어 주세요.`);
      pdfs.push({ name: f.name, extracted: ex });
    }
    const result = await closing.build({ workbook: wbFile.buffer, pdfs, config: store.read('closing'), today: today(), vars: body.vars || {} })
      .catch(e => { throw new HttpError(400, e.message); });
    const subject = String(body.subject || '').trim();
    if (subject && !wbFile.name.includes(subject) && !result.members.some(x => x.name === subject)) {
      result.warnings.unshift(`요청한 고객(${subject}님)과 파일(${wbFile.name})이 맞지 않는 것 같습니다. 파일을 확인하세요.`);
    }
    const LABEL = { before: '전', after: '후', diff: '차이' };
    result.captures = [];
    for (const mb of result.members) {
      for (const k of ['before', 'after', 'diff']) {
        if (!mb.sheets[k]) continue;
        const r = await capture.renderRange(wbFile.buffer, { sheet: mb.sheets[k], range: 'print' });
        result.captures.push({ member: mb.name, kind: LABEL[k], sheet: r.sheet, range: r.range, html: r.html, fileName: `${mb.name}님_보장분석_${LABEL[k]}_${today().slice(2).replace(/-/g, '')}.png` });
      }
    }
    const fixed = closingAssets.ordered();
    result.assets = fixed.items.map(a => ({ slot: a.slot, label: a.label, fileName: a.fileName, url: closingAssets.dataUrl(a) }));
    const mw = closingAssets.missingWarning(fixed.missing);
    if (mw) result.warnings.push(mw);
    result.source = wbFile.name;
    return send(res, 200, result);
  }
  if (p === '/api/closing-config' && m === 'PUT') {
    const cur = store.read('closing');
    const list = v => (Array.isArray(v) ? v : String(v || '').split(/[,，\n]/)).map(x => String(x).trim()).filter(Boolean);
    const next = {
      header: typeof body.header === 'string' ? body.header : cur.header,
      greeting: typeof body.greeting === 'string' ? body.greeting : cur.greeting,
      cardPayOk: body.cardPayOk != null ? list(body.cardPayOk) : cur.cardPayOk,
      cardPayNo: body.cardPayNo != null ? list(body.cardPayNo) : cur.cardPayNo,
    };
    store.write('closing', next);
    return send(res, 200, state());
  }
  if (p === '/api/closing-assets' && m === 'PUT') {
    const [f] = decodeFiles([body.file]);
    try { closingAssets.save(String(body.slot || ''), f.buffer); } catch (e) { throw new HttpError(400, e.message); }
    return send(res, 200, state());
  }
  if (p === '/api/closing-assets' && m === 'DELETE') {
    try { closingAssets.remove(String(url.searchParams.get('slot') || '')); } catch (e) { throw new HttpError(400, e.message); }
    return send(res, 200, state());
  }
  if (p === '/api/closing-assets/preview' && m === 'GET') {
    const a = closingAssets.ordered().items.find(x => x.slot === url.searchParams.get('slot'));
    return send(res, 200, { url: a ? closingAssets.dataUrl(a) : null });
  }
  if (p === '/api/closing-config/reset' && m === 'POST') { store.write('closing', store.readDefault('closing')); return send(res, 200, state()); }

  // 설정
  if (p === '/api/settings' && m === 'PUT') { mergeSettings(body); return send(res, 200, state()); }

  throw new HttpError(404, '없는 주소입니다: ' + m + ' ' + p);
}

function saveKakaoTokens(tokens) {
  const s = store.read('settings');
  s.channels = s.channels || {};
  s.channels.kakaoMemo = Object.assign({}, s.channels.kakaoMemo, { accessToken: tokens.access_token },
    tokens.refresh_token ? { refreshToken: tokens.refresh_token } : {});
  store.write('settings', s);
}

async function oauth(req, res, url) {
  if (!allowedHost(req)) throw new HttpError(403, '허용되지 않은 주소입니다.');
  const redirectUri = `http://localhost:${PORT}/oauth/kakao/callback`;
  const cfg = messaging.channelConfig(store.read('settings')).kakaoMemo;
  if (url.pathname === '/oauth/kakao/start') {
    if (!cfg.restApiKey) throw new HttpError(400, '채널 설정에서 카카오 REST API 키를 먼저 저장하세요.');
    const st = crypto.randomBytes(12).toString('hex');
    oauthStates.set(st, Date.now());
    res.writeHead(302, { Location: messaging.kakaoAuthorizeUrl(cfg.restApiKey, redirectUri, st) });
    return res.end();
  }
  if (url.pathname === '/oauth/kakao/callback') {
    const st = url.searchParams.get('state');
    if (!st || !oauthStates.has(st) || Date.now() - oauthStates.get(st) > 10 * 60 * 1000) throw new HttpError(400, '로그인 요청이 만료되었습니다. 다시 시도하세요.');
    oauthStates.delete(st);
    if (url.searchParams.get('error')) throw new HttpError(400, '카카오 로그인 취소: ' + url.searchParams.get('error_description'));
    const tokens = await messaging.kakaoExchangeCode({ restApiKey: cfg.restApiKey, clientSecret: cfg.clientSecret, redirectUri, code: url.searchParams.get('code') });
    saveKakaoTokens(tokens);
    return send(res, 200, '<!DOCTYPE html><meta charset="utf-8"><p>카카오톡 연결이 완료되었습니다. 이 창을 닫고 업무도우미로 돌아가세요.</p><script>setTimeout(()=>location.href="/#settings",1500)</script>', { 'Content-Type': 'text/html; charset=utf-8' });
  }
  throw new HttpError(404, '없는 주소입니다.');
}

function createServer() {
  return http.createServer(async (req, res) => {
    const url = new URL(req.url, `http://localhost:${PORT}`);
    try {
      if (url.pathname.startsWith('/api/')) return await api(req, res, url);
      if (url.pathname.startsWith('/oauth/')) return await oauth(req, res, url);
      const file = STATIC[url.pathname];
      if (req.method === 'GET' && file) {
        if (!allowedHost(req)) throw new HttpError(403, '허용되지 않은 주소입니다.');
        return send(res, 200, fs.readFileSync(file, 'utf8'), {
          'Content-Type': MIME[path.extname(file)],
          'Content-Security-Policy': "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'",
        });
      }
      throw new HttpError(404, '없는 주소입니다.');
    } catch (e) {
      const status = e.status || 500;
      if (status === 500) console.error(e);
      if (!res.headersSent) send(res, status, { error: e.message || String(e) });
    }
  });
}

if (require.main === module) {
  createServer().listen(PORT, HOST, () => {
    console.log(`\n  보험영업 업무도우미가 켜졌습니다 → http://localhost:${PORT}\n  데이터 폴더: ${store.dataDir()}\n  끄려면 Ctrl+C\n`);
  });
}

module.exports = { createServer, PORT };
