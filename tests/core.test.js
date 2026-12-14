const test = require('node:test');
const assert = require('node:assert/strict');
const Core = require('../js/core.js');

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
