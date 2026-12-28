// ===== Google Drive保存（デジタル申込書） =====
// Boxと同じフォルダ形式（BOX_STORE_FORMATS / kanaToRomaji_ / boxShootLabel_ を共用）
// ルート: スクリプトプロパティ DRIVE_ROOT_FOLDER_ID。無ければマイドライブ直下に
// 「デジタル申込書テスト用」を作ってIDを保存する。本番切替時はプロパティを変更。

function driveRootFolder_(){
  var p = PropertiesService.getScriptProperties();
  var id = p.getProperty('DRIVE_ROOT_FOLDER_ID');
  if (id) {
    try { return DriveApp.getFolderById(id); } catch (err) {}
  }
  var root = DriveApp.getRootFolder();
  var it = root.getFoldersByName('デジタル申込書テスト用');
  var folder = it.hasNext() ? it.next() : root.createFolder('デジタル申込書テスト用');
  p.setProperty('DRIVE_ROOT_FOLDER_ID', folder.getId());
  return folder;
}

function driveEnsureFolder_(parent, name){
  var it = parent.getFoldersByName(name);
  return it.hasNext() ? it.next() : parent.createFolder(name);
}

function driveSaveApplication_(data, previewBlob){
  var fmt = BOX_STORE_FORMATS[data.store];
  if (!fmt) throw new Error('対象外の店舗: ' + data.store);
  var date = String(data.date || ''); // yyyy-MM-dd
  var y = date.slice(0,4), m = date.slice(5,7), d = date.slice(8,10);
  var folder = driveEnsureFolder_(driveRootFolder_(), fmt.folder);
  fmt.hierarchy.forEach(function(h){
    folder = driveEnsureFolder_(folder, h.replace('{Y}', y).replace('{M}', m));
  });
  var romaji = kanaToRomaji_(data.surnameFurigana || '');
  var datePart = fmt.dateFmt === 'md' ? (m + d) : (y.slice(2) + m + d);
  var label = boxShootLabel_(data);
  var folderName = fmt.code + datePart + romaji +
    (fmt.fullParen ? '（' + label + '）' : '(' + label + ')');
  var cust = driveEnsureFolder_(folder, folderName);
  fmt.sub.forEach(function(s){ driveEnsureFolder_(cust, s); });
  var fileId = '';
  if (previewBlob) {
    var fileName = '申込書_' + (data.surname || '') + '.jpg';
    var jpg = applicationJpeg_(previewBlob).setName(fileName);
    var existing = cust.getFilesByName(fileName);
    var previous = [];
    while (existing.hasNext()) previous.push(existing.next());
    fileId = cust.createFile(jpg).getId();
    if (fileId) previous.forEach(function(file){ file.setTrashed(true); });
  }
  return {folderId:cust.getId(), fileId:fileId, folderName:folderName, folderUrl:cust.getUrl()};
}

// 最終送信フック用。失敗しても送信自体は止めない
function driveSaveFromSubmit_(data){
  var p = PropertiesService.getScriptProperties();
  try {
    if (!data || !BOX_STORE_FORMATS[data.store]) return;
    var stage = 'previewImage';
    var blob = applicationPreviewBlob_(data.previewImage);
    stage = 'save';
    var r = driveSaveApplication_(data, blob);
    if (!r.fileId) throw new Error('申込書ファイルIDがありません');
    p.setProperty('DRIVE_LAST_RESULT', new Date().toISOString() + ' OK file=' + r.fileId);
  } catch (err) {
    var message = new Date().toISOString() + ' ERROR ' + stage + ' ' + err.name;
    console.error('DRIVE_LAST_RESULT ' + message);
    p.setProperty('DRIVE_LAST_RESULT', message);
  }
}

// テスト20件（架空）。エディタから手動実行する
function driveTest20(){
  var cases = [
    ['千葉中央店','2026-12-20','テスト一郎','てすといちろう','七五三 5歳'],
    ['千葉中央店','2026-12-05','佐藤','さとう','七五三 3歳'],
    ['千葉中央店','2027-01-10','鈴木','すずき','1歳バースデー'],
    ['袖ヶ浦店','2026-12-21','高橋','たかはし','七五三 7歳'],
    ['袖ヶ浦店','2026-11-15','田中','たなか','お宮参り'],
    ['新松戸店','2026-12-22','伊藤','いとう','七五三 5歳'],
    ['新松戸店','2027-02-14','渡辺','わたなべ','ハーフバースデー'],
    ['宇都宮店','2026-12-23','山本','やまもと','七五三 3歳'],
    ['宇都宮店','2026-10-03','中村','なかむら','家族写真'],
    ['滋賀草津店','2026-12-24','小林','こばやし','七五三 7歳'],
    ['滋賀草津店','2027-03-07','加藤','かとう','振袖'],
    ['佐野店','2026-12-25','吉田','よしだ','七五三 5歳'],
    ['佐野店','2026-09-19','山田','やまだ','マタニティ'],
    ['京都精華店','2026-12-26','佐々木','ささき','七五三 3歳'],
    ['京都精華店','2027-04-04','山口','やまぐち','入学'],
    ['鹿沼店','2026-12-27','松本','まつもと','七五三 7歳'],
    ['鹿沼店','2026-08-08','井上','いのうえ','1歳バースデー'],
    ['千葉中央店','2025-12-31','木村','きむら','七五三 5歳'],
    ['袖ヶ浦店','2027-01-01','林','はやし','お宮参り'],
    ['新松戸店','2026-12-20','清水','しみず','プロフィール']
  ];
  var png1px = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8Xw8AAwMCAO+ip1sAAAAASUVORK5CYII=';
  var results = [];
  cases.forEach(function(c, i){
    try {
      var blob = Utilities.newBlob(Utilities.base64Decode(png1px), 'image/png', '申込書.png');
      var r = driveSaveApplication_({store:c[0], date:c[1], surname:c[2], surnameFurigana:c[3], shootType:c[4]}, blob);
      results.push((i+1) + ' OK ' + c[0] + ' ' + r.folderName);
    } catch (err) {
      results.push((i+1) + ' ERROR ' + c[0] + ' ' + String(err));
    }
  });
  driveTrashPngs_(driveRootFolder_());
  var summary = results.join('\n') + '\nROOT ' + driveRootFolder_().getUrl();
  PropertiesService.getScriptProperties().setProperty('DRIVE_TEST20_RESULT', summary);
  Logger.log(summary);
  return summary;
}

// テスト用ルート配下のPNGをゴミ箱へ（JPG化の後片付け）
function driveTrashPngs_(folder){
  var files = folder.getFiles();
  while (files.hasNext()) {
    var f = files.next();
    if (/\.png$/i.test(f.getName())) f.setTrashed(true);
  }
  var subs = folder.getFolders();
  while (subs.hasNext()) driveTrashPngs_(subs.next());
}
