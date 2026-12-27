/**
 * 보험 상담 신청 페이지 (Google Apps Script).
 * 신청 내용은 이 스크립트가 연결된 본인 구글 시트에만 저장되고, 본인 메일로 알림이 옵니다.
 * 이름이 _ 로 끝나는 함수는 웹 방문자가 호출할 수 없습니다. 공개 함수는 최소로 둡니다.
 */
var SHEET_NAME = '상담신청';
// 광고 심의를 받은 뒤 받은 번호를 그대로 적습니다. 비어 있으면 페이지에 '심의 전 시험용'이 표시됩니다.
var REVIEW_NO = '';
var CASE_SHEET = '사례';
// 공개 열은 앞의 5개입니다. '고객 동의'와 '심의 완료'가 모두 Y인 행만 페이지에 나옵니다.
var CASE_HEADERS = ['공개 제목', '상황', '도운 일', '지급액', '지급 연월', '고객 동의', '심의 완료'];
var REVIEW_SHEET = '후기';
// 공개 열은 앞의 3개입니다. 실제 고객이 한 말만 적고, 동의와 심의가 모두 Y인 행만 나옵니다.
var REVIEW_HEADERS = ['후기 내용', '표시 이름', '상담 종류', '고객 동의', '심의 완료'];
var HEADERS = ['접수일시', '성함', '연락처', '나이', '월 보험료', '받고 싶은 상담', '불만족한 점',
  '가입한 보장', '미청구 보험금', '이전 담당자', '통화 가능 시간', '소개해 주신 분',
  '개인정보 동의', '광고 수신 동의', '상태'];
var TOPICS = ['보장 점검', '보험료 조정', '미청구 보험금 확인', '보험금 청구 도움', '새 보험 상담', '기타'];
var COVERAGES = ['실손', '암', '뇌·심장', '수술·입원', '종신·정기', '간병·치매', '연금', '자동차', '운전자', '잘 모름'];
var UNCLAIMED = ['있는 것 같음', '없음', '잘 모름'];
var PREV_AGENT = ['연락 됨', '연락 안 됨', '없음'];

function doGet() {
  var page = HtmlService.createTemplateFromFile('index');
  // 태그로 해석되지 않도록 < 를 바꿔서 넣습니다.
  page.cases = JSON.stringify(approvedCases_()).replace(/</g, '\\u003c');
  page.reviews = JSON.stringify(approvedReviews_()).replace(/</g, '\\u003c');
  page.review = JSON.stringify(REVIEW_NO).replace(/</g, '\\u003c');
  return page.evaluate()
    .setTitle('보험 상담 신청')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1');
}

/** 설치할 때 편집기에서 1회 실행: 시트를 만들고 권한을 승인합니다. 아무것도 돌려주지 않습니다. */
function setup() {
  getSheet_();
  getTab_(CASE_SHEET, CASE_HEADERS);
  getTab_(REVIEW_SHEET, REVIEW_HEADERS);
  MailApp.getRemainingDailyQuota();
}

/** 웹 페이지가 호출하는 유일한 저장 함수. */
function submitRequest(data) {
  var clean = validate_(data);
  if (clean === null) return { ok: true }; // 스팸(숨은 칸 입력)은 조용히 버립니다.
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    var sheet = getSheet_();
    var row = sheet.getLastRow() + 1;
    var range = sheet.getRange(row, 1, 1, HEADERS.length);
    range.setNumberFormat('@'); // 연락처 앞자리 0 보존
    range.setValues([toRow_(clean)]);
  } finally {
    lock.releaseLock();
  }
  try {
    notify_(clean);
  } catch (e) {
    console.error('알림 메일 실패: ' + e.message); // 저장은 끝났으므로 신청은 성공으로 처리
  }
  return { ok: true };
}

function getTab_(name, headers) {
  var book = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = book.getSheetByName(name);
  if (!sheet) {
    sheet = book.insertSheet(name);
    sheet.getRange(1, 1, 1, headers.length).setValues([headers]).setFontWeight('bold');
    sheet.setFrozenRows(1);
  }
  return sheet;
}

/** '고객 동의'와 '심의 완료'(마지막 두 열)가 모두 Y인 행의 공개 열. 상담신청 탭은 읽지 않습니다. */
function approvedRows_(name, width, limit) {
  var sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(name);
  if (!sheet || sheet.getLastRow() < 2) return [];
  var yes = function (v) { return String(v).trim().toUpperCase() === 'Y'; };
  return sheet.getRange(2, 1, sheet.getLastRow() - 1, width).getDisplayValues()
    .filter(function (r) { return r[0] && yes(r[width - 2]) && yes(r[width - 1]); })
    .slice(0, limit);
}

function approvedCases_() {
  return approvedRows_(CASE_SHEET, CASE_HEADERS.length, 3)
    .map(function (r) { return { title: r[0], situation: r[1], help: r[2], amount: r[3], month: r[4] }; });
}

function approvedReviews_() {
  return approvedRows_(REVIEW_SHEET, REVIEW_HEADERS.length, 6)
    .map(function (r) { return { text: r[0], name: r[1], topic: r[2] }; });
}

function getSheet_() {
  var book = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = book.getSheetByName(SHEET_NAME);
  if (!sheet) {
    sheet = book.insertSheet(SHEET_NAME);
    sheet.getRange(1, 1, 1, HEADERS.length).setValues([HEADERS]).setFontWeight('bold');
    sheet.setFrozenRows(1);
  }
  return sheet;
}

function text_(value, max) {
  return String(value === undefined || value === null ? '' : value).trim().slice(0, max);
}

function pick_(value, allowed) {
  return allowed.indexOf(value) >= 0 ? value : '';
}

function pickMany_(values, allowed) {
  if (!Array.isArray(values)) return [];
  return allowed.filter(function (a) { return values.indexOf(a) >= 0; });
}

function validate_(data) {
  data = data || {};
  if (text_(data.website, 100)) return null;
  var name = text_(data.name, 30);
  var phone = text_(data.phone, 20).replace(/[^0-9]/g, '');
  var topics = pickMany_(data.topics, TOPICS);
  if (!name) throw new Error('성함을 입력해 주세요.');
  if (!/^0\d{8,10}$/.test(phone)) throw new Error('연락처를 정확히 입력해 주세요.');
  if (!topics.length) throw new Error('받고 싶은 상담을 하나 이상 선택해 주세요.');
  if (data.consent !== true) throw new Error('개인정보 수집·이용에 동의해 주세요.');
  var age = parseInt(data.age, 10);
  return {
    name: name,
    phone: phone.replace(/^(02|0\d{2})(\d{3,4})(\d{4})$/, '$1-$2-$3'),
    age: age >= 1 && age <= 120 ? String(age) : '',
    premium: text_(data.premium, 20),
    topics: topics.join(', '),
    complaint: text_(data.complaint, 500),
    coverages: pickMany_(data.coverages, COVERAGES).join(', '),
    unclaimed: pick_(data.unclaimed, UNCLAIMED),
    prevAgent: pick_(data.prevAgent, PREV_AGENT),
    callTime: text_(data.callTime, 50),
    referrer: text_(data.referrer, 30),
    marketing: data.marketing === true ? '동의' : '미동의'
  };
}

/** 시트가 수식으로 해석하지 않게 막습니다. */
function safe_(value) {
  return /^[=+\-@\t\r]/.test(value) ? "'" + value : value;
}

function toRow_(c) {
  var now = Utilities.formatDate(new Date(), 'Asia/Seoul', 'yyyy-MM-dd HH:mm');
  return [now, c.name, c.phone, c.age, c.premium, c.topics, c.complaint, c.coverages,
    c.unclaimed, c.prevAgent, c.callTime, c.referrer, '동의', c.marketing, '신규'].map(safe_);
}

function notify_(c) {
  var body = ['새 상담 신청이 들어왔습니다.', '',
    '성함: ' + c.name,
    '연락처: ' + c.phone,
    '받고 싶은 상담: ' + c.topics,
    '통화 가능 시간: ' + (c.callTime || '-'),
    '소개: ' + (c.referrer || '-'),
    '', '전체 내용은 구글 시트 [' + SHEET_NAME + '] 에서 확인하세요.'].join('\n');
  MailApp.sendEmail(Session.getEffectiveUser().getEmail(), '[상담신청] ' + c.name, body);
}
