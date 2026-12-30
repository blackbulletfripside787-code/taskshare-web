// 米ポップ 家族意見ページ 受付（本体コード。更新はGitHub側だけで済む）
// 写真の置き場所: Googleドライブ「長狭米｜川名一将さん 店頭POP」フォルダ
// 意見の保存先: スプレッドシート「米ポップ 家族意見」（初回に自動作成）

var FOLDER_ID = '1E3tGsfZrpHb6L-mGlf3r3TLBv6OU_hcO';
var SHEET_NAME = '米ポップ 家族意見';
var MAX_IMAGE_BYTES = 12 * 1024 * 1024;

function jsonOut_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

function sheet_() {
  var props = PropertiesService.getScriptProperties();
  var id = props.getProperty('sheetId');
  var ss = null;
  if (id) {
    try { ss = SpreadsheetApp.openById(id); } catch (e) { ss = null; }
  }
  if (!ss) {
    ss = SpreadsheetApp.create(SHEET_NAME);
    props.setProperty('sheetId', ss.getId());
    var sh = ss.getSheets()[0];
    sh.setName('意見');
    sh.appendRow(['日時', '名前', '対象ファイル', '対象ID', '種類', '意見', '状態']);
    sh.setFrozenRows(1);
  }
  return ss.getSheets()[0];
}

function thumbDataUrl_(file) {
  try {
    var blob = file.getThumbnail();
    if (blob) {
      return 'data:' + (blob.getContentType() || 'image/png') + ';base64,' +
        Utilities.base64Encode(blob.getBytes());
    }
  } catch (e) {}
  // サムネイルが取れない小さい画像は本体をそのまま使う
  try {
    if (file.getSize() <= 1500000) {
      var b = file.getBlob();
      return 'data:' + (b.getContentType() || 'image/png') + ';base64,' +
        Utilities.base64Encode(b.getBytes());
    }
  } catch (e) {}
  return '';
}

function listFiles_() {
  var folder = DriveApp.getFolderById(FOLDER_ID);
  var it = folder.getFiles();
  var files = [];
  while (it.hasNext()) {
    var f = it.next();
    var mime = f.getMimeType() || '';
    var isPdf = mime === 'application/pdf';
    if (mime.indexOf('image/') !== 0 && !isPdf) continue;
    // サムネイルはページ側がDriveの画像URLで直接表示する（ここでは返さない＝軽い）
    files.push({
      id: f.getId(),
      name: f.getName(),
      modified: f.getLastUpdated().getTime(),
      kind: isPdf ? 'pdf' : 'image'
    });
  }
  files.sort(function (a, b) { return b.modified - a.modified; });
  return files.slice(0, 60);
}

function listOpinions_() {
  var sh = sheet_();
  var last = sh.getLastRow();
  if (last < 2) return [];
  var rows = sh.getRange(2, 1, last - 1, 7).getValues();
  var out = [];
  for (var i = rows.length - 1; i >= 0 && out.length < 200; i--) {
    var r = rows[i];
    if (!r[5]) continue;
    out.push({
      time: (r[0] instanceof Date) ? r[0].getTime() : String(r[0]),
      name: String(r[1] || ''),
      targetName: String(r[2] || ''),
      targetId: String(r[3] || ''),
      kind: String(r[4] || ''),
      text: String(r[5] || ''),
      status: String(r[6] || '未対応')
    });
  }
  return out;
}

function inFolder_(file) {
  var parents = file.getParents();
  while (parents.hasNext()) {
    if (parents.next().getId() === FOLDER_ID) return true;
  }
  return false;
}

function handleGet(e) {
  try {
    var action = (e && e.parameter && e.parameter.action) || 'list';
    if (action === 'image') {
      var file = DriveApp.getFileById(String(e.parameter.id || ''));
      if (!inFolder_(file)) return jsonOut_({ ok: false, error: 'not found' });
      if (file.getSize() > MAX_IMAGE_BYTES) {
        return jsonOut_({ ok: false, error: 'too large' });
      }
      // PDFは本体ではなく1ページ目の画像（サムネイル）を返す
      var blob = (file.getMimeType() === 'application/pdf')
        ? file.getThumbnail() : file.getBlob();
      if (!blob) return jsonOut_({ ok: false, error: 'no image' });
      return jsonOut_({
        ok: true,
        name: file.getName(),
        dataUrl: 'data:' + (blob.getContentType() || 'image/png') + ';base64,' +
          Utilities.base64Encode(blob.getBytes())
      });
    }
    return jsonOut_({ ok: true, files: listFiles_(), opinions: listOpinions_() });
  } catch (err) {
    return jsonOut_({ ok: false, error: String(err && err.message || err) });
  }
}

function handlePost(e) {
  try {
    var body = JSON.parse((e && e.postData && e.postData.contents) || '{}');
    var name = String(body.name || '').trim().slice(0, 30);
    var text = String(body.text || '').trim().slice(0, 1000);
    var kind = String(body.kind || 'その他').trim().slice(0, 30);
    var targetName = String(body.targetName || '全体').trim().slice(0, 120);
    var targetId = String(body.targetId || '').trim().slice(0, 80);
    if (!name) return jsonOut_({ ok: false, error: '名前を入れてください' });
    if (!text) return jsonOut_({ ok: false, error: '意見を入れてください' });

    var lock = LockService.getScriptLock();
    lock.waitLock(15000);
    try {
      sheet_().appendRow([new Date(), name, targetName, targetId, kind, text, '未対応']);
    } finally {
      lock.releaseLock();
    }
    return jsonOut_({ ok: true, opinions: listOpinions_() });
  } catch (err) {
    return jsonOut_({ ok: false, error: String(err && err.message || err) });
  }
}
