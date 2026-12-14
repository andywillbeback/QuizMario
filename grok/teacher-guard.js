/* QuizMario Classroom Teacher Account Guard.
 * Prevents students from accidentally practicing on a shared teacher device
 * logged into a teacher account (which would mix student attempts into the
 * teacher's FSRS/ALS history).
 *
 * Detection order:
 *   1. window.QUIZMARIO_CONFIG.TEACHER_USER_IDS (UUID match)
 *   2. window.QUIZMARIO_CONFIG.TEACHER_EMAILS (case-insensitive email match)
 *   3. user_metadata.role === 'teacher' or is_teacher === true
 *
 * Session-scoped acknowledgement ("我是老师，本次演示免提醒") is stored in
 * sessionStorage only, so closing the tab or browser automatically re-arms
 * the guard for the next class.
 */
(function (root) {
  "use strict";

  var ACK_KEY_PREFIX = "qm_teacher_guard_ack_v1:";
  var ACK_TTL_MS = 12 * 60 * 60 * 1000;
  var BANNER_ID = "qm-teacher-guard-banner";
  var MODAL_ID = "qm-teacher-guard-modal";
  var STYLE_ID = "qm-teacher-guard-style";
  var observer = null;
  var pollTimer = null;
  var activeTeacher = null;
  var memoryAck = {};

  function normList(arr) {
    if (!Array.isArray(arr)) return [];
    return arr.map(function (v) { return String(v || "").trim().toLowerCase(); }).filter(Boolean);
  }

  function currentIdentity() {
    var cloud = root.QuizMarioCloud;
    if (!cloud || typeof cloud.loggedIn !== "function" || !cloud.loggedIn()) return null;
    var uid = typeof cloud.userId === "function" ? String(cloud.userId() || "").trim() : "";
    var email = typeof cloud.userEmail === "function" ? String(cloud.userEmail() || "").trim() : "";
    var meta = typeof cloud.userMeta === "function" ? (cloud.userMeta() || {}) : {};
    var name = String(meta.display_name || meta.full_name || "").trim();
    if (!uid && !email) return null;
    return { id: uid, email: email, name: name, meta: meta };
  }

  function isTeacherIdentity(identity, config) {
    if (!identity) return false;
    var cfg = config || root.QUIZMARIO_CONFIG || {};
    var ids = normList(cfg.TEACHER_USER_IDS);
    var emails = normList(cfg.TEACHER_EMAILS);
    var uid = String(identity.id || "").trim().toLowerCase();
    var email = String(identity.email || "").trim().toLowerCase();
    if (uid && ids.indexOf(uid) !== -1) return true;
    if (email && emails.indexOf(email) !== -1) return true;
    var meta = identity.meta || {};
    if (String(meta.role || "").toLowerCase() === "teacher" || meta.is_teacher === true) return true;
    return false;
  }

  function ackKey(uid) {
    return ACK_KEY_PREFIX + String(uid || "teacher");
  }

  function isAcknowledged(uid) {
    var key = ackKey(uid);
    if (memoryAck[key] || memoryAck[ackKey("teacher")]) return true;
    try {
      if (root.sessionStorage && root.sessionStorage.getItem(key) === "1") return true;
    } catch (_) {}
    try {
      if (root.localStorage) {
        var raw = root.localStorage.getItem(key);
        if (raw) {
          var until = Number(raw);
          if (isFinite(until) && until > Date.now()) return true;
          root.localStorage.removeItem(key);
        }
      }
    } catch (_) {}
    return false;
  }

  function setAcknowledged(uid, value) {
    var key = ackKey(uid);
    if (value) {
      memoryAck[key] = true;
      memoryAck[ackKey("teacher")] = true;
    } else {
      delete memoryAck[key];
      delete memoryAck[ackKey("teacher")];
    }
    try {
      if (root.sessionStorage) {
        if (value) root.sessionStorage.setItem(key, "1");
        else root.sessionStorage.removeItem(key);
      }
    } catch (_) {}
    try {
      if (root.localStorage) {
        if (value) root.localStorage.setItem(key, String(Date.now() + ACK_TTL_MS));
        else root.localStorage.removeItem(key);
      }
    } catch (_) {}
  }

  function doLogout() {
    if (activeTeacher) setAcknowledged(activeTeacher.id, false);
    var cloud = root.QuizMarioCloud;
    if (cloud && typeof cloud.logout === "function") {
      cloud.logout({ wipe: false });
      return;
    }
    var btn = document.getElementById("btn-logout");
    if (btn) btn.click();
  }

  function ensureStyles() {
    if (!root.document || document.getElementById(STYLE_ID)) return;
    var style = document.createElement("style");
    style.id = STYLE_ID;
    style.textContent =
      "#" + BANNER_ID + "{" +
        "position:sticky;top:0;z-index:9500;width:100%;box-sizing:border-box;" +
        "background:linear-gradient(90deg,#9a3412,#c2410c);color:#fff;" +
        "padding:10px 16px;display:flex;flex-wrap:wrap;align-items:center;" +
        "justify-content:space-between;gap:10px;font-size:14px;line-height:1.4;" +
        "box-shadow:0 4px 14px rgba(154,52,18,.32);font-family:system-ui,-apple-system,sans-serif;" +
      "}" +
      "#" + BANNER_ID + ".is-ack{" +
        "position:fixed;top:auto;bottom:12px;left:12px;width:auto;max-width:calc(100vw - 24px);" +
        "padding:6px 12px;border-radius:999px;font-size:12px;gap:8px;" +
        "background:rgba(15,23,42,.78);backdrop-filter:blur(8px);-webkit-backdrop-filter:blur(8px);" +
        "border:1px solid rgba(255,255,255,.16);box-shadow:0 4px 12px rgba(0,0,0,.25);" +
      "}" +
      "#" + BANNER_ID + ".is-ack .qm-tg-text{flex:0 1 auto;font-weight:500;opacity:.9;}" +
      "#" + BANNER_ID + ".is-ack button{padding:3px 9px;font-size:11px;border-radius:999px;}" +
      "#" + BANNER_ID + " .qm-tg-text{font-weight:600;flex:1 1 280px;}" +
      "#" + BANNER_ID + " .qm-tg-actions{display:flex;flex-wrap:wrap;gap:8px;align-items:center;}" +
      "#" + BANNER_ID + " button,#" + MODAL_ID + " button{" +
        "border:0;border-radius:8px;padding:7px 14px;font-size:13px;font-weight:700;cursor:pointer;" +
      "}" +
      ".qm-tg-btn-switch{background:#fff;color:#9a3412;}" +
      ".qm-tg-btn-switch:hover{background:#ffedd5;}" +
      ".qm-tg-btn-ack{background:rgba(255,255,255,.18);color:#fff;border:1px solid rgba(255,255,255,.45)!important;}" +
      ".qm-tg-btn-ack:hover{background:rgba(255,255,255,.28);}" +
      "#" + MODAL_ID + "{" +
        "position:fixed;inset:0;z-index:9900;background:rgba(15,23,42,.72);" +
        "display:flex;align-items:center;justify-content:center;padding:20px;" +
        "font-family:system-ui,-apple-system,sans-serif;" +
      "}" +
      "#" + MODAL_ID + " .qm-tg-card{" +
        "background:#fff;color:#0f172a;max-width:440px;width:100%;border-radius:16px;" +
        "padding:24px;box-shadow:0 20px 50px rgba(0,0,0,.35);border-top:6px solid #c2410c;" +
      "}" +
      "#" + MODAL_ID + " h3{margin:0 0 10px;font-size:18px;color:#9a3412;}" +
      "#" + MODAL_ID + " p{margin:0 0 18px;font-size:14px;line-height:1.6;color:#334155;}" +
      "#" + MODAL_ID + " .qm-tg-modal-actions{display:flex;flex-direction:column;gap:10px;}" +
      "#" + MODAL_ID + " .qm-tg-btn-primary{background:#c2410c;color:#fff;padding:11px 16px;font-size:15px;}" +
      "#" + MODAL_ID + " .qm-tg-btn-primary:hover{background:#9a3412;}" +
      "#" + MODAL_ID + " .qm-tg-btn-secondary{background:#e2e8f0;color:#334155;padding:10px 16px;font-size:14px;}" +
      "#" + MODAL_ID + " .qm-tg-btn-secondary:hover{background:#cbd5e1;}" +
      "html.has-teacher-guard #qm-class-lb{top:72px!important;}";
    document.head.appendChild(style);
  }

  function formatLabel(identity) {
    var parts = [];
    if (identity.name) parts.push(identity.name);
    if (identity.email) parts.push(identity.email);
    return parts.join(" · ") || "教师账号";
  }

  function removeBanner() {
    if (root.document && document.documentElement) document.documentElement.classList.remove("has-teacher-guard");
    var el = root.document && document.getElementById(BANNER_ID);
    if (el) el.remove();
  }

  function removeModal() {
    var el = root.document && document.getElementById(MODAL_ID);
    if (el) el.remove();
  }

  function renderBanner(identity) {
    if (!root.document || !document.body) return;
    ensureStyles();
    var ack = isAcknowledged(identity.id);
    if (document.documentElement) {
      if (ack) document.documentElement.classList.remove("has-teacher-guard");
      else document.documentElement.classList.add("has-teacher-guard");
    }
    var banner = document.getElementById(BANNER_ID);
    if (!banner) {
      banner = document.createElement("div");
      banner.id = BANNER_ID;
      banner.setAttribute("role", "alert");
      document.body.insertBefore(banner, document.body.firstChild);
    }
    banner.className = ack ? "is-ack" : "";
    var label = formatLabel(identity);
    var text = ack
      ? "教师演示中"
      : "⚠️ 当前登录的是教师号（" + label + "）— 学生上课请先退出换本人账号，避免刷词记录混入教师号";
    banner.innerHTML =
      '<span class="qm-tg-text"></span>' +
      '<div class="qm-tg-actions">' +
        '<button type="button" class="qm-tg-btn-switch" data-tg-action="logout"></button>' +
        '<button type="button" class="qm-tg-btn-ack" data-tg-action="toggle-ack"></button>' +
      "</div>";
    banner.querySelector(".qm-tg-text").textContent = text;
    banner.querySelector('[data-tg-action="logout"]').textContent = ack ? "换学生号" : "一键退出，换学生号";
    var ackBtn = banner.querySelector('[data-tg-action="toggle-ack"]');
    ackBtn.textContent = ack ? "恢复拦截" : "我是老师（本次演示免提醒）";
    banner.querySelector('[data-tg-action="logout"]').addEventListener("click", doLogout);
    ackBtn.addEventListener("click", function () {
      setAcknowledged(identity.id, !ack);
      removeModal();
      renderBanner(identity);
    });
  }

  function isPlayScreenVisible() {
    var el = root.document && document.getElementById("screen-play");
    if (!el) return false;
    if (el.hidden) return false;
    var style = root.getComputedStyle ? root.getComputedStyle(el) : null;
    if (style && (style.display === "none" || style.visibility === "hidden")) return false;
    return el.classList.contains("active") || el.offsetParent !== null;
  }

  function showConfirmModal(identity) {
    if (!root.document || !document.body || document.getElementById(MODAL_ID)) return;
    if (isAcknowledged(identity.id)) return;
    ensureStyles();
    var modal = document.createElement("div");
    modal.id = MODAL_ID;
    modal.setAttribute("role", "dialog");
    modal.setAttribute("aria-modal", "true");
    modal.innerHTML =
      '<div class="qm-tg-card">' +
        "<h3>⚠️ 检测到正在用教师号开始刷词</h3>" +
        "<p></p>" +
        '<div class="qm-tg-modal-actions">' +
          '<button type="button" class="qm-tg-btn-primary" data-tg-modal="logout">我是学生，立即退出换自己的账号</button>' +
          '<button type="button" class="qm-tg-btn-secondary" data-tg-modal="ack">我是老师本人，本次演示继续</button>' +
        "</div>" +
      "</div>";
    modal.querySelector("p").textContent =
      "当前账号是教师号（" + formatLabel(identity) + "）。如果现在由学生作答，刷词进度和记忆曲线会混进教师号里，且无法自动同步回学生本人账号。";
    modal.querySelector('[data-tg-modal="logout"]').addEventListener("click", doLogout);
    modal.querySelector('[data-tg-modal="ack"]').addEventListener("click", function () {
      setAcknowledged(identity.id, true);
      removeModal();
      renderBanner(identity);
    });
    document.body.appendChild(modal);
  }

  function checkPlayGuard() {
    if (!activeTeacher || isAcknowledged(activeTeacher.id)) return;
    if (isPlayScreenVisible()) showConfirmModal(activeTeacher);
  }

  function startObserver() {
    if (observer || !root.MutationObserver || !root.document) return;
    var target = document.getElementById("screen-play") || document.body;
    if (!target) return;
    observer = new MutationObserver(function () { checkPlayGuard(); });
    observer.observe(target, { attributes: true, attributeFilter: ["class", "style", "hidden"] });
  }

  function evaluate() {
    var id = currentIdentity();
    if (id && isTeacherIdentity(id)) {
      activeTeacher = id;
      renderBanner(id);
      startObserver();
      checkPlayGuard();
    } else {
      activeTeacher = null;
      removeBanner();
      removeModal();
    }
  }

  function install() {
    if (!root.document) return;
    root.addEventListener("quizmario:session-ready", evaluate);
    root.addEventListener("quizmario:sync-state", evaluate);
    if (document.readyState === "loading") {
      document.addEventListener("DOMContentLoaded", evaluate);
    } else {
      evaluate();
    }
    // Lightweight fallback in case session-ready fired before this script loaded.
    if (!pollTimer) {
      var checks = 0;
      pollTimer = setInterval(function () {
        evaluate();
        checks++;
        if (activeTeacher || checks >= 20) {
          clearInterval(pollTimer);
          pollTimer = null;
        }
      }, 600);
    }
  }

  var api = {
    isTeacherIdentity: isTeacherIdentity,
    isAcknowledged: isAcknowledged,
    setAcknowledged: setAcknowledged,
    evaluate: evaluate,
    BANNER_ID: BANNER_ID,
    MODAL_ID: MODAL_ID,
  };

  if (typeof module !== "undefined" && module.exports) module.exports = api;
  root.QuizMarioTeacherGuard = api;
  if (root.document) install();
})(typeof globalThis !== "undefined" ? globalThis : window);
