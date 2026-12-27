const test = require('node:test');
const assert = require('node:assert/strict');
const Core = require('../js/core.js');
const C = Core;

test('만 나이와 보험나이', () => {
  assert.equal(Core.age('1990-06-15', '2026-06-14'), 35);
  assert.equal(Core.age('1990-06-15', '2026-06-15'), 36);
  // 만 36세 + 5개월 → 보험나이 36
  assert.equal(Core.insuranceAge('1990-06-15', '2026-11-14'), 36);
  // 만 36세 + 6개월 → 보험나이 37
  assert.equal(Core.insuranceAge('1990-06-15', '2026-12-15'), 37);
});

test('상령일: 생일 + 6개월', () => {
  assert.equal(Core.nextInsuranceAgeChange('1990-06-15', '2026-12-13'), '2026-12-15');
  assert.equal(Core.nextInsuranceAgeChange('1990-06-15', '2026-12-16'), '2027-12-15');
  // 8/31 생 → 2/28 (말일 보정)
  assert.equal(Core.nextInsuranceAgeChange('1985-08-31', '2027-01-01'), '2027-02-28');
});

test('다음 생일까지 남은 일수', () => {
  assert.equal(Core.daysUntilBirthday('1990-12-13', '2026-12-13'), 0);
  assert.equal(Core.daysUntilBirthday('1990-12-20', '2026-12-13'), 7);
  assert.equal(Core.daysUntilBirthday('1990-01-01', '2026-12-13'), 19);
});

test('날짜 검증', () => {
  assert.equal(Core.parseDate('2026-02-30'), null);
  assert.equal(Core.parseDate('abc'), null);
  assert.equal(Core.daysBetween('2026-12-01', '2026-12-13'), 12);
  assert.equal(Core.addDays('2026-12-30', 3), '2027-01-02');
});

test('고객 검증', () => {
  assert.deepEqual(Core.validateCustomer({ name: '' }), ['이름을 입력하세요.']);
  assert.equal(Core.validateCustomer({ name: '홍길동', phone: '010-1234-5678' }).length, 0);
  assert.equal(Core.validateCustomer({ name: '홍길동', birth: '1990-13-01' }).length, 1);
});

test('고객 검색', () => {
  const list = [
    Core.normalizeCustomer({ name: '김민수', job: '간호사', stage: 'meeting' }),
    Core.normalizeCustomer({ name: '이영희', referrer: '김민수', stage: 'prospect' }),
  ];
  assert.equal(Core.searchCustomers(list, '김민수').length, 2);
  assert.equal(Core.searchCustomers(list, '간호').length, 1);
  assert.equal(Core.searchCustomers(list, '', 'prospect').length, 1);
});

test('보장 점검: 충분/부족/없음', () => {
  const r = Core.coverageGap({ cancer: 3000, brain: 500, medical: 1 });
  const by = Object.fromEntries(r.rows.map(x => [x.id, x]));
  assert.equal(by.cancer.status, 'ok');
  assert.equal(by.brain.status, 'short');
  assert.equal(by.brain.gap, 500);
  assert.equal(by.heart.status, 'none');
  assert.equal(by.medical.status, 'ok');
  assert.equal(r.okCount, 2);
  assert.ok(r.score > 0 && r.score < 100);
  // 권장값 변경 반영
  const r2 = Core.coverageGap({ brain: 500 }, { brain: 500 });
  assert.equal(r2.rows.find(x => x.id === 'brain').status, 'ok');
});

test('금액 표시', () => {
  assert.equal(Core.formatManwon(3000), '3,000만원');
  assert.equal(Core.formatManwon(10000), '1억원');
  assert.equal(Core.formatManwon(15000), '1억 5,000만원');
});

test('활동 집계와 목표 페이스', () => {
  const acts = [
    { type: 'call', date: '2026-12-01' }, { type: 'call', date: '2026-12-02' },
    { type: 'meet', date: '2026-12-03' }, { type: 'call', date: '2026-11-30' },
  ];
  const counts = Core.countActivities(acts, '2026-12');
  assert.equal(counts.call, 2);
  assert.equal(counts.meet, 1);
  const prog = Core.goalProgress(counts, { call: 31 }, '2026-12-10');
  const call = prog.find(p => p.id === 'call');
  assert.equal(call.expected, 10);
  assert.equal(call.behind, true);
});

test('전환 깔때기: 보류여도 도달 단계 유지', () => {
  const a = Core.updateMaxStage({ stage: 'proposal' });
  a.stage = 'hold';
  Core.updateMaxStage(a);
  assert.equal(a.maxStage, 'proposal');
  const f = Core.funnel([a, Core.updateMaxStage({ stage: 'prospect' })]);
  assert.equal(f[0].reached, 2);
  assert.equal(f.find(x => x.id === 'proposal').reached, 1);
  assert.equal(f.find(x => x.id === 'contact').rate, 50);
});

test('오늘 할 일', () => {
  const today = '2026-12-13';
  const tasks = Core.todayTasks([
    { id: '1', name: '지난약속', stage: 'meeting', nextContact: '2026-12-10' },
    { id: '2', name: '생일', stage: 'contract', birth: '1980-12-15' },
    { id: '3', name: '상령', stage: 'proposal', birth: '1990-06-20', nextContact: '2026-12-20' },
    { id: '4', name: '주년', stage: 'contract', contractDate: '2025-12-20' },
    { id: '5', name: '방치', stage: 'contact', createdAt: '2026-10-01' },
  ], today);
  const kinds = tasks.map(t => t.kind + ':' + t.name);
  assert.ok(kinds.includes('followup:지난약속'));
  assert.ok(kinds.includes('birthday:생일'));
  assert.ok(kinds.includes('ageChange:상령'));
  assert.ok(kinds.includes('anniversary:주년'));
  assert.ok(kinds.includes('stale:방치'));
  assert.equal(tasks[0].kind, 'followup');
});

test('CSV 내보내기는 쉼표·따옴표를 처리', () => {
  const csv = Core.customersToCSV([Core.normalizeCustomer({ name: '홍"길동', memo: 'a,b' })]);
  assert.ok(csv.includes('"홍""길동"'));
  assert.ok(csv.includes('"a,b"'));
});

test('백업 검증', () => {
  assert.equal(Core.validateBackup(Core.emptyState()), null);
  assert.ok(Core.validateBackup({}));
});

test('고객유치: 목표 역산과 내 데이터 전환율', () => {
  const plan = C.reversePlan(10, { contact: 50, meeting: 40, proposal: 70, contract: 50 });
  const by = Object.fromEntries(plan.map(r => [r.id, r]));
  assert.equal(by.contract.month, 10);
  assert.equal(by.proposal.month, 20);
  assert.equal(by.meeting.month, 29);
  assert.equal(by.contact.month, 73);
  assert.equal(by.prospect.month, 146);
  assert.equal(by.meeting.week, 7);
  // 전환율 0이나 이상값은 1~100으로 막음
  assert.ok(C.reversePlan(3, { contract: 0 }).every(r => Number.isFinite(r.month)));

  // 제안까지 간 고객 6명 중 3명 계약 → 계약 전환율 50%는 내 데이터, 표본 부족 단계는 시작값
  const custs = [];
  for (let i = 0; i < 6; i++) custs.push({ stage: i < 3 ? 'contract' : 'proposal', maxStage: i < 3 ? 'contract' : 'proposal' });
  const r = C.ratesFromFunnel(custs, {});
  assert.equal(r.rates.contract, 50);
  assert.match(r.origin.contract, /내 데이터/);
  const r2 = C.ratesFromFunnel([], { meeting: 25 });
  assert.equal(r2.rates.meeting, 25);
  assert.equal(r2.origin.meeting, '직접 입력');
  assert.equal(r2.origin.contract, '시작값');
});

test('고객유치: 소개 요청 대상과 통계', () => {
  const custs = [
    { id: 'a', name: '홍길동', stage: 'contract', contractDate: '2026-12-20', premium: 50000 },
    { id: 'b', name: '김예시', stage: 'contract', contractDate: '2026-10-01' },
    { id: 'c', name: '이예시', stage: 'meeting', referrer: '홍길동', createdAt: '2026-12-22', source: '소개' },
    { id: 'd', name: '박예시', stage: 'contract', referrer: '홍길동', premium: 30000, contractDate: '2026-12-01' },
  ];
  const acts = [
    { customerId: 'b', type: 'claim', date: '2026-12-15' },
    { customerId: 'd', type: 'ask', date: '2026-12-10' },
    { customerId: 'a', type: 'ask', date: '2026-12-26' },
    { customerId: 'c', type: 'referral', date: '2026-12-22' },
  ];
  const list = C.referralCandidates(custs, acts, '2026-12-27');
  // a는 이미 요청함, d는 계약 후 요청함 → 청구 도운 b만
  assert.deepEqual(list.map(x => [x.name, x.kind]), [['김예시', 'afterClaim']]);
  const st = C.referralStats(custs, acts, '2026-12');
  assert.equal(st.asks, 2);
  assert.equal(st.received, 1);
  assert.equal(st.yieldPct, 50);
  assert.deepEqual(st.topReferrers[0], { name: '홍길동', referred: 2, contracts: 1, premium: 30000 });
});

test('고객유치: 콘텐츠 심의 확인과 온라인 문의 알림', () => {
  const x = C.normalizeContent({ topic: '청구 서류 3가지', status: 'posted', hasContact: true });
  assert.ok(C.contentIssues(x).some(m => /업무광고/.test(m)));
  assert.ok(!C.contentIssues(Object.assign({}, x, { reviewNo: '심의-1' })).some(m => /업무광고/.test(m)));
  assert.deepEqual(C.contentIssues(C.normalizeContent({ topic: '정보 글', status: 'posted', hasContact: false })), []);
  assert.equal(C.normalizeContent({ status: '이상' }).status, 'idea');

  const tasks = C.todayTasks([{ id: 'n', name: '홍길동', source: '블로그', stage: 'prospect', createdAt: '2026-12-26' }], '2026-12-27');
  assert.equal(tasks[0].kind, 'newLead');
  assert.match(tasks[0].text, /1일째 미연락/);
  // 연락을 한 번이라도 했으면 알림 없음
  assert.equal(C.todayTasks([{ id: 'n', name: '홍길동', source: '블로그', stage: 'prospect', createdAt: '2026-12-26', lastActivity: '2026-12-26' }], '2026-12-27')
    .filter(t => t.kind === 'newLead').length, 0);
});

test('나이대·성별 분류', () => {
  const rows = C.segments([
    { birth: '1990-01-01', gender: '여', tags: ['청구 도움', '자영업'] },
    { birth: '1991-05-05', gender: '여', tags: ['청구 도움'] },
    { birth: '', gender: '', tags: [] },
  ], '2026-12-27');
  assert.deepEqual(rows.map(r => [r.band, r.gender, r.n]), [['30대', '여', 2], ['나이 미입력', '미입력', 1]]);
  assert.deepEqual(rows[0].needs, { '청구 도움': 2 });
});
