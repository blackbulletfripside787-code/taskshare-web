/**
 * 位置共有マップ バックエンド (Google Apps Script Webアプリ)
 *
 * デプロイ: 「ウェブアプリ」としてデプロイし、アクセスできるユーザーを
 * 「全員」にする。発行された /exec URL を location.html の ENDPOINT に入れる。
 * データはスプレッドシート「位置共有マップデータ」に保存される
 * (無ければ初回アクセス時に自動作成し、IDをScriptPropertiesに保持)。
 *
 * API: POST JSON {action, room, ...}  (Content-Type: text/plain)
 *   state / update / stop / deleteMe / addMemo / editMemo / deleteMemo /
 *   trashLogs / trashList / restoreTrash / purgeTrash
 */

var TRAIL_INTERVAL_MS = 5 * 60 * 1000;      // 5分マーク (丸+時刻) の間隔
var TRAIL_MIN_DISTANCE_M = 10;              // 軌跡点を記録する最小移動距離 (m)
var RETENTION_MS = 24 * 60 * 60 * 1000;     // マップ上のログの保持期間 (24時間)
var PALETTE = [
  '#e53935', '#1e88e5', '#43a047', '#fb8c00', '#8e24aa', '#00acc1',
  '#d81b60', '#6d4c41', '#3949ab', '#7cb342', '#f4511e', '#00897b'
];

var SHEETS = {
  participants: ['room', 'id', 'name', 'color', 'lat', 'lng', 'accuracy',
    'sharing', 'last_trail_at', 'created_at', 'updated_at'],
  trail: ['room', 'participant_id', 'name', 'color', 'lat', 'lng', 'ts',
    'trashed_batch', 'keep_until', 'mark'],
  memos: ['room', 'memo_id', 'participant_id', 'name', 'color', 'lat', 'lng',
    'text', 'created_at', 'updated_at', 'trashed_batch', 'keep_until'],
  trash: ['room', 'batch_id', 'created_at', 'scope', 'actor_id', 'actor_name',
    'target_label', 'trail_count', 'memo_count', 'period_start', 'period_end']
};

/* ---------- エントリポイント ---------- */

function handleGet() {
  return jsonOut({ ok: true, service: 'location-share', time: Date.now() });
}

function handlePost(e) {
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    var body = {};
    try {
      body = JSON.parse((e && e.postData && e.postData.contents) || '{}');
    } catch (err) {
      return jsonOut({ ok: false, error: 'リクエストの形式が正しくありません' });
    }
    var room = validateRoom(body.room);
    var action = String(body.action || '');
    var db = loadDb();
    cleanup(db, Date.now());

    var result;
    switch (action) {
      case 'state':        result = actionState(db, room); break;
      case 'update':       result = actionUpdate(db, room, body); break;
      case 'stop':         result = actionStop(db, room, body); break;
      case 'deleteMe':     result = actionDeleteMe(db, room, body); break;
      case 'addMemo':      result = actionAddMemo(db, room, body); break;
      case 'editMemo':     result = actionEditMemo(db, room, body); break;
      case 'deleteMemo':   result = actionDeleteMemo(db, room, body); break;
      case 'trashLogs':    result = actionTrashLogs(db, room, body); break;
      case 'trashList':    result = actionTrashList(db, room); break;
      case 'restoreTrash': result = actionRestoreTrash(db, room, body); break;
      case 'purgeTrash':   result = actionPurgeTrash(db, room, body); break;
      default:
        return jsonOut({ ok: false, error: '不明なアクションです: ' + action });
    }
    saveDb(db);
    result.ok = true;
    return jsonOut(result);
  } catch (err) {
    return jsonOut({ ok: false, error: String(err && err.message || err) });
  } finally {
    lock.releaseLock();
  }
}

function jsonOut(obj) {
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

/* ---------- アクション ---------- */

function actionState(db, room) {
  return buildState(db, room);
}

function actionUpdate(db, room, body) {
  var id = validateId(body.participantId, '参加者ID');
  var name = validateName(body.name);
  var lat = validateLat(body.lat);
  var lng = validateLng(body.lng);
  var accuracy = validateAccuracy(body.accuracy);
  var now = Date.now();

  var p = findParticipant(db, room, id);
  if (!p) {
    p = {
      room: room, id: id, name: name, color: assignColor(db, room),
      lat: lat, lng: lng, accuracy: accuracy, sharing: 1,
      last_trail_at: '', created_at: now, updated_at: now
    };
    db.participants.push(p);
  } else {
    p.name = name;
    p.lat = lat;
    p.lng = lng;
    p.accuracy = accuracy;
    p.sharing = 1;
    p.updated_at = now;
  }

  // 軌跡点: 前回の軌跡点から10m以上動いた時、または5分マークの時に記録。
  // last_trail_at は「最後の5分マーク時刻」。開始直後 (未設定) の1点目と、
  // 前マークから5分以上経った最初の更新点に mark=1 を付ける。
  var lastMarkAt = Number(p.last_trail_at) || 0;
  var isMark = !lastMarkAt || now - lastMarkAt >= TRAIL_INTERVAL_MS;
  var lastPoint = lastTrailPoint(db, room, id);
  var moved = !lastPoint ||
    distanceM(Number(lastPoint.lat), Number(lastPoint.lng), lat, lng) >= TRAIL_MIN_DISTANCE_M;
  var trailAdded = false;
  if (isMark || moved) {
    db.trail.push({
      room: room, participant_id: id, name: p.name, color: p.color,
      lat: lat, lng: lng, ts: now, trashed_batch: '', keep_until: '',
      mark: isMark ? 1 : 0
    });
    if (isMark) p.last_trail_at = now;
    trailAdded = true;
  }

  var state = buildState(db, room);
  state.me = { id: p.id, name: p.name, color: p.color };
  state.trailAdded = trailAdded;
  state.markAdded = trailAdded && isMark;
  return state;
}

function actionStop(db, room, body) {
  var id = validateId(body.participantId, '参加者ID');
  var p = findParticipant(db, room, id);
  if (p) {
    p.sharing = 0;
    p.updated_at = Date.now();
  }
  return buildState(db, room);
}

function actionDeleteMe(db, room, body) {
  var id = validateId(body.participantId, '参加者ID');
  db.participants = db.participants.filter(function (p) {
    return !(p.room === room && p.id === id);
  });
  db.trail = db.trail.filter(function (t) {
    return !(t.room === room && t.participant_id === id);
  });
  db.memos = db.memos.filter(function (m) {
    return !(m.room === room && m.participant_id === id);
  });
  refreshTrashCounts(db, room);
  return buildState(db, room);
}

function actionAddMemo(db, room, body) {
  var id = validateId(body.participantId, '参加者ID');
  var text = validateMemoText(body.text);
  var lat = validateLat(body.lat);
  var lng = validateLng(body.lng);
  var p = findParticipant(db, room, id);
  if (!p) throw new Error('先に位置共有を開始してください');
  var now = Date.now();
  var memo = {
    room: room, memo_id: makeId(), participant_id: id,
    name: p.name, color: p.color, lat: lat, lng: lng, text: text,
    created_at: now, updated_at: now, trashed_batch: '', keep_until: ''
  };
  db.memos.push(memo);
  var state = buildState(db, room);
  state.memo = publicMemo(memo);
  return state;
}

function actionEditMemo(db, room, body) {
  var id = validateId(body.participantId, '参加者ID');
  var memoId = validateId(body.memoId, 'メモID');
  var text = validateMemoText(body.text);
  var memo = findMemo(db, room, memoId);
  if (!memo) throw new Error('メモが見つかりません');
  if (memo.participant_id !== id) throw new Error('自分のメモだけ編集できます');
  memo.text = text;
  memo.updated_at = Date.now();
  return buildState(db, room);
}

function actionDeleteMemo(db, room, body) {
  var id = validateId(body.participantId, '参加者ID');
  var memoId = validateId(body.memoId, 'メモID');
  var memo = findMemo(db, room, memoId);
  if (!memo) throw new Error('メモが見つかりません');
  if (memo.participant_id !== id) throw new Error('自分のメモだけ削除できます');
  db.memos = db.memos.filter(function (m) { return m !== memo; });
  return buildState(db, room);
}

function actionTrashLogs(db, room, body) {
  var id = validateId(body.participantId, '参加者ID');
  var scope = body.scope === 'all' ? 'all' : 'mine';
  var actor = findParticipant(db, room, id);
  if (!actor) throw new Error('先に位置共有を開始してください');
  var now = Date.now();

  var targetTrail = db.trail.filter(function (t) {
    return t.room === room && !t.trashed_batch &&
      (scope === 'all' || t.participant_id === id);
  });
  var targetMemos = db.memos.filter(function (m) {
    return m.room === room && !m.trashed_batch &&
      (scope === 'all' || m.participant_id === id);
  });
  if (!targetTrail.length && !targetMemos.length) {
    throw new Error('ゴミ箱へ移すログがありません');
  }

  var batchId = makeId();
  var times = [];
  targetTrail.forEach(function (t) {
    t.trashed_batch = batchId;
    times.push(Number(t.ts));
  });
  targetMemos.forEach(function (m) {
    m.trashed_batch = batchId;
    times.push(Number(m.created_at));
  });

  // 軌跡はここから新規開始 (次の位置送信で新しい1点目が付く)
  db.participants.forEach(function (p) {
    if (p.room === room && (scope === 'all' || p.id === id)) {
      p.last_trail_at = '';
    }
  });

  db.trash.push({
    room: room, batch_id: batchId, created_at: now, scope: scope,
    actor_id: id, actor_name: actor.name,
    target_label: scope === 'all' ? '全員' : actor.name,
    trail_count: targetTrail.length, memo_count: targetMemos.length,
    period_start: Math.min.apply(null, times),
    period_end: Math.max.apply(null, times)
  });

  var state = buildState(db, room);
  state.trash = trashListFor(db, room);
  return state;
}

function actionTrashList(db, room) {
  return { trash: trashListFor(db, room) };
}

function actionRestoreTrash(db, room, body) {
  var batchId = validateId(body.batchId, 'ゴミ箱ID');
  var batch = findTrash(db, room, batchId);
  if (!batch) throw new Error('ゴミ箱の項目が見つかりません');
  // 復元したログは、元の時刻が古くても24時間はマップに残す
  var keepUntil = Date.now() + RETENTION_MS;
  db.trail.forEach(function (t) {
    if (t.room === room && t.trashed_batch === batchId) {
      t.trashed_batch = '';
      t.keep_until = keepUntil;
    }
  });
  db.memos.forEach(function (m) {
    if (m.room === room && m.trashed_batch === batchId) {
      m.trashed_batch = '';
      m.keep_until = keepUntil;
    }
  });
  db.trash = db.trash.filter(function (b) { return b !== batch; });
  var state = buildState(db, room);
  state.trash = trashListFor(db, room);
  return state;
}

function actionPurgeTrash(db, room, body) {
  var batchId = validateId(body.batchId, 'ゴミ箱ID');
  var batch = findTrash(db, room, batchId);
  if (!batch) throw new Error('ゴミ箱の項目が見つかりません');
  db.trail = db.trail.filter(function (t) {
    return !(t.room === room && t.trashed_batch === batchId);
  });
  db.memos = db.memos.filter(function (m) {
    return !(m.room === room && m.trashed_batch === batchId);
  });
  db.trash = db.trash.filter(function (b) { return b !== batch; });
  var state = buildState(db, room);
  state.trash = trashListFor(db, room);
  return state;
}

/* ---------- 状態の組み立て ---------- */

function buildState(db, room) {
  var now = Date.now();
  var cutoff = now - RETENTION_MS;
  var participants = db.participants
    .filter(function (p) { return p.room === room; })
    .map(function (p) {
      return {
        id: p.id, name: p.name, color: p.color,
        lat: Number(p.lat), lng: Number(p.lng),
        accuracy: Number(p.accuracy) || 0,
        sharing: Number(p.sharing) === 1,
        updatedAt: Number(p.updated_at)
      };
    });
  // mark列が無い旧データ (空欄) は、その人の最初の点と前マークから
  // 5分以上経った点をマーク扱いにして、古い軌跡でも丸が出るようにする。
  var lastMarkByPid = {};
  var trail = db.trail
    .filter(function (t) {
      return t.room === room && !t.trashed_batch && isVisible(t.ts, t.keep_until, cutoff, now);
    })
    .sort(function (a, b) { return Number(a.ts) - Number(b.ts); })
    .map(function (t) {
      var mark;
      if (t.mark === '' || t.mark == null) {
        var lastMark = lastMarkByPid[t.participant_id];
        mark = lastMark == null || Number(t.ts) - lastMark >= TRAIL_INTERVAL_MS;
      } else {
        mark = Number(t.mark) === 1;
      }
      if (mark) lastMarkByPid[t.participant_id] = Number(t.ts);
      return {
        participantId: t.participant_id, name: t.name, color: t.color,
        lat: Number(t.lat), lng: Number(t.lng), ts: Number(t.ts),
        mark: mark
      };
    });
  var memos = db.memos
    .filter(function (m) {
      return m.room === room && !m.trashed_batch &&
        isVisible(m.created_at, m.keep_until, cutoff, now);
    })
    .sort(function (a, b) { return Number(b.created_at) - Number(a.created_at); })
    .map(publicMemo);
  return { participants: participants, trail: trail, memos: memos, serverTime: now };
}

function publicMemo(m) {
  return {
    memoId: m.memo_id, participantId: m.participant_id,
    name: m.name, color: m.color,
    lat: Number(m.lat), lng: Number(m.lng), text: m.text,
    createdAt: Number(m.created_at), updatedAt: Number(m.updated_at)
  };
}

function trashListFor(db, room) {
  return db.trash
    .filter(function (b) { return b.room === room; })
    .sort(function (a, b) { return Number(b.created_at) - Number(a.created_at); })
    .map(function (b) {
      return {
        batchId: b.batch_id, createdAt: Number(b.created_at),
        scope: b.scope, actorName: b.actor_name, targetLabel: b.target_label,
        trailCount: Number(b.trail_count), memoCount: Number(b.memo_count),
        periodStart: Number(b.period_start), periodEnd: Number(b.period_end)
      };
    });
}

function isVisible(ts, keepUntil, cutoff, now) {
  if (Number(ts) >= cutoff) return true;
  return Number(keepUntil) >= now;
}

/* ---------- 掃除・補助 ---------- */

// マップ上の軌跡・メモは24時間で自動削除。ゴミ箱内は対象外。
// 24時間以上更新のない参加者も消す (ゴミ箱内のログは名前・色を自前で持つ)。
function cleanup(db, now) {
  var cutoff = now - RETENTION_MS;
  db.trail = db.trail.filter(function (t) {
    return !!t.trashed_batch || isVisible(t.ts, t.keep_until, cutoff, now);
  });
  db.memos = db.memos.filter(function (m) {
    return !!m.trashed_batch || isVisible(m.created_at, m.keep_until, cutoff, now);
  });
  db.participants = db.participants.filter(function (p) {
    return Number(p.updated_at) >= cutoff;
  });
}

// deleteMe 後など、ゴミ箱の件数を実データに合わせて直す (0件なら項目も消す)
function refreshTrashCounts(db, room) {
  db.trash = db.trash.filter(function (b) {
    if (b.room !== room) return true;
    b.trail_count = db.trail.filter(function (t) {
      return t.room === room && t.trashed_batch === b.batch_id;
    }).length;
    b.memo_count = db.memos.filter(function (m) {
      return m.room === room && m.trashed_batch === b.batch_id;
    }).length;
    return b.trail_count + b.memo_count > 0;
  });
}

function findParticipant(db, room, id) {
  for (var i = 0; i < db.participants.length; i++) {
    var p = db.participants[i];
    if (p.room === room && p.id === id) return p;
  }
  return null;
}

// その人の最新の軌跡点 (ゴミ箱内は除く)
function lastTrailPoint(db, room, id) {
  var best = null;
  db.trail.forEach(function (t) {
    if (t.room === room && t.participant_id === id && !t.trashed_batch) {
      if (!best || Number(t.ts) > Number(best.ts)) best = t;
    }
  });
  return best;
}

// 2点間の距離 (m)。haversine。
function distanceM(lat1, lng1, lat2, lng2) {
  var R = 6371000;
  var dLat = (lat2 - lat1) * Math.PI / 180;
  var dLng = (lng2 - lng1) * Math.PI / 180;
  var a = Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) *
    Math.sin(dLng / 2) * Math.sin(dLng / 2);
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(a)));
}

function findMemo(db, room, memoId) {
  for (var i = 0; i < db.memos.length; i++) {
    var m = db.memos[i];
    if (m.room === room && m.memo_id === memoId) return m;
  }
  return null;
}

function findTrash(db, room, batchId) {
  for (var i = 0; i < db.trash.length; i++) {
    var b = db.trash[i];
    if (b.room === room && b.batch_id === batchId) return b;
  }
  return null;
}

// 部屋の中で使われていない色を優先して割り当てる
function assignColor(db, room) {
  var used = {};
  db.participants.forEach(function (p) {
    if (p.room === room) used[p.color] = (used[p.color] || 0) + 1;
  });
  var best = PALETTE[0];
  var bestCount = Infinity;
  PALETTE.forEach(function (c) {
    var n = used[c] || 0;
    if (n < bestCount) { bestCount = n; best = c; }
  });
  return best;
}

function makeId() {
  return Utilities.getUuid().replace(/-/g, '').slice(0, 20);
}

/* ---------- 入力検証 ---------- */

function validateRoom(room) {
  room = String(room || '');
  if (!/^[A-Za-z0-9_-]{8,64}$/.test(room)) {
    throw new Error('部屋IDの形式が正しくありません');
  }
  return room;
}

function validateId(id, label) {
  id = String(id || '');
  if (!/^[A-Za-z0-9_-]{8,64}$/.test(id)) {
    throw new Error(label + 'の形式が正しくありません');
  }
  return id;
}

function validateName(name) {
  name = String(name || '').trim();
  if (!name) throw new Error('名前を入力してください');
  if (name.length > 30) throw new Error('名前は30文字以内にしてください');
  return name;
}

function validateMemoText(text) {
  text = String(text || '').trim();
  if (!text) throw new Error('メモを入力してください');
  if (text.length > 500) throw new Error('メモは500文字以内にしてください');
  return text;
}

function validateLat(lat) {
  lat = Number(lat);
  if (!isFinite(lat) || lat < -90 || lat > 90) {
    throw new Error('緯度が正しくありません');
  }
  return lat;
}

function validateLng(lng) {
  lng = Number(lng);
  if (!isFinite(lng) || lng < -180 || lng > 180) {
    throw new Error('経度が正しくありません');
  }
  return lng;
}

function validateAccuracy(accuracy) {
  accuracy = Number(accuracy);
  if (!isFinite(accuracy) || accuracy < 0) return 0;
  return Math.min(accuracy, 100000);
}

/* ---------- スプレッドシート入出力 ---------- */

function getSpreadsheet() {
  var props = PropertiesService.getScriptProperties();
  var id = props.getProperty('SPREADSHEET_ID');
  if (id) {
    try {
      return SpreadsheetApp.openById(id);
    } catch (err) {
      // 開けなければ作り直す
    }
  }
  var ss = SpreadsheetApp.create('位置共有マップデータ');
  props.setProperty('SPREADSHEET_ID', ss.getId());
  return ss;
}

function getSheet(ss, name) {
  var sheet = ss.getSheetByName(name);
  var headers = SHEETS[name];
  if (!sheet) {
    sheet = ss.insertSheet(name);
    sheet.appendRow(headers);
    sheet.setFrozenRows(1);
    return sheet;
  }
  // ヘッダーが古い (列が増えた等) 場合は新しいヘッダーに更新する。
  // 既存データ行はそのまま残り、増えた列は空欄として読める。
  var current = sheet.getRange(1, 1, 1, headers.length).getValues()[0];
  var outdated = false;
  for (var i = 0; i < headers.length; i++) {
    if (String(current[i] || '') !== headers[i]) { outdated = true; break; }
  }
  if (outdated) {
    sheet.getRange(1, 1, 1, headers.length).setValues([headers]);
    sheet.setFrozenRows(1);
  }
  return sheet;
}

function loadDb() {
  var ss = getSpreadsheet();
  var db = { _ss: ss };
  Object.keys(SHEETS).forEach(function (name) {
    var sheet = getSheet(ss, name);
    var headers = SHEETS[name];
    var lastRow = sheet.getLastRow();
    var rows = [];
    if (lastRow > 1) {
      var values = sheet.getRange(2, 1, lastRow - 1, headers.length).getValues();
      values.forEach(function (row) {
        var obj = {};
        headers.forEach(function (h, i) { obj[h] = row[i]; });
        if (obj.room !== '' && obj.room != null) rows.push(obj);
      });
    }
    db[name] = rows;
  });
  return db;
}

function saveDb(db) {
  Object.keys(SHEETS).forEach(function (name) {
    var sheet = getSheet(db._ss, name);
    var headers = SHEETS[name];
    var rows = db[name];
    var lastRow = sheet.getLastRow();
    if (lastRow > 1) {
      sheet.getRange(2, 1, lastRow - 1, headers.length).clearContent();
    }
    if (rows.length) {
      var values = rows.map(function (obj) {
        return headers.map(function (h) {
          var v = obj[h];
          return v == null ? '' : v;
        });
      });
      sheet.getRange(2, 1, values.length, headers.length).setValues(values);
    }
  });
}
