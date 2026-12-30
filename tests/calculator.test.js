const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Calc = require('../calculator/calc.js');
const { load, parseCSV } = require('../calculator/build.js');

const DIR = path.join(__dirname, 'fixtures', 'calculator');
const data = load(DIR);
const N = (amount) => ({ amount, type: '비갱신' });
const R = (amount, cycle = 20, max = 90) => ({ amount, type: '갱신', cycle, max });
const design = (picks, more) => ({ sex: '남', age: 40, payYears: 20, maturity: 90, picks: { injury_disability: N(1000), ...picks }, ...more });
const run = (picks, more, d = data) => Calc.plan(d, design(picks, more));
const without = (fn) => ({ ...data, renewals: data.renewals.filter((r) => !fn(r)) });

test('비갱신형과 갱신형을 담보별로 섞어 따로 더한다', () => {
  const p = run({ cerebrovascular: N(1000), ischemic: R(1000) });
  // 기본계약 1,000 + 뇌혈관 6,000 / 허혈성 갱신 1,600
  assert.deepEqual([p.now.fixed, p.now.renewal, p.now.total], [7000, 1600, 8600]);
});

test('갱신 직전 나이와 갱신 나이에서 보험료가 바뀐다', () => {
  const p = run({ ischemic: R(1000) });
  assert.equal(p.at(59).renewal, 1600);
  assert.equal(p.at(60).renewal, 3600);
  assert.equal(p.at(79).renewal, 3600);
  assert.equal(p.at(80).renewal, 8000);
});

test('비갱신형 납입이 끝나면 갱신형 보험료만 남는다', () => {
  const p = run({ cerebrovascular: N(1000), ischemic: R(1000) });
  assert.equal(p.at(59).fixed, 7000);
  assert.deepEqual([p.at(60).fixed, p.at(60).total], [0, 3600]);
});

test('최대 갱신나이에서 멈추고 마지막 짧은 주기도 맞다', () => {
  const p = run({ ischemic: R(1000) });
  assert.equal(p.at(89).renewal, 8000); // 80~89세, 10년짜리 마지막 회차
  assert.equal(p.at(90).total, 0);
  assert.equal(p.end, 90);
  // 기본계약 1,000x20년 + 1,600x20년 + 3,600x20년 + 8,000x10년
  assert.equal(p.lifetime, (1000 * 20 + 1600 * 20 + 3600 * 20 + 8000 * 10) * 12);
});

test('갱신주기가 다른 담보를 섞어도 각자 나이에 바뀐다', () => {
  const p = run({ cancer: R(1000, 10, 80), ischemic: R(1000) });
  assert.deepEqual(p.breaks, [40, 50, 60, 70, 80, 90]);
  assert.equal(p.at(50).renewal, 9000 + 900 + 1600);
  assert.equal(p.at(80).renewal, 8000);
});

test('예시표에 한 회차라도 없으면 총액을 숨기고 현재 보험료는 보여준다', () => {
  const p = run({ cerebrovascular_surgery: R(1000) });
  assert.equal(p.now.total, 1000 + 800);
  assert.equal(p.at(80).total, null);
  assert.deepEqual(p.at(80).missing, ['뇌혈관질환 수술비']);
  assert.equal(p.lifetime, null);
  assert.equal(p.paidBefore(80), (1000 * 20 + 800 * 20 + 1800 * 20) * 12);
  assert.equal(p.paidBefore(81), null);
});

test('다른 가입나이의 신규 보험료를 갱신보험료로 쓰지 않는다', () => {
  const d = without((r) => r.coverage_id === 'ischemic' && r.renewal_no === 1);
  d.renewals.push({ sex: '남', entry_age: 60, renewal_cycle_years: 20, renewal_no: 0, attained_age: 60, coverage_id: 'ischemic', max_renewal_age: 90, amount_manwon: 1000, monthly_premium: 7777 });
  assert.equal(run({ ischemic: R(1000) }, {}, d).at(60).total, null);
});

test('자료 없는 담보가 하나라도 있으면 합계를 내지 않는다', () => {
  const p = run({ cerebrovascular: N(1000), injury_surgery: R(100) });
  assert.equal(p.now.total, null);
  assert.deepEqual(p.now.missing, ['상해 수술비']);
  assert.equal(run({}, { age: 41 }).now.total, null);
});

test('표에 없는 가입금액은 비례 계산하지 않는다', () => {
  assert.equal(run({ cerebrovascular: N(1500) }).now.total, null);
});

test('유사암은 암에 연동되고, 갱신형 규칙이 없으면 자료 없음', () => {
  const minor = (p) => p.lines.find((l) => l.id === 'minor_cancer');
  assert.equal(minor(run({ cancer: N(5000) })).amount, 1000);
  assert.equal(minor(run({ cancer: N(0) })), undefined);
  assert.equal(minor(run({ cancer: R(1000, 10, 80) })).cycle, 10);
  const d = { ...data, product: { ...data.product, linked: [{ ...data.product.linked[0], when_renewal: null }] } };
  assert.deepEqual(run({ cancer: R(1000) }, {}, d).now.missing, ['유사암 진단비']);
});

test('90세 만기여도 질병 후유장해는 80세 만기로 계산한다', () => {
  const p = run({ disease_disability: N(1000) });
  const l = p.lines.find((x) => x.id === 'disease_disability');
  assert.equal(l.end, 80);
  assert.equal(p.now.total, 6000);
});

test('선택지는 자료에 있는 것만 나온다', () => {
  const o = Calc.options(data, design({}), 'cancer');
  assert.deepEqual(o.renewal, [{ cycle: 10, max: 80 }, { cycle: 20, max: 90 }]);
  assert.equal(o.fixed, true);
  assert.deepEqual(Calc.options(data, design({}), 'injury_surgery').renewal, []);
  assert.equal(Calc.options(data, design({}, { payYears: 25 }), 'cancer').fixed, false);
});

test('구성 비교: 갱신형이 없는 기본계약은 비갱신형으로 남긴다', () => {
  const v = Calc.variants(data, design({ cerebrovascular: N(1000), ischemic: N(1000) }));
  assert.equal(v.renewal.lines.find((l) => l.id === 'injury_disability').type, '비갱신');
  assert.equal(v.renewal.now.total, 1000 + 2400 + 1600);
  assert.equal(v.fixed.now.total, 11000);
  // 섞은 구성: product.json의 mixed_renewal
  assert.equal(v.mixed.lines.filter((l) => l.type === '갱신').length, 2);
});

test('누적 납입액이 뒤집히는 나이', () => {
  const v = Calc.variants(data, design({ cerebrovascular: N(1000) }));
  // 비갱신 7,000x20년=140,000 / 갱신 3,400x20년=68,000 이후 연 5,400 → 14년째에 넘음
  const c = Calc.crossover(v.fixed, v.renewal);
  assert.equal(c, 74);
  assert.ok(v.renewal.paidBefore(c) >= v.fixed.paidBefore(c));
  assert.ok(v.renewal.paidBefore(c - 1) < v.fixed.paidBefore(c - 1));
  const gap = Calc.variants(data, design({ cerebrovascular_surgery: N(1000) }));
  assert.equal(Calc.crossover(gap.fixed, gap.renewal), null);
});

test('보장 종료 나이가 다르면 알려준다', () => {
  const v = Calc.variants(data, design({ cancer: R(1000, 10, 80) }));
  assert.deepEqual(Calc.endDiffs([v.fixed, v.renewal]).map((x) => [x.name, x.ends]), [
    ['암 진단비 (유사암 제외)', [90, 80]], ['유사암 진단비', [90, 80]]]);
});

test('할인과 최소보험료는 확인된 구간에만 적용한다', () => {
  const product = { ...data.product, discounts: [{ name: '할인', over: 0, rate: 0.05, round_unit: 10, applies: 'first' }], min_premium: 5000 };
  const p = run({ ischemic: R(1000) }, {}, { ...data, product });
  assert.deepEqual([p.now.before, p.now.discount, p.now.total], [2600, 130, 5000]);
  assert.equal(p.at(60).total, 3600);
  assert.equal(p.at(90).total, 0);
});

test('합계 끝자리는 제안서처럼 절사한다', () => {
  const d = { ...data, product: { ...data.product, total_round_unit: 1000 } };
  const p = run({ ischemic: R(1000) }, {}, d);
  assert.deepEqual([p.now.before, p.now.total], [2600, 2000]);
});

test('자료 검사: 틀린 줄은 거절한다', () => {
  const tmp = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'calc-'));
  const bad = (file, from, to, re) => {
    for (const f of fs.readdirSync(DIR)) fs.copyFileSync(path.join(DIR, f), path.join(tmp, f));
    const p = path.join(tmp, file), s = fs.readFileSync(p, 'utf8');
    assert.ok(s.includes(from), from);
    fs.writeFileSync(p, s.replace(from, to));
    assert.throws(() => load(tmp), re);
  };
  bad('renewal_rates.csv', '20,1,60,cancer', '20,1,61,cancer', /attained_age/);
  bad('renewal_rates.csv', '최초', '갱신예시', /value_type/);
  bad('rates.csv', '시험용_가짜자료.pdf', '홍길동님_제안서.pdf', /고객 이름/);
  bad('rates.csv', '시험용_가짜자료.pdf', '', /source_file/);
  bad('rates.csv', ',10000,시험용', ',,시험용', /monthly_premium/);
  bad('rates.csv', 'TEST,2026-12,남,40,20,cancer,90,3000', 'TEST,2026-12,남,40,20,cancer,90,1000', /두 번/);
  fs.rmSync(tmp, { recursive: true });
  assert.deepEqual(parseCSV('\uFEFFa,b\r\n"1,000",x\r\n'), [{ a: '1,000', b: 'x', line: 2 }]);
});

test('고객 화면 자료에는 출처 파일명이 없고, 실제 자료 폴더에는 시험용 숫자가 없다', () => {
  assert.ok(!JSON.stringify(data).includes('.pdf'));
  const real = load(path.join(__dirname, '..', 'calculator', 'rates'));
  assert.ok(!real.product.test_only);
});

test('화면이 읽는 rates.js는 rates 폴더와 같다', () => {
  const root = path.join(__dirname, '..', 'calculator');
  const js = fs.readFileSync(path.join(root, 'rates.js'), 'utf8');
  assert.deepEqual(JSON.parse(js.slice(js.indexOf('{'), js.lastIndexOf('}') + 1)), load(path.join(root, 'rates')));
});

test('실제 자료: 메리츠 50세 여성 진단비 3종 합계', () => {
  const real = load(path.join(__dirname, '..', 'calculator', 'rates'));
  const p = (amount) => ({ amount, type: '비갱신' });
  const v = Calc.variants(real, { sex: '여', age: 50, payYears: 20, maturity: 100,
    picks: { cancer: p(5000), cerebrovascular: p(2000), ischemic: p(2000), injury_death: p(100), injury_disability80: p(100) } });
  assert.equal(v.fixed.now.total, 159250);
  assert.deepEqual([50, 70, 90, 100].map((a) => v.renewal.at(a).total), [80270, 194110, 273290, 0]);
  assert.equal(Calc.crossover(v.fixed, v.renewal), 79);
});
