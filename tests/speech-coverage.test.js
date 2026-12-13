/* Grok speech coverage without Web Speech. Plans are pure; game.js is read as source. */
const assert = require("assert");
const fs = require("fs");
const path = require("path");
const root = path.join(__dirname, "..");
const cloze = require(path.join(root, "grok/cloze.js"));
const clozeSrc = fs.readFileSync(path.join(root, "grok/cloze.js"), "utf8");

function clozeSourceIncludesBlank() {
  return /replace\(\/_\{\d,}\+\/g,\s*["']blank["']\)/.test(clozeSrc) || clozeSrc.includes('replace(/___+/g, "blank")');
}

const game = fs.readFileSync(path.join(root, "grok/game.js"), "utf8");
const index = fs.readFileSync(path.join(root, "grok/index.html"), "utf8");

const real = {
  word: "apple",
  example_en: "She ate an apple after lunch.",
  example_zh: "她午饭后吃了一个苹果。",
};
const placeholder = {
  word: "apple",
  example_en: "I saw a apple near the school gate.",
};
const safeExample = {
  word: "apple",
  example_en: "Lunch is at noon in the dining hall.",
};

{
  const meaning = cloze.cardSpeechPlan(real, "meaning");
  assert.strictEqual(meaning.autoSpeakWord, true);
  assert.strictEqual(meaning.showWord, true);
  assert.strictEqual(meaning.exampleSay, real.example_en);
  const challenge = cloze.cardSpeechPlan(real, "meaning");
  assert.strictEqual(challenge.autoSpeakWord, true, "challenge uses the meaning prompt");
  const polysemy = cloze.cardSpeechPlan(real, "polysemy");
  assert.strictEqual(polysemy.autoSpeakWord, true, "polysemy already shows the English headword");
  assert.strictEqual(polysemy.showWord, false, "polysemy retains its compact prompt controls");
  assert.strictEqual(polysemy.exampleSay, "", "automatic reading does not add an example control");
}

{
  const held = cloze.cardSpeechPlan(placeholder, "meaning");
  assert.strictEqual(held.exampleSay, "", "placeholder examples are not spoken");
  assert.strictEqual(held.showWord, true);
}

{
  const visual = cloze.blankExample(real.example_en, "apple");
  assert.strictEqual(visual, "She ate an ___ after lunch.", "the quiz hint stays a blank");
  assert.strictEqual(cloze.spokenExample(visual, "apple"), real.example_en);
  assert.strictEqual(cloze.spokenExample("The ___ near the ___.", "gate"), "The gate near the gate.");
  assert.ok(!/\bblank\b/i.test(cloze.spokenExample(visual, "apple")));
  assert.ok(!/_{3,}/.test(cloze.spokenExample(visual, "apple")));
}

{
  for (const direction of ["spelling", "form"]) {
    const plan = cloze.cardSpeechPlan(real, direction);
    assert.strictEqual(plan.autoSpeakWord, false, direction + " must not auto-speak the answer");
    assert.strictEqual(plan.showWord, false, direction + " must not offer 读单词 before the guess");
    assert.strictEqual(plan.exampleSay, "", direction + " must not offer 读例句 before reveal");
    const revealed = cloze.cardSpeechPlan(real, direction, { revealed: true });
    assert.strictEqual(revealed.showWord, true, direction + " offers 读单词 after the answer is on screen");
    assert.strictEqual(revealed.autoSpeakWord, true, direction + " reads the word once the answer is revealed");
    assert.strictEqual(revealed.exampleSay, real.example_en, direction + " 读例句 speaks the headword after reveal");
    assert.ok(!/\bblank\b/i.test(revealed.exampleSay), revealed.exampleSay);
    assert.ok(!/_{3,}/.test(revealed.exampleSay), revealed.exampleSay);
    assert.ok(cloze.containsToken(revealed.exampleSay, "apple"), revealed.exampleSay);
  }
}

{
  const open = cloze.cardSpeechPlan(safeExample, "spelling");
  assert.strictEqual(open.exampleSay, "", "spelling hides 读例句 even when the sentence omits the headword");
  assert.strictEqual(open.showWord, false);
  const openRevealed = cloze.cardSpeechPlan(safeExample, "spelling", { revealed: true });
  assert.strictEqual(openRevealed.exampleSay, safeExample.example_en);
  const empty = cloze.cardSpeechPlan({ word: "apple", example_en: "" }, "form");
  assert.strictEqual(empty.exampleSay, "");
  assert.strictEqual(empty.autoSpeakWord, false);
}

{
  assert.ok(index.includes('id="card-speak"'), "every card has a speak row");
  assert.ok(game.includes("function renderCardSpeech"));
  assert.ok(game.includes("cardSpeechPlan"));
  assert.ok(game.includes("🔊 再听一次") && game.includes("🔊 读例句"));
  assert.ok(game.includes('document.addEventListener("click", function (event)') &&
    game.includes("wordSpeech.nudge(word)"), "resume a blocked headword on a completed tap");
  const fill = game.slice(game.indexOf("function fillCardContent"), game.indexOf("function stopChallenge"));
  assert.ok(fill.includes("renderCardSpeech()"), "card speech is painted with the prompt, not only after grade");
  const enter = game.slice(game.indexOf("const doEnter"), game.indexOf("if (firstCardOfSession)"));
  assert.ok(enter.includes("maybeSpeakPrompt()"), "auto-speak runs on card enter");
  assert.ok(enter.indexOf("stopTeachingSpeech()") < enter.indexOf("maybeSpeakPrompt()"), "the previous word is stopped before the next read");
  const auto = game.slice(game.indexOf("function maybeSpeakPrompt"), game.indexOf("function bumpPractice"));
  assert.ok(auto.includes("revealed: !!revealed"), "hidden answers stay behind the speech plan's reveal gate");
  assert.ok(!auto.includes("voiceOn"), "the streak switch does not mute teaching words");
  assert.ok(auto.includes("speakTeaching(currentCard.word"), "auto-speak uses the teaching voice");
  assert.ok(!auto.includes("speakLine("), "a headword must not play a kill-streak clip");
  const speak = game.slice(game.indexOf("function speakLine"), game.indexOf("function playSting"));
  assert.ok(speak.includes("if (!voiceOn || !text) return"), "kill-streak TTS stays behind voiceOn");
  assert.ok(speak.includes("if (!opts.lexicon)"));
  assert.ok(speak.includes("if (!window.speechSynthesis) return"), "missing speechSynthesis is a no-op");
  assert.ok(speak.includes("speakUtterance(u)"), "cancel and speak stay on different turns");
  assert.ok(game.includes("stopTeachingSpeech({ cancelSpeech: false })"), "streak audio invalidates teaching speech before its own cancel");
  const say = game.slice(game.indexOf("function sayEn"), game.indexOf("function speakButtons"));
  assert.ok(say.includes('!("speechSynthesis" in window)'), "speak buttons no-op without speechSynthesis");
  assert.ok(say.includes("return false"));
  assert.ok(game.includes("function speakTeaching"), "buttons and auto-speak share the teaching helper");
  assert.ok(game.includes('speakTeaching(b.getAttribute("data-say")'), "replay buttons use the teaching voice");
  assert.ok(game.includes("gesture: true"), "a 读单词 tap speaks inside the click");
  assert.ok(game.includes("gesture: !!opts.gesture"), "the teaching helper forwards the tap");
  const autoOnly = game.slice(game.indexOf("function maybeSpeakPrompt"), game.indexOf("function bumpPractice"));
  assert.ok(!autoOnly.includes("gesture"), "auto-speak stays on the cancel-safe path");
  assert.ok(!autoOnly.includes("exampleSay"), "card enter does not auto-speak an example");
  assert.ok(game.includes("spokenExample"), "feedback 读例句 uses the filled sentence");
  assert.ok(!game.includes("speechBlank") && !clozeSourceIncludesBlank(), "nothing still asks TTS to say blank");
  const spellGrade = game.slice(game.indexOf("function gradeSpelling"), game.indexOf("function grade("));
  assert.ok(spellGrade.includes("renderCardSpeech(true)"), "spelling reveal keeps 读单词 on the card");
  assert.ok(spellGrade.indexOf("maybeSpeakPrompt(true)") > spellGrade.indexOf("fb.innerHTML"), "spelling reads only after rendering the answer");
  assert.ok(!spellGrade.includes("setCardSpeakVisible(false)"));
  const gradeFn = game.slice(game.indexOf("function grade("), game.indexOf("function confirmCorrect"));
  assert.ok(gradeFn.includes("renderCardSpeech(true)"), "meaning reveal keeps 读单词 beside the headword");
  assert.ok(gradeFn.includes("speakButtons(currentCard)"), "feedback still has 读单词 and 读例句");
  const meaningVoice = gradeFn.slice(gradeFn.indexOf("const englishPrompt"), gradeFn.indexOf("pendingRevealKill = true"));
  assert.ok(meaningVoice.includes("announceKillStreak()"), "meaning correct still announces the kill voice");
  assert.ok(!meaningVoice.includes("maybeSpeakPrompt"), "meaning and polysemy correct do not replay the headword");
  const revealKill = gradeFn.slice(gradeFn.indexOf("if (pendingRevealKill)"), gradeFn.indexOf('else if (kind !== "correct")'));
  assert.ok(revealKill.includes("preserveVo: true"), "今日必练 autoplay does not stop the kill clip");
  assert.ok(revealKill.includes("onDone: announceKillStreak"));
  assert.ok(revealKill.indexOf("maybeSpeakPrompt") < revealKill.indexOf("announceKillStreak"), "今日必练 reads the word before the kill voice");
  const wrongVoice = gradeFn.slice(gradeFn.indexOf('else if (kind !== "correct")'));
  assert.ok(wrongVoice.includes("preserveVo: true"), "a wrong reveal must not cut an in-flight Shut down clip");
  const teaching = game.slice(game.indexOf("function speakTeaching"), game.indexOf("function armTeachingDone"));
  assert.ok(teaching.includes("if (!opts.preserveVo) stopCustomVo()"), "only a manual read stops kill audio");
  const peek = game.slice(game.indexOf("function openRelatedPeek"), game.indexOf("function copyRelatedLemma"));
  assert.ok(peek.includes("speakTeaching(surface, { example: false, gesture: true })"), "opening a word detail reads only its headword on every tap");
  const buttons = game.slice(game.indexOf("function speakButtons"), game.indexOf("function initV6Ui"));
  assert.ok(buttons.includes("isPlaceholderExample"), "feedback 读例句 skips placeholders");
  assert.ok(buttons.includes("replaySpeakButton(card.word)") && buttons.includes("🔊 读例句") && buttons.includes("slowSpeakButton"));
  assert.ok(game.includes('data-say-kind="word"') && buttons.includes('data-say-kind="example"'));
  assert.ok(game.includes(">慢速</button>"), "slow replay is available on the speak row");
  assert.ok(game.includes("playPartClearCue") && game.includes("if (!voiceOn) return"));
  assert.ok(game.includes('speakLine("Shut down")') && game.includes("announceKillStreak"));
  assert.ok(game.includes("audio/01_first_blood.m4a") && game.includes("audio/12_shut_down.m4a"), "streak clips stay on the recorded files");
  const pronunciationAt = index.search(/src="pronunciation\.js(?:\?[^"]*)?"/);
  const gameAt = index.search(/src="game\.js(?:\?[^"]*)?"/);
  assert.ok(pronunciationAt >= 0 && gameAt > pronunciationAt, "teaching speech loads before the practice page");
  assert.ok(index.includes('id="btn-accent"') && index.includes("英音"), "British default with an American switch");
  // Inspect visible copy, not identifiers such as ENTRY_WATCHDOG.
  const visibleCopy = index.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, "").replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, "");
  assert.ok(!visibleCopy.includes("HD") && !visibleCopy.includes("Cambridge"), "the page does not promise a studio voice");
  assert.ok(!game.includes("resolveAudio") && !game.includes("speech.googleapis"), "teaching speech stays on the browser");
}

console.log("speech-coverage ok");
