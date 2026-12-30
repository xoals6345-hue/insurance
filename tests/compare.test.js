const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { load } = require('../calculator/build.js');
const { compareData, compareGroups, checkDollar, checkFound, inject } = require('../consult-form/make-preview.js');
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
const NONE = [null, null, null, null]; // 남성 자료는 아직 없다
// 시험용 가짜 자료: 50세 줄을 다른 나이로 옮기고 금액을 바꾼다
function withAge(age) {
  const start = data.renewals.filter((r) => r.renewal_no === 0), renewals = [];
  for (const r of start) for (let n = 0; age + n * 20 < 100; n++) renewals.push({ ...r, entry_age: age, renewal_no: n, attained_age: age + n * 20, monthly_premium: 1000 * (n + 1) });
  return { ...data, rates: [...data.rates, ...data.rates.map((r) => ({ ...r, insurance_age: age, monthly_premium: 3000 }))], renewals: [...data.renewals, ...renewals] };
}
test('나이대: 갱신형과 비갱신형이 모두 있는 나이대만 채운다', () => {
  const ages = (d) => compareGroups(d).map((g) => g.data && g.data.age);
  assert.deepEqual(ages(data), [null, null, 50, null, ...NONE]);
  assert.deepEqual(ages(withAge(30)), [30, null, 50, null, ...NONE]);
  const onlyFixed = { ...withAge(40), renewals: data.renewals };
  assert.deepEqual(ages(onlyFixed), [null, null, 50, null, ...NONE]);
});
test('나이대: 다른 나이의 금액이 섞이지 않는다', () => {
  const [a, , c] = compareGroups(withAge(30));
  assert.deepEqual(a.data.stages[0].renewal, [[30, 50, 4000], [50, 70, 8000], [70, 90, 12000], [90, 100, 16000]]);
  assert.deepEqual(a.data.stages[0].fixed, [[30, 50, 12000]]);
  assert.deepEqual(c.data, compareData(data));
});
test('받을 보험금은 고른 담보의 제안서 가입금액과 같다', () => {
  const last = compareData(data).stages.at(-1).pays.map((p) => p[2]);
  assert.deepEqual(last, ['5,000만원', '1,000만원', '2,000만원', '2,000만원', '10,000만원', '20만원', '100만원', '1,000만원', '1,000만원']);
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
test('계산기: 담보별 보험료를 더하면 제안서 합계와 같고, 금액을 바꾸면 비례한다', () => {
  const d = compareData(data);
  const total = (kind, n, rate) => Math.floor(d.parts.slice(0, n < 5 ? n : d.parts.length).reduce((sum, p) => sum + p[kind][0] * (p.scale ? rate : 1), d.base[kind][0]) / 10) * 10;
  d.stages.forEach((stage, i) => { for (const kind of ['fixed', 'renewal']) assert.equal(total(kind, i + 1, 1), stage[kind][0][2]); });
  assert.deepEqual(d.parts.map((p) => [p.name, p.scale, p.top]), [['암', true, 5000], ['뇌', true, 2000], ['심장', true, 2000], ['암 후유장해', false, 10000], ['질병 수술비', false, 20], ['상해 수술비', false, 100], ['뇌혈관질환 수술비', false, 1], ['허혈성심장질환 수술비', false, 1]]);
  for (const [i, id] of ['disease_surgery', 'injury_surgery', 'cerebrovascular_surgery', 'ischemic_surgery'].entries()) assert.equal(Math.round(d.parts[4 + i].fixed[0]), data.rates.find((r) => r.coverage_id === id).monthly_premium);
  assert.deepEqual(d.parts.map((p) => p.group || ''), ['', '', '', '후유장해', '수술비', '수술비', '수술비', '수술비']);
  assert.deepEqual(d.parts.map((p) => p.levels || null).slice(3), [[0, 1000, 3000, 5000, 10000], [0, 20, 50, 100, 150], [0, 50, 100, 200, 300], null, null]);
  const cancer = data.rates.filter((r) => ['cancer', 'minor_cancer'].includes(r.coverage_id)).reduce((sum, r) => sum + r.monthly_premium, 0);
  assert.equal(d.parts[0].fixed[0], cancer);
  assert.equal(d.parts[0].fixed[0] / 5 % 1, 0);
});
test('성별: 남성 자료는 남성 칸에만 들어간다', () => {
  const male = { ...data, rates: data.rates.map((r) => ({ ...r, sex: '남' })), renewals: data.renewals.map((r) => ({ ...r, sex: '남' })) };
  const filled = compareGroups([data, male]).filter((g) => g.data).map((g) => [g.sex, g.label, g.line, g.data.who.slice(0, 6)]);
  assert.deepEqual(filled, [['여', '50대', 0, '50세 여성'], ['남', '50대', 0, '50세 남성']]);
  male.product = { ...male.product, product_id: 'OTHER' };
  assert.equal(compareGroups([data, male]).at(-2).line, 1);
  // 상품이 같아도 담보 구성이 다르면 막대로 견주지 않는다
  male.product = { ...data.product, compare: { stages: [{ short: '암', pays: [['암 진단', '최초 1회', ['cancer']]] }], limit: '', note: '' } };
  assert.equal(compareGroups([data, male]).at(-2).line, 1);
});
test('만기가 다른 상품은 둘 다 보장되는 나이까지만 견주고, 기본 계약 이름과 문구를 자료에서 가져온다', () => {
  const short = { ...data, rates: data.rates.map((r) => ({ ...r, coverage_maturity: 90 })) };
  short.product = { ...short.product, compare: { ...short.product.compare, stages: [{ short: '암', pays: [['암 진단', '최초 1회', ['cancer']]] }], limit: '', note: '', basic: { fixed: '사망', renewal: '장해' }, who: '간편심사 보험입니다.', save_sub: '차이가 작습니다.' } };
  const d = compareData(short);
  assert.deepEqual([d.end, d.ages.at(-1), d.spans.renewal], [90, 90, [[50, 70], [70, 90]]]);
  assert.match(d.note, /최대 100세까지입니다\. 둘 다 보장되는 90세까지만/);
  assert.equal(d.unit, 10);
  assert.deepEqual([d.basic.fixed, d.sub, d.who], ['사망', '차이가 작습니다.', '50세 여성 예시입니다. 간편심사 보험입니다.']);
  assert.doesNotMatch(compareData(data).note, /둘 다 보장되는/);
});
test('넣거나 빼기만 하는 진단비(once)는 비례 계산하지 않고, 함께 들어가는 담보가 없으면 안내에서 뺀다', () => {
  const one = { ...data, product: { ...data.product, linked: [], compare: { limit: '', note: '', stages: [{ short: '암', pays: [['암 진단', '최초 1회', ['cancer']]] }, { short: '+유사암 진단비', once: true, pays: [['유사암 진단', '최초 1회', ['minor_cancer']]] }] } } };
  const d = compareData(one);
  assert.deepEqual(d.parts.map((p) => [p.name, p.scale, p.once]), [['암', true, 0], ['유사암 진단비', false, 1000]]);
  assert.doesNotMatch(d.note, /함께 들어가고/);
});
test('달러 종신: 자료가 없으면 칸을 비워 두고, 있으면 넣으며, 빠진 값이 있으면 막는다', () => {
  assert.match(inject(html, null), /id="dollar-data">null</);
  const d = { base: '2026년 1월', who: '40세 여성', pay: 7, before: 40, rates: [[7, 98], [10, 120]], fx: { now: ['오늘', 1300], past: [[10, '10년 전', 1200]], recent: [2, '2년 전', 1400] } }; // 시험용 숫자
  assert.ok(inject(html, null, d).includes(`id="dollar-data">${JSON.stringify(d)}<`));
  for (const bad of [{ ...d, before: undefined }, { ...d, rates: [[10, 120], [7, 98]] }, { ...d, pay: 3 }, { ...d, fx: undefined }, { ...d, long: { base: '2026년 1월', who: '40세 여성', pay: 7, monthly: 100, back: 12000 } }]) assert.throws(() => checkDollar(bad), /달러 종신 자료/);
});
test('미청구 보험금: 자료가 없으면 비워 두고, 합계만 넣으며, 고객별 금액은 막는다', () => {
  assert.match(inject(html, null), /id="found-data">null</);
  const f = { sum: 3000000, people: 3, when: '2026년 1월' }; // 시험용 숫자
  assert.ok(inject(html, null, null, f).includes(`id="found-data">${JSON.stringify(f)}<`));
  for (const bad of [{ ...f, people: 0 }, { ...f, when: '' }, { ...f, rows: [[1, 1000000]] }]) assert.throws(() => checkFound(bad), /미청구 보험금 자료/);
});
