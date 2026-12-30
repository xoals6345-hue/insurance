/*
 * 로컬 데이터 저장소 (JSON 파일)
 * 기본 위치: 저장소/data (git 에 올라가지 않음). INSURANCE_DATA_DIR 로 바꿀 수 있습니다.
 */
'use strict';
const fs = require('fs');
const path = require('path');

const DEFAULTS_DIR = path.join(__dirname, '..', 'defaults');

function dataDir() {
  return process.env.INSURANCE_DATA_DIR || path.join(__dirname, '..', '..', 'data');
}

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function filePath(name) {
  return path.join(ensureDir(dataDir()), name + '.json');
}

function readDefault(name) {
  const p = path.join(DEFAULTS_DIR, name + '.json');
  return fs.existsSync(p) ? JSON.parse(fs.readFileSync(p, 'utf8')) : null;
}

const FALLBACK = {
  customers: [],
  'send-log': [],
  consultations: [],
  settings: {},
};

function read(name) {
  const p = filePath(name);
  if (fs.existsSync(p)) {
    try {
      return JSON.parse(fs.readFileSync(p, 'utf8'));
    } catch (e) {
      throw new Error(`${p} 파일이 손상되었습니다: ${e.message}`);
    }
  }
  const def = readDefault(name);
  if (def != null) return def;
  if (name in FALLBACK) return JSON.parse(JSON.stringify(FALLBACK[name]));
  throw new Error('알 수 없는 데이터: ' + name);
}

function write(name, value) {
  const p = filePath(name);
  const tmp = p + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2));
  fs.renameSync(tmp, p);
  return value;
}

function appendLog(entries) {
  const log = read('send-log');
  log.push(...entries);
  // 최근 5000건만 보관
  write('send-log', log.slice(-5000));
}

function templatesDir() {
  return ensureDir(path.join(dataDir(), 'templates'));
}

function outputsDir() {
  return ensureDir(path.join(dataDir(), 'outputs'));
}

// 파일 이름에서 경로 요소 제거
function safeName(name) {
  const base = path.basename(String(name || 'file')).replace(/[\\/:*?"<>|\x00-\x1f]/g, '_').trim();
  return base || 'file';
}

module.exports = { dataDir, read, write, readDefault, appendLog, templatesDir, outputsDir, safeName };
