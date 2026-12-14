const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const ExcelJS = require('exceljs');

// 테스트용 임시 데이터 폴더 (실제 data 폴더를 건드리지 않음)
process.env.INSURANCE_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'insurance-test-'));

const extract = require('../server/lib/extract');
const organize = require('../server/lib/organize');
const capture = require('../server/lib/capture');
const messaging = require('../server/lib/messaging');
const customers = require('../server/lib/customers');
const store = require('../server/lib/store');
const rules = require('../server/defaults/rules.json');
const templates = require('../server/defaults/message-templates.json');

const PDF = fs.readFileSync(path.join(__dirname, 'fixtures', 'sample-policy.pdf'));

async function customerListXlsx() {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('명단');
  ws.addRow(['2026년 고객 명단']);
  ws.addRow([]);
  ws.addRow(['No', '성명', '핸드폰', '생일', '남녀', '직장', '비고']);
  ws.addRow([1, '홍길동', 1012345678, new Date(Date.UTC(1988, 3, 12)), '남', '회사원', '지인']);
  ws.addRow([2, '김영희', '010 2222 3333', '1990.05.01', '여자', '', '']);
  ws.addRow([3, '홍길동', '010-1234-5678', '', '', '', '중복']);
  ws.addRow([4, '', '010-9999-9999', '', '', '', '이름 없음']);
  return Buffer.from(await wb.xlsx.writeBuffer());
}

test('금액·날짜·전화번호 변환', () => {
  assert.equal(organize.parseKoreanMoney('1억 5,000만원'), 150000000);
  assert.equal(organize.parseKoreanMoney('5천만원'), 50000000);
  assert.equal(organize.parseKoreanMoney('87,400원'), 87400);
  assert.equal(organize.parseKoreanMoney('abc'), null);
  assert.equal(organize.transform('3,000만원', 'manwon'), 3000);
  assert.equal(organize.toDateString('1990.05.01'), '1990-05-01');
  assert.equal(organize.toDateString('880412'), '1988-04-12');
  assert.equal(organize.toPhone(1012345678), '010-1234-5678');
  assert.equal(organize.toPhone('0212345678'), '02-1234-5678');
});

test('기본 규칙은 모두 유효', () => {
  rules.forEach(r => assert.deepEqual(organize.validateRule(r), [], r.id));
  assert.ok(organize.validateRule({ id: 'x', name: 'x', input: 'pdf', pdf: { items: { pattern: '(' } } }).length);
});

test('PDF → 담보표', async () => {
  const ex = await extract.readPdf(PDF);
  const res = organize.organize(rules.find(r => r.id === 'policy-pdf-coverage'), [{ name: '증권.pdf', extracted: ex }]);
  assert.deepEqual(res.headers, ['파일명', '보험사', '피보험자', '담보명', '가입금액(만원)', '보험료(원)']);
  assert.equal(res.rows.length, 7);
  const cancer = res.objects.find(o => o.담보명 === '일반암진단비');
  assert.equal(cancer.가입금액, 3000);
  assert.equal(cancer.보험료, 21300);
  assert.equal(cancer.피보험자, '홍길동');
  assert.equal(res.objects.find(o => o.담보명 === '질병사망').가입금액, 5000);
  assert.deepEqual(res.warnings, []);
});

test('PDF → 계약 요약 (파일당 1줄)', async () => {
  const ex = await extract.readPdf(PDF);
  const res = organize.organize(rules.find(r => r.id === 'policy-pdf-summary'), [{ name: 'a.pdf', extracted: ex }, { name: 'b.pdf', extracted: ex }]);
  assert.equal(res.rows.length, 2);
  assert.equal(res.objects[0].계약일, '2024-03-02');
  assert.equal(res.objects[0].월보험료, 87400);
});

test('가입제안서 계약사항 표: 줄바꿈된 특약명 이어 읽기 · 꼬리 정리 · 요약 필드', () => {
  // 실제 가입제안서의 줄 모양을 본뜬 가상 문서 (실존 고객 아님)
  const lines = [
    '계약자 홍길동님을 위한',
    '피보험자  홍*동  ( 상령일 2027-03-15 )',
    '합계보험료  33,330원',
    '보험기간  2026-12-01 부터 2046-12-01 까지',
    '홍*동  성명  홍*동  성별  남자  가입나이  52',
    '계약사항',
    '구분  상품명  피보험자',
    '주계약 무배당튼튼간편건강보험(3.5.5)(해약환급금미지급형_갱신형)  홍*동  1,000 20년 20년 월납  330',
    '무배당간편고지통합암수술특약(3.5.5)(해약환급금미지급형_갱신',
    '특약  홍*동  2,000 20년 20년 월납  12,000',
    '형)',
    '특약 무배당간편고지뇌혈관진단특약(3.5.5)(해약환급금미지급형_갱신형)  홍*동  1,000 20년 20년 월납  21,000',
    '납입보험료  33,330',
    '예시보험주식회사 www.example.com 예시생명',
  ];
  const extracted = { type: 'pdf', pages: [{ lines }] };
  const res = organize.organize(rules.find(r => r.id === 'proposal-contract-table'), [{ name: '제안서.pdf', extracted }]);
  assert.deepEqual(res.warnings, []);
  assert.equal(res.rows.length, 3);
  assert.deepEqual(res.objects.map(o => o.담보명), ['튼튼간편건강보험', '간편고지통합암수술특약', '간편고지뇌혈관진단특약']);
  assert.deepEqual(res.objects.map(o => o.구분), ['주계약', '특약', '특약']);
  assert.equal(res.objects[1].가입금액, 2000);
  assert.equal(res.objects.reduce((a, o) => a + o.보험료, 0), 33330);
  assert.equal(res.objects[0].계약자, '홍길동');
  assert.equal(res.objects[0].피보험자, '홍*동');
  assert.ok(res.headers.includes('가입금액(만원)'));

  const sum = organize.organize(rules.find(r => r.id === 'policy-pdf-summary'), [{ name: '제안서.pdf', extracted }]).objects[0];
  assert.equal(sum.상품명, '튼튼간편건강보험');
  assert.equal(sum.피보험자, '홍*동');
  assert.equal(sum.계약자, '홍길동');
  assert.equal(sum.성별, '남');
  assert.equal(sum.가입나이, 52);
  assert.equal(sum.상령일, '2027-03-15');
  assert.equal(sum.계약일, '2026-12-01');
  assert.equal(sum.월보험료, 33330);

  assert.equal(organize.cleanCoverageName('무배당간편고지비급여(전액본인부담포함)암직접치료특약(3.10.5)(해약'), '간편고지비급여(전액본인부담포함)암직접치료특약');
  assert.equal(organize.cleanCoverageName('(무)든든종신보험(해약환급금 일부지급형)'), '든든종신보험');
});

test('엑셀 고객명단 → 표준 고객명단 (제목 행 자동 탐지, 중복·빈 이름 제거)', async () => {
  const ex = await extract.readExcel(await customerListXlsx());
  const res = organize.organize(rules.find(r => r.id === 'customer-list'), [{ name: '명단.xlsx', extracted: ex }]);
  assert.equal(res.rows.length, 2);
  assert.deepEqual(res.objects[0], { 이름: '홍길동', 연락처: '010-1234-5678', 생년월일: '1988-04-12', 성별: '남', 직업: '회사원', 유입경로: '', 소개자: '', 메모: '지인' });
  assert.equal(res.objects[1].성별, '여');
  assert.equal(res.objects[1].생년월일, '1990-05-01');
});

test('규칙과 맞지 않는 파일 종류는 경고', async () => {
  const ex = await extract.readPdf(PDF);
  const res = organize.organize(rules.find(r => r.id === 'customer-list'), [{ name: 'x.pdf', extracted: ex }]);
  assert.equal(res.rows.length, 0);
  assert.match(res.warnings[0], /엑셀 전용/);
});

test('엑셀 출력: 새 파일 / 양식 파일에 채우기', async () => {
  const ex = await extract.readPdf(PDF);
  const rule = rules.find(r => r.id === 'policy-pdf-coverage');
  const res = organize.organize(rule, [{ name: 'a.pdf', extracted: ex }]);
  const buf = await organize.writeExcel(rule, res);
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buf);
  assert.equal(wb.worksheets[0].getCell('E1').value, '가입금액(만원)');
  assert.equal(wb.worksheets[0].getCell('E2').value, 3000);

  // 양식: 2행이 제목, 열 순서가 다르고 일부 열만 있음
  const t = new ExcelJS.Workbook();
  const ws = t.addWorksheet('양식');
  ws.getCell('A1').value = '보장 내역';
  ws.getRow(2).values = ['담보명', '보험료(원)', '가입금액(만원)', '비고'];
  ws.getCell('A3').font = { bold: true, color: { argb: 'FFFF0000' } };
  const tbuf = Buffer.from(await t.xlsx.writeBuffer());
  const res2 = organize.organize(Object.assign({}, rule, { output: Object.assign({}, rule.output, { headerRow: 2 }) }), [{ name: 'a.pdf', extracted: ex }]);
  const out = await organize.writeExcel(Object.assign({}, rule, { output: Object.assign({}, rule.output, { headerRow: 2 }) }), res2, tbuf);
  const wb2 = new ExcelJS.Workbook();
  await wb2.xlsx.load(out);
  const s = wb2.worksheets[0];
  assert.equal(s.getCell('A1').value, '보장 내역');
  assert.equal(s.getCell('A3').value, '일반암진단비');
  assert.equal(s.getCell('B3').value, 21300);
  assert.equal(s.getCell('C3').value, 3000);
  assert.equal(s.getCell('A4').font.bold, true); // 첫 데이터 행 서식 복사
  assert.ok(res2.warnings.some(w => w.includes('파일명')));
});

test('엑셀 고정 범위 캡처 → HTML (병합·서식·숨김열·표시형식)', async () => {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('보장분석');
  ws.mergeCells('A1:C1');
  ws.getCell('A1').value = '홍길동님 보장분석표';
  ws.getCell('A1').font = { bold: true, size: 16 };
  ws.getCell('A1').alignment = { horizontal: 'center' };
  ws.getCell('A2').value = '암진단비';
  ws.getCell('B2').value = 30000000;
  ws.getCell('B2').numFmt = '#,##0';
  ws.getCell('B2').fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFFF00' } };
  ws.getCell('B2').border = { top: { style: 'thin' }, bottom: { style: 'medium', color: { argb: 'FFFF0000' } } };
  ws.getCell('C2').value = 0.5;
  ws.getCell('C2').numFmt = '0%';
  ws.getCell('D2').value = '범위 밖';
  ws.getColumn(2).width = 20;
  ws.getColumn(3).hidden = false;
  ws.getCell('A3').value = { formula: 'B2/10000', result: 3000 };
  const buf = Buffer.from(await wb.xlsx.writeBuffer());
  const r = await capture.renderRange(buf, { sheet: '보장분석', range: 'A1:C3' });
  assert.match(r.html, /colspan="3"/);
  assert.match(r.html, /홍길동님 보장분석표/);
  assert.match(r.html, /30,000,000/);
  assert.match(r.html, /50%/);
  assert.match(r.html, /background:#FFFF00/);
  assert.match(r.html, /border-bottom:2px solid #FF0000/);
  assert.match(r.html, />3000</);
  assert.doesNotMatch(r.html, /범위 밖/);
  assert.equal(r.range, 'A1:C3');
  await assert.rejects(() => capture.renderRange(buf, { sheet: '없는시트', range: 'A1:B2' }), /시트를 찾지 못했습니다/);
  assert.throws(() => capture.parseRange('A1-B2'), /범위 형식/);
});

test('엑셀 표시 형식: 원·만원 꼬리, 만""원, 0 숨김, 음수 괄호, 천원 단위', () => {
  const { formatNumber } = require('../server/lib/xlformat');
  assert.equal(formatNumber(212910, '#,###"원"'), '212,910원');
  assert.equal(formatNumber(2000, '#,###"만원"'), '2,000만원');
  assert.equal(formatNumber(12000, '#,##0"만""원"'), '12,000만원');
  assert.equal(formatNumber(0, '#,###"만원"'), '만원');
  assert.equal(formatNumber(-1234.5, '#,##0_);[Red](#,##0)'), '(1,235)');
  assert.equal(formatNumber(0, '#,##0;-#,##0;"-"'), '-');
  assert.equal(formatNumber(0.256, '0.0%'), '25.6%');
  assert.equal(formatNumber(1234567, '#,##0,"천원"'), '1,235천원');
  assert.equal(formatNumber(30000000, '[$₩-412]#,##0'), '₩30,000,000');
  assert.equal(formatNumber(3.5, 'General'), '3.5');
});

test('캡처: 결과 없는 수식 계산 · 제목 글자 넘침', async () => {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('2. 보장분석표(후)');
  const data = wb.addWorksheet('자료');
  ws.getCell('B2').value = '홍길동';
  ws.getCell('C2').value = '님 보장 분석표 - 아주 긴 제목이 오른쪽 빈 칸으로 넘쳐 보여야 함';
  ws.getCell('B4').value = 3000; ws.getCell('C4').value = 2000;
  ws.getCell('D4').value = { formula: 'SUM(B4:C4)' }; // 캐시된 결과 없음
  ws.getCell('D4').numFmt = '#,###"만원"';
  ws.getCell('B5').value = { formula: "자료!A1*2+ROUND(10/3,0)" };
  data.getCell('A1').value = 50;
  const buf = Buffer.from(await wb.xlsx.writeBuffer());
  const r = await capture.renderRange(buf, { sheet: '보장분석표(후)', range: 'B2:E5' });
  assert.match(r.html, /5,000만원/);
  assert.match(r.html, />103</);
  assert.match(r.html, /overflow:visible[^"]*">님 보장 분석표/);
});

test('캡처: 테마 색과 tint', () => {
  assert.equal(capture.color({ theme: 4 }), '#4472C4');
  assert.equal(capture.color({ argb: 'FF112233' }), '#112233');
  assert.equal(capture.color({ theme: 1, tint: 0.5 }), '#808080');
});

const CUSTOMERS = [
  { id: '1', name: '예시 김하나', phone: '010-1111-2222', birth: '1990-12-13', stage: 'meeting' },
  { id: '2', name: '이두리', phone: '01033334444', birth: '1990-06-20', stage: 'proposal', tags: ['VIP'] },
  { id: '3', name: '박세나', phone: '010-5555-6666', stage: 'contract', contractDate: '2025-12-20', tags: ['수신거부'] },
  { id: '4', name: '김하나', phone: '010-7777-8888', stage: 'contact' },
];
const ctx = { templates, customers: CUSTOMERS, today: '2026-12-13', agent: { name: '김설계', phone: '010-9999-0000' } };

test('키워드 메시지: 자동 대상 / 이름 / 변수 / 태그 / 수신거부', () => {
  let r = messaging.prepare('생일', ctx);
  assert.equal(r.template.id, 'birthday');
  assert.deepEqual(r.messages.map(m => m.name), ['예시 김하나']);
  assert.match(r.messages[0].text, /^예시 김하나님, 생일/);
  assert.match(r.messages[0].text, /김설계 드림/);

  r = messaging.prepare('상령', ctx);
  assert.deepEqual(r.messages.map(m => m.name), ['이두리']);
  assert.match(r.messages[0].text, /2026-12-20부터/);

  r = messaging.prepare('지급 이두리님 금액=30만원', ctx);
  assert.match(r.messages[0].text, /보험금 30만원이\(가\)/);
  assert.deepEqual(r.warnings, []);

  r = messaging.prepare('지급 이두리', ctx);
  assert.deepEqual(r.messages[0].missing, ['금액']);

  r = messaging.prepare('안부 #VIP', ctx);
  assert.deepEqual(r.messages.map(m => m.name), ['이두리']);

  r = messaging.prepare('주년', ctx);
  assert.equal(r.messages.length, 0);
  assert.ok(r.warnings.some(w => w.includes('수신거부')));

  // "김하나" 정확히 일치하는 고객이 있으면 그 고객만
  r = messaging.prepare('감사 김하나', ctx);
  assert.deepEqual(r.messages.map(m => m.name), ['김하나']);
  // 일부만 입력 + 여러 명
  r = messaging.prepare('감사 하나', ctx);
  assert.equal(r.messages.length, 0);
  assert.ok(r.warnings[0].includes('여러 명'));
  // 여러 명 쉼표
  r = messaging.prepare('감사 예시 김하나, 이두리', ctx);
  assert.deepEqual(r.messages.map(m => m.name).sort(), ['예시 김하나', '이두리'].sort());

  assert.throws(() => messaging.prepare('없는키워드 이두리', ctx), /키워드를 찾지 못했습니다/);
  assert.throws(() => messaging.prepare('감사', ctx), /이름을 함께/);
});

test('발송: confirm 없으면 보내지 않음', async () => {
  let called = 0;
  const fake = async () => { called++; return { ok: true, status: 200, json: async () => ({}) }; };
  const msgs = messaging.prepare('감사 이두리', ctx).messages;
  const r = await messaging.send({ messages: msgs, channel: 'webhook', settings: { channels: { webhook: { url: 'https://example.invalid/h' } } }, fetchImpl: fake });
  assert.equal(called, 0);
  assert.equal(r.results[0].preview, true);
  await assert.rejects(() => messaging.send({ messages: msgs, channel: 'solapi', settings: {}, confirm: true, fetchImpl: fake }), /설정이 비어/);
});

test('발송: 솔라피 알림톡·문자 요청 형식과 서명', async () => {
  const auth = messaging.solapiAuth('KEY', 'SECRET', new Date('2026-12-13T00:00:00Z'));
  const m = auth.match(/^HMAC-SHA256 apiKey=KEY, date=(\S+), salt=(\w+), signature=(\w+)$/);
  assert.ok(m);
  const expected = require('crypto').createHmac('sha256', 'SECRET').update(m[1] + m[2]).digest('hex');
  assert.equal(m[3], expected);

  const tpls = JSON.parse(JSON.stringify(templates));
  tpls.find(t => t.id === 'birthday').alimtalk.templateId = 'TPL123';
  const msgs = messaging.prepare('생일', Object.assign({}, ctx, { templates: tpls })).messages
    .concat(messaging.prepare('감사 김하나', ctx).messages);
  const calls = [];
  const fake = async (url, init) => {
    calls.push({ url, init });
    return { ok: true, status: 200, json: async () => ({ failedMessageList: [{ to: '01077778888', statusMessage: '수신거부 번호' }] }) };
  };
  const settings = { channels: { solapi: { apiKey: 'K', apiSecret: 'S', from: '010-1234-5678', pfId: 'PF1' } } };
  const r = await messaging.send({ messages: msgs, channel: 'solapi', settings, confirm: true, fetchImpl: fake });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://api.solapi.com/messages/v4/send-many/detail');
  const body = JSON.parse(calls[0].init.body);
  assert.equal(body.messages[0].type, 'ATA');
  assert.equal(body.messages[0].kakaoOptions.templateId, 'TPL123');
  assert.equal(body.messages[0].kakaoOptions.variables['#{이름}'], '예시 김하나');
  assert.equal(body.messages[0].from, '01012345678');
  assert.equal(body.messages[1].type, undefined); // 알림톡 템플릿 없음 → 문자
  assert.equal(r.sent, 1);
  assert.equal(r.failed, 1);
  assert.match(r.log[1].to, /^010-\*\*\*\*-8888$/);
});

test('발송: 카카오 나에게 보내기 + 토큰 만료 시 갱신', async () => {
  const calls = [];
  let saved = null;
  const fake = async (url, init) => {
    calls.push({ url, auth: init.headers.Authorization, body: String(init.body) });
    if (url.includes('/oauth/token')) return { ok: true, status: 200, json: async () => ({ access_token: 'NEW' }) };
    if (init.headers.Authorization === 'Bearer OLD') return { ok: false, status: 401, json: async () => ({ msg: 'expired' }) };
    return { ok: true, status: 200, json: async () => ({ result_code: 0 }) };
  };
  const msgs = messaging.prepare('감사 이두리', ctx).messages;
  const r = await messaging.send({
    messages: msgs, channel: 'kakaoMemo', confirm: true, fetchImpl: fake, onKakaoTokens: t => { saved = t; },
    settings: { channels: { kakaoMemo: { accessToken: 'OLD', refreshToken: 'R', restApiKey: 'REST' } } },
  });
  assert.equal(r.sent, 1);
  assert.equal(saved.access_token, 'NEW');
  assert.deepEqual(calls.map(c => c.url.split('/').slice(-1)[0]), ['send', 'token', 'send']);
  const tpl = JSON.parse(new URLSearchParams(calls[2].body).get('template_object'));
  assert.equal(tpl.object_type, 'text');
  assert.match(tpl.text, /^\[이두리님께 보낼 메시지/);
  assert.ok(tpl.text.length <= 200);
});

test('고객 가져오기: 기반관리 백업 + 정리 결과 합치기', () => {
  const backup = { version: 1, customers: [{ name: '홍길동', phone: '010-1234-5678', stage: 'meeting' }], activities: [] };
  let r = customers.importCustomers([], { backup }, { today: '2026-12-13' });
  assert.equal(r.added, 1);
  r = customers.importCustomers(r.customers, { rows: [{ 이름: '홍길동', 연락처: '01012345678', 생년월일: '1988-04-12', 유입경로: '박람회' }, { 이름: '', 연락처: '1' }] }, { today: '2026-12-13' });
  assert.equal(r.added, 0);
  assert.equal(r.updated, 1);
  assert.equal(r.customers[0].birth, '1988-04-12');
  assert.equal(r.customers[0].stage, 'meeting');
  assert.equal(r.customers[0].source, '기타');
  assert.match(r.customers[0].memo, /박람회/);
  assert.equal(r.warnings.length, 1);
});

test('데이터 저장소: 기본값 읽기, 파일 이름 정리', () => {
  assert.ok(Array.isArray(store.read('rules')));
  store.write('customers', [{ name: 'a' }]);
  assert.equal(store.read('customers')[0].name, 'a');
  assert.equal(store.safeName('../../etc/passwd'), 'passwd');
  assert.equal(store.safeName('a:b?.xlsx'), 'a_b_.xlsx');
});
