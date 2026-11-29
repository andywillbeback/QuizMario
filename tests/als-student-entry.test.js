"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const source = fs.readFileSync(path.join(__dirname, "../grok/als/entry.js"), "utf8");
const tick = () => new Promise(resolve => setImmediate(resolve));
const config = { SUPABASE_URL: "https://directory.example", SUPABASE_ANON_KEY: "fictional-public-key" };

function open(search, outcomes) {
  const retry = { hidden: true, addEventListener(name, fn) { this[name] = fn; } };
  const status = {};
  const calls = [], targets = [];
  const window = { QUIZMARIO_CONFIG: config, addEventListener(name, fn) { this[name] = fn; } };
  vm.runInNewContext(source, {
    URL, URLSearchParams, AbortController, setTimeout, clearTimeout, window,
    document: { getElementById: id => id === "status" ? status : retry },
    location: { search, replace: url => targets.push(url) },
    fetch: async (url, init) => {
      calls.push({url, init});
      const outcome = outcomes.shift();
      if (outcome instanceof Error) throw outcome;
      return { ok: true, json: async () => outcome };
    }
  });
  return { retry, status, window, calls, targets };
}

(async () => {
  const first = "https://first-lesson.trycloudflare.com", next = "https://second-lesson.trycloudflare.com";
  const page = open("?track=gaokao&lesson=someone&token=discard", [null, new Error("offline"), next]);
  await tick();
  assert.match(page.status.textContent, /暂未开放/);
  assert.equal(page.retry.hidden, false);
  await page.retry.click();
  assert.match(page.status.textContent, /检查网络/);
  page.window.online();
  await tick();
  assert.deepEqual(page.targets, [next + "/?from=spotlight&track=gaokao"]);
  assert.equal(page.calls.length, 3);
  for (const call of page.calls) {
    assert.equal(call.url, config.SUPABASE_URL + "/rest/v1/rpc/als_student_origin_v1");
    assert.deepEqual(Object.entries(call.init.headers), [["apikey", config.SUPABASE_ANON_KEY]]);
    assert.equal(call.init.credentials, "omit");
    assert.equal(call.init.cache, "no-store");
    assert.equal(call.init.referrerPolicy, "no-referrer");
  }
  for (const invalid of ["http://demo.trycloudflare.com", first + "/x", first + "/",
                         first + "?next=foo", first + "#x", first + ":443", first + ".example",
                         "https://name@first-lesson.trycloudflare.com", "https://one.two.trycloudflare.com",
                         "https://-one.trycloudflare.com", "https://trycloudflare.com", [first]]) {
    const rejected = open("", [invalid]);
    await tick();
    assert.deepEqual(rejected.targets, []);
    assert.equal(rejected.retry.hidden, false);
  }
  for (const search of ["?track=teacher&view=teacher", "?track=ielts&track=gaokao", ""]) {
    const sanitized = open(search, [first]);
    await tick();
    assert.deepEqual(sanitized.targets, [first + "/?from=spotlight"]);
  }
  for (const track of ["gaokao", "zhongkao", "ielts"]) {
    const allowed = open("?track=" + track, [first]);
    await tick();
    assert.deepEqual(allowed.targets, [first + "/?from=spotlight&track=" + track]);
  }
  console.log("Public ALS classroom entry: retries, host rotation, restricted transfer.");
})().catch(error => { console.error(error); process.exitCode = 1; });
