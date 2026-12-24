const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');

process.env.INSURANCE_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'insurance-srv-'));
process.env.PORT = '0';

const { createServer } = require('../server/index');

function request(port, method, p, { headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const data = body ? JSON.stringify(body) : null;
    const req = http.request({ host: '127.0.0.1', port, method, path: p, headers: Object.assign({ Host: `localhost:${port}` }, data ? { 'Content-Type': 'application/json' } : {}, headers) }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => {
        const buf = Buffer.concat(chunks);
        let json = null;
        try { json = JSON.parse(buf.toString('utf8')); } catch (e) { /* 바이너리 */ }
        resolve({ status: res.statusCode, json, buf, headers: res.headers });
      });
    });
    req.on('error', reject);
    if (data) req.write(data);
    req.end();
  });
}

test('로컬 서버: 보안 검사와 주요 API', async t => {
  // PORT=0 이면 실제 포트는 listen 후 결정되므로, 서버 모듈의 Host 검사용 포트를 맞추기 위해 고정 포트 사용
  const srv = createServer();
  await new Promise(r => srv.listen(3939, '127.0.0.1', r)).catch(() => {});
  if (!srv.listening) { t.skip('3939 포트 사용 중'); return; }
  const port = 3939;
  const H = { 'X-Workbench': '1' };
  try {
    // 화면
    const page = await request(port, 'GET', '/');
    assert.equal(page.status, 200);
    assert.match(page.headers['content-security-policy'], /default-src 'self'/);

    // 다른 Host(DNS 리바인딩) 거부
    assert.equal((await request(port, 'GET', '/api/state', { headers: { Host: 'evil.example:3939' } })).status, 403);
    // 다른 출처 거부
    assert.equal((await request(port, 'POST', '/api/messages/prepare', { headers: Object.assign({ Origin: 'https://evil.example' }, H), body: { command: '생일' } })).status, 403);
    // 전용 헤더 없는 POST 거부
    assert.equal((await request(port, 'POST', '/api/messages/prepare', { body: { command: '생일' } })).status, 403);

    const st = await request(port, 'GET', '/api/state');
    assert.equal(st.status, 200);
    assert.ok(st.json.rules.length >= 3);
    assert.equal(st.json.channels.preview.ready, true);

    // 고객 가져오기 → 메시지 만들기 → 미리보기 발송 → 기록
    const imp = await request(port, 'POST', '/api/customers/import', { headers: H, body: { backup: { customers: [{ name: '홍길동', phone: '010-1234-5678' }], activities: [] } } });
    assert.equal(imp.json.added, 1);
    const prep = await request(port, 'POST', '/api/messages/prepare', { headers: H, body: { command: '감사 홍길동' } });
    assert.equal(prep.status, 200);
    assert.equal(prep.json.messages[0].name, '홍길동');
    const bad = await request(port, 'POST', '/api/messages/prepare', { headers: H, body: { command: '없는키워드' } });
    assert.equal(bad.status, 400);
    const sent = await request(port, 'POST', '/api/messages/send', { headers: H, body: { messages: prep.json.messages, channel: 'preview', confirm: true } });
    assert.equal(sent.json.results[0].preview, true);
    const log = await request(port, 'GET', '/api/messages/log');
    assert.equal(log.json[0].name, '홍길동');
    assert.equal(log.json[0].to, '010-****-5678');

    // 설정: 비밀값은 가려서 돌려주고, 가려진 값으로 저장해도 원래 값 유지
    await request(port, 'PUT', '/api/settings', { headers: H, body: { channels: { solapi: { apiKey: 'abcdef123456', apiSecret: 'secretXYZ9', from: '01000000000' } } } });
    let s = await request(port, 'GET', '/api/state');
    assert.match(s.json.settings.channels.solapi.apiSecret, /^•+XYZ9$/);
    assert.equal(s.json.channels.solapi.ready, true);
    await request(port, 'PUT', '/api/settings', { headers: H, body: { channels: { solapi: { apiSecret: s.json.settings.channels.solapi.apiSecret, from: '01011112222' } } } });
    const raw = JSON.parse(fs.readFileSync(path.join(process.env.INSURANCE_DATA_DIR, 'settings.json'), 'utf8'));
    assert.equal(raw.channels.solapi.apiSecret, 'secretXYZ9');
    assert.equal(raw.channels.solapi.from, '01011112222');

    // PDF 정리 → 결과 엑셀 내려받기
    const pdf = fs.readFileSync(path.join(__dirname, 'fixtures', 'sample-policy.pdf')).toString('base64');
    const org = await request(port, 'POST', '/api/organize', { headers: H, body: { ruleId: 'policy-pdf-coverage', files: [{ name: '증권.pdf', base64: pdf }] } });
    assert.equal(org.status, 200);
    assert.equal(org.json.total, 7);
    const dl = await request(port, 'GET', '/api/outputs/' + encodeURIComponent(org.json.outputId));
    assert.equal(dl.status, 200);
    assert.equal(dl.buf.slice(0, 2).toString(), 'PK');
    assert.equal((await request(port, 'GET', '/api/outputs/..%2F..%2Fsettings.json')).status, 404);

    // 클로징 후속조치: 키워드 → 엑셀로 캡처 + 공지
    const ExcelJS = require('exceljs');
    const wb = new ExcelJS.Workbook();
    ['1. 보장분석표(전)', '2. 보장분석표(후)', '3-1. 보장차이'].forEach(n => {
      const ws = wb.addWorksheet(n);
      ws.getCell('C2').value = '홍길동'; ws.getCell('D2').value = '님 보장 분석표';
      ws.getCell('C4').value = '보험회사'; ws.getCell('D4').value = '고객 보장합산'; ws.getCell('E4').value = '흥국화재';
      ws.getCell('C6').value = '보험료'; ws.getCell('E6').value = 12345;
      ws.getCell('B7').value = '암'; ws.getCell('C7').value = '일반암 진단비'; ws.getCell('E7').value = 3000;
    });
    const xlsx = Buffer.from(await wb.xlsx.writeBuffer()).toString('base64');
    const kw = await request(port, 'POST', '/api/messages/prepare', { headers: H, body: { command: '클로징 홍길동' } });
    assert.equal(kw.json.workflow, 'closing');
    const cl = await request(port, 'POST', '/api/closing', { headers: H, body: { file: { name: '홍길동님_보장분석표.xlsx', base64: xlsx }, subject: '홍길동' } });
    assert.equal(cl.status, 200);
    assert.equal(cl.json.captures.length, 3);
    assert.match(cl.json.captures[0].fileName, /^홍길동님_보장분석_전_\d{6}\.png$/);
    assert.match(cl.json.notice, /ㅡ흥국화재 12,345원 카드납 가능!/);
    assert.equal(cl.json.assets.length, 0);
    assert.ok(cl.json.warnings.some(w => /고정 이미지\(보험사 전화번호, 명함 앞, 명함 뒤\)/.test(w)));
    // 고정 이미지 등록 → 다음 공지 세트 맨 앞에 순서대로
    const png = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da63f8ffff3f0005fe02fea7d6a4520000000049454e44ae426082', 'hex').toString('base64');
    assert.equal((await request(port, 'PUT', '/api/closing-assets', { headers: H, body: { slot: 'cardFront', file: { name: 'x.txt', base64: Buffer.from('hello').toString('base64') } } })).status, 400);
    assert.equal((await request(port, 'PUT', '/api/closing-assets', { headers: H, body: { slot: 'nope', file: { name: 'a.png', base64: png } } })).status, 400);
    for (const slot of ['cardBack', 'phone']) {
      const up = await request(port, 'PUT', '/api/closing-assets', { headers: H, body: { slot, file: { name: 'a.png', base64: png } } });
      assert.equal(up.status, 200);
    }
    const cl2 = await request(port, 'POST', '/api/closing', { headers: H, body: { file: { name: '홍길동님_보장분석표.xlsx', base64: xlsx } } });
    assert.deepEqual(cl2.json.assets.map(a => a.fileName), ['01_보험사_전화번호.png', '03_명함_뒤.png']);
    assert.match(cl2.json.assets[0].url, /^data:image\/png;base64,/);
    assert.ok(cl2.json.warnings.some(w => /고정 이미지\(명함 앞\)/.test(w)));
    const del = await request(port, 'DELETE', '/api/closing-assets?slot=phone', { headers: H });
    assert.deepEqual(del.json.closingAssets.map(a => a.registered), [false, false, true]);
    assert.equal((await request(port, 'POST', '/api/closing', { headers: H, body: { file: { name: 'a.pdf', base64: xlsx } } })).status, 400);
    const cfg = await request(port, 'PUT', '/api/closing-config', { headers: H, body: { cardPayOk: '흥국화재, 새회사' } });
    assert.deepEqual(cfg.json.closing.cardPayOk, ['흥국화재', '새회사']);

    // 상담 녹취 정리 → 저장 (고객 메모에 한 줄)
    const an = await request(port, 'POST', '/api/consult/analyze', { headers: H, body: { name: '홍길동', text: '고객: 보험료는 한 달에 20만원 정도까지 괜찮아요.' } });
    assert.equal(an.status, 200);
    assert.match(an.json.card, /월 20만원 이내/);
    const sv = await request(port, 'POST', '/api/consult/save', { headers: H, body: { name: '홍길동', card: an.json.card } });
    assert.equal(sv.json.customerFound, true);
    const custs = await request(port, 'GET', '/api/customers');
    assert.match(custs.json.find(c => c.name === '홍길동').memo, /\[상담 \d{4}-\d{2}-\d{2}\].*납입 가능: 월 20만원 이내/);
    assert.equal((await request(port, 'GET', '/api/consult')).json[0].name, '홍길동');
    assert.equal((await request(port, 'POST', '/api/consult/transcribe', { headers: H, body: { pcm16: '' } })).status, 400);

    // 잘못된 규칙 저장 거부
    const badRule = await request(port, 'PUT', '/api/rules', { headers: H, body: { rules: [{ id: 'x', name: 'x', input: 'pdf', pdf: { items: { pattern: '(' } } }] } });
    assert.equal(badRule.status, 400);
  } finally {
    await new Promise(r => srv.close(r));
  }
});

test('MCP 서버: 도구 목록과 메시지 미리보기', async () => {
  const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
  const { InMemoryTransport } = require('@modelcontextprotocol/sdk/inMemory.js');
  const { server } = require('../server/mcp');
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'test', version: '1.0.0' });
  await Promise.all([server.connect(a), client.connect(b)]);
  const tools = (await client.listTools()).tools.map(t => t.name).sort();
  assert.deepEqual(tools, ['analyze_consultation', 'capture_excel', 'closing_followup', 'find_customers', 'import_customers', 'list_capture_presets', 'list_message_keywords', 'list_rules', 'organize_files', 'prepare_messages', 'read_file_text', 'save_consultation_summary', 'send_messages', 'set_closing_asset']);

  const store = require('../server/lib/store');
  store.write('customers', [{ id: 'c1', name: '이두리', phone: '010-3333-4444', stage: 'meeting' }]);
  store.write('settings', Object.assign(store.read('settings'), { agent: { name: '김설계', phone: '010-9999-0000' } }));
  const prep = await client.callTool({ name: 'prepare_messages', arguments: { command: '감사 이두리' } });
  assert.match(JSON.parse(prep.content[0].text).messages[0].text, /^이두리님/);

  // confirm 없이 send → 미리보기만
  const send = await client.callTool({ name: 'send_messages', arguments: { command: '감사 이두리', channel: 'solapi' } });
  const out = JSON.parse(send.content[0].text);
  assert.equal(out.confirmed, false);
  assert.equal(out.sent, 0);

  const org = await client.callTool({ name: 'organize_files', arguments: { ruleId: 'policy-pdf-coverage', paths: [path.join(__dirname, 'fixtures', 'sample-policy.pdf')] } });
  const o = JSON.parse(org.content[0].text);
  assert.equal(o.total, 7);
  assert.ok(fs.existsSync(o.output));

  const err = await client.callTool({ name: 'organize_files', arguments: { ruleId: 'nope', paths: ['/x.pdf'] } });
  assert.equal(err.isError, true);
  await client.close();
});
