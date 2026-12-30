/*
 * 상담 녹취(글자)에서 8가지 항목의 근거 문장을 찾아 상담 요약 카드를 만듭니다.
 * 인터넷·외부 서비스 없이 규칙(단어 패턴)으로만 찾습니다 — 결과는 "초안"이고,
 * 녹취에 없는 내용은 지어내지 않고 "녹음에 없음"으로 남깁니다.
 */
'use strict';

const FAMILY = '(?:아버지|아버님|어머니|어머님|아빠|엄마|부모님|친정|시댁|시어머니|시아버지|장인|장모|할머니|할아버지|외할머니|외할아버지|형|오빠|누나|언니|동생|남편|아내|와이프|신랑|아들|딸|애들|아이|자녀|삼촌|이모|고모|외삼촌|가족|집안)';
const DISEASE = '(?:암|종양|뇌졸중|뇌경색|뇌출혈|중풍|치매|파킨슨|심근경색|협심증|부정맥|심장|당뇨|고혈압|고지혈|갑상선|간경화|간암|위암|폐암|대장암|유방암|췌장암|백혈병|투석|신장|수술|입원|돌아가|사망|쓰러지|항암|희귀)';

const CATEGORIES = [
  {
    key: 'needs', label: '고객 니즈',
    tests: [/(필요|걱정|불안|대비|준비|원해|원하|고\s*싶|보장.*(받|있)으면|궁금)/],
  },
  {
    key: 'complaints', label: '불만점',
    tests: [/(불만|짜증|속상|억울|별로|아깝|비싸|부담|손해|안\s*나왔|못\s*받|거절|부지급|어렵|복잡|귀찮|모르겠)/],
    exclude: /(설계사|담당자|지인.*(가입|권유)|아는\s*사람)/,
  },
  {
    key: 'prevAgent', label: '이전 설계사에 대한 불만',
    tests: [/(설계사|담당자|담당\s*하시던|아는\s*(사람|분|언니|형)|지인|친척|보험\s*아줌마|그\s*분이).*(연락|관리|설명|안\s*해|없|몰|그만|바뀌|권유|억지|떠|들어\s*달라)/,
      /(관리\s*(를\s*)?(안|못)|연락(이|도)?\s*(안|없)|설명(을|도)?\s*(안|못)\s*(해|들))/],
  },
  {
    key: 'view', label: '보험에 대한 생각',
    tests: [/보험(은|이|이란|이라는|자체|회사들?은|사들?은)\s*.{0,30}(다|어|지|요|해|아|네)/, /(보험|보장).*(믿|안\s*믿|사기|필요\s*없|쓸데없|아깝|든든|있어야|중요)/],
  },
  {
    key: 'familyHistory', label: '가족력 (가족 질병 이력)',
    tests: [new RegExp(`${FAMILY}.{0,25}${DISEASE}|${DISEASE}.{0,15}${FAMILY}`)],
  },
  {
    key: 'finance', label: '경제적인 상황',
    tests: [/(월급|급여|연봉|소득|수입|벌이|맞벌이|외벌이|생활비|대출|빚|카드\s*값|이자|전세|월세|집\s*(값|사|대출)|적금|저축|용돈|학원비|교육비|퇴직|은퇴|연금|사업|장사|가게|빠듯|여유)/],
  },
  {
    key: 'budget', label: '보험료 납입 가능 금액',
    tests: [/(\d[\d,.]*\s*(만\s*원|만원|만|천\s*원|원)|[일이삼사오육칠팔구십백]+\s*만\s*원?).{0,20}(이하|이내|까지|정도|선|넘|안\s*넘|넘지|부담|맞춰|한도|내외|안쪽)/,
      /(보험료|한\s*달|월|매달|달에).{0,15}(\d[\d,.]*\s*(만\s*원|만원|만)|[일이삼사오육칠팔구십백]+\s*만)/],
  },
  {
    key: 'direction', label: '원하는 방향',
    tests: [/(줄이|낮추|정리|해지|해약|갈아|바꾸|리모델링|유지|추가|보완|늘리|합치|새로\s*(들|가입)|비교|하나로|중복)/],
  },
];

function splitSentences(text) {
  return String(text || '')
    .replace(/\r/g, '')
    .split(/(?<=[.?!。？！])\s+|\n+/)
    // 문장부호 없이 길게 이어진 녹취는 "~요 / ~다 / ~죠 / ~까" 뒤에서 나눔
    .flatMap(s => (s.length > 120 ? s.split(/(?<=(?:어요|아요|에요|예요|해요|세요|네요|군요|지요|죠|습니다|니다|었다|았다|한다|이다|는데요|까요))\s+/) : [s]))
    .map(s => s.replace(/^\s*(?:\[[^\]]*\]|\d{1,2}:\d{2}(?::\d{2})?|[가-힣A-Za-z]{1,10}\s*\d*\s*[:：])\s*/, '').trim())
    .filter(s => s.length >= 4);
}

const KOR_NUM = { 일: 1, 이: 2, 삼: 3, 사: 4, 오: 5, 육: 6, 칠: 7, 팔: 8, 구: 9 };
function korToNumber(s) {
  // "삼십" → 30, "이십오" → 25, "백" → 100
  let total = 0, cur = 0;
  for (const ch of s) {
    if (KOR_NUM[ch]) cur = KOR_NUM[ch];
    else if (ch === '십') { total += (cur || 1) * 10; cur = 0; }
    else if (ch === '백') { total += (cur || 1) * 100; cur = 0; }
  }
  return total + cur;
}

// 문장 속 "월 30만원", "삼십만 원 정도" → 만원 단위 숫자들
function amountsIn(sentence) {
  const out = [];
  const re = /(\d[\d,.]*)\s*만\s*원?|([일이삼사오육칠팔구십백]+)\s*만\s*원?/g;
  let m;
  while ((m = re.exec(sentence))) {
    const n = m[1] ? Number(m[1].replace(/,/g, '')) : korToNumber(m[2]);
    if (n > 0 && n < 1000) out.push(n);
  }
  return out;
}

function analyze(text) {
  const sentences = splitSentences(text);
  const items = CATEGORIES.map(c => {
    const hits = sentences.filter(s => c.tests.some(t => t.test(s)) && !(c.exclude && c.exclude.test(s)));
    const uniq = Array.from(new Set(hits)).slice(0, 8);
    const item = { key: c.key, label: c.label, sentences: uniq };
    if (c.key === 'budget') {
      const nums = uniq.flatMap(amountsIn);
      if (nums.length) item.amount = `월 ${Math.max(...nums)}만원 이내(녹취 기준)`;
    }
    return item;
  });
  return { sentenceCount: sentences.length, items };
}

const isoDay = d => d || new Date().toISOString().slice(0, 10);

function formatCard(name, analysis, date) {
  const lines = [`📝 ${name ? name + '님 ' : ''}상담 요약 (${isoDay(date)})`, ''];
  analysis.items.forEach((it, i) => {
    lines.push(`${i + 1}. ${it.label}${it.amount ? ` — ${it.amount}` : ''}`);
    if (it.sentences.length) it.sentences.forEach(s => lines.push(`- "${s}"`));
    else lines.push('- 녹음에 없음 — 다음 상담 때 확인');
    lines.push('');
  });
  lines.push('※ 녹취에서 단어로 찾은 초안입니다. 설계사·고객 말이 섞여 있을 수 있으니 확인 후 다듬어 주세요.');
  return lines.join('\n');
}

// ── WAV 읽기 (MCP·명령줄용. 화면에서는 브라우저가 mp3·m4a 등을 직접 풀어 보냄) ──
function decodeWav(buf) {
  if (buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WAVE') throw new Error('WAV 파일이 아닙니다.');
  let pos = 12, fmt = null, data = null;
  while (pos + 8 <= buf.length) {
    const id = buf.toString('ascii', pos, pos + 4);
    const size = buf.readUInt32LE(pos + 4);
    if (id === 'fmt ') fmt = { format: buf.readUInt16LE(pos + 8), channels: buf.readUInt16LE(pos + 10), rate: buf.readUInt32LE(pos + 12), bits: buf.readUInt16LE(pos + 22) };
    if (id === 'data') data = buf.subarray(pos + 8, Math.min(buf.length, pos + 8 + size));
    pos += 8 + size + (size % 2);
  }
  if (!fmt || !data) throw new Error('WAV 형식을 읽지 못했습니다.');
  if (!(fmt.format === 1 && fmt.bits === 16) && !(fmt.format === 3 && fmt.bits === 32)) throw new Error('16비트 PCM 또는 32비트 float WAV만 읽을 수 있습니다. 화면(④ 상담 녹음)에서는 mp3·m4a 도 됩니다.');
  const step = fmt.bits / 8, frames = Math.floor(data.length / (step * fmt.channels));
  const mono = new Float32Array(frames);
  for (let i = 0; i < frames; i++) {
    let s = 0;
    for (let c = 0; c < fmt.channels; c++) {
      const o = (i * fmt.channels + c) * step;
      s += fmt.format === 1 ? data.readInt16LE(o) / 32768 : data.readFloatLE(o);
    }
    mono[i] = s / fmt.channels;
  }
  return resample(mono, fmt.rate, 16000);
}

function resample(input, from, to) {
  if (from === to) return input;
  const ratio = from / to, n = Math.floor(input.length / ratio);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const x = i * ratio, i0 = Math.floor(x), f = x - i0;
    out[i] = (input[i0] || 0) * (1 - f) + (input[i0 + 1] || 0) * f;
  }
  return out;
}

module.exports = { analyze, formatCard, splitSentences, amountsIn, decodeWav, resample, CATEGORIES };
