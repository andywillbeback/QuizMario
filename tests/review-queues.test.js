"use strict";

const assert = require("assert");
const fs = require("fs");
const path = require("path");
const srs = require("../srs-rules");
const rq = require("../review-queues");

const T0 = 1700000000000;

function dayMs(day, offset) {
  const parts = String(day).split("-").map(Number);
  return new Date(parts[0], parts[1] - 1, parts[2], 8, 0, 0).getTime() + (offset || 0);
}

function word(text) {
  return { word: text, meaning_zh: text + "义" };
}

function keyOf(levelIdx, text) {
  return "zhongkao|" + levelIdx + "::" + String(text).toLowerCase();
}

function groups() {
  return [
    { levelIdx: 0, words: [word("alpha"), word("beta"), word("gamma")] },
    { levelIdx: 1, words: [word("delta"), word("epsilon")] },
    { levelIdx: 2, words: [word("zeta")] },
  ];
}

function due(cards, now) {
  return rq.collectDue({
    groups: groups(),
    unlockedLevel: 2,
    cards: cards,
    now: now,
    cardKey: keyOf,
    isNewCard: srs.isNewCard,
    isDue: srs.isDue,
  });
}

assert.strictEqual(rq.continueTarget(0), "latest");
assert.strictEqual(rq.continueTarget(1), "latest");
assert.strictEqual(rq.continueTarget(8), "latest");
assert.strictEqual(rq.isOpenedGroup(0, 1), true);
assert.strictEqual(rq.isOpenedGroup(1, 1), false);
assert.strictEqual(rq.isOpenedGroup(1, 2), true);
assert.strictEqual(rq.WRONG_BOOK_GRADUATE, 2);

{
  const cards = {};
  const alpha = srs.defaultCardProg();
  srs.schedule(alpha, 1, T0);
  srs.schedule(alpha, 1, T0 + 1000);
  alpha.due = T0 - 5000;
  cards[keyOf(0, "alpha")] = alpha;

  const delta = srs.defaultCardProg();
  srs.schedule(delta, 1, T0);
  srs.schedule(delta, 1, T0 + 1000);
  delta.due = T0 - 1000;
  cards[keyOf(1, "delta")] = delta;

  const beta = srs.defaultCardProg();
  cards[keyOf(0, "beta")] = beta;

  const gamma = srs.defaultCardProg();
  srs.schedule(gamma, 1, T0);
  srs.schedule(gamma, 1, T0 + 1000);
  gamma.due = T0 + srs.DAY_MS;
  cards[keyOf(0, "gamma")] = gamma;

  const zeta = srs.defaultCardProg();
  srs.schedule(zeta, 1, T0);
  srs.schedule(zeta, 1, T0 + 1000);
  zeta.due = T0 - 9000;
  cards[keyOf(2, "zeta")] = zeta;

  const learning = srs.defaultCardProg();
  srs.schedule(learning, 0, T0 - srs.LEARN_MS);
  cards[keyOf(1, "epsilon")] = learning;

  const rows = due(cards, T0);
  assert.deepStrictEqual(rows.map((row) => row.word.word), ["alpha", "delta", "epsilon"]);
  assert.ok(rows.every((row) => row.levelIdx < 2), "locked group stays out of 今日到期");
  assert.ok(!rows.some((row) => row.word.word === "beta"), "pure new cards stay out");
  assert.ok(!rows.some((row) => row.word.word === "gamma"), "future reviews stay out");
  assert.ok(rows.some((row) => row.levelIdx === 0) && rows.some((row) => row.levelIdx === 1),
    "due cards from different opened groups share one queue");
}

{
  const book = {};
  const entry = {
    lemmaKey: rq.lemmaKey("zhongkao", "Alpha"),
    lemma: "Alpha",
    track: "zhongkao",
    levelIdx: 0,
    cardKey: keyOf(0, "alpha"),
    now: T0,
  };
  const first = rq.touchWrongBook(book, entry, { wrong: 1 }, "miss");
  assert.strictEqual(first.entered, true);
  assert.strictEqual(book[entry.lemmaKey].active, true);
  assert.strictEqual(book[entry.lemmaKey].streak, 0);
  assert.strictEqual(rq.lemmaKey("zhongkao", " alpha "), entry.lemmaKey);

  // Q3: same-day consecutive corrects → session_clear only, not graduate.
  let step = rq.noteWrongBookCorrect(book, entry.lemmaKey, 1, { now: T0 + 1000 });
  assert.strictEqual(step.graduated, false);
  assert.strictEqual(step.sessionCleared, false);
  assert.strictEqual(step.streak, 1);
  step = rq.noteWrongBookCorrect(book, entry.lemmaKey, 1, { now: T0 + 2000 });
  assert.strictEqual(step.graduated, false, "same-session streak must not graduate");
  assert.strictEqual(step.sessionCleared, true);
  assert.strictEqual(book[entry.lemmaKey].active, true, "session_clear keeps the lemma in the book");
  assert.strictEqual(book[entry.lemmaKey].sessionCleared, true);
  assert.strictEqual(rq.activeWrongEntries(book, "zhongkao").length, 1);

  // Delayed correct on a later calendar day → graduate.
  const day2 = T0 + rq.DAY_MS;
  step = rq.noteWrongBookCorrect(book, entry.lemmaKey, 1, { now: day2 });
  assert.strictEqual(step.graduated, true);
  assert.strictEqual(book[entry.lemmaKey].active, false);
  assert.strictEqual(book[entry.lemmaKey].wrongAtGrad, 1);
  assert.strictEqual(rq.activeWrongEntries(book, "zhongkao").length, 0);

  assert.strictEqual(rq.scanCumulative(book, [{ ...entry, prog: { wrong: 1 } }]), 0);
  assert.strictEqual(book[entry.lemmaKey].active, false, "same wrong count must not undo graduation");

  const again = rq.touchWrongBook(book, { ...entry, now: day2 + 50 }, { wrong: 2 }, "miss");
  assert.strictEqual(again.entered, true);
  assert.strictEqual(book[entry.lemmaKey].active, true);
  assert.strictEqual(book[entry.lemmaKey].streak, 0);
  assert.strictEqual(book[entry.lemmaKey].sessionCleared, false);
  assert.strictEqual(book[entry.lemmaKey].lastCorrectAt, 0);
}

{
  // One correct today + one correct tomorrow also graduates (actual interval).
  const book = {};
  const entry = {
    lemmaKey: rq.lemmaKey("zhongkao", "Beta"),
    lemma: "Beta",
    track: "zhongkao",
    levelIdx: 0,
    cardKey: keyOf(0, "beta"),
    now: T0,
  };
  rq.touchWrongBook(book, entry, { wrong: 1 }, "miss");
  const once = rq.noteWrongBookCorrect(book, entry.lemmaKey, 1, { now: T0 + 500 });
  assert.strictEqual(once.graduated, false);
  assert.strictEqual(once.sessionCleared, false);
  const later = rq.noteWrongBookCorrect(book, entry.lemmaKey, 1, { now: T0 + rq.DAY_MS });
  assert.strictEqual(later.graduated, true, "cross-day correct after one prior correct graduates");
  assert.strictEqual(book[entry.lemmaKey].active, false);
}

{
  const book = {};
  const entry = {
    lemmaKey: rq.lemmaKey("zhongkao", "ability"),
    lemma: "ability",
    track: "zhongkao",
    levelIdx: 0,
    cardKey: "zhongkao|0::ability",
    sense_id: "ability.n.能力",
    gloss_zh: "能力",
    pos: "n.",
    now: T0,
  };
  const first = rq.touchWrongBook(book, entry, { wrong: 1 }, "miss");
  assert.strictEqual(first.entered, true);
  assert.strictEqual(book[entry.lemmaKey].sense_id, "ability.n.能力");
  assert.strictEqual(book[entry.lemmaKey].gloss_zh, "能力");
  assert.strictEqual(book[entry.lemmaKey].pos, "n.");
  assert.strictEqual(book[entry.lemmaKey].alsDeepDone, false, "entering 错词本 opens deep-train debt");
  rq.noteWrongBookCorrect(book, entry.lemmaKey, 1, { now: T0 + 100 });
  rq.noteWrongBookCorrect(book, entry.lemmaKey, 1, { now: T0 + 200 });
  assert.strictEqual(book[entry.lemmaKey].active, true, "same-day clear is not graduation");
  assert.strictEqual(book[entry.lemmaKey].sessionCleared, true);
  const graduated = rq.noteWrongBookCorrect(book, entry.lemmaKey, 1, { now: T0 + rq.DAY_MS });
  assert.strictEqual(graduated.graduated, true);
  assert.strictEqual(book[entry.lemmaKey].alsDeepDone, false, "recognition graduation is not an ALS deep pass");
  book[entry.lemmaKey].alsDeepDone = true;
  const back = rq.touchWrongBook(book, { ...entry, now: T0 + 80 }, { wrong: 3 }, "miss");
  assert.strictEqual(back.entered, true);
  assert.strictEqual(book[entry.lemmaKey].alsDeepDone, false, "a new miss owes deep practice again");
  book[entry.lemmaKey].alsDeepDone = true;
  assert.strictEqual(rq.scanCumulative(book, [{ ...entry, prog: { wrong: 4 } }]), 0);
  assert.strictEqual(book[entry.lemmaKey].alsDeepDone, true, "an already-active row keeps a finished deep train");
}

{
  const book = {};
  const once = {
    lemmaKey: "zhongkao::once",
    lemma: "once",
    track: "zhongkao",
    levelIdx: 0,
    cardKey: "zhongkao|0::once",
    prog: { wrong: 1 },
  };
  const twice = {
    lemmaKey: "zhongkao::twice",
    lemma: "twice",
    track: "zhongkao",
    levelIdx: 1,
    cardKey: "zhongkao|1::twice",
    prog: { wrong: 2 },
  };
  assert.strictEqual(rq.scanCumulative(book, [once, twice]), 1);
  assert.ok(!book[once.lemmaKey], "one miss is not enough for the cumulative rule");
  assert.strictEqual(book[twice.lemmaKey].active, true);
  assert.strictEqual(rq.activeWrongEntries(book, "gaokao").length, 0, "错词本 practice stays on the current track");
  const listed = rq.activeWrongEntries(book, "zhongkao");
  assert.strictEqual(listed.length, 1);
  assert.strictEqual(listed[0].lemma, "twice");
}

{
  const due = [
    { key: "a", word: "alpha", dueAt: 1 },
    { key: "b", word: "beta", dueAt: 2 },
  ];
  const wrong = [
    { key: "b", word: "beta", priority: 9 },
    { key: "c", word: "gamma", priority: 2 },
    { cardKey: "c", word: "gamma-again" },
  ];
  const merged = rq.mergePracticeQueue(due, wrong);
  assert.deepStrictEqual(merged.map((row) => row.key || row.cardKey), ["a", "b", "c"]);
  assert.strictEqual(merged[0].fromDue, true);
  assert.strictEqual(merged[0].fromWrong, false);
  assert.strictEqual(merged[1].fromDue, true);
  assert.strictEqual(merged[1].fromWrong, true, "a card in both lists stays once, in the due slot");
  assert.strictEqual(merged[1].word, "beta");
  assert.strictEqual(merged[2].fromDue, false);
  assert.strictEqual(merged[2].fromWrong, true);
  assert.strictEqual(due[1].fromWrong, undefined, "merge does not tag the caller's due row");
  assert.strictEqual(rq.combinedCount(due, wrong), 3);
  assert.strictEqual(rq.combinedCount([{ key: "a" }], [{ key: "a" }]), 1);
  assert.deepStrictEqual(rq.mergePracticeQueue([], [{ key: "only" }]).map((row) => row.key), ["only"]);
  assert.deepStrictEqual(rq.mergePracticeQueue(null, null), []);
}

{
  const day = "2026-10-21";
  const next = "2026-10-22";
  assert.strictEqual(rq.shouldShowSoftGate({ signedIn: true, onHome: true, count: 3, day: day, record: null }), true);
  assert.strictEqual(rq.shouldShowSoftGate({ signedIn: true, onHome: false, count: 3, day: day, record: null }), false,
    "the exam picker is not the student home");
  assert.strictEqual(rq.shouldShowSoftGate({ signedIn: true, count: 3, day: day, record: null }), false,
    "omitting onHome must not cover 中考/高考");
  assert.strictEqual(rq.shouldShowSoftGate({ signedIn: false, onHome: true, count: 3, day: day, record: null }), false);
  assert.strictEqual(rq.shouldShowSoftGate({ signedIn: true, onHome: true, count: 0, day: day, record: null }), false);
  assert.strictEqual(rq.homePrimacy({ count: 0, day: day, record: null }), "hidden");
  assert.strictEqual(rq.homePrimacy({ count: 3, day: day, record: null }), "primary");

  const yesterday = { day: "2026-10-20", started: true, dismissed: true };
  assert.strictEqual(rq.shouldShowSoftGate({ signedIn: true, onHome: true, count: 2, day: day, record: yesterday }), true,
    "a previous day does not suppress today's gate");
  assert.strictEqual(rq.homePrimacy({ count: 2, day: day, record: yesterday }), "primary");

  const dismissed = rq.markDailyGate(null, day, "dismiss");
  assert.deepStrictEqual(dismissed, { day: day, started: false, dismissed: true });
  assert.strictEqual(rq.shouldShowSoftGate({ signedIn: true, onHome: true, count: 5, day: day, record: dismissed }), false,
    "稍后 suppresses the gate for the rest of the day");
  assert.strictEqual(rq.homePrimacy({ count: 5, day: day, record: dismissed }), "primary",
    "稍后 does not demote 今日必练");
  assert.strictEqual(yesterday.started, true, "marking today does not rewrite yesterday");

  const started = rq.markDailyGate(dismissed, day, "start");
  assert.strictEqual(started.started, true);
  assert.strictEqual(started.dismissed, true);
  assert.strictEqual(rq.shouldShowSoftGate({ signedIn: true, onHome: true, count: 5, day: day, record: started }), false);
  assert.strictEqual(rq.homePrimacy({ count: 5, day: day, record: started }), "secondary");
  assert.strictEqual(rq.shouldShowSoftGate({ signedIn: true, onHome: true, count: 5, day: next, record: started }), true,
    "the next calendar day asks again");
  assert.strictEqual(rq.homePrimacy({ count: 5, day: next, record: started }), "primary");
  assert.strictEqual(rq.homePrimacy({ count: 0, day: next, record: started }), "hidden");
}

const root = path.join(__dirname, "..");
const game = fs.readFileSync(path.join(root, "game.js"), "utf8");
const index = fs.readFileSync(path.join(root, "index.html"), "utf8");
assert.ok(index.includes('id="btn-must-practice"'));
assert.ok(index.includes("今日必练"));
assert.ok(index.includes('id="must-gate"'));
assert.ok(index.includes('id="btn-must-start"') && index.includes(">开始</button>"));
assert.ok(index.includes('id="btn-must-later"') && index.includes(">稍后</button>"));
assert.ok(!index.includes('id="btn-due-today"'));
assert.ok(!index.includes('id="btn-wrong-book"'));
assert.ok(index.includes('src="review-queues.js"'));
assert.ok(game.includes("rememberMiss"));
assert.ok(game.includes("noteWrongBookCorrect"));
assert.ok(game.includes("mergePracticeQueue"));
assert.ok(game.includes("shouldShowSoftGate"));
assert.ok(game.includes("onHome: studentHomeActive()"), "soft gate is tied to the student home");
assert.ok(game.includes("homePrimacy"));
assert.ok(game.includes('startQueueSession("must"'));
assert.ok(!game.includes("继续闯关会先练今日到期"));
assert.ok(!game.includes("btn-rate-again"));
assert.ok(game.includes("今天没有到期或错词"));
assert.ok(game.includes("错词本毕业"));
assert.ok(game.includes("同轮连对≠长期掌握") || game.includes("同轮连对只算当轮清掉"),
  "Q3 copy must say same-session streak is not long-term mastery");
assert.ok(game.includes("隔天"), "Q3 copy must mention delayed / next-day check");

console.log("review-queues ok");

// ALS nominations fill remaining slots and never duplicate a due or wrong card.
{
  const rq = require('../grok/review-queues');
  const queue = rq.mergePracticeQueue([{ key: 'due' }], [{ key: 'wrong' }, { key: 'due' }], [
    { key: 'due', alsReviewAt: 10, alsReviewEventId: 'same-as-due' },
    { key: 'lexical', alsReviewAt: 30, alsReviewEventId: 'newer' },
    { key: 'lexical', alsReviewAt: 20, alsReviewEventId: 'older' },
  ]);
  assert.deepStrictEqual(queue.map(item => item.key), ['due', 'wrong', 'lexical']);
  assert.ok(queue[0].fromDue && queue[0].fromWrong && queue[0].fromAls);
  assert.strictEqual(queue[2].alsReviewAt, 30);
  assert.strictEqual(queue[0].alsReviewEventId, 'same-as-due');
  assert.strictEqual(queue[2].alsReviewEventId, 'newer');
  assert.strictEqual(rq.needsMustStreak(queue[0]), true);
  assert.strictEqual(rq.needsMustStreak(queue[1]), true);
  assert.strictEqual(rq.needsMustStreak(queue[2]), false);
  const at = '2026-11-25T00:00:00Z';
  const original = { user_id: 'owner', learner_id: 'owner', created_at: at, headword: 'take part in',
    payload: { attempt_id: 'one', revision: 0, lexical_review: true, status: 'verified', passed: false,
      stage: 'Rebuild', track: 'gaokao', review_gloss_zh: '参加', sense_id: 'take part in' } };
  const correction = { ...original, payload: { ...original.payload, revision: 1, lexical_review: false } };
  assert.deepStrictEqual(rq.alsReviewNominations([original, correction], 'owner'), []);
  assert.deepStrictEqual(rq.alsReviewNominations([original], 'other'), []);
  assert.deepStrictEqual(rq.alsReviewNominations([original], 'owner'), [original]);
  const recognition = { ...original, payload: { ...original.payload, stage: 'Recognize', vocab_error_type: 'vocab_sense' } };
  const repair = { ...original, payload: { ...original.payload, stage: 'Repair', vocab_error_type: 'vocab_form' } };
  const wrongKind = { ...recognition, payload: { ...recognition.payload, vocab_error_type: 'vocab_form' } };
  const grammarOnly = { ...repair, payload: { ...repair.payload, vocab_error_type: undefined } };
  assert.deepStrictEqual(rq.alsReviewNominations([recognition], 'owner'), [recognition]);
  assert.deepStrictEqual(rq.alsReviewNominations([repair], 'owner'), [repair]);
  assert.deepStrictEqual(rq.alsReviewNominations([wrongKind], 'owner'), []);
  assert.deepStrictEqual(rq.alsReviewNominations([grammarOnly], 'owner'), []);
  const card = { track: 'gaokao', key: 'gaokao|0::take part in', word: 'take part in',
    sense: 'take part in', meaning_zh: '参加' };
  assert.ok(rq.alsReviewMatches(original, card));
  assert.ok(!rq.alsReviewMatches(original, { ...card, track: 'ielts' }));
  assert.ok(!rq.alsReviewMatches(original, { ...card, meaning_zh: '分担' }));
  assert.ok(!rq.alsReviewMatches(original, { ...card, word: 'take' }));
}

{
  const rq = require("../grok/review-queues");
  const notebook = require("../grok/word-notebook");
  assert.strictEqual(rq.WRONG_BOOK_GRADUATE, 2);
  assert.strictEqual(rq.missTone(0), "");
  assert.strictEqual(rq.missTone(1), notebook.missBand(1).tone);
  assert.strictEqual(rq.missTone(2), notebook.missBand(2).tone);
  assert.strictEqual(rq.missTone(3), notebook.missBand(3).tone);
  assert.strictEqual(rq.missTone(9), notebook.missBand(9).tone);

  const book = {};
  const entry = {
    lemmaKey: "zhongkao::alpha",
    lemma: "alpha",
    track: "zhongkao",
    levelIdx: 0,
    cardKey: "zhongkao|0::alpha",
    gloss_zh: "阿尔法",
    note: "保留",
    now: T0,
  };
  const entered = rq.touchWrongBook(book, entry, { wrong: 4 }, "miss");
  assert.strictEqual(entered.entered, true);
  book[entry.lemmaKey].gloss_zh = "阿尔法";
  book[entry.lemmaKey].note = "保留";
  const day = "2026-11-27";
  let step = rq.noteWrongBookCorrect(book, entry.lemmaKey, 4, { day: day });
  assert.strictEqual(step.graduated, false);
  assert.strictEqual(step.streak, 1);
  assert.strictEqual(book[entry.lemmaKey].active, true);
  step = rq.noteWrongBookCorrect(book, entry.lemmaKey, 4, { day: day });
  assert.strictEqual(step.graduated, true);
  assert.strictEqual(step.watching, true);
  assert.strictEqual(book[entry.lemmaKey].active, false);
  assert.strictEqual(book[entry.lemmaKey].watching, true);
  assert.strictEqual(book[entry.lemmaKey].watchedDay, day);
  assert.strictEqual(book[entry.lemmaKey].lemma, "alpha");
  assert.strictEqual(book[entry.lemmaKey].gloss_zh, "阿尔法");
  assert.strictEqual(book[entry.lemmaKey].note, "保留", "two correct answers keep the notebook row");
  assert.strictEqual(rq.activeWrongEntries(book, "zhongkao").length, 0);

  const due = [{ key: "zhongkao|0::alpha", word: "alpha", dueAt: T0 }];
  const today = rq.buildMustQueue(due, [book[entry.lemmaKey]], [], {
    day: day,
    book: book,
    missCount: function () { return 4; },
  });
  assert.deepStrictEqual(today, [], "待观察 stays out of 今日必练 the same day, even when SM-2 is due");
  const tomorrow = rq.buildMustQueue(due, [book[entry.lemmaKey]], [], {
    day: "2026-11-28",
    book: book,
    missCount: function () { return 4; },
  });
  assert.strictEqual(tomorrow.length, 1, "a later day can take the normal due card");
  assert.strictEqual(tomorrow[0].fromDue, true);
  assert.strictEqual(tomorrow[0].fromWrong, false, "the kept row is not wrong-book intake while inactive");

  const again = rq.touchWrongBook(book, Object.assign({}, entry, { now: T0 + 100 }), { wrong: 5 }, "miss");
  assert.strictEqual(again.entered, true);
  assert.strictEqual(book[entry.lemmaKey].active, true);
  assert.strictEqual(book[entry.lemmaKey].watching, false);
  assert.strictEqual(book[entry.lemmaKey].streak, 0);
  assert.strictEqual(book[entry.lemmaKey].note, "保留");
  const back = rq.buildMustQueue([], [book[entry.lemmaKey]], [], {
    day: day,
    book: book,
    missCount: function () { return 5; },
  });
  assert.strictEqual(back.length, 1);
  assert.strictEqual(back[0].fromWrong, true, "a later miss re-enters 今日必练");

  const green = { lemmaKey: "g", cardKey: "g", active: true, lemma: "green" };
  const yellow = { lemmaKey: "y", cardKey: "y", active: true, lemma: "yellow" };
  const red = { lemmaKey: "r", cardKey: "r", active: true, lemma: "be close to" };
  const plain = { lemmaKey: "n", cardKey: "n", active: true, lemma: "plain" };
  const intakeBook = { g: green, y: yellow, r: red, n: plain };
  function intakeCount(item) {
    const id = item.key || item.cardKey;
    if (id === "g" || id === "als-green" || id === "green-due") return 1;
    if (id === "y") return 2;
    if (id === "r") return 4;
    return 0;
  }
  const queued = rq.buildMustQueue(
    [{ key: "due0", word: "plain-due" }, { key: "green-due", word: "once" }],
    [green, yellow, red, plain],
    [{ key: "als-green", alsReviewAt: 1 }, { key: "als-ok", alsReviewAt: 2 }],
    { day: day, book: intakeBook, missCount: intakeCount }
  );
  assert.deepStrictEqual(queued.map(function (item) { return item.key || item.cardKey; }), ["r", "y", "due0", "als-ok"]);
  const plainDue = queued.filter(function (item) { return item.key === "due0"; })[0];
  assert.strictEqual(plainDue.fromDue, true);
  assert.strictEqual(plainDue.fromWrong, false, "an uncolored due card stays on the due path");
  assert.ok(!queued.some(function (item) { return (item.key || item.cardKey) === "g"; }), "green is not added from the wrong book");
  assert.ok(!queued.some(function (item) { return item.key === "green-due"; }), "a green due card does not enter 今日必练");
  assert.ok(queued.some(function (item) { return item.cardKey === "r" && item.lemma === "be close to"; }));

  const srsBefore = { reps: 1, due: T0, wrong: 0, interval: 0 };
  const srsCard = Object.assign({}, srsBefore);
  let hold = {};
  let stepHold = rq.noteMustDayCorrect(hold, "zhongkao|0::plain", day);
  hold = stepHold.hold;
  assert.strictEqual(stepHold.held, true);
  assert.strictEqual(stepHold.streak, 1);
  assert.deepStrictEqual(srsCard, srsBefore, "the day hold does not rewrite SRS history");
  assert.strictEqual(Object.keys(book).indexOf("zhongkao|0::plain"), -1, "a due-only hold is not a 错词本 row");
  const dueOnly = [{ key: "zhongkao|0::plain", word: "plain", dueAt: T0 }];
  const heldToday = rq.buildMustQueue(dueOnly, [], [], { day: day, hold: hold, missCount: function () { return 0; } });
  assert.deepStrictEqual(heldToday, [], "one correct keeps a due-only card out for the rest of the day under FSRS-5");
  const stillHeld = rq.noteMustDayMiss(hold, "zhongkao|0::plain", day);
  assert.strictEqual(stillHeld.held, true);
  const afterMiss = rq.buildMustQueue(dueOnly, [], [], { day: day, hold: stillHeld.hold, missCount: function () { return 0; } });
  assert.deepStrictEqual(afterMiss, [], "a same-day miss does not bring a held due-only card back");
  const reloaded = rq.normalizeMustDayHold(JSON.parse(JSON.stringify(stillHeld.hold)));
  const afterReload = rq.buildMustQueue(dueOnly, [], [], { day: day, hold: reloaded, missCount: function () { return 0; } });
  assert.deepStrictEqual(afterReload, [], "reloading the same day keeps the hold");
  const later = rq.buildMustQueue(dueOnly, [], [], { day: "2026-11-28", hold: reloaded, missCount: function () { return 0; } });
  assert.strictEqual(later.length, 1);
  assert.strictEqual(later[0].fromDue, true, "the next day can take the normal due card");
  const grokGame = fs.readFileSync(path.join(root, "grok/game.js"), "utf8");
  assert.ok(grokGame.includes("normalizeMustDayHold(data.mustDayHold)"));
  assert.ok(grokGame.includes("noteMustDayCorrect(save.mustDayHold"));
  assert.ok(grokGame.includes("noteMustDayMiss(save.mustDayHold"));
  assert.ok(grokGame.includes("hold: save.mustDayHold"));
  assert.ok(grokGame.includes("continuing: continuingMustItems(day)"));
  assert.ok(grokGame.includes("mustProgressHtml()"));
}

{
  const rq = require("../grok/review-queues");
  const srs = require("../grok/srs-rules");
  const day = "2026-11-27";
  const advice = "zhongkao|0::advice";
  const prog = srs.defaultCardProg();
  srs.schedule(prog, 1, T0);
  assert.strictEqual(prog.due, T0 + srs.LEARN_MS, "first Good still uses the 10-minute step");
  let hold = rq.noteMustDayCorrect({}, advice, day).hold;
  assert.strictEqual(hold[advice].streak, 1);
  assert.strictEqual(hold[advice].held, true, "under FSRS-5 DUE_PASS_GRADUATE=1, 1 correct holds due card for the day");
  const left = rq.buildMustQueue([], [], [], {
    day: day,
    hold: hold,
    continuing: [{ key: advice, word: "advice" }],
    missCount: function () { return 0; },
  });
  assert.deepStrictEqual(left, [], "the first correct removes a white due card for the day");
  assert.deepStrictEqual(prog.wrong, 0, "the hold does not rewrite the miss count");

  const greenHold = rq.noteMustDayCorrect({}, "green-due", day).hold;
  const greenStay = rq.buildMustQueue([], [], [], {
    day: day,
    hold: greenHold,
    continuing: [{ key: "green-due", word: "once" }],
    missCount: function () { return 1; },
  });
  assert.deepStrictEqual(greenStay, [], "green stays out");
}

{
  const rq = require("../grok/review-queues");
  const day = "2026-11-28";
  const redWord = { lemmaKey: "rw", cardKey: "red-word", active: true, lemma: "apple" };
  const redPhrase = { lemmaKey: "rp", cardKey: "red-phrase", active: true, lemma: "be close to" };
  const yellowWord = { lemmaKey: "yw", cardKey: "yellow-word", active: true, lemma: "beta" };
  const yellowPhrase = { lemmaKey: "yp", cardKey: "yellow-phrase", active: true, lemma: "take part in" };
  const greenWord = { lemmaKey: "gw", cardKey: "green-word", active: true, lemma: "green" };
  const greenPhrase = { lemmaKey: "gp", cardKey: "green-phrase", active: true, lemma: "a lot of" };
  const book = {
    rw: redWord, rp: redPhrase, yw: yellowWord, yp: yellowPhrase, gw: greenWord, gp: greenPhrase,
  };
  function misses(item) {
    const id = item.key || item.cardKey;
    if (id === "red-word" || id === "red-phrase") return 4;
    if (id === "yellow-word" || id === "yellow-phrase") return 2;
    if (id === "green-word" || id === "green-phrase" || id === "green-due") return 1;
    return 0;
  }
  const hold = rq.noteMustDayCorrect({}, "cont-word", day).hold;
  const queued = rq.buildMustQueue(
    [
      { key: "yellow-word", word: "beta", dueAt: 1 },
      { key: "due-plain", word: "plain", dueAt: 2 },
      { key: "red-word", word: "apple", dueAt: 3 },
      { key: "green-due", word: "once", dueAt: 4 },
    ],
    [yellowPhrase, greenWord, redPhrase, greenPhrase, redWord, yellowWord],
    [{ key: "als-tip", word: "als", alsReviewAt: 8 }, { key: "red-word", alsReviewAt: 9 }],
    {
      day: day,
      book: book,
      hold: hold,
      continuing: [{ key: "cont-word", word: "advice" }],
      missCount: misses,
    }
  );
  assert.deepStrictEqual(queued.map(function (item) { return item.key || item.cardKey; }), [
    "red-word", "red-phrase", "yellow-word", "yellow-phrase", "due-plain", "als-tip",
  ], "red words and collocations, then yellow, then due and ALS; held cont-word stays out");
  assert.strictEqual(queued.filter(function (item) { return item.key === "red-word"; }).length, 1,
    "the same card is listed once");
  assert.strictEqual(queued[0].fromDue, true);
  assert.strictEqual(queued[0].fromWrong, true);
  assert.strictEqual(queued[0].fromAls, true);
  assert.strictEqual(queued[1].lemma, "be close to");
  assert.strictEqual(queued[2].word, "beta");
  assert.strictEqual(queued[3].lemma, "take part in");
  assert.ok(!queued.some(function (item) {
    const id = item.key || item.cardKey;
    return id === "green-word" || id === "green-phrase" || id === "green-due";
  }), "green words and collocations stay out");
}

{
  const rq = require("../grok/review-queues");
  const srs = require("../grok/srs-rules");
  const core = require("../grok/sync-core");
  const day = "2026-11-28";
  const next = "2026-11-29";
  const due = [{ key: "due-later", word: "due", dueAt: 1 }];
  const als = [{ key: "als-later", alsReviewAt: 9 }];
  const yellow = { lemmaKey: "y", cardKey: "y", active: true, lemma: "yellow", note: "保留" };
  const book = { y: yellow };
  function count(item) {
    return (item.key || item.cardKey) === "y" ? 2 : 0;
  }
  function queue(record, on) {
    return rq.buildMustQueue(due, [yellow], als, {
      day: on,
      book: book,
      record: record,
      missCount: count,
    });
  }
  function ids(rows) {
    return rows.map(function (item) { return item.key || item.cardKey; });
  }

  const morning = rq.freshDailyGate(null, day);
  assert.ok(!morning.cleared, "morning-empty is not a clear");
  assert.deepStrictEqual(ids(queue(morning, day)), ["y", "due-later", "als-later"],
    "an empty morning still takes yellow, then uncolored due, then ALS");
  assert.strictEqual(rq.homePrimacy({ count: 3, day: day, record: morning }), "primary");
  assert.strictEqual(rq.shouldShowSoftGate({ signedIn: true, count: 3, day: day, record: morning }), true);

  const started = rq.markDailyGate(null, day, "start");
  const dismissed = rq.markDailyGate(started, day, "dismiss");
  assert.ok(!started.cleared && !dismissed.cleared, "start and 稍后 do not clear the day");
  assert.deepStrictEqual(ids(queue(dismissed, day)), ["y", "due-later", "als-later"],
    "never having cleared still lets later items enter");

  const leftover = rq.noteMustRoundEnd(dismissed, day, 2, dayMs(day));
  assert.strictEqual(leftover.cleared, false, "leftover round is not a clear");
  assert.ok(!leftover.record.cleared);
  assert.ok(!leftover.record.clearedAt, "a leftover round does not start observation");
  assert.strictEqual(leftover.record.started, true);
  assert.strictEqual(leftover.record.dismissed, true);
  assert.ok(!dismissed.cleared, "a leftover round does not rewrite the stored row");
  assert.deepStrictEqual(ids(queue(leftover.record, day)), ["y", "due-later", "als-later"],
    "items left after a round stay available the same day");
  assert.strictEqual(rq.noteMustRoundEnd(leftover.record, day).cleared, false,
    "a missing remainder is not a clear");

  const hold = rq.noteMustDayCorrect({}, "cont-key", day).hold;
  const continuing = [{ key: "cont-key", word: "cont" }];
  assert.strictEqual(rq.buildMustQueue([], [], [], {
    day: day,
    record: leftover.record,
    hold: hold,
    continuing: continuing,
    missCount: function () { return 0; },
  }).length, 0, "a 1/1 due card is held for the day under FSRS-5");

  const clearAt = dayMs(day, 1000);
  const done = rq.noteMustRoundEnd(leftover.record, day, 0, clearAt);
  assert.strictEqual(done.cleared, true, "an empty round is 今日必练清空了");
  assert.strictEqual(done.record.cleared, true);
  assert.strictEqual(done.record.clearedAt, clearAt);
  assert.strictEqual(done.record.day, day);
  assert.strictEqual(done.record.started, true, "the clear keeps the rest of today's gate");
  assert.ok(!leftover.record.cleared, "locking the day copies the row");
  yellow.practiceMissAt = clearAt;
  assert.deepStrictEqual(queue(done.record, day), [], "after a clear, due, older wrong-book, and ALS stay out");
  assert.deepStrictEqual(rq.buildMustQueue([], [], [], {
    day: day,
    record: done.record,
    hold: hold,
    continuing: continuing,
    missCount: function () { return 0; },
  }), [], "after a clear, a same-day continuing streak stays out");
  assert.strictEqual(rq.homePrimacy({ count: 0, day: day, record: done.record }), "hidden");
  assert.strictEqual(rq.shouldShowSoftGate({ signedIn: true, count: 3, day: day, record: done.record }), false,
    "the soft gate stays hidden for the rest of the cleared day");
  assert.strictEqual(rq.markDailyGate(done.record, day, "start").cleared, true,
    "another start the same day does not lift the clear");

  const reloaded = JSON.parse(JSON.stringify(done.record));
  assert.deepStrictEqual(queue(reloaded, day), [], "a refresh keeps today's clear");

  const laterEntry = {
    lemmaKey: "zhongkao::later",
    lemma: "later",
    track: "zhongkao",
    levelIdx: 0,
    cardKey: "later-miss",
    note: "保留",
    now: clearAt + 5000,
  };
  const noted = rq.touchWrongBook(book, laterEntry, { wrong: 4 }, "miss");
  assert.strictEqual(noted.entered, true, "a miss after the clear still enters 错词本");
  assert.ok(book[laterEntry.lemmaKey].practiceMissAt > clearAt);
  book[laterEntry.lemmaKey].note = "保留";
  const scanEntry = {
    lemmaKey: "zhongkao::scanned",
    lemma: "scanned",
    track: "zhongkao",
    levelIdx: 0,
    cardKey: "scanned",
    now: clearAt + 6000,
  };
  const scanned = rq.touchWrongBook(book, scanEntry, { wrong: 4 }, "scan");
  assert.strictEqual(scanned.entered, true, "a scan can still open a wrong-book row");
  assert.ok(!book[scanEntry.lemmaKey].practiceMissAt, "a scan is not a new miss");
  const prog = srs.defaultCardProg();
  srs.schedule(prog, 0, T0);
  const before = JSON.parse(JSON.stringify(prog));
  function afterClear(on, record) {
    return rq.buildMustQueue(
      due.concat([{ key: "later-miss", word: "later", dueAt: prog.due }, { key: "scanned", word: "scanned", dueAt: prog.due }]),
      [yellow, book[laterEntry.lemmaKey], book[scanEntry.lemmaKey]],
      als.concat([{ key: "als-after", alsReviewAt: 4 }]),
      { day: on, book: book, record: record, missCount: function (item) {
        const id = item.key || item.cardKey;
        if (id === "y" || id === "later-miss" || id === "scanned") return 4;
        return 0;
      } }
    );
  }
  const sameDay = afterClear(day, reloaded);
  assert.deepStrictEqual(ids(sameDay), ["later-miss"],
    "the same day, only the new miss comes back; due, older book rows, and ALS stay out");
  assert.strictEqual(sameDay[0].fromWrong, true);
  assert.strictEqual(book[laterEntry.lemmaKey].active, true);
  assert.strictEqual(book[laterEntry.lemmaKey].note, "保留", "the clear keeps the wrong-book row");
  assert.strictEqual(book[scanEntry.lemmaKey].active, true, "the scanned row stays in the book");
  assert.deepStrictEqual(prog, before, "the clear lock does not rewrite SRS");
  assert.strictEqual(rq.homePrimacy({ count: sameDay.length, day: day, record: reloaded }), "secondary",
    "a same-day miss is reachable from home without reopening the soft gate");
  assert.strictEqual(rq.shouldShowSoftGate({ signedIn: true, count: sameDay.length, day: day, record: reloaded }), false);

  const tomorrow = afterClear(next, reloaded);
  assert.deepStrictEqual(ids(tomorrow), ["later-miss", "scanned", "y", "due-later", "als-later", "als-after"],
    "the next day returns due cards, older wrong-book rows, ALS nominations, and the later miss");
  assert.strictEqual(rq.homePrimacy({ count: tomorrow.length, day: next, record: reloaded }), "primary");
  assert.strictEqual(rq.shouldShowSoftGate({ signedIn: true, count: tomorrow.length, day: next, record: reloaded }), true);
  const rolled = rq.markDailyGate(reloaded, next, "start");
  assert.ok(!rolled.cleared, "the next day drops the same-day clear flag");
  assert.ok(!rolled.clearedAt, "the next day drops clearedAt so automatic intake can resume");
  assert.ok(!rolled.doneToday, "the next day resets today's completed count");
  assert.strictEqual(rolled.day, next);

  const grokGame = fs.readFileSync(path.join(root, "grok/game.js"), "utf8");
  const normalizeSrc = grokGame.slice(
    grokGame.indexOf("  function normalizeMustPractice"),
    grokGame.indexOf("  function ensureWrongBook")
  );
  const normalize = new Function(normalizeSrc + "\nreturn normalizeMustPractice;")();
  assert.deepStrictEqual(normalize(done.record), {
    day: day, started: true, dismissed: true, cleared: true, clearedAt: clearAt,
  }, "a saved clear reloads onto the same daily record");
  const openRow = normalize({ day: day, started: false, dismissed: false });
  assert.deepStrictEqual(openRow, { day: day, started: false, dismissed: false });
  assert.ok(!Object.prototype.hasOwnProperty.call(openRow, "cleared"),
    "a day that is not cleared does not store cleared:false");

  const startFn = grokGame.slice(
    grokGame.indexOf("async function startMustPractice"),
    grokGame.indexOf("function laterMustPractice")
  );
  assert.ok(!startFn.includes("noteMustRoundEnd"), "opening 今日必练, including an empty queue, is not a clear");
  const finishFn = grokGame.slice(
    grokGame.indexOf("function finishQueueSession"),
    grokGame.indexOf("async function enterExam")
  );
  assert.ok(finishFn.indexOf("const left = mustPracticeItems().length") < finishFn.indexOf("noteMustRoundEnd"));
  assert.ok(finishFn.includes("RQ.noteMustRoundEnd(save.mustPractice, todayKey(), left, Date.now())"));
  assert.ok(finishFn.includes("if (round.cleared)"));
  assert.ok(finishFn.includes("这轮今日必练练完了") && finishFn.includes("今日必练清空了"));
  assert.ok(grokGame.includes("record: save.mustPractice"));

  const base = {
    updatedAt: "2026-11-28T01:00:00.000Z",
    mustPractice: { day: day, started: true, dismissed: false },
    cards: {},
  };
  const clearedSave = {
    updatedAt: "2026-11-28T02:00:00.000Z",
    mustPractice: normalize(done.record),
    cards: {},
  };
  const newerMiss = {
    updatedAt: "2026-11-28T03:00:00.000Z",
    mustPractice: { day: day, started: true, dismissed: false },
    cards: { "zhongkao|0::later": { correct: 0, wrong: 1, unknown: 0, reps: 1 } },
  };
  const fromOther = core.reconcile(base, newerMiss, clearedSave);
  const fromClearer = core.reconcile(base, clearedSave, newerMiss);
  assert.strictEqual(fromOther.mustPractice.cleared, true, "another device's newer save keeps a clear it did not change");
  assert.strictEqual(fromOther.mustPractice.clearedAt, clearAt);
  assert.strictEqual(fromClearer.mustPractice.cleared, true);
  assert.strictEqual(fromClearer.mustPractice.clearedAt, clearAt);
  assert.strictEqual(fromOther.cards["zhongkao|0::later"].wrong, 1, "the other device still keeps the new miss");
  const nextMorning = {
    updatedAt: "2026-11-29T01:00:00.000Z",
    mustPractice: rq.freshDailyGate(normalize(done.record), next),
    cards: {},
  };
  const nextSave = core.reconcile(clearedSave, nextMorning, clearedSave);
  assert.strictEqual(nextSave.mustPractice.day, next);
  assert.ok(!nextSave.mustPractice.cleared, "the next calendar day drops the same-day clear flag");
  assert.ok(!nextSave.mustPractice.clearedAt, "the next calendar day drops clearedAt");
}

{
  const rq = require("../grok/review-queues");
  const core = require("../grok/sync-core");
  const day = "2026-11-28";
  const next = "2026-11-29";
  const open = { day: day, started: true, dismissed: true };
  assert.ok(!rq.markDailyGate(open, day, "start").cleared, "start is not a clear");
  assert.ok(!rq.markDailyGate(open, day, "dismiss").cleared, "dismiss is not a clear");
  const leftover = rq.noteMustRoundEnd(open, day, 2, dayMs(day));
  assert.strictEqual(leftover.cleared, false, "a leftover round is not a clear");
  assert.ok(!leftover.record.clearedAt);

  // The end screen never ran. The last 记住了 still reports an empty rebuilt queue.
  const missedScreen = rq.noteMustRoundEnd(open, day, 0, dayMs(day, 80));
  assert.strictEqual(missedScreen.cleared, true, "an empty must queue writes the clear without the end screen");
  assert.strictEqual(missedScreen.record.cleared, true);
  assert.strictEqual(missedScreen.record.clearedAt, dayMs(day, 80));
  assert.strictEqual(missedScreen.record.started, true);
  assert.strictEqual(missedScreen.record.dismissed, true);

  const oldYellow = { lemmaKey: "y", cardKey: "old-yellow", active: true, lemma: "beta", practiceMissAt: dayMs(day) };
  const due = [{ key: "due-plain", word: "plain", dueAt: 1 }];
  const als = [{ key: "als-tip", alsReviewAt: 3 }];
  function tone(item) {
    const id = item.key || item.cardKey;
    if (id === "old-yellow" || id === "again") return 2;
    if (id === "green-phrase") return 1;
    return 0;
  }
  assert.deepStrictEqual(rq.buildMustQueue(due, [oldYellow], als, {
    day: day, record: missedScreen.record, book: { y: oldYellow }, missCount: tone,
  }), [], "after the missed end screen, due, old yellow, and ALS do not refill");

  const green = { lemmaKey: "g", cardKey: "green-phrase", active: true, lemma: "a lot of", practiceMissAt: dayMs(day, 200) };
  const book = { y: oldYellow, g: green };
  assert.deepStrictEqual(rq.buildMustQueue([], [green], [], {
    day: day, record: missedScreen.record, book: book, missCount: tone,
  }), [], "a first miss stays green and stays out");
  const again = { lemmaKey: "a", cardKey: "again", active: true, lemma: "take part in", practiceMissAt: dayMs(day, 300) };
  book.a = again;
  const returned = rq.buildMustQueue(due, [oldYellow, green, again], als, {
    day: day, record: missedScreen.record, book: book, missCount: tone,
  });
  assert.deepStrictEqual(returned.map(function (item) { return item.cardKey; }), ["again"],
    "a later yellow miss re-enters the same day");

  const rebased = rq.retainMustClear(missedScreen.record, open);
  assert.strictEqual(rebased.cleared, true, "a rebase that omits the new clear puts it back");
  assert.strictEqual(rebased.clearedAt, dayMs(day, 80));
  assert.strictEqual(rebased.dismissed, true);
  const nextDay = rq.retainMustClear(missedScreen.record, { day: next, started: false, dismissed: false });
  assert.ok(!nextDay.cleared, "the next day does not keep the same-day flag");
  assert.ok(!nextDay.clearedAt, "the next day does not keep yesterday's clearedAt");

  const server = {
    updatedAt: "2026-11-28T03:00:00.000Z",
    mustPractice: open,
    cards: { "zhongkao|0::plain": { correct: 1, wrong: 0, unknown: 0, reps: 1 } },
  };
  const answered = {
    updatedAt: "2026-11-28T03:00:01.000Z",
    mustPractice: missedScreen.record,
    cards: server.cards,
  };
  const merged = core.reconcile(server, answered, server);
  assert.strictEqual(merged.mustPractice.cleared, true, "rebasing onto the server keeps the clear just written");
  assert.strictEqual(merged.mustPractice.clearedAt, dayMs(day, 80));

  const grokGame = fs.readFileSync(path.join(root, "grok/game.js"), "utf8");
  const confirm = grokGame.slice(grokGame.indexOf("function confirmCorrect"), grokGame.indexOf("function recordCollocationAnswer"));
  const graded = confirm.slice(confirm.indexOf("schedule(prog"));
  const lockAt = graded.indexOf("RQ.noteMustRoundEnd(save.mustPractice, todayKey(nowMs), leftNow, nowMs)");
  const persistAt = graded.indexOf("persist()");
  const nextAt = graded.indexOf("nextAfterFeedback()");
  assert.ok(lockAt > 0 && lockAt < persistAt && persistAt < nextAt,
    "the clear is saved on the last 记住了, before sync can remount home");
  const refresh = grokGame.slice(grokGame.indexOf("function refreshHomeQueues"), grokGame.indexOf("window.__QM.onSessionReady"));
  assert.ok(!refresh.includes("noteMustRoundEnd"), "an empty home is not a clear");
  const synced = grokGame.slice(grokGame.indexOf("applySyncedSave(data, expectedOwner)"), grokGame.indexOf("touchUpdatedAt()"));
  assert.ok(synced.indexOf("RQ.retainMustClear(save && save.mustPractice, incoming.mustPractice)") < synced.indexOf("save = incoming"),
    "a sync rebase keeps a clear that the incoming snapshot dropped");
  assert.ok(grokGame.includes("RQ.noteMustCompleted(save.mustPractice, todayKey(now), 1)"),
    "a card that leaves 今日必练 increments today's completed count");
}

{
  const rq = require("../grok/review-queues");
  const core = require("../grok/sync-core");
  const merge = require("../grok/sync-merge");
  const day = "2026-12-19";
  const next = "2026-12-26";
  assert.strictEqual(rq.MUST_DAILY_CAP, 40);

  const clearedYesterday = {
    day: day,
    started: true,
    dismissed: true,
    cleared: true,
    clearedAt: dayMs(day),
    doneToday: 40,
  };
  const rolled = rq.freshDailyGate(clearedYesterday, next);
  assert.strictEqual(rolled.day, next);
  assert.ok(!rolled.cleared, "a later calendar day drops cleared");
  assert.ok(!rolled.clearedAt, "a later calendar day drops clearedAt");
  assert.ok(!rolled.doneToday, "a later calendar day drops doneToday");

  const due = [];
  for (let i = 0; i < 50; i++) {
    due.push({ key: "due-" + i, word: "due" + i, dueAt: i + 1 });
  }
  const yellow = { lemmaKey: "y", cardKey: "yellow-old", active: true, lemma: "yellow", practiceMissAt: T0 - 10 };
  const als = [{ key: "als-old", alsReviewAt: 3 }];
  function tone(item) {
    return (item.key || item.cardKey) === "yellow-old" ? 2 : 0;
  }
  const todayQueue = rq.buildMustQueue(due, [yellow], als, {
    day: next,
    book: { y: yellow },
    record: clearedYesterday,
    missCount: tone,
  });
  assert.strictEqual(todayQueue.length, 40, "yesterday's clear does not empty today's 今日必练");
  assert.strictEqual(todayQueue[0].cardKey, "yellow-old", "yellow wrong-book cards still lead uncolored due cards");
  assert.ok(todayQueue.some(function (item) { return item.key === "due-0"; }), "due cards return after the clear day");
  assert.ok(!todayQueue.some(function (item) { return item.key === "als-old"; }),
    "ALS waits behind the 40-card cap once yellow and due fill the day");

  const sameDay = rq.freshDailyGate(clearedYesterday, day);
  assert.strictEqual(sameDay.cleared, true);
  assert.strictEqual(sameDay.clearedAt, dayMs(day));
  assert.deepStrictEqual(rq.buildMustQueue(due, [yellow], als, {
    day: day,
    book: { y: yellow },
    record: sameDay,
    missCount: tone,
  }), [], "the same day after a clear stays empty until a newer miss");

  yellow.practiceMissAt = dayMs(day, 20);
  yellow.active = true;
  const reentry = rq.buildMustQueue(due, [yellow], als, {
    day: day,
    book: { y: yellow },
    record: sameDay,
    missCount: tone,
  });
  assert.deepStrictEqual(reentry.map(function (item) { return item.cardKey || item.key; }), ["yellow-old"],
    "a same-day miss after clearedAt re-enters 今日必练");
}

{
  const rq = require("../grok/review-queues");
  const day = "2026-12-26";
  const reds = [];
  const yellows = [];
  const dues = [];
  const als = [];
  const book = {};
  for (let i = 0; i < 8; i++) {
    const key = "red-" + i;
    reds.push({ lemmaKey: key, cardKey: key, active: true, lemma: key });
    book[key] = reds[i];
  }
  for (let i = 0; i < 8; i++) {
    const key = "yellow-" + i;
    yellows.push({ lemmaKey: key, cardKey: key, active: true, lemma: key });
    book[key] = yellows[i];
  }
  for (let i = 0; i < 30; i++) dues.push({ key: "plain-" + i, word: "plain" + i, dueAt: i + 1 });
  for (let i = 0; i < 10; i++) als.push({ key: "als-" + i, alsReviewAt: i + 1 });
  function tone(item) {
    const id = item.key || item.cardKey;
    if (String(id).indexOf("red-") === 0) return 4;
    if (String(id).indexOf("yellow-") === 0) return 2;
    return 0;
  }
  const queued = rq.buildMustQueue(dues, yellows.concat(reds), als, {
    day: day,
    book: book,
    missCount: tone,
  });
  assert.strictEqual(queued.length, 40);
  assert.deepStrictEqual(queued.slice(0, 8).map(function (item) { return item.cardKey; }),
    ["red-0", "red-1", "red-2", "red-3", "red-4", "red-5", "red-6", "red-7"]);
  assert.deepStrictEqual(queued.slice(8, 16).map(function (item) { return item.cardKey; }),
    ["yellow-0", "yellow-1", "yellow-2", "yellow-3", "yellow-4", "yellow-5", "yellow-6", "yellow-7"]);
  assert.deepStrictEqual(queued.slice(16).map(function (item) { return item.key; }),
    dues.slice(0, 24).map(function (item) { return item.key; }),
    "remaining slots take earliest due cards before ALS");
}

{
  const rq = require("../grok/review-queues");
  const day = "2026-12-26";
  const next = "2026-12-27";
  const due = [];
  for (let i = 0; i < 50; i++) due.push({ key: "card-" + i, word: "card" + i, dueAt: i + 1 });
  let record = { day: day, started: true, dismissed: false };
  let hold = {};
  function queue(on, rec, held) {
    return rq.buildMustQueue(due, [], [], {
      day: on,
      record: rec,
      hold: held,
      missCount: function () { return 0; },
    });
  }
  const start = queue(day, record, hold);
  assert.strictEqual(start.length, 40, "a backlog larger than 40 starts at 40");
  const naive = start.length;
  for (let n = 0; n < 40; n++) {
    const current = queue(day, record, hold);
    assert.strictEqual(current.length, 40 - n, "the remaining count steps down as cards leave");
    const card = current[0];
    hold = rq.noteMustDayCorrect(hold, card.key, day).hold;
    record = rq.noteMustCompleted(record, day, 1);
  }
  const empty = queue(day, record, hold);
  assert.strictEqual(empty.length, 0, "after 40 completions the capped queue is empty");
  assert.notStrictEqual(naive, empty.length);
  const done = rq.noteMustRoundEnd(record, day, empty.length, dayMs(day, 4000));
  assert.strictEqual(done.cleared, true, "hitting 0 after the daily 40 writes the real clear");
  assert.strictEqual(done.record.cleared, true);
  assert.strictEqual(done.record.clearedAt, dayMs(day, 4000));
  assert.strictEqual(done.record.doneToday, 40);

  const tomorrow = queue(next, done.record, hold);
  assert.strictEqual(tomorrow.length, 40, "the next day refills 今日必练 up to the daily cap");
  assert.strictEqual(tomorrow[0].key, "card-0", "the next day again takes the highest-priority due cards");
}

{
  const rq = require("../grok/review-queues");
  const day = "2026-12-26";
  const due = [];
  for (let i = 0; i < 12; i++) due.push({ key: "small-" + i, word: "small" + i, dueAt: i + 1 });
  let record = { day: day, started: true };
  let hold = {};
  function queue() {
    return rq.buildMustQueue(due, [], [], {
      day: day,
      record: record,
      hold: hold,
      missCount: function () { return 0; },
    });
  }
  assert.strictEqual(queue().length, 12, "a backlog under 40 starts at the real count");
  for (let n = 0; n < 12; n++) {
    assert.strictEqual(queue().length, 12 - n);
    hold = rq.noteMustDayCorrect(hold, queue()[0].key, day).hold;
    record = rq.noteMustCompleted(record, day, 1);
  }
  assert.strictEqual(queue().length, 0);
  const done = rq.noteMustRoundEnd(record, day, 0, dayMs(day, 50));
  assert.strictEqual(done.cleared, true, "a short day still clears at 0");
}

{
  const rq = require("../grok/review-queues");
  const day = "2026-12-26";
  const due = [];
  const reds = [];
  const book = {};
  for (let i = 0; i < 40; i++) {
    const key = "red-keep-" + i;
    due.push({ key: key, word: key, dueAt: i + 1 });
    reds.push({ lemmaKey: key, cardKey: key, active: true, lemma: key });
    book[key] = reds[i];
  }
  const mid = { lemmaKey: "mid", cardKey: "mid-streak", active: true, lemma: "mid", streak: 1 };
  book.mid = mid;
  due.push({ key: "mid-streak", word: "mid", dueAt: 99 });
  const queued = rq.buildMustQueue(due, reds.concat([mid]), [], {
    day: day,
    book: book,
    record: { day: day, started: true, doneToday: 0 },
    missCount: function (item) {
      const id = item.key || item.cardKey;
      if (id === "mid-streak") return 2;
      return 4;
    },
  });
  assert.ok(queued.some(function (item) { return item.key === "mid-streak"; }),
    "a same-day mid-streak card stays even when it would fall outside the first 40");
  assert.strictEqual(queued.length, 41);
}

{
  const rq = require("../grok/review-queues");
  const core = require("../grok/sync-core");
  const merge = require("../grok/sync-merge");
  const day = "2026-12-26";
  const next = "2026-12-27";
  const local = { day: day, started: true, dismissed: false, doneToday: 12, cleared: true, clearedAt: dayMs(day, 9) };
  const remote = { day: day, started: false, dismissed: true, doneToday: 7 };
  const merged = rq.mergeMustPractice(local, remote);
  assert.strictEqual(merged.doneToday, 12, "same-day merge keeps the higher completed count");
  assert.strictEqual(merged.cleared, true);
  assert.strictEqual(merged.clearedAt, dayMs(day, 9));
  assert.strictEqual(merged.started, true);
  assert.strictEqual(merged.dismissed, true);

  const rolled = rq.mergeMustPractice(local, { day: next, started: false, dismissed: false });
  assert.strictEqual(rolled.day, next);
  assert.ok(!rolled.cleared);
  assert.ok(!rolled.clearedAt);
  assert.ok(!rolled.doneToday);

  const syncMerged = merge.mergeMustPractice(remote, local);
  assert.strictEqual(syncMerged.doneToday, 12);
  assert.strictEqual(syncMerged.clearedAt, dayMs(day, 9));

  const base = { updatedAt: "2026-12-26T01:00:00.000Z", mustPractice: { day: day, started: true }, cards: {} };
  const localSave = {
    updatedAt: "2026-12-26T02:00:00.000Z",
    mustPractice: { day: day, started: true, doneToday: 12 },
    cards: {},
  };
  const remoteSave = {
    updatedAt: "2026-12-26T03:00:00.000Z",
    mustPractice: { day: day, started: true, doneToday: 7, cleared: true, clearedAt: dayMs(day, 9) },
    cards: {},
  };
  const reconciled = core.reconcile(base, localSave, remoteSave);
  assert.strictEqual(reconciled.mustPractice.doneToday, 12, "sync-core keeps the higher same-day doneToday");
  assert.strictEqual(reconciled.mustPractice.cleared, true);
  assert.strictEqual(reconciled.mustPractice.clearedAt, dayMs(day, 9));

  const nextSave = core.reconcile(localSave, {
    updatedAt: "2026-12-27T01:00:00.000Z",
    mustPractice: rq.freshDailyGate(localSave.mustPractice, next),
    cards: {},
  }, localSave);
  assert.strictEqual(nextSave.mustPractice.day, next);
  assert.ok(!nextSave.mustPractice.doneToday);
  assert.ok(!nextSave.mustPractice.clearedAt);
}

{
  const grokIndex = fs.readFileSync(path.join(root, "grok/index.html"), "utf8");
  assert.ok(grokIndex.includes('review-queues.js?v=20261226-stale1'));
  assert.ok(grokIndex.includes('game.js?v=20261226-stale1'));
  assert.ok(grokIndex.includes('sync-core.js?v=20261226-stale1'));
  assert.ok(grokIndex.includes('sync-merge.js?v=20261226-stale1'));
}

{
  const rq = require("../grok/review-queues");
  const merge = require("../grok/sync-merge");
  const today = "2026-12-26";
  const yesterdayTs = dayMs("2026-12-25", 14 * 60 * 60 * 1000);
  const stale = { day: today, started: true, dismissed: true, clearedAt: yesterdayTs };
  const gate = rq.freshDailyGate(stale, today);
  assert.strictEqual(gate.day, today);
  assert.strictEqual(gate.started, true);
  assert.strictEqual(gate.dismissed, true);
  assert.ok(!gate.clearedAt, "a rolled-forward row drops an earlier day's clearedAt");
  assert.ok(!gate.cleared);

  const merged = rq.mergeMustPractice(stale, { day: today, started: true });
  assert.ok(!merged.clearedAt, "merge drops a rolled-forward clearedAt from yesterday");
  const syncMerged = merge.mergeMustPractice(stale, { day: today, dismissed: true });
  assert.ok(!syncMerged.clearedAt);
  assert.strictEqual(merge.mergeMustPractice(null, null), undefined);
  assert.strictEqual(merge.mergeMustPractice(undefined, undefined), undefined);

  const due = [];
  for (let i = 0; i < 50; i++) due.push({ key: "due-" + i, word: "due" + i, dueAt: i + 1 });
  const yellow = { lemmaKey: "y", cardKey: "yellow-old", active: true, lemma: "yellow", practiceMissAt: yesterdayTs };
  const queued = rq.buildMustQueue(due, [yellow], [{ key: "als-old", alsReviewAt: 3 }], {
    day: today,
    book: { y: yellow },
    record: stale,
    missCount: function (item) { return (item.key || item.cardKey) === "yellow-old" ? 2 : 0; },
  });
  assert.strictEqual(queued.length, 40, "a stale rolled-forward clearedAt does not empty today's 今日必练");
  assert.strictEqual(queued[0].cardKey, "yellow-old");
  assert.ok(queued.some(function (item) { return item.key === "due-0"; }),
    "today's due cards return when the stored clearedAt belongs to an earlier day");
}
