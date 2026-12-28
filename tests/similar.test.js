const { test } = require('node:test');
const assert = require('node:assert');
const { check, build } = require('../similar/build.js');
const sample = () => structuredClone(require('../similar/sample.json'));

test('비슷한 설계: 정상 자료는 화면에 들어간다', () => {
  assert.deepEqual(check(sample()), []);
  assert.match(build(sample()), /const DATA = \{"band"/);
});
test('비슷한 설계: 담보 합계가 월 보험료보다 크면 막는다', () => {
  const d = sample(); d.examples[0].total = 1000; d.examples[0].renewalPart = 0;
  assert.throws(() => build(d), /담보 합계/);
});
test('비슷한 설계: 절반 넘게 갱신형이면 비갱신형으로 못 넣는다', () => {
  const d = sample(); d.examples[0].renewalPart = 60000;
  assert.throws(() => build(d), /절반 넘게/);
});
