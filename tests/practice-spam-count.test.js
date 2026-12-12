"use strict";

const assert = require("assert");
const fs = require("fs");
const path = require("path");

const root = path.join(__dirname, "..");
function read(name) {
  return fs.readFileSync(path.join(root, name), "utf8");
}

const srs = require("../grok/srs-rules");
const metrics = require("../grok/study-metrics");
const sync = require("../grok/sync-core");

function noon(year, month, day) {
  return new Date(year, month - 1, day, 12, 0, 0, 0).getTime();
}

const day1 = noon(2026, 12, 11);
const day2 = noon(2026, 12, 12);

function miss(extra) {
  return Object.assign({
    correct: false,
    outcome: "wrong",
    firstTry: true,
    hintSeen: false,
    now: day2,
  }, extra || {});
}

/* A rapid miss is wrong or 不会 within 2400 ms. A fast correct is not one. */
assert.strictEqual(srs.RAPID_MISS_MS, 2400);
assert.strictEqual(srs.RAPID_RUN_MIN, 3);
assert.strictEqual(srs.isRapidMiss("wrong", 2400), true);
assert.strictEqual(srs.isRapidMiss("unknown", 1), true);
assert.strictEqual(srs.isRapidMiss("wrong", 2401), false);
assert.strictEqual(srs.isRapidMiss("wrong", 0), false, "a missing timer is not a rapid miss");
assert.strictEqual(srs.isRapidMiss("correct", 200), false);

/* Default daily fold is unchanged when the caller does not opt out. */
{
  const day = {};
  srs.applyDailyAnswer(day, null, miss({ elapsedMs: 100 }));
  assert.strictEqual(day.w, 1);
  assert.strictEqual(day.unk || 0, 0);
}

/* Three slow misses on different cards count, and do not raise the teacher flag. */
{
  const day = {};
  ["apple", "book", "cat"].forEach(function (word, i) {
    const logged = srs.noteCountedPractice(day, null, miss({
      elapsedMs: 8000,
      wordKey: "core|0::" + word,
      now: day2 + i,
    }));
    assert.strictEqual(logged.counted, true);
    assert.strictEqual(logged.rapid, false);
  });
  assert.strictEqual(day.w, 3);
  assert.notStrictEqual(day.rapidFlag, true);
  assert.strictEqual(day.rapidStreak, 0);
}

/* Three consecutive rapid errors do not enter the counted total, and flag the day. */
{
  const day = {};
  ["apple", "book", "cat"].forEach(function (word, i) {
    const outcome = i === 1 ? "unknown" : "wrong";
    const logged = srs.noteCountedPractice(day, null, miss({
      outcome: outcome,
      elapsedMs: 400,
      wordKey: "core|0::" + word,
      now: day2 + i,
    }));
    assert.strictEqual(logged.counted, false);
    assert.strictEqual(logged.rapid, true);
  });
  assert.strictEqual(day.w || 0, 0);
  assert.strictEqual(day.unk || 0, 0);
  assert.strictEqual(day.c || 0, 0);
  assert.strictEqual(day.rapidFlag, true);
  assert.ok(day.rapidStreak >= 3);
}

/* Two rapid misses, then a slow one, reset the run. Only the slow answer counts. */
{
  const day = {};
  srs.noteCountedPractice(day, null, miss({ elapsedMs: 200, wordKey: "core|0::a" }));
  srs.noteCountedPractice(day, null, miss({ elapsedMs: 200, wordKey: "core|0::b", now: day2 + 1 }));
  srs.noteCountedPractice(day, null, miss({ elapsedMs: 5000, wordKey: "core|0::c", now: day2 + 2 }));
  assert.strictEqual(day.w, 1);
  assert.notStrictEqual(day.rapidFlag, true);
  assert.strictEqual(day.rapidStreak, 0);
}

/* A fast correct breaks the rapid run and still counts. */
{
  const day = {};
  srs.noteCountedPractice(day, null, miss({ elapsedMs: 300, wordKey: "core|0::a" }));
  srs.noteCountedPractice(day, null, miss({ elapsedMs: 300, wordKey: "core|0::b", now: day2 + 1 }));
  const correct = srs.noteCountedPractice(day, null, {
    correct: true,
    outcome: "correct",
    elapsedMs: 180,
    wordKey: "core|0::c",
    now: day2 + 2,
    firstTry: true,
    hintSeen: false,
  });
  assert.strictEqual(correct.counted, true);
  assert.strictEqual(day.c, 1);
  assert.strictEqual(day.w || 0, 0);
  srs.noteCountedPractice(day, null, miss({ elapsedMs: 300, wordKey: "core|0::d", now: day2 + 3 }));
  srs.noteCountedPractice(day, null, miss({ elapsedMs: 300, wordKey: "core|0::e", now: day2 + 4 }));
  assert.notStrictEqual(day.rapidFlag, true, "the correct answer split the rapid run");
  assert.strictEqual(day.rapidStreak, 2);
}

/* The flag stays for the rest of that day after the run is broken. */
{
  const day = {};
  for (let i = 0; i < 3; i++) {
    srs.noteCountedPractice(day, null, miss({ elapsedMs: 250, wordKey: "core|0::w" + i, now: day2 + i }));
  }
  srs.noteCountedPractice(day, null, {
    correct: true,
    outcome: "correct",
    elapsedMs: 9000,
    wordKey: "core|0::later",
    now: day2 + 10,
    firstTry: true,
    hintSeen: false,
  });
  assert.strictEqual(day.rapidFlag, true);
  assert.strictEqual(day.rapidStreak, 0);
  assert.strictEqual(day.c, 1);
}

/* Same card, same day: the first slow miss counts. Later misses do not. */
{
  const day = {};
  const key = "gaokao|3::apple";
  const first = srs.noteCountedPractice(day, null, miss({ elapsedMs: 6000, wordKey: key }));
  assert.strictEqual(first.counted, true);
  for (let i = 0; i < 8; i++) {
    const again = srs.noteCountedPractice(day, null, miss({
      elapsedMs: 7000,
      wordKey: key,
      now: day2 + 1000 + i,
      outcome: i % 2 ? "unknown" : "wrong",
    }));
    assert.strictEqual(again.counted, false);
    assert.strictEqual(again.farmed, true);
  }
  assert.strictEqual(day.w, 1);
  assert.strictEqual(day.unk || 0, 0);
  assert.notStrictEqual(day.rapidFlag, true);
}

/* A rapid first tap does not use up the one counted miss. A later slow try can count once. */
{
  const day = {};
  const key = "core|1::slow-after-spam";
  srs.noteCountedPractice(day, null, miss({ elapsedMs: 200, wordKey: key }));
  const slow = srs.noteCountedPractice(day, null, miss({ elapsedMs: 4500, wordKey: key, now: day2 + 1 }));
  const extra = srs.noteCountedPractice(day, null, miss({ elapsedMs: 4500, wordKey: key, now: day2 + 2 }));
  assert.strictEqual(slow.counted, true);
  assert.strictEqual(extra.counted, false);
  assert.strictEqual(day.w, 1);
  assert.notStrictEqual(day.rapidFlag, true);
}

/* SRS card counters still move when the practice tally does not. */
{
  const card = srs.defaultCardProg();
  const day = {};
  srs.noteCountedPractice(day, card, miss({ elapsedMs: 150, wordKey: "core|0::srs" }));
  assert.strictEqual(day.w || 0, 0);
  srs.schedule(card, 0, day2, { outcome: "wrong", correct: false, firstTry: true });
  assert.strictEqual(card.wrong, 1);
  assert.strictEqual(card.unknown || 0, 0);
  assert.strictEqual(day.w || 0, 0);
}

/* A rapid review miss still lowers 保持率, and stays out of the practice tally. */
{
  const card = srs.defaultCardProg();
  srs.schedule(card, 1, day1);
  srs.schedule(card, 1, day1 + 1000);
  const day = {};
  const logged = srs.noteCountedPractice(day, card, miss({
    elapsedMs: 500,
    wordKey: "core|0::retain",
    now: day2,
  }));
  assert.strictEqual(logged.counted, false);
  assert.strictEqual(logged.verdict, "miss");
  assert.strictEqual(day.w || 0, 0);
  assert.strictEqual(day.rw, 1);
  assert.strictEqual(day.n || 0, 0);
}

/* Spelling-style pace tracking flags the day without writing c/w/unk. */
{
  const day = { c: 2, w: 0, unk: 0, rc: 0, rw: 0, n: 0 };
  srs.observeRapidRun(day, miss({ elapsedMs: 100, outcome: "unknown" }));
  srs.observeRapidRun(day, miss({ elapsedMs: 100, outcome: "wrong", now: day2 + 1 }));
  assert.notStrictEqual(day.rapidFlag, true);
  srs.observeRapidRun(day, miss({ elapsedMs: 100, outcome: "unknown", now: day2 + 2 }));
  assert.strictEqual(day.rapidFlag, true);
  assert.strictEqual(day.c, 2);
  assert.strictEqual(day.w || 0, 0);
  assert.strictEqual(day.unk || 0, 0);
  srs.observeRapidRun(day, { outcome: "wrong", correct: false, elapsedMs: 9000, now: day2 + 3 });
  assert.strictEqual(day.rapidFlag, true, "a later slow miss does not clear that day's flag");
  assert.strictEqual(day.rapidStreak, 0);
}

/* Sync keeps the flag and unions per-card counted misses. Counters still add. */
{
  const base = {
    updatedAt: "2026-12-12T00:00:00.000Z",
    cards: {},
    daily: { "2026-12-12": { c: 1, w: 0, unk: 0, rc: 0, rw: 0, n: 0 } },
  };
  const local = {
    updatedAt: "2026-12-12T01:00:00.000Z",
    cards: {},
    daily: { "2026-12-12": {
      c: 1, w: 1, unk: 0, rc: 0, rw: 0, n: 0,
      rapidFlag: true,
      rapidStreak: 3,
      countedMiss: { "core|0::apple": 1 },
    } },
  };
  const remote = {
    updatedAt: "2026-12-12T00:30:00.000Z",
    cards: {},
    daily: { "2026-12-12": {
      c: 1, w: 1, unk: 0, rc: 0, rw: 0, n: 0,
      countedMiss: { "core|0::book": 1 },
    } },
  };
  const merged = sync.reconcile(base, local, remote);
  const day = merged.daily["2026-12-12"];
  assert.strictEqual(day.c, 1);
  assert.strictEqual(day.w, 2, "each device's new wrong still adds once");
  assert.strictEqual(day.rapidFlag, true);
  assert.strictEqual(day.countedMiss["core|0::apple"], 1);
  assert.strictEqual(day.countedMiss["core|0::book"], 1);
}

/* Teacher board: counted total, same-day flag, and no public label. */
{
  const now = new Date();
  const today = metrics.dayKey(now);
  const yesterday = new Date(now.getTime());
  yesterday.setDate(yesterday.getDate() - 1);
  const yKey = metrics.dayKey(yesterday);

  const spam = {};
  ["a", "b", "c", "d"].forEach(function (word, i) {
    srs.noteCountedPractice(spam, null, miss({
      elapsedMs: 200,
      wordKey: "core|0::" + word,
      now: now.getTime() + i,
    }));
  });
  const honest = {};
  ["a", "b", "c"].forEach(function (word, i) {
    srs.noteCountedPractice(honest, null, miss({
      elapsedMs: 7000,
      wordKey: "core|0::" + word,
      now: now.getTime() + i,
    }));
  });
  const farm = {};
  srs.noteCountedPractice(farm, null, miss({ elapsedMs: 6000, wordKey: "core|0::same", now: now.getTime() }));
  for (let i = 0; i < 5; i++) {
    srs.noteCountedPractice(farm, null, miss({
      elapsedMs: 6000,
      wordKey: "core|0::same",
      now: now.getTime() + 10 + i,
    }));
  }

  const saves = [
    { user_id: "spam", updated_at: now.toISOString(), save: {
      profile: { name: "刷分同学", cls: "测试班" },
      daily: { [today]: spam },
    } },
    { user_id: "honest", updated_at: now.toISOString(), save: {
      profile: { name: "慢错同学", cls: "测试班" },
      daily: { [today]: honest },
    } },
    { user_id: "farm", updated_at: now.toISOString(), save: {
      profile: { name: "同词同学", cls: "测试班" },
      daily: { [today]: farm },
    } },
    { user_id: "yesterday", updated_at: now.toISOString(), save: {
      profile: { name: "昨天同学", cls: "测试班" },
      daily: { [yKey]: { c: 1, w: 4, unk: 0, rapidFlag: true, rapidStreak: 4 } },
    } },
  ];
  const full = metrics.buildBoard(saves, [], [], now);
  const overview = metrics.fromOverview(metrics.overviewFacts(saves, [], [], now));
  function row(board, id) {
    return board.students.find(function (student) { return student.id === id; });
  }
  for (const board of [full, overview]) {
    assert.strictEqual(row(board, "spam").practiceToday, 0, "rapid misses stay out of 今日练习");
    assert.strictEqual(row(board, "spam").rapidWeak, true);
    assert.strictEqual(row(board, "honest").practiceToday, 3);
    assert.strictEqual(row(board, "honest").rapidWeak, false, "slow consecutive misses are not 最弱草履虫");
    assert.strictEqual(row(board, "farm").practiceToday, 1, "the same card does not keep adding");
    assert.strictEqual(row(board, "farm").rapidWeak, false);
    assert.strictEqual(row(board, "yesterday").practiceToday, 0);
    assert.strictEqual(row(board, "yesterday").rapidWeak, false, "the flag is only for that local day");
  }

  const spamRow = row(full, "spam");
  assert.ok(metrics.parentSummary(spamRow).indexOf("最弱草履虫") === -1);
  assert.ok(metrics.studentReportHtml(spamRow).indexOf("最弱草履虫") === -1);
  assert.ok(metrics.classCsv(full).indexOf("最弱草履虫") === -1);
  assert.ok(metrics.reportDataNotes(spamRow).indexOf("最弱草履虫") === -1);
}

{
  const game = read("grok/game.js");
  const teacher = read("grok/teacher.js");
  const teacherHtml = read("grok/teacher.html");
  const leaderboard = read("grok/class-leaderboard.js");
  const rootRules = read("srs-rules.js");
  assert.ok(game.includes("noteCountedPractice"), "counted answers go through the spam filter");
  assert.ok(game.includes("observeRapidRun"), "spelling and polysemy still record rapid runs");
  assert.ok(game.includes("cardShownAt = Date.now()"), "pace is measured from when the card is shown");
  assert.ok(game.includes("emitLearnerAnswer"), "raw attempts are still recorded as learner events");
  assert.ok(teacher.includes("最弱草履虫"));
  assert.ok(teacher.includes("meme-paramecium.svg"));
  assert.ok(teacher.includes("st.rapidWeak"));
  assert.ok(teacherHtml.includes("最弱草履虫") === false, "the label is rendered from the script, beside the name");
  assert.ok(teacherHtml.includes("paramecium-wiggle"));
  assert.ok(teacherHtml.includes("prefers-reduced-motion"));
  assert.ok(leaderboard.indexOf("最弱草履虫") === -1, "the class leaderboard does not show the teacher label");
  assert.ok(leaderboard.includes("dayObj.c") && leaderboard.includes("dayObj.w") && leaderboard.includes("dayObj.unk"));
  assert.ok(!rootRules.includes("noteCountedPractice"), "the legacy door keeps its own daily tally");
}

console.log("practice spam count ok");
