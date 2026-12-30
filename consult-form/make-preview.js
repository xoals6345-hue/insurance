// 상담 페이지에 갱신·비갱신 비교 자료를 넣은 미리보기 파일을 만든다.
//   node consult-form/make-preview.js <저장할 html> [보험료 자료 폴더 ...]   상품이 다르면 폴더를 나눠 여러 개 적는다
// 심의 전에는 미리보기(preview.html)로만 쓴다. index.html은 자료가 비어 있어 비교 구역이 나오지 않는다.
const fs = require('node:fs');
const path = require('node:path');
const Calc = require('../calculator/calc.js');
const { load } = require('../calculator/build.js');

// 보장 크기 단계: 앞 단계에 담보를 하나씩 더한다.
// pays는 보험금 칸에 보여 줄 [이름, 지급 조건, 담보들]이고, 금액은 담보의 가입금액에서 가져온다 (제안서의 담보 설명 기준).
// 상품이 다르면 자료 폴더의 product.json에 compare: { stages, limit, note }를 적어 바꾼다.
// 필요하면 basic: { fixed, renewal }(항상 들어 있는 기본 담보 이름), who(대상 안내), save_sub(차액 모으기 설명)도 적는다.
// 계산기에서 제안서 금액의 1~3배 대신 이 금액(만원)으로 고르는 담보. 제안서 금액은 늘 함께 넣는다.
const LEVELS = {
  disease_surgery: [20, 50, 100, 150], injury_surgery: [50, 100, 200, 300],
  disease_disability: [1000, 2000, 3000], injury_disability: [1000, 3000, 5000, 10000], cancer_disability: [1000, 3000, 5000],
};
const DEFAULT = {
  stages: [
    { short: '암', pays: [['암 진단', '최초 1회', ['cancer']], ['유사암 진단', '갑상선암·제자리암 등 종류별 최초 1회', ['minor_cancer']]] },
    { short: '+뇌', pays: [['뇌혈관질환 진단', '최초 1회', ['cerebrovascular']]] },
    { short: '+심장', pays: [['허혈성심장질환 진단', '최초 1회', ['ischemic']]] },
    { short: '+후유장해', pays: [['암 후유장해(최대)', '암으로 장해가 남으면 장해 정도에 따라 가입금액의 3~100%(유사암 제외)', ['cancer_disability']]] },
    { short: '+수술비', pays: [['질병 수술', '질병마다', ['disease_surgery']], ['상해 수술', '사고마다', ['injury_surgery']],
      ['뇌혈관질환 수술', '첫 수술 기준, 다음 수술부터 늘어남', ['cerebrovascular_surgery']], ['허혈성심장질환 수술', '첫 수술 기준, 다음 수술부터 늘어남', ['ischemic_surgery']]] },
  ],
  limit: '가입 후 90일 안에 진단받은 암은 보장되지 않습니다(유사암 제외). 가입 후 1년 안에는 유사암, 유방·자궁·전립선·방광암, 뇌혈관·허혈성심장질환의 진단비와 수술비가 줄어듭니다. 자세한 조건은 약관을 따릅니다.',
  note: '보험료 납입면제 조건은 갱신형과 비갱신형이 조금 다릅니다.',
};
const DECADES = [30, 40, 50, 60];
const amountText = (n) => n.toLocaleString('ko-KR') + '만원';

function compareData(data, base = data.rates[0]) {
  const byId = new Map(data.coverages.map((c) => [c.id, c]));
  const d = { sex: base.sex, age: base.insurance_age, payYears: base.pay_years, maturity: base.coverage_maturity, picks: {} };
  const linked = new Map(data.product.linked.map((l) => [l.target, l]));
  const { stages: plan, limit, note, basic, who = '', save_sub: sub } = data.product.compare || DEFAULT;
  const most = (id) => Math.max(...byId.get(id).steps);
  const amountOf = (id) => (linked.has(id) ? most(linked.get(id).source) * linked.get(id).ratio : most(id));
  for (const c of data.coverages) if (c.required) d.picks[c.id] = { amount: c.default, type: Calc.FIXED };
  const base0 = { ...d.picks };
  // 고른 단계들(담보 묶음)로 한 벌을 계산한다
  const design = (chosen) => {
    let diagnosis = 0;
    const extra = new Set();
    const pays = [];
    d.picks = { ...base0 };
    for (const [name, when, ids] of chosen.flatMap((stage) => stage.pays)) {
      for (const id of ids) {
        if (!byId.has(id)) throw new Error(`coverages.json에 없는 담보입니다: ${id}`);
        if (!linked.has(id)) d.picks[id] = { amount: most(id), type: Calc.FIXED };
      }
      const amounts = [...new Set(ids.map(amountOf))].sort((a, b) => a - b), top = amounts.at(-1);
      pays.push([name, when, amounts.length > 1 ? `${amounts[0].toLocaleString('ko-KR')}만~${amountText(top)}` : amountText(top)]);
      if (byId.get(ids[0]).group !== '진단비') extra.add(byId.get(ids[0]).group);
      // 한 줄에 묶인 진단비는 그중 하나만 받는 것이라 한 번만 더한다
      else if (!linked.has(ids[0])) diagnosis += top;
    }
    const v = Calc.variants(data, d);
    const parts = (p, end) => p.breaks.filter((a) => a < end).map((a, i, all) => {
      const total = p.at(a).total;
      if (total === null) throw new Error(`${a}세 보험료 자료가 없습니다: ${p.at(a).missing.join(', ')}`);
      return [a, all[i + 1] || end, total];
    }).filter((x) => x[2] > 0);
    return { v, diagnosis, title: [diagnosis && `진단비 ${amountText(diagnosis)}`, ...extra].filter(Boolean).join(' + '), pays, fixed: parts(v.fixed, v.fixed.end), renewal: parts(v.renewal, Math.min(v.renewal.end, d.maturity)) }; // 둘 다 보장되는 나이까지만 견준다
  };
  const show = ({ title, pays, fixed, renewal }) => ({ title, pays, fixed, renewal });
  const stages = plan.map((stage, i) => ({ short: stage.short, ...show(design(plan.slice(0, i + 1))) }));
  // 계산기에서 담보마다 금액을 바꿀 수 있게, 기본 담보와 담보별 보험료를 끝자리를 자르기 전 금액으로 나눠 담는다.
  // 다른 금액은 제안서 가입금액(진단비는 top)에 비례해 계산한다. 비례한다는 것은 가정이다. 이 상품의 다른 금액 제안서로는 아직 확인하지 못했고, 화면에 예상 금액이라고 표시한다.
  const spans = { fixed: stages.at(-1).fixed.map((x) => x.slice(0, 2)), renewal: stages.at(-1).renewal.map((x) => x.slice(0, 2)) };
  const raw = (one) => Object.fromEntries(['fixed', 'renewal'].map((kind) => [kind, spans[kind].map(([a]) => one.v[kind].at(a).before)]));
  const base1 = raw(design([]));
  // 후유장해와 수술비는 담보마다 따로 고를 수 있게 한 줄씩 나눈다. 금액은 LEVELS에 있으면 그 금액으로, 없으면 제안서 가입금액의 1~3배로 고른다.
  const items = plan.flatMap((stage) => {
    const group = byId.get(stage.pays[0][2][0]).group;
    return group === '진단비' ? [stage] : stage.pays.map((p) => ({ short: p[0].replace('수술', '수술비').replace('(최대)', ''), group, pays: [p], levels: LEVELS[p[2][0]] }));
  });
  // once는 제안서 금액 그대로 넣거나 빼기만 하는 진단비다.
  const parts = items.map((stage) => {
    const one = design([stage]), all = raw(one), size = most(stage.pays[0][2][0]);
    const less = (kind) => all[kind].map((n, i) => n - base1[kind][i]);
    return {
      name: stage.short.replace('+', ''), group: stage.group, once: stage.once ? one.diagnosis : 0, scale: one.diagnosis > 0 && !stage.once, top: stage.levels ? size : one.diagnosis || 1, levels: stage.levels && [0, ...new Set([...stage.levels, size])].sort((a, b) => a - b), fixed: less('fixed'), renewal: less('renewal'),
      pays: stage.pays.map(([name, when, ids]) => { const n = ids.map(amountOf); return [name, when, Math.min(...n), Math.max(...n)]; }),
    };
  });
  const ages = [];
  for (let a = d.age; a < d.maturity; a += 10) ages.push(a);
  ages.push(d.maturity);
  const { renewal_cycle_years: cycle, max_renewal_age: last } = data.renewals.find((r) => r.entry_age === d.age && r.sex === d.sex), extra = data.coverages.filter((c) => linked.has(c.id)).map((c) => c.name);
  return {
    age: d.age, end: d.maturity, start: 2, ages,
    who: `${d.age}세 ${d.sex === '여' ? '여성' : '남성'} 예시입니다. ${who || '보장을 바꾸면 금액이 바뀝니다.'}`,
    note: `보험사 한 곳의 가입제안서(${data.base_month.replace('-', '년 ')}월) 예시이며 실제 보험료는 나이·성별·건강·상품에 따라 다릅니다. 비갱신형은 ${d.payYears}년 납입 ${d.maturity}세 만기, 갱신형은 ${cycle}년마다 갱신해 최대 ${last}세까지입니다.${last > d.maturity ? ` 둘 다 보장되는 ${d.maturity}세까지만 비교했습니다.` : ''} 갱신 뒤 금액은 제안서의 예상 금액이라 실제와 다를 수 있습니다. ${note} ${extra.length ? `암을 고르면 ${extra.join(', ')}가 함께 들어가고, ` : ''}${basic ? '기본 계약은' : '상해 기본 담보는'} 항상 들어 있습니다. 금액을 바꾸면 제안서 보험료를 가입금액에 비례해 계산하므로 실제 제안서와 조금 다를 수 있고, 가입할 수 있는 금액은 건강 상태와 보험사 기준에 따라 줄어들 수 있습니다.`,
    limit,
    basic, sub, unit: data.product.total_round_unit || 1,
    stages, spans, base: base1, parts,
  };
}

// 성별·나이대별 자료. 갱신형과 비갱신형이 모두 있는 칸만 채우고, 없는 칸은 비워 둔다. line은 상품과 담보 구성이 같은 칸끼리 같은 번호로, 번호가 같을 때만 막대로 견준다. 후유장해는 없는 나이가 있어 번호에 넣지 않고, 화면에서 모두에게 있는 담보만 견준다.
function compareGroups(sources) {
  const kinds = [];
  return ['여', '남'].flatMap((sex) => DECADES.map((decade) => {
    const label = `${decade}대`;
    const list = [].concat(sources);
    for (const data of list) {
      const base = data.rates.find((r) => r.sex === sex && r.insurance_age >= decade && r.insurance_age < decade + 10
        && data.renewals.some((n) => n.entry_age === r.insurance_age && n.sex === r.sex));
      if (!base) continue;
      const made = compareData(data, base);
      const kind = JSON.stringify([data.product.product_id, made.parts.filter((p) => p.group !== '후유장해').map((p) => [p.name, p.levels ? 0 : p.top, p.once])]);
      if (!kinds.includes(kind)) kinds.push(kind);
      return { label, sex, line: kinds.indexOf(kind), data: made };
    }
    return { label, sex, data: null };
  }));
}

// 달러 종신 환급률 자료. rates는 [지난 햇수, 환급률%]로, 제안서 해약환급금 표에 있는 값만 적는다. fx는 서울 외환시장 종가 기록이다.
function checkDollar(d) {
  const ok = d && d.base && d.who && d.pay >= 5 && d.before > 0 && Array.isArray(d.rates) && d.rates.length
    && d.rates.every(([y, r], i) => y > 0 && r > 0 && (!i || y > d.rates[i - 1][0]))
    && d.fx && [d.fx.now, ...d.fx.past.map((x) => x.slice(1)), d.fx.recent.slice(1)].every(([when, won]) => when && won > 0)
    && (!d.long || (d.long.base && d.long.who && d.long.pay >= 10 && d.long.pay % 2 === 0 && d.long.monthly > 0 && d.long.back > 0));
  if (!ok) throw new Error('달러 종신 자료에 base, who, pay(5년 이상), before, rates([햇수, 환급률]), fx(now, past, recent 환율 기록)가 모두 있어야 합니다. long(10년납 예시)은 base, who, pay(10년 이상 짝수), monthly, back(다 낸 다음 날 환급금)을 함께 적습니다');
  return d;
}

// 미청구 보험금은 합계만 받습니다. 고객별 금액이 들어 있으면 막습니다.
function checkFound(f) {
  const ok = f && f.sum > 0 && Number.isInteger(f.people) && f.people > 0 && f.when && Object.keys(f).length === 3;
  if (!ok) throw new Error('미청구 보험금 자료에는 sum(합계), people(고객 수), when(조회한 때)만 있어야 합니다');
  return f;
}

function inject(html, compare, dollar, found) {
  const put = (text, id, value) => {
    const mark = `id="${id}">null<`;
    if (text.split(mark).length !== 2) throw new Error(`index.html에서 ${id} 자리를 찾지 못했습니다`);
    return text.replace(mark, () => `id="${id}">${JSON.stringify(value).replace(/</g, '\\u003c')}<`);
  };
  const filled = put(html, 'compare-data', compare);
  const withDollar = dollar ? put(filled, 'dollar-data', checkDollar(dollar)) : filled;
  return found ? put(withDollar, 'found-data', checkFound(found)) : withDollar;
}

module.exports = { compareData, compareGroups, checkDollar, checkFound, inject };

if (require.main === module) {
  const [out, ...rest] = process.argv.slice(2);
  const dirs = rest.filter((x) => !x.endsWith('.json')), jsons = rest.filter((x) => x.endsWith('.json'));
  const read = (x) => x && JSON.parse(fs.readFileSync(x, 'utf8')), isFound = (x) => path.basename(x) === 'found.json';
  const dollar = read(jsons.find((x) => !isFound(x))), found = read(jsons.find(isFound));
  if (!out) { console.error('사용법: node consult-form/make-preview.js <저장할 html> [보험료 자료 폴더 ...] [달러 종신 자료.json] [found.json]'); process.exit(1); }
  if (!dirs.length) dirs.push(path.join(__dirname, '../calculator/rates'));
  const groups = compareGroups(dirs.map(load));
  fs.writeFileSync(out, inject(fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8'), groups, dollar, found));
  for (const g of groups) {
    console.log(g.sex, g.label, g.data ? `${g.data.age}세 자료` : '자료 없음');
    for (const x of g.data ? g.data.stages : []) console.log('  ', x.title, '| 비갱신', JSON.stringify(x.fixed), '| 갱신', JSON.stringify(x.renewal));
  }
}
