const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { load } = require('../calculator/build.js');
const { compareData, compareGroups, inject } = require('../consult-form/make-preview.js');
const data = load(path.join(__dirname, '../calculator/rates'));
const html = fs.readFileSync(path.join(__dirname, '../consult-form/index.html'), 'utf8');

test('비교 자료: 첫 단계는 제안서 금액의 합계와 같다', () => {
  const ids = ['cancer', 'minor_cancer', 'injury_death', 'injury_disability80'];
  const sum = (rows) => Math.floor(rows.filter((r) => ids.includes(r.coverage_id)).reduce((s, r) => s + r.monthly_premium, 0) / 10) * 10;
  const stage = compareData(data).stages[0];
  assert.deepEqual(stage.fixed, [[50, 70, sum(data.rates)]]);
  assert.deepEqual(stage.renewal.map((x) => x[2]), [0, 1, 2].map((n) => sum(data.renewals.filter((r) => r.renewal_no === n))));
});
test('비교 자료: 갱신 뒤 금액이 하나라도 없으면 만들지 않는다', () => {
  const cut = { ...data, renewals: data.renewals.filter((r) => !(r.coverage_id === 'cancer' && r.renewal_no === 2)) };
  assert.throws(() => compareData(cut), /자료가 없습니다/);
});
test('상담 페이지 원본에는 보험료가 들어 있지 않다', () => {
  assert.match(html, /id="compare-data">null</);
  assert.match(inject(html, compareGroups(data)), /id="compare-data">\[\{"label":"30대"/);
});
// 시험용 가짜 자료: 50세 줄을 다른 나이로 옮기고 금액을 바꾼다
function withAge(age) {
  const start = data.renewals.filter((r) => r.renewal_no === 0), renewals = [];
  for (const r of start) for (let n = 0; age + n * 20 < 100; n++) renewals.push({ ...r, entry_age: age, renewal_no: n, attained_age: age + n * 20, monthly_premium: 1000 * (n + 1) });
  return { ...data, rates: [...data.rates, ...data.rates.map((r) => ({ ...r, insurance_age: age, monthly_premium: 3000 }))], renewals: [...data.renewals, ...renewals] };
}
test('나이대: 갱신형과 비갱신형이 모두 있는 나이대만 채운다', () => {
  const ages = (d) => compareGroups(d).map((g) => g.data && g.data.age);
  assert.deepEqual(ages(data), [null, null, 50, null]);
  assert.deepEqual(ages(withAge(30)), [30, null, 50, null]);
  const onlyFixed = { ...withAge(40), renewals: data.renewals };
  assert.deepEqual(ages(onlyFixed), [null, null, 50, null]);
});
test('나이대: 다른 나이의 금액이 섞이지 않는다', () => {
  const [a, , c] = compareGroups(withAge(30));
  assert.deepEqual(a.data.stages[0].renewal, [[30, 50, 4000], [50, 70, 8000], [70, 90, 12000], [90, 100, 16000]]);
  assert.deepEqual(a.data.stages[0].fixed, [[30, 50, 12000]]);
  assert.deepEqual(c.data, compareData(data));
});
test('받을 보험금은 고른 담보의 제안서 가입금액과 같다', () => {
  const last = compareData(data).stages.at(-1).pays.map((p) => p[2]);
  assert.deepEqual(last, ['5,000만원', '1,000만원', '2,000만원', '2,000만원', '20만원', '100만원', '1,000만원', '1,000만원']);
});

test('나이대: 45세처럼 10살 단위가 아니어도 100세까지 눈금을 만든다', () => {
  const g = compareGroups(withAge(45))[1].data;
  assert.deepEqual(g.ages, [45, 55, 65, 75, 85, 95, 100]);
  assert.deepEqual(g.stages[0].renewal, [[45, 65, 4000], [65, 85, 8000], [85, 100, 12000]]);
});
test('나이대: 상품이 다른 자료를 따로 받아 각 나이대에 넣는다', () => {
  const only = (age) => { const d = withAge(age); return { ...d, rates: d.rates.filter((r) => r.insurance_age === age), renewals: d.renewals.filter((r) => r.entry_age === age) }; };
  const other = only(45);
  other.product = { ...other.product, compare: { limit: '다른 상품 제한', note: '다른 상품 안내.', stages: [{ short: '암+뇌', pays: [['진단', '하나만', ['cancer', 'cerebrovascular']]] }] } };
  const [a, b, c] = compareGroups([data, other]);
  assert.equal(a.data, null);
  assert.deepEqual([b.data.limit, b.data.stages[0].title, b.data.stages[0].pays], ['다른 상품 제한', '진단비 5,000만원', [['진단', '하나만', '2,000만~5,000만원']]]);
  assert.match(b.data.note, /다른 상품 안내/);
  assert.deepEqual(c.data, compareData(data));
});
test('계산기: 담보를 따로 켠 조합도 나이 구간이 같고, 순서대로 켠 조합은 그래프 단계와 금액이 같다', () => {
  const d = compareData(data);
  assert.equal(d.mixes.length, 2 ** d.stages.length);
  assert.equal(d.parts.length, d.stages.length);
  d.stages.forEach(({ short, ...stage }, i) => assert.deepEqual(d.mixes[2 ** (i + 1) - 1], stage));
  for (const m of d.mixes.slice(1)) for (const kind of ['fixed', 'renewal']) assert.deepEqual(m[kind].map((p) => p.slice(0, 2)), d.stages[0][kind].map((p) => p.slice(0, 2)));
  assert.deepEqual(d.mixes[2].pays.map((p) => p[0]), ['뇌혈관질환 진단']);
});
