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

// 보장분석표 양식을 본뜬 가상 엑셀 (실존 고객 아님)
async function coverageWorkbook(members) {
  const wb = new ExcelJS.Workbook();
  members.forEach((mb, mi) => {
    const pre = mi === 0 ? '' : `${mi + 1}-`;
    [['전', mb.before], ['후', mb.after]].forEach(([k, cols], ki) => {
      const ws = wb.addWorksheet(`${pre}${ki + 1}. 보장분석표(${k})`);
      ws.getCell('C2').value = mb.name;
      ws.getCell('D2').value = `님 보장 분석표 - 심사${k}`;
      ws.getCell('B4').value = '계약정보'; ws.getCell('C4').value = '보험회사'; ws.getCell('D4').value = '고객\n보장합산';
      ws.getCell('C5').value = '보험회사';
      ws.getCell('C6').value = '보험료';
      ws.getCell('C7').value = '계약자';
      const rows = [['실비', '상해/질병 입원 치료비'], ['암', '일반암 진단비'], ['암', '항암방사선약물치료비'], ['뇌', '뇌혈관 진단비'], ['수술', '질병 수술비'], ['운전자', '교통사고처리지원금'], ['배상책임', '가족일상배상책임']];
      rows.forEach(([cat, label], i) => { ws.getCell(8 + i, 2).value = cat; ws.getCell(8 + i, 3).value = label; });
      (cols || []).forEach((col, ci) => {
        const c = 5 + ci;
        ws.getCell(4, c).value = col.company; ws.getCell(5, c).value = col.product || '상품';
        if (col.premium != null) ws.getCell(6, c).value = col.premium;
        ws.getCell(7, c).value = mb.name + '님';
        Object.entries(col.cov || {}).forEach(([label, v]) => { ws.getCell(8 + rows.findIndex(r => r[1] === label), c).value = v; });
      });
      const last = String.fromCharCode(68 + (cols || []).length);
      ws.getCell('D6').value = (cols || []).length ? { formula: `SUM(E6:${last}6)` } : 0;
      ws.pageSetup.printArea = `B2:${String.fromCharCode(68 + Math.max(1, (cols || []).length))}14`;
    });
    const d = wb.addWorksheet(`${pre}3-1. 보장차이`);
    d.getCell('C2').value = mb.name; d.getCell('D2').value = '님_ 보장 분석표';
    d.getCell('B5').value = '구성'; d.getCell('D5').value = '전'; d.getCell('E5').value = '후';
  });
  return Buffer.from(await wb.xlsx.writeBuffer());
}

test('클로징 후속조치: 가정 구성원별 월 납부 보험료 · 카드납 · 요약 · 감액·면책', async () => {
  const closing = require('../server/lib/closing');
  const cfg = require('../server/defaults/closing.json');
  const buf = await coverageWorkbook([
    { name: '홍길동', before: [{ company: '가나생명', premium: 50000 }], after: [
      { company: '흥국화재해상보험', premium: 100000, cov: { '상해/질병 입원 치료비': 5000, '교통사고처리지원금': 20000, '가족일상배상책임': 10000 } },
      { company: '삼성생명보험', premium: 30000, cov: { '일반암 진단비': 3000 } },
      { company: '삼성생명보험', premium: 20000, cov: { '항암방사선약물치료비': 2000 } },
      { company: 'DB손해보험', premium: 10000, cov: { '교통사고처리지원금': 20000 } },
      { company: '다라생명', premium: 5000, cov: { '뇌혈관 진단비': 1000, '질병 수술비': 30 } },
      { company: '마바손해보험', product: '납입완료 상품' },
    ] },
    { name: '김영희', before: [], after: [{ company: 'KB라이프생명', premium: 40000, cov: { '일반암 진단비': 10000 } }] },
  ]);
  const lines = [
    '계약자 홍길동님을 위한', '피보험자  홍*동  ( 상령일 2027-03-15 )', '보험기간  2026-12-01 부터 2046-12-01 까지',
    '[가입설계용] 예시생명',
    '주계약 무배당튼튼간편건강보험(3.5.5)(해약환급금미지급형_갱신형)  홍*동  1,000 20년 20년 월납  330',
    '특약 무배당간편고지암진단특약(3.5.5)(해약환급금미지급형_갱신형)  홍*동  1,000 20년 20년 월납  21,000',
    '보장급부명  지급사유  지급금액',
    '무배당간편고지암진단특약(3.5.5)(해약환급금미지급형_갱신형)',
    '피보험자가보험기간중암보장개시일이후에암으로진단확정되었을때  10,000,000원',
    '(단,보험계약일부터1년이지난보험계약해당일전일이전에지급사유가',
    '발생하였을경우에는지급금액의50%를지급함)',
    '암보장개시일은 최초계약의 경우 계약일부터 그 날을 포함하여 90일이 지난 날의 다음 날로 합니다.',
    '무배당간편고지뇌출혈진단특약(3.5.5)(해약환급금미지급형_갱신형)',
    '비교 공시: 가입금액의 50%',
  ];
  const r = await closing.build({ workbook: buf, pdfs: [{ name: '제안서.pdf', extracted: { type: 'pdf', pages: [{ lines }] } }], config: cfg, today: '2026-12-14', vars: { 기준월: '26.11' } });

  assert.deepEqual(r.members.map(m => m.name), ['홍길동', '김영희']);
  assert.deepEqual(r.members[0].sheets, { before: '1. 보장분석표(전)', after: '2. 보장분석표(후)', diff: '3-1. 보장차이' });
  const hong = r.members[0].premiums;
  assert.deepEqual(hong.items.map(g => [g.company, g.count, g.premium, g.cardPay]), [
    ['흥국화재', 1, 100000, true], ['삼성생명', 2, 50000, false], ['DB손해', 1, 10000, true], ['다라생명', 1, 5000, null],
  ]);
  assert.equal(hong.total, 165000);
  assert.equal(hong.cardTotal, 110000);
  assert.equal(hong.items[0].summary, '실손·일상배상·운전자까지 종합 보장!');
  assert.equal(hong.items[1].summary, '암 진단비 3천, 항암방사선 위주!');

  assert.match(r.notice, /^😊홍길동님 가정 보장분석표 \(26\.11ver\)/);
  assert.match(r.notice, /#통원서류/);
  assert.match(r.notice, /✔️홍길동님 월 납부 보험료!!\n\nㅡ흥국화재 100,000원 카드납 가능!\n-실손·일상배상·운전자까지 종합 보장!/);
  assert.match(r.notice, /ㅡ삼성생명 \(2건\) 50,000원\n/);
  assert.match(r.notice, /ㅡ다라생명 5,000원 \(카드납 확인 필요\)/);
  assert.match(r.notice, /ㅡ총 금액 165,000원\n-카드납부 가능 금액 110,000원/);
  assert.match(r.notice, /✔️김영희님 월 납부 보험료!![\s\S]*ㅡKB라이프생명 40,000원\n/);
  assert.match(r.notice, /\n\n\n\n✔️김영희님/); // 구성원 사이 빈 줄 3개

  const t = r.terms[0];
  assert.equal(t.contractDate, '2026-12-01');
  assert.deepEqual([t.exempt.days, t.exempt.until, t.exempt.start], [90, '2027-02-28', '2027-03-01']);
  assert.deepEqual([t.reduction.years, t.reduction.pct, t.reduction.until], [1, 50, '2027-11-30']);
  assert.deepEqual(t.reduction.coverages, ['암진단특약']); // 비교 공시의 50% 는 제외
  assert.match(r.notice, /-면책기간: 26\.12\.01 ~ 27\.02\.28 \(90일\)\n → 27\.03\.01부터 암 보장 시작!/);
  assert.match(r.notice, /-감액기간: 26\.12\.01 ~ 27\.11\.30 \(1년\)\n → 이 기간 청구 시 50%만 지급!/);

  assert.match(r.greeting, /^안녕하세요 길동님 /);
  assert.ok(r.warnings.some(w => w.includes('다라생명')));
  assert.ok(r.warnings.some(w => w.includes('납입완료')));
  assert.ok(r.warnings.some(w => w.includes('가입제안서 기준 날짜')));
  assert.ok(r.warnings.some(w => w.includes('김영희님: 보장분석표(후)') === false));

  // (전)→(후) 바뀐 계약
  assert.deepEqual(r.members[0].changes.removed.map(c => c.company), ['가나생명']);
  assert.equal(r.members[0].changes.added.length, 5);

  // (후)가 비어 있으면 (전) 기준 + 경고
  const empty = await coverageWorkbook([{ name: '홍길동', before: [{ company: '가나생명', premium: 50000 }], after: [] }]);
  const r2 = await closing.build({ workbook: empty, pdfs: [], config: cfg, today: '2026-12-14' });
  assert.equal(r2.members[0].basis, '전');
  assert.match(r2.notice, /^😊홍길동님 보장분석표 \(26\.12ver\)/);
  assert.ok(r2.warnings.some(w => w.includes('(전) 기준')));
  assert.ok(r2.warnings.some(w => w.includes('가입제안서나 증권 PDF')));

  // 키워드
  const p = messaging.prepare('클로징 후 후속조치 홍길동님 기준월=26.11', { templates: templates.filter(x => !x.workflow), customers: [], today: '2026-12-14', agent: {} });
  assert.equal(p.workflow, 'closing');
  assert.equal(p.subject, '홍길동');
  assert.equal(p.vars.기준월, '26.11');
});

test('상담 녹취 → 8가지 항목 요약 (근거 문장 · 납입 한도 · 없으면 "녹음에 없음")', () => {
  const consult = require('../server/lib/consult');
  // 가상의 상담 (실존 고객 아님)
  const text = [
    '설계사: 안녕하세요, 오늘 보장 점검 도와드릴게요.',
    '고객: 예전에 아는 언니가 설계사라 들었는데 가입하고 나서 연락도 없고 관리를 안 해줬어요.',
    '고객: 작년에 입원했을 때 보험금이 생각보다 안 나와서 좀 속상했어요.',
    '고객: 보험은 솔직히 다 비슷하다고 생각해요.',
    '고객: 아버지가 뇌경색으로 쓰러지셨고, 어머니는 당뇨가 있으세요.',
    '고객: 요즘 대출 이자 때문에 생활비가 빠듯해요.',
    '고객: 보험료는 한 달에 삼십만 원 정도까지만 내고 싶어요.',
    '고객: 중복된 건 정리하고 뇌 쪽 보장은 좀 늘리고 싶어요.',
  ].join('\n');
  const a = consult.analyze(text);
  const by = k => a.items.find(i => i.key === k);
  assert.equal(a.items.length, 8);
  assert.match(by('prevAgent').sentences[0], /^예전에 아는 언니가 설계사/); // "고객:" 말머리는 뗌
  assert.match(by('complaints').sentences.join(), /속상/);
  assert.ok(!by('complaints').sentences.some(s => /설계사/.test(s)));
  assert.equal(by('view').sentences[0], '보험은 솔직히 다 비슷하다고 생각해요.');
  assert.match(by('familyHistory').sentences[0], /뇌경색/);
  assert.match(by('finance').sentences[0], /대출/);
  assert.equal(by('budget').amount, '월 30만원 이내(녹취 기준)');
  assert.match(by('direction').sentences.join(), /정리하고/);
  const card = consult.formatCard('홍길동', a, '2026-12-14');
  assert.match(card, /^📝 홍길동님 상담 요약 \(2026-12-14\)/);
  assert.match(card, /7\. 보험료 납입 가능 금액 — 월 30만원 이내/);

  const empty = consult.formatCard('', consult.analyze('설계사: 안녕하세요. 날씨가 춥네요.'), '2026-12-14');
  assert.equal((empty.match(/녹음에 없음/g) || []).length, 8); // 없는 내용은 지어내지 않음

  // 문장부호 없는 긴 녹취도 문장으로 나눔
  const long = consult.splitSentences('오늘 와주셔서 감사합니다 아버지가 뇌경색으로 쓰러지셨어요 그래서 뇌 쪽이 걱정돼요 보험료는 월 이십만 원까지 괜찮아요 '.repeat(2));
  assert.ok(long.length >= 6);
  assert.deepEqual(consult.amountsIn('월 25만원, 아니면 삼십만 원'), [25, 30]);

  // WAV(16비트 스테레오 8kHz) → 16kHz 모노
  const n = 800, wav = Buffer.alloc(44 + n * 4);
  wav.write('RIFF', 0); wav.writeUInt32LE(36 + n * 4, 4); wav.write('WAVE', 8); wav.write('fmt ', 12); wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20); wav.writeUInt16LE(2, 22); wav.writeUInt32LE(8000, 24); wav.writeUInt32LE(32000, 28); wav.writeUInt16LE(4, 32); wav.writeUInt16LE(16, 34);
  wav.write('data', 36); wav.writeUInt32LE(n * 4, 40);
  for (let i = 0; i < n; i++) { wav.writeInt16LE(16384, 44 + i * 4); wav.writeInt16LE(0, 46 + i * 4); }
  const pcm = consult.decodeWav(wav);
  assert.equal(pcm.length, 1600);
  assert.ok(Math.abs(pcm[10] - 0.25) < 1e-6);
  assert.throws(() => consult.decodeWav(Buffer.from('not a wav file at all......')), /WAV/);
});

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

test('클로징: 칸 메모는 가입으로 안 봄 · 금액 기준 한 줄 요약', () => {
  const closing = require('../server/lib/closing');
  assert.equal(closing.isCovered('28년 이후 해지'), false);
  assert.equal(closing.isCovered('지원'), true);
  assert.equal(closing.isCovered(0), false);
  const cov = (cat, label, value) => ({ cat, label, value });
  assert.equal(closing.summarize([cov('암', '일반암 진단비', 4000), cov('암', '소액암(유사암) 진단비', 1600)]), '암 진단비 4천, 유사암 1,600 위주!');
  assert.equal(closing.summarize([cov('암', '일반암 진단비', 3000), cov('뇌', '뇌졸중 진단비', 1000), cov('심장', '급성심근경색 진단비', 1000), cov('사망', '상해 사망 보험금', 100)]), '암·뇌졸중·심근경색 진단비 위주!');
  assert.equal(closing.summarize([cov('후유장해', '일반 상해 후유장해(3%~)', 8000), cov('사망', '상해 사망 보험금', 8000), cov('골절', '골절진단비', 50)]), '상해후유장해·상해사망 위주!');
  assert.equal(closing.summarize([cov('암', '암주요치료비', 2000), cov('뇌,심', '뇌,심주요치료비', 3000), cov('암', '표적항암약물치료비', 2900)]), '암·뇌심 주요치료비, 표적항암 위주!');
});

test('클로징: 메리츠식 가입제안서(번호 담보 줄)에서 계약일·감액·90일 단계', () => {
  const closing = require('../server/lib/closing');
  const lines = [
    '고객님을 위한 가입제안서',
    '(무) 예시간편건강보험2610 (해약환급금미지급형)',
    '보험료  43,740 원',
    '계약사항 : 20년납 20년만기 | 월납 | 자동이체 | 2026년 11월 16일 ~2046년 11월 16일 24시 (20년)',
    '1 갱신형 일반상해사망(315간편가입)[기본계약]  20년/ 20년',
    '1백만원  85',
    '71 갱신형 뇌혈관질환진단및치료비Ⅱ[뇌혈관질환진단비Ⅱ](31간편가입)',
    '- 최초계약일부터 90일경과시점 전일 이전 진단시 30만원(가입금액의 10%) 지급  20년/ 20년',
    '- 최초계약일부터 90일경과시점 이후 최초계약일부터 1년경과시점 전일 이전 진단  3백만원  11,442',
    '시 1백50만원(가입금액의 50%) 지급',
    '① 암보장개시일 이후 암(유사암제외)으로 진단확정되었을 경우',
    '※ 암보장개시일 : 최초계약일 또는 부활일(효력회복일)부터 그 날을 포함하여 90일이 지난날의 다음날',
  ];
  const t = closing.extractTerms({ pages: [{ lines }] }, { company: '예시화재' });
  assert.equal(t.contractDate, '2026-11-16');
  assert.equal(t.product, '예시간편건강보험');
  assert.equal(t.premium, 43740);
  assert.equal(t.exempt, null); // 납입면제 설명의 암보장개시일은 암 담보가 아니므로 면책 아님
  assert.deepEqual([t.reduction.years, t.reduction.pct, t.reduction.until, t.reduction.coverages], [1, 50, '2027-11-15', ['뇌혈관질환진단비Ⅱ']]);
  assert.deepEqual([t.early.days, t.early.pct, t.early.until], [90, 10, '2027-02-13']);
});

test('금액: 천·백·십이 섞인 한글 금액', () => {
  const { parseKoreanMoney: p } = require('../server/lib/organize');
  assert.equal(p('1백50만원'), 1500000);
  assert.equal(p('2천5백만원'), 25000000);
  assert.equal(p('1억 5,000만원'), 150000000);
  assert.equal(p('3,000만원'), 30000000);
  assert.equal(p('안내참조'), null);
});

test('정리 규칙: 담보 줄과 금액 줄이 나뉜 가입제안서(번호 담보)', () => {
  const { organize } = require('../server/lib/organize');
  const rule = require('../server/defaults/rules.json').find(r => r.id === 'proposal-contract-table');
  const lines = [
    '예시화재', '계약자  홍길동', '계약사항 : 20년납 20년만기 | 월납 | 자동이체 | 2026년 12월 14일 ~2046년 12월 14일 24시 (20년)',
    // 요약표 (한 줄)
    '265 원격지사고시운반비용(자가용)  50만원  15',
    // 상세표
    '기본계약',
    '1 갱신형 일반상해사망(315간편가입)[기본계약]  20년/ 20년',
    '1백만원  85',
    '선택계약',
    '71 갱신형 뇌혈관질환진단및치료비Ⅱ[뇌혈관질환진단비Ⅱ](31간편가입)',
    '- 최초계약일부터 90일경과시점 이후 최초계약일부터 1년경과시점 전일 이전 진단  3백만원  11,442',
    '35  운전자용 자동차사고부상치료비(1-14급)[4-14급]  3,561',
    '참조  [비갱신형]',
    '36  ┗ 운전자용 자동차사고부상치료비(4급)  9백만원',
    '81  자동차사고 변호사선임비용(Ⅲ)  223',
    '5백만원',
    // 같은 담보가 다시 나와도 한 번만
    '265 원격지사고시운반비용(자가용)',
    '50만원  15',
  ];
  const r = organize(rule, [{ name: '예시.pdf', extracted: { type: 'pdf', pages: [{ lines }] } }]);
  assert.deepEqual(r.objects.map(o => [o.구분, o.담보명, o.가입금액, o.보험료, o.납입기간]), [
    ['', '원격지사고시운반비용(자가용)', 50, 15, '20년'],
    ['기본계약', '일반상해사망', 100, 85, '20년'],
    ['선택계약', '뇌혈관질환진단비Ⅱ', 300, 11442, '20년'],
    ['선택계약', '운전자용자동차사고부상치료비[4-14급]', '', 3561, '20년'],
    ['선택계약', '자동차사고변호사선임비용(Ⅲ)', 500, 223, '20년'],
  ]);
});
