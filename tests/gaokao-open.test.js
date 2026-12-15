/* Every 高考 and 高考拓展 group is playable below the saved frontier.
 * 中考 stays sequential. Login still posts to the project Supabase host.
 * Run: node tests/gaokao-open.test.js
 */
"use strict";

const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

if (typeof WebSocket === "undefined") global.WebSocket = require("ws");

const { startServer, launchChrome, Cdp } = require("./speech-browser.test");

const root = path.join(__dirname, "..");
const USER_ID = "11111111-1111-4111-8111-111111111111";
const SESSION = {
  access_token: "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMTExMTExMS0xMTExLTQxMTEtODExMS0xMTExMTExMTExMTEiLCJyb2xlIjoiYXV0aGVudGljYXRlZCIsImV4cCI6MTk5OTk5OTk5OX0.smoke",
  token_type: "bearer",
  expires_in: 3600,
  expires_at: 1999999999,
  refresh_token: "smoke-refresh",
  user: {
    id: USER_ID,
    aud: "authenticated",
    role: "authenticated",
    email: "fixture.gaokao.open@example.com",
    app_metadata: { provider: "email", providers: ["email"] },
    user_metadata: { display_name: "测放开", class_name: "虚构班" },
    created_at: "2026-01-01T00:00:00.000Z",
    email_confirmed_at: "2026-01-01T00:00:00.000Z",
  },
};

const SAVE = {
  points: 0,
  streak: 0,
  bestStreak: 0,
  unlockedLevel: 10,
  cards: {},
  levelStars: {},
  sortMode: "default",
  voiceOn: false,
  track: "gaokao",
  trackUnlock: { gaokao: 10, zhongkao: 4 },
  trackStars: { gaokao: {}, zhongkao: {} },
  daily: {},
  profile: { name: "测放开", cls: "虚构班" },
  practice: { meaning: { n: 0, good: 0 }, spelling: { n: 0, good: 0 }, hint: { n: 0, good: 0 } },
  updatedAt: "2026-12-15T00:00:00.000Z",
};

const GAOKAO_SETS = [
  "高考 · 第16组",
  "高考 · 第17组",
  "高考 · 第18组",
  "高考 · 第65组",
  "高考拓展 · 第1组",
  "高考·固定搭配 1",
];

function read(name) {
  return fs.readFileSync(path.join(root, name), "utf8");
}

function staticGuards() {
  const config = read("grok/config.js");
  const game = read("grok/game.js");
  const html = read("grok/index.html");
  const sw = read("grok/sw.js");
  assert.match(config, /SUPABASE_URL:\s*"https:\/\/cmainasvlfdynidabunp\.supabase\.co"/);
  assert.ok(!config.includes("workers.dev"), "config has no workers.dev fallback");
  assert.ok(!game.includes("workers.dev"), "game.js has no workers.dev fallback");
  assert.ok(html.includes('src="game.js?v=20261215-gaokao-open"'), "the student page loads this unlock build");
  assert.ok(sw.includes('juguang-shell-20261215-gaokao-open'), "the shell cache picks up the new page");
  assert.ok(game.includes("function titleGaokaoOpen"));
  assert.ok(game.includes('return String(title || "").startsWith("高考")'));
}

function earlyScript(save) {
  return `(function () {
    try {
      localStorage.setItem(${JSON.stringify("vocabSpotlight_v1:account:" + USER_ID)}, ${JSON.stringify(JSON.stringify(save))});
    } catch (e) {}
    if (window.__QM_SMOKE_FETCH) return;
    window.__QM_SMOKE_FETCH = [];
    var cloudProgress = ${JSON.stringify(save)};
    var cloudVersion = "2026-12-15T00:00:00.000Z";
    var cloudRevision = 0;
    var orig = window.fetch ? window.fetch.bind(window) : null;
    function reply(status, payload) {
      return Promise.resolve(new Response(JSON.stringify(payload), {
        status: status,
        headers: { "content-type": "application/json" },
      }));
    }
    window.fetch = function (input, init) {
      var url = typeof input === "string" ? input : (input && input.url) || "";
      var method = ((init && init.method) || (input && input.method) || "GET").toUpperCase();
      if (!/supabase\\.co/i.test(url)) {
        if (!orig) return Promise.reject(new Error("no fetch"));
        return orig(input, init);
      }
      try {
        var parsed = new URL(url);
        var prev = JSON.parse(sessionStorage.getItem("qm-auth-hits") || "[]");
        prev.push(method + " " + parsed.origin + parsed.pathname);
        sessionStorage.setItem("qm-auth-hits", JSON.stringify(prev.slice(-40)));
      } catch (e) {}
      if (url.indexOf("/user_progress") !== -1) {
        if (method === "GET" || method === "HEAD") return reply(200, [{ save: cloudProgress, updated_at: cloudVersion }]);
        var expected = new URL(url).searchParams.get("updated_at");
        if (method === "PATCH" && expected && expected !== "eq." + cloudVersion) {
          return reply(406, { code: "PGRST116", details: "The result contains 0 rows", message: "JSON object requested" });
        }
        var body = JSON.parse((init && init.body) || "{}");
        cloudProgress = (Array.isArray(body) ? body[0] : body).save || cloudProgress;
        cloudVersion = new Date(Date.now() + (++cloudRevision)).toISOString();
        return reply(200, { user_id: ${JSON.stringify(USER_ID)}, save: cloudProgress, updated_at: cloudVersion });
      }
      if (url.indexOf("/learner_events") !== -1) return reply(200, []);
      if (url.indexOf("/auth/v1/user") !== -1) return reply(200, ${JSON.stringify(SESSION.user)});
      if (url.indexOf("/token") !== -1 || url.indexOf("/signup") !== -1) return reply(200, ${JSON.stringify(SESSION)});
      return reply(200, {});
    };
  })();`;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function main() {
  staticGuards();
  const server = await startServer();
  const origin = "http://127.0.0.1:" + server.address().port;
  const userDir = fs.mkdtempSync(path.join(os.tmpdir(), "qm-gaokao-open-"));
  const shotDir = "/opt/cursor/artifacts/gaokao-open";
  fs.mkdirSync(shotDir, { recursive: true });
  const launched = launchChrome(userDir);
  let chrome = null;
  const started = [];
  try {
    chrome = launched.chrome;
    const port = await launched.port;
    const version = await (await fetch("http://127.0.0.1:" + port + "/json/version")).json();
    const ws = new WebSocket(version.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => {
      ws.addEventListener("open", resolve);
      ws.addEventListener("error", () => reject(new Error("DevTools websocket failed")));
    });
    const cdp = new Cdp(ws);
    const created = await cdp.send("Target.createTarget", { url: "about:blank" });
    const attached = await cdp.send("Target.attachToTarget", { targetId: created.targetId, flatten: true });
    const sessionId = attached.sessionId;
    await cdp.send("Page.enable", {}, sessionId);
    await cdp.send("Runtime.enable", {}, sessionId);
    await cdp.send("Emulation.setDeviceMetricsOverride", {
      width: 1280, height: 900, deviceScaleFactor: 1, mobile: false,
    }, sessionId);
    await cdp.send("Page.addScriptToEvaluateOnNewDocument", { source: earlyScript(SAVE) }, sessionId);

    const evaluate = async (expression) => {
      try {
        const res = await cdp.send("Runtime.evaluate", {
          expression, awaitPromise: true, returnByValue: true,
        }, sessionId);
        if (res.exceptionDetails) {
          const desc = res.exceptionDetails.exception && res.exceptionDetails.exception.description;
          throw new Error(res.exceptionDetails.text + (desc ? " " + desc : ""));
        }
        return res.result ? res.result.value : undefined;
      } catch (err) {
        if (/navigated or closed|context|destroyed|Cannot find context|Execution context/i.test(String(err && err.message))) return null;
        throw err;
      }
    };

    const waitFor = async (fn, ms, label) => {
      const start = Date.now();
      let last = null;
      while (Date.now() - start < ms) {
        last = await fn();
        if (last) return last;
        await sleep(80);
      }
      throw new Error("timed out waiting for " + label + " last=" + JSON.stringify(last));
    };

    const shot = async (name) => {
      const png = await cdp.send("Page.captureScreenshot", { format: "png" }, sessionId);
      const file = path.join(shotDir, name + ".png");
      fs.writeFileSync(file, Buffer.from(png.data, "base64"));
      return file;
    };

    await cdp.send("Page.navigate", { url: origin + "/grok/login.html" }, sessionId);
    await waitFor(async () => evaluate(`(() => {
      const form = document.getElementById("auth-form");
      const submit = document.getElementById("btn-submit");
      const login = document.getElementById("mode-login");
      if (!form || form.hidden || !submit || !login) return null;
      if (location.href.indexOf("/grok/login.html") === -1) return null;
      if (submit.disabled || submit.textContent.trim() !== "登录") return null;
      if (login.getAttribute("aria-pressed") !== "true") return null;
      return true;
    })()`), 20000, "login form");
    await shot("login-form");

    await evaluate(`(() => {
      document.getElementById("email").value = "fixture.gaokao.open@example.com";
      document.getElementById("password").value = "fixture-pass";
      document.getElementById("auth-form").requestSubmit();
      return true;
    })()`);

    const signedIn = await waitFor(async () => {
      const snap = await evaluate(`(() => {
        if (location.href.indexOf("/grok/index.html") === -1) {
          const el = document.getElementById("auth-msg");
          if (el && el.className === "bad" && el.textContent) return { error: el.textContent };
          return null;
        }
        if (!document.documentElement.classList.contains("session-ok")) return null;
        if (!window.__QM || typeof __QM.getSave !== "function") return null;
        const save = __QM.getSave();
        const home = document.getElementById("screen-home");
        const gate = document.getElementById("screen-gate");
        return {
          href: location.pathname,
          track: __QM.track,
          gaokao: save.trackUnlock && save.trackUnlock.gaokao,
          zhongkao: save.trackUnlock && save.trackUnlock.zhongkao,
          unlocked: save.unlockedLevel,
          home: !!(home && home.classList.contains("active")),
          gate: !!(gate && gate.classList.contains("active")),
        };
      })()`);
      if (snap && snap.error) throw new Error("login failed: " + snap.error);
      if (!snap || !snap.home && !snap.gate) return null;
      return snap;
    }, 30000, "signed-in student app");

    if (!signedIn.home) {
      await evaluate(`document.getElementById("btn-gate-gaokao").click()`);
    }
    await waitFor(async () => evaluate(`(() => {
      const home = document.getElementById("screen-home");
      const prompt = document.getElementById("profile-name-gate");
      const soft = document.getElementById("must-gate");
      if (prompt && !prompt.hidden) return null;
      if (soft && !soft.hidden) {
        const later = document.getElementById("btn-must-later");
        if (later) later.click();
        return null;
      }
      if (!home || !home.classList.contains("active")) return null;
      if (__QM.track !== "gaokao") return null;
      return __QM.getSave().unlockedLevel === 10;
    })()`), 20000, "高考 home at unlock 10");

    const hits = await evaluate(`JSON.parse(sessionStorage.getItem("qm-auth-hits") || "[]")`);
    assert.ok(hits.some((row) => row === "POST https://cmainasvlfdynidabunp.supabase.co/auth/v1/token"), "login posts to the project auth host: " + hits.join(" | "));
    assert.ok(!hits.some((row) => row.includes("workers.dev")), hits.join(" | "));

    const frontier = await evaluate(`(() => {
      document.getElementById("btn-continue").click();
      return true;
    })()`);
    assert.strictEqual(frontier, true);
    const continued = await waitFor(async () => evaluate(`(() => {
      const play = document.getElementById("screen-play");
      if (!play || !play.classList.contains("active")) return null;
      const level = (document.getElementById("play-level") || {}).textContent || "";
      const prompt = (document.getElementById("prompt-main") || {}).textContent || "";
      if (!level.includes("高考 · 第10组") || !prompt.trim()) return null;
      return { level, prompt, choices: document.querySelectorAll("#choices .choice").length };
    })()`), 20000, "continue stays on the saved frontier");
    assert.ok(continued.choices >= 1, JSON.stringify(continued));
    assert.strictEqual(await unlocks(evaluate), "gaokao:10 zhongkao:4 level:10");
    await leavePractice(evaluate, waitFor);

    await openGrid(evaluate, waitFor, "高考 · 第1组");
    const grid = await cardTable(evaluate);
    assert.strictEqual(grid.total, 97, "高考 grid");
    assert.strictEqual(grid.locked, 0, "no 高考 card stays locked at unlock 10");
    for (const title of GAOKAO_SETS) {
      assert.ok(grid.rows[title], "missing " + title);
      assert.strictEqual(grid.rows[title].locked, false, title);
      assert.strictEqual(grid.rows[title].cursor, "pointer");
      assert.ok(Number(grid.rows[title].opacity) > 0.9, title + " opacity " + grid.rows[title].opacity);
    }
    await evaluate(`(() => {
      const card = [...document.querySelectorAll("#level-grid .level-card")].find((el) => (el.querySelector(".ln").textContent || "").replace(/ ✓$/, "") === "高考 · 第16组");
      if (card) card.scrollIntoView({ block: "center" });
      return true;
    })()`);
    await shot("gaokao-groups-open");

    for (const title of GAOKAO_SETS) {
      await openGrid(evaluate, waitFor, "高考 · 第1组");
      const opened = await startTitle(evaluate, waitFor, title);
      started.push(opened);
      assert.ok(opened.level.includes(title), opened.level);
      assert.ok(opened.prompt.trim().length > 0, title);
      assert.ok(opened.choices >= 1, title + " " + JSON.stringify(opened));
      assert.strictEqual(opened.track, "gaokao");
      assert.strictEqual(opened.gaokao, 10, "starting " + title + " must not rewrite trackUnlock.gaokao");
      assert.strictEqual(opened.zhongkao, 4, "starting " + title + " must not rewrite trackUnlock.zhongkao");
      assert.strictEqual(opened.unlocked, 10);
      if (title === "高考 · 第17组") await shot("gaokao-group-17-practice");
      if (title === "高考拓展 · 第1组") await shot("gaokao-extension-practice");
      await leavePractice(evaluate, waitFor);
    }

    await evaluate(`document.getElementById("btn-back-gate").click()`);
    await waitFor(async () => evaluate(`(() => {
      const gate = document.getElementById("screen-gate");
      return gate && gate.classList.contains("active") ? true : null;
    })()`), 10000, "exam gate");
    await evaluate(`document.getElementById("btn-gate-zhongkao").click()`);
    await waitFor(async () => evaluate(`(() => {
      const home = document.getElementById("screen-home");
      if (!home || !home.classList.contains("active")) return null;
      if (__QM.track !== "zhongkao") return null;
      return __QM.getSave().unlockedLevel === 4 ? true : null;
    })()`), 20000, "中考 home at unlock 4");
    await openGrid(evaluate, waitFor, "中考 · 第1组");
    const junior = await cardTable(evaluate);
    assert.strictEqual(junior.total, 72);
    assert.strictEqual(junior.rows["中考 · 第4组"].locked, false);
    assert.strictEqual(junior.rows["中考 · 第5组"].locked, true);
    assert.strictEqual(junior.rows["中考 · 第16组"].locked, true);
    assert.strictEqual(junior.rows["中考拓展 · 第1组"].locked, true);
    assert.strictEqual(junior.rows["中考·固定搭配 1"].locked, false);
    assert.strictEqual(junior.rows["中考 · 第16组"].cursor, "not-allowed");
    assert.ok(Math.abs(Number(junior.rows["中考 · 第16组"].opacity) - 0.45) < 0.05);
    const stayed = await evaluate(`(() => {
      const card = [...document.querySelectorAll("#level-grid .level-card")].find((el) => (el.querySelector(".ln").textContent || "").replace(/ ✓$/, "") === "中考 · 第16组");
      card.scrollIntoView({ block: "center" });
      card.click();
      const play = document.getElementById("screen-play");
      return {
        levels: document.getElementById("screen-levels").classList.contains("active"),
        play: !!(play && play.classList.contains("active")),
      };
    })()`);
    assert.strictEqual(stayed.levels, true, "a locked 中考 card does not start practice");
    assert.strictEqual(stayed.play, false);
    await shot("zhongkao-later-groups-locked");
    const colloc = await startTitle(evaluate, waitFor, "中考·固定搭配 1");
    started.push(colloc);
    assert.ok(colloc.level.includes("中考·固定搭配 1"), colloc.level);
    assert.strictEqual(colloc.track, "zhongkao");
    assert.strictEqual(colloc.unlocked, 4);
    assert.strictEqual(colloc.gaokao, 10);
    assert.strictEqual(colloc.zhongkao, 4);
    const finalSave = await evaluate(`(() => {
      const save = __QM.getSave();
      return { gaokao: save.trackUnlock.gaokao, zhongkao: save.trackUnlock.zhongkao, points: save.points };
    })()`);
    assert.deepStrictEqual(finalSave, { gaokao: 10, zhongkao: 4, points: 0 });

    console.log(JSON.stringify({ signedIn, continued, started, hits, finalSave }, null, 2));
    console.log("gaokao-open ok");
  } finally {
    if (chrome) chrome.kill("SIGKILL");
    server.close();
  }
}

async function unlocks(evaluate) {
  return evaluate(`(() => {
    const save = __QM.getSave();
    return "gaokao:" + save.trackUnlock.gaokao + " zhongkao:" + save.trackUnlock.zhongkao + " level:" + save.unlockedLevel;
  })()`);
}

async function leavePractice(evaluate, waitFor) {
  await evaluate(`document.getElementById("btn-quit").click()`);
  await waitFor(async () => evaluate(`(() => {
    const home = document.getElementById("screen-home");
    const soft = document.getElementById("must-gate");
    if (soft && !soft.hidden) {
      const later = document.getElementById("btn-must-later");
      if (later) later.click();
      return null;
    }
    return home && home.classList.contains("active") ? true : null;
  })()`), 15000, "home after practice");
}

async function openGrid(evaluate, waitFor, firstTitle) {
  await evaluate(`document.getElementById("btn-levels").click()`);
  await waitFor(async () => evaluate(`(() => {
    const grid = document.getElementById("level-grid");
    const levels = document.getElementById("screen-levels");
    if (!levels || !levels.classList.contains("active") || !grid || !grid.children.length) return null;
    const first = grid.querySelector(".level-card .ln");
    if (!first || first.textContent.replace(/ ✓$/, "") !== ${JSON.stringify(firstTitle)}) return null;
    return grid.children.length;
  })()`), 15000, "level grid " + firstTitle);
}

async function cardTable(evaluate) {
  return evaluate(`(() => {
    const cards = [...document.querySelectorAll("#level-grid .level-card")];
    const rows = {};
    for (const card of cards) {
      const title = (card.querySelector(".ln").textContent || "").replace(/ ✓$/, "");
      const style = getComputedStyle(card);
      rows[title] = { locked: card.classList.contains("locked"), opacity: style.opacity, cursor: style.cursor };
    }
    return {
      total: cards.length,
      locked: cards.filter((el) => el.classList.contains("locked")).length,
      rows,
    };
  })()`);
}

async function startTitle(evaluate, waitFor, title) {
  const clicked = await evaluate(`(() => {
    const card = [...document.querySelectorAll("#level-grid .level-card")].find((el) => (el.querySelector(".ln").textContent || "").replace(/ ✓$/, "") === ${JSON.stringify(title)});
    if (!card) return { missing: true };
    if (card.classList.contains("locked")) return { locked: true };
    card.scrollIntoView({ block: "center" });
    card.click();
    return { clicked: true };
  })()`);
  assert.deepStrictEqual(clicked, { clicked: true }, title + " " + JSON.stringify(clicked));
  return waitFor(async () => evaluate(`(() => {
    const play = document.getElementById("screen-play");
    if (!play || !play.classList.contains("active")) return null;
    const level = (document.getElementById("play-level") || {}).textContent || "";
    if (!level.includes(${JSON.stringify(title)})) return null;
    const prompt = (document.getElementById("prompt-main") || {}).textContent || "";
    if (!prompt.trim()) return null;
    const save = __QM.getSave();
    return {
      level,
      prompt,
      choices: document.querySelectorAll("#choices .choice").length,
      track: __QM.track,
      gaokao: save.trackUnlock.gaokao,
      zhongkao: save.trackUnlock.zhongkao,
      unlocked: save.unlockedLevel,
    };
  })()`), 20000, "practice " + title);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
