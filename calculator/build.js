// rates 폴더의 자료를 검사해 화면이 읽는 rates.js로 만든다.
//   node calculator/build.js
//   node calculator/build.js --test <저장할 html> [자료 폴더]   한 파일짜리 확인용 화면 (폴더가 없으면 시험용 가짜 숫자)
const fs = require('node:fs');
const path = require('node:path');

function parseCSV(text) {
  const rows = [];
  let row = [], cell = '', q = false;
  const s = text.replace(/^\uFEFF/, '');
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) { if (c !== '"') cell += c; else if (s[i + 1] === '"') { cell += '"'; i++; } else q = false; }
    else if (c === '"') q = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; }
    else if (c !== '\r') cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  const head = rows.shift().map((h) => h.trim());
  return rows.map((r, i) => ({ r, line: i + 2 })).filter((x) => x.r.some((v) => v.trim()))
    .map(({ r, line }) => ({ ...Object.fromEntries(head.map((h, i) => [h, (r[i] || '').trim()])), line }));
}

function load(dir) {
  const read = (f) => fs.readFileSync(path.join(dir, f), 'utf8');
  const product = JSON.parse(read('product.json'));
  const coverages = JSON.parse(read('coverages.json'));
  const errors = [], months = new Set();
  const byId = new Map(coverages.map((c) => [c.id, c]));

  function table(file, numbers, keys, check) {
    const seen = new Set();
    return parseCSV(read(file)).map((raw) => {
      const err = (m) => errors.push(`${file} ${raw.line}번째 줄: ${m}`);
      const row = { sex: raw.sex, coverage_id: raw.coverage_id };
      for (const n of numbers) {
        const v = (raw[n] || '').replace(/,/g, '');
        if (!/^\d+$/.test(v)) err(`${n} 값이 숫자가 아닙니다 ("${raw[n] || ''}")`);
        row[n] = Number(v);
      }
      if (!row.monthly_premium) err('monthly_premium이 0이거나 비어 있습니다');
      if (!product.product_id || raw.product_id !== product.product_id) err(`product_id가 product.json과 다릅니다 (${raw.product_id})`);
      if (!/^\d{4}-\d{2}$/.test(raw.base_month)) err('base_month는 2026-12 형식이어야 합니다'); else months.add(raw.base_month);
      if (!['남', '여'].includes(raw.sex)) err('sex는 남 또는 여');
      if (!byId.has(raw.coverage_id)) err(`coverages.json에 없는 담보 (${raw.coverage_id})`);
      if (!raw.source_file) err('source_file(근거 제안서)이 비어 있습니다');
      else if (/님|고객/.test(raw.source_file)) err('source_file에 고객 이름을 넣지 마세요');
      check(row, raw, err, byId.get(raw.coverage_id));
      const key = keys.map((k) => row[k]).join('/');
      if (seen.has(key)) err(`같은 조건이 두 번 있습니다 (${key})`);
      seen.add(key);
      return row; // source_file은 고객 화면 자료에 넣지 않는다
    });
  }

  const rates = table('rates.csv', ['insurance_age', 'pay_years', 'coverage_maturity', 'amount_manwon', 'monthly_premium'],
    ['sex', 'insurance_age', 'pay_years', 'coverage_id', 'coverage_maturity', 'amount_manwon'],
    (r, raw, err, cov) => { if (cov && !cov.types.includes('비갱신')) err('비갱신형이 없는 담보입니다'); });

  const renewals = table('renewal_rates.csv',
    ['entry_age', 'renewal_cycle_years', 'renewal_no', 'attained_age', 'max_renewal_age', 'amount_manwon', 'monthly_premium'],
    ['sex', 'entry_age', 'renewal_cycle_years', 'max_renewal_age', 'renewal_no', 'coverage_id', 'amount_manwon'],
    (r, raw, err, cov) => {
      if (cov && !cov.types.includes('갱신')) err('갱신형이 없는 담보입니다');
      if (!r.renewal_cycle_years) err('renewal_cycle_years가 0입니다');
      if (r.attained_age !== r.entry_age + r.renewal_no * r.renewal_cycle_years) err('attained_age가 가입나이 + 회차 x 갱신주기와 다릅니다');
      if (r.attained_age >= r.max_renewal_age) err('attained_age가 최대 갱신나이 이상입니다');
      if (raw.value_type !== (r.renewal_no === 0 ? '최초' : '갱신예시')) err('value_type은 0회차 "최초", 1회차부터 "갱신예시"');
      if (cov && cov.renewal_cycles.length && !cov.renewal_cycles.includes(r.renewal_cycle_years)) err('coverages.json의 renewal_cycles에 없는 주기입니다');
      if (cov && cov.max_renewal_age && cov.max_renewal_age !== r.max_renewal_age) err('coverages.json의 max_renewal_age와 다릅니다');
    });

  for (const id of product.mixed_renewal || []) if (!byId.has(id)) errors.push(`product.json mixed_renewal: 없는 담보 ${id}`);
  for (const x of product.discounts) {
    if (![x.over, x.rate, x.round_unit].every(Number.isFinite) || !x.round_unit || !['first', 'always'].includes(x.applies)) {
      errors.push('product.json discounts: over, rate, round_unit(절사 단위), applies(first/always)가 모두 필요합니다');
    }
  }
  if (months.size > 1) errors.push(`기준 월이 섞여 있습니다: ${[...months].join(', ')}`);
  if (errors.length) throw new Error(errors.slice(0, 30).join('\n'));
  return { product, coverages, base_month: [...months][0] || null, rates, renewals };
}

const toJS = (data) => '// build.js가 만든 파일입니다. 직접 고치지 마세요.\nwindow.RATE_DATA = ' + JSON.stringify(data) + ';\n';

if (require.main === module) {
  const i = process.argv.indexOf('--test');
  try {
    if (i > 0) {
      const data = load(process.argv[i + 2] || path.join(__dirname, '..', 'tests', 'fixtures', 'calculator'));
      if (!data.product.band) throw new Error('확인용 화면에는 product.json의 band(위쪽 빨간 띠 문구)가 필요합니다.');
      const html = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8').replace(/<script src="([^"]+)"><\/script>/g, (m, src) =>
        '<script>' + (src === 'rates.js' ? toJS(data) : fs.readFileSync(path.join(__dirname, src), 'utf8')).replace(/<\/script/g, '<\\/script') + '</script>');
      fs.writeFileSync(process.argv[i + 1], html);
      console.log('확인용 화면을 만들었습니다.');
    } else {
      const data = load(path.join(__dirname, 'rates'));
      if (data.product.test_only) throw new Error('시험용 자료는 rates 폴더에 넣을 수 없습니다.');
      fs.writeFileSync(path.join(__dirname, 'rates.js'), toJS(data));
      console.log(`완료: 비갱신형 ${data.rates.length}줄, 갱신형 ${data.renewals.length}줄`);
    }
  } catch (e) { console.error('자료를 고쳐 주세요.\n' + e.message); process.exit(1); }
}
module.exports = { load, parseCSV, toJS };
