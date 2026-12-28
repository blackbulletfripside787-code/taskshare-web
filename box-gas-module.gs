// ===== Box連携（デジタル申込書） =====
// Script Properties: BOX_CLIENT_ID / BOX_CLIENT_SECRET / BOX_REFRESH_TOKEN
// BOX_ROOT_FOLDER_ID（テスト用フォルダID。本番切替時に変更）
var BOX_STORE_FORMATS = {
'宇都宮店': {folder:'01_宇都宮店', code:'UTN', dateFmt:'ymd', hierarchy:['01_{Y}','{M}月'], sub:['01_お渡し','02_SS','03_全カット','04＿商品']},
'千葉中央店': {folder:'02_千葉中央店', code:'CBC', dateFmt:'ymd', hierarchy:['01_撮影DATA','{Y}','{M}月'], sub:['01_お渡しデータ','02_SS','03_全カット','04_商品','05_その他']},
'滋賀草津店': {folder:'03_滋賀草津店', code:'', dateFmt:'md', hierarchy:['01_撮影データ','{Y}','{M}月'], sub:['01_お渡しデータ','02_SS','03_全カット','04_商品']},
'佐野店': {folder:'04_佐野店', code:'SAN', dateFmt:'ymd', hierarchy:['01_{Y}','{M}月'], sub:['01_お渡しデータ','02_SS','03_全カット']},
'袖ヶ浦店': {folder:'05_袖ヶ浦店', code:'SGR', dateFmt:'ymd', hierarchy:['01撮影DATA','{Y}','{M}月'], sub:['01_お渡しデータ','02_SS','03_全カット','04_商品','05_その他'], fullParen:true},
'新松戸店': {folder:'06_新松戸店', code:'SMD', dateFmt:'ymd', hierarchy:['01撮影DATA','{Y}','{M}月'], sub:['01_お渡しデータ','02_SS','03_全カット','04_商品','05_その他'], fullParen:true},
'京都精華店': {folder:'07_京都精華店', code:'', dateFmt:'md', hierarchy:['01撮影データ','{Y}','{M}'], sub:['01_お渡しデータ','02_SS','03_全カット','04_商品']},
'鹿沼店': {folder:'08_鹿沼店', code:'KAN', dateFmt:'ymd', hierarchy:['{Y}','{M}'], sub:['01_お渡しデータ','02_SS','03_全カット','04_商品']}
};

function boxProps_(){ return PropertiesService.getScriptProperties();}

function boxTokenRequest_(params){
var res = UrlFetchApp.fetch('https://api.box.com/oauth2/token', {
method:'post', payload:params, muteHttpExceptions:true
});
var body = JSON.parse(res.getContentText() || '{}');
if (res.getResponseCode()!== 200 ||!body.access_token) {
throw new Error('Box token error ' + res.getResponseCode() + ': ' + (body.error_description || body.error || ''));
}
if (body.refresh_token) boxProps_().setProperty('BOX_REFRESH_TOKEN', body.refresh_token);
return body.access_token;
}

function boxAccessToken_(){
var p = boxProps_();
var refresh = p.getProperty('BOX_REFRESH_TOKEN');
if (!refresh) throw new Error('Box未連携（BOX_REFRESH_TOKENなし）');
return boxTokenRequest_({
grant_type:'refresh_token', refresh_token:refresh,
client_id:p.getProperty('BOX_CLIENT_ID'), client_secret:p.getProperty('BOX_CLIENT_SECRET')
});
}

// doGet の?code=xxx（Box認可コールバック）用。state=boxauth のときだけ呼ぶ
function boxHandleAuthCallback_(e){
var p = boxProps_();
var code = e.parameter.code;
if (!code) return HtmlService.createHtmlOutput('Box連携: codeがありません');
boxTokenRequest_({
grant_type:'authorization_code', code:code,
client_id:p.getProperty('BOX_CLIENT_ID'), client_secret:p.getProperty('BOX_CLIENT_SECRET'),
redirect_uri:'https://script.google.com/macros/s/AKfycbzqU2pNuk5Ct566emreiJ7Z56Q2Iw8dAeIx2UNqw8PQQfoyNrxeQqYywUb-qSv5Pn5t/exec'
});
return HtmlService.createHtmlOutput('<h2>Box連携が完了しました</h2><p>この画面は閉じてください。</p>');
}

function boxApi_(token, method, url, payload){
var opt = {method:method, headers:{Authorization:'Bearer ' + token}, muteHttpExceptions:true};
if (payload!== undefined) { opt.contentType = 'application/json'; opt.payload = JSON.stringify(payload);}
var res = UrlFetchApp.fetch(url, opt);
var text = res.getContentText();
var body = {};
try { body = JSON.parse(text || '{}');} catch (err) {}
return {code:res.getResponseCode(), body:body, text:text};
}

function boxEnsureFolder_(token, parentId, name){
var r = boxApi_(token, 'post', 'https://api.box.com/2.0/folders', {name:name, parent:{id:String(parentId)}});
if (r.code === 201) return r.body.id;
if (r.code === 409 && r.body.context_info && r.body.context_info.conflicts) {
var c = r.body.context_info.conflicts;
return (Array.isArray(c)? c[0]: c).id;
}
throw new Error('Boxフォルダ作成失敗 ' + name + ' ' + r.code + ' ' + r.text.slice(0,200));
}

function boxUpload_(token, folderId, fileName, blob){
var boundary = '----BoxBoundary' + Utilities.getUuid().replace(/-/g,'');
var attrs = JSON.stringify({name:fileName, parent:{id:String(folderId)}});
var head = '--' + boundary + '\r\nContent-Disposition: form-data; name="attributes"\r\n\r\n' + attrs +
'\r\n--' + boundary + '\r\nContent-Disposition: form-data; name="file"; filename="' + fileName +
'"\r\nContent-Type: ' + blob.getContentType() + '\r\n\r\n';
var tail = '\r\n--' + boundary + '--\r\n';
var bytes = Utilities.newBlob(head).getBytes()
.concat(blob.getBytes())
.concat(Utilities.newBlob(tail).getBytes());
var res = UrlFetchApp.fetch('https://upload.box.com/api/2.0/files/content', {
method:'post',
headers:{Authorization:'Bearer ' + token},
contentType:'multipart/form-data; boundary=' + boundary,
payload:bytes, muteHttpExceptions:true
});
var body = {};
try { body = JSON.parse(res.getContentText() || '{}');} catch (err) {}
if (res.getResponseCode() === 201 && body.entries && body.entries[0]) return body.entries[0].id;
if (res.getResponseCode() === 409 && body.context_info && body.context_info.conflicts) {
// 同名ファイルあり: 新バージョンとして上書き
var c = body.context_info.conflicts;
var fileId = (Array.isArray(c)? c[0]: c).id;
var res2 = UrlFetchApp.fetch('https://upload.box.com/api/2.0/files/' + fileId + '/content', {
method:'post',
headers:{Authorization:'Bearer ' + token},
contentType:'multipart/form-data; boundary=' + boundary,
payload:bytes, muteHttpExceptions:true
});
if (res2.getResponseCode() === 201) return fileId;
throw new Error('Box上書き失敗 ' + res2.getResponseCode() + ' ' + res2.getContentText().slice(0,200));
}
throw new Error('Boxアップロード失敗 ' + res.getResponseCode() + ' ' + res.getContentText().slice(0,200));
}

function kanaToRomaji_(kana){
var map = {'あ':'a','い':'i','う':'u','え':'e','お':'o','か':'ka','き':'ki','く':'ku','け':'ke','こ':'ko',
'さ':'sa','し':'shi','す':'su','せ':'se','そ':'so','た':'ta','ち':'chi','つ':'tsu','て':'te','と':'to',
'な':'na','に':'ni','ぬ':'nu','ね':'ne','の':'no','は':'ha','ひ':'hi','ふ':'fu','へ':'he','ほ':'ho',
'ま':'ma','み':'mi','む':'mu','め':'me','も':'mo','や':'ya','ゆ':'yu','よ':'yo',
'ら':'ra','り':'ri','る':'ru','れ':'re','ろ':'ro','わ':'wa','を':'wo','ん':'n',
'が':'ga','ぎ':'gi','ぐ':'gu','げ':'ge','ご':'go','ざ':'za','じ':'ji','ず':'zu','ぜ':'ze','ぞ':'zo',
'だ':'da','ぢ':'ji','づ':'zu','で':'de','ど':'do','ば':'ba','び':'bi','ぶ':'bu','べ':'be','ぼ':'bo',
'ぱ':'pa','ぴ':'pi','ぷ':'pu','ぺ':'pe','ぽ':'po','ぁ':'a','ぃ':'i','ぅ':'u','ぇ':'e','ぉ':'o'};
var combo = {'きゃ':'kya','きゅ':'kyu','きょ':'kyo','しゃ':'sha','しゅ':'shu','しょ':'sho',
'ちゃ':'cha','ちゅ':'chu','ちょ':'cho','にゃ':'nya','にゅ':'nyu','にょ':'nyo',
'ひゃ':'hya','ひゅ':'hyu','ひょ':'hyo','みゃ':'mya','みゅ':'myu','みょ':'myo',
'りゃ':'rya','りゅ':'ryu','りょ':'ryo','ぎゃ':'gya','ぎゅ':'gyu','ぎょ':'gyo',
'じゃ':'ja','じゅ':'ju','じょ':'jo','びゃ':'bya','びゅ':'byu','びょ':'byo',
'ぴゃ':'pya','ぴゅ':'pyu','ぴょ':'pyo','ふぁ':'fa','ふぃ':'fi','ふぇ':'fe','ふぉ':'fo',
'てぃ':'ti','でぃ':'di','うぃ':'wi','うぇ':'we'};
var s = String(kana || '').replace(/[\u30a1-\u30f6]/g, function(c){
return String.fromCharCode(c.charCodeAt(0) - 0x60);
});
var out = '';
for (var i = 0; i < s.length; i++) {
var two = s.substr(i, 2);
if (combo[two]) { out += combo[two]; i++; continue;}
var c = s[i];
if (c === 'っ') {
var next = combo[s.substr(i+1,2)] || map[s[i+1]] || '';
if (next) out += next[0] === 'c'? 't': next[0];
continue;
}
if (c === 'ー') continue;
out += map[c] || '';
}
return out.replace(/ou/g,'o').replace(/uu/g,'u');
}

function boxShootLabel_(data){
var t = String(data.shootType || '');
var ages = t.match(/七五三[^0-9]*([357])/g);
var parts = [];
if (t.indexOf('七五三') >= 0) {
var nums = (t.match(/[357]歳/g) || []).map(function(x){ return x[0];});
parts.push(nums.length? nums.join('・'): '七五三');
}
var simple = [['お宮参り','お宮'],['100日','100日'],['ハーフバースデー','HBD'],['1歳バースデー','1BD'],
['バースデー','BD'],['マタニティ','マタニティ'],['家族写真','家族'],['プロフィール','PA'],
['成人式','成人'],['振袖','振袖'],['入学','入学'],['卒業','卒業'],['証明写真','証明写真'],['イベント','イベント']];
simple.forEach(function(pair){
if (t.indexOf(pair[0]) >= 0 && parts.indexOf(pair[1]) < 0 && !(pair[1]==='BD' && (parts.indexOf('1BD')>=0 || parts.indexOf('HBD')>=0))) parts.push(pair[1]);
});
if (!parts.length) parts.push(t.replace(/[／/・\s]/g,'').slice(0,12) || '撮影');
return parts.join('・');
}

// 最終送信では画像必須。手動のフォルダ作成テストとは分ける。
function applicationPreviewBlob_(image){
  var b64 = String(image || '').trim().replace(/^data:image\/(?:png|jpe?g);base64,/i, '').replace(/\s/g, '');
  if (!b64) throw new Error('申込書画像がありません');
  var bytes = Utilities.base64Decode(b64);
  // 1240×1754 の申込書に対し、1px のテスト画像などを除外する。
  if (bytes.length < 1024) throw new Error('申込書画像が小さすぎます');
  return Utilities.newBlob(bytes);
}

// Drive・Box共通。フォームはMIME情報なしのBase64を送るため、実データで判定する。
function applicationJpeg_(blob){
  function isJpeg(bytes){
    var n = bytes.length;
    return n >= 5 && (bytes[0] & 255) === 255 && (bytes[1] & 255) === 216 &&
      (bytes[2] & 255) === 255 && (bytes[n-2] & 255) === 255 && (bytes[n-1] & 255) === 217;
  }
  var bytes = blob.getBytes();
  if (!isJpeg(bytes)) {
    var png = [137, 80, 78, 71, 13, 10, 26, 10];
    if (!png.every(function(b, i){ return (bytes[i] & 255) === b; })) {
      throw new Error('申込書画像の形式が不正です');
    }
    blob = blob.setName('preview.png').setContentType('image/png').getAs('image/jpeg');
    if (!isJpeg(blob.getBytes())) throw new Error('申込書のJPEG変換に失敗しました');
  }
  return blob.setContentType('image/jpeg');
}

// 申込書送信時に呼ぶ。data: フォームpayload、previewBlob: 申込書画像 Blob
// 戻り値: {folderId, fileId, folderName}
function boxSaveApplication_(data, previewBlob){
var fmt = BOX_STORE_FORMATS[data.store];
if (!fmt) throw new Error('Box対象外の店舗: ' + data.store);
var rootId = boxProps_().getProperty('BOX_ROOT_FOLDER_ID');
if (!rootId) throw new Error('BOX_ROOT_FOLDER_ID未設定');
var token = boxAccessToken_();
var date = String(data.date || ''); // yyyy-MM-dd
var y = date.slice(0,4), m = date.slice(5,7), d = date.slice(8,10);
var parentId = boxEnsureFolder_(token, rootId, fmt.folder);
fmt.hierarchy.forEach(function(h){
parentId = boxEnsureFolder_(token, parentId, h.replace('{Y}', y).replace('{M}', m));
});
var romaji = kanaToRomaji_(data.surnameFurigana || '');
var datePart = fmt.dateFmt === 'md'? (m + d): (y.slice(2) + m + d);
var label = boxShootLabel_(data);
var folderName = fmt.code + datePart + romaji +
(fmt.fullParen? '（' + label + '）': '(' + label + ')');
var custId = boxEnsureFolder_(token, parentId, folderName);
fmt.sub.forEach(function(s){ boxEnsureFolder_(token, custId, s);});
var fileId = '';
if (previewBlob) {
fileId = boxUpload_(token, custId, '申込書_' + (data.surname || '') + '.jpg', applicationJpeg_(previewBlob));
}
return {folderId:custId, fileId:fileId, folderName:folderName};
}

// 最終送信フック用。失敗しても送信自体は止めない。結果はスクリプトプロパティに記録
function boxSaveFromSubmit_(data){
  try {
    if (!data || !BOX_STORE_FORMATS[data.store]) return;
    var stage = 'previewImage';
    var blob = applicationPreviewBlob_(data.previewImage);
    stage = 'save';
    var r = boxSaveApplication_(data, blob);
    if (!r.fileId) throw new Error('申込書ファイルIDがありません');
    boxProps_().setProperty('BOX_LAST_RESULT', new Date().toISOString() + ' OK file=' + r.fileId);
  } catch (err) {
    var message = new Date().toISOString() + ' ERROR ' + stage + ' ' + err.name;
    console.error('BOX_LAST_RESULT ' + message);
    boxProps_().setProperty('BOX_LAST_RESULT', message);
  }
}

// テスト20件（架空）。エディタから手動実行する
function boxTest20(){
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
      var r = boxSaveApplication_({store:c[0], date:c[1], surname:c[2], surnameFurigana:c[3], shootType:c[4]}, blob);
      results.push((i+1) + ' OK ' + c[0] + ' ' + r.folderName);
    } catch (err) {
      results.push((i+1) + ' ERROR ' + c[0] + ' ' + String(err));
    }
  });
  var summary = results.join('\n');
  boxProps_().setProperty('BOX_TEST20_RESULT', summary);
  Logger.log(summary);
  return summary;
}
