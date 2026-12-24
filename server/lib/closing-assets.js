'use strict';
/**
 * 클로징 후속조치 고정 이미지 (보험사 전화번호, 명함 앞·뒤).
 * 매번 같은 파일이라 한 번 올려 두면 공지 세트 맨 앞에 순서대로 붙습니다.
 * 저장 위치: 데이터 폴더/closing-assets/<slot>.<png|jpg|webp>
 */
const fs = require('fs');
const path = require('path');
const store = require('./store');

const SLOTS = [
  { slot: 'phone', label: '보험사 전화번호', fileName: '01_보험사_전화번호' },
  { slot: 'cardFront', label: '명함 앞', fileName: '02_명함_앞' },
  { slot: 'cardBack', label: '명함 뒤', fileName: '03_명함_뒤' },
];
const MAX = 10 * 1024 * 1024;
const MIME = { png: 'image/png', jpg: 'image/jpeg', webp: 'image/webp' };

function dir() {
  const d = path.join(store.dataDir(), 'closing-assets');
  fs.mkdirSync(d, { recursive: true });
  return d;
}

function imageType(buf) {
  if (buf.length > 8 && buf.readUInt32BE(0) === 0x89504e47) return 'png';
  if (buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpg';
  if (buf.length > 12 && buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') return 'webp';
  return null;
}

function slotInfo(slot) {
  const s = SLOTS.find(x => x.slot === slot);
  if (!s) throw new Error(`알 수 없는 고정 이미지 칸입니다: ${slot} (phone, cardFront, cardBack 중 하나)`);
  return s;
}

function find(slot) {
  const d = dir();
  for (const ext of Object.keys(MIME)) {
    const f = path.join(d, `${slot}.${ext}`);
    if (fs.existsSync(f)) return { file: f, ext };
  }
  return null;
}

/** 칸별 등록 여부 */
function list() {
  return SLOTS.map(s => {
    const f = find(s.slot);
    return { slot: s.slot, label: s.label, registered: !!f, size: f ? fs.statSync(f.file).size : 0 };
  });
}

function save(slot, buffer) {
  slotInfo(slot);
  if (!buffer || !buffer.length) throw new Error('이미지 파일이 비어 있습니다.');
  if (buffer.length > MAX) throw new Error('이미지가 너무 큽니다 (최대 10MB).');
  const ext = imageType(buffer);
  if (!ext) throw new Error('PNG·JPG·WEBP 이미지만 올릴 수 있습니다.');
  remove(slot);
  fs.writeFileSync(path.join(dir(), `${slot}.${ext}`), buffer);
}

function remove(slot) {
  slotInfo(slot);
  for (const ext of Object.keys(MIME)) {
    const f = path.join(dir(), `${slot}.${ext}`);
    if (fs.existsSync(f)) fs.unlinkSync(f);
  }
}

/** 등록된 이미지를 공지 순서대로: [{slot,label,fileName,ext,file}] 와 빠진 칸 이름들 */
function ordered() {
  const items = [], missing = [];
  for (const s of SLOTS) {
    const f = find(s.slot);
    if (f) items.push({ slot: s.slot, label: s.label, fileName: `${s.fileName}.${f.ext}`, ext: f.ext, file: f.file });
    else missing.push(s.label);
  }
  return { items, missing };
}

function dataUrl(item) {
  return `data:${MIME[item.ext]};base64,${fs.readFileSync(item.file).toString('base64')}`;
}

function missingWarning(missing) {
  return missing.length ? `고정 이미지(${missing.join(', ')})가 등록되지 않았습니다. 채널·설정 → 클로징 후속조치 양식에서 한 번 올려 두면 매번 같이 붙습니다.` : null;
}

module.exports = { SLOTS, list, save, remove, ordered, dataUrl, missingWarning, imageType };
