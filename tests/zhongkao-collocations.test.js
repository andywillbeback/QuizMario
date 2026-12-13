"use strict";

const assert = require("assert");
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const { normToken, relatedLemmas, indexSingleWordBank } = require("../tools/zhongkao-collocation-related");
const { exampleCoversLemma } = require("../tools/zhongkao-collocation-examples");
const { isTemplateExample } = require("../tools/example-templates");

const root = path.join(__dirname, "..");

function load(file, name) {
  const ctx = { window: {} };
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(root, file), "utf8"), ctx);
  return ctx.window[name];
}

function stripRelatedSets(sets) {
  return sets.map((set) => set.map((card) => {
    if (!card) return card;
    if (!Object.prototype.hasOwnProperty.call(card, "related") && !Object.prototype.hasOwnProperty.call(card, "ipa")) {
      return card;
    }
    const copy = Object.assign({}, card);
    delete copy.related;
    delete copy.ipa;
    return copy;
  }));
}

const grok = load("grok/exam-tracks.js", "VOCAB_EXAM_TRACKS");
const rootTracks = load("exam-tracks.js", "VOCAB_EXAM_TRACKS");
const zk = grok.find((t) => t.id === "zhongkao");
const rzk = rootTracks.find((t) => t.id === "zhongkao");
const gk = grok.find((t) => t.id === "gaokao");
const rgk = rootTracks.find((t) => t.id === "gaokao");

assert.strictEqual(zk.sets.length, 72);
assert.strictEqual(zk.titles.length, 72);
assert.strictEqual(JSON.stringify(stripRelatedSets(zk.sets.slice(0, 58))), JSON.stringify(rzk.sets));
assert.strictEqual(JSON.stringify(zk.titles.slice(0, 58)), JSON.stringify(rzk.titles));
assert.strictEqual(zk.desc, rzk.desc);
assert.strictEqual(gk.id, rgk.id);
assert.strictEqual(gk.name, rgk.name);
assert.strictEqual(gk.desc, rgk.desc);
assert.strictEqual(JSON.stringify(stripRelatedSets(gk.sets.slice(0, 86))), JSON.stringify(rgk.sets));
assert.strictEqual(JSON.stringify(gk.titles.slice(0, 86)), JSON.stringify(rgk.titles));
assert.strictEqual(rzk.sets.flat().length, 2821);
assert.strictEqual(zk.sets.slice(0, 58).flat().length, 2821);
assert.strictEqual(gk.sets.slice(0, 86).flat().length, rgk.sets.flat().length);

const fresh = zk.sets.slice(58);
const cards = fresh.flat();
assert.strictEqual(cards.length, 645);
assert.strictEqual(JSON.stringify(fresh.map((set) => set.length)), JSON.stringify([47, 47, 47, 47, 47, 47, 47, 47, 47, 47, 45, 44, 43, 43]));
assert.strictEqual(JSON.stringify(zk.titles.slice(58)), JSON.stringify([
  "中考·固定搭配 1", "中考·固定搭配 2", "中考·固定搭配 3", "中考·固定搭配 4",
  "中考·固定搭配 5", "中考·固定搭配 6", "中考·固定搭配 7", "中考·固定搭配 8",
  "中考·固定搭配 9", "中考·固定搭配 10", "中考·固定搭配 11",
  "中考·固定搭配 12", "中考·固定搭配 13", "中考·固定搭配 14",
]));

const list = fs.readFileSync(path.join(root, "data/zhongkao-fixed-collocations-lemmas.csv"), "utf8")
  .trim().split(/\r?\n/).slice(1).map((line) => line.slice(0, line.indexOf(",")));
assert.strictEqual(JSON.stringify(cards.slice(0, 515).map((c) => c.word)), JSON.stringify(list));
assert.ok(!cards.some((c) => normToken(c.word) === "according to"));
assert.strictEqual(zk.sets.flat().filter((c) => normToken(c.word) === "according to").length, 1);

const oldNorm = new Set(zk.sets.slice(0, 58).flat().map((c) => normToken(c.word)));
const bank = indexSingleWordBank(zk.sets.slice(0, 58).flat().map((c) => c.word));
const glosses = new Set();
for (const card of cards) {
  assert.ok(oldNorm.has(normToken(card.word)) === false, "overlaps old lemma " + card.word);
  assert.strictEqual(card.scene, "中考");
  assert.ok(card.pos && card.root_group === card.pos, card.word);
  assert.ok(card.meaning_zh && card.example_en && card.example_zh, card.word);
  assert.ok(!isTemplateExample(card.example_en), card.word);
  assert.ok(exampleCoversLemma(card.word, card.example_en), card.word + " / " + card.example_en);
  assert.ok(!glosses.has(card.meaning_zh), "dup gloss " + card.meaning_zh);
  glosses.add(card.meaning_zh);
  assert.ok(Array.isArray(card.related) && card.related.length, card.word);
  assert.strictEqual(JSON.stringify(card.related), JSON.stringify(relatedLemmas(card.word, bank)));
  const seen = new Set();
  for (const item of card.related) {
    assert.strictEqual(typeof item, "string");
    assert.ok(item && !/\s/.test(item) && item !== "one's" && item !== ".", item);
    assert.ok(!seen.has(normToken(item)));
    seen.add(normToken(item));
  }
}
for (const card of zk.sets.slice(0, 58).flat()) {
  if (!Object.prototype.hasOwnProperty.call(card, "related")) continue;
  assert.ok(!/\s/.test(card.word), card.word);
  assert.ok(Array.isArray(card.related) && card.related.length <= 5, card.word);
  for (const item of card.related) {
    assert.ok(/\s/.test(item) || item.includes("..."), card.word + " -> " + item);
  }
}

assert.strictEqual(JSON.stringify(cards.find((c) => c.word === "take part in").related), JSON.stringify(["take", "part"]));
assert.strictEqual(JSON.stringify(cards.find((c) => c.word === "look forward to").related), JSON.stringify(["look", "forward"]));
assert.strictEqual(JSON.stringify(cards.find((c) => c.word === "be able to").related), JSON.stringify(["be", "able"]));
assert.strictEqual(JSON.stringify(cards.find((c) => c.word === "at christmas").related), JSON.stringify(["Christmas"]));

const game = fs.readFileSync(path.join(root, "grok/game.js"), "utf8");
assert.ok(!game.includes("relatedLemmas"));
assert.ok(!/中考·固定搭配/.test(fs.readFileSync(path.join(root, "grok/index.html"), "utf8")));

console.log("zhongkao-collocations ok", {
  sets: fresh.length,
  cards: cards.length,
  base: 2821,
});
