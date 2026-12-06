/* Spotlight Dramatic Meme Reactions for QuizMario (grok/ Door A & Door B).
 * Strictly read-only: observes feedback outcomes without mutating SRS intervals, saves, or Supabase state.
 */
(function () {
  "use strict";

  var MUTE_KEY = "qm_dramatic_enabled";
  var STYLE_ID = "qm-dramatic-style";
  var OVERLAY_ID = "qm-dramatic-overlay";

  var THEMES = {
    paramecium: {
      accent: "#a3e635",
      border: "rgba(163, 230, 53, 0.55)",
      halo: "radial-gradient(circle at 50% 42%, rgba(163, 230, 53, 0.24), rgba(251, 113, 133, 0.1) 42%, transparent 60%)",
      tagBg: "rgba(163, 230, 53, 0.16)",
      tagColor: "#d9f99d",
      stampBg: "#a3e635"
    },
    rush: {
      accent: "#60a5fa",
      border: "rgba(96, 165, 250, 0.45)",
      halo: "radial-gradient(circle at 50% 42%, rgba(96, 165, 250, 0.22), transparent 54%)",
      tagBg: "rgba(96, 165, 250, 0.15)",
      tagColor: "#bfdbfe",
      stampBg: "#fde047"
    },
    shield: {
      accent: "#fb7185",
      border: "rgba(251, 113, 133, 0.45)",
      halo: "radial-gradient(circle at 50% 42%, rgba(251, 113, 133, 0.2), transparent 54%)",
      tagBg: "rgba(251, 113, 133, 0.15)",
      tagColor: "#fecdd3",
      stampBg: "#fda4af"
    },
    echo: {
      accent: "#72e3cf",
      border: "rgba(114, 227, 207, 0.55)",
      halo: "radial-gradient(circle at 50% 42%, rgba(114, 227, 207, 0.24), rgba(251, 191, 36, 0.08) 40%, transparent 58%)",
      tagBg: "rgba(114, 227, 207, 0.16)",
      tagColor: "#a7f3d0",
      stampBg: "#72e3cf"
    }
  };

  function getEnabled() {
    try {
      return window.localStorage.getItem(MUTE_KEY) !== "0";
    } catch (_) {
      return true;
    }
  }

  function setEnabled(val) {
    try {
      window.localStorage.setItem(MUTE_KEY, val ? "1" : "0");
    } catch (_) {}
  }

  var state = {
    enabled: getEnabled(),
    cardStartAt: Date.now(),
    backspaceCount: 0,
    attemptSeq: 0,
    lastShownAt: -10,
    consecutiveMiss: 0,
    consecutiveFastMiss: 0,
    missedWords: new Set(),
    typeTimer: null,
    fullText: ""
  };

  document.addEventListener("keydown", function (ev) {
    if (ev.key === "Backspace" || ev.key === "Delete") {
      state.backspaceCount += 1;
    }
  }, true);

  function escapeText(str) {
    return String(str || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function ensureStyles() {
    if (document.getElementById(STYLE_ID)) return;
    var style = document.createElement("style");
    style.id = STYLE_ID;
    style.textContent = [
      "@keyframes qmDramaticFade{from{opacity:0}to{opacity:1}}",
      "@keyframes qmDramaticCardIn{from{opacity:0;transform:translateY(10px) scale(.97)}to{opacity:1;transform:translateY(0) scale(1)}}",
      "@keyframes qmMemePop{from{opacity:0;transform:rotate(-7deg) scale(.82)}to{opacity:1;transform:rotate(-2.5deg) scale(1)}}",
      "@keyframes qmDramaticBlink{0%,49%{opacity:1}50%,100%{opacity:0}}",
      ".qm-dramatic-overlay{position:fixed;inset:0;z-index:99999;display:grid;place-items:center;padding:20px;background:rgba(2,5,12,.88);backdrop-filter:blur(8px);animation:qmDramaticFade 260ms ease-out forwards;font-family:'PingFang SC','Hiragino Sans GB','Noto Sans SC',system-ui,sans-serif}",
      ".qm-dramatic-overlay.hidden{display:none}",
      ".qm-dramatic-halo{position:fixed;inset:0;pointer-events:none}",
      ".qm-dramatic-card{position:relative;z-index:1;width:min(650px,100%);border-radius:22px;padding:26px 26px 20px;background:rgba(8,15,29,.95);border:1px solid rgba(148,185,232,.3);box-shadow:0 24px 80px rgba(0,0,0,.78);color:#f5f9ff;animation:qmDramaticCardIn 300ms cubic-bezier(.18,.9,.24,1) forwards}",
      ".qm-dramatic-meta{display:flex;justify-content:space-between;align-items:center;gap:10px;margin-bottom:16px}",
      ".qm-dramatic-brand{font-size:11px;font-weight:700;letter-spacing:.16em;color:#8fb2d9}",
      ".qm-dramatic-tag{padding:3px 10px;border-radius:999px;font-size:11.5px;font-weight:700;border:1px solid transparent}",
      ".qm-dramatic-body{display:grid;grid-template-columns:156px 1fr;gap:20px;align-items:center}",
      ".qm-dramatic-meme{position:relative;width:156px;height:156px;transform:rotate(-2.5deg);animation:qmMemePop 360ms cubic-bezier(.18,1.25,.45,1) both}",
      ".qm-dramatic-meme img{width:156px;height:156px;display:block;object-fit:cover;border-radius:18px;border:2px solid rgba(255,255,255,.22);box-shadow:0 14px 32px rgba(0,0,0,.55);background:#080f1d}",
      ".qm-dramatic-stamp{position:absolute;left:50%;bottom:-10px;transform:translateX(-50%) rotate(1.5deg);white-space:nowrap;padding:4px 10px;border-radius:999px;color:#0b1324;border:2px solid #0b1324;font-size:12px;font-weight:900;box-shadow:0 6px 14px rgba(0,0,0,.45)}",
      ".qm-dramatic-line{font-size:19px;font-weight:700;line-height:1.62;color:#f5f9ff;min-height:60px}",
      ".qm-dramatic-cursor{display:inline-block;margin-left:2px;color:#72e3cf;animation:qmDramaticBlink 750ms steps(1) infinite}",
      ".qm-dramatic-sub{margin-top:10px;font-size:13.5px;line-height:1.6;color:#a9c1db}",
      ".qm-dramatic-actions{display:flex;gap:10px;flex-wrap:wrap;margin-top:20px}",
      ".qm-dramatic-btn{padding:8px 16px;border-radius:10px;font-size:13px;font-weight:700;cursor:pointer;border:1px solid transparent}",
      ".qm-dramatic-btn.primary{background:#72e3cf;color:#06131f}",
      ".qm-dramatic-btn.ghost{background:transparent;color:#cfe1f4;border-color:#2c4362}",
      ".qm-dramatic-hint{margin-top:12px;font-size:11.5px;color:#6d85a3}",
      "@media (max-width:600px){.qm-dramatic-body{grid-template-columns:1fr;justify-items:center;text-align:center}.qm-dramatic-line{font-size:17px}}"
    ].join("");
    document.head.appendChild(style);
  }

  function finishTyping() {
    if (state.typeTimer) {
      clearInterval(state.typeTimer);
      state.typeTimer = null;
    }
    var lineEl = document.getElementById("qm-dramatic-line");
    if (lineEl) lineEl.textContent = state.fullText || "";
  }

  function closeOverlay() {
    finishTyping();
    var ov = document.getElementById(OVERLAY_ID);
    if (ov) ov.classList.add("hidden");
  }

  function ensureOverlay() {
    ensureStyles();
    var ov = document.getElementById(OVERLAY_ID);
    if (ov) return ov;
    ov = document.createElement("div");
    ov.id = OVERLAY_ID;
    ov.className = "qm-dramatic-overlay hidden";
    ov.setAttribute("role", "dialog");
    ov.setAttribute("aria-modal", "true");
    ov.innerHTML = [
      '<div id="qm-dramatic-halo" class="qm-dramatic-halo"></div>',
      '<div id="qm-dramatic-card" class="qm-dramatic-card">',
      '  <div class="qm-dramatic-meta">',
      '    <span class="qm-dramatic-brand">SPOTLIGHT · 聚光时刻</span>',
      '    <span id="qm-dramatic-tag" class="qm-dramatic-tag"></span>',
      '  </div>',
      '  <div class="qm-dramatic-body">',
      '    <div id="qm-dramatic-meme" class="qm-dramatic-meme">',
      '      <img id="qm-dramatic-img" alt="聚光梗图表情包" />',
      '      <span id="qm-dramatic-stamp" class="qm-dramatic-stamp"></span>',
      '    </div>',
      '    <div>',
      '      <div id="qm-dramatic-line" class="qm-dramatic-line"></div>',
      '      <div id="qm-dramatic-sub" class="qm-dramatic-sub"></div>',
      '    </div>',
      '  </div>',
      '  <div class="qm-dramatic-actions">',
      '    <button type="button" id="qm-dramatic-cta" class="qm-dramatic-btn primary"></button>',
      '    <button type="button" id="qm-dramatic-mute" class="qm-dramatic-btn ghost"></button>',
      '  </div>',
      '  <div class="qm-dramatic-hint">点空白处或按 Esc 马上溜回背单词</div>',
      '</div>'
    ].join("");
    document.body.appendChild(ov);

    ov.addEventListener("click", function (ev) {
      if (ev.target === ov || ev.target.id === "qm-dramatic-halo") closeOverlay();
    });
    document.getElementById("qm-dramatic-card").addEventListener("click", function () {
      if (state.typeTimer) finishTyping();
    });
    document.getElementById("qm-dramatic-cta").addEventListener("click", closeOverlay);
    document.getElementById("qm-dramatic-mute").addEventListener("click", function (ev) {
      ev.stopPropagation();
      state.enabled = !state.enabled;
      setEnabled(state.enabled);
      ev.target.textContent = state.enabled ? "关闭暗场梗图" : "已静音梗图（点此开启）";
    });
    document.addEventListener("keydown", function (ev) {
      if (ev.key === "Escape") {
        var box = document.getElementById(OVERLAY_ID);
        if (box && !box.classList.contains("hidden")) closeOverlay();
      }
    });
    return ov;
  }

  function showStandaloneOverlay(payload) {
    if (!document.documentElement.classList.contains("session-ok")) return;
    var ov = ensureOverlay();
    var t = THEMES[payload.theme] || THEMES.paramecium;
    finishTyping();
    ov.classList.remove("hidden");
    document.getElementById("qm-dramatic-halo").style.background = t.halo;
    var card = document.getElementById("qm-dramatic-card");
    card.style.borderColor = t.border;
    var tag = document.getElementById("qm-dramatic-tag");
    tag.textContent = payload.tag;
    tag.style.background = t.tagBg;
    tag.style.color = t.tagColor;
    tag.style.borderColor = t.border;

    var memeBox = document.getElementById("qm-dramatic-meme");
    memeBox.style.animation = "none";
    void memeBox.offsetWidth;
    memeBox.style.animation = "qmMemePop 360ms cubic-bezier(.18,1.25,.45,1) both";
    var img = document.getElementById("qm-dramatic-img");
    img.onerror = function () { memeBox.style.display = "none"; };
    memeBox.style.display = "";
    img.src = payload.memeUrl;

    var stamp = document.getElementById("qm-dramatic-stamp");
    stamp.textContent = payload.memeStamp;
    stamp.style.background = t.stampBg;

    document.getElementById("qm-dramatic-sub").textContent = payload.sub;
    document.getElementById("qm-dramatic-cta").textContent = payload.cta;
    document.getElementById("qm-dramatic-mute").textContent = state.enabled ? "关闭暗场梗图" : "已静音梗图（点此开启）";

    var fullText = String(payload.line || "");
    state.fullText = fullText;
    var lineEl = document.getElementById("qm-dramatic-line");
    var idx = 0;
    lineEl.innerHTML = '<span class="qm-dramatic-cursor">▎</span>';
    state.typeTimer = setInterval(function () {
      idx += 1;
      if (idx >= fullText.length) {
        finishTyping();
        return;
      }
      lineEl.innerHTML = escapeText(fullText.slice(0, idx)) + '<span class="qm-dramatic-cursor">▎</span>';
    }, 28);
  }

  function handleStandaloneAttempt(passed, word, totalMs, backspaces) {
    state.attemptSeq += 1;
    var hadWordMiss = Boolean(word && state.missedWords.has(word));
    if (passed) {
      state.consecutiveMiss = 0;
      state.consecutiveFastMiss = 0;
      if (hadWordMiss) state.missedWords.delete(word);
    } else {
      state.consecutiveMiss += 1;
      if (word) state.missedWords.add(word);
      state.consecutiveFastMiss = (totalMs > 0 && totalMs <= 2400) ? (state.consecutiveFastMiss + 1) : 0;
    }

    if (!state.enabled) return;
    var forceParamecium = !passed && state.consecutiveMiss === 3;
    if (!forceParamecium && (state.attemptSeq - state.lastShownAt < 4)) return;

    var payload = null;
    if (state.consecutiveMiss >= 3) {
      payload = {
        theme: "paramecium",
        tag: "⑤ 连错警告 · 已连错 " + state.consecutiveMiss + " 词",
        memeUrl: "memes/meme-paramecium.svg?v=1",
        memeStamp: "草履虫段位预警",
        line: "别错了，再错要被开除人籍，成最弱草履虫了。",
        sub: "显微镜已经架好了，单细胞生物正在门口朝你招手。稳一口气拿下这一词，保住人类籍！",
        cta: "稳住，保住人类籍"
      };
    } else if (passed && hadWordMiss) {
      payload = {
        theme: "echo",
        tag: "④ 时光照镜子 · 史诗打脸旧自己",
        memeUrl: "memes/meme-echo.svg?v=1",
        memeStamp: "当年是我不懂事",
        line: "刚才还在「" + word + "」上踩过坑，这回秒稳拿下——建议把刚刚那个自己拉黑。",
        sub: "错过的词没白错，这波已经长进记忆肌肉里了。",
        cta: "爽到了，下一词"
      };
    } else if (state.consecutiveFastMiss >= 2) {
      payload = {
        theme: "rush",
        tag: "① 盲点狂飙 · 手速破纪录",
        memeUrl: "memes/meme-rush.svg?v=1",
        memeStamp: "手比脑子快 0.5 秒",
        line: "兄弟慢点！连续 " + state.consecutiveFastMiss + " 个词秒点交卷——你这是在背单词，还是在抢演唱会门票？",
        sub: "中文释义还没看清就出手了。稳 1 秒，咱们不拼手速，拼准头。",
        cta: "行，我松开油门"
      };
    } else if (!passed && backspaces >= 6) {
      payload = {
        theme: "shield",
        tag: "③ 卡壳现场 · 退格键求饶",
        memeUrl: "memes/meme-shield.svg?v=1",
        memeStamp: "退格键：已老实",
        line: "你的退格键刚才找我告状了：拼这词时你疯狂回删了 " + backspaces + " 次，它快被你按秃了。",
        sub: "别跟拼写死磕，先看清音节再敲一遍，给键盘放个假。",
        cta: "放过键盘，继续"
      };
    }

    if (payload) {
      state.lastShownAt = state.attemptSeq;
      showStandaloneOverlay(payload);
    }
  }

  function wrapFeedback() {
    var fb = window.QuizMarioFeedback;
    if (!fb || typeof fb.describeAttempt !== "function" || fb.__alsDramaticWrapped) {
      return Boolean(fb && fb.__alsDramaticWrapped);
    }
    var orig = fb.describeAttempt;
    fb.describeAttempt = function (attempt) {
      var res = orig.apply(this, arguments);
      try {
        var a = attempt || {};
        var outcome = String(a.outcome || "wrong");
        var passed = outcome === "correct";
        var word = String(a.word || "");
        var totalMs = Math.max(0, Date.now() - state.cardStartAt);
        var backspaces = state.backspaceCount;
        state.cardStartAt = Date.now();
        state.backspaceCount = 0;

        var inStudioFrame = false;
        try {
          inStudioFrame = Boolean(
            window.parent &&
            window.parent !== window &&
            window.location.pathname.indexOf("/spotlight/") === 0
          );
        } catch (_) {}

        if (inStudioFrame) {
          window.parent.postMessage({
            type: "als-spotlight-bridge",
            action: "vocab_attempt",
            passed: passed,
            outcome: outcome,
            word: word,
            totalMs: totalMs,
            backspaceCount: backspaces
          }, window.location.origin);
        } else {
          handleStandaloneAttempt(passed, word, totalMs, backspaces);
        }
      } catch (_) {}
      return res;
    };
    fb.__alsDramaticWrapped = true;
    return true;
  }

  if (!wrapFeedback()) {
    var tries = 0;
    var timer = setInterval(function () {
      tries += 1;
      if (wrapFeedback() || tries >= 80) clearInterval(timer);
    }, 100);
    document.addEventListener("DOMContentLoaded", wrapFeedback);
  }
})();
