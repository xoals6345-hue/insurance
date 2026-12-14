/*
 * 내 컴퓨터에서 녹음 → 글자 (Whisper, @huggingface/transformers).
 * 녹음은 밖으로 나가지 않습니다. 처음 한 번만 음성인식 모델을 내려받아 data/models 에 둡니다.
 */
'use strict';
const path = require('path');
const store = require('./store');

const MODELS = {
  base: 'Xenova/whisper-base', // 빠름, 정확도 낮음 (~150MB)
  small: 'Xenova/whisper-small', // 기본 (~250MB)
  medium: 'Xenova/whisper-medium', // 느림, 정확도 높음 (~800MB)
};

let cached = { name: null, pipe: null };

async function getPipeline(modelKey, onStatus) {
  const id = MODELS[modelKey] || MODELS.small;
  if (cached.name === id && cached.pipe) return cached.pipe;
  let tf;
  try {
    tf = await import('@huggingface/transformers');
  } catch (e) {
    throw new Error('음성인식 프로그램이 설치되지 않았습니다. 업무도우미 폴더에서 "npm install" 을 한 번 실행하세요. (녹취 글자 파일 .txt 는 설치 없이도 분석할 수 있습니다.)');
  }
  tf.env.cacheDir = path.join(store.dataDir(), 'models');
  tf.env.allowLocalModels = true;
  if (onStatus) onStatus(`음성인식 모델 준비 중 (${id}) — 처음 한 번은 내려받느라 몇 분 걸립니다.`);
  let pipe;
  try {
    pipe = await tf.pipeline('automatic-speech-recognition', id, { dtype: 'q8' });
  } catch (e) {
    throw new Error(`음성인식 모델(${id})을 준비하지 못했습니다. 처음 한 번은 인터넷으로 모델을 내려받아야 합니다(huggingface.co). 인터넷 연결·회사 방화벽을 확인하세요. (${e.message})`);
  }
  cached = { name: id, pipe };
  return pipe;
}

/**
 * pcm: Float32Array, 16kHz 모노
 */
async function transcribe(pcm, { model = 'small', onStatus } = {}) {
  if (!(pcm instanceof Float32Array) || !pcm.length) throw new Error('녹음 데이터가 비어 있습니다.');
  const pipe = await getPipeline(model, onStatus);
  const out = await pipe(pcm, { language: 'korean', task: 'transcribe', chunk_length_s: 30, stride_length_s: 5 });
  return String((out && out.text) || '').trim();
}

// 브라우저가 보낸 16비트 PCM(base64) → Float32Array
function pcm16ToFloat(base64) {
  const buf = Buffer.from(String(base64 || ''), 'base64');
  const n = Math.floor(buf.length / 2);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) out[i] = buf.readInt16LE(i * 2) / 32768;
  return out;
}

module.exports = { transcribe, pcm16ToFloat, MODELS };
