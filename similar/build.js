// 사용법: node similar/build.js <자료.json> <결과.html>
// 자료를 검사한 뒤 index.html에 넣어 파일 하나로 만든다. 실제 자료와 결과 파일은 저장소에 올리지 않는다.
const fs = require('node:fs');
const path = require('node:path');

function check(data) {
  const errors = [];
  data.examples.forEach((e, i) => {
    const at = `${i + 1}번째 예시(${e.age}${e.sex} ${e.kind})`;
    if (!['40', '50', '60', '70'].includes(e.age) || !['M', 'F'].includes(e.sex) || !['fixed', 'renewal'].includes(e.kind)) errors.push(`${at}: 나이대·성별·방식 값이 잘못됐습니다`);
    if (!Number.isInteger(e.total) || e.items.some((x) => !Number.isInteger(x[2]) || x[2] <= 0)) errors.push(`${at}: 보험료가 비어 있거나 숫자가 아닙니다`);
    if (e.items.reduce((s, x) => s + x[2], 0) > e.total) errors.push(`${at}: 담보 합계가 월 보험료보다 큽니다`);
    if (e.kind === 'renewal' && !e.cycle) errors.push(`${at}: 갱신 주기가 없습니다`);
    if (e.kind === 'fixed' && (e.renewalPart || 0) > e.total / 2) errors.push(`${at}: 절반 넘게 갱신형이라 비갱신형으로 보여줄 수 없습니다`);
  });
  return errors;
}

function build(data) {
  const errors = check(data);
  if (errors.length) throw new Error(errors.join('\n'));
  const html = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
  const json = JSON.stringify(data).replace(/</g, '\\u003c');
  return html.replace(/\/\*DATA\*\/[\s\S]*?\/\*END\*\//, () => json);
}

module.exports = { check, build };

if (require.main === module) {
  const [src, out] = process.argv.slice(2);
  if (!src || !out) { console.error('사용법: node similar/build.js <자료.json> <결과.html>'); process.exit(1); }
  fs.writeFileSync(out, build(JSON.parse(fs.readFileSync(src, 'utf8'))));
  console.log(`만들었습니다: ${out}`);
}
