/*
 * 키워드 메시지: "생일 김하나" 처럼 키워드 + 고객을 입력하면 양식에 맞춘 메시지를 만들고,
 * 설정한 채널(미리보기 / 카카오톡 나에게 보내기 / 솔라피 알림톡·문자 / 웹훅)로 보냅니다.
 */
'use strict';
const crypto = require('crypto');
const Core = require('../../js/core.js');

// ── 키워드 해석 ──────────────────────────────────────────────
const AUTO_TARGETS = {
  birthdayToday: { label: '오늘 생일인 고객', test: (c, t) => c.birth && Core.daysUntilBirthday(c.birth, t) === 0 },
  birthdayWeek: { label: '7일 안에 생일인 고객', test: (c, t) => c.birth && Core.daysUntilBirthday(c.birth, t) <= 7 },
  ageChangeSoon: {
    label: '30일 안에 보험나이가 바뀌는 상담 중 고객',
    test: (c, t) => {
      if (!c.birth || c.stage === 'contract' || c.stage === 'hold') return false;
      const d = Core.nextInsuranceAgeChange(c.birth, t);
      const n = d ? Core.daysBetween(t, d) : null;
      return n != null && n <= 30;
    },
  },
  anniversarySoon: {
    label: '14일 안에 계약 주년인 고객',
    test: (c, t) => {
      if (c.stage !== 'contract' || !c.contractDate) return false;
      const d = nextAnniversary(c.contractDate, t);
      return d && d.years >= 1 && d.days <= 14;
    },
  },
  followupToday: { label: '오늘까지 연락하기로 한 고객', test: (c, t) => c.nextContact && c.nextContact <= t },
};

function nextAnniversary(contractISO, todayISO) {
  const cd = Core.parseDate(contractISO), t = Core.parseDate(todayISO);
  if (!cd || !t) return null;
  let ann = new Date(t.getFullYear(), cd.getMonth(), cd.getDate());
  if (ann < t) ann = new Date(t.getFullYear() + 1, cd.getMonth(), cd.getDate());
  return { date: Core.toISODate(ann), days: Math.round((ann - t) / 86400000), years: ann.getFullYear() - cd.getFullYear() };
}

const OPT_OUT_TAGS = ['수신거부', '연락금지', '문자거부'];
const isOptOut = c => (c.tags || []).some(t => OPT_OUT_TAGS.includes(String(t).trim())) || c.messageOptOut === true;

function findTemplate(templates, word) {
  const w = String(word || '').replace(/^[\/!]/, '').trim();
  if (!w) return null;
  return templates.find(t => (t.keywords || []).includes(w) || t.id === w) || null;
}

/**
 * input 예: "생일 김하나", "상령", "청구 김하나 금액=30만원", "안부 #VIP", "감사 김하나, 이두리"
 */
function parseCommand(input, templates, customers, todayISO) {
  const warnings = [];
  const raw = String(input || '').trim();
  if (!raw) throw new Error('키워드를 입력하세요. 예: 생일 김하나');

  // key=value 변수
  const vars = {};
  let rest = raw.replace(/(\S+?)=("([^"]*)"|\S+)/g, (_, k, v, q) => { vars[k] = q != null ? q : v; return ' '; });

  // 키워드 찾기: 공백으로 나눈 단어 중 첫 일치, 없으면 앞부분 일치
  let template = null;
  const words = rest.split(/\s+/).filter(Boolean);
  for (const w of words) {
    template = findTemplate(templates, w);
    if (template) { rest = rest.replace(w, ' '); break; }
  }
  if (!template) {
    const all = templates.flatMap(t => (t.keywords || []).map(k => ({ k, t }))).sort((a, b) => b.k.length - a.k.length);
    const hit = all.find(x => rest.trim().replace(/^[\/!]/, '').startsWith(x.k));
    if (hit) { template = hit.t; rest = rest.trim().replace(/^[\/!]/, '').slice(hit.k.length); }
  }
  if (!template) {
    const list = templates.map(t => (t.keywords || [])[0]).filter(Boolean).join(', ');
    throw new Error(`키워드를 찾지 못했습니다. 사용할 수 있는 키워드: ${list}`);
  }

  // 파일로 일하는 키워드(예: 클로징 후속조치)는 고객 목록 대신 이름만 받아 둠
  if (template.workflow) {
    const words = rest.split(/\s+/).filter(w => w && !(template.keywords || []).includes(w) && !/^(후|후속|조치|후속조치|정리|해줘|정리해줘)$/.test(w));
    const subject = (words.find(w => /^[가-힣]{2,5}(님)?$/.test(w)) || '').replace(/님$/, '');
    return { template, targets: [], vars, warnings, autoLabel: null, workflow: template.workflow, subject };
  }

  // 대상 고객
  let targets = [];
  let remaining = ' ' + rest.replace(/[,，、]/g, ' ') + ' ';
  // #태그
  remaining = remaining.replace(/#(\S+)/g, (_, tag) => {
    const hit = customers.filter(c => (c.tags || []).includes(tag));
    if (!hit.length) warnings.push(`#${tag} 태그를 가진 고객이 없습니다.`);
    targets.push(...hit);
    return ' ';
  });
  if (/\s전체\s/.test(remaining)) {
    targets.push(...customers);
    remaining = remaining.replace(/\s전체\s/g, ' ');
  }
  // 이름 (긴 이름부터, 공백 포함 이름 허용)
  const byLen = customers.slice().sort((a, b) => b.name.length - a.name.length);
  for (const c of byLen) {
    if (!c.name) continue;
    const re = new RegExp('(^|\\s)' + c.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(님)?(?=\\s|$)');
    if (re.test(remaining)) {
      targets.push(c);
      remaining = remaining.replace(re, ' ');
    }
  }
  const useAuto = /\s오늘\s/.test(remaining);
  remaining = remaining.replace(/\s오늘\s/g, ' ');
  remaining.split(/\s+/).map(w => w.replace(/님$/, '')).filter(Boolean).forEach(w => {
    // 이름 일부만 입력한 경우 (예: "김하나" → "예시 김하나"), 한 명일 때만 인정
    const cands = customers.filter(c => c.name && c.name.includes(w));
    if (cands.length === 1) targets.push(cands[0]);
    else if (cands.length > 1) warnings.push(`"${w}"에 해당하는 고객이 여러 명입니다: ${cands.map(c => c.name).join(', ')} — 전체 이름으로 입력하세요.`);
    else warnings.push(`"${w}" 고객을 찾지 못했습니다.`);
  });
  remaining = remaining.replace(/\S+/g, w => (customers.some(c => c.name && c.name.includes(w.replace(/님$/, ''))) ? ' ' : w));

  let autoLabel = null;
  if (!targets.length && (useAuto || !remaining.trim())) {
    const auto = AUTO_TARGETS[template.autoTarget];
    if (auto) {
      targets = customers.filter(c => auto.test(c, todayISO));
      autoLabel = auto.label;
      if (!targets.length) warnings.push(`${auto.label}이(가) 없습니다.`);
    } else if (!warnings.length) {
      throw new Error(`보낼 고객 이름을 함께 입력하세요. 예: ${(template.keywords || [])[0]} 홍길동`);
    }
  }

  // 중복 제거 + 수신거부 제외
  const seen = new Set();
  targets = targets.filter(c => (seen.has(c.id) ? false : seen.add(c.id)));
  const skipped = targets.filter(isOptOut);
  skipped.forEach(c => warnings.push(`${c.name}님은 수신거부 고객이라 제외했습니다.`));
  targets = targets.filter(c => !isOptOut(c));

  return { template, targets, vars, warnings, autoLabel };
}

// ── 양식 채우기 ──────────────────────────────────────────────
function variablesFor(customer, ctx) {
  const t = ctx.today;
  const c = customer || {};
  const ann = c.contractDate ? nextAnniversary(c.contractDate, t) : null;
  const agent = ctx.agent || {};
  return Object.assign({
    이름: c.name || '',
    고객명: c.name || '',
    연락처: c.phone || '',
    직업: c.job || '',
    설계사: agent.name || '',
    설계사연락처: agent.phone || '',
    회사: agent.company || '',
    오늘: t,
    만나이: c.birth ? String(Core.age(c.birth, t)) : '',
    보험나이: c.birth ? String(Core.insuranceAge(c.birth, t)) : '',
    상령일: c.birth ? (Core.nextInsuranceAgeChange(c.birth, t) || '') : '',
    생일: c.birth ? c.birth.slice(5).replace('-', '월 ') + '일' : '',
    계약일: c.contractDate || '',
    계약주년: ann ? String(ann.years) : '',
    다음연락일: c.nextContact || '',
    소개자: c.referrer || '',
  }, ctx.vars || {});
}

function fill(text, vars) {
  const missing = new Set();
  const out = String(text || '').replace(/\{([^{}\s]+)\}/g, (m, k) => {
    if (vars[k] != null && vars[k] !== '') return vars[k];
    missing.add(k);
    return m;
  });
  return { text: out, missing: Array.from(missing) };
}

const BUILTIN_WORKFLOWS = [
  { id: 'closing-followup', title: '클로징 후 후속조치', keywords: ['클로징', '후속조치', '클로징후속조치'], workflow: 'closing', text: '보장분석표 엑셀(전·후·보장차이)로 캡처와 카톡 공지(청구서류 + 월 납부 보험료 + 감액·면책 기간), 인사 멘트를 만듭니다. 머리말·인사 멘트·카드납 보험사는 채널·설정에서 고칩니다.' },
];

// 예전에 저장한 양식 목록에도 파일 작업 키워드가 빠지지 않게
function withWorkflows(templates) {
  const list = (templates || []).slice();
  BUILTIN_WORKFLOWS.forEach(w => {
    if (list.some(t => t.workflow === w.workflow)) return;
    const used = new Set(list.flatMap(t => t.keywords || []));
    list.push(Object.assign({}, w, { keywords: w.keywords.filter(k => !used.has(k)) }));
  });
  return list;
}

function prepare(command, { templates, customers, today, agent }) {
  const parsed = parseCommand(command, withWorkflows(templates), customers, today);
  if (parsed.workflow) {
    return {
      template: { id: parsed.template.id, title: parsed.template.title, keywords: parsed.template.keywords },
      workflow: parsed.workflow,
      subject: parsed.subject,
      vars: parsed.vars,
      messages: [],
      warnings: parsed.warnings,
    };
  }
  const messages = parsed.targets.map(c => {
    const vars = variablesFor(c, { today, agent, vars: parsed.vars });
    const { text, missing } = fill(parsed.template.text, vars);
    const alimtalkVars = {};
    const at = parsed.template.alimtalk || {};
    Object.entries(at.variables || {}).forEach(([k, v]) => { alimtalkVars[k] = fill(v, vars).text; });
    return { customerId: c.id, name: c.name, phone: c.phone || '', text, missing, alimtalk: at.templateId ? { templateId: at.templateId, variables: alimtalkVars } : null };
  });
  messages.filter(m => m.missing.length).forEach(m => parsed.warnings.push(`${m.name}: 값이 없는 항목 ${m.missing.map(x => '{' + x + '}').join(', ')} — 보내기 전에 고쳐 주세요.`));
  return {
    template: { id: parsed.template.id, title: parsed.template.title, keywords: parsed.template.keywords },
    autoTarget: parsed.autoLabel,
    messages,
    warnings: parsed.warnings,
  };
}

// ── 채널 ─────────────────────────────────────────────────────
function maskPhone(p) {
  const d = String(p || '').replace(/\D/g, '');
  return d.length >= 8 ? d.slice(0, 3) + '-****-' + d.slice(-4) : (p ? '****' : '');
}

function channelConfig(settings) {
  const s = (settings && settings.channels) || {};
  const env = process.env;
  return {
    kakaoMemo: Object.assign({}, s.kakaoMemo, env.KAKAO_ACCESS_TOKEN ? { accessToken: env.KAKAO_ACCESS_TOKEN } : {},
      env.KAKAO_REST_API_KEY ? { restApiKey: env.KAKAO_REST_API_KEY } : {}),
    solapi: Object.assign({}, s.solapi, env.SOLAPI_API_KEY ? { apiKey: env.SOLAPI_API_KEY } : {},
      env.SOLAPI_API_SECRET ? { apiSecret: env.SOLAPI_API_SECRET } : {}, env.SOLAPI_FROM ? { from: env.SOLAPI_FROM } : {},
      env.SOLAPI_PFID ? { pfId: env.SOLAPI_PFID } : {}),
    webhook: Object.assign({}, s.webhook, env.MESSAGE_WEBHOOK_URL ? { url: env.MESSAGE_WEBHOOK_URL } : {}),
  };
}

function channelStatus(settings) {
  const c = channelConfig(settings);
  return {
    preview: { ready: true, label: '미리보기만 (보내지 않음)' },
    kakaoMemo: { ready: !!c.kakaoMemo.accessToken, label: '카카오톡 나에게 보내기 (내 카톡으로 받아 고객에게 전달)' },
    solapi: { ready: !!(c.solapi.apiKey && c.solapi.apiSecret && c.solapi.from), label: '솔라피 — 카카오 알림톡 / 문자(SMS·LMS)', alimtalk: !!c.solapi.pfId },
    webhook: { ready: !!c.webhook.url, label: '웹훅 (n8n·Make·Zapier 등 다른 서비스로 전달)' },
  };
}

async function kakaoRefresh(cfg, fetchImpl) {
  if (!cfg.refreshToken || !cfg.restApiKey) return null;
  const body = new URLSearchParams({ grant_type: 'refresh_token', client_id: cfg.restApiKey, refresh_token: cfg.refreshToken });
  if (cfg.clientSecret) body.set('client_secret', cfg.clientSecret);
  const res = await fetchImpl('https://kauth.kakao.com/oauth/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded;charset=utf-8' }, body });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.access_token) return null;
  return data;
}

async function sendKakaoMemo(messages, cfg, fetchImpl, onTokens) {
  const results = [];
  let token = cfg.accessToken;
  for (const m of messages) {
    let text = `[${m.name}님께 보낼 메시지${m.phone ? ' · ' + m.phone : ''}]\n${m.text}`;
    let note = '';
    if (text.length > 200) { text = text.slice(0, 199) + '…'; note = '카카오 나에게 보내기는 200자까지라 뒷부분이 잘렸습니다.'; }
    const link = cfg.linkUrl || 'https://developers.kakao.com';
    const send = tk => fetchImpl('https://kapi.kakao.com/v2/api/talk/memo/default/send', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + tk, 'Content-Type': 'application/x-www-form-urlencoded;charset=utf-8' },
      body: new URLSearchParams({ template_object: JSON.stringify({ object_type: 'text', text, link: { web_url: link, mobile_web_url: link } }) }),
    });
    let res = await send(token);
    if (res.status === 401) {
      const fresh = await kakaoRefresh(cfg, fetchImpl);
      if (fresh) {
        token = fresh.access_token;
        if (onTokens) await onTokens(fresh);
        res = await send(token);
      }
    }
    const data = await res.json().catch(() => ({}));
    results.push({ customerId: m.customerId, name: m.name, ok: res.ok && data.result_code === 0, error: res.ok ? (data.result_code === 0 ? '' : JSON.stringify(data)) : (data.msg || `HTTP ${res.status}`), note });
  }
  return results;
}

function solapiAuth(apiKey, apiSecret, now) {
  const date = (now || new Date()).toISOString();
  const salt = crypto.randomBytes(16).toString('hex');
  const signature = crypto.createHmac('sha256', apiSecret).update(date + salt).digest('hex');
  return `HMAC-SHA256 apiKey=${apiKey}, date=${date}, salt=${salt}, signature=${signature}`;
}

function solapiPayload(messages, cfg) {
  return {
    messages: messages.map(m => {
      const to = String(m.phone || '').replace(/\D/g, '');
      const msg = { to, from: String(cfg.from).replace(/\D/g, ''), text: m.text };
      if (cfg.pfId && m.alimtalk && m.alimtalk.templateId) {
        msg.type = 'ATA';
        msg.kakaoOptions = { pfId: cfg.pfId, templateId: m.alimtalk.templateId, variables: m.alimtalk.variables || {}, disableSms: !!cfg.disableSmsFallback };
      }
      return msg;
    }),
  };
}

async function sendSolapi(messages, cfg, fetchImpl) {
  const noPhone = messages.filter(m => String(m.phone || '').replace(/\D/g, '').length < 9);
  const ok = messages.filter(m => !noPhone.includes(m));
  const results = noPhone.map(m => ({ customerId: m.customerId, name: m.name, ok: false, error: '휴대폰 번호가 없습니다.' }));
  if (!ok.length) return results;
  const res = await fetchImpl('https://api.solapi.com/messages/v4/send-many/detail', {
    method: 'POST',
    headers: { Authorization: solapiAuth(cfg.apiKey, cfg.apiSecret), 'Content-Type': 'application/json' },
    body: JSON.stringify(solapiPayload(ok, cfg)),
  });
  const data = await res.json().catch(() => ({}));
  const failed = new Map();
  (data.failedMessageList || []).forEach(f => failed.set(String(f.to), f.statusMessage || f.statusCode || '실패'));
  ok.forEach(m => {
    const to = String(m.phone).replace(/\D/g, '');
    if (!res.ok) results.push({ customerId: m.customerId, name: m.name, ok: false, error: data.errorMessage || data.message || `HTTP ${res.status}` });
    else if (failed.has(to)) results.push({ customerId: m.customerId, name: m.name, ok: false, error: failed.get(to) });
    else results.push({ customerId: m.customerId, name: m.name, ok: true, error: '', note: m.alimtalk && cfg.pfId ? '알림톡' : '문자' });
  });
  return results;
}

async function sendWebhook(messages, cfg, fetchImpl) {
  const res = await fetchImpl(cfg.url, {
    method: 'POST',
    headers: Object.assign({ 'Content-Type': 'application/json' }, cfg.headers || {}),
    body: JSON.stringify({ source: 'insurance-workbench', sentAt: new Date().toISOString(), messages: messages.map(m => ({ name: m.name, phone: m.phone, text: m.text, alimtalk: m.alimtalk })) }),
  });
  return messages.map(m => ({ customerId: m.customerId, name: m.name, ok: res.ok, error: res.ok ? '' : `HTTP ${res.status}` }));
}

/**
 * 실제 발송. confirm 이 true 가 아니면 보내지 않습니다.
 */
async function send({ messages, channel, settings, confirm, fetchImpl, onKakaoTokens, templateId }) {
  if (!Array.isArray(messages) || !messages.length) throw new Error('보낼 메시지가 없습니다.');
  if (messages.length > 500) throw new Error('한 번에 500건까지 보낼 수 있습니다.');
  const ch = channel || 'preview';
  const status = channelStatus(settings);
  if (!status[ch]) throw new Error('알 수 없는 채널: ' + ch);
  messages.forEach(m => { if (!m.text || !String(m.text).trim()) throw new Error(`${m.name}: 메시지 내용이 비어 있습니다.`); });
  let results;
  if (ch === 'preview' || !confirm) {
    results = messages.map(m => ({ customerId: m.customerId, name: m.name, ok: true, preview: true, error: '' }));
  } else {
    if (!status[ch].ready) throw new Error(`${status[ch].label} 채널 설정이 비어 있습니다. "채널 설정"에서 먼저 연결하세요.`);
    const cfg = channelConfig(settings)[ch];
    const f = fetchImpl || globalThis.fetch;
    if (ch === 'kakaoMemo') results = await sendKakaoMemo(messages, cfg, f, onKakaoTokens);
    else if (ch === 'solapi') results = await sendSolapi(messages, cfg, f);
    else results = await sendWebhook(messages, cfg, f);
  }
  const at = new Date().toISOString();
  const log = results.map((r, i) => ({
    at, channel: ch, templateId: templateId || '', name: r.name, to: maskPhone(messages[i].phone),
    ok: r.ok, preview: !!r.preview, error: r.error || '', text: String(messages[i].text).slice(0, 300),
  }));
  return { results, log, sent: results.filter(r => r.ok && !r.preview).length, failed: results.filter(r => !r.ok).length };
}

// 카카오 로그인 (토큰 발급)
function kakaoAuthorizeUrl(restApiKey, redirectUri, state) {
  const q = new URLSearchParams({ client_id: restApiKey, redirect_uri: redirectUri, response_type: 'code', scope: 'talk_message', state });
  return 'https://kauth.kakao.com/oauth/authorize?' + q.toString();
}

async function kakaoExchangeCode({ restApiKey, clientSecret, redirectUri, code, fetchImpl }) {
  const body = new URLSearchParams({ grant_type: 'authorization_code', client_id: restApiKey, redirect_uri: redirectUri, code });
  if (clientSecret) body.set('client_secret', clientSecret);
  const res = await (fetchImpl || fetch)('https://kauth.kakao.com/oauth/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded;charset=utf-8' }, body });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.access_token) throw new Error('카카오 토큰 발급 실패: ' + (data.error_description || data.error || res.status));
  return data;
}

module.exports = {
  withWorkflows,
  AUTO_TARGETS, parseCommand, prepare, fill, variablesFor, send, channelStatus, channelConfig,
  solapiAuth, solapiPayload, maskPhone, isOptOut, kakaoAuthorizeUrl, kakaoExchangeCode, nextAnniversary,
};
