/* Vocab Spotlight — quiz-show English vocabulary trainer
 * Spaced repetition (Anki-lite / SM-2) + active recall. Offline HTML5.
 * v8: Good/Easy · 100×30 as Part A/B (15) · gloss+example fix · speech freeze guard · 本组进度
 * Clearance (通关): ≥80% of the set in review with interval ≥1 day (srs-rules.js).
 * 已学会 is a later-day clean recall, not the same thing as 通关 or 保持率.
 * 继续闯关 is regular study with no clock. 12分钟挑战 is the only timed mode (CHALLENGE_MS).
 * 通关 is 看英文选中文. 拼写 is typed; old MC spelling is not independent mastery.
 * 今日必练: due cards first, then 错词本 fill-in (review-queues.js). ZH→EN, still schedule().
 * After a correct EN→ZH lemma, one primary related collocation (related-links.js)
 * must be answered before that lemma is graded. Prefer a fixed verb phrase that
 * uses the lemma; otherwise the first usable phrase. No usable entry skips the gate.
 * schedule() remains the only SRS write, and it still waits for Good / Easy.
 * 错词本 storage stays separate: misses and cumulative wrong >= 2; two correct
 * ratings of a book card inside 今日必练 graduate it. 继续闯关 is EN→ZH study.
 * Optional cloud sync stamps save.updatedAt. Offline play ignores QuizMarioCloud.
 * learner-events.js emits quizmario signals only. schedule() remains the only SRS clock.
 */
(function () {
  "use strict";

  const STORAGE_KEY = "vocabSpotlight_v1";
  const UniverseProgress = window.QuizMarioUniverseProgress;
  function coreTitles(levels) {
    return (levels || []).map((part, i) => {
      const setNum = Math.floor(i / 2) + 1;
      const partLetter = (i % 2 === 0) ? "A" : "B";
      const scene = (part && part[0] && part[0].scene) ? part[0].scene : "复习 · Review";
      return scene + " · 第" + setNum + "组 · Part " + partLetter;
    });
  }
  const TRACKS = (window.VOCAB_TRACKS || [{ id: "core", name: "原版核心" }]).map((t) => {
    if (t.id !== "core") return t;
    const levels = window.VOCAB_LEVELS;
    if (!levels || !levels.length) return t;
    return Object.assign({}, t, { sets: levels, titles: coreTitles(levels), lazy: false, loaded: true, manifestReady: true });
  });
  // Keep the saved IELTS identity even if its small loader script failed.
  // Selecting it must show a retry message, never silently select 中考.
  if (!TRACKS.some((t) => t.id === "ielts")) TRACKS.push({id:"ielts",name:"雅思",sets:[],titles:[],lazy:true,loaded:false});
  if (!TRACKS.some((t) => t.id === "cet4")) TRACKS.push({id:"cet4",name:"四级",sets:[],titles:[],lazy:true,loaded:false});
  let currentTrack = "core";
  let LEVELS = TRACKS[0].sets || [];
  let LEVEL_COUNT = LEVELS.length;
  let relatedIndex = null;
  let relatedIndexLevels = null;
  let relatedIndexStamp = "";
  let trackSelectionGeneration = 0;
  const SRS = window.QuizMarioSRS;
  if (!SRS) throw new Error("srs-rules.js must load before game.js");
  const RQ = window.QuizMarioQueues;
  if (!RQ) throw new Error("review-queues.js must load before game.js");
  const Practice = window.QuizMarioPractice;
  if (!Practice) throw new Error("practice.js must load before game.js");
  const FB = window.QuizMarioFeedback;
  if (!FB) throw new Error("feedback.js must load before game.js");
  const Sense = window.QuizMarioSense;
  if (!Sense) throw new Error("sense-id.js must load before game.js");
  const StreakVoice = window.QuizMarioStreak;
  if (!StreakVoice) throw new Error("kill-streak.js must load before game.js");
  const SenseExamples = window.QuizMarioSenseExamples;
  const MIN_MS = SRS.MIN_MS;
  const DAY_MS = SRS.DAY_MS;
  /** Fallback when practice.js is bypassed. Live sessions use Practice.newWordBudget. */
  const NEW_PER_SESSION = Practice.STUDY_NEW;

  /** @typedef {{ef:number, interval:number, reps:number, lapses:number, due:number, correct:number, wrong:number, mastery:number, state:string}} CardProg */
  /** @typedef {{points:number, streak:number, bestStreak:number, unlockedLevel:number, cards:Object.<string, CardProg>, levelStars:Object.<string, number>, sortMode?:string, voiceOn?:boolean, updatedAt?:string}} SaveData */

  // The in-memory snapshot keeps its original account even if the active
  // cache selection changes before an auth callback reloads this page.
  let saveOwner = window.QuizMarioAccountStore ? window.QuizMarioAccountStore.owner() : "";
  /** @type {SaveData} */
  let save = loadSave();

  let currentLevel = 1;
  let queue = [];
  let currentCard = null;
  let cardShownAt = 0;
  let currentNotebookQuestion = null, lemmaNotebookQuestion = null;
  let killBannerTimer = null;
  let awaiting = false;
  let sessionSeen = 0;
  let sessionTarget = 0;
  let firstCardOfSession = true;
  /** Bumps when a session is left, so a late card animation cannot paint over fail/home. */
  let playGen = 0;
  /** True when this visit opened a set that had already cleared. Review, not a challenge. */
  let sessionStartedClear = false;
  /** "level" keeps the set flow. "must" is 今日必练. "due" / "wrongbook" remain for older sessions. "spelling" does not count. */
  let sessionKind = "level";
  /** "study" has no clock. "challenge" is the 12-minute set. */
  let sessionMode = "study";
  /** "meaning" is EN→ZH and counts toward 通关. "form" is the ZH→EN review used by 今日必练. "spelling" does not. */
  let sessionDirection = "meaning";
  /** Headwords missed in this visit, for the concrete feedback line. */
  let sessionWrongs = [];
  let levelClearing = false;
  let challengeActive = false;
  let challengeFailed = false;
  let challengeDeadline = 0;
  let challengeTimer = null;
  /** Optional [0, 1) roll so a test can force one achievement line. */
  let forcedChallengeRoll = null;
  /** Student UI has no scene or root-affix sort. Saved values collapse to default. */
  function publicSortMode(_mode) {
    return "default";
  }
  /** @type {"default"} */
  let sortMode = publicSortMode(save.sortMode);
  let voiceOn = save.voiceOn !== false; // default on
  /** Teaching voice for words and examples. Streak clips stay on speakLine. */
  let wordSpeech = null;
  // Oral evidence is separate from SRS, recognition and spelling. Audio is
  // transient; only immutable practice and assessment metadata is saved.
  let oralRecorder = null, oralSession = null, oralAssessmentRun = null;
  const oralLoaders = {};
  let oralPlayback = null, oralUrl = "", oralGeneration = 0;
  let oralVisible = false, oralPhase = "idle", oralMessage = "", oralElapsed = 0;
  let oralReferencePlayed = false;
  let killStreak = 0; // consecutive corrects this session (resets on wrong)
  /** When true, waiting for Good/Easy after a correct answer */
  let pendingRate = false;
  /** Options from the correct tap, applied when Good / Easy schedules the card. */
  let pendingAttempt = null;
  /** Collocation hard gate. Holds the lemma until its primary phrase is answered. */
  const collocFlow = bindCollocFlow();
  let collocGateRetries = 0;

  const KILL_LINES = {
    1: "First blood",
    2: "Double kill",
    3: "Triple kill",
    4: "Quadra kill",
    5: "Penta kill",
  };
  const SPREE_LINES = [
    { at: 3, text: "Killing spree" },
    { at: 4, text: "Rampage" },
    { at: 5, text: "Unstoppable" },
    { at: 6, text: "Dominating" },
    { at: 7, text: "Godlike" },
    { at: 8, text: "Legendary" },
  ];

  const $ = (id) => document.getElementById(id);

  function cardKey(levelIdx, word) {
    // Ordinary words keep the lowercased key so old backups stay valid.
    // may/May and the other case splits use a sense token instead.
    return Sense.cardKeyFor(currentTrack, levelIdx, word);
  }

  function catalogGroups() {
    const groups = [];
    const push = (track, sets) => {
      (sets || []).forEach((words, li) => {
        for (const w of words || []) {
          if (w && w.word) groups.push({ track: track, levelIdx: li, word: w.word });
        }
      });
    };
    const coreBank = (window.VOCAB_TRACKS || []).find((t) => t && t.id === "core");
    push("core", (window.VOCAB_LEVELS && window.VOCAB_LEVELS.length) ? window.VOCAB_LEVELS : (coreBank && coreBank.sets));
    const exams = window.VOCAB_EXAM_TRACKS || [];
    for (const t of exams) push(t.id, t.sets);
    for (const t of window.VOCAB_TRACKS || []) {
      if (!t || t.id === "core") continue;
      if (exams.some((e) => e.id === t.id)) continue;
      push(t.id, t.sets);
    }
    return groups;
  }

  /** Add v6 fields (tracks, learning log, profile) to a save object. */
  function extendSave(sv, data) {
    data = data || {};
    sv.track = data.track || "core";
    sv.trackUnlock = data.trackUnlock || {};
    sv.trackStars = data.trackStars || {};
    sv.universeCompletedSets = UniverseProgress ? UniverseProgress.normalizeCompleted(data.universeCompletedSets) : (data.universeCompletedSets || {});
    sv.daily = data.daily || {};
    sv.studyDaily = {};
    if (data.studyDaily && typeof data.studyDaily === "object" && !Array.isArray(data.studyDaily)) {
      for (const day of Object.keys(data.studyDaily)) sv.studyDaily[day] = data.studyDaily[day];
    }
    sv.profile = data.profile || { name: "", cls: "" };
    sv.wrongBook = Sense.migrateWrongBook(
      (data.wrongBook && typeof data.wrongBook === "object" && !Array.isArray(data.wrongBook))
        ? data.wrongBook
        : {}
    );
    sv.questionNotebook = data.questionNotebook && typeof data.questionNotebook === "object" && !Array.isArray(data.questionNotebook) ? JSON.parse(JSON.stringify(data.questionNotebook)) : {};
    sv.mustPractice = normalizeMustPractice(data.mustPractice);
    sv.mustDayHold = typeof RQ !== "undefined" && RQ.normalizeMustDayHold
      ? RQ.normalizeMustDayHold(data.mustDayHold)
      : {};
    const practice = data.practice && typeof data.practice === "object" ? data.practice : {};
    sv.practice = {
      meaning: Object.assign({ n: 0, good: 0 }, practice.meaning || {}),
      spelling: Object.assign({ n: 0, good: 0 }, practice.spelling || {}),
      hint: Object.assign({ n: 0, good: 0 }, practice.hint || {}),
    };
    if (data.updatedAt) sv.updatedAt = data.updatedAt;
    return sv;
  }

  function defaultCardProg() {
    return SRS.defaultCardProg();
  }

  /** Migrate old step-counter due (< 1e12) → immediately due in real time. */
  function migrateCard(p) {
    if (!p || typeof p !== "object") return defaultCardProg();
    if (p.due != null && p.due > 0 && p.due < 1e12) {
      p.due = Date.now(); // old session-step due → review now
    }
    if (p.lapses == null) p.lapses = p.wrong || 0;
    if (!p.state) {
      if ((p.reps || 0) === 0 && (p.correct || 0) === 0 && (p.wrong || 0) === 0) p.state = "new";
      else if ((p.interval || 0) < 1) p.state = "learning";
      else p.state = "review";
    }
    if (p.ef == null) p.ef = 2.5;
    if (SRS.noteLegacyMastery) SRS.noteLegacyMastery(p);
    if (p.spelling && Practice.ensureSpellingShape) {
      p.spelling = Practice.ensureSpellingShape(p.spelling);
    }
    return p;
  }

  function saveAccountOwner(expectedOwner, allowInitialBind) {
    const store = window.QuizMarioAccountStore;
    if (!store) return "";
    const owner = expectedOwner === undefined ? saveOwner : expectedOwner;
    if (typeof owner !== "string" || !owner || store.owner() !== owner ||
        (window.__QM_ENTRY_OWNER && window.__QM_ENTRY_OWNER !== owner) ||
        (saveOwner !== owner && (!allowInitialBind || saveOwner))) {
      const error = new Error("账号已切换，原账号的学习记录已保留，请重新打开学习页。");
      error.code = "QM_ACCOUNT_CHANGED";
      throw error;
    }
    if (!saveOwner && allowInitialBind) saveOwner = owner;
    return owner;
  }

  function readLocalSave() {
    return window.QuizMarioAccountStore ? window.QuizMarioAccountStore.get(STORAGE_KEY, saveAccountOwner()) : localStorage.getItem(STORAGE_KEY);
  }
  function writeLocalSave(value) {
    const owner = saveAccountOwner();
    const data = window.QuizMarioSyncCore ? window.QuizMarioSyncCore.compact(value) : value;
    if (window.QuizMarioAccountStore) window.QuizMarioAccountStore.set(STORAGE_KEY, JSON.stringify(data), owner);
    else localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
  }

  function loadSave() {
    try {
      const raw = readLocalSave();
      if (raw) {
        const data = JSON.parse(raw);
        const cards = Sense.migrateCards(data.cards || {}, catalogGroups());
        for (const k of Object.keys(cards)) cards[k] = migrateCard(cards[k]);
        return finishLoad(extendSave({
          points: data.points || 0,
          streak: data.streak || 0,
          bestStreak: data.bestStreak || 0,
          unlockedLevel: Math.max(1, data.unlockedLevel || 1),
          cards,
          levelStars: data.levelStars || {},
          sortMode: publicSortMode(data.sortMode),
          voiceOn: data.voiceOn !== false,
        }, data));
      }
    } catch (_) {}
    return finishLoad(extendSave({
      points: 0,
      streak: 0,
      bestStreak: 0,
      unlockedLevel: 1,
      cards: {},
      levelStars: {},
      sortMode: "default",
      voiceOn: true,
    }, {}));
  }

  function finishLoad(sv) {
    if (window.QuizMarioSyncCore && typeof window.QuizMarioSyncCore.prune === "function") window.QuizMarioSyncCore.prune(sv);
    return sv;
  }

  function persist(opts) {
    opts = opts || {};
    // A late callback must neither write the old snapshot into a new cache nor
    // offer it to a new sync owner. Storage failures below remain retryable.
    try { saveAccountOwner(); }
    catch (error) {
      if (window.QuizMarioCloud && window.QuizMarioCloud.noteLocalFailure) window.QuizMarioCloud.noteLocalFailure(error);
      return false;
    }
    save.sortMode = sortMode;
    save.voiceOn = voiceOn;
    delete save.dueOnly;
    if (!(opts.keepUpdatedAt && save.updatedAt)) {
      save.updatedAt = new Date().toISOString();
    }
    if (window.QuizMarioSyncCore && typeof window.QuizMarioSyncCore.prune === "function") window.QuizMarioSyncCore.prune(save);
    restorePolysemyShell();
    try { writeLocalSave(save); }
    catch (e) {
      if (window.QuizMarioCloud && window.QuizMarioCloud.noteLocalFailure) window.QuizMarioCloud.noteLocalFailure(e);
    }
    try { window.dispatchEvent(new CustomEvent("quizmario:progress", { detail: { updatedAt: save.updatedAt } })); } catch (_) {}
    if (opts.upload !== false && window.QuizMarioCloud && typeof window.QuizMarioCloud.onLocalSave === "function") {
      try { window.QuizMarioCloud.onLocalSave(save); } catch (_) {}
    }
    refreshHud();
  }

  function getProg(key) {
    if (!save.cards[key]) save.cards[key] = defaultCardProg();
    else save.cards[key] = migrateCard(save.cards[key]);
    return save.cards[key];
  }

  /** Read a stored card. Display counts must not create an untouched default. */
  function peekProg(key) {
    return save.cards[key] || null;
  }

  /**
   * The visible 一词多义 card is shown from an in-memory recognition shell.
   * Prune drops that shell because it is still an unused default, and a sync
   * rebase then replaces the live save. Restore it while the question is on
   * screen so the answer does not look like a new recognition write.
   * The on-disk copy stays pruned until polysemy evidence keeps the card.
   */
  function restorePolysemyShell() {
    const play = $("screen-play");
    if (sessionDirection !== "polysemy" || !currentCard || !currentCard.key) return;
    if (!play || !play.classList.contains("active")) return;
    if (!save.cards[currentCard.key]) getProg(currentCard.key);
  }

  function isNewCard(p) {
    return SRS.isNewCard(p);
  }

  function isLearning(p) {
    return SRS.isLearning(p);
  }

  function isDue(p, now) {
    return SRS.isDue(p, now);
  }

  /** Count Due / Learning / New for a level (0 = all levels). */
  function countSrs(levelNum) {
    const now = Date.now();
    let due = 0, learning = 0, neu = 0, mastered = 0;
    const range = levelNum
      ? [[levelNum - 1, LEVELS[levelNum - 1] || []]]
      : LEVELS.map((lv, i) => [i, lv]);
    for (const [li, words] of range) {
      for (const w of words) {
        const p = peekProg(cardKey(li, w.word));
        if (SRS.isMasteredCard(p)) mastered++;
        if (isNewCard(p)) neu++;
        else if (isLearning(p)) {
          learning++;
          if (isDue(p, now)) due++;
        } else if (isDue(p, now)) due++;
      }
    }
    return { due, learning, neu, mastered };
  }

  /** Per-set clearance stats. Pass is solid >= 80%; see srs-rules.js. */
  function levelClearStats(levelNum) {
    const slot = LEVELS[levelNum - 1];
    if (!Array.isArray(slot)) return { ready: false, solid: 0, need: 0 };
    const words = slot;
    const now = Date.now();
    const progs = [];
    for (const w of words) progs.push(peekProg(cardKey(levelNum - 1, w.word)));
    return SRS.summarizeSet(progs, now);
  }

  function refreshHud() {
    const setHud = (id, value) => {
      const el = $(id);
      if (el) el.textContent = value;
    };
    setHud("hud-points", String(save.points));
    setHud("hud-streak", String(save.streak));
    setHud("hud-best", String(save.bestStreak));
    setHud("hud-level", currentLevel ? String(currentLevel) : "—");
    const c = countSrs(currentLevel || 0);
    if ($("hud-mastered")) $("hud-mastered").textContent = String(c.mastered);
    if ($("hud-due")) $("hud-due").textContent = String(c.due);
    if ($("hud-learning")) $("hud-learning").textContent = String(c.learning);
    if ($("hud-new")) $("hud-new").textContent = String(c.neu);
    const clearEl = $("hud-clear");
    if (currentLevel) {
      const s = levelClearStats(currentLevel);
      if (clearEl) clearEl.textContent = s.ready ? "已通关" : (s.solid + "/" + s.need);
    } else if (clearEl) {
      clearEl.textContent = "—";
    }
  }

  function clearRateDock() {
    const dock = document.getElementById("rate-dock");
    if (dock) dock.remove();
    document.body.classList.remove("rate-pending");
  }

  function showRateDock(innerHtml) {
    clearRateDock();
    const dock = document.createElement("div");
    dock.id = "rate-dock";
    dock.className = "rate-row";
    dock.setAttribute("role", "group");
    dock.setAttribute("aria-label", "记住了或太简单");
    dock.innerHTML = innerHtml;
    document.body.appendChild(dock);
    document.body.classList.add("rate-pending");
    try { window.scrollTo(0, 0); } catch (_) {}
  }

  function showScreen(name) {
    closeRelatedPeek();
    if (name !== "play") {
      cancelOralOutput();
      collocFlow.abandon();
      clearCollocChrome();
    }
    if ((name === "gate" || name === "home") && !document.documentElement.classList.contains("session-ok") && !window.__QM_EXPECT_SESSION && !window.__QM_AUTH_PENDING) {
      location.replace("login.html");
      return;
    }
    if (name !== "play") {
      clearRateDock();
      stopTeachingSpeech();
    }
    document.body.classList.toggle("at-gate", name === "gate");
    document.body.classList.toggle("at-play", name === "play");
    for (const el of document.querySelectorAll(".screen")) el.classList.remove("active");
    const s = $("screen-" + name);
    if (s) s.classList.add("active");
    if (name === "home") refreshHomeQueues();
    else dismissMustGate();
    // Level select is much taller than play. Leaving the old scroll offset
    // (especially with overflow-x:hidden on iOS) shows empty space instead of the word.
    try { window.scrollTo(0, 0); } catch (_) {}
  }

  function levelStars(levelNum) {
    const words = LEVELS[levelNum - 1] || [];
    if (!words.length) return 0;
    let sum = 0;
    for (const w of words) {
      const p = peekProg(cardKey(levelNum - 1, w.word));
      sum += Math.min(3, (p && p.mastery) || 0);
    }
    const avg = sum / words.length;
    if (avg >= 2.5) return 3;
    if (avg >= 1.5) return 2;
    if (avg >= 0.6) return 1;
    return 0;
  }

  function levelMasteredCount(levelNum) {
    const words = LEVELS[levelNum - 1] || [];
    let n = 0;
    for (const w of words) {
      if (SRS.isMasteredCard(peekProg(cardKey(levelNum - 1, w.word)))) n++;
    }
    return n;
  }

  /** Titles containing 固定搭配 stay playable. Other sets still follow unlockedLevel. */
  function titleAlwaysUnlocked(title) {
    return String(title || "").includes("固定搭配");
  }

  function setIsLocked(levelNum, unlockedLevel, title) {
    const n = Math.floor(Number(levelNum) || 0);
    const unlocked = Math.max(1, Math.floor(Number(unlockedLevel) || 1));
    if (n < 1) return true;
    if (titleAlwaysUnlocked(title)) return false;
    return n > unlocked;
  }

  /** Clearing the frontier opens the next set. Clearing a set ahead of it does not. */
  function frontierAfterClear(levelNum, unlockedLevel, levelCount) {
    const from = Math.floor(Number(levelNum) || 0);
    const unlocked = Math.max(1, Math.floor(Number(unlockedLevel) || 1));
    const count = Math.max(0, Math.floor(Number(levelCount) || 0));
    if (from !== unlocked) return unlocked;
    if (count < 1) return unlocked;
    return Math.min(count, from + 1);
  }

  function isAlwaysUnlockedSet(levelNum) {
    return titleAlwaysUnlocked(setTitle(levelNum));
  }

  function isSetLocked(levelNum) {
    return setIsLocked(levelNum, save.unlockedLevel, setTitle(levelNum));
  }

  function isSetPlayable(levelNum) {
    const n = Math.floor(Number(levelNum) || 0);
    if (n < 1 || n > LEVEL_COUNT) return false;
    return !isSetLocked(n);
  }

  function advanceFrontier(levelNum) {
    const next = frontierAfterClear(levelNum, save.unlockedLevel, LEVEL_COUNT);
    if (next === save.unlockedLevel) return false;
    save.unlockedLevel = next;
    if (!save.trackUnlock || typeof save.trackUnlock !== "object") save.trackUnlock = {};
    save.trackUnlock[currentTrack] = save.unlockedLevel;
    return true;
  }

  function renderLevels() {
    const grid = $("level-grid");
    if (!grid) return;
    grid.innerHTML = "";
    for (let i = 1; i <= LEVEL_COUNT; i++) {
      const slot = LEVELS[i - 1];
      const pending = !Array.isArray(slot);
      const words = pending ? [] : slot;
      const locked = isSetLocked(i);
      const stars = levelStars(i);
      const mastered = levelMasteredCount(i);
      const card = document.createElement("div");
      card.className = "level-card" + (locked ? " locked" : "");
      const cs = levelClearStats(i);
      const clearLabel = cs.ready ? "已通关" : ("通关 " + cs.solid + "/" + cs.need);
      const meta = pending
        ? "词组加载中"
        : ("已学会 " + mastered + "/" + words.length + " · " + clearLabel + " · " +
          (function(){ const c=countSrs(i); return "Due "+c.due; })());
      card.innerHTML =
        '<div class="ln">' + escapeHtml(setTitle(i)) + (cs.ready ? " ✓" : "") + "</div>" +
        '<div class="meta">' + meta + "</div>" +
        '<div class="stars">' + "★".repeat(stars) + "☆".repeat(3 - stars) + "</div>";
      if (!locked) {
        card.insertAdjacentHTML("beforeend", '<button type="button" class="ghost set-challenge">12分钟挑战</button>');
        card.addEventListener("click", () => startLevel(i));
        const challengeBtn = card.querySelector(".set-challenge");
        if (challengeBtn) {
          challengeBtn.addEventListener("click", (event) => {
            event.stopPropagation();
            startLevel(i, { mode: "challenge" });
          });
        }
      }
      grid.appendChild(card);
    }
  }

  /** Anki-lite / SM-2. quality: 0 Again, 1 Good, 2 Easy. opts carries 不会 / hintSeen. */
  function schedule(prog, quality, nowMs, opts) {
    const result = SRS.schedule(prog, quality, nowMs, opts);
    prog.lastAttemptAt = nowMs || Date.now();
    return result;
  }

  function snapshotFsrsBefore(prog, nowMs) {
    if (!prog) return { source: "new", fsrs_state: "new", elapsed_days: 0, scheduled_days: 0, stability_before: null, difficulty_before: null };
    const wasNew = isNewCard(prog);
    let source = "new";
    if (!wasNew) {
      if (prog.state === "review") source = "review";
      else if ((prog.lapses || 0) > 0) source = "relearning";
      else source = "learning";
    }
    const elapsedDays = prog.scheduledAt > 0 ? Math.max(0, ((nowMs || Date.now()) - prog.scheduledAt) / DAY_MS) : 0;
    const scheduledDays = Math.max(0, Number(prog.interval) || 0);
    return {
      source: source,
      fsrs_state: prog.state || "new",
      elapsed_days: elapsedDays,
      scheduled_days: scheduledDays,
      stability_before: (typeof prog.stability === "number" && isFinite(prog.stability) && prog.stability > 0) ? prog.stability : null,
      difficulty_before: (typeof prog.difficulty === "number" && isFinite(prog.difficulty) && prog.difficulty > 0) ? prog.difficulty : null,
    };
  }

  function emitFSRSRevlog(card, before, progAfter, rating, opts, nowMs) {
    if (!SRS || typeof SRS.recordRevlog !== "function" || !card || !progAfter) return;
    const owner = window.QuizMarioAccountStore && typeof window.QuizMarioAccountStore.owner === "function"
      ? window.QuizMarioAccountStore.owner() : "";
    const durationMs = cardShownAt > 0 ? Math.max(0, Math.min(300000, (nowMs || Date.now()) - cardShownAt)) : null;
    try {
      SRS.recordRevlog({
        user_id: owner || null,
        sense_id: card.key || null,
        word: card.word || null,
        track: currentTrack || null,
        source: before ? before.source : "new",
        rating: rating,
        is_first_attempt: !(opts && opts.firstTry === false),
        elapsed_days: before ? before.elapsed_days : 0,
        scheduled_days: before ? before.scheduled_days : 0,
        duration_ms: durationMs,
        fsrs_state: before ? before.fsrs_state : "new",
        stability_before: before ? before.stability_before : null,
        difficulty_before: before ? before.difficulty_before : null,
        stability_after: (typeof progAfter.stability === "number" && isFinite(progAfter.stability)) ? progAfter.stability : null,
        difficulty_after: (typeof progAfter.difficulty === "number" && isFinite(progAfter.difficulty)) ? progAfter.difficulty : null,
        nowMs: nowMs || Date.now(),
      });
    } catch (_) {}
  }

  function formatDue(p) {
    if (isNewCard(p)) return "新词";
    if (!p.due) return "到期";
    const d = p.due - Date.now();
    if (d <= 0) return "到期";
    if (d < HOUR_LIKE()) return Math.max(1, Math.round(d / MIN_MS)) + " 分钟后";
    if (d < DAY_MS) return Math.max(1, Math.round(d / (60 * MIN_MS))) + " 小时后";
    return Math.max(1, Math.round(d / DAY_MS)) + " 天后";
  }
  function HOUR_LIKE() { return 60 * MIN_MS; }

  function cloneProg(p) {
    return {
      ef: p.ef, interval: p.interval, reps: p.reps, lapses: p.lapses,
      due: p.due, correct: p.correct, wrong: p.wrong, unknown: p.unknown, mastery: p.mastery,
      mastered: p.mastered, scheduledAt: p.scheduledAt, lastOutcome: p.lastOutcome, state: p.state,
    };
  }

  /** Preview next-interval label for Good (1) / Easy (2) / Again (0) without mutating real prog. */
  function previewScheduleLabel(prog, quality) {
    const fake = cloneProg(prog);
    schedule(fake, quality, Date.now());
    let label = formatDue(fake);
    if (quality === 0) label = "约 10 分钟后";
    else if ((fake.interval || 0) >= 1) label += "（间隔 " + fake.interval + " 天）";
    else if (fake.state === "learning") label = "约 10 分钟后（学习中）";
    return label;
  }

  function enrichItem(w, levelIdx, idx) {
    const key = cardKey(levelIdx, w.word);
    const p = getProg(key);
    const item = {
      key,
      word: w.word,
      meaning_zh: w.meaning_zh,
      example_en: w.example_en || "",
      example_zh: w.example_zh || "",
      pos: w.pos || "",
      ipa: w.ipa || "",
      roots: w.roots || "",
      affix: w.affix || "",
      root_group: w.root_group || "",
      scene: w.scene || "",
      explain_zh: w.explain_zh || "",
      sort: (p.due || 0),
      mastery: p.mastery || 0,
      srsState: p.state || "new",
      dueAt: p.due || 0,
      levelIdx: levelIdx,
    };
    if (Array.isArray(w.related)) item.related = w.related;
    if (Array.isArray(w.accepted_spellings)) item.accepted_spellings = w.accepted_spellings;
    return item;
  }

  function countSeenCards() {
    let n = 0;
    const cards = save.cards || {};
    for (const k of Object.keys(cards)) {
      const p = cards[k];
      if (!p) continue;
      const spell = p.spelling || {};
      const practicedSpell = Practice.hasSpellingPractice
        ? Practice.hasSpellingPractice(spell)
        : ((spell.correct || 0) + (spell.wrong || 0) + (spell.unknown || 0) > 0);
      if ((p.correct || 0) + (p.wrong || 0) + (p.unknown || 0) > 0 || practicedSpell) n++;
    }
    return n;
  }

  function buildQueue(levelNum) {
    const words = LEVELS[levelNum - 1] || [];
    const items = words.map((w, idx) => enrichItem(w, levelNum - 1, idx));
    const now = Date.now();

    const due = [];
    const learning = [];
    const neu = [];
    const later = [];

    for (const it of items) {
      const p = getProg(it.key);
      if (isNewCard(p)) neu.push(it);
      else if (isDue(p, now)) due.push(it);
      else if (isLearning(p)) learning.push(it);
      else later.push(it); // review not yet due
    }

    due.sort((a, b) => (a.dueAt || 0) - (b.dueAt || 0));
    learning.sort((a, b) => (a.dueAt || 0) - (b.dueAt || 0));

    for (let i = neu.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [neu[i], neu[j]] = [neu[j], neu[i]];
    }

    const q = [...due, ...learning.filter((it) => !due.some((d) => d.key === it.key))];
    const budget = Practice.newWordBudget({
      beginner: Practice.isBeginner(countSeenCards()),
      dueCount: due.length,
      mode: sessionMode,
      newAvailable: neu.length,
    });
    q.push(...neu.slice(0, budget));
    // Nothing due, learning, or new: a short early review so a finished set can still be opened.
    if (!q.length) {
      later.sort((a, b) => (a.dueAt || 0) - (b.dueAt || 0));
      q.push(...later.slice(0, 3));
    }
    return q;
  }

  let stepCounter = 0;
  const requeueSoon = [];

  function escapeHtml(s) {
    return String(s)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  let setOpenGeneration = 0;

  async function ensurePlaySets(indexes) {
    const banks = window.QuizMarioBanks;
    const bank = findTrack(currentTrack);
    if (!banks || !bank || !bank.lazy) return;
    const missing = [];
    for (let i = 0; i < indexes.length; i++) {
      const index = indexes[i];
      if (index < 0) continue;
      if (!Array.isArray((bank.sets || [])[index])) missing.push(banks.ensureSet(currentTrack, index));
    }
    if (!missing.length) return;
    trackLoadStatus(missing.length > 1 ? "正在打开这些词组…" : "正在打开这一组…");
    await Promise.all(missing);
    trackLoadStatus("");
    absorbLoadedBanks();
  }

  async function startLevel(levelNum, opts) {
    opts = opts || {};
    const n = Math.floor(Number(levelNum) || 0);
    if (!isSetPlayable(n)) return;
    const openGen = ++setOpenGeneration;
    try {
      await ensurePlaySets([n - 1]);
    } catch (error) {
      if (openGen === setOpenGeneration) trackLoadStatus((error && error.message) || "这一组加载失败，请重试。");
      return;
    }
    if (openGen !== setOpenGeneration || !document.documentElement.classList.contains("session-ok")) return;
    levelNum = n;
    collocFlow.abandon();
    playGen += 1;
    levelClearing = false;
    sessionKind = "level";
    sessionMode = opts.mode === "challenge" ? "challenge" : "study";
    sessionDirection = "meaning";
    sessionWrongs = [];
    currentLevel = levelNum;
    const progressLabel = $("set-progress-label");
    if (progressLabel) progressLabel.textContent = "本组进度";
    const nextBtn = $("btn-next-level");
    if (nextBtn) nextBtn.hidden = false;
    sessionStartedClear = isLevelClear(levelNum);
    queue = buildQueue(levelNum);
    requeueSoon.length = 0;
    stepCounter = 0;
    sessionSeen = 0;
    sessionTarget = Math.max(queue.length, 1);
    firstCardOfSession = true;
    killStreak = 0;
    pendingRate = false;
    hideKillBanner();
    clearAnswerSurfaces();
    const check = $("btn-check-spelling");
    if (check) check.disabled = false;
    const input = $("answer-input");
    if (input) input.disabled = false;
    showScreen("play");
    const playLevel = $("play-level");
    if (playLevel) {
      const title = setTitle(levelNum);
      playLevel.textContent = sessionMode === "challenge" ? (title + " · 挑战") : title;
    }
    refreshHud();
    if (Practice.usesChallengeClock(sessionMode)) beginChallenge();
    else stopChallenge();
    nextCard();
  }

  function injectRequeues() {
    const ready = [];
    for (let i = requeueSoon.length - 1; i >= 0; i--) {
      if (requeueSoon[i].appearAt <= stepCounter) {
        ready.push(requeueSoon[i].card);
        requeueSoon.splice(i, 1);
      }
    }
    if (ready.length) {
      const incoming = ready.filter((card) => !queue.some((c) => c.key === card.key));
      if (incoming.length) queue.unshift(...incoming);
    }
  }

  function animRestart(el, className) {
    if (!el) return;
    el.classList.remove(className);
    void el.offsetWidth;
    el.classList.add(className);
  }

  function clearAnim(el, className, ms) {
    if (!el) return;
    setTimeout(() => el.classList.remove(className), ms);
  }

  function spawnPointsFloater(bonus) {
    const stage = $("stage");
    if (!stage) return;
    const el = document.createElement("div");
    el.className = "points-floater";
    el.textContent = "+" + bonus;
    stage.appendChild(el);
    setTimeout(() => el.remove(), 950);
  }

  function flashStage(kind) {
    const flash = $("stage-flash");
    if (!flash) return;
    flash.className = "";
    void flash.offsetWidth;
    flash.classList.add(kind === "ok" ? "flash-ok" : "flash-bad");
    setTimeout(() => { flash.className = ""; }, 600);
  }

  // --- Hype streak voice ---
  // Prefer Andy's custom VO clips (audio/*.m4a from 古梅路 3); Web Speech TTS is fallback only.
  // NOT official LoL/Riot audio. Shut down when a spree (≥3) is broken.
  const SHUTDOWN_STREAK_MIN = 3; // LoL-like: ending a killing spree (3+)
  const CUSTOM_VO = {
    "First blood": "audio/01_first_blood.m4a",
    "Double kill": "audio/02_double_kill.m4a",
    "Triple kill": "audio/03_triple_kill.m4a",
    "Quadra kill": "audio/04_quadra_kill.m4a",
    "Penta kill": "audio/05_penta_kill.m4a",
    "Killing spree": "audio/06_killing_spree.m4a",
    Rampage: "audio/07_rampage.m4a",
    Dominating: "audio/08_dominating.m4a",
    Unstoppable: "audio/09_unstoppable.m4a",
    Godlike: "audio/10_godlike.m4a",
    Legendary: "audio/11_legendary.m4a",
    "Shut down": "audio/12_shut_down.m4a",
  };
  /** Longest-first so "Double kill" wins over shorter substrings. */
  const VO_PHRASE_KEYS = Object.keys(CUSTOM_VO).sort((a, b) => b.length - a.length);

  // Part A / Part B clearance lines. Not in CUSTOM_VO, so they never play a kill clip.
  const PART_CLEAR_TTS = { A: "Part A clear", B: "Part B clear" };
  /** @type {Object.<string, HTMLAudioElement>} */
  const voCache = {};
  /** @type {HTMLAudioElement[]} */
  let voPlaying = [];
  let voGeneration = 0;

  const VOICE_PROFILES = {
    "First blood": { rate: 1.14, pitch: 1.1, volume: 1 },
    "Double kill": { rate: 1.18, pitch: 1.16, volume: 1 },
    "Triple kill": { rate: 1.22, pitch: 1.22, volume: 1 },
    "Quadra kill": { rate: 1.26, pitch: 1.28, volume: 1 },
    "Penta kill": { rate: 1.3, pitch: 1.34, volume: 1 },
    "Killing spree": { rate: 1.18, pitch: 1.18, volume: 1 },
    Rampage: { rate: 1.22, pitch: 1.24, volume: 1 },
    Unstoppable: { rate: 1.24, pitch: 1.28, volume: 1 },
    Dominating: { rate: 1.26, pitch: 1.32, volume: 1 },
    Godlike: { rate: 1.28, pitch: 1.36, volume: 1 },
    // Legendary TTS softened — custom clip is preferred when present
    Legendary: { rate: 1.18, pitch: 1.16, volume: 1 },
    "Shut down": { rate: 1.12, pitch: 0.72, volume: 1 },
    Victory: { rate: 1.12, pitch: 1.18, volume: 1 },
    _default: { rate: 1.1, pitch: 1.05, volume: 1 },
  };

  let preferredVoice = null;
  let audioCtx = null;
  // getVoices() inside a voiceschanged listener re-fires voiceschanged on
  // Safari and on Chrome when the speech engine wakes on the first tap.
  // pickEnglishVoice is that listener, so an unguarded call recurses and
  // wedges the main thread (the 🔈 tap, including 闹钟 / alarm, never returns).
  let pickingVoice = false;
  let cachedVoices = [];
  let speakGen = 0;

  function readVoices() {
    if (!window.speechSynthesis) return cachedVoices;
    // Hold the lock through the rest of this turn. A voiceschanged queued by
    // getVoices() then no-ops instead of calling getVoices() again.
    if (pickingVoice) return cachedVoices;
    pickingVoice = true;
    try {
      cachedVoices = speechSynthesis.getVoices() || [];
      return cachedVoices;
    } catch (_) {
      return cachedVoices;
    } finally {
      setTimeout(() => { pickingVoice = false; }, 0);
    }
  }

  function stopTeachingSpeech(opts) {
    if (!wordSpeech) return;
    try { wordSpeech.stop(opts || {}); } catch (_) {}
  }

  function bindTeachingSpeech() {
    const api = window.QMPronunciation;
    if (!api || typeof api.create !== "function") return;
    try {
      wordSpeech = api.create({
        onBeforeSpeak: function () { speakGen += 1; },
        onState: function (state) {
          showCardSpeechStatus(state);
          if (state.status === "speaking" && currentCard && !state.example &&
              state.text === currentCard.word && $("screen-play").classList.contains("active")) {
            oralReferencePlayed = true;
          }
        },
      });
      // A completed touch has activated the document; touch pointerdown has
      // not. Explicit replay/slow/example controls already speak in their click.
      document.addEventListener("click", function (event) {
        if (!event.isTrusted || (event.target.closest && event.target.closest(".speak-btn"))) return;
        const word = headwordOnScreen();
        if (!word) return;
        try {
          wordSpeech.nudge(word);
        } catch (_) {}
      }, true);
    } catch (_) {
      wordSpeech = null;
    }
  }

  function cancelSpeech() {
    // Drop a queued teaching utterance first. This call owns the one cancel.
    stopTeachingSpeech({ cancelSpeech: false });
    speakGen++;
    try {
      if (window.speechSynthesis) speechSynthesis.cancel();
    } catch (_) {}
  }

  /** cancel() + speak() in the same turn hangs speechSynthesis and can freeze the tab. */
  function speakUtterance(u) {
    const ss = window.speechSynthesis;
    if (!ss || !u) return;
    stopTeachingSpeech({ cancelSpeech: false });
    const gen = ++speakGen;
    try { ss.cancel(); } catch (_) {}
    setTimeout(() => {
      if (gen !== speakGen) return;
      try { ss.speak(u); } catch (_) {}
    }, 0);
  }

  function pickEnglishVoice() {
    if (!window.speechSynthesis || pickingVoice) return preferredVoice;
    const voices = readVoices();
    if (!voices.length) return preferredVoice;
    // Prefer deeper / announcer-like English male voices when available
    const prefer = [
      /Daniel/i,
      /Alex/i,
      /Google UK English Male/i,
      /Google US English/i,
      /Microsoft (David|Mark|Guy)/i,
      /Male/i,
      /Samantha/i,
      /Natural/i,
    ];
    for (const re of prefer) {
      const hit = voices.find((v) => /^en/i.test(v.lang) && re.test(v.name));
      if (hit) {
        preferredVoice = hit;
        return preferredVoice;
      }
    }
    preferredVoice =
      voices.find((v) => /en-GB/i.test(v.lang)) ||
      voices.find((v) => /en-US/i.test(v.lang)) ||
      voices.find((v) => /^en(-|$)/i.test(v.lang)) ||
      voices.find((v) => /en/i.test(v.lang)) ||
      null;
    return preferredVoice;
  }
  if (window.speechSynthesis) {
    speechSynthesis.addEventListener("voiceschanged", pickEnglishVoice);
    pickEnglishVoice();
  }
  bindTeachingSpeech();

  function resolveVoiceProfile(text, opts) {
    if (opts && (opts.rate != null || opts.pitch != null || opts.volume != null)) {
      const base = VOICE_PROFILES._default;
      return {
        rate: opts.rate != null ? opts.rate : base.rate,
        pitch: opts.pitch != null ? opts.pitch : base.pitch,
        volume: opts.volume != null ? opts.volume : base.volume,
      };
    }
    const raw = String(text || "");
    // Pick hottest matching profile when combined ("Double kill. Killing spree")
    const keys = Object.keys(VOICE_PROFILES).filter((k) => k !== "_default");
    let best = null;
    let bestScore = -1;
    for (const k of keys) {
      if (raw.toLowerCase().indexOf(k.toLowerCase()) >= 0) {
        const p = VOICE_PROFILES[k];
        const score = (p.rate || 0) + (p.pitch || 0) * 1.2;
        if (score > bestScore) {
          bestScore = score;
          best = p;
        }
      }
    }
    return best || VOICE_PROFILES._default;
  }

  function stopCustomVo() {
    voGeneration += 1;
    voPlaying.forEach((a) => {
      try {
        a.onended = null;
        a.onerror = null;
        a.pause();
        a.currentTime = 0;
      } catch (_) {}
    });
    voPlaying = [];
  }

  function getCustomAudio(phrase) {
    const src = CUSTOM_VO[phrase];
    if (!src) return null;
    if (!voCache[phrase]) {
      const a = new Audio(src);
      a.preload = "auto";
      voCache[phrase] = a;
    }
    return voCache[phrase];
  }

  /** Extract known VO phrases from a line like "Double kill. Killing spree". */
  function extractVoPhrases(text) {
    const raw = String(text || "");
    const found = [];
    const used = [];
    for (const key of VO_PHRASE_KEYS) {
      const idx = raw.toLowerCase().indexOf(key.toLowerCase());
      if (idx < 0) continue;
      const end = idx + key.length;
      if (used.some(([s, e]) => !(end <= s || idx >= e))) continue;
      used.push([idx, end]);
      found.push({ key, idx });
    }
    found.sort((a, b) => a.idx - b.idx);
    return found.map((f) => f.key);
  }

  /** Play custom clips in order. Returns true if at least one started. */
  function playCustomPhrases(phrases) {
    const clips = [];
    for (const p of phrases) {
      const a = getCustomAudio(p);
      if (a) clips.push(a);
    }
    if (!clips.length) return false;
    stopCustomVo();
    const generation = voGeneration;
    cancelSpeech();
    let i = 0;
    let steps = 0;
    const playNext = () => {
      if (generation !== voGeneration) return;
      // onerror and a rejected play() can both re-enter; cap so a broken clip
      // cannot recurse on the main thread.
      if (i >= clips.length || steps++ > clips.length) {
        voPlaying = [];
        return;
      }
      const a = clips[i++];
      try {
        a.pause();
        a.currentTime = 0;
        a.onended = playNext;
        a.onerror = playNext;
        voPlaying = [a];
        const p = a.play();
        if (p && typeof p.catch === "function") p.catch(() => playNext());
      } catch (_) {
        playNext();
      }
    };
    playNext();
    return true;
  }

  /** @param {string} text @param {{rate?:number,pitch?:number,volume?:number}} [opts] */
  function speakLine(text, opts) {
    if (!voiceOn || !text) return;
    opts = opts || {};
    // Lexicon reads must not hijack a headword that happens to contain a kill phrase.
    if (!opts.lexicon) {
      const phrases = extractVoPhrases(text);
      if (phrases.length && playCustomPhrases(phrases)) return;
    }
    // TTS fallback when custom clip missing. speechSynthesis absent → no-op.
    if (!window.speechSynthesis) return;
    try {
      stopCustomVo();
      const u = new SpeechSynthesisUtterance(text);
      u.lang = "en-US";
      const p = resolveVoiceProfile(text, opts);
      u.rate = p.rate;
      u.pitch = p.pitch;
      u.volume = p.volume;
      const v = preferredVoice || pickEnglishVoice();
      if (v) {
        u.voice = v;
        if (v.lang) u.lang = v.lang;
      }
      speakUtterance(u);
    } catch (_) {}
  }

  /** Short original oscillator sting — no sampled / copyrighted audio. */
  function playSting(kind, opts) {
    opts = opts || {};
    if (!voiceOn && !opts.force) return;
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      if (!audioCtx) audioCtx = new AC();
      if (audioCtx.state === "suspended") audioCtx.resume();
      const t0 = audioCtx.currentTime;
      const master = audioCtx.createGain();
      master.connect(audioCtx.destination);
      if (kind === "legendary") {
        master.gain.setValueAtTime(0.0001, t0);
        master.gain.exponentialRampToValueAtTime(0.22, t0 + 0.02);
        master.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.38);
        [523.25, 659.25, 783.99, 1046.5].forEach((freq, i) => {
          const o = audioCtx.createOscillator();
          const g = audioCtx.createGain();
          o.type = "sawtooth";
          o.frequency.setValueAtTime(freq, t0);
          g.gain.setValueAtTime(0.0001, t0);
          g.gain.exponentialRampToValueAtTime(0.35, t0 + 0.015 + i * 0.04);
          g.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.28 + i * 0.04);
          o.connect(g);
          g.connect(master);
          o.start(t0 + i * 0.04);
          o.stop(t0 + 0.4);
        });
      } else if (kind === "shutdown") {
        master.gain.setValueAtTime(0.0001, t0);
        master.gain.exponentialRampToValueAtTime(0.28, t0 + 0.01);
        master.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.45);
        const o = audioCtx.createOscillator();
        const g = audioCtx.createGain();
        o.type = "square";
        o.frequency.setValueAtTime(220, t0);
        o.frequency.exponentialRampToValueAtTime(55, t0 + 0.4);
        g.gain.setValueAtTime(0.4, t0);
        g.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.45);
        o.connect(g);
        g.connect(master);
        o.start(t0);
        o.stop(t0 + 0.48);
      } else if (kind === "cheer") {
        master.gain.setValueAtTime(0.0001, t0);
        master.gain.exponentialRampToValueAtTime(0.2, t0 + 0.02);
        master.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.55);
        [523.25, 659.25, 783.99, 1046.5].forEach((freq, i) => {
          const o = audioCtx.createOscillator();
          const g = audioCtx.createGain();
          o.type = "triangle";
          o.frequency.setValueAtTime(freq, t0);
          g.gain.setValueAtTime(0.0001, t0);
          g.gain.exponentialRampToValueAtTime(0.4, t0 + 0.02 + i * 0.07);
          g.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.34 + i * 0.06);
          o.connect(g);
          g.connect(master);
          o.start(t0 + i * 0.07);
          o.stop(t0 + 0.58);
        });
      } else if (kind === "regret") {
        master.gain.setValueAtTime(0.0001, t0);
        master.gain.exponentialRampToValueAtTime(0.22, t0 + 0.02);
        master.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.7);
        const o = audioCtx.createOscillator();
        const g = audioCtx.createGain();
        o.type = "sine";
        o.frequency.setValueAtTime(392, t0);
        o.frequency.exponentialRampToValueAtTime(98, t0 + 0.62);
        g.gain.setValueAtTime(0.45, t0);
        g.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.68);
        o.connect(g);
        g.connect(master);
        o.start(t0);
        o.stop(t0 + 0.72);
      } else if (kind === "applause") {
        const dur = 1.5;
        const len = Math.floor(audioCtx.sampleRate * dur);
        const buffer = audioCtx.createBuffer(1, len, audioCtx.sampleRate);
        const data = buffer.getChannelData(0);
        for (let c = 0; c < 46; c++) {
          const start = Math.floor((0.02 + Math.random() * 1.3) * audioCtx.sampleRate);
          const amp = 0.3 + Math.random() * 0.7;
          const clapLen = Math.floor(audioCtx.sampleRate * 0.02);
          for (let i = 0; i < clapLen && start + i < len; i++) {
            data[start + i] += (Math.random() * 2 - 1) * amp * Math.exp(-i / (audioCtx.sampleRate * 0.004));
          }
        }
        const src = audioCtx.createBufferSource();
        src.buffer = buffer;
        const filter = audioCtx.createBiquadFilter();
        filter.type = "highpass";
        filter.frequency.value = 900;
        master.gain.setValueAtTime(0.85, t0);
        src.connect(filter);
        filter.connect(master);
        src.start(t0);
        src.stop(t0 + dur);
      } else if (kind === "crow") {
        master.gain.setValueAtTime(0.9, t0);
        for (let k = 0; k < 3; k++) {
          const t = t0 + k * 0.42;
          const o = audioCtx.createOscillator();
          const g = audioCtx.createGain();
          const filter = audioCtx.createBiquadFilter();
          o.type = "sawtooth";
          o.frequency.setValueAtTime(720, t);
          o.frequency.exponentialRampToValueAtTime(380, t + 0.24);
          filter.type = "bandpass";
          filter.frequency.setValueAtTime(1400, t);
          filter.Q.value = 3.2;
          g.gain.setValueAtTime(0.0001, t);
          g.gain.exponentialRampToValueAtTime(0.34, t + 0.03);
          g.gain.exponentialRampToValueAtTime(0.0001, t + 0.28);
          o.connect(filter);
          filter.connect(g);
          g.connect(master);
          o.start(t);
          o.stop(t + 0.32);
        }
      }
    } catch (_) {}
  }

  /**
   * Challenge audio. Optional spoken overrides, if the files exist:
   *   audio/13_challenge_cheer.m4a
   *   audio/14_challenge_regret.m4a
   * Otherwise the default is applause or crow caws
   * (audio/15_applause.wav, audio/16_crows.wav), then a procedural sting.
   * The default path does not speak a human line.
   */
  function playSrc(src, onFail) {
    if (!src) {
      onFail();
      return;
    }
    let settled = false;
    const fail = () => {
      if (settled) return;
      settled = true;
      onFail();
    };
    try {
      const audio = new Audio(src);
      audio.preload = "auto";
      audio.addEventListener("error", fail, { once: true });
      const started = audio.play();
      if (started && typeof started.then === "function") {
        started.then(() => { settled = true; }).catch(fail);
      }
    } catch (_) {
      fail();
    }
  }

  function rollChallenge() {
    if (forcedChallengeRoll == null) return Math.random();
    const roll = forcedChallengeRoll;
    forcedChallengeRoll = null;
    return roll;
  }

  function playChallengeCue(kind) {
    const voice = SRS.CHALLENGE_VO[kind];
    const sfx = SRS.CHALLENGE_SFX[kind];
    const sting = kind === "success" ? "applause" : "crow";
    playSrc(voice, () => playSrc(sfx, () => playSting(sting, { force: true })));
  }

  function showCrowPass() {
    const el = $("crow-pass");
    if (!el) return;
    el.hidden = false;
    el.classList.remove("fly");
    void el.offsetWidth;
    el.classList.add("fly");
  }

  function hideKillBanner() {
    if (killBannerTimer) clearTimeout(killBannerTimer);
    killBannerTimer = null;
    const b = $("kill-banner");
    if (!b) return;
    b.classList.remove("show", "shutdown", "cheer");
    b.textContent = "";
  }

  function showKillBanner(text, kind) {
    const b = $("kill-banner");
    if (!b || !text) return;
    hideKillBanner();
    b.textContent = text;
    b.classList.remove("show", "shutdown", "cheer");
    if (kind === "shutdown" || kind === "regret") b.classList.add("shutdown");
    if (kind === "cheer") b.classList.add("cheer");
    void b.offsetWidth;
    b.classList.add("show");
    killBannerTimer = setTimeout(hideKillBanner, 1000);
  }

  function announceKillStreak() {
    const n = killStreak;
    const plan = StreakVoice.killStreakPlan(n, KILL_LINES, SPREE_LINES);
    if (!plan.text) return;
    // Legendary VO + sting only when shouldSpeakLegendary (8, 12, 16, …).
    // Intervening counts still get the banner, with speak and sting left off.
    const legendary = StreakVoice.shouldSpeakLegendary(n);
    const speak = StreakVoice.shouldAnnounceSpree(n) && plan.speak;
    showKillBanner(plan.text.toUpperCase(), legendary ? "legendary" : "kill");
    if (legendary && plan.sting) playSting("legendary");
    if (speak) speakLine(plan.text);
  }

  function announceShutDown() {
    showKillBanner("SHUT DOWN · 终结", "shutdown");
    playSting("shutdown");
    speakLine("Shut down");
  }

  function renderPromptIpa(ipa) {
    const el = $("prompt-ipa");
    if (!el) return;
    const text = ipa == null ? "" : String(ipa).trim();
    el.textContent = text;
    el.hidden = !text;
  }

  function renderCoreVerbIpa(card) {
    const el = $("prompt-core-ipa");
    if (!el) return;
    const api = window.QMPronunciation;
    const text = card && api && typeof api.coreVerbIpa === "function" ? api.coreVerbIpa(card) : "";
    el.textContent = text ? "核心动词 " + text : "";
    el.hidden = !text;
  }

  function promptFacing() {
    if (!currentCard) return { label: "", main: "" };
    if (sessionDirection === "polysemy") {
      return { label: "一词多义 · 选出这个语境的意思", main: currentCard.word || "" };
    }
    if (sessionDirection === "meaning") {
      return { label: "英文 → 中文意思", main: currentCard.word || "" };
    }
    if (sessionDirection === "spelling") {
      return { label: "拼写 · 中文 → 键入英文", main: currentCard.meaning_zh || "" };
    }
    return { label: "中文意思 → 英文单词", main: currentCard.meaning_zh || "" };
  }

  function announceNotebookSnapshot() {
    try { window.dispatchEvent(new CustomEvent("quizmario:question-snapshot")); } catch (_) {}
  }

  function captureNotebookQuestion(gate) {
    const owner = window.QuizMarioAccountStore && window.QuizMarioAccountStore.owner();
    if (!currentCard || !owner) { currentNotebookQuestion = null; return; }
    const value = (id) => $(id) ? $(id).textContent : "";
    currentNotebookQuestion = {
      owner:owner, track:currentTrack, item_id:gate ? currentCard.key + "::collocation::" + gate.primary.lemma : currentCard.key,
      mode:gate ? "collocation" : sessionDirection, label:value("prompt-label"), prompt:value("prompt-main"),
      context:sessionDirection === "polysemy" ? (currentCard.senseContext || "") : "",
      hint:value("prompt-hint"), choices:Array.from(document.querySelectorAll("#choices .choice")).map((b) => b.textContent),
      answer:"", outcome:"unanswered", feedback:""
    };
    announceNotebookSnapshot();
  }

  function noteNotebookAnswer(chosen, outcome) {
    if (!currentNotebookQuestion) return;
    currentNotebookQuestion.answer = outcome === "unknown" ? "不会" : String(chosen == null ? "" : chosen);
    currentNotebookQuestion.outcome = outcome;
    currentNotebookQuestion.feedback = "";
    announceNotebookSnapshot();
  }

  function noteNotebookFeedback() {
    if (!currentNotebookQuestion) return;
    const node = $("feedback");
    if (node && node.classList.contains("show")) {
      const visible = node.cloneNode(true);
      visible.querySelectorAll("button, a, [hidden], [aria-hidden='true']").forEach((n) => n.remove());
      visible.querySelectorAll("br").forEach((n) => n.replaceWith(document.createTextNode("\n")));
      visible.querySelectorAll("div, p, li, section, h1, h2, h3, summary").forEach((n) => n.appendChild(document.createTextNode("\n")));
      currentNotebookQuestion.feedback = visible.textContent.replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
    }
    announceNotebookSnapshot();
  }

  function missBandFor(prog) {
    const api = window.QuizMarioNotebook;
    if (!prog || !api || typeof api.missBand !== "function" || typeof api.errors !== "function") return null;
    try {
      const band = api.missBand(api.errors(prog));
      if (!band || (band.tone !== "green" && band.tone !== "yellow" && band.tone !== "red")) return null;
      return band;
    } catch (_) {
      return null;
    }
  }

  function missWordHtml(word, prog) {
    const safe = escapeHtml(word == null ? "" : word);
    const band = missBandFor(prog);
    if (!band) return safe;
    return '<span class="miss-word miss-' + band.tone + '">' + safe + "</span>";
  }

  function paintHeadword(el, text, band) {
    if (!el) return;
    if (!band) {
      el.textContent = text == null ? "" : text;
      return;
    }
    el.innerHTML = '<span class="miss-word miss-' + band.tone + '">' + escapeHtml(text == null ? "" : text) + "</span>";
  }

  /** English headword currently on screen, or empty when speaking it would reveal a hidden answer. */
  function headwordOnScreen() {
    const play = $("screen-play");
    const row = $("card-speak");
    if (!play || !play.classList.contains("active") || !row || row.hidden) return "";
    const control = row.querySelector(".word-replay");
    return control ? control.getAttribute("data-say") || "" : "";
  }

  function showCardSpeechStatus(state) {
    const status = $("card-speech-status");
    if (!status) return;
    const word = headwordOnScreen();
    let note = "";
    if (word && state) {
      if (state.blockedText === word) note = "点「再听一次」播放发音。";
      else if (state.status === "error" || state.status === "unavailable") note = state.message;
    }
    status.textContent = note;
    status.hidden = !note;
  }

  function fillCardContent() {
    clearCollocChrome();
    updatePracticeUniverseLinks();
    const meaningMode = sessionDirection === "meaning";
    const facing = promptFacing();
    const promptLabel = $("prompt-label");
    if (promptLabel) promptLabel.textContent = facing.label;
    const promptMain = $("prompt-main");
    const prog = getProg(currentCard.key);
    const showEnglish = sessionDirection === "meaning" || sessionDirection === "polysemy";
    const band = missBandFor(prog);
    paintHeadword(promptMain, facing.main, showEnglish ? band : null);
    renderPromptIpa(currentCard && currentCard.ipa);
    const filled = Math.floor(prog.mastery || 0);
    const starsHtml =
      '<span class="mastery-star-anim">' +
      "★".repeat(filled) +
      "☆".repeat(3 - filled) +
      "</span>";
    const bandHtml = band
      ? '<span class="miss-label miss-' + band.tone + '">' + escapeHtml(band.label) + "</span>"
      : "";
    const metaBits = [];
    const now = Date.now();
    let srsTag;
    if (SRS.isMasteredCard(prog)) srsTag = isDue(prog, now) ? "已学会 · 到期" : "已学会";
    else if (isNewCard(prog)) srsTag = "新词 New";
    else if (isDue(prog, now)) srsTag = "到期 Due";
    else if (SRS.isSolidCard(prog)) srsTag = "已巩固 · " + formatDue(prog);
    else if (isLearning(prog)) srsTag = "学习中 Learning";
    else srsTag = formatDue(prog);
    metaBits.unshift(srsTag);
    if (currentCard.pos) metaBits.push(currentCard.pos);
    if (sessionDirection === "spelling") metaBits.push("键入拼写 · 不计入通关");
    if (sessionDirection === "polysemy") metaBits.push("一词多义 · 不计入通关");
    let hint = "";
    if (sessionDirection === "polysemy") {
      hint = currentCard.senseContext || "";
    } else if (meaningMode) {
      if (currentCard.example_en && !isPlaceholderExample(currentCard.example_en)) {
        hint = softenHint(currentCard.example_en, currentCard.word);
      }
    } else {
      hint = hintForCard(currentCard);
    }
    const exampleZh = !meaningMode && sessionDirection !== "polysemy" && currentCard.example_zh ? "  ·  例：" + escapeHtml(currentCard.example_zh) : "";
    const hintEl = $("prompt-hint");
    if (hintEl) {
      hintEl.innerHTML =
        starsHtml +
        (bandHtml ? "  ·  " + bandHtml : "") +
        (metaBits.length ? "  ·  " + escapeHtml(metaBits.join(" · ")) : "") +
        (hint ? "  ·  hint: " + escapeHtml(hint) : "") +
        exampleZh;
    }
    const queueEl = $("play-queue");
    if (queueEl) queueEl.textContent = String(queue.length + requeueSoon.length);
    updateProgress();
    renderChoices();
    renderCardSpeech();
    renderRelated(false);
    lemmaNotebookQuestion = null;
    captureNotebookQuestion();
  }

  function stopChallenge() {
    challengeActive = false;
    if (challengeTimer) {
      clearInterval(challengeTimer);
      challengeTimer = null;
    }
    renderChallengeTimer();
  }

  function renderChallengeTimer() {
    const wrap = $("challenge-clock");
    const el = $("challenge-timer");
    if (!wrap || !el) return;
    if (!challengeActive || challengeFailed) {
      wrap.hidden = true;
      el.textContent = "";
      el.classList.remove("warn");
      return;
    }
    const left = challengeDeadline - Date.now();
    wrap.hidden = false;
    el.textContent = SRS.formatChallengeClock(left);
    el.classList.toggle("warn", left > 0 && left <= MIN_MS);
    wrap.setAttribute("aria-label", "挑战剩余 " + el.textContent);
  }

  function beginChallenge() {
    challengeFailed = false;
    stopChallenge();
    if (sessionStartedClear) {
      renderChallengeTimer();
      return;
    }
    challengeActive = true;
    challengeDeadline = Date.now() + SRS.CHALLENGE_MS;
    renderChallengeTimer();
    challengeTimer = setInterval(tickChallenge, 250);
  }

  function tickChallenge() {
    if (!challengeActive || challengeFailed) return;
    renderChallengeTimer();
    const outcome = SRS.evaluateChallenge({
      active: true,
      startedClear: sessionStartedClear,
      deadline: challengeDeadline,
      cleared: isLevelClear(currentLevel),
    }, Date.now());
    if (outcome === "success") onLevelClear();
    else if (outcome === "fail") failChallenge();
  }

  function failChallenge() {
    if (challengeFailed || !challengeActive) return;
    if (isLevelClear(currentLevel)) {
      onLevelClear();
      return;
    }
    challengeFailed = true;
    playGen += 1;
    stopChallenge();
    queue = [];
    requeueSoon.length = 0;
    pendingRate = false;
    awaiting = true;
    const mins = Math.round(SRS.CHALLENGE_MS / MIN_MS);
    const msg = $("fail-msg");
    if (msg) msg.textContent = mins + " 分钟到了。这组还没通关。错词会再出现，再试一次即可。";
    const banner = $("fail-banner");
    if (banner) {
      banner.hidden = false;
      banner.textContent = SRS.pickChallengeLine("fail", rollChallenge());
    }
    showScreen("fail");
    showCrowPass();
    playChallengeCue("fail");
  }

  function nextCard() {
    cancelOralOutput();
    collocFlow.abandon();
    clearCollocChrome();
    clearRateDock();
    if (challengeFailed) return;
    const play = $("screen-play");
    if (!play || !play.classList.contains("active")) return;
    const gen = playGen;
    injectRequeues();
    // Keep the previous prompt on screen during the exit animation. Do not
    // grade or swap currentCard until the new card is painted, or a fast tap
    // answers the next word against the previous Chinese prompt.
    awaiting = true;
    pendingAttempt = null;
    setUnknownVisible(false);
    const fb = $("feedback");
    if (fb) {
      fb.innerHTML = "";
      fb.className = "";
    }

    if (challengeActive) {
      const outcome = SRS.evaluateChallenge({
        active: true,
        startedClear: sessionStartedClear,
        deadline: challengeDeadline,
        cleared: isLevelClear(currentLevel),
      }, Date.now());
      if (outcome === "fail") {
        failChallenge();
        return;
      }
    }

    if (sessionKind !== "level") {
      if (queue.length === 0 && requeueSoon.length) {
        for (let i = requeueSoon.length - 1; i >= 0; i--) {
          const again = requeueSoon[i].card;
          requeueSoon.splice(i, 1);
          if (again && !queue.some((c) => c.key === again.key)) queue.unshift(again);
        }
      }
      if (queue.length === 0 && requeueSoon.length === 0) {
        finishQueueSession();
        return;
      }
    } else {
      const endSet = SRS.shouldEndSet({
        ready: isLevelClear(currentLevel),
        startedClear: sessionStartedClear,
        queueEmpty: queue.length === 0,
        requeueEmpty: requeueSoon.length === 0,
      });
      if (endSet) {
        queue = [];
        requeueSoon.length = 0;
        onLevelClear();
        return;
      }

      if (queue.length === 0) {
        queue = buildQueue(currentLevel);
        // Drop cards already seen this session if we still have unseen due/new
        if (!queue.length) {
          if (isLevelClear(currentLevel)) {
            onLevelClear();
            return;
          }
          // Nothing due: offer a short early-review slice or clear
          const words = LEVELS[currentLevel - 1] || [];
          const now = Date.now();
          const upcoming = words
            .map((w, idx) => enrichItem(w, currentLevel - 1, idx))
            .filter((it) => {
              const p = getProg(it.key);
              return !isNewCard(p) && p.due > now;
            })
            .sort((a, b) => a.dueAt - b.dueAt)
            .slice(0, 5);
          if (upcoming.length) queue = upcoming;
          else {
            // Do not call onLevelClear here. 巩固 0/40 is not a pass, and that
            // screen's Next set / Home loop never deals another question.
            const pool = words.map((w, idx) => enrichItem(w, currentLevel - 1, idx));
            const fallbackBudget = Math.max(1, Practice.newWordBudget({
              beginner: Practice.isBeginner(countSeenCards()),
              dueCount: 0,
              mode: sessionMode,
              newAvailable: pool.length,
            }));
            const fresh = pool.filter((it) => isNewCard(getProg(it.key))).slice(0, fallbackBudget);
            queue = fresh.length ? fresh : pool.slice(0, fallbackBudget);
            if (!queue.length) {
              showScreen("home");
              return;
            }
          }
        }
      }
    }

    const card = queue.shift();
    if (card && card.levelIdx != null) currentLevel = card.levelIdx + 1;
    stepCounter += 1;
    sessionSeen += 1;

    const box = $("prompt-box");
    // A click that deals the next card still has user activation. Speak the
    // headword in that turn; the entrance animation must not be the only chance,
    // because a later timer is outside the gesture on phones.
    let spokeThisCard = false;
    if (!firstCardOfSession && card) {
      try {
        if (navigator.userActivation && navigator.userActivation.isActive) {
          const held = currentCard;
          currentCard = card;
          try { spokeThisCard = maybeSpeakPrompt() === true; }
          finally { currentCard = held; }
        }
      } catch (_) { spokeThisCard = false; }
    }
    const doEnter = () => {
      if (gen !== playGen || challengeFailed) return;
      // Silence the previous word before a spelling card, then speak the new one
      // on a later turn so cancel() cannot clip the first syllable.
      // Skip that stop when this card's headword is already the queued read.
      if (!spokeThisCard) stopTeachingSpeech();
      currentCard = card;
      cardShownAt = Date.now();
      awaiting = false;
      fillCardContent();
      if (!spokeThisCard) maybeSpeakPrompt();
      animRestart(box, "card-enter");
      clearAnim(box, "card-enter", 420);
      firstCardOfSession = false;
    };

    if (firstCardOfSession) {
      doEnter();
    } else {
      animRestart(box, "card-exit");
      setTimeout(() => {
        box.classList.remove("card-exit");
        doEnter();
      }, 260);
    }
  }

  function softenHint(example, word) {
    const api = window.QuizMarioCloze;
    if (api && typeof api.blankExample === "function") return api.blankExample(example, word);
    return example == null ? "" : String(example);
  }

  function isPlaceholderExample(example) {
    const api = window.QuizMarioCloze;
    if (api && typeof api.isPlaceholderExample === "function") return api.isPlaceholderExample(example);
    return !example || /junior-high English sentence/i.test(example) ||
      /^Please .+ carefully during the lesson\.?$/i.test(example) ||
      /^I saw a .+ near the /i.test(example) ||
      /^Please listen .+ in class\.?$/i.test(example) ||
      /^It feels .+ at the /i.test(example) ||
      /^There is a .+ in our classroom\.?$/i.test(example);
  }

  /** Prefer a blanked real example; never show a placeholder template as the hint. */
  function hintForCard(card) {
    if (!card) return "";
    if (card.example_en && !isPlaceholderExample(card.example_en)) {
      return softenHint(card.example_en, card.word);
    }
    if (card.meaning_zh) return "意思：" + card.meaning_zh;
    if (card.scene) return String(card.scene).split("·")[0].trim();
    return "";
  }

  /**
   * 本组进度. A graduated card (review, interval >= 1 day) counts 1.
   * A card recalled once since its last miss counts 0.5, so the bar moves
   * before the second correct. The pass line is still stats.need (80% graduated).
   */
  function setCompletionPercent(stats) {
    const total = stats && stats.total ? stats.total : 0;
    if (!total) return 0;
    const credit = stats && stats.credit != null ? stats.credit : (stats.solid || 0);
    return Math.max(0, Math.min(100, Math.round((credit / total) * 100)));
  }

  function updateProgress() {
    if (sessionKind === "due" || sessionKind === "wrongbook" || sessionKind === "must" || sessionKind === "spelling") {
      const left = queue.length + requeueSoon.length + (currentCard ? 1 : 0);
      const total = Math.max(sessionTarget, left, 1);
      const done = Math.max(0, Math.min(total, total - left));
      const pct = Math.round((done / total) * 100);
      const modeLabel = queueModeLabel(sessionKind);
      const bar = $("play-progress");
      if (bar) bar.style.width = pct + "%";
      const pctEl = $("set-progress-pct");
      if (pctEl) pctEl.textContent = "剩 " + left;
      const barWrap = $("set-progress-bar");
      if (barWrap) {
        barWrap.setAttribute("aria-valuenow", String(pct));
        barWrap.setAttribute("aria-valuetext", modeLabel + " 剩余 " + left);
      }
      const label = $("set-progress-label");
      if (label) label.textContent = modeLabel;
      return;
    }
    const s = levelClearStats(currentLevel);
    const pct = setCompletionPercent(s);
    const bar = $("play-progress");
    if (bar) bar.style.width = pct + "%";
    const pctEl = $("set-progress-pct");
    if (pctEl) pctEl.textContent = pct + "%";
    const barWrap = $("set-progress-bar");
    if (barWrap) {
      barWrap.setAttribute("aria-valuenow", String(pct));
      barWrap.setAttribute("aria-valuetext", "本组进度 " + pct + "%");
    }
    const label = $("play-clear-label");
    if (label) {
      label.textContent = s.ready
        ? "通关完成 · 本组进度 " + pct + "%"
        : ("本组进度 " + pct + "% · 巩固 " + s.solid + "/" + s.need);
    }
  }

  function normalizeAnswer(s) {
    return String(s || "")
      .trim()
      .toLowerCase()
      .replace(/[’‘]/g, "'")
      .replace(/\s+/g, " ")
      .replace(/[.,!?;:]+$/g, "");
  }

  function answersMatch(input, expected) {
    const a = normalizeAnswer(input);
    const b = normalizeAnswer(expected);
    if (a === b) return true;
    const stripArt = (x) => x.replace(/^(a|an|the)\s+/, "");
    if (stripArt(a) === stripArt(b)) return true;
    return false;
  }

  function attemptOpts(card, extra) {
    return Object.assign({
      firstTry: !(card && (card._repeat || card._collocAssisted)),
      hintSeen: !!(card && (card._hintSeen || card._collocAssisted)),
      now: Date.now(),
    }, extra || {});
  }

  function setUnknownVisible(on) {
    const b = $("btn-unknown");
    if (!b) return;
    b.hidden = !on;
  }

  function setTypeRowVisible(on) {
    const row = $("type-row");
    if (row) row.hidden = !on;
    const box = $("choices");
    if (on && box) {
      box.hidden = true;
      box.innerHTML = "";
    }
    if (!on) {
      const input = $("answer-input");
      if (input) input.value = "";
    }
  }

  function setCardSpeakVisible(on) {
    const row = $("card-speak");
    if (!row) return;
    if (!on) {
      row.hidden = true;
      row.innerHTML = "";
      showCardSpeechStatus(null);
    }
  }

  function clearAnswerSurfaces() {
    const box = $("choices");
    if (box) {
      box.hidden = true;
      box.innerHTML = "";
    }
    setTypeRowVisible(false);
    setUnknownVisible(false);
    setCardSpeakVisible(false);
    hideRelatedRow();
  }

  function submitTypedSpelling() {
    if (awaiting || pendingRate || !currentCard) return;
    if (!Practice.sessionAnswerMode(sessionKind, sessionDirection).typed) return;
    const input = $("answer-input");
    const raw = input ? String(input.value || "") : "";
    if (!String(raw).trim()) return;
    const correct = currentCard.word;
    const ok = answersMatch(raw, correct) || (currentCard.accepted_spellings || []).some((form) => answersMatch(raw, form));
    grade(ok, false, raw, ok ? "correct" : "wrong");
  }

  function renderTypedSpelling() {
    const box = $("choices");
    if (box) {
      box.hidden = true;
      box.innerHTML = "";
    }
    setTypeRowVisible(true);
    setUnknownVisible(true);
    const check = $("btn-check-spelling");
    if (check) check.disabled = false;
    const input = $("answer-input");
    if (input) {
      input.value = "";
      input.disabled = false;
      try { input.focus({ preventScroll: true }); } catch (_) {
        try { input.focus(); } catch (_) {}
      }
    }
  }

  /**
   * Meaning/challenge prompts show manual 读单词 and 读例句 controls.
   * Spelling and other ZH→EN modes hide both buttons until the answer is on screen,
   * so 读例句 cannot leak the headword. The hint on screen stays blanked.
   */
  function renderCardSpeech(revealed) {
    renderOralOutput(revealed);
    const collocation = currentCard && Number.isInteger(currentCard.levelIdx) &&
      titleAlwaysUnlocked(setTitle(currentCard.levelIdx + 1));
    renderCoreVerbIpa(collocation && (revealed || sessionDirection === "meaning" || sessionDirection === "polysemy")
      ? currentCard : null);
    const row = $("card-speak");
    if (!row) return;
    const api = window.QuizMarioCloze;
    if (!currentCard || !api || typeof api.cardSpeechPlan !== "function") {
      setCardSpeakVisible(false);
      return;
    }
    const plan = api.cardSpeechPlan(currentCard, sessionDirection, { revealed: !!revealed });
    const parts = [];
    if (plan.autoSpeakWord && currentCard.word) {
      parts.push(replaySpeakButton(currentCard.word));
    }
    if (plan.exampleSay) {
      parts.push('<button type="button" class="speak-btn" data-say="' + escapeHtml(plan.exampleSay) + '" data-say-kind="example">🔊 读例句</button>');
    }
    if (plan.showWord && currentCard.word) {
      parts.push(slowSpeakButton(currentCard.word, "word"));
    } else if (plan.exampleSay) {
      parts.push(slowSpeakButton(plan.exampleSay, "example"));
    }
    if (!parts.length) {
      setCardSpeakVisible(false);
      return;
    }
    row.hidden = false;
    row.innerHTML = parts.join("");
    showCardSpeechStatus(wordSpeech && wordSpeech.getState());
  }

  function relatedApi() {
    return window.QuizMarioRelated || null;
  }

  function relatedTrackIndex() {
    const api = relatedApi();
    if (!api || typeof api.indexTrack !== "function") return null;
    const bank = findTrack(currentTrack);
    const links = (bank && bank.linkCards) || [];
    let loadedSets = 0;
    for (let i = 0; i < LEVELS.length; i++) if (Array.isArray(LEVELS[i])) loadedSets++;
    const stamp = LEVELS.length + ":" + loadedSets + ":" + links.length;
    if (relatedIndexLevels !== LEVELS || relatedIndexStamp !== stamp) {
      relatedIndexLevels = LEVELS;
      relatedIndexStamp = stamp;
      try {
        const map = new Map();
        for (let i = 0; i < links.length; i++) {
          const row = links[i];
          if (!row || !row.word) continue;
          const key = api.norm(row.word.word);
          if (!key || map.has(key)) continue;
          map.set(key, { levelIdx: row.levelIdx, word: row.word });
        }
        const fromSets = api.indexTrack(LEVELS);
        fromSets.forEach((value, key) => {
          const prev = map.get(key);
          if (!prev || value.levelIdx < prev.levelIdx) map.set(key, value);
        });
        relatedIndex = map;
      } catch (_) { relatedIndex = null; }
    }
    return relatedIndex;
  }

  function hideRelatedRow() {
    const row = $("card-related");
    if (!row) return;
    row.hidden = true;
    while (row.firstChild) row.removeChild(row.firstChild);
  }

  function renderRelated(revealed) {
    const row = $("card-related");
    if (!row) return;
    try {
      const api = relatedApi();
      const gate = collocFlow.phase() === "gate" ? collocFlow.gate() : null;
      const show = !!(api && currentCard && typeof api.visible === "function"
        && api.visible(currentCard, sessionDirection, revealed));
      if (!api || !currentCard || (!show && !gate)) {
        hideRelatedRow();
        return;
      }
      let items = api.lemmas(currentCard);
      if (gate && gate.primary && gate.primary.lemma) {
        const skip = api.norm(gate.primary.lemma);
        items = items.filter((item) => api.norm(item) !== skip);
      }
      if (!items.length) {
        hideRelatedRow();
        return;
      }
      const index = relatedTrackIndex();
      const here = currentCard.levelIdx != null ? currentCard.levelIdx : (currentLevel - 1);
      hideRelatedRow();
      row.hidden = false;
      row.setAttribute("role", "group");
      row.setAttribute("aria-label", "相关词");
      const label = document.createElement("span");
      label.className = "related-label";
      label.setAttribute("aria-hidden", "true");
      label.textContent = "相关词";
      row.appendChild(label);
      for (let i = 0; i < items.length; i++) {
        const lemma = items[i];
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "related-chip";
        btn.textContent = lemma;
        btn.setAttribute("data-related", lemma);
        let hit = null;
        try {
          hit = index && typeof api.lookup === "function" ? api.lookup(index, lemma) : null;
        } catch (_) {
          hit = null;
        }
        if (hit && hit.levelIdx === here) btn.classList.add("is-here");
        else if (!hit) btn.classList.add("is-plain");
        btn.setAttribute("aria-label", hit ? ("相关词 " + lemma) : ("相关词 " + lemma + "，词库里没有单独词条"));
        btn.title = "查看词库里的 " + lemma;
        row.appendChild(btn);
      }
    } catch (_) {
      hideRelatedRow();
    }
  }

  function relatedPeekEl() {
    return $("related-peek");
  }

  function closeRelatedPeek() {
    const peek = relatedPeekEl();
    if (!peek) return;
    const wasOpen = !peek.hidden;
    peek.hidden = true;
    peek.removeAttribute("data-copy");
    const card = peek.querySelector(".related-peek-card");
    if (card) card.classList.remove("is-here");
    if (wasOpen) cancelSpeech();
  }

  function closeRelatedPeekOnKey(e) {
    const peek = relatedPeekEl();
    if (!peek || peek.hidden) return false;
    if (e && e.key === "Escape") {
      e.preventDefault();
      closeRelatedPeek();
    }
    return true;
  }

  function setRelatedPeekText(id, text, hideIfEmpty) {
    const el = $(id);
    if (!el) return;
    const value = text == null ? "" : String(text);
    el.textContent = value;
    if (hideIfEmpty) el.hidden = !value;
  }

  function openRelatedPeek(lemma) {
    const peek = relatedPeekEl();
    if (!peek) return;
    const text = String(lemma || "").trim();
    if (!text) return;
    try {
      const api = relatedApi();
      const index = relatedTrackIndex();
      const hit = api && index && typeof api.lookup === "function" ? api.lookup(index, text) : null;
      const surface = hit && hit.word && hit.word.word ? hit.word.word : text;
      const gloss = hit && hit.word && hit.word.meaning_zh ? String(hit.word.meaning_zh) : "";
      const pos = hit && hit.word && hit.word.pos ? String(hit.word.pos) : "";
      const exampleEn = hit && hit.word && hit.word.example_en ? String(hit.word.example_en) : "";
      const exampleZh = hit && hit.word && hit.word.example_zh ? String(hit.word.example_zh) : "";
      const here = currentCard && currentCard.levelIdx != null ? currentCard.levelIdx : (currentLevel - 1);
      const inSet = !!(hit && hit.levelIdx === here);
      setRelatedPeekText("related-peek-word", surface, false);
      setRelatedPeekText("related-peek-ipa", hit && hit.word && hit.word.ipa ? String(hit.word.ipa) : "", true);
      setRelatedPeekText(
        "related-peek-meaning",
        gloss ? ((pos ? pos + " · " : "") + gloss) : "当前词库里没有这个词条",
        false
      );
      setRelatedPeekText(
        "related-peek-example",
        exampleEn ? (exampleEn + (exampleZh ? " " + exampleZh : "")) : "",
        true
      );
      let where = "可以复制这个词，稍后再查";
      if (hit) {
        let title = "";
        try { title = setTitle(hit.levelIdx + 1); } catch (_) { title = ""; }
        where = inSet
          ? ("就在本组" + (title ? " · " + title : ""))
          : ("在「" + (title || "词库") + "」");
      }
      setRelatedPeekText("related-peek-where", where, false);
      setRelatedPeekText("related-peek-status", "", false);
      const sheet = peek.querySelector(".related-peek-card");
      if (sheet) sheet.classList.toggle("is-here", inSet);
      peek.setAttribute("data-copy", surface);
      peek.hidden = false;
      const close = $("related-peek-close");
      if (close && typeof close.focus === "function") {
        try { close.focus(); } catch (_) {}
      }
      speakTeaching(surface, { example: false, gesture: true });
    } catch (_) {
      closeRelatedPeek();
    }
  }

  function copyRelatedLemma() {
    const peek = relatedPeekEl();
    const status = $("related-peek-status");
    const text = peek ? String(peek.getAttribute("data-copy") || "") : "";
    const done = (ok) => {
      if (status) status.textContent = ok ? "已复制" : (text ? "没复制成，可以长按上面的单词" : "没有可复制的词");
    };
    if (!text) {
      done(false);
      return;
    }
    const fallback = () => {
      try {
        const ta = document.createElement("textarea");
        ta.value = text;
        ta.setAttribute("readonly", "");
        ta.style.position = "fixed";
        ta.style.left = "-9999px";
        document.body.appendChild(ta);
        ta.select();
        const ok = document.execCommand("copy");
        ta.remove();
        done(!!ok);
      } catch (_) {
        done(false);
      }
    };
    try {
      if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
        navigator.clipboard.writeText(text).then(() => done(true)).catch(fallback);
        return;
      }
    } catch (_) {}
    fallback();
  }

  function bindRelatedUi() {
    document.addEventListener("click", (e) => {
      const chip = e.target && e.target.closest && e.target.closest(".related-chip");
      if (!chip) return;
      e.preventDefault();
      openRelatedPeek(chip.getAttribute("data-related") || "");
    });
    const peek = relatedPeekEl();
    if (peek) {
      peek.addEventListener("click", (e) => {
        if (e.target === peek) closeRelatedPeek();
      });
    }
    const copyBtn = $("related-peek-copy");
    if (copyBtn) copyBtn.addEventListener("click", () => copyRelatedLemma());
    const closeBtn = $("related-peek-close");
    if (closeBtn) closeBtn.addEventListener("click", () => closeRelatedPeek());
  }

  /** Read the displayed headword on each appearance. Example lines stay on 读例句. */
  function maybeSpeakPrompt(revealed, opts) {
    opts = opts || {};
    const api = window.QuizMarioCloze;
    if (!currentCard || !api || typeof api.cardSpeechPlan !== "function") return false;
    const plan = api.cardSpeechPlan(currentCard, sessionDirection, { revealed: !!revealed });
    if (!plan.autoSpeakWord || !currentCard.word) return false;
    // Card entry has already stopped the previous request in doEnter().
    // Headword only: example lines stay on the manual 读例句 button.
    if (revealed) stopTeachingSpeech();
    const teach = { example: false };
    if (opts.preserveVo) teach.preserveVo = true;
    if (typeof opts.onDone === "function") teach.onDone = opts.onDone;
    try { return speakTeaching(currentCard.word, teach) === true; } catch (_) { return false; }
  }

  function bumpPractice(bucket, good) {
    if (!save.practice || typeof save.practice !== "object") {
      save.practice = { meaning: { n: 0, good: 0 }, spelling: { n: 0, good: 0 }, hint: { n: 0, good: 0 } };
    }
    const row = save.practice[bucket] || (save.practice[bucket] = { n: 0, good: 0 });
    row.n += 1;
    if (good) row.good += 1;
  }

  function rememberWrongWord(word) {
    if (!word || sessionWrongs.indexOf(word) !== -1) return;
    sessionWrongs.push(word);
  }

  function ipaLine(card) {
    if (!card || !card.ipa) return "";
    return '<div class="fb-ipa">' + escapeHtml(card.ipa) + "</div>";
  }

  function feedbackHtml(view) {
    return (view && view.lines || []).map((line) => '<div class="fb-meta">' + escapeHtml(line) + "</div>").join("");
  }

  function extraExampleHtml(card) {
    if (!SenseExamples || !card || typeof SenseExamples.extrasFor !== "function") return "";
    const rows = SenseExamples.extrasFor(card.word);
    if (!rows || !rows.length) return "";
    const row = rows[0];
    return '<div class="fb-ex">补充例句：' + escapeHtml(row.example_en || "") + " " + escapeHtml(row.example_zh || "") + "</div>";
  }

  function viewFor(outcome, chosen, dueLabel, signal) {
    return FB.describeAttempt({
      word: currentCard.word,
      meaning: currentCard.meaning_zh,
      direction: sessionDirection,
      outcome: outcome,
      picked: chosen || "",
      hintSeen: !!(currentCard && currentCard._hintSeen),
      dueLabel: dueLabel,
      spellingSignal: signal,
      recentWrongs: sessionWrongs.slice(),
    });
  }

  function gradeSpelling(correct, chosen, outcome) {
    awaiting = true;
    setUnknownVisible(false);
    renderCardSpeech(true);
    const input = $("answer-input");
    if (input) input.disabled = true;
    const check = $("btn-check-spelling");
    if (check) check.disabled = true;
    const kind = outcome || (correct ? "correct" : "wrong");
    const prog = getProg(currentCard.key);
    // Live 拼写 is always typed. Legacy MC scores stay in spelling.mc via Practice.
    const noted = Practice.noteSpelling(prog, kind, Date.now(), { mode: "typed" });
    if (kind === "wrong" || kind === "unknown") rememberMiss(currentCard, prog, kind === "unknown");
    bumpPractice("spelling", kind === "correct");
    if (kind !== "correct") rememberWrongWord(currentCard.word);
    emitLearnerAnswer(kind === "correct", currentCard, kind === "unknown" ? "" : chosen, kind);
    const fb = $("feedback");
    const view = viewFor(kind, chosen, "", noted.signal);
    const title = kind === "correct" ? "拼写对了" : (kind === "unknown" ? "不会 · 先看答案" : "拼写再想想");
    const indep = noted.independent ? " · 独立拼写" : " · 键入练习";
    if (fb) {
      fb.innerHTML =
        '<div class="fb-title">' + title + indep + "</div>" +
        '<div class="fb-answer">' + missWordHtml(currentCard.word, prog) + " — " + escapeHtml(currentCard.meaning_zh || "") + "</div>" +
        ipaLine(currentCard) +
        feedbackHtml(view) +
        extraExampleHtml(currentCard) +
        speakButtons(currentCard) +
        '<div class="rate-row"><button type="button" class="rate-btn good" id="btn-feedback-continue">' +
        '<span class="rate-zh">继续</span><span class="rate-sub">Continue</span></button></div>';
      fb.className = (kind === "correct" ? "ok" : "bad") + " show";
    }
    renderRelated(true);
    persist();
    const cont = $("btn-feedback-continue");
    if (cont) cont.addEventListener("click", () => {
      if ($("btn-feedback-continue") !== cont) return;
      nextCard();
    });
    const queueEl = $("play-queue");
    if (queueEl) queueEl.textContent = String(queue.length + requeueSoon.length);
    updateProgress();
    noteNotebookFeedback();
    maybeSpeakPrompt(true);
  }

  function grade(correct, easy, chosen, outcome) {
    if (awaiting || !currentCard || pendingRate) return;
    if (/^(loading|requesting|recording|stopping)$/.test(oralPhase)) {
      cancelOralOutput({ keepVisible: true, message: "本次录音已取消，可在查看答案后重新录制。" });
    }
    noteNotebookAnswer(chosen, outcome || (correct ? "correct" : "wrong"));
    if (Practice.sessionAnswerMode(sessionKind, sessionDirection).typed) {
      gradeSpelling(correct, chosen, outcome);
      return;
    }
    // Hold SM-2 until the primary collocation is correct. No related entry falls through.
    if (collocFlow.phase() === "gate") {
      const gateOutcome = outcome || (correct ? "correct" : "wrong");
      recordCollocationAnswer(collocFlow.gate(), gateOutcome, chosen);
      const passed = collocFlow.onCollocAnswer(gateOutcome === "correct") === "complete";
      if (!passed) {
        collocGateRetries += 1;
        showCollocRetry();
        return;
      }
      currentCard._collocAssisted = collocGateRetries > 0;
      correct = true;
      easy = false;
      chosen = "";
      outcome = "correct";
    } else {
      const preview = outcome || (correct ? "correct" : "wrong");
      if (preview === "correct" && sessionDirection === "meaning") {
        const gateEffect = collocFlow.onLemmaCorrect(currentCard, relatedTrackIndex(), sessionDirection);
        if (gateEffect === "open") {
          collocGateRetries = 0;
          currentCard._collocAssisted = false;
          renderCollocGate();
          return;
        }
      }
    }
    awaiting = true;
    restoreLemmaPrompt();
    setUnknownVisible(false);
    renderCardSpeech(true);
    const kind = outcome || (correct ? "correct" : "wrong");
    let pendingRevealKill = false;
    const prog = getProg(currentCard.key);
    const prevMastery = Math.floor(prog.mastery || 0);
    const fb = $("feedback");
    const opts = attemptOpts(currentCard, { outcome: kind, correct: kind === "correct" });
    const nowMs = opts.now;
    const countsClearance = Practice.affectsClearance(sessionKind, sessionDirection);
    if (kind !== "correct") rememberWrongWord(currentCard.word);
    if (countsClearance) {
      if (sessionDirection === "meaning") bumpPractice("meaning", kind === "correct");
      bumpPractice("hint", kind === "correct" && !(currentCard && currentCard._hintSeen));
      logAnswer(kind === "correct", prog, opts);
    } else if (Practice.notePolysemy) {
      Practice.notePolysemy(prog, kind, nowMs);
    }
    if (kind === "correct") {
      pendingAttempt = opts;
      emitLearnerAnswer(true, currentCard, "", "correct", opts);
      // Hype first; SRS waits for Good / Easy
      save.streak += 1;
      killStreak += 1;
      if (save.streak > save.bestStreak) save.bestStreak = save.streak;
      const bonus = Math.min(50, 10 + save.streak * 2);
      save.points += bonus;
      pendingRate = true;

      const goodLabel = countsClearance ? previewScheduleLabel(prog, 1) : "不计入通关";
      const easyLabel = countsClearance ? previewScheduleLabel(prog, 2) : "不计入通关";
      const rateBtn = (id, cls, zh, en, when) =>
        '<button type="button" class="rate-btn ' + cls + '" id="' + id + '">' +
        '<span class="rate-zh">' + zh + "</span>" +
        '<span class="rate-sub">' + en + " · " + escapeHtml(when) + "</span></button>";
      const choiceBox = $("choices");
      if (choiceBox) choiceBox.hidden = true;
      fb.innerHTML =
        '<div class="fb-title">Correct! +' + bonus + " · " + missWordHtml(currentCard.word, prog) + "</div>" +
        ipaLine(currentCard) +
        '<div class="fb-detail">' +
        feedbackHtml(viewFor("correct", "", countsClearance ? "答对后选「记住了」或「太简单」" : "不计入通关", "")) +
        '<div class="fb-meta">' + (countsClearance ? "选下次再练的时间" : "这题不计入通关") + "</div>" +
        mustProgressHtml() +
        speakButtons(currentCard) +
        "</div>";
      fb.className = "ok show";
      showRateDock(
        rateBtn("btn-rate-good", "good", "记住了", "Good", goodLabel) +
        rateBtn("btn-rate-easy", "easy", "太简单", "Easy", easyLabel)
      );
      renderRelated(true);

      flashStage("ok");
      spawnPointsFloater(bonus);
      animRestart($("stat-points"), "points-pop");
      clearAnim($("stat-points"), "points-pop", 450);
      animRestart($("stat-streak"), "bounce");
      clearAnim($("stat-streak"), "bounce", 500);
      const englishPrompt = sessionDirection === "meaning" || sessionDirection === "polysemy";
      if (englishPrompt) {
        // The headword or collocation already played when the card appeared.
        // A correct answer plays only the kill voice, never that word again.
        announceKillStreak();
      } else {
        pendingRevealKill = true;
      }
      persist();

      const bindRate = (id, q) => {
        const el = $(id);
        if (!el) return;
        el.addEventListener("click", () => confirmCorrect(q, prevMastery));
      };
      bindRate("btn-rate-good", 1);
      bindRate("btn-rate-easy", 2);
    } else {
      if (countsClearance) {
        const beforeSnap = snapshotFsrsBefore(prog, nowMs);
        schedule(prog, 0, nowMs, opts);
        emitFSRSRevlog(currentCard, beforeSnap, prog, 1, opts, nowMs);
      }
      if (sessionKind === "must" && currentCard && !cardInWrongBook(currentCard) && (kind === "wrong" || kind === "unknown")) {
        save.mustDayHold = RQ.noteMustDayMiss(save.mustDayHold, currentCard.key, todayKey()).hold;
      }
      if (kind === "wrong" || kind === "unknown") rememberMiss(currentCard, prog, kind === "unknown");
      emitLearnerAnswer(false, currentCard, kind === "unknown" ? "" : chosen, kind);
      save.streak = 0;
      const brokenStreak = killStreak;
      killStreak = 0;
      if (kind === "wrong") {
        if (brokenStreak >= SHUTDOWN_STREAK_MIN) {
          announceShutDown();
        } else {
          hideKillBanner();
        }
        save.points = Math.max(0, save.points - 2);
      } else {
        hideKillBanner();
      }

      const explain =
        currentCard.explain_zh ||
        ("意思是「" + currentCard.meaning_zh + "」。");
      let why =
        "<div class=\"fb-explain\"><b>答案</b> " + missWordHtml(currentCard.word, prog) +
        " — " + escapeHtml(currentCard.meaning_zh) + "</div>" +
        ipaLine(currentCard) +
        "<div class=\"fb-explain\">" + escapeHtml(explain) + "</div>";
      if (currentCard.scene) {
        why += '<div class="fb-meta">场景：' + escapeHtml(currentCard.scene) + "</div>";
      }
      if (!countsClearance) {
        why += '<div class="fb-meta">一词多义单独记，不改变本组通关，也不改这张卡的复习时间。</div>';
      } else if (kind === "unknown") {
        why += '<div class="fb-meta">这题记成「不会」，不算选错。稍后还会再出现。</div>';
      } else {
        why += '<div class="fb-meta">下次 · 约 10 分钟后再练（短间隔 Again）· 本局稍后重现</div>';
      }
      if (sessionKind === "wrongbook" || (sessionKind === "must" && cardInWrongBook(currentCard))) {
        why += '<div class="fb-meta">连续答对三次后移出今日任务，待观察；记录保留</div>';
      }
      why += feedbackHtml(viewFor(kind, chosen, "约 10 分钟后", ""));
      why += extraExampleHtml(currentCard);
      why += '<div class="rate-row"><button type="button" class="rate-btn good" id="btn-feedback-continue">' +
        '<span class="rate-zh">继续</span><span class="rate-sub">Continue</span></button></div>';
      const title = kind === "unknown" ? "不会 · 先看答案" : "再想想 Not yet";
      fb.innerHTML = '<div class="fb-title">' + title + "</div>" + speakButtons(currentCard) + why;
      fb.className = "bad show";
      renderRelated(true);

      flashStage("bad");
      animRestart($("prompt-box"), "shake");
      clearAnim($("prompt-box"), "shake", 500);

      // One later repeat. Inserting into both queue and requeueSoon counted
      // the miss twice (题数 +2) and dealt the same word twice.
      // The repeat already saw the answer, so it cannot count as a clean recall.
      const alreadyWaiting = requeueSoon.some((r) => r.card && r.card.key === currentCard.key)
        || queue.some((c) => c.key === currentCard.key && c._repeat);
      if (countsClearance && !alreadyWaiting) {
        const delay = 1 + Math.floor(Math.random() * 2);
        requeueSoon.push({
          appearAt: stepCounter + delay,
          card: { ...currentCard, _repeat: true, _hintSeen: true },
        });
      }
      persist();
      const cont = $("btn-feedback-continue");
      if (cont) cont.addEventListener("click", () => {
        if ($("btn-feedback-continue") !== cont) return;
        nextCard();
      });
    }
    $("play-queue").textContent = String(queue.length + requeueSoon.length);
    updateProgress();
    noteNotebookFeedback();
    if (pendingRevealKill) {
      // 今日必练 and other ZH→EN cards: the headword is first heard at reveal.
      // Read it once, then the kill voice. Autoplay must not stop that clip.
      let spoke = false;
      try {
        spoke = maybeSpeakPrompt(true, { preserveVo: true, onDone: announceKillStreak }) === true;
      } catch (_) {
        spoke = false;
      }
      if (!spoke) announceKillStreak();
    } else if (kind !== "correct") {
      // Wrong-answer reveal may read the headword, but must not cut Shut down.
      try { maybeSpeakPrompt(true, { preserveVo: true }); } catch (_) {}
    }
  }

  function nextAfterFeedback() {
    const generation = playGen;
    setTimeout(() => { if (generation === playGen) nextCard(); }, 700);
  }

  function confirmCorrect(quality, prevMastery) {
    if (!pendingRate || !currentCard) return;
    clearRateDock();
    pendingRate = false;
    if (!Practice.affectsClearance(sessionKind, sessionDirection)) {
      pendingAttempt = null;
      const fb = $("feedback");
      const qName = quality === 2 ? "太简单" : "记住了";
      if (fb) {
        fb.innerHTML =
          '<div class="fb-title">Correct · ' + qName + "</div>" +
          '<div class="fb-answer">' + missWordHtml(currentCard.word, peekProg(currentCard.key)) + "</div>" +
          ipaLine(currentCard) +
          '<div class="fb-meta">一词多义单独记，不改变本组通关。</div>';
        fb.className = "ok show";
      }
      persist();
      updateProgress();
      nextAfterFeedback();
      return;
    }
    const prog = getProg(currentCard.key);
    const opts = pendingAttempt || attemptOpts(currentCard, { outcome: "correct", correct: true });
    pendingAttempt = null;
    const nowMs = opts.now || Date.now();
    const rating = quality === 2 ? 4 : 3;
    const beforeSnap = snapshotFsrsBefore(prog, nowMs);
    schedule(prog, quality === 2 ? 2 : 1, nowMs, opts);
    emitFSRSRevlog(currentCard, beforeSnap, prog, rating, opts, nowMs);
    if (sessionKind === "must" && currentCard.fromAls && opts.firstTry && !opts.hintSeen) {
      prog.alsReviewThrough = Math.max(prog.alsReviewThrough || 0, currentCard.alsReviewAt);
    }
    let bookNote = "";
    if ((sessionKind === "wrongbook" || (sessionKind === "must" && cardInWrongBook(currentCard))) && currentCard) {
      const res = RQ.noteWrongBookCorrect(
        ensureWrongBook(),
        RQ.lemmaKey(currentTrack, currentCard.word),
        notebookErrors(prog),
        { day: todayKey() }
      );
      const need = RQ.WRONG_BOOK_GRADUATE || 2;
      bookNote = res.graduated
        ? '<div class="fb-meta">红/黄错词连续答对 ' + need + " 次，移出今日任务，待观察；记录保留</div>"
        : '<div class="fb-meta">红/黄错词连续答对 ' + res.streak + "/" + need + "</div>";
    } else if (sessionKind === "must" && (RQ.needsMustStreak(currentCard) || !opts.firstTry || opts.hintSeen)) {
      const held = RQ.noteMustDayCorrect(save.mustDayHold, currentCard.key, todayKey());
      save.mustDayHold = held.hold;
      bookNote = held.held
        ? '<div class="fb-meta">已按 FSRS 排程移出今日必练</div>'
        : '<div class="fb-meta">连续答对 ' + held.streak + "/" + (RQ.DUE_PASS_GRADUATE || 1) + "</div>";
    }
    const fb = $("feedback");
    const qName = quality === 2 ? "太简单" : "记住了";
    fb.innerHTML =
      '<div class="fb-title">Correct · ' + qName + "</div>" +
      '<div class="fb-answer">' + missWordHtml(currentCard.word, prog) + "</div>" +
      feedbackHtml(viewFor("correct", "", formatDue(prog), "")) +
      '<div class="fb-meta">下次见 · ' + escapeHtml(formatDue(prog)) + "</div>" +
      extraExampleHtml(currentCard) +
      bookNote;
    fb.className = "ok show";

    const newMastery = Math.floor(prog.mastery || 0);
    if (newMastery > (prevMastery || 0)) {
      animRestart($("prompt-box"), "mastery-glow");
      clearAnim($("prompt-box"), "mastery-glow", 750);
      animRestart($("stat-mastered"), "points-pop");
      clearAnim($("stat-mastered"), "points-pop", 450);
    }

    // Frontier only. An early 固定搭配 clear must not open the vocab sets in between.
    if (isLevelClear(currentLevel)) advanceFrontier(currentLevel);
    // The official 「今日必练清空了」 screen runs later, after a timer, and only
    // while the play screen is still up. A sync remount can send the student
    // home before that. Write the clear on this answer, in the same save.
    if (sessionKind === "must") {
      noteMustCardProgress(currentCard, nowMs);
      const leftNow = mustPracticeItems(nowMs).length;
      const round = RQ.noteMustRoundEnd(save.mustPractice, todayKey(nowMs), leftNow, nowMs);
      if (round.cleared) save.mustPractice = round.record;
    }
    persist();
    updateProgress();
    nextAfterFeedback();
  }

  function recordCollocationAnswer(gate, outcome, chosen) {
    if (!UniverseProgress || !gate || !gate.primary) return;
    const phrase = gate.primary;
    const firstTry = collocGateRetries === 0 && !(currentCard && currentCard._repeat);
    const hintSeen = collocGateRetries > 0 || !!(currentCard && currentCard._hintSeen);
    const noted = UniverseProgress.recordCollocation(save, {
      track: currentTrack, levelIdx: phrase.levelIdx, word: phrase.lemma,
      outcome: outcome, firstTry: firstTry, hintSeen: hintSeen, now: Date.now(),
    });
    if (outcome === "wrong") rememberMiss({word:phrase.lemma,key:noted.key,levelIdx:phrase.levelIdx,meaning_zh:phrase.gloss}, save.cards[noted.key]);
    const LE = learnerEvents();
    if (LE && typeof LE.record === "function") {
      try { LE.record({
        event_type: outcome === "correct" ? LE.TYPES.CORRECT : LE.TYPES.WRONG,
        headword: phrase.lemma, item_id: noted.key, track: currentTrack,
        gloss_zh: phrase.gloss, outcome: outcome, answer: chosen || "",
        evidence_kind: "mc_recognition", task_direction: "meaning", independent: noted.independent,
      }); } catch (_) {}
    }
    persist();
  }

  function bindCollocFlow() {
    const api = window.QuizMarioRelated;
    if (api && typeof api.createCollocGate === "function") return api.createCollocGate();
    return {
      phase: function () { return "idle"; },
      gate: function () { return null; },
      onLemmaCorrect: function () { return "complete"; },
      onCollocAnswer: function () { return "ignore"; },
      abandon: function () {},
    };
  }

  function clearCollocChrome() {
    const box = $("prompt-box");
    if (!box) return;
    box.classList.remove("is-colloc-gate");
    box.removeAttribute("data-colloc-gate");
  }

  function restoreLemmaPrompt() {
    const box = $("prompt-box");
    const wasGate = !!(box && box.classList.contains("is-colloc-gate"));
    clearCollocChrome();
    if (!currentCard) return;
    const facing = promptFacing();
    const promptLabel = $("prompt-label");
    if (promptLabel) promptLabel.textContent = facing.label;
    const promptMain = $("prompt-main");
    if (promptMain) promptMain.textContent = facing.main;
    renderPromptIpa(currentCard && currentCard.ipa);
    if (wasGate) {
      if (lemmaNotebookQuestion) currentNotebookQuestion = lemmaNotebookQuestion;
      const hintEl = $("prompt-hint");
      if (hintEl) hintEl.textContent = "";
    }
  }

  function showCollocRetry() {
    const fb = $("feedback");
    if (fb) {
      fb.innerHTML =
        '<div class="fb-title">搭配再想想</div>' +
        '<div class="fb-meta">选对这个搭配的中文意思后，才会进入下一个词。</div>';
      fb.className = "bad show";
    }
    flashStage("bad");
    const box = $("prompt-box");
    if (box) {
      animRestart(box, "shake");
      clearAnim(box, "shake", 500);
    }
    noteNotebookFeedback();
  }

  function renderCollocGate() {
    const gate = collocFlow.gate();
    if (!gate || !gate.primary) return;
    cancelOralOutput();
    const phrase = gate.primary;
    lemmaNotebookQuestion = currentNotebookQuestion;
    closeRelatedPeek();
    awaiting = false;
    pendingRate = false;
    clearRateDock();
    setTypeRowVisible(false);
    const box = $("prompt-box");
    if (box) {
      box.classList.add("is-colloc-gate");
      box.setAttribute("data-colloc-gate", phrase.lemma);
    }
    const promptLabel = $("prompt-label");
    if (promptLabel) promptLabel.textContent = "搭配 · 英文 → 中文意思";
    const promptMain = $("prompt-main");
    let phraseBand = null;
    try { phraseBand = missBandFor(peekProg(cardKey(phrase.levelIdx, phrase.lemma))); } catch (_) {}
    paintHeadword(promptMain, phrase.lemma, phraseBand);
    const speakRow = $("card-speak");
    if (speakRow && phrase.lemma) {
      speakRow.hidden = false;
      speakRow.innerHTML = replaySpeakButton(phrase.lemma) + slowSpeakButton(phrase.lemma, "word");
    } else {
      setCardSpeakVisible(false);
    }
    try { speakTeaching(phrase.lemma, { example: false, preserveVo: true }); } catch (_) {}
    renderPromptIpa(phrase.card && phrase.card.ipa);
    renderCoreVerbIpa(phrase.card);
    const hintEl = $("prompt-hint");
    if (hintEl) {
      const host = gate.hostWord || "";
      hintEl.textContent = host
        ? ("「" + host + "」对了 · 选出这个搭配的意思")
        : "选出这个搭配的意思";
    }
    const fb = $("feedback");
    if (fb) {
      fb.innerHTML = "";
      fb.className = "";
    }
    const target = {
      word: phrase.lemma,
      meaning_zh: phrase.gloss,
      pos: phrase.card && phrase.card.pos ? phrase.card.pos : "",
    };
    const correct = phrase.gloss;
    const opts = [correct, ...pickMeaningDistractors(target, 3)].filter((opt) => String(opt || "").trim());
    while (opts.length < 4) {
      const filler = "（其他义项 " + opts.length + "）";
      if (opts.indexOf(filler) === -1) opts.push(filler);
      else break;
    }
    paintChoices(opts, correct, meaningsMatch);
    setUnknownVisible(false);
    renderRelated(true);
    captureNotebookQuestion(gate);
  }

  /** Hard MC distractors: same POS / scene / root_group / similar length·spelling */
  function scoreDistractor(candidate, target, levelWords) {
    let score = 0;
    const cw = candidate.word;
    const tw = target.word;
    if (normalizeAnswer(cw) === normalizeAnswer(tw)) return -1e9;

    if (candidate.pos && target.pos && candidate.pos === target.pos) score += 40;
    // Compatible POS families
    const phrasey = new Set(["phrasal", "verb_phrase", "prep_phrase", "adv_phrase", "conj", "modal_phrase", "idiom"]);
    if (phrasey.has(candidate.pos) && phrasey.has(target.pos)) score += 18;

    if (candidate.scene && target.scene && candidate.scene === target.scene) score += 28;
    if (candidate.root_group && target.root_group && candidate.root_group === target.root_group) score += 32;
    if (candidate.roots && target.roots && candidate.roots === target.roots) score += 20;
    if (candidate.affix && target.affix && candidate.affix === target.affix) score += 16;

    // Similar length (chars / tokens)
    const lenDiff = Math.abs(cw.length - tw.length);
    score += Math.max(0, 14 - lenDiff * 2);
    const tokDiff = Math.abs(cw.split(/\s+/).length - tw.split(/\s+/).length);
    if (tokDiff === 0) score += 12;
    else score -= tokDiff * 8;

    // Shared starting letters / edit proximity
    const a = normalizeAnswer(cw).replace(/\s+/g, "");
    const b = normalizeAnswer(tw).replace(/\s+/g, "");
    let commonPrefix = 0;
    for (let i = 0; i < Math.min(a.length, b.length); i++) {
      if (a[i] === b[i]) commonPrefix++;
      else break;
    }
    score += Math.min(10, commonPrefix * 3);

    // Prefer in-level; slight boost already implied by pool
    // Penalize clearly unrelated junk (no shared signals)
    if (score < 8) score -= 15;

    // Tiny noise so ties don't always pick same 3
    score += Math.random() * 3;
    return score;
  }

  function pickHardDistractors(target, count) {
    const levelWords = LEVELS[currentLevel - 1] || [];
    // Pool: same level first, then all levels for more near-miss options
    const pool = [];
    const seen = new Set();
    const add = (w, levelIdx) => {
      const k = normalizeAnswer(w.word);
      if (seen.has(k) || k === normalizeAnswer(target.word)) return;
      seen.add(k);
      pool.push({ ...w, _levelIdx: levelIdx });
    };
    levelWords.forEach((w) => add(w, currentLevel - 1));
    for (let li = 0; li < LEVELS.length; li++) {
      if (li === currentLevel - 1) continue;
      LEVELS[li].forEach((w) => add(w, li));
    }

    // Prefer same POS family first (adv/det/prep stay with peers — never here/much vs ever)
    const samePos = pool.filter((w) => w.pos && target.pos && w.pos === target.pos);
    const usePool = samePos.length >= count + 2 ? samePos : pool;

    const ranked = usePool
      .map((w) => ({ w, s: scoreDistractor(w, target, levelWords) }))
      .filter((x) => x.s > -1e8)
      .sort((a, b) => b.s - a.s);

    const picks = [];
    const usedPosScene = new Set();
    for (const { w, s } of ranked) {
      if (picks.length >= count) break;
      // Avoid three identical easy junk; prefer diversity of words but keep hardness
      if (s < 5 && picks.length >= 2) continue;
      picks.push(w.word);
      usedPosScene.add((w.pos || "") + "|" + (w.scene || ""));
    }
    // Fallback fill from same level if short
    if (picks.length < count) {
      for (const w of shuffle(levelWords.slice())) {
        if (picks.length >= count) break;
        if (normalizeAnswer(w.word) === normalizeAnswer(target.word)) continue;
        if (picks.some((p) => normalizeAnswer(p) === normalizeAnswer(w.word))) continue;
        picks.push(w.word);
      }
    }
    return picks.slice(0, count);
  }

  function meaningsMatch(a, b) {
    return String(a || "").trim() === String(b || "").trim();
  }

  function pickMeaningDistractors(target, count) {
    const correct = String(target.meaning_zh || "").trim();
    const pool = [];
    const seen = new Set();
    if (correct) seen.add(correct);
    const add = (w) => {
      if (!w || w.word === target.word) return;
      const gloss = String(w.meaning_zh || "").trim();
      if (!gloss || seen.has(gloss)) return;
      seen.add(gloss);
      pool.push(w);
    };
    const levelWords = LEVELS[currentLevel - 1] || [];
    levelWords.forEach(add);
    for (let li = 0; li < LEVELS.length; li++) {
      if (li === currentLevel - 1) continue;
      (LEVELS[li] || []).forEach(add);
    }
    const samePos = pool.filter((w) => w.pos && target.pos && w.pos === target.pos);
    const usePool = samePos.length >= count ? samePos : pool;
    const top = usePool.slice(0, Math.max(count * 4, count));
    shuffle(top);
    return top.slice(0, count).map((w) => w.meaning_zh);
  }

  function paintChoices(opts, correct, match) {
    const box = $("choices");
    if (!box) return;
    shuffle(opts);
    box.hidden = false;
    const choosingMeaning = sessionDirection === "meaning" || sessionDirection === "polysemy";
    box.setAttribute("aria-label", choosingMeaning ? "选择中文意思" : "选择英文单词");
    box.innerHTML = "";
    opts.forEach((opt, i) => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "choice";
      b.textContent = opt;
      b.setAttribute("aria-label", "选项 " + (i + 1) + "：" + opt);
      b.setAttribute("aria-keyshortcuts", String(i + 1));
      b.addEventListener("click", () => {
        if (awaiting || b.disabled) return;
        const ok = match(opt, correct);
        b.classList.add(ok ? "ok" : "bad");
        if (!ok && collocFlow.phase() === "gate") b.disabled = true;
        grade(ok, false, opt, ok ? "correct" : "wrong");
      });
      box.appendChild(b);
    });
    setUnknownVisible(true);
  }

  function renderChoices() {
    if (!currentCard) return;
    const mode = Practice.sessionAnswerMode(sessionKind, sessionDirection);
    if (mode.typed) {
      renderTypedSpelling();
      return;
    }
    setTypeRowVisible(false);
    if (sessionDirection === "polysemy") {
      const correct = currentCard.senseCorrect || currentCard.meaning_zh || "";
      const opts = currentCard.senseOptions ? currentCard.senseOptions.slice() : [correct];
      if (correct && opts.indexOf(correct) === -1) opts.unshift(correct);
      paintChoices(opts.filter((opt) => String(opt || "").trim()), correct, meaningsMatch);
      return;
    }
    if (sessionDirection === "meaning") {
      const correct = currentCard.meaning_zh || "";
      const opts = [correct, ...pickMeaningDistractors(currentCard, 3)].filter((opt) => String(opt || "").trim());
      while (opts.length < 4) {
        const filler = "（其他义项 " + opts.length + "）";
        if (opts.indexOf(filler) === -1) opts.push(filler);
        else break;
      }
      paintChoices(opts, correct, meaningsMatch);
      return;
    }
    // form / 今日必练 / 错词本 / 到期: keep ZH→EN multiple choice
    const correct = currentCard.word;
    const opts = [correct, ...pickHardDistractors(currentCard, 3)].filter((opt) => opt);
    paintChoices(opts, correct, answersMatch);
  }

  function shuffle(arr) {
    for (let i = arr.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [arr[i], arr[j]] = [arr[j], arr[i]];
    }
    return arr;
  }

  function isLevelClear(levelNum) {
    return levelClearStats(levelNum).ready;
  }

  /** Distinct Part A vs Part B finish line. Kill-streak ladder stays untouched. */
  function playPartClearCue(levelNum) {
    if (!voiceOn) return;
    const part = (levelNum % 2 === 1) ? "A" : "B";
    speakLine(PART_CLEAR_TTS[part]);
  }

  function onLevelClear() {
    if (challengeFailed || levelClearing) return;
    levelClearing = true;
    const challengeWon = challengeActive && !sessionStartedClear;
    stopChallenge();
    const stars = levelStars(currentLevel);
    save.levelStars[String(currentLevel)] = Math.max(save.levelStars[String(currentLevel)] || 0, stars);
    advanceFrontier(currentLevel);
    save.points += 50;
    if (UniverseProgress) UniverseProgress.recordCompleted(save, currentTrack, currentLevel, Date.now());
    persist();
    const cs = levelClearStats(currentLevel);
    const mins = Math.round(SRS.CHALLENGE_MS / MIN_MS);
    const line = "巩固 " + cs.solid + "/" + cs.total + "，通关线 " + cs.need + "（80%，间隔≥1天）。";
    $("clear-msg").textContent = challengeWon
      ? (setTitle(currentLevel) + " 在 " + mins + " 分钟内通关（+50）。" + line)
      : (setTitle(currentLevel) + " 通关（+50）。" + line);
    const starEl = $("clear-stars");
    starEl.className = "stars star-pop";
    starEl.innerHTML = "";
    for (let i = 0; i < 3; i++) {
      const s = document.createElement("span");
      s.textContent = i < stars ? "★" : "☆";
      starEl.appendChild(s);
    }
    const trophy = $("clear-trophy");
    if (trophy) trophy.hidden = !challengeWon;
    const title = $("clear-title");
    if (title) title.textContent = challengeWon ? "挑战成功" : "通关";
    const achievement = challengeWon ? SRS.pickChallengeLine("success", rollChallenge()) : "";
    const achEl = $("clear-achievement");
    if (achEl) {
      achEl.hidden = !challengeWon;
      achEl.textContent = achievement;
    }
    const clearScreen = $("screen-clear");
    if (clearScreen) clearScreen.classList.toggle("challenge-win", !!challengeWon);
    const nextBtn = $("btn-next-level");
    if (nextBtn) nextBtn.hidden = false;
    showScreen("clear");
    spawnPointsFloater(50);
    flashStage("ok");
    if (challengeWon) {
      playChallengeCue("success");
    } else {
      playPartClearCue(currentLevel);
    }
    offerSetShare("level");
    openClearedSetUniverse();
  }

  function unitUniverseHref(levelNum, listMode) {
    if (!LEVELS.length) return "";
    const setNum = Math.floor(Number(levelNum) || 0);
    if (setNum < 1 || setNum > LEVELS.length) return "";
    if (listMode == null) {
      try { listMode = localStorage.getItem("quizmario_universe_view") === "list"; } catch (_) { listMode = false; }
    }
    return "word-universe.html?track=" + encodeURIComponent(currentTrack) + "&set=" + setNum + (listMode ? "&view=list" : "");
  }

  document.addEventListener("click", (event) => {
    const link = event.target && event.target.closest && event.target.closest("#btn-play-universe, #btn-play-universe-list");
    if (link && currentCard && !awaiting && !pendingRate) currentCard._hintSeen = true;
  });

  function updatePracticeUniverseLinks() {
    const level = currentCard && currentCard.levelIdx != null ? currentCard.levelIdx + 1 : currentLevel;
    const pairs = [["btn-play-universe", false], ["btn-play-universe-list", true]];
    for (const [id, list] of pairs) {
      const link = $(id);
      if (!link) continue;
      const href = unitUniverseHref(level, list);
      link.hidden = !href;
      if (href) link.href = href;
    }
    const label = $("play-universe-scope");
    if (label) label.textContent = "第 " + level + " 单元 · 新窗口查看，返回后继续练习";
  }

  /** Exact completed unit; retain an explicitly selected list preference. */
  function clearedSetUniverseHref() {
    return unitUniverseHref(currentLevel);
  }

  function openClearedSetUniverse() {
    const href = clearedSetUniverseHref();
    const link = $("btn-clear-universe");
    const listLink = $("btn-clear-universe-list");
    if (listLink) { listLink.hidden = !href; if (href) listLink.href = unitUniverseHref(currentLevel, true); }
    if (!href) {
      if (link) link.hidden = true;
      return;
    }
    if (link) {
      link.href = href;
      link.hidden = false;
    }
    // Clear UI is already up. The next turn hard-loads 本组 so colors read
    // the save persist() just wrote. Read-only: the universe does not write it.
    setTimeout(() => {
      let navigated = false;
      const go = () => { if (navigated) return; navigated = true; try { location.assign(href); } catch (_) {} };
      const pending = [];
      try { if (window.QuizMarioCloud && window.QuizMarioCloud.flushNow) pending.push(window.QuizMarioCloud.flushNow()); } catch (_) {}
      try { const bus = learnerEvents(); if (bus && bus.flush) pending.push(bus.flush()); } catch (_) {}
      // Let the completed-unit snapshot upload, without trapping an offline learner.
      const timeout = setTimeout(go, 1500);
      Promise.allSettled(pending).then(() => { clearTimeout(timeout); go(); });
    }, 0);
  }


  function setBackupStatus(msg) {
    const el = $("backup-status");
    if (el) el.textContent = msg || "";
  }

  function buildExportPayload() {
    persist();
    return {
      app: "QuizMario",
      key: STORAGE_KEY,
      version: 2,
      exportedAt: new Date().toISOString(),
      save: save,
    };
  }

  function snapshotToSave(payload) {
    const src = Sense.migrateCards(payload.cards || {}, catalogGroups());
    const cards = {};
    for (const k of Object.keys(src)) cards[k] = migrateCard(Object.assign({}, src[k]));
    return extendSave({
      points: payload.points || 0,
      streak: payload.streak || 0,
      bestStreak: payload.bestStreak || 0,
      unlockedLevel: Math.max(1, payload.unlockedLevel || 1),
      cards,
      levelStars: Object.assign({}, payload.levelStars || {}),
      sortMode: payload.sortMode || "default",
      voiceOn: payload.voiceOn !== false,
    }, {
      track: payload.track,
      trackUnlock: Object.assign({}, payload.trackUnlock || {}),
      trackStars: Object.assign({}, payload.trackStars || {}),
      universeCompletedSets: payload.universeCompletedSets,
      daily: Object.assign({}, payload.daily || {}),
      studyDaily: Object.assign({}, payload.studyDaily || {}),
      profile: Object.assign({ name: "", cls: "" }, payload.profile || {}),
      updatedAt: payload.updatedAt,
      wrongBook: payload.wrongBook && typeof payload.wrongBook === "object" ? payload.wrongBook : {},
      practice: payload.practice && typeof payload.practice === "object" ? payload.practice : {},
      mustPractice: payload.mustPractice,
      mustDayHold: payload.mustDayHold,
      questionNotebook: payload.questionNotebook,
    });
  }

  function applySaveObject(next, opts) {
    opts = opts || {};
    cancelOralOutput();
    save = next;
    applyTrack(save.track || "core", true);
    sortMode = publicSortMode(save.sortMode);
    save.sortMode = sortMode;
    voiceOn = save.voiceOn !== false;
    delete save.dueOnly;
    const voiceBtn = $("btn-voice-toggle");
    if (voiceBtn) {
      voiceBtn.textContent = voiceOn ? "🔊 连杀语音 On" : "🔇 连杀语音 Off";
      voiceBtn.classList.toggle("sort-active", voiceOn);
    }
    persist(opts);
    refreshHud();
    renderStats();
    if ($("screen-levels") && $("screen-levels").classList.contains("active")) renderLevels();
  }

  function applyImportedSave(data) {
    let payload = data;
    if (payload && payload.save && !payload.cards) payload = payload.save;
    if (!payload || typeof payload !== "object") throw new Error("Invalid backup");
    applySaveObject(snapshotToSave(payload), { upload: true });
  }

  function exportProgressFile() {
    try {
      const blob = new Blob([JSON.stringify(buildExportPayload(), null, 2)], { type: "application/json" });
      const a = document.createElement("a");
      const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-");
      a.href = URL.createObjectURL(blob);
      a.download = "quizmario-progress-" + stamp + ".json";
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 2000);
      setBackupStatus("已导出 JSON。换设备前请保存好这个文件。");
    } catch (e) {
      setBackupStatus("导出失败：" + (e && e.message ? e.message : e));
    }
  }

  function toBackupCode() {
    const json = JSON.stringify(buildExportPayload());
    // unicode-safe base64
    const b64 = btoa(unescape(encodeURIComponent(json)));
    return "QM1." + b64;
  }

  function fromBackupCode(text) {
    let t = (text || "").trim();
    if (t.startsWith("QM1.")) t = t.slice(4);
    const json = decodeURIComponent(escape(atob(t)));
    return JSON.parse(json);
  }

  function copyBackupCode() {
    try {
      const code = toBackupCode();
      const ta = $("backup-code");
      if (ta) ta.value = code;
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(code).then(
          () => setBackupStatus("备份码已复制。可粘贴到备忘录 / 微信文件传输。"),
          () => setBackupStatus("备份码已填入框内，请手动全选复制。")
        );
      } else {
        setBackupStatus("备份码已填入框内，请手动全选复制。");
      }
    } catch (e) {
      setBackupStatus("生成备份码失败：" + (e && e.message ? e.message : e));
    }
  }

  function importFromBackupCode() {
    try {
      const ta = $("backup-code");
      const text = ta ? ta.value : "";
      if (!text.trim()) {
        setBackupStatus("请先粘贴备份码。");
        return;
      }
      if (!confirm("导入会覆盖当前浏览器里的进度，继续？")) return;
      const data = fromBackupCode(text);
      applyImportedSave(data);
      setBackupStatus("已从备份码导入。");
    } catch (e) {
      setBackupStatus("备份码无效：" + (e && e.message ? e.message : e));
    }
  }

  function importProgressFile(file) {
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const data = JSON.parse(String(reader.result || ""));
        if (!confirm("导入会覆盖当前浏览器里的进度，继续？")) return;
        applyImportedSave(data);
        setBackupStatus("已从 JSON 导入。");
      } catch (e) {
        setBackupStatus("导入失败：" + (e && e.message ? e.message : e));
      }
    };
    reader.onerror = () => setBackupStatus("读取文件失败。");
    reader.readAsText(file);
  }

  // ===== v6: tracks · learning data · report code · pronunciation =====
  function findTrack(id) { return TRACKS.find((t) => t.id === id) || TRACKS[0]; }

  function setTitle(i) {
    const t = findTrack(currentTrack);
    if (t.titles && t.titles[i - 1]) return t.titles[i - 1];
    const setNum = Math.floor((i - 1) / 2) + 1;
    const part = (i % 2 === 1) ? "A" : "B";
    return "第" + setNum + "组 · Part " + part;
  }

  /** Switch active word track; per-track unlock/stars are swapped in and out of save. */
  function applyTrack(id, initial) {
    cancelOralOutput();
    const t = findTrack(id);
    if (initial) {
      // on load/import, save.unlockedLevel/levelStars belong to save.track
      save.trackUnlock[t.id] = save.unlockedLevel;
      save.trackStars[t.id] = save.levelStars;
    } else {
      save.trackUnlock[currentTrack] = save.unlockedLevel;
      save.trackStars[currentTrack] = save.levelStars;
    }
    currentTrack = t.id;
    LEVELS = t.sets || [];
    LEVEL_COUNT = LEVELS.length;
    save.track = t.id;
    save.unlockedLevel = Math.max(1, save.trackUnlock[t.id] || 1);
    save.levelStars = save.trackStars[t.id] || {};
    currentLevel = Math.min(currentLevel || 1, LEVEL_COUNT || 1);
    syncSpellingButton();
    const sel = $("track-select");
    if (sel) sel.value = t.id;
    const d = $("track-desc");
    if (d) {
      const wordsIn = t.entryCount || LEVELS.reduce((a, s) => a + (s ? s.length : 0), 0);
      d.textContent = t.lazy && !t.manifestReady
        ? (t.id === "ielts" ? "选择雅思后加载词库，学习记录保留。" : ("选择" + (t.name || "词库") + "后加载，学习记录保留。"))
        : (t.desc || "") + " · " + LEVEL_COUNT + " 组 · " + wordsIn + " 词条";
    }
    const classroom = $("als-classroom");
    if (classroom) classroom.href = ["gaokao", "zhongkao", "ielts"].includes(t.id) ? "als/?track=" + t.id : "als/";
    const sourceLink = $("ielts-sources-link");
    if (sourceLink) sourceLink.hidden = t.id !== "ielts";
    const cet4SourceLink = $("cet4-sources-link");
    if (cet4SourceLink) cet4SourceLink.hidden = t.id !== "cet4";
  }

  function commitTrack(id) {
    applyTrack(id, false);
    currentLevel = 1;
    persist();
    renderLevels();
    renderStats();
  }

  function trackLoadStatus(message) {
    for (const id of ["gate-load-status", "track-load-status"]) {
      const el = $(id); if (el) el.textContent = message || "";
    }
  }

  function absorbLoadedBanks() {
    if (!Sense || typeof Sense.migrateCards !== "function") return;
    const next = Sense.migrateCards(save.cards || {}, catalogGroups());
    save.cards = next;
    for (const k of Object.keys(save.cards)) save.cards[k] = migrateCard(save.cards[k]);
    relatedIndex = null;
    relatedIndexStamp = "";
    if (window.QuizMarioOwnStudy && typeof window.QuizMarioOwnStudy.invalidate === "function") {
      try { window.QuizMarioOwnStudy.invalidate(); } catch (_) {}
    }
  }

  function switchTrack(id) {
    const generation = ++trackSelectionGeneration;
    const t = TRACKS.find((track) => track.id === id);
    if (!t) { trackLoadStatus("这个词库暂时未加载，请刷新后重试。"); return false; }
    const banks = window.QuizMarioBanks;
    const loader = window.QuizMarioIelts;
    const owner = window.QuizMarioAccountStore ? window.QuizMarioAccountStore.owner() : "";
    function still() {
      return generation === trackSelectionGeneration && document.documentElement.classList.contains("session-ok") &&
        (!window.QuizMarioAccountStore || window.QuizMarioAccountStore.owner() === owner);
    }
    if (t.id === "ielts" && t.lazy && !t.loaded && !banks && !loader) {
      trackLoadStatus("雅思词库组件未加载，请刷新后重试。学习记录保留。");
      return false;
    }
    if (t.lazy && !t.manifestReady && !banks) {
      trackLoadStatus("词库组件未加载，请刷新后重试。学习记录保留。");
      return false;
    }
    const needsManifest = t.lazy && !t.manifestReady;
    const needsOldIelts = t.id === "ielts" && t.lazy && !t.loaded && !banks && loader;
    if (needsManifest || needsOldIelts) {
      trackLoadStatus(t.id === "ielts" ? "正在打开雅思…" : ("正在打开" + (t.name || "词库") + "…"));
      const selector = $("track-select"); if (selector) selector.value = currentTrack;
      const ready = needsOldIelts ? loader.ensure() : banks.prepare(id);
      return Promise.resolve(ready).then(() => {
        if (!still()) return false;
        absorbLoadedBanks();
        commitTrack(id);
        followBanks(id);
        trackLoadStatus("");
        return true;
      }).catch((error) => {
        if (still()) trackLoadStatus((error && error.message) || "词库加载失败，请重试。学习记录保留。");
        return false;
      });
    }
    trackLoadStatus("");
    commitTrack(id);
    if (t.lazy) followBanks(id);
    return true;
  }

  function followBanks(id) {
    const banks = window.QuizMarioBanks;
    if (!banks) return;
    const unlock = Math.max(1, (save.trackUnlock && save.trackUnlock[id]) || 1);
    if (banks.warm) banks.warm(id, unlock);
    if (!banks.ensureSet || !banks.fillTrack) return;
    banks.ensureSet(id, unlock - 1).then(function () {
      banks.fillTrack(id);
    }, function () {
      banks.fillTrack(id);
    });
  }

  function withTrack(id, fn) {
    const prev = currentTrack, pl = LEVELS, pc = LEVEL_COUNT, pu = save.unlockedLevel, ps = save.levelStars;
    currentTrack = id; LEVELS = findTrack(id).sets || []; LEVEL_COUNT = LEVELS.length;
    try { return fn(); } finally { currentTrack = prev; LEVELS = pl; LEVEL_COUNT = pc; save.unlockedLevel = pu; save.levelStars = ps; }
  }

  function dayKey(ms) {
    const d = new Date(ms || Date.now());
    return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
  }

  /** Daily log. rc/rw are cross-day 保持率 only. unk is「不会」, not a wrong pick. */
  function logAnswer(correct, prog, opts) {
    opts = opts || {};
    const k = dayKey(opts.now);
    const d = save.daily[k] || (save.daily[k] = { c: 0, w: 0, rc: 0, rw: 0, n: 0, unk: 0 });
    SRS.applyDailyAnswer(d, prog, Object.assign({ correct: !!correct }, opts));
  }

  function activeStreak() {
    let n = 0;
    const t = new Date(); t.setHours(12, 0, 0, 0);
    if (!save.daily[dayKey(t.getTime())]) t.setDate(t.getDate() - 1); // today not yet studied: count to yesterday
    while (save.daily[dayKey(t.getTime())]) { n++; t.setDate(t.getDate() - 1); }
    return n;
  }

  function lastDays(n) {
    const out = [];
    const t = new Date(); t.setHours(12, 0, 0, 0);
    for (let i = n - 1; i >= 0; i--) {
      const x = new Date(t); x.setDate(t.getDate() - i);
      const k = dayKey(x.getTime());
      out.push(Object.assign({ day: k }, save.daily[k] || { c: 0, w: 0, rc: 0, rw: 0, n: 0, unk: 0 }));
    }
    return out;
  }

  function trackSummary(id) {
    return withTrack(id, () => {
      let learned = 0, total = 0;
      const cleared = [];
      LEVELS.forEach((words, li) => {
        if (!words) return;
        for (const w of words) {
          total++;
          const p = save.cards[cardKey(li, w.word)];
          if (p && SRS.isMasteredCard(p)) learned++;
        }
        if (clearReadyPure(li, words)) cleared.push(li + 1);
      });
      const bank = findTrack(id);
      if (bank && bank.entryCount && !bank.loaded) total = bank.entryCount;
      return { learned, total, cleared, sets: LEVELS.length };
    });
  }

  /** Same pass rule as levelClearStats, but never creates card entries. */
  function clearReadyPure(li, words) {
    const now = Date.now();
    const progs = [];
    for (const w of words) progs.push(save.cards[cardKey(li, w.word)] || null);
    return SRS.summarizeSet(progs, now).ready;
  }

  function computeStats() {
    const d7 = lastDays(7);
    const sum = (arr, f) => arr.reduce((a, x) => a + (x[f] || 0), 0);
    const all = Object.values(save.daily);
    const tracks = {};
    let learned = 0;
    for (const t of TRACKS) { tracks[t.id] = trackSummary(t.id); learned += tracks[t.id].learned; }
    const rc7 = sum(d7, "rc"), rw7 = sum(d7, "rw"), c7 = sum(d7, "c"), w7 = sum(d7, "w");
    const guessed = sum(all, "c") + sum(all, "w");
    return {
      streak: activeStreak(),
      activeDays: Object.keys(save.daily).length,
      learned,
      answers: guessed + sum(all, "unk"),
      acc: guessed ? sum(all, "c") / guessed : null,
      acc7: (c7 + w7) ? c7 / (c7 + w7) : null,
      ret7: (rc7 + rw7) ? rc7 / (rc7 + rw7) : null,
      tracks,
    };
  }

  const pct = (x) => (x == null ? "—" : Math.round(x * 100) + "%");

  function renderStats() {
    const box = $("stats-body");
    if (!box) return;
    const st = computeStats();
    const days = lastDays(14);
    const maxN = Math.max(1, ...days.map((d) => d.c + d.w + (d.unk || 0)));
    const W = 300, H = 110, bw = W / days.length;
    let bars = "", line = "";
    days.forEach((d, i) => {
      const guessed = d.c + d.w;
      const n = guessed + (d.unk || 0);
      const h = (n / maxN) * (H - 20);
      bars += '<rect x="' + (i * bw + 3) + '" y="' + (H - 14 - h) + '" width="' + (bw - 6) + '" height="' + h + '" rx="2" fill="rgba(61,231,255,.55)"><title>' + d.day + " 答题 " + n + "</title></rect>";
      if (guessed) {
        const y = H - 14 - (d.c / guessed) * (H - 20);
        line += (line ? " L" : "M") + (i * bw + bw / 2).toFixed(1) + " " + y.toFixed(1);
      }
      if (i % 2 === 0) bars += '<text x="' + (i * bw + bw / 2) + '" y="' + (H - 2) + '" font-size="8" text-anchor="middle" fill="#aaa">' + d.day.slice(5) + "</text>";
    });
    const svg = '<svg viewBox="0 0 ' + W + " " + H + '" class="stats-chart" role="img" aria-label="近14天答题量与正确率">' + bars +
      (line ? '<path d="' + line + '" fill="none" stroke="#ffd84d" stroke-width="2"/>' : "") + "</svg>";
    let tr = "";
    for (const t of TRACKS) {
      const s = st.tracks[t.id];
      tr += "<li>" + escapeHtml(t.name) + "：已学会 " + s.learned + "/" + s.total + " · 通关 " + s.cleared.length + "/" + s.sets + " 组</li>";
    }
    refreshHomeQueues();
    const spellLine = spellingLine();
    const axes = FB.radarFromEvidence({
      meaning: save.practice && save.practice.meaning,
      spelling: save.practice && save.practice.spelling,
      retention: retentionEvidence(),
      hint: save.practice && save.practice.hint,
    });
    let ownStudy = "";
    try {
      if (window.QuizMarioOwnStudy && typeof window.QuizMarioOwnStudy.render === "function") {
        let ownEvents = [];
        if (window.QuizMarioLearnerEvents && typeof window.QuizMarioLearnerEvents.list === "function") {
          ownEvents = window.QuizMarioLearnerEvents.list() || [];
        }
        ownStudy = window.QuizMarioOwnStudy.render({ save: save, events: ownEvents }) || "";
      }
    } catch (_) { ownStudy = ""; }
    const radar = ownStudy ? "" : (axes ? ('<div class="stats-radar-wrap">' + FB.radarSvg(axes) + "</div>") : "");
    box.innerHTML =
      '<div class="stats-grid">' +
      "<div><b>" + st.streak + "</b>连续打卡(天)</div>" +
      "<div><b>" + st.learned + "</b>已学会词数</div>" +
      "<div><b>" + pct(st.acc7) + "</b>近7天正确率</div>" +
      "<div><b>" + pct(st.ret7) + "</b>近7天复习保持率</div>" +
      "</div>" + svg +
      '<p class="stats-legend">柱：每日答题量 · 黄线：每日正确率 · 累计答题 ' + st.answers + " 次 · 学习 " + st.activeDays + " 天</p>" +
      '<p class="stats-legend">通关是一组里已经巩固的词够了（间隔至少 1 天）。已学会要等下一天、第一次就认对，而且之前没看到答案。保持率只算这些隔天复习。点「不会」单独记下，不算选错。拼写改为键入；旧选择成绩不算独立拼写，不挡住第一次通关。</p>' +
      spellLine +
      radar +
      ownStudy +
      '<ul class="stats-tracks">' + tr + "</ul>";
  }

  function retentionEvidence() {
    let n = 0;
    let good = 0;
    const daily = save.daily || {};
    for (const k of Object.keys(daily)) {
      const d = daily[k] || {};
      n += (d.rc || 0) + (d.rw || 0);
      good += d.rc || 0;
    }
    return { n: n, good: good };
  }

  function spellingLine() {
    const sum = Practice.summarizeSpelling(save.cards || {});
    if (!sum.typedCards && !sum.mcOnly) return "";
    let line = "";
    if (sum.typedCards) {
      line = "拼写(键入) " + sum.typedCards + " 词 · 对 " + sum.correct + " · 错 " + sum.wrong + " · 不计入通关";
    }
    if (sum.mcOnly) {
      const note = "旧选择 " + sum.mcOnly + " 词不计独立";
      line = line ? (line + " · " + note) : ("拼写 · " + note);
    }
    return '<p class="stats-legend">' + line + "</p>";
  }

  // ---- Student read-aloud: durable attempts, optional server assessment ----
  function oralOwner() {
    const store = window.QuizMarioAccountStore;
    return store && typeof store.owner === "function" ? store.owner() : "";
  }

  function oralIsCurrent(context) {
    return !!(context && oralSession === context && context.generation === oralGeneration &&
      context.owner && context.owner === oralOwner() &&
      (!window.__QM_ENTRY_OWNER || window.__QM_ENTRY_OWNER === context.owner) &&
      document.documentElement.classList.contains("session-ok") &&
      currentCard && currentCard.key === context.key && currentCard.word === context.word && oralVisible &&
      $("screen-play") && $("screen-play").classList.contains("active"));
  }

  function releaseOralPlayback() {
    if (oralPlayback) {
      try { oralPlayback.pause(); oralPlayback.removeAttribute("src"); oralPlayback.load(); } catch (_) {}
      oralPlayback = null;
    }
    if (oralUrl) {
      try { URL.revokeObjectURL(oralUrl); } catch (_) {}
      oralUrl = "";
    }
  }

  function cancelOralOutput(options) {
    options = options || {};
    oralGeneration += 1;
    oralSession = null; // Invalidate callbacks before stopping asynchronous media.
    const evaluation = oralAssessmentRun;
    oralAssessmentRun = null;
    if (evaluation) evaluation.controller.abort();
    const recorder = oralRecorder;
    oralRecorder = null;
    if (recorder) { try { recorder.destroy(); } catch (_) {} }
    releaseOralPlayback();
    oralPhase = "idle";
    oralElapsed = 0;
    oralMessage = options.message || "";
    if (!options.keepVisible) {
      oralVisible = false;
      oralReferencePlayed = false;
    }
    paintOralOutput();
  }

  function oralSummary() {
    const progress = currentCard && peekProg(currentCard.key);
    const evidence = progress && progress.oralOutput;
    if (window.QMOralOutput) return window.QMOralOutput.summarize(evidence);
    // Reading saved metadata does not fetch the recorder or request a mic.
    const rows = Object.values(evidence && evidence.attempts || {}).filter((row) =>
      row && typeof row === "object" && typeof row.id === "string" &&
      /^[a-zA-Z0-9:_-]{1,120}$/.test(row.id) && !/^(?:__proto__|prototype|constructor)$/.test(row.id) &&
      row.status === "recorded" && Number.isFinite(Date.parse(row.at)) &&
      Number(row.durationMs) >= 350 && Number(row.durationMs) <= 10000);
    rows.sort((a, b) => Date.parse(b.at) - Date.parse(a.at) || String(b.id).localeCompare(String(a.id)));
    return { attemptCount: rows.length, lastAt: rows.length ? rows[0].at : "",
      lastAttempt: rows.length ? rows[0] : null,
      label: rows.length ? "已录音 · 待验证" : "未练习" };
  }

  function oralExpected(context) {
    return { owner: context.owner, attemptId: context.id, cardKey: context.key, word: context.word };
  }

  function oralTargetSupported(word) {
    return typeof word === "string" && word.length <= 80 && /^[A-Za-z][A-Za-z.'-]*$/.test(word) && !/[.'-]{3}/.test(word);
  }

  function oralSavedAssessment(summary) {
    const latest = summary && summary.lastAttempt, owner = oralOwner();
    const evidence = currentCard && peekProg(currentCard.key) && peekProg(currentCard.key).oralOutput;
    if (!latest || !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(owner || "") ||
        !evidence || !evidence.assessments || !evidence.attempts ||
        !Object.prototype.hasOwnProperty.call(evidence.attempts, latest.id) ||
        !evidence.attempts[latest.id] || evidence.attempts[latest.id].id !== latest.id ||
        evidence.attempts[latest.id].status !== "recorded") return null;
    const expected = { owner, attemptId: latest.id, cardKey: currentCard.key, word: currentCard.word };
    if (window.QMOralAssessment) return window.QMOralAssessment.getAssessment(evidence, latest.id, expected);
    // A saved result can render without loading an audio/network module. Keep
    // the same strict binding and score boundary as validateAssessment().
    function validScore(value) {
      return value === null || value === undefined || (typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 100);
    }
    const rows = Object.entries(evidence.assessments).filter(([id, row]) =>
      row && typeof row === "object" && !Array.isArray(row) && row.id === id &&
      /^[a-zA-Z0-9:_-]{1,200}$/.test(id) && !/^(?:__proto__|prototype|constructor)$/.test(id) &&
      row.owner === expected.owner && row.attemptId === expected.attemptId &&
      row.cardKey === expected.cardKey && row.word === expected.word &&
      row.provider === "xfyun-ise" && row.modelVersion === "xfyun-ise-en-v1" &&
      row.status === "assessed" && row.scale === 100 &&
      row.is_rejected !== true && row.is_rejected !== "true" && row.rejected !== true &&
      (row.except_info === undefined || row.except_info === null || row.except_info === 0 || row.except_info === "0") &&
      typeof row.at === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/.test(row.at) &&
      Number.isFinite(Date.parse(row.at)) && validScore(row.accuracyScore) && validScore(row.totalScore) &&
      (typeof row.accuracyScore === "number" || typeof row.totalScore === "number")
    ).map(([, row]) => row);
    rows.sort((a, b) => Date.parse(b.at) - Date.parse(a.at) || b.id.localeCompare(a.id));
    return rows[0] || null;
  }

  function oralScoreText(value) {
    return Number.isInteger(value) ? String(value) : value.toFixed(1);
  }

  function paintOralOutput() {
    const panel = $("oral-output");
    if (!panel) return;
    panel.hidden = !oralVisible;
    if (!oralVisible) return;
    const summary = oralSummary();
    const working = /^(loading|requesting|recording|stopping)$/.test(oralPhase);
    const evaluating = /^(assessing|recovering)$/.test(oralPhase);
    const assessed = !working ? oralSavedAssessment(summary) : null;
    const record = $("oral-record"), replay = $("oral-replay"), status = $("oral-status"), check = $("oral-assess");
    panel.dataset.state = oralPhase;
    status.textContent = oralPhase === "recording" ? "录音中 · " + (oralElapsed / 1000).toFixed(1) + " 秒"
      : assessed ? "已评测 · 参考分" : summary.label;
    status.classList.toggle("is-recording", oralPhase === "recording");
    status.classList.toggle("is-assessed", !!assessed);
    record.disabled = oralPhase === "stopping";
    record.textContent = oralPhase === "recording" ? "结束录音" :
      oralPhase === "requesting" || oralPhase === "loading" ? "取消录音" :
      oralPhase === "stopping" ? "正在保存…" : summary.attemptCount ? "再录一次" : "录下我的朗读";
    record.setAttribute("aria-pressed", String(oralPhase === "recording"));
    replay.hidden = !oralUrl || working;
    replay.disabled = working;
    if (check) {
      check.hidden = !summary.lastAttempt || working;
      check.disabled = working || evaluating;
      check.textContent = oralPhase === "recovering" ? "正在查询…" : evaluating ? "正在评测…" : "查询本次结果";
    }
    const result = $("oral-result"), accuracy = $("oral-accuracy"), total = $("oral-total");
    if (result) result.hidden = !assessed;
    if (accuracy) accuracy.textContent = assessed && typeof assessed.accuracyScore === "number"
      ? "发音准确度 " + oralScoreText(assessed.accuracyScore) + " / 100" : "发音准确度：暂无可靠分数";
    if (total) {
      total.hidden = !assessed || typeof assessed.totalScore !== "number";
      total.textContent = assessed && typeof assessed.totalScore === "number"
        ? "综合参考分 " + oralScoreText(assessed.totalScore) + " / 100" : "";
    }
    let count = summary.attemptCount ? "已练 " + summary.attemptCount + " 次" : "还没有朗读记录";
    if (summary.lastAt) {
      const date = new Date(summary.lastAt);
      count += " · 最近 " + date.toLocaleString("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });
    }
    $("oral-count").textContent = count;
    $("oral-note").textContent = oralPhase === "loading" ? "正在准备录音…" :
      oralPhase === "requesting" ? "请允许使用麦克风，然后读出这个单词。" :
      oralPhase === "recording" ? "读出当前单词，完成后点「结束录音」。最多录 8 秒。" :
      oralPhase === "stopping" ? "正在保存这次朗读记录…" :
      oralMessage || (oralTargetSupported(currentCard && currentCard.word)
        ? summary.lastAttempt && !assessed ? "最近一次朗读已记录，准确度待验证。可以查询已有结果，或重新录制。"
          : "读出这个单词，录好后自动评测，也可回听。每次最多 8 秒。"
        : "当前只评测单个英文单词；短语、数字可录音回听，准确度待验证。");
  }

  function renderOralOutput(revealed) {
    const api = window.QuizMarioCloze;
    const plan = currentCard && api && api.cardSpeechPlan
      ? api.cardSpeechPlan(currentCard, sessionDirection, { revealed: !!revealed }) : null;
    if (!plan || !plan.showWord || collocFlow.gate()) {
      cancelOralOutput();
      return;
    }
    oralVisible = true;
    paintOralOutput();
  }

  function loadOralModule(kind) {
    const assessment = kind === "assessment";
    const name = assessment ? "QMOralAssessment" : "QMOralOutput";
    if (window[name]) return Promise.resolve(window[name]);
    if (oralLoaders[kind]) return oralLoaders[kind];
    oralLoaders[kind] = new Promise((resolve, reject) => {
      const script = document.createElement("script");
      let finished = false;
      script.src = (assessment ? "oral-assessment.js" : "oral-output.js") + "?v=20261120-ise1";
      script.async = true;
      const timer = setTimeout(() => fail(), 15000);
      function fail() {
        if (finished) return;
        finished = true;
        clearTimeout(timer);
        script.onload = script.onerror = null;
        script.remove();
        oralLoaders[kind] = null;
        reject(new Error(assessment ? "评测功能暂时无法加载，朗读记录已保留。" : "录音功能加载失败，请检查网络后重试。"));
      }
      script.onload = () => {
        if (finished) return;
        clearTimeout(timer);
        if (!window[name]) { fail(); return; }
        finished = true;
        script.onload = script.onerror = null;
        resolve(window[name]);
      };
      script.onerror = fail;
      document.head.appendChild(script);
    });
    return oralLoaders[kind];
  }
  function loadOralRecorder() { return loadOralModule("recorder"); }
  function loadOralAssessment() { return loadOralModule("assessment"); }

  function oralAssessmentError(code, message) {
    const error = new Error(message);
    error.code = code;
    return error;
  }

  function waitForOralTask(promise, signal, milliseconds) {
    return new Promise((resolve, reject) => {
      let finished = false;
      const timer = setTimeout(() => finish(oralAssessmentError("assessment_timeout",
        "评测准备超时，朗读记录已保留。可以稍后查询已有结果。")), milliseconds);
      function finish(error, value) {
        if (finished) return;
        finished = true;
        clearTimeout(timer);
        signal.removeEventListener("abort", cancel);
        if (error) reject(error); else resolve(value);
      }
      function cancel() { finish(oralAssessmentError("cancelled", "本次评测已取消，朗读记录已保留。")); }
      if (signal.aborted) cancel();
      else signal.addEventListener("abort", cancel, { once: true });
      // Observe even a late rejection after cancellation.
      Promise.resolve(promise).then(value => finish(null, value), error => finish(error));
    });
  }

  async function oralCredentials(context, signal) {
    const api = window.QuizMarioCloudClient;
    const client = api && typeof api.client === "function" ? api.client() : null;
    const config = api && typeof api.config === "function" ? api.config() : window.QUIZMARIO_CONFIG || {};
    const endpoint = String(config.SUPABASE_URL || "").replace(/\/+$/, "") + "/functions/v1/word-pronunciation";
    if (!client || !client.auth || typeof client.auth.getSession !== "function") {
      throw oralAssessmentError("unauthorized", "暂时无法确认登录状态，朗读记录已保留。");
    }
    const response = await waitForOralTask(client.auth.getSession(), signal, 15000);
    if (!oralIsCurrent(context) || signal.aborted) throw oralAssessmentError("cancelled", "本次评测已取消。");
    const session = response && response.data && response.data.session;
    if (!response || response.error || !session || !session.user || session.user.id !== context.owner ||
        !session.access_token || (session.expires_at && Number(session.expires_at) * 1000 <= Date.now())) {
      throw oralAssessmentError("unauthorized", "登录状态已失效，请重新登录。朗读记录已保留。");
    }
    return Object.assign(oralExpected(context), {
      accessToken: session.access_token, publicKey: config.SUPABASE_ANON_KEY, endpoint, signal,
    });
  }

  async function assessOralOutput(context, blob, recovering) {
    if (!oralIsCurrent(context) || oralAssessmentRun) return;
    if (!oralTargetSupported(context.word)) {
      oralPhase = "complete";
      oralMessage = "当前只评测单个英文单词；短语、数字暂不自动打分。本次朗读已记录，可以回听。";
      paintOralOutput();
      return;
    }
    if (typeof window.AbortController !== "function") {
      oralPhase = "complete";
      oralMessage = "当前浏览器暂不支持发音评测，朗读记录已保留，可以回听。";
      paintOralOutput();
      return;
    }
    const operation = { context, controller: new AbortController() };
    oralAssessmentRun = operation;
    const signal = operation.controller.signal;
    function active() { return oralIsCurrent(context) && oralAssessmentRun === operation && !signal.aborted; }
    oralPhase = recovering ? "recovering" : "assessing";
    oralMessage = recovering ? "正在查询这次录音的已有结果，不会再次提交评测。"
      : "朗读记录已保存，正在准备讯飞发音评测。也可以先回听录音。";
    paintOralOutput();
    try {
      const api = await waitForOralTask(loadOralAssessment(), signal, 15000);
      if (!active()) return;
      const credentials = await oralCredentials(context, signal);
      if (!active()) return;
      let assessment;
      if (recovering) {
        assessment = await api.recover(credentials);
      } else {
        // Checking readiness sends no audio and consumes no provider quota.
        const service = await api.availability(credentials);
        if (!active()) return;
        if (!service.ready) {
          oralPhase = "complete";
          oralMessage = "评测服务待开通。本次朗读已记录，可以回听；开通后重新录制即可评测。";
          return;
        }
        oralMessage = "讯飞正在评测这次朗读，通常需要几秒。也可以先回听录音。";
        paintOralOutput();
        assessment = await api.assess(Object.assign({}, credentials, { blob }));
      }
      if (!active()) return;
      const next = JSON.parse(JSON.stringify(save));
      const progress = next.cards[context.key];
      if (!progress) throw oralAssessmentError("missing_attempt", "原朗读记录暂不可用，请稍后查询结果。");
      progress.oralOutput = api.appendAssessment(progress.oralOutput, assessment, oralExpected(context));
      next.updatedAt = new Date().toISOString();
      if (!active()) return;
      try { writeLocalSave(next); }
      catch (error) {
        if (window.QuizMarioCloud && window.QuizMarioCloud.noteLocalFailure) window.QuizMarioCloud.noteLocalFailure(error);
        throw oralAssessmentError("assessment_storage", "评测结果已返回，但本机保存失败。请检查存储空间后点「查询本次结果」，不会再次评测。");
      }
      save = next;
      persist({ keepUpdatedAt: true });
      if (!active()) return;
      oralPhase = "complete";
      oralMessage = assessment.accuracyScore === null
        ? "已收到综合参考分；这次没有可靠的发音准确度分数，可结合回听继续练习。"
        : "本次发音评测已记录。分数仅作朗读参考，可以回听后再练一次。";
    } catch (error) {
      if (!active()) return;
      oralPhase = "complete";
      if (error && error.code === "service_unavailable") {
        oralMessage = "评测服务待开通或暂不可用，朗读记录已保留，可以回听或稍后查询已有结果。";
      } else if (error && (error.name === "OralAssessmentError" || error.code)) {
        oralMessage = error.message;
      } else {
        oralMessage = "本次评测暂未完成，朗读记录已保留。可以稍后查询已有结果，或重新录制。";
      }
    } finally {
      if (oralAssessmentRun === operation) oralAssessmentRun = null;
      if (oralIsCurrent(context)) paintOralOutput();
    }
  }

  function recoverOralAssessment() {
    if (!oralVisible || !currentCard || /^(loading|requesting|recording|stopping|assessing|recovering)$/.test(oralPhase)) return;
    const summary = oralSummary(), owner = oralOwner();
    if (!summary.lastAttempt || !owner || !document.documentElement.classList.contains("session-ok")) return;
    let context = oralSession;
    if (!oralIsCurrent(context) || context.id !== summary.lastAttempt.id) {
      cancelOralOutput({ keepVisible: true });
      context = { owner, key: currentCard.key, word: currentCard.word, generation: oralGeneration, id: summary.lastAttempt.id };
      oralSession = context;
    }
    // Recovery always queries a stored result. An old Blob is never resubmitted.
    void assessOralOutput(context, null, true);
  }

  function finishOralOutput(context, result) {
    if (!oralIsCurrent(context)) return;
    const api = window.QMOralOutput;
    try {
      const attempt = api.makeAttempt({ id: context.id, at: new Date().toISOString(),
        durationMs: result.durationMs, mimeType: result.mimeType, audioCheck: result.audioCheck,
        assisted: true, referencePlayed: context.referencePlayed });
      const next = JSON.parse(JSON.stringify(save));
      const progress = next.cards[context.key] || defaultCardProg();
      progress.oralOutput = api.appendAttempt(progress.oralOutput, attempt);
      next.cards[context.key] = progress;
      next.updatedAt = attempt.at;
      // Confirm local durability before showing a saved state or requesting sync.
      // The captured owner is still current; no late recording may cross accounts.
      if (!oralIsCurrent(context)) return;
      writeLocalSave(next);
      save = next;
      persist({ keepUpdatedAt: true });
      if (!oralIsCurrent(context)) return;
      releaseOralPlayback();
      try { oralUrl = URL.createObjectURL(result.blob); } catch (_) {}
      oralPhase = "complete";
      oralMessage = oralUrl ? "本次朗读已记录。回听一下，再和示范发音对照。" : "本次朗读已记录，当前浏览器暂时无法回听。";
    } catch (error) {
      oralPhase = "error";
      oralMessage = "本次记录未能保存，请检查浏览器存储空间后重新录制。";
      if (window.QuizMarioCloud && window.QuizMarioCloud.noteLocalFailure) window.QuizMarioCloud.noteLocalFailure(error);
      paintOralOutput();
      return;
    }
    paintOralOutput();
    if (!oralIsCurrent(context) || context.assessmentStarted) return;
    context.assessmentStarted = true;
    void assessOralOutput(context, result.blob, false);
  }

  async function toggleOralRecording() {
    if (oralPhase === "recording" && oralRecorder) { oralRecorder.stop(); return; }
    if (oralPhase === "loading" || oralPhase === "requesting") {
      cancelOralOutput({ keepVisible: true, message: "已取消录音，可以准备好后再试。" });
      return;
    }
    if (oralPhase === "stopping" || !oralVisible || !currentCard) return;
    const owner = oralOwner();
    if (!owner || !document.documentElement.classList.contains("session-ok")) return;
    cancelOralOutput({ keepVisible: true });
    const context = { owner, key: currentCard.key, word: currentCard.word, generation: oralGeneration,
      referencePlayed: oralReferencePlayed,
      id: "oral_" + (window.crypto && typeof window.crypto.randomUUID === "function"
        ? window.crypto.randomUUID() : Date.now().toString(36) + "_" + Math.random().toString(36).slice(2)) };
    oralSession = context;
    oralPhase = "loading";
    paintOralOutput();
    try {
      const api = await loadOralRecorder();
      if (!oralIsCurrent(context)) return;
      context.referencePlayed = oralReferencePlayed;
      cancelSpeech();
      stopCustomVo();
      oralRecorder = api.createRecorder({ window,
        onState(state) {
          if (!oralIsCurrent(context)) return;
          oralPhase = state.status;
          oralElapsed = state.elapsedMs;
          if (state.message) oralMessage = state.message;
          paintOralOutput();
        },
        onComplete(result) { finishOralOutput(context, result); },
        onError(error) {
          if (!oralIsCurrent(context)) return;
          oralPhase = "error";
          oralMessage = error.message || "录音未完成，请重新试一次。";
          paintOralOutput();
        },
      });
      await oralRecorder.start();
    } catch (error) {
      if (!oralIsCurrent(context)) return;
      oralPhase = "error";
      oralMessage = error && error.message || "录音未完成，请重新试一次。";
      paintOralOutput();
    }
  }

  function replayOralOutput() {
    const context = oralSession;
    if (!oralIsCurrent(context) || !oralUrl) return;
    cancelSpeech();
    stopCustomVo();
    try {
      if (oralPlayback) oralPlayback.pause();
      oralPlayback = new Audio(oralUrl);
      oralPlayback.onerror = () => {
        if (!oralIsCurrent(context)) return;
        oralMessage = "当前浏览器无法播放这段录音，可以重新录制。练习记录已保留。";
        paintOralOutput();
      };
      const playing = oralPlayback.play();
      if (playing && playing.catch) playing.catch(() => {
        if (!oralIsCurrent(context)) return;
        oralMessage = "回听未能开始，请再点一次「回听录音」。";
        paintOralOutput();
      });
    } catch (_) {
      oralMessage = "当前浏览器暂时无法回听，练习记录已保留。";
      paintOralOutput();
    }
  }

  function bindOralOutput() {
    const record = $("oral-record"), replay = $("oral-replay"), check = $("oral-assess");
    if (!record || !replay) return;
    record.addEventListener("click", toggleOralRecording);
    replay.addEventListener("click", replayOralOutput);
    if (check) check.addEventListener("click", recoverOralAssessment);
    const logout = $("btn-logout");
    if (logout) logout.addEventListener("click", () => cancelOralOutput(), true);
    window.addEventListener("pagehide", () => cancelOralOutput({ keepVisible: true }));
    document.addEventListener("visibilitychange", () => {
      if (!document.hidden) return;
      const working = /^(loading|requesting|recording|stopping)$/.test(oralPhase);
      const evaluating = /^(assessing|recovering)$/.test(oralPhase);
      cancelOralOutput({ keepVisible: true, message: working ? "本次录音已取消，回到页面后可重新录制。"
        : evaluating ? "已停止等待评测，朗读记录已保留。回到页面后可点「查询本次结果」。" : "" });
    });
    window.addEventListener("storage", (event) => {
      if (event.key === "quizmario-auth" || event.key === null) cancelOralOutput();
    });
    if (window.MutationObserver) new MutationObserver(() => {
      if (!document.documentElement.classList.contains("session-ok")) cancelOralOutput();
    }).observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
  }

  // ---- pronunciation (browser speechSynthesis teaching voice, en-GB default) ----
  function replaySpeakButton(text) {
    return '<button type="button" class="speak-btn word-replay" data-say="' + escapeHtml(text) +
      '" data-say-kind="word">🔊 再听一次</button>';
  }

  function slowSpeakButton(text, kind) {
    if (!text) return "";
    return '<button type="button" class="speak-btn" data-say="' + escapeHtml(text) +
      '" data-say-kind="' + kind + '" data-say-slow="1">慢速</button>';
  }

  /** Ranked teaching voice. Falls back to the first British voice if the helper is missing. */
  function speakTeaching(text, opts) {
    const spoken = String(text || "").replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim();
    if (!spoken) return false;
    opts = opts || {};
    // 读单词 / 读例句 may cut a kill clip. Card autoplay must not.
    if (!opts.preserveVo) stopCustomVo();
    if (/^(loading|requesting|recording|stopping)$/.test(oralPhase)) {
      cancelOralOutput({ keepVisible: true, message: "已停止录音。听完示范后，再录自己的朗读。" });
    }
    if (oralPlayback) { try { oralPlayback.pause(); } catch (_) {} }
    let started = false;
    if (wordSpeech) {
      try {
        if (wordSpeech.speak(spoken, {
          example: !!opts.example,
          slow: !!opts.slow,
          gesture: !!opts.gesture,
        })) started = true;
      } catch (_) {}
    }
    if (started) {
      if (typeof opts.onDone === "function") {
        let state = null;
        try { state = wordSpeech.getState(); } catch (_) {}
        if (state && (state.status === "error" || state.status === "unavailable")) opts.onDone(false);
        else armTeachingDone(opts.onDone);
      }
      return true;
    }
    if (opts.slow) return false;
    return sayEn(spoken, opts.onDone);
  }

  /** Call onDone once the current teaching read settles. A newer read abandons it. */
  function armTeachingDone(onDone) {
    if (typeof onDone !== "function") return;
    const gen = speakGen;
    let settled = false;
    let sawLive = false;
    let unsub = null;
    let timer = null;
    const finish = (ok) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      if (typeof unsub === "function") {
        try { unsub(); } catch (_) {}
      }
      if (speakGen !== gen) return;
      try { onDone(!!ok); } catch (_) {}
    };
    timer = setTimeout(() => finish(false), 12000);
    if (!wordSpeech || typeof wordSpeech.subscribe !== "function") {
      finish(false);
      return;
    }
    unsub = wordSpeech.subscribe((state) => {
      if (settled) return;
      if (speakGen !== gen) {
        finish(false);
        return;
      }
      const live = state.status === "queued" || state.status === "speaking" || state.status === "loading";
      if (live) sawLive = true;
      if (sawLive && (state.status === "ready" || state.status === "error" || state.status === "unavailable")) {
        finish(state.status === "ready");
      }
    });
  }

  function pickGbVoice() {
    if (!("speechSynthesis" in window)) return null;
    const vs = readVoices();
    return vs.find((v) => /en[-_]GB/i.test(v.lang)) || vs.find((v) => /^en/i.test(v.lang)) || null;
  }

  function sayEn(text, onDone) {
    if (!text || !("speechSynthesis" in window)) return false;
    try {
      const u = new SpeechSynthesisUtterance(text);
      u.lang = "en-GB";
      const v = pickGbVoice();
      if (v) u.voice = v;
      u.rate = 0.9;
      if (typeof onDone === "function") {
        let settled = false;
        const done = (ok) => {
          if (settled) return;
          settled = true;
          try { onDone(!!ok); } catch (_) {}
        };
        u.onend = () => done(true);
        u.onerror = () => done(false);
        setTimeout(() => done(false), 12000);
      }
      speakUtterance(u);
      return true;
    } catch (_) { return false; }
  }

  function exampleSpeechText(card) {
    const example = card && card.example_en ? String(card.example_en) : "";
    const api = window.QuizMarioCloze;
    if (api && typeof api.spokenExample === "function") return api.spokenExample(example, card.word);
    return example;
  }

  function speakButtons(card) {
    if (!card) return "";
    const exampleOk = card.example_en && !isPlaceholderExample(card.example_en);
    const exampleSay = exampleOk ? exampleSpeechText(card) : "";
    return '<div class="speak-row">' +
      replaySpeakButton(card.word) +
      (exampleSay ? '<button type="button" class="speak-btn" data-say="' + escapeHtml(exampleSay) + '" data-say-kind="example">🔊 读例句</button>' : "") +
      slowSpeakButton(card.word, "word") +
      (exampleOk ? '<div class="fb-ex">例：' + escapeHtml(card.example_en) +
        (card.example_zh ? " " + escapeHtml(card.example_zh) : "") + "</div>" : "") +
      "</div>";
  }

  function initV6Ui() {
    bindOralOutput();
    const sel = $("track-select");
    if (sel) {
      sel.innerHTML = TRACKS.map((t) => '<option value="' + t.id + '">' + escapeHtml(t.name) + "</option>").join("");
      sel.value = currentTrack;
      sel.addEventListener("change", () => switchTrack(sel.value));
      applyTrack(currentTrack, false);
    }
    document.addEventListener("click", (e) => {
      const b = e.target.closest && e.target.closest(".speak-btn");
      if (!b) return;
      e.preventDefault();
      speakTeaching(b.getAttribute("data-say"), {
        example: b.getAttribute("data-say-kind") === "example",
        slow: b.getAttribute("data-say-slow") === "1",
        gesture: true,
      });
    });
    bindRelatedUi();
    const accentBtn = $("btn-accent");
    if (accentBtn) {
      const syncAccentBtn = () => {
        if (!wordSpeech) {
          accentBtn.hidden = true;
          return;
        }
        const us = wordSpeech.getState().accent === "en-US";
        accentBtn.hidden = false;
        accentBtn.textContent = us ? "美音" : "英音";
        accentBtn.title = us ? "美式英语" : "英式英语";
        accentBtn.setAttribute("aria-label", us
          ? "当前美式英语发音，点按改为英式"
          : "当前英式英语发音，点按改为美式");
      };
      syncAccentBtn();
      accentBtn.addEventListener("click", () => {
        if (!wordSpeech) return;
        const next = wordSpeech.getState().accent === "en-US" ? "en-GB" : "en-US";
        try { wordSpeech.setAccent(next); } catch (_) { return; }
        syncAccentBtn();
      });
    }
    renderStats();
  }

  // test hook (harmless in production)
  window.__QM_NOTE_BANKS = function () {
    absorbLoadedBanks();
    const home = $("screen-home");
    if (home && home.classList.contains("active")) renderStats();
    const levels = $("screen-levels");
    if (levels && levels.classList.contains("active")) renderLevels();
  };

  window.__QM = {
    switchTrack, computeStats,
    get track() { return currentTrack; },
    get levels() { return LEVELS; },
    get challengeMs() { return SRS.CHALLENGE_MS; },
    debugExpireChallenge() {
      if (!challengeActive || challengeFailed) return false;
      challengeDeadline = Date.now() - 1;
      tickChallenge();
      return true;
    },
    debugCelebrateChallenge() {
      if (!challengeActive || challengeFailed) return false;
      onLevelClear();
      return true;
    },
    debugSetChallengeRoll(roll) {
      forcedChallengeRoll = roll;
    },
    getSave() { return save; },
    notebookWord(word, track) {
      const bank = findTrack(track || currentTrack);
      for (let li = 0; li < (bank.sets || []).length; li++) {
        const found = findSurface(bank.sets[li], word);
        if (found) {
          const exampleEn = found.example_en && !isPlaceholderExample(found.example_en) ? String(found.example_en) : "";
          return {
            levelIdx: li,
            cardKey: Sense.cardKeyFor(bank.id, li, found.word),
            gloss: found.meaning_zh || "",
            example_en: exampleEn,
            example_zh: exampleEn && found.example_zh ? String(found.example_zh) : "",
          };
        }
      }
      return null;
    },
    questionSnapshot() {
      const owner = window.QuizMarioAccountStore && window.QuizMarioAccountStore.owner();
      if (!document.documentElement.classList.contains("session-ok") || !owner || !currentNotebookQuestion ||
          currentNotebookQuestion.owner !== owner || !$("screen-play").classList.contains("active")) return null;
      return JSON.parse(JSON.stringify(currentNotebookQuestion));
    },
    updateQuestionNotebook(change, expectedOwner) {
      const owner = window.QuizMarioAccountStore && window.QuizMarioAccountStore.owner();
      if (!owner || owner !== expectedOwner || !document.documentElement.classList.contains("session-ok")) throw new Error("请先完成本账号的进度读取。");
      const next = JSON.parse(JSON.stringify(save));
      if (!next.questionNotebook) next.questionNotebook = {};
      change(next.questionNotebook);
      next.updatedAt = new Date().toISOString();
      writeLocalSave(next); // Fail visibly before accepting an in-memory-only collection.
      save = next;
      persist({keepUpdatedAt:true});
    },
    updateNotebook(change) {
      if (!document.documentElement.classList.contains("session-ok")) throw new Error("请先完成本账号的进度读取。");
      change(ensureWrongBook());
      persist();
      refreshHomeQueues();
    },
    applyCloudSave(data, expectedOwner) {
      let payload = data;
      if (payload && payload.save && !payload.cards) payload = payload.save;
      if (!payload || typeof payload !== "object") throw new Error("Invalid cloud save");
      saveAccountOwner(expectedOwner, true);
      applySaveObject(snapshotToSave(payload), { keepUpdatedAt: true, upload: false });
    },
    applySyncedSave(data, expectedOwner) {
      saveAccountOwner(expectedOwner);
      // Rebase acknowledged counters without leaving the current exercise.
      // A clear written on this page must survive an older snapshot.
      const incoming = snapshotToSave(data);
      incoming.mustPractice = RQ.retainMustClear(save && save.mustPractice, incoming.mustPractice);
      save = incoming;
      // The received snapshot's globals belong to its selected course. Swap
      // them through the existing maps before keeping this page's course.
      save.trackUnlock[save.track] = save.unlockedLevel;
      save.trackStars[save.track] = save.levelStars;
      save.track = currentTrack;
      save.unlockedLevel = Math.max(1, save.trackUnlock[currentTrack] || 1);
      save.levelStars = save.trackStars[currentTrack] || {};
      persist({ keepUpdatedAt: true, upload: false });
      paintOralOutput();
      const home = $("screen-home");
      if (home && home.classList.contains("active")) renderStats();
    },
    touchUpdatedAt() {
      save.updatedAt = new Date().toISOString();
      persist({ keepUpdatedAt: true, upload: false });
      return save.updatedAt;
    },
    setProfile(name, cls) {
      if (!save.profile || typeof save.profile !== "object" || Array.isArray(save.profile)) {
        save.profile = { name: "", cls: "" };
      }
      var nextName = typeof name === "string" ? name : (save.profile.name || "");
      var nextCls = typeof cls === "string" ? cls : (save.profile.cls || "");
      if (save.profile.name === nextName && save.profile.cls === nextCls) {
        return { name: save.profile.name, cls: save.profile.cls };
      }
      save.profile.name = nextName;
      save.profile.cls = nextCls;
      persist();
      return { name: save.profile.name, cls: save.profile.cls };
    },
  };

  // --- Wire UI ---

  if ($("btn-unknown")) $("btn-unknown").addEventListener("click", () => grade(false, false, "", "unknown"));
  if ($("btn-export")) $("btn-export").addEventListener("click", exportProgressFile);
  if ($("btn-import")) $("btn-import").addEventListener("click", () => $("import-file").click());
  if ($("import-file")) $("import-file").addEventListener("change", (e) => {
    const f = e.target.files && e.target.files[0];
    if (f) importProgressFile(f);
    e.target.value = "";
  });
  if ($("btn-copy-code")) $("btn-copy-code").addEventListener("click", copyBackupCode);
  if ($("btn-paste-code")) $("btn-paste-code").addEventListener("click", importFromBackupCode);

  const MUST_EMPTY = "今天没有到期词、错词或 ALS 复练建议。先去闯关，到时间的词和错过的词会进今日必练。";

  function normalizeMustPractice(raw) {
    const row = raw && typeof raw === "object" ? raw : {};
    const next = {
      day: typeof row.day === "string" ? row.day : "",
      started: !!row.started,
      dismissed: !!row.dismissed,
    };
    if (row.cleared) next.cleared = true;
    const clearedAt = Number(row.clearedAt);
    if (Number.isFinite(clearedAt) && clearedAt > 0) next.clearedAt = clearedAt;
    const doneToday = Math.floor(Number(row.doneToday) || 0);
    if (Number.isFinite(doneToday) && doneToday > 0) next.doneToday = doneToday;
    return next;
  }

  function ensureWrongBook() {
    if (!save.wrongBook || typeof save.wrongBook !== "object" || Array.isArray(save.wrongBook)) {
      save.wrongBook = {};
    }
    return save.wrongBook;
  }

  function openedGroupLimit() {
    return Math.min(LEVELS.length, Math.max(1, save.unlockedLevel || 1));
  }

  /** Frontier groups plus every 固定搭配 set. Does not rewrite unlockedLevel. */
  function openedLevelIdxs() {
    const limit = openedGroupLimit();
    const idxs = [];
    for (let li = 0; li < LEVELS.length; li++) {
      if (li < limit || isAlwaysUnlockedSet(li + 1)) idxs.push(li);
    }
    return idxs;
  }

  function learnerEvents() {
    return window.QuizMarioLearnerEvents || null;
  }

  function emitLearnerAnswer(correct, card, chosen, outcome, attempt) {
    const LE = learnerEvents();
    if (!LE || !card || typeof LE.record !== "function") return;
    const kind = outcome || (correct ? "correct" : "wrong");
    const type = kind === "unknown" && LE.TYPES.UNKNOWN ? LE.TYPES.UNKNOWN : (correct ? LE.TYPES.CORRECT : LE.TYPES.WRONG);
    const input = {
      event_type: type,
      headword: card.word,
      item_id: card.key,
      track: currentTrack,
      gloss_zh: card.meaning_zh || "",
      outcome: kind,
    };
    const mode = Practice.sessionAnswerMode(sessionKind, sessionDirection);
    if (mode.evidence_kind) input.evidence_kind = mode.evidence_kind;
    if (mode.typed) {
      const prog = card && card.key ? getProg(card.key) : null;
      input.independent = !!(prog && Practice.isIndependentSpelling && Practice.isIndependentSpelling(prog.spelling));
    }
    if (correct && sessionKind === "must" && mode.evidence_kind === "mc_production" &&
        card.fromAls && card.alsReviewEventId && attempt?.firstTry && !attempt.hintSeen) {
      input.als_review_event_id = card.alsReviewEventId;
      input.independent = true;
    }
    input.task_direction = sessionDirection;
    if (kind === "wrong" && chosen) input.answer = chosen;
    try { LE.record(input); } catch (_) {}
  }

  function emitWrongBook(card) {
    const LE = learnerEvents();
    if (!LE || !card || typeof LE.record !== "function") return;
    try {
      LE.record({
        event_type: LE.TYPES.WRONG_BOOK,
        headword: card.word || card.lemma,
        item_id: card.key || card.cardKey || "",
        track: card.track || currentTrack,
        gloss_zh: card.meaning_zh || "",
      });
    } catch (_) {}
  }

  function findSurface(words, lemma) {
    if (!words || typeof words.find !== "function") return null;
    const id = Sense.senseId(lemma);
    return words.find((x) => Sense.senseId(x.word) === id)
      || words.find((x) => String(x.word).toLowerCase() === String(lemma || "").trim().toLowerCase());
  }

  function glossAt(levelIdx, lemma) {
    const w = findSurface(LEVELS[levelIdx] || [], lemma);
    return w ? (w.meaning_zh || "") : "";
  }

  function signalDueItems(items) {
    const LE = learnerEvents();
    if (!LE || typeof LE.recordDue !== "function" || !items || !items.length) return;
    try {
      LE.recordDue(items.map((it) => ({
        headword: it.word,
        item_id: it.key,
        track: currentTrack,
        gloss_zh: it.meaning_zh || "",
        due_ms: it.dueAt || 0,
      })));
    } catch (_) {}
  }

  function rememberMiss(card, prog, selfReported) {
    if (!card || !card.word) return null;
    const mistakes = notebookErrors(prog);
    const existing = ensureWrongBook()[RQ.lemmaKey(currentTrack, card.word)];
    if (mistakes < 2 && !(existing && existing.active) && !selfReported) return null;
    const res = RQ.touchWrongBook(ensureWrongBook(), {
      lemmaKey: RQ.lemmaKey(currentTrack, card.word),
      lemma: card.word,
      track: currentTrack,
      levelIdx: card.levelIdx != null ? card.levelIdx : (currentLevel - 1),
      cardKey: card.key,
      now: Date.now(),
    }, Object.assign({}, prog, {wrong:mistakes}), "miss");
    if (res && res.row) {
      res.row.source = res.row.source || (selfReported ? "self_report" : "auto");
      res.row.gloss_zh = res.row.gloss_zh || card.meaning_zh || "";
      res.row.kind = /\s/.test(card.word) ? "phrase" : "word";
      res.row.updatedAt = Date.now();
    }
    if (res && res.entered) {
      if (selfReported) {
        const LE = learnerEvents();
        if (LE) LE.record({event_type:"vocab.notebook_add",headword:card.word,item_id:card.key,track:currentTrack,gloss_zh:card.meaning_zh || ""});
      } else emitWrongBook(card);
    }
    return res;
  }

  function notebookErrors(prog) {
    const api = window.QuizMarioNotebook;
    if (api) return api.errors(prog);
    const p = prog || {}, s = p.spelling || {};
    return Number(p.wrong || 0) + Number(s.wrong != null ? s.wrong : Number((s.typed || {}).wrong || 0) + Number((s.mc || {}).wrong || 0)) + Number((p.polysemy || {}).wrong || 0) + Number((p.collocationEvidence || {}).wrong || 0);
  }

  function scanWrongBook() {
    const book = ensureWrongBook();
    const before = new Set();
    for (const k of Object.keys(book)) {
      if (book[k] && book[k].active) before.add(k);
    }
    const entries = [];
    const opened = openedLevelIdxs();
    for (let oi = 0; oi < opened.length; oi++) {
      const li = opened[oi];
      const words = LEVELS[li] || [];
      for (const w of words) {
        const key = cardKey(li, w.word);
        const prog = save.cards[key];
        if (!prog) continue;
        entries.push({
          lemmaKey: RQ.lemmaKey(currentTrack, w.word),
          lemma: w.word,
          track: currentTrack,
          levelIdx: li,
          cardKey: key,
          prog: Object.assign({}, prog, {wrong:notebookErrors(prog)}),
          now: Date.now(),
        });
      }
    }
    const added = RQ.scanCumulative(book, entries);
    if (added > 0) {
      for (const entry of entries) {
        const row = book[entry.lemmaKey];
        if (!row || !row.active || before.has(entry.lemmaKey)) continue;
        emitWrongBook({
          word: entry.lemma,
          key: entry.cardKey,
          track: entry.track,
          meaning_zh: glossAt(entry.levelIdx, entry.lemma),
        });
      }
    }
    return added;
  }

  function dueQueueItems(now) {
    const idxs = openedLevelIdxs();
    const groups = idxs.map((li) => ({ levelIdx: li, words: LEVELS[li] || [] }));
    // collectDue keeps levelIdx < unlockedLevel. Raise that ceiling to the last
    // included index so a 固定搭配 set is due-eligible without writing trackUnlock.
    let openedThrough = Math.max(1, save.unlockedLevel || 1);
    for (let i = 0; i < idxs.length; i++) openedThrough = Math.max(openedThrough, idxs[i] + 1);
    const rows = RQ.collectDue({
      groups: groups,
      unlockedLevel: openedThrough,
      cards: save.cards,
      now: now || Date.now(),
      cardKey: function (levelIdx, word) { return cardKey(levelIdx, word); },
      isNewCard: SRS.isNewCard,
      isDue: SRS.isDue,
    });
    return rows.map((row) => {
      const it = enrichItem(row.word, row.levelIdx, 0);
      it.levelIdx = row.levelIdx;
      return it;
    });
  }

  function wrongBookQueueItems() {
    scanWrongBook();
    const rows = RQ.activeWrongEntries(ensureWrongBook(), currentTrack);
    const items = [];
    for (const row of rows) {
      const li = row.levelIdx || 0;
      const words = LEVELS[li] || [];
      const w = findSurface(words, row.lemma || "");
      if (!w) continue;
      const it = enrichItem(w, li, 0);
      it.levelIdx = li;
      const prog = save.cards[row.cardKey] || save.cards[it.key];
      it._wrong = prog ? (prog.wrong || 0) : (row.priority || 0);
      it._missAt = row.lastMissAt || 0;
      items.push(it);
    }
    items.sort((a, b) => (b._wrong - a._wrong) || (a._missAt - b._missAt));
    return items;
  }

  function cardInWrongBook(card) {
    if (!card || !card.word) return false;
    const row = ensureWrongBook()[RQ.lemmaKey(currentTrack, card.word)];
    return !!(row && row.active);
  }

  let alsReviewOwner = "", alsReviewRows = [], alsReviewRefresh = null, alsReviewFetchedAt = 0;

  function currentReviewOwner() {
    const cloud = window.QuizMarioCloud;
    return signedIn() && cloud.userId ? cloud.userId() : "";
  }

  function refreshAlsReview() {
    const owner = currentReviewOwner();
    if (owner !== alsReviewOwner) {
      alsReviewOwner = owner;
      alsReviewRows = [];
      alsReviewRefresh = null;
      alsReviewFetchedAt = 0;
    }
    if (!owner || alsReviewRefresh || Date.now() - alsReviewFetchedAt < 55000) return;
    const client = window.QuizMarioCloudClient && window.QuizMarioCloudClient.client();
    const sync = window.QuizMarioSyncCore;
    if (!client || !sync) return;
    const pull = (async () => {
      const rows = [];
      for (let offset = 0; currentReviewOwner() === owner; offset += 250) {
        const query = client.from("als_training_results")
          .select("learner_id,user_id,event_id,created_at,headword,payload")
          .eq("source", "als").eq("event_type", "als.training_result")
          .eq("learner_id", owner).eq("user_id", owner)
          .not("payload->>lexical_review", "is", null)
          .order("created_at", { ascending: false }).order("event_id")
          .range(offset, offset + 249);
        const answer = await sync.request(query, 6000);
        if (answer.error || !Array.isArray(answer.data)) return;
        rows.push(...answer.data);
        if (answer.data.length < 250) break;
      }
      if (currentReviewOwner() !== owner || alsReviewRefresh !== pull) return;
      alsReviewRows = RQ.alsReviewNominations(rows, owner);
      alsReviewFetchedAt = Date.now();
      const home = $("screen-home");
      if (home && home.classList.contains("active")) refreshHomeQueues();
    })();
    alsReviewRefresh = pull;
    pull.catch(() => {}).finally(() => {
      if (alsReviewRefresh === pull) alsReviewRefresh = null;
    });
  }

  function alsReviewItems() {
    if (!alsReviewOwner || currentReviewOwner() !== alsReviewOwner || !alsReviewRows.length) return [];
    const groups = openedLevelIdxs();
    const result = [];
    for (const row of alsReviewRows) {
      if (row.payload.track !== currentTrack) continue;
      const candidates = [];
      for (const level of groups) {
        for (const word of LEVELS[level] || []) {
          const key = cardKey(level, word.word);
          if (RQ.alsReviewMatches(row, { ...word, key, track: currentTrack, sense: Sense.senseId(word.word) })) {
            candidates.push({ key, level, word });
          }
        }
      }
      if (candidates.length !== 1) continue;
      const { key, level, word } = candidates[0];
      const at = Date.parse(row.created_at);
      if ((save.cards[key]?.alsReviewThrough || 0) >= at) continue;
      result.push({ ...enrichItem(word, level, 0), alsReviewAt: at, alsReviewEventId: row.event_id });
    }
    return result;
  }

  function practiceTone(item) {
    const key = item && (item.key || item.cardKey);
    const prog = key ? (save.cards || {})[key] : null;
    const count = prog ? notebookErrors(prog) : 0;
    const api = window.QuizMarioNotebook;
    if (api && typeof api.missBand === "function") {
      const band = api.missBand(count);
      return band && band.tone ? band.tone : "";
    }
    return RQ.missTone(count);
  }

  function itemForCardKey(key) {
    const idxs = openedLevelIdxs();
    for (let i = 0; i < idxs.length; i++) {
      const li = idxs[i];
      const words = LEVELS[li] || [];
      for (let w = 0; w < words.length; w++) {
        if (!words[w] || cardKey(li, words[w].word) !== key) continue;
        const it = enrichItem(words[w], li, 0);
        it.levelIdx = li;
        return it;
      }
    }
    return null;
  }

  /** Same-day 1/3 and 2/3 answers stay in 今日必练 after SM-2 moves their due date. */
  function continuingMustItems(day) {
    const hold = RQ.normalizeMustDayHold(save.mustDayHold);
    const keys = Object.keys(hold);
    const items = [];
    for (let i = 0; i < keys.length; i++) {
      if (!RQ.unheldMustStreak(hold, keys[i], day)) continue;
      const it = itemForCardKey(keys[i]);
      if (it) items.push(it);
    }
    return items;
  }

  function mustProgressHtml() {
    if (sessionKind !== "must" || !currentCard || !currentCard.key) return "";
    if (cardInWrongBook(currentCard)) {
      const row = ensureWrongBook()[RQ.lemmaKey(currentTrack, currentCard.word)];
      const need = RQ.WRONG_BOOK_GRADUATE || 2;
      const next = Math.min(need, Math.max(1, ((row && row.streak) || 0) + 1));
      if (next >= need) {
        return '<div class="fb-meta">红/黄错词连续答对 ' + next + "/" + need + "，确认后移出今日任务，待观察；记录保留</div>";
      }
      return '<div class="fb-meta">红/黄错词连续答对 ' + next + "/" + need + "</div>";
    }
    if (!RQ.needsMustStreak(currentCard)) {
      return '<div class="fb-meta">确认本次复习后，移除这条 ALS 建议。</div>';
    }
    return '<div class="fb-meta">确认本次复习后，按 FSRS 排程移出今日必练。</div>';
  }

  function mustQueueOpts(now, extra) {
    const when = now || Date.now();
    const day = todayKey(when);
    return Object.assign({
      day: day,
      book: ensureWrongBook(),
      hold: save.mustDayHold,
      continuing: continuingMustItems(day),
      tone: practiceTone,
      record: save.mustPractice,
    }, extra || {});
  }

  function mustPracticeItems(now) {
    const when = now || Date.now();
    return RQ.buildMustQueue(dueQueueItems(when), wrongBookQueueItems(), alsReviewItems(), mustQueueOpts(when));
  }

  function mustCardStillQueued(card, now) {
    const id = card && (card.key || card.cardKey);
    if (!id) return false;
    const when = now || Date.now();
    const items = RQ.buildMustQueue(
      dueQueueItems(when),
      wrongBookQueueItems(),
      alsReviewItems(),
      mustQueueOpts(when, { maxItems: 0 })
    );
    return items.some((it) => (it.key || it.cardKey) === id);
  }

  function noteMustCardProgress(card, now) {
    if (!card || mustCardStillQueued(card, now)) return;
    save.mustPractice = RQ.noteMustCompleted(save.mustPractice, todayKey(now), 1);
  }

  function queueModeLabel(kind) {
    if (kind === "must") return "今日必练";
    if (kind === "due") return "今日到期";
    if (kind === "spelling") return sessionDirection === "polysemy" ? "一词多义" : "拼写";
    return "错词本";
  }

  function syncSpellingButton() {
    const btn = $("btn-spelling");
    if (!btn) return;
    const poly = currentTrack === "gaokao" && window.QuizMarioPolysemy && QuizMarioPolysemy.isPolysemyTrack(currentTrack);
    btn.textContent = poly ? "一词多义" : "拼写";
    btn.setAttribute("aria-label", poly ? "高考一词多义" : "拼写");
    const extra = $("btn-polysemy");
    if (extra) extra.hidden = currentTrack !== "ielts";
  }

  function todayKey(now) {
    return SRS.calendarDay(now || Date.now());
  }

  function signedIn() {
    return !!(window.QuizMarioCloud && typeof window.QuizMarioCloud.loggedIn === "function" && window.QuizMarioCloud.loggedIn());
  }

  function setCountBadge(id, n) {
    const el = $(id);
    if (!el) return;
    el.textContent = String(n);
    el.hidden = !(n > 0);
  }

  function showQueueEmpty(text) {
    const el = $("queue-empty");
    if (!el) return;
    el.hidden = false;
    el.textContent = text;
  }

  function hideQueueEmpty() {
    const el = $("queue-empty");
    if (el) el.hidden = true;
  }

  function applyHomePrimacy(mode) {
    const must = $("btn-must-practice");
    const cont = $("btn-continue");
    const queues = $("home-queues");
    const home = $("screen-home");
    if (home) home.setAttribute("data-review-primacy", mode);
    if (!must || !cont) return;
    if (mode === "hidden") {
      must.hidden = true;
      must.classList.remove("is-hero");
      cont.classList.remove("secondary");
      if (queues) queues.hidden = true;
      return;
    }
    must.hidden = false;
    if (mode === "primary") {
      if (queues) {
        queues.hidden = false;
        queues.appendChild(must);
      }
      must.classList.remove("secondary");
      must.classList.add("is-hero");
      cont.classList.add("secondary");
      return;
    }
    must.classList.add("secondary");
    must.classList.remove("is-hero");
    cont.classList.remove("secondary");
    cont.insertAdjacentElement("afterend", must);
    if (queues) queues.hidden = true;
  }

  function dismissMustGate() {
    const gate = $("must-gate");
    if (gate) gate.hidden = true;
  }

  function maybeShowMustGate(count) {
    const gate = $("must-gate");
    if (!gate) return;
    const show = RQ.shouldShowSoftGate({
      signedIn: signedIn(),
      count: count,
      day: todayKey(),
      record: save.mustPractice,
    });
    if (!show) {
      gate.hidden = true;
      return;
    }
    const copy = $("must-gate-copy");
    if (copy) copy.textContent = "今天有 " + count + " 道复练，先清掉？";
    const wasHidden = gate.hidden;
    gate.hidden = false;
    if (wasHidden) {
      const start = $("btn-must-start");
      if (start && typeof start.focus === "function") start.focus();
    }
  }

  function refreshHomeQueues() {
    if (!$("btn-must-practice")) return;
    hideQueueEmpty();
    const added = scanWrongBook();
    const merged = mustPracticeItems();
    signalDueItems(merged.filter((it) => it.fromDue));
    setCountBadge("must-badge", merged.length);
    const mode = RQ.homePrimacy({
      count: merged.length,
      day: todayKey(),
      record: save.mustPractice,
    });
    applyHomePrimacy(mode);
    const hint = $("continue-hint");
    if (hint) {
      hint.hidden = false;
      if (merged.length > 0 && mode === "primary") {
        hint.textContent = "今天有 " + merged.length + " 道复练，先做今日必练。";
      } else if (merged.length > 0) {
        hint.textContent = "今日必练还剩 " + merged.length + " 道。继续闯关是看英文选中文。";
      } else {
        hint.textContent = "今天没有到期词、错词或 ALS 复练建议。继续闯关是看英文选中文。";
      }
    }
    const alsCount = merged.filter(item => item.fromAls).length;
    if (hint && alsCount) hint.textContent += " 其中 " + alsCount + " 道来自 ALS 搭配或词义复练建议。";
    maybeShowMustGate(merged.length);
    if (added > 0) persist();
  }

  window.__QM.onSessionReady = function () {
    refreshAlsReview();
    const home = $("screen-home");
    if (home && home.classList.contains("active")) refreshHomeQueues();
  };

  window.addEventListener("focus", refreshAlsReview);
  setInterval(() => {
    const home = $("screen-home");
    if (!document.hidden && home && home.classList.contains("active")) refreshAlsReview();
  }, 60000);

  function markMust(action) {
    save.mustPractice = RQ.markDailyGate(save.mustPractice, todayKey(), action);
    persist();
  }

  async function startMustPractice() {
    const owner = currentReviewOwner(), track = currentTrack;
    refreshAlsReview();
    try { await ensurePlaySets(openedLevelIdxs()); }
    catch (error) { trackLoadStatus((error && error.message) || "今日必练暂时无法打开，请重试。"); return; }
    if (track !== currentTrack || owner !== currentReviewOwner() || !signedIn()) return;
    const items = mustPracticeItems();
    markMust("start");
    dismissMustGate();
    if (!items.length) {
      showQueueEmpty(MUST_EMPTY);
      refreshHomeQueues();
      return;
    }
    hideQueueEmpty();
    signalDueItems(items.filter((it) => it.fromDue));
    startQueueSession("must", items);
  }

  function laterMustPractice() {
    markMust("dismiss");
    dismissMustGate();
    refreshHomeQueues();
  }

  async function startPolysemySession() {
    const banks = window.QuizMarioBanks;
    const bank = findTrack(currentTrack);
    if (bank && bank.lazy && banks && !bank.loaded && typeof banks.fillTrack === "function") {
      trackLoadStatus("正在加载" + (bank.name || "词库") + "…");
      try { await banks.fillTrack(currentTrack); }
      catch (error) { trackLoadStatus((error && error.message) || "一词多义词库加载失败，请重试。"); return; }
      trackLoadStatus("");
      absorbLoadedBanks();
    }
    const api = window.QuizMarioPolysemy;
    const built = [];
    if (api && typeof api.optionSet === "function") {
      for (let li = 0; li < LEVELS.length; li++) {
        const words = LEVELS[li] || [];
        for (let i = 0; i < words.length; i++) {
          const builtSense = api.optionSet(words[i]);
          if (!builtSense) continue;
          const item = enrichItem(words[i], li, i);
          item.senseContext = builtSense.context;
          item.senseCorrect = builtSense.correct;
          item.senseOptions = builtSense.options.slice();
          if (builtSense.ipa) item.ipa = builtSense.ipa;
          built.push(item);
        }
      }
    }
    if (!built.length) {
      showQueueEmpty("当前词库里还没有对得上的一词多义。");
      return;
    }
    hideQueueEmpty();
    shuffle(built);
    startQueueSession("spelling", built.slice(0, 8), { direction: "polysemy" });
  }

  async function startSpellingSession() {
    if (currentTrack === "gaokao" && window.QuizMarioPolysemy && QuizMarioPolysemy.isPolysemyTrack(currentTrack)) {
      await startPolysemySession();
      return;
    }
    const lvl = Math.min(Math.max(1, save.unlockedLevel || 1), LEVEL_COUNT);
    try { await ensurePlaySets([lvl - 1]); }
    catch (error) { trackLoadStatus((error && error.message) || "这一组加载失败，请重试。"); return; }
    currentLevel = lvl;
    const words = LEVELS[lvl - 1] || [];
    const items = words.map((w, idx) => enrichItem(w, lvl - 1, idx));
    const now = Date.now();
    const due = [];
    const neu = [];
    const rest = [];
    for (const it of items) {
      const p = getProg(it.key);
      if (isNewCard(p)) neu.push(it);
      else if (isDue(p, now)) due.push(it);
      else rest.push(it);
    }
    const budget = Practice.newWordBudget({
      beginner: Practice.isBeginner(countSeenCards()),
      dueCount: due.length,
      mode: "spelling",
      newAvailable: neu.length,
    });
    const q = due.slice();
    q.push(...neu.slice(0, budget));
    const batch = q.length ? q : (rest.length ? rest.slice(0, Practice.BEGINNER_NEW) : items.slice(0, Practice.BEGINNER_NEW));
    if (!batch.length) {
      showQueueEmpty("这一组还没有可以拼写的词。");
      return;
    }
    hideQueueEmpty();
    startQueueSession("spelling", batch);
  }

  function startQueueSession(kind, items, opts) {
    opts = opts || {};
    collocFlow.abandon();
    playGen += 1;
    levelClearing = false;
    sessionKind = kind;
    sessionDirection = opts.direction || (kind === "spelling" ? "spelling" : "form");
    sessionMode = "study";
    sessionWrongs = [];
    sessionStartedClear = true;
    queue = items.slice();
    requeueSoon.length = 0;
    stepCounter = 0;
    sessionSeen = 0;
    sessionTarget = Math.max(queue.length, 1);
    firstCardOfSession = true;
    killStreak = 0;
    pendingRate = false;
    challengeFailed = false;
    hideKillBanner();
    stopChallenge();
    clearAnswerSurfaces();
    const check = $("btn-check-spelling");
    if (check) check.disabled = false;
    const input = $("answer-input");
    if (input) input.disabled = false;
    hideQueueEmpty();
    showScreen("play");
    const playLevel = $("play-level");
    const modeLabel = queueModeLabel(kind);
    if (playLevel) playLevel.textContent = modeLabel;
    const progressLabel = $("set-progress-label");
    if (progressLabel) progressLabel.textContent = modeLabel;
    refreshHud();
    nextCard();
  }

  /** Optional share card. A missing script or a throw must not block 通关 / 下一组. */
  function offerSetShare(kind) {
    try {
      const box = $("share-achievement");
      const sheet = $("share-sheet");
      if (box) box.hidden = true;
      if (sheet) sheet.hidden = true;
      const api = window.QuizMarioShare;
      if (!api || typeof api.onSetComplete !== "function") return;
      let email = "";
      try {
        const raw = localStorage.getItem("quizmario-auth");
        const saved = raw && JSON.parse(raw);
        if (saved && saved.user && saved.user.email) email = String(saved.user.email);
      } catch (_) {}
      api.onSetComplete({
        kind: kind === "level" ? "level" : "session",
        label: kind === "level" ? setTitle(currentLevel) : "",
        name: (save && save.profile && save.profile.name) || "",
        email: email,
      });
    } catch (_) {}
  }

  function finishQueueSession() {
    stopChallenge();
    pendingRate = false;
    awaiting = true;
    const kind = sessionKind;
    for (const id of ["btn-clear-universe", "btn-clear-universe-list"]) {
      const link = $(id); if (link) link.hidden = true;
    }
    const trophy = $("clear-trophy");
    if (trophy) trophy.hidden = true;
    const achEl = $("clear-achievement");
    if (achEl) {
      achEl.hidden = true;
      achEl.textContent = "";
    }
    const starEl = $("clear-stars");
    if (starEl) starEl.innerHTML = "";
    const clearScreen = $("screen-clear");
    if (clearScreen) clearScreen.classList.remove("challenge-win");
    const nextBtn = $("btn-next-level");
    if (nextBtn) nextBtn.hidden = true;
    const title = $("clear-title");
    const msg = $("clear-msg");
    if (kind === "must") {
      const left = mustPracticeItems().length;
      const round = RQ.noteMustRoundEnd(save.mustPractice, todayKey(), left, Date.now());
      if (round.cleared) {
        save.mustPractice = round.record;
        persist();
      }
      if (title) title.textContent = left ? "这轮今日必练练完了" : "今日必练清空了";
      if (msg) msg.textContent = left
        ? ("还剩 " + left + " 道。连续答对三次后移出今日任务，待观察；记录保留。")
        : "这批到期的词都见过了。连续答对三次后移出今日任务，待观察；记录保留。";
    } else if (kind === "due") {
      if (title) title.textContent = "今日到期练完了";
      if (msg) msg.textContent = "这批到期的词都见过了。还没到时间的，会按记忆曲线再出现。";
    } else if (kind === "spelling") {
      if (sessionDirection === "polysemy") {
        if (title) title.textContent = "这轮一词多义练完了";
        if (msg) msg.textContent = "一词多义单独记，不改变本组通关。中考拼写仍是键入英文。";
      } else {
        if (title) title.textContent = "这轮拼写练完了";
        if (msg) msg.textContent = "键入拼写单独记，不改变本组通关。旧的选择成绩不算独立拼写。";
      }
    } else {
      const left = wrongBookQueueItems().length;
      if (title) title.textContent = "这轮错词练完了";
      if (msg) msg.textContent = left
        ? ("错词本还剩 " + left + " 个。连续答对三次后移出今日任务，待观察；记录保留。")
        : "连续答对三次后移出今日任务，待观察；记录保留。";
    }
    if (kind === "spelling" && UniverseProgress) {
      UniverseProgress.recordCompleted(save, currentTrack, currentLevel, Date.now());
      persist();
    }
    showScreen("clear");
    offerSetShare(kind);
    if (kind === "spelling") openClearedSetUniverse();
  }

  async function enterExam(id) {
    if (!document.documentElement.classList.contains("session-ok")) {
      location.replace("login.html");
      return;
    }
    if (await switchTrack(id)) showScreen("home");
  }
  if ($("btn-gate-zhongkao")) $("btn-gate-zhongkao").addEventListener("click", () => enterExam("zhongkao"));
  if ($("btn-gate-gaokao")) $("btn-gate-gaokao").addEventListener("click", () => enterExam("gaokao"));
  if ($("btn-gate-ielts")) $("btn-gate-ielts").addEventListener("click", () => enterExam("ielts"));
  if ($("btn-gate-cet4")) $("btn-gate-cet4").addEventListener("click", () => enterExam("cet4"));
  if ($("btn-polysemy")) $("btn-polysemy").addEventListener("click", () => startPolysemySession());
  if ($("btn-back-gate")) $("btn-back-gate").addEventListener("click", () => showScreen("gate"));

  $("btn-continue").addEventListener("click", () => {
    hideQueueEmpty();
    const lvl = Math.min(save.unlockedLevel, LEVEL_COUNT);
    startLevel(lvl);
  });
  if ($("btn-challenge")) $("btn-challenge").addEventListener("click", () => {
    const lvl = Math.min(Math.max(1, save.unlockedLevel || 1), LEVEL_COUNT);
    hideQueueEmpty();
    startLevel(lvl, { mode: "challenge" });
  });
  if ($("btn-spelling")) $("btn-spelling").addEventListener("click", () => startSpellingSession());
  if ($("btn-check-spelling")) $("btn-check-spelling").addEventListener("click", () => submitTypedSpelling());
  if ($("btn-must-practice")) $("btn-must-practice").addEventListener("click", () => startMustPractice());
  if ($("btn-must-start")) $("btn-must-start").addEventListener("click", () => startMustPractice());
  if ($("btn-must-later")) $("btn-must-later").addEventListener("click", () => laterMustPractice());
  $("btn-levels").addEventListener("click", () => {
    renderLevels();
    showScreen("levels");
  });
  $("btn-back-home").addEventListener("click", () => showScreen("home"));
  $("btn-reset").addEventListener("click", () => {
    const cloudNote = (window.QuizMarioCloud && window.QuizMarioCloud.loggedIn && window.QuizMarioCloud.loggedIn())
      ? "\n\n你已登录：这只清空本机。云端进度还在，刷新页面会再同步下来。"
      : "";
    if (confirm("Reset all Vocab Spotlight progress on this browser?" + cloudNote)) {
      if (window.QuizMarioAccountStore) window.QuizMarioAccountStore.remove(STORAGE_KEY);
      else localStorage.removeItem(STORAGE_KEY);
      if (window.QuizMarioLearnerEvents && typeof window.QuizMarioLearnerEvents.clear === "function") {
        window.QuizMarioLearnerEvents.clear();
      }
      try {
        if (window.QuizMarioShare && typeof window.QuizMarioShare.clearLocal === "function") {
          window.QuizMarioShare.clearLocal();
        }
      } catch (_) {}
      save = loadSave();
      sortMode = "default";
      voiceOn = true;
      currentLevel = 1;
      applyTrack("core", true);
      killStreak = 0;
      pendingRate = false;
      refreshHud();
      refreshHomeQueues();
      alert("Progress cleared.");
    }
  });
  $("btn-quit").addEventListener("click", () => {
    playGen += 1;
    stopChallenge();
    challengeFailed = false;
    showScreen("home");
    renderStats();
    refreshHud();
  });
  if ($("btn-fail-retry")) $("btn-fail-retry").addEventListener("click", () => {
    challengeFailed = false;
    startLevel(currentLevel, { mode: "challenge" });
  });
  if ($("btn-fail-home")) $("btn-fail-home").addEventListener("click", () => {
    playGen += 1;
    challengeFailed = false;
    stopChallenge();
    showScreen("home");
    renderStats();
    refreshHud();
  });
  $("btn-clear-home").addEventListener("click", () => {
    showScreen("home");
    renderStats();
    refreshHud();
  });
  $("btn-next-level").addEventListener("click", () => {
    const cleared = isLevelClear(currentLevel);
    let next = cleared ? Math.min(LEVEL_COUNT, currentLevel + 1) : currentLevel;
    if (cleared && advanceFrontier(currentLevel)) persist();
    if (!isSetPlayable(next)) next = currentLevel;
    // A false clear (巩固 0/need) used to refuse Next or skip into another
    // empty clear screen. Resume this set, or open the next one when it really passed.
    startLevel(next);
  });

  // Voice toggle
  const voiceBtn = $("btn-voice-toggle");
  if (voiceBtn) {
    const syncVoiceBtn = () => {
      voiceBtn.textContent = voiceOn ? "🔊 连杀语音 On" : "🔇 连杀语音 Off";
      voiceBtn.classList.toggle("sort-active", voiceOn);
    };
    syncVoiceBtn();
    voiceBtn.addEventListener("click", () => {
      voiceOn = !voiceOn;
      persist();
      syncVoiceBtn();
      if (voiceOn) speakLine("First blood");
    });
  }

  // Number keys: Good/Easy while rating; else MC 1–4
  document.addEventListener("keydown", (e) => {
    if (document.querySelector("dialog[open]")) return;
    if (closeRelatedPeekOnKey(e)) return;
    const play = $("screen-play");
    if (!play || !play.classList.contains("active")) return;
    const cont = $("btn-feedback-continue");
    if (cont && e.key === "Enter") {
      e.preventDefault();
      cont.click();
      return;
    }
    if (pendingRate) {
      if (e.key === "1" || e.key.toLowerCase() === "g") {
        e.preventDefault();
        const b = $("btn-rate-good");
        if (b) b.click();
      } else if (e.key === "2" || e.key.toLowerCase() === "e") {
        e.preventDefault();
        const b = $("btn-rate-easy");
        if (b) b.click();
      }
      return;
    }
    if (!awaiting) {
      const typeRow = $("type-row");
      const typingTarget = e.target && e.target.id === "answer-input";
      const typing = typingTarget || (typeRow && !typeRow.hidden && (sessionKind === "spelling" || sessionDirection === "spelling"));
      if (typing && e.key === "Enter") {
        e.preventDefault();
        submitTypedSpelling();
        return;
      }
      if (typing) return;
      const n = parseInt(e.key, 10);
      if (n >= 1 && n <= 4) {
        const box = $("choices");
        const btn = box && box.querySelectorAll(".choice")[n - 1];
        if (btn) btn.click();
      }
    }
  });

  /**
   * zhongkao / gaokao / ielts / cet4 are the chooser courses. core and a missing
   * track still belong on the chooser.
   */
  function examTrackId(id) {
    return id === "zhongkao" || id === "gaokao" || id === "ielts" || id === "cet4" ? id : "";
  }

  let bootLandingDone = false;

  /**
   * Once the session is confirmed, open the saved exam home a single time.
   * 更换考级, practice, and a later sync reveal are left where they are.
   * Close / 退出 / Escape do not call this.
   */
  function landSavedExamTrack() {
    if (bootLandingDone) return;
    if (!document.documentElement.classList.contains("session-ok")) return;
    const gate = $("screen-gate");
    if (!gate || !gate.classList.contains("active")) {
      bootLandingDone = true;
      return;
    }
    const id = examTrackId(save && save.track);
    if (!id) {
      bootLandingDone = true;
      showScreen("gate");
      return;
    }
    // Open the home before remembering that boot finished. A failure while
    // warming a lazy bank must not leave this confirmed session on the chooser.
    showScreen("home");
    bootLandingDone = true;
    try {
      const bank = findTrack(id);
      if (bank && bank.lazy) followBanks(id);
    } catch (_) {}
  }

  // Boot. A lazy bank has no cards yet; do not replace the home shell.
  if (!LEVELS.length && !TRACKS.some((t) => t.lazy)) {
    $("screen-home").innerHTML = "<p style='padding:24px;text-align:center'>No vocabulary loaded. Check words.js.</p>";
  }
  applyTrack(save.track, true);
  sortMode = publicSortMode(save.sortMode);
  save.sortMode = sortMode;
  refreshHud();
  // Drop a leftover 只练到期 flag without touching updatedAt, so sync order stays intact.
  try {
    const stored = JSON.parse(readLocalSave() || "null");
    if (stored && Object.prototype.hasOwnProperty.call(stored, "dueOnly")) {
      delete stored.dueOnly;
      writeLocalSave(stored);
    }
  } catch (_) {}
  initV6Ui();
  bindStudyDuration();
  // The chooser stays up until a confirmed session can resume a saved course.
  // A stored auth blob alone is not that confirmation.
  showScreen("gate");
  window.addEventListener("quizmario:session-ready", landSavedExamTrack);
  landSavedExamTrack();

  /**
   * Focused minutes only. Visible + recent pointer/key. Hidden and idle
   * gaps are dropped. Writes save.studyDaily and session.start / session.end.
   * Does not create a save.daily key, so a minutes-only day is not a streak day.
   */
  function bindStudyDuration() {
    const Session = window.QuizMarioSession;
    if (!Session || typeof Session.createClock !== "function" || typeof Session.addStudyMs !== "function") return;
    let visible = true;
    try { visible = document.visibilityState !== "hidden"; } catch (_) {}
    const clock = Session.createClock({ visible: visible });
    function applyStudy(result) {
      if (!result) return;
      if (result.pendingMs > 0) {
        Session.addStudyMs(save, result.at || Date.now(), result.pendingMs);
        try { persist(); } catch (_) {}
      }
      const events = result.events || [];
      if (!events.length) return;
      const LE = learnerEvents();
      if (!LE || typeof LE.record !== "function") return;
      for (let i = 0; i < events.length; i++) {
        try { LE.record(events[i]); } catch (_) {}
      }
    }
    const mark = function () {
      try { applyStudy(clock.activity(Date.now())); } catch (_) {}
    };
    document.addEventListener("pointerdown", mark);
    document.addEventListener("keydown", mark);
    document.addEventListener("visibilitychange", function () {
      try {
        applyStudy(clock.setVisible(document.visibilityState !== "hidden", Date.now()));
      } catch (_) {}
    });
    window.addEventListener("pagehide", function () {
      try { applyStudy(clock.end(Date.now(), "pagehide")); } catch (_) {}
    });
    setInterval(function () {
      try { applyStudy(clock.tick(Date.now())); } catch (_) {}
    }, 15000);
  }
})();
