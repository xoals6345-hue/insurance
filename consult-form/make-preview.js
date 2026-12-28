// 상담 페이지에 갱신·비갱신 비교 자료를 넣은 미리보기 파일을 만든다.
//   node consult-form/make-preview.js <저장할 html> [보험료 자료 폴더]
// 심의 전에는 미리보기(preview.html)로만 쓴다. index.html은 자료가 비어 있어 비교 구역이 나오지 않는다.
const fs = require('node:fs');
const path = require('node:path');
const Calc = require('../calculator/calc.js');
const { load } = require('../calculator/build.js');

// 보장 크기 단계: 앞 단계에 담보를 하나씩 더한다
const STAGES = [
  { short: '암', add: ['cancer'] },
  { short: '+뇌', add: ['cerebrovascular'] },
  { short: '+심장', add: ['ischemic'] },
  { short: '+수술비', add: ['disease_surgery', 'injury_surgery', 'cerebrovascular_surgery', 'ischemic_surgery'] },
];
const amountText = (n) => n.toLocaleString('ko-KR') + '만원';

function compareData(data) {
  const base = data.rates[0], byId = new Map(data.coverages.map((c) => [c.id, c]));
  const d = { sex: base.sex, age: base.insurance_age, payYears: base.pay_years, maturity: base.coverage_maturity, picks: {} };
  const linked = new Set(data.product.linked.map((l) => l.target));
  for (const c of data.coverages) if (c.required) d.picks[c.id] = { amount: c.default, type: Calc.FIXED };
  let diagnosis = 0;
  const items = [];
  const stages = STAGES.map((stage) => {
    for (const id of stage.add) {
      const c = byId.get(id), amount = Math.max(...c.steps);
      d.picks[id] = { amount, type: Calc.FIXED };
      if (c.group === '진단비') { diagnosis += amount; items.push(`${c.name.replace(/ \(.*/, '')} ${amountText(amount)}`); }
    }
    if (stage.add.length > 1) items.push(`수술비 ${stage.add.length}가지`);
    const v = Calc.variants(data, d);
    const parts = (p, end) => p.breaks.filter((a) => a < end).map((a, i, all) => {
      const total = p.at(a).total;
      if (total === null) throw new Error(`${a}세 보험료 자료가 없습니다: ${p.at(a).missing.join(', ')}`);
      return [a, all[i + 1] || end, total];
    }).filter((x) => x[2] > 0);
    return { short: stage.short, title: `진단비 ${amountText(diagnosis)}${stage.add.length > 1 ? ' + 수술비' : ''}`, items: [...items], fixed: parts(v.fixed, v.fixed.end), renewal: parts(v.renewal, v.renewal.end) };
  });
  if ((d.maturity - d.age) % 10) throw new Error('나이 눈금이 10살 단위라 가입나이와 만기의 차이가 10의 배수여야 합니다');
  const cycle = data.renewals[0].renewal_cycle_years, extra = data.coverages.filter((c) => linked.has(c.id)).map((c) => c.name);
  return {
    age: d.age, end: d.maturity, start: 2, ages: Array.from({ length: (d.maturity - d.age) / 10 + 1 }, (_, i) => d.age + i * 10),
    who: `${d.age}세 ${d.sex === '여' ? '여성' : '남성'} 예시입니다. 막대를 옆으로 밀면 금액이 바뀝니다.`,
    note: `보험사 한 곳의 가입제안서(${data.base_month.replace('-', '년 ')}월) 예시이며 실제 보험료는 나이·성별·건강·상품에 따라 다릅니다. 비갱신형은 ${d.payYears}년 납입 ${d.maturity}세 만기, 갱신형은 ${cycle}년마다 갱신해 최대 ${d.maturity}세까지입니다. 갱신 뒤 금액은 제안서의 예상 금액이라 실제와 다를 수 있습니다. ${extra.join(', ')}와 상해 기본 담보가 함께 들어 있습니다.`,
    stages,
  };
}

function inject(html, compare) {
  const mark = 'id="compare-data">null<';
  if (html.split(mark).length !== 2) throw new Error('index.html에서 비교 자료 자리를 찾지 못했습니다');
  return html.replace(mark, () => `id="compare-data">${JSON.stringify(compare).replace(/</g, '\\u003c')}<`);
}

module.exports = { compareData, inject };

if (require.main === module) {
  const [out, dir = path.join(__dirname, '../calculator/rates')] = process.argv.slice(2);
  if (!out) { console.error('사용법: node consult-form/make-preview.js <저장할 html> [보험료 자료 폴더]'); process.exit(1); }
  const loaded = load(dir);
  if (loaded.errors && loaded.errors.length) { console.error(loaded.errors.join('\n')); process.exit(1); }
  const compare = compareData(loaded.data || loaded);
  fs.writeFileSync(out, inject(fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8'), compare));
  for (const g of compare.stages) console.log(g.title, '| 비갱신', JSON.stringify(g.fixed), '| 갱신', JSON.stringify(g.renewal));
}
