const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { load } = require('../calculator/build.js');
const { compareData, inject } = require('../consult-form/make-preview.js');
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
  assert.match(inject(html, compareData(data)), /id="compare-data">\{"age":50/);
});
