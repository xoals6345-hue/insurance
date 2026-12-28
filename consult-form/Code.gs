/**
 * 보험 상담 신청 페이지 (Google Apps Script).
 * 신청 내용은 이 스크립트가 연결된 본인 구글 시트에만 저장되고, 본인 메일로 알림이 옵니다.
 * 이름이 _ 로 끝나는 함수는 웹 방문자가 호출할 수 없습니다. 공개 함수는 최소로 둡니다.
 */
var SHEET_NAME = '상담신청';
// 화면 파일(live.html, preview.html)을 두는 본인 드라이브 폴더. 여기 새 파일이 올라오면 다시 배포하지 않아도 화면이 바뀝니다.
var PAGE_FOLDER_ID = '1mZKFEK_BgajIfhoDXjan3C1kNANCxRyZ';
// '설정' 탭: 심의 번호가 비어 있으면 페이지에 '심의 전 시험용'이 표시되고, 자격·등록번호는 적은 것만 나옵니다.
var SETTING_SHEET = '설정';
var BANNER_SHEET = '배너';
var BANNER_HEADERS = ['제목', '설명', '나이대', '상담 종류', '출처', '심의 완료'];
// 처음 setup 할 때 '배너' 탭에 넣는 초안입니다. 시트에서 고치면 페이지가 바뀝니다.
var DEFAULT_BANNERS = [
  ['보험금 청구에는 기한이 있습니다', '청구권은 3년간 행사하지 않으면 사라질 수 있습니다. 지난 병원비를 확인해 보세요.', '누구나', '보험금 청구 도움', '상법 제662조', ''],
  ['동네 의원·약국 병원비도 앱으로 청구', '실손24가 2025년 10월 25일부터 의원·약국으로 넓어졌습니다. 연계된 곳에서만 됩니다.', '누구나', '보험금 청구 도움', '금융위원회 보도자료', ''],
  ['잊고 있던 보험금이 있는지 조회', "내보험찾아줌(cont.insure.or.kr)에서 숨은 보험금을 직접 조회할 수 있습니다.", '누구나', '미청구 보험금 확인', '내보험찾아줌', ''],
  ['수술·입원했다면 특약까지 보셨나요', '실손만 청구하고 수술비·입원 특약은 지나쳤을 수 있습니다. 가입한 특약이 있을 때 해당됩니다.', '40대', '보장 점검', '', ''],
  ['보험료가 부담되면 겹치는 보장부터', '해지하기 전에 무엇이 겹치고 무엇이 비는지 먼저 확인하세요.', '30대', '보험료 조정', '', ''],
  ['갱신형 보험, 다음 갱신 때는 얼마', '갱신형 특약은 갱신할 때 보험료가 달라질 수 있습니다. 증권을 함께 봅니다.', '50대', '보험료 조정', '', '']
];
var CASE_SHEET = '사례';
// 공개 열은 앞의 5개입니다. '고객 동의'와 '심의 완료'가 모두 Y인 행만 페이지에 나옵니다.
var CASE_HEADERS = ['공개 제목', '상황', '도운 일', '지급액', '지급 연월', '고객 동의', '심의 완료'];
var REVIEW_SHEET = '후기';
// 공개 열은 앞의 3개입니다. 실제 고객이 한 말만 적고, 동의와 심의가 모두 Y인 행만 나옵니다.
var REVIEW_HEADERS = ['후기 내용', '표시 이름', '상담 종류', '고객 동의', '심의 완료'];
var HEADERS = ['접수일시', '성함', '연락처', '나이', '월 보험료', '받고 싶은 상담', '불만족한 점',
  '가입한 보장', '미청구 보험금', '이전 담당자', '통화 가능 시간', '소개해 주신 분',
  '개인정보 동의', '광고 수신 동의', '상태', '연락 방법']; // 이미 쌓인 줄이 밀리지 않게 새 열은 끝에 붙입니다.
var TOPICS = ['보장 점검', '보험료 조정', '미청구 보험금 확인', '보험금 청구 도움', '새 보험 상담', '기타'];
var COVERAGES = ['실손', '암', '뇌·심장', '수술·입원', '종신·정기', '간병·치매', '연금', '자동차', '운전자', '잘 모름'];
var UNCLAIMED = ['있는 것 같음', '없음', '잘 모름'];
var CONTACTS = ['카톡 먼저', '전화', '문자'];
var PREV_AGENT = ['연락 됨', '연락 안 됨', '없음'];

function doGet(e) {
  var param = (e && e.parameter) || {};
  var preview = param.p === '1'; // 주소 뒤 ?p=1 은 공개 전 미리보기
  var json = function (value) { return JSON.stringify(value).replace(/</g, '\\u003c'); }; // 태그로 해석되지 않게
  var review = setting_('심의 번호');
  var values = {
    variant: param.v === 'b' ? 'b' : 'a', // 주소 뒤 ?v=b 는 첫 장 문구 B안
    cases: json(approvedCases_()),
    reviews: json(approvedReviews_()),
    banners: json(banners_(review)),
    review: json(review),
    agent: json({ license: setting_('자격'), no: setting_('등록번호') })
  };
  // 정해진 자리만 바꿉니다. 화면 파일 안의 다른 스크립트릿은 서버에서 실행하지 않습니다.
  var html = pageSource_(preview).replace(/<\?!= (variant|cases|reviews|banners|review|agent) \?>/g,
    function (all, key) { return values[key]; });
  if (preview) {
    html = html.replace('<body>', '<body><p style="margin:0;padding:8px;background:#c0362c;color:#fff;text-align:center;font-weight:700">미리보기 - 아직 공개 전 화면입니다</p>');
  }
  return HtmlService.createHtmlOutput(html)
    .setTitle('보험 상담 신청')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1');
}

/** 드라이브 폴더에서 이름이 같은 파일 중 가장 최근 것. 없거나 온전하지 않으면 null. */
function drivePage_(name) {
  var files = DriveApp.getFolderById(PAGE_FOLDER_ID).getFilesByName(name);
  var latest = null;
  while (files.hasNext()) {
    var file = files.next();
    if (!latest || file.getDateCreated() > latest.getDateCreated()) latest = file;
  }
  if (!latest) return null;
  var html = latest.getBlob().getDataAsString('UTF-8');
  return html.indexOf('id="form"') > 0 && /<\/html>\s*$/.test(html) ? html : null;
}

/** 미리보기 파일 → 공개 파일 → 스크립트에 들어 있는 index 순서로 씁니다. 드라이브가 안 되어도 페이지는 열립니다. */
function pageSource_(preview) {
  try {
    var html = (preview && drivePage_('preview.html')) || drivePage_('live.html');
    if (html) return html;
    console.error('드라이브에 온전한 화면 파일이 없어 index를 씁니다.');
  } catch (e) {
    console.error('드라이브 화면 파일을 읽지 못해 index를 씁니다: ' + e.message);
  }
  return HtmlService.createTemplateFromFile('index').getRawContent();
}

/** '설정' 탭에서 항목 이름 옆 칸의 값. 없으면 빈 값. */
function setting_(name) {
  var sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SETTING_SHEET);
  if (!sheet || sheet.getLastRow() < 2) return '';
  var row = sheet.getRange(2, 1, sheet.getLastRow() - 1, 2).getDisplayValues()
    .filter(function (r) { return r[0].trim() === name; })[0];
  return row ? row[1].trim() : '';
}

/** 설치할 때 편집기에서 1회 실행: 시트를 만들고 권한을 승인합니다. 결과는 실행 로그에 나옵니다. */
function setup() {
  getSheet_();
  getTab_(CASE_SHEET, CASE_HEADERS);
  getTab_(REVIEW_SHEET, REVIEW_HEADERS);
  var banner = getTab_(BANNER_SHEET, BANNER_HEADERS);
  if (banner.getLastRow() < 2) {
    banner.getRange(2, 1, DEFAULT_BANNERS.length, BANNER_HEADERS.length).setValues(DEFAULT_BANNERS);
  }
  var setting = getTab_(SETTING_SHEET, ['항목', '값']);
  if (setting.getLastRow() < 2) {
    setting.getRange('B2:B4').setNumberFormat('@'); // 번호 앞자리 0 보존
    setting.getRange('A2:A4').setValues([['심의 번호'], ['자격'], ['등록번호']]);
  }
  MailApp.getRemainingDailyQuota();
  var book = SpreadsheetApp.getActiveSpreadsheet();
  console.log('신청이 저장되는 시트: ' + book.getName() + ' ' + book.getUrl());
  try {
    console.log(drivePage_('live.html') ? '자동 반영: 정상' : '자동 반영: 화면 파일을 찾지 못했습니다');
  } catch (e) {
    console.log('자동 반영: 폴더를 열지 못했습니다 - ' + e.message);
  }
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
  return approvedRows_(CASE_SHEET, CASE_HEADERS.length, 10)
    .map(function (r) { return { title: r[0], situation: r[1], help: r[2], amount: r[3], month: r[4] }; });
}

function approvedReviews_() {
  return approvedRows_(REVIEW_SHEET, REVIEW_HEADERS.length, 30)
    .map(function (r) { return { text: r[0], name: r[1], topic: r[2] }; });
}

/** 심의 번호가 없으면(시험 중) 모든 배너를, 있으면 '심의 완료'가 Y인 배너만 보여 줍니다. */
function banners_(review) {
  var sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(BANNER_SHEET);
  var rows = DEFAULT_BANNERS;
  if (sheet) {
    rows = sheet.getLastRow() < 2 ? [] :
      sheet.getRange(2, 1, sheet.getLastRow() - 1, BANNER_HEADERS.length).getDisplayValues();
  }
  return rows
    .filter(function (r) { return r[0] && (!review || String(r[5]).trim().toUpperCase() === 'Y'); })
    .slice(0, 12)
    .map(function (r) { return { title: r[0], text: r[1], age: r[2], topic: r[3], source: r[4] }; });
}

function getSheet_() {
  var book = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = book.getSheetByName(SHEET_NAME);
  if (!sheet) {
    sheet = book.insertSheet(SHEET_NAME);
    sheet.getRange(1, 1, 1, HEADERS.length).setValues([HEADERS]).setFontWeight('bold');
    sheet.setFrozenRows(1);
  } else if (sheet.getRange(1, HEADERS.length).getDisplayValue() !== '연락 방법') {
    // 예전에 만든 시트: '상태' 뒤에 열을 하나 끼워 넣습니다. 기존 내용은 그대로입니다.
    sheet.insertColumnAfter(HEADERS.length - 1);
    sheet.getRange(1, HEADERS.length).setValue('연락 방법').setFontWeight('bold');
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
    contact: pick_(data.contact, CONTACTS),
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
    c.unclaimed, c.prevAgent, c.callTime, c.referrer, '동의', c.marketing, '신규', c.contact].map(safe_);
}

function notify_(c) {
  var body = ['새 상담 신청이 들어왔습니다.', '',
    '성함: ' + c.name,
    '연락처: ' + c.phone,
    '받고 싶은 상담: ' + c.topics,
    '연락 방법: ' + (c.contact || '선택 안 함'),
    '통화 가능 시간: ' + (c.callTime || '-'),
    '소개: ' + (c.referrer || '-'),
    '', '전체 내용은 구글 시트 [' + SHEET_NAME + '] 에서 확인하세요.'].join('\n');
  MailApp.sendEmail(Session.getEffectiveUser().getEmail(), '[상담신청] ' + c.name, body);
}
