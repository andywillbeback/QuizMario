/* QuizMario spaced-repetition and set-clear rules.
 * Loaded before game.js. Also require()-able from node tests.
 *
 * OLD clearance (kept here only as legacyReady, for tests and the PR note):
 *   new === 0 AND due === 0 AND learning === 0 AND solid >= 80%.
 *   "learning" counted every card that was not yet review with interval >= 1 day,
 *   so learning === 0 already meant 100% solid. One early miss reset that card
 *   (reps = 0, ~10 min learning step) and blocked the whole set until it graduated.
 *
 * NEW clearance (通关):
 *   solid >= ceil(80% of the set). Solid is unchanged: state "review" and
 *   interval >= 1 day, which still takes two correct answers after the last miss.
 *   Leftover new / learning / due cards stay in SRS and are re-asked, but they
 *   do not veto the set. A miss is not free: that card drops out of solid.
 *
 * 已学会 is not 通关. Mastery is one clean recognition on a later calendar day:
 * the card was already scheduled with interval >= 1 day, this is the first
 * answer of that review, the answer is correct, and the answer was not revealed
 * beforehand. Two same-day corrects (including a same-day repair) make the card
 * solid and schedule the next review about a day out. They do not set mastered.
 * 保持率 counts only those cross-day reviews. A mastered card stays in SM-2:
 * the next due moves forward, the card is not removed from review.
 *
 * Challenge clock: CHALLENGE_MS is exactly 12 minutes. Change this constant
 * to retune (10 or 15 minutes).
 * Optional spoken overrides (drop a file to replace the default SFX):
 *   audio/13_challenge_cheer.m4a    spoken win line
 *   audio/14_challenge_regret.m4a   spoken fail line
 * Default SFX when those files are absent (original, replaceable):
 *   audio/15_applause.wav           applause / cheers, no spoken line
 *   audio/16_crows.wav              crow caws
 * Regenerate the defaults with node tools/gen-challenge-sfx.js.
 */
(function (root, factory) {
  var api = factory();
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (root) root.QuizMarioSRS = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  var MIN_MS = 60 * 1000;
  var DAY_MS = 24 * 60 * 60 * 1000;
  var LEARN_MS = 10 * MIN_MS;
  var CLEAR_SOLID_PCT = 0.8;
  var CLEAR_MIN_INTERVAL_DAYS = 1;
  // Standard ts-fsrs / FSRS-5 default 19-parameter weights & power forgetting curve constants.
  var FSRS_W = [
    0.40255, 1.18385, 3.173, 15.69105, 7.1949, 0.5345, 1.4604, 0.0046,
    1.54575, 0.1192, 1.01925, 1.9395, 0.11, 0.29605, 2.2698, 0.2315,
    2.9898, 0.51655, 0.6621,
  ];
  var activeWeights = FSRS_W.slice();
  var FSRS_DECAY = -0.5;
  var FSRS_FACTOR = 19 / 81;
  var FSRS_REQUEST_RETENTION = 0.9;
  var FSRS_MAX_INTERVAL = 36500;

  function validateFsrsWeights(w) {
    if (!Array.isArray(w) || w.length !== 19) return false;
    for (var i = 0; i < 19; i++) {
      if (typeof w[i] !== "number" || !isFinite(w[i])) return false;
    }
    return true;
  }

  function setFsrsWeights(w) {
    if (!validateFsrsWeights(w)) return false;
    activeWeights = w.slice();
    return true;
  }

  function getFsrsWeights() {
    return activeWeights.slice();
  }

  function resetFsrsWeights() {
    activeWeights = FSRS_W.slice();
    return activeWeights.slice();
  }
  /** Andy confirmed: default challenge length is exactly 12 minutes. */
  var CHALLENGE_MS = 12 * 60 * 1000;
  var CHALLENGE_VO = {
    success: "audio/13_challenge_cheer.m4a",
    fail: "audio/14_challenge_regret.m4a",
  };
  var CHALLENGE_SFX = {
    success: "audio/15_applause.wav",
    fail: "audio/16_crows.wav",
  };
  var CHALLENGE_LINES = {
    success: ["就你叫生词啊？", "我要打十个！", "力微，饭否？"],
    fail: ["就这？", "单词：来打我呀。", "这把给了。"],
  };

  /** Fair pick. Pass roll in [0, 1) to force a line in tests. */
  function pickChallengeLine(kind, roll) {
    var pool = CHALLENGE_LINES[kind];
    if (!pool || !pool.length) return "";
    var r = typeof roll === "number" && isFinite(roll) ? roll : Math.random();
    if (r < 0) r = 0;
    if (r >= 1) r = 0.999999;
    return pool[Math.floor(r * pool.length)];
  }

  function defaultCardProg() {
    return {
      ef: 2.5,
      difficulty: 0,
      stability: 0,
      scheduler: "fsrs-5",
      interval: 0,
      reps: 0,
      lapses: 0,
      due: 0,
      correct: 0,
      wrong: 0,
      unknown: 0,
      mastery: 0,
      mastered: false,
      scheduledAt: 0,
      lastOutcome: "",
      state: "new",
    };
  }

  function isNewCard(p) {
    if (!p) return true;
    // Trust an explicit learning/review state. A「不会」lap resets reps and
    // does not increment wrong, so the old "all counters are zero" fallback
    // would have treated that card as new and dropped it from review.
    if (p.state === "learning" || p.state === "review") return false;
    if (p.state === "new") return true;
    return (p.reps || 0) === 0 && (p.correct || 0) === 0 && (p.wrong || 0) === 0 && !(p.unknown > 0);
  }

  /** Local calendar day, same clock the daily log uses. */
  function calendarDay(ms) {
    var d = new Date(ms);
    if (isNaN(d.getTime())) return "";
    var m = d.getMonth() + 1;
    var day = d.getDate();
    return d.getFullYear() + "-" + (m < 10 ? "0" : "") + m + "-" + (day < 10 ? "0" : "") + day;
  }

  function attemptOutcome(opts, correct) {
    if (opts && opts.outcome) return String(opts.outcome);
    return correct ? "correct" : "wrong";
  }

  /**
   * Cross-day review result, or null when this answer is not a retention event.
   * hit: first answer, correct, hint/answer not already revealed, and the
   * scheduled interval (>= 1 day) was set on an earlier calendar day.
   * miss: that same review was wrong,「不会」, hinted, or not the first answer.
   */
  function retentionVerdict(prog, opts) {
    opts = opts || {};
    var now = opts.now || Date.now();
    if (!prog || isNewCard(prog)) return null;
    if (prog.state !== "review" || (prog.interval || 0) < CLEAR_MIN_INTERVAL_DAYS) return null;
    var scheduled = prog.scheduledAt || 0;
    if (!scheduled || calendarDay(scheduled) === calendarDay(now)) return null;
    var outcome = attemptOutcome(opts, !!opts.correct);
    var clean = outcome === "correct" && opts.correct !== false && opts.firstTry !== false && !opts.hintSeen;
    return clean ? "hit" : "miss";
  }

  /** Fold one answer into a daily bucket.「不会」increments unk, not w. */
  function applyDailyAnswer(day, prog, opts) {
    opts = opts || {};
    if (!day || typeof day !== "object") day = {};
    if (day.c == null) day.c = 0;
    if (day.w == null) day.w = 0;
    if (day.rc == null) day.rc = 0;
    if (day.rw == null) day.rw = 0;
    if (day.n == null) day.n = 0;
    if (day.unk == null) day.unk = 0;
    var outcome = attemptOutcome(opts, !!opts.correct);
    if (outcome === "unknown") day.unk += 1;
    else if (outcome === "correct") day.c += 1;
    else day.w += 1;
    if (prog && isNewCard(prog)) day.n += 1;
    var verdict = retentionVerdict(prog, opts);
    if (verdict === "hit") day.rc += 1;
    else if (verdict === "miss") day.rw += 1;
    return { day: day, verdict: verdict, outcome: outcome };
  }

  function clamp(val, lo, hi) {
    return val < lo ? lo : (val > hi ? hi : val);
  }

  function resolveWeights(opts) {
    if (opts && validateFsrsWeights(opts.weights)) return opts.weights;
    return activeWeights;
  }

  function fsrsInitStability(rating, w) {
    var weights = validateFsrsWeights(w) ? w : activeWeights;
    return Math.max(0.1, weights[clamp(rating, 1, 4) - 1]);
  }

  function fsrsInitDifficulty(rating, w) {
    var weights = validateFsrsWeights(w) ? w : activeWeights;
    return clamp(weights[4] - Math.exp(weights[5] * (rating - 1)) + 1, 1, 10);
  }

  function fsrsRetrievability(elapsedDays, stability) {
    if (!(stability > 0)) return 0;
    var t = Math.max(0, Number(elapsedDays) || 0);
    return Math.pow(1 + FSRS_FACTOR * (t / stability), FSRS_DECAY);
  }

  function fsrsNextDifficulty(d, rating, w) {
    var weights = validateFsrsWeights(w) ? w : activeWeights;
    var nextD = d - weights[6] * (rating - 3);
    var initEasy = fsrsInitDifficulty(4, weights);
    return clamp(weights[7] * initEasy + (1 - weights[7]) * nextD, 1, 10);
  }

  function fsrsNextRecallStability(d, s, r, rating, w) {
    var weights = validateFsrsWeights(w) ? w : activeWeights;
    var hardPenalty = rating === 2 ? weights[15] : 1;
    var easyBonus = rating === 4 ? weights[16] : 1;
    return Math.max(
      0.1,
      s * (1 + Math.exp(weights[8]) * (11 - d) * Math.pow(s, -weights[9]) *
        (Math.exp((1 - r) * weights[10]) - 1) * hardPenalty * easyBonus)
    );
  }

  function fsrsNextForgetStability(d, s, r, w) {
    var weights = validateFsrsWeights(w) ? w : activeWeights;
    return Math.max(
      0.1,
      Math.min(
        s,
        weights[11] * Math.pow(d, -weights[12]) * (Math.pow(s + 1, weights[13]) - 1) *
          Math.exp((1 - r) * weights[14])
      )
    );
  }

  function fsrsNextInterval(stability) {
    var s = Math.max(0.1, Number(stability) || 0.1);
    var interval = (s / FSRS_FACTOR) * (Math.pow(FSRS_REQUEST_RETENTION, 1 / FSRS_DECAY) - 1);
    return clamp(Math.round(interval), 1, FSRS_MAX_INTERVAL);
  }

  /** Smoothly migrate legacy SM-2 saves (ef/interval) into FSRS-5 D/S parameters. */
  function migrateLegacyToFsrs(prog) {
    if (!prog || typeof prog !== "object") return prog;
    if (prog.scheduler === "fsrs-5" && prog.difficulty > 0 && (prog.stability > 0 || isNewCard(prog))) {
      return prog;
    }
    var ef = Number(prog.ef) || 2.5;
    if (!(prog.difficulty > 0)) {
      prog.difficulty = isNewCard(prog) ? 0 : clamp(5 - (ef - 2.5) * 3.5, 1, 10);
    }
    if (!(prog.stability > 0)) {
      if (isNewCard(prog)) {
        prog.stability = 0;
      } else if (prog.state === "review" && (prog.interval || 0) >= 1) {
        prog.stability = Math.max(0.5, Number(prog.interval) || 1);
      } else {
        prog.stability = fsrsInitStability(3);
      }
    }
    prog.scheduler = "fsrs-5";
    return prog;
  }

  /**
   * Old saves have no mastered flag. A full star bar on a real review interval
   * stays 已学会. Merely being in review (two same-day corrects) does not.
   * scheduledAt is reconstructed from due so a same-day reload cannot pretend
   * the interval already elapsed.
   */
  function noteLegacyMastery(prog) {
    if (!prog || typeof prog !== "object") return prog;
    if (prog.unknown == null) prog.unknown = 0;
    var hasMastered = Object.prototype.hasOwnProperty.call(prog, "mastered") && prog.mastered != null;
    if (!hasMastered) {
      prog.mastered = !!(prog.state === "review" && (prog.interval || 0) >= CLEAR_MIN_INTERVAL_DAYS && (prog.mastery || 0) >= 3);
    }
    if (!prog.scheduledAt && prog.due && prog.state === "review" && (prog.interval || 0) >= CLEAR_MIN_INTERVAL_DAYS) {
      prog.scheduledAt = prog.due - (prog.interval * DAY_MS);
    }
    if (prog.scheduledAt == null) prog.scheduledAt = 0;
    return migrateLegacyToFsrs(prog);
  }

  function isLearning(p) {
    return p.state === "learning" || (!isNewCard(p) && (p.interval || 0) < 1 && (p.reps || 0) > 0);
  }

  function isDue(p, now) {
    if (isNewCard(p)) return false;
    return !p.due || p.due <= now;
  }

  /**
   * FSRS-5 (ts-fsrs compatible) scheduler. quality: 0 Again, 1 Good, 2 Easy.
   * interval is in days; due is an absolute timestamp in ms.
   * Preserves QuizMario 通关 (two Goods after a miss -> review with interval >= 1)
   * and 已学会 (cross-day clean recognition) contracts.
   */
  function schedule(prog, quality, nowMs, opts) {
    opts = opts || {};
    var w = resolveWeights(opts);
    var now = nowMs || Date.now();
    if (prog.mastered == null) prog.mastered = false;
    if (prog.unknown == null) prog.unknown = 0;
    if (prog.scheduledAt == null) prog.scheduledAt = 0;
    migrateLegacyToFsrs(prog);

    var outcome = attemptOutcome(opts, quality > 0);
    var verdict = retentionVerdict(prog, Object.assign({}, opts, {
      now: now,
      correct: quality > 0,
      outcome: outcome,
    }));
    prog.lastOutcome = outcome;

    var rating = quality === 0 ? 1 : (quality === 2 ? 4 : 3);
    var elapsedDays = prog.scheduledAt > 0 ? Math.max(0, (now - prog.scheduledAt) / DAY_MS) : 0;
    var wasNew = isNewCard(prog);

    if (quality === 0) {
      if (outcome === "unknown") prog.unknown = (prog.unknown || 0) + 1;
      else prog.wrong = (prog.wrong || 0) + 1;
      prog.lapses = (prog.lapses || 0) + 1;
      prog.reps = 0;
      prog.interval = 0;
      prog.state = "learning";
      prog.due = now + LEARN_MS;
      if (wasNew || !(prog.difficulty > 0)) {
        prog.difficulty = fsrsInitDifficulty(1, w);
        prog.stability = fsrsInitStability(1, w);
      } else {
        var rFail = fsrsRetrievability(elapsedDays, prog.stability || fsrsInitStability(1, w));
        prog.difficulty = fsrsNextDifficulty(prog.difficulty, 1, w);
        prog.stability = fsrsNextForgetStability(prog.difficulty, prog.stability || fsrsInitStability(1, w), rFail, w);
      }
      prog.ef = clamp(2.5 - (prog.difficulty - 5) * 0.15, 1.3, 2.8);
      prog.scheduler = "fsrs-5";
      prog.mastery = Math.max(0, (prog.mastery || 0) - 1);
      prog.mastered = false;
      prog.scheduledAt = now;
      return prog;
    }

    prog.correct = (prog.correct || 0) + 1;
    prog.reps = (prog.reps || 0) + 1;

    if (wasNew || !(prog.difficulty > 0) || !(prog.stability > 0)) {
      prog.difficulty = fsrsInitDifficulty(rating, w);
      prog.stability = fsrsInitStability(rating, w);
    } else {
      var rRecall = fsrsRetrievability(elapsedDays, prog.stability);
      prog.difficulty = fsrsNextDifficulty(prog.difficulty, rating, w);
      prog.stability = fsrsNextRecallStability(prog.difficulty, prog.stability, rRecall, rating, w);
    }

    if (prog.reps === 1) {
      prog.interval = LEARN_MS / DAY_MS;
      prog.state = "learning";
      prog.due = now + LEARN_MS;
    } else if (prog.reps === 2) {
      prog.interval = Math.max(1, quality === 2 ? Math.max(2, fsrsNextInterval(prog.stability)) : 1);
      prog.state = "review";
      prog.due = now + prog.interval * DAY_MS;
    } else {
      prog.interval = fsrsNextInterval(prog.stability);
      prog.state = "review";
      prog.due = now + prog.interval * DAY_MS;
    }

    prog.ef = clamp(2.5 - (prog.difficulty - 5) * 0.15, 1.3, 2.8);
    prog.scheduler = "fsrs-5";
    prog.mastery = Math.min(3, (prog.mastery || 0) + (quality === 2 ? 1 : 0.5));
    if (verdict === "hit") {
      prog.mastered = true;
      prog.mastery = 3;
    } else if (verdict === "miss") {
      prog.mastered = false;
      if (prog.mastery > 2) prog.mastery = 2;
    } else if (!prog.mastered && prog.mastery > 2) {
      prog.mastery = 2;
    }
    prog.scheduledAt = now;
    return prog;
  }

  /** 0 unseen or just missed, 0.5 recalled once since the miss, 1 graduated. */
  function cardCredit(p) {
    if (!p || isNewCard(p)) return 0;
    if (p.state === "review" && (p.interval || 0) >= CLEAR_MIN_INTERVAL_DAYS) return 1;
    if ((p.reps || 0) >= 1) return 0.5;
    return 0;
  }

  function isSolidCard(p) {
    return !!(p && p.state === "review" && (p.interval || 0) >= CLEAR_MIN_INTERVAL_DAYS);
  }

  /** 已学会. Cross-day recognition only. Solid / 通关 credit is isSolidCard. */
  function isMasteredCard(p) {
    return !!(p && p.mastered && isSolidCard(p));
  }

  /** The pre-fix gate. learning === 0 made the 80% bar unreachable whenever any card had been missed. */
  function legacyReady(stats) {
    return !!(stats && stats.total > 0 && stats.neu === 0 && stats.due === 0 && stats.learning === 0 && stats.solid >= stats.need);
  }

  function summarizeSet(progs, now) {
    var list = progs || [];
    var total = list.length;
    var neu = 0;
    var due = 0;
    var learning = 0;
    var solid = 0;
    var credit = 0;
    for (var i = 0; i < list.length; i++) {
      var p = list[i];
      if (!p || isNewCard(p)) {
        neu++;
        continue;
      }
      credit += cardCredit(p);
      if (isDue(p, now)) due++;
      if (isSolidCard(p)) solid++;
      else learning++;
    }
    var need = Math.ceil(total * CLEAR_SOLID_PCT);
    return {
      total: total,
      neu: neu,
      due: due,
      learning: learning,
      solid: solid,
      need: need,
      credit: credit,
      ready: total > 0 && solid >= need,
    };
  }

  /**
   * A set that was not clear at the start ends as soon as the 80% bar is met,
   * even if stragglers are still queued. An already-clear set plays out its
   * short review slice, then ends when that queue is empty.
   */
  function shouldEndSet(state) {
    if (!state || !state.ready) return false;
    if (!state.startedClear) return true;
    return !!(state.queueEmpty && state.requeueEmpty);
  }

  /**
   * active challenge: success if the set is clear (the clock was still running
   * when it flipped), fail once the deadline passes without a clear.
   * A late timer tick after a clear is still a win.
   */
  function evaluateChallenge(state, now) {
    if (!state || !state.active || state.startedClear) return "idle";
    if (state.cleared) return "success";
    if (now >= state.deadline) return "fail";
    return "running";
  }

  function formatChallengeClock(msLeft) {
    var ms = Math.max(0, Number(msLeft) || 0);
    var totalSec = Math.ceil(ms / 1000);
    var m = Math.floor(totalSec / 60);
    var s = totalSec % 60;
    return m + ":" + (s < 10 ? "0" : "") + s;
  }

  // --- FSRS-5 Immutable Revlog Outbox (IndexedDB + Supabase) & Per-User Weights ---
  var REVLOG_DB_NAME = "quizmario_revlog_db";
  var REVLOG_STORE_NAME = "revlog_outbox";
  var WEIGHTS_CACHE_PREFIX = "quizmario_fsrs_weights:";
  var revlogDbPromise = null;
  var revlogMemQueue = [];
  var revlogUser = null;
  var revlogFlushing = false;
  var revlogRetry = 0;
  var revlogRetryTimer = null;
  var revlogListenersBound = false;

  function generateRevlogUuid() {
    try {
      if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
        return crypto.randomUUID();
      }
    } catch (_) {}
    return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, function (c) {
      var r = (Math.random() * 16) | 0;
      var v = c === "x" ? r : ((r & 0x3) | 0x8);
      return v.toString(16);
    });
  }

  function openRevlogDb() {
    if (revlogDbPromise) return revlogDbPromise;
    if (typeof indexedDB === "undefined") return Promise.resolve(null);
    revlogDbPromise = new Promise(function (resolve) {
      try {
        var req = indexedDB.open(REVLOG_DB_NAME, 1);
        req.onupgradeneeded = function (ev) {
          var db = ev.target.result;
          if (!db.objectStoreNames.contains(REVLOG_STORE_NAME)) {
            db.createObjectStore(REVLOG_STORE_NAME, { keyPath: "id" });
          }
        };
        req.onsuccess = function (ev) { resolve(ev.target.result); };
        req.onerror = function () { resolve(null); };
      } catch (_) {
        resolve(null);
      }
    });
    return revlogDbPromise;
  }

  function idbPutRevlog(entry) {
    return openRevlogDb().then(function (db) {
      if (!db) {
        revlogMemQueue.push(entry);
        return true;
      }
      return new Promise(function (resolve) {
        try {
          var tx = db.transaction(REVLOG_STORE_NAME, "readwrite");
          tx.objectStore(REVLOG_STORE_NAME).put(entry);
          tx.oncomplete = function () { resolve(true); };
          tx.onerror = function () {
            revlogMemQueue.push(entry);
            resolve(false);
          };
        } catch (_) {
          revlogMemQueue.push(entry);
          resolve(false);
        }
      });
    });
  }

  function idbReadBatch(limit) {
    return openRevlogDb().then(function (db) {
      var cap = limit || 50;
      if (!db) return revlogMemQueue.slice(0, cap);
      return new Promise(function (resolve) {
        try {
          var tx = db.transaction(REVLOG_STORE_NAME, "readonly");
          var store = tx.objectStore(REVLOG_STORE_NAME);
          var rows = [];
          var req = store.openCursor();
          req.onsuccess = function (ev) {
            var cursor = ev.target.result;
            if (cursor && rows.length < cap) {
              rows.push(cursor.value);
              cursor.continue();
            } else {
              if (revlogMemQueue.length && rows.length < cap) {
                rows = rows.concat(revlogMemQueue.slice(0, cap - rows.length));
              }
              resolve(rows);
            }
          };
          req.onerror = function () { resolve(revlogMemQueue.slice(0, cap)); };
        } catch (_) {
          resolve(revlogMemQueue.slice(0, cap));
        }
      });
    });
  }

  function idbDeleteIds(ids) {
    if (!ids || !ids.length) return Promise.resolve();
    var idSet = Object.create(null);
    for (var i = 0; i < ids.length; i++) idSet[ids[i]] = true;
    revlogMemQueue = revlogMemQueue.filter(function (row) { return !idSet[row.id]; });
    return openRevlogDb().then(function (db) {
      if (!db) return;
      return new Promise(function (resolve) {
        try {
          var tx = db.transaction(REVLOG_STORE_NAME, "readwrite");
          var store = tx.objectStore(REVLOG_STORE_NAME);
          for (var j = 0; j < ids.length; j++) store.delete(ids[j]);
          tx.oncomplete = function () { resolve(); };
          tx.onerror = function () { resolve(); };
        } catch (_) {
          resolve();
        }
      });
    });
  }

  function finiteOrNull(v) {
    return typeof v === "number" && isFinite(v) ? v : null;
  }

  function normalizeRevlogSource(s) {
    if (s === "new" || s === "learning" || s === "review" || s === "relearning") return s;
    return "new";
  }

  function buildRevlogEntry(params) {
    params = params || {};
    var userId = params.user_id || (revlogUser && revlogUser.id) || null;
    var rating = clamp(Math.round(Number(params.rating) || 1), 1, 4);
    var elapsed = Math.max(0, Number(params.elapsed_days) || 0);
    var scheduled = Math.max(0, Number(params.scheduled_days) || 0);
    var dur = params.duration_ms == null ? null : clamp(Math.round(Number(params.duration_ms) || 0), 0, 300000);
    var reviewedAt = params.reviewed_at || new Date(params.nowMs || Date.now()).toISOString();
    return {
      id: params.id || generateRevlogUuid(),
      user_id: userId,
      sense_id: params.sense_id != null ? String(params.sense_id) : null,
      word: params.word != null ? String(params.word) : null,
      track: params.track != null ? String(params.track) : null,
      source: normalizeRevlogSource(params.source),
      rating: rating,
      is_first_attempt: params.is_first_attempt !== false,
      elapsed_days: elapsed,
      scheduled_days: scheduled,
      duration_ms: dur,
      fsrs_state: params.fsrs_state != null ? String(params.fsrs_state) : null,
      stability_before: finiteOrNull(params.stability_before),
      difficulty_before: finiteOrNull(params.difficulty_before),
      stability_after: finiteOrNull(params.stability_after),
      difficulty_after: finiteOrNull(params.difficulty_after),
      model_version: "fsrs-5",
      reviewed_at: reviewedAt,
    };
  }

  function getSupabaseClient() {
    if (typeof window === "undefined") return null;
    var cc = window.QuizMarioCloudClient;
    return cc && typeof cc.client === "function" ? cc.client() : null;
  }

  function scheduleRevlogRetry() {
    if (revlogRetryTimer || typeof setTimeout === "undefined") return;
    var delay = Math.min(60000, 1500 * Math.pow(2, revlogRetry));
    revlogRetryTimer = setTimeout(function () {
      revlogRetryTimer = null;
      flushRevlog();
    }, delay);
  }

  function flushRevlog() {
    if (revlogFlushing) return Promise.resolve({ flushed: 0 });
    if (typeof navigator !== "undefined" && navigator.onLine === false) {
      return Promise.resolve({ flushed: 0, offline: true });
    }
    var client = getSupabaseClient();
    var uid = revlogUser && revlogUser.id;
    if (!client || !uid) return Promise.resolve({ flushed: 0 });
    revlogFlushing = true;
    var totalFlushed = 0;
    function step() {
      return idbReadBatch(50).then(function (rows) {
        if (!rows || !rows.length) {
          revlogRetry = 0;
          return { flushed: totalFlushed };
        }
        var ready = [];
        for (var i = 0; i < rows.length; i++) {
          var r = Object.assign({}, rows[i]);
          if (!r.user_id) r.user_id = uid;
          if (r.user_id === uid) ready.push(r);
        }
        if (!ready.length) return { flushed: totalFlushed };
        var req = client.from("spotlight_revlog").upsert(ready, { onConflict: "id", ignoreDuplicates: true });
        var exec = (typeof window !== "undefined" && window.QuizMarioSyncCore && typeof window.QuizMarioSyncCore.request === "function")
          ? window.QuizMarioSyncCore.request(req, 8000)
          : req;
        return Promise.resolve(exec).then(function (res) {
          if (res && res.error) throw res.error;
          var sentIds = ready.map(function (x) { return x.id; });
          totalFlushed += sentIds.length;
          return idbDeleteIds(sentIds).then(function () {
            if (rows.length >= 50) return step();
            revlogRetry = 0;
            return { flushed: totalFlushed };
          });
        });
      });
    }
    return step().catch(function () {
      revlogRetry = Math.min(revlogRetry + 1, 5);
      scheduleRevlogRetry();
      return { flushed: totalFlushed, error: true };
    }).finally(function () {
      revlogFlushing = false;
    });
  }

  function bindRevlogListeners() {
    if (revlogListenersBound || typeof window === "undefined") return;
    revlogListenersBound = true;
    window.addEventListener("online", function () {
      revlogRetry = 0;
      flushRevlog();
    });
    window.addEventListener("pagehide", function () { flushRevlog(); });
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", function () {
        if (document.visibilityState === "hidden") flushRevlog();
      });
    }
  }

  function recordRevlog(params) {
    bindRevlogListeners();
    var entry = buildRevlogEntry(params);
    // Always persist to IndexedDB first; never block UI transitions.
    idbPutRevlog(entry).then(function () {
      if (revlogUser && revlogUser.id) flushRevlog();
    }).catch(function () {});
    return entry;
  }

  function readCachedWeights(userId) {
    if (!userId || typeof localStorage === "undefined") return null;
    try {
      var raw = localStorage.getItem(WEIGHTS_CACHE_PREFIX + userId);
      if (!raw) return null;
      var parsed = JSON.parse(raw);
      return validateFsrsWeights(parsed) ? parsed : null;
    } catch (_) {
      return null;
    }
  }

  function writeCachedWeights(userId, weights) {
    if (!userId || !validateFsrsWeights(weights) || typeof localStorage === "undefined") return;
    try {
      localStorage.setItem(WEIGHTS_CACHE_PREFIX + userId, JSON.stringify(weights));
    } catch (_) {}
  }

  function loadUserWeights(userId, overrideClient) {
    if (!userId) return Promise.resolve(getFsrsWeights());
    var cached = readCachedWeights(userId);
    if (cached) setFsrsWeights(cached);
    var client = overrideClient || getSupabaseClient();
    if (!client) return Promise.resolve(getFsrsWeights());
    if (typeof navigator !== "undefined" && navigator.onLine === false) {
      return Promise.resolve(getFsrsWeights());
    }
    var query = client.from("user_fsrs_params").select("weights").eq("user_id", userId).maybeSingle();
    var exec = (typeof window !== "undefined" && window.QuizMarioSyncCore && typeof window.QuizMarioSyncCore.request === "function")
      ? window.QuizMarioSyncCore.request(query, 6000)
      : query;
    return Promise.resolve(exec).then(function (res) {
      var w = res && res.data && res.data.weights;
      if (validateFsrsWeights(w)) {
        setFsrsWeights(w);
        writeCachedWeights(userId, w);
      }
      return getFsrsWeights();
    }).catch(function () {
      return getFsrsWeights();
    });
  }

  function bindRevlogUser(user) {
    bindRevlogListeners();
    revlogUser = user && user.id ? user : null;
    if (!revlogUser) return Promise.resolve(getFsrsWeights());
    revlogRetry = 0;
    if (revlogRetryTimer) {
      clearTimeout(revlogRetryTimer);
      revlogRetryTimer = null;
    }
    flushRevlog();
    return loadUserWeights(revlogUser.id);
  }

  function unbindRevlogUser() {
    revlogUser = null;
    if (revlogRetryTimer) {
      clearTimeout(revlogRetryTimer);
      revlogRetryTimer = null;
    }
    resetFsrsWeights();
  }

  var revlog = {
    bindUser: bindRevlogUser,
    unbindUser: unbindRevlogUser,
    flush: flushRevlog,
    record: recordRevlog,
    buildEntry: buildRevlogEntry,
  };

  return {
    MIN_MS: MIN_MS,
    DAY_MS: DAY_MS,
    LEARN_MS: LEARN_MS,
    CLEAR_SOLID_PCT: CLEAR_SOLID_PCT,
    CLEAR_MIN_INTERVAL_DAYS: CLEAR_MIN_INTERVAL_DAYS,
    FSRS_W: FSRS_W,
    validateFsrsWeights: validateFsrsWeights,
    setFsrsWeights: setFsrsWeights,
    getFsrsWeights: getFsrsWeights,
    resetFsrsWeights: resetFsrsWeights,
    loadUserWeights: loadUserWeights,
    recordRevlog: recordRevlog,
    revlog: revlog,
    CHALLENGE_MS: CHALLENGE_MS,
    CHALLENGE_VO: CHALLENGE_VO,
    CHALLENGE_SFX: CHALLENGE_SFX,
    CHALLENGE_LINES: CHALLENGE_LINES,
    pickChallengeLine: pickChallengeLine,
    defaultCardProg: defaultCardProg,
    isNewCard: isNewCard,
    isLearning: isLearning,
    isDue: isDue,
    calendarDay: calendarDay,
    retentionVerdict: retentionVerdict,
    applyDailyAnswer: applyDailyAnswer,
    noteLegacyMastery: noteLegacyMastery,
    migrateLegacyToFsrs: migrateLegacyToFsrs,
    fsrsRetrievability: fsrsRetrievability,
    schedule: schedule,
    cardCredit: cardCredit,
    isSolidCard: isSolidCard,
    isMasteredCard: isMasteredCard,
    legacyReady: legacyReady,
    summarizeSet: summarizeSet,
    shouldEndSet: shouldEndSet,
    evaluateChallenge: evaluateChallenge,
    formatChallengeClock: formatChallengeClock,
  };
});
