/* Persistent top-right class leaderboard for 聚光单词（grok）.
 * Reads public.class_leaderboard_snapshot(tz_offset_minutes) via Supabase RPC
 * (all students excluding andyisback@163.com), and reflects local progress
 * updates immediately while drilling words.
 */
(function (root) {
  "use strict";

  var STORAGE_TAB_KEY = "qm_class_lb_tab_v1";
  var STORAGE_COLLAPSE_KEY = "qm_class_lb_collapsed_v1";
  var REFRESH_DEBOUNCE_MS = 12000;
  var POLL_INTERVAL_MS = 90000;

  var state = {
    tab: loadTab(),
    collapsed: loadInitialCollapsed(),
    userId: "",
    data: null,
    loading: false,
    errorKind: "", // "", "missing_rpc", "error"
    errorText: "",
    localToday: null,
    localLearned: null,
    requestSeq: 0,
    debounceTimer: null,
    pollTimer: null,
    mounted: false,
    authSubscribed: false,
  };

  function loadTab() {
    try {
      var v = root.sessionStorage && root.sessionStorage.getItem(STORAGE_TAB_KEY);
      return v === "learned" ? "learned" : "today";
    } catch (_) {
      return "today";
    }
  }

  function saveTab(tab) {
    try {
      if (root.sessionStorage) root.sessionStorage.setItem(STORAGE_TAB_KEY, tab);
    } catch (_) {}
  }

  function loadInitialCollapsed() {
    try {
      var stored = root.sessionStorage && root.sessionStorage.getItem(STORAGE_COLLAPSE_KEY);
      if (stored === "1") return true;
      if (stored === "0") return false;
    } catch (_) {}
    return typeof root.innerWidth === "number" ? root.innerWidth <= 1080 : false;
  }

  function saveCollapsed(collapsed) {
    try {
      if (root.sessionStorage) root.sessionStorage.setItem(STORAGE_COLLAPSE_KEY, collapsed ? "1" : "0");
    } catch (_) {}
  }

  function localDayKey(ms) {
    var d = new Date(ms || Date.now());
    var y = d.getFullYear();
    var m = String(d.getMonth() + 1).padStart(2, "0");
    var day = String(d.getDate()).padStart(2, "0");
    return y + "-" + m + "-" + day;
  }

  function num(v) {
    var n = Number(v);
    return isFinite(n) && n > 0 ? n : 0;
  }

  /** Computes today's answered count & cumulative learned count from local save. */
  function readLocalMetrics() {
    var store = root.QuizMarioAccountStore;
    if (!store || typeof store.get !== "function") return null;
    try {
      var raw = store.get("vocabSpotlight_v1");
      if (!raw) return null;
      var sv = JSON.parse(raw);
      if (!sv || typeof sv !== "object") return null;

      var todayKey = localDayKey(Date.now());
      var dayObj = sv.daily && typeof sv.daily === "object" ? sv.daily[todayKey] : null;
      var todayAnswers = 0;
      // c/w/unk are the counted practice total. Rapid misses and a repeat
      // miss on the same card today are omitted when the answer is saved.
      if (dayObj && typeof dayObj === "object") {
        todayAnswers = num(dayObj.c) + num(dayObj.w) + num(dayObj.unk);
      }

      var learned = 0;
      var cards = sv.cards && typeof sv.cards === "object" ? sv.cards : null;
      if (cards) {
        var keys = Object.keys(cards);
        for (var i = 0; i < keys.length; i++) {
          var c = cards[keys[i]];
          if (!c || typeof c !== "object") continue;
          if (c.state !== "review" || num(c.interval) < 1) continue;
          if (c.mastered === true) {
            learned++;
          } else if (c.mastered !== false && num(c.mastery) >= 3) {
            learned++;
          }
        }
      }

      return { today: Math.round(todayAnswers), learned: learned };
    } catch (_) {
      return null;
    }
  }

  function escapeHtml(s) {
    return String(s == null ? "" : s)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function formatCount(n) {
    var val = Math.max(0, Math.round(Number(n) || 0));
    try {
      return val.toLocaleString("zh-CN");
    } catch (_) {
      return String(val);
    }
  }

  function crownSvg() {
    return (
      '<svg class="qm-lb-crown" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">' +
      '<path d="M3.5 18.5h17v-2h-17v2zm0-4.2L2 6.8l5.2 3.3L12 4.5l4.8 5.6L22 6.8l-1.5 7.5h-17z"/>' +
      "</svg>"
    );
  }

  function ensureHost() {
    var el = document.getElementById("qm-class-lb");
    if (el) return el;
    el = document.createElement("aside");
    el.id = "qm-class-lb";
    el.setAttribute("aria-label", "班级排行榜");
    el.hidden = true;
    document.body.appendChild(el);
    state.mounted = true;
    return el;
  }

  function getActiveSlice() {
    if (!state.data) return null;
    var key = state.tab === "learned" ? "learned" : "today";
    var raw = state.data[key];
    if (!raw || typeof raw !== "object") return null;

    var localVal = key === "learned" ? state.localLearned : state.localToday;
    var top3 = Array.isArray(raw.top3)
      ? raw.top3.map(function (item) {
          var copy = {
            rank: item.rank,
            name: item.name,
            value: Number(item.value) || 0,
            is_me: !!item.is_me,
          };
          if (copy.is_me && typeof localVal === "number" && localVal > copy.value) {
            copy.value = localVal;
          }
          return copy;
        })
      : [];

    var me = raw.me ? Object.assign({}, raw.me) : null;
    if (me && typeof localVal === "number" && localVal > (Number(me.value) || 0)) {
      me.value = localVal;
      if (me.rank > 1 && me.above_value != null) {
        me.gap_to_above = Math.max(0, (Number(me.above_value) || 0) - me.value);
      }
      if (me.rank === 1 && me.lead_over_second != null) {
        var delta = localVal - (Number(raw.me.value) || 0);
        me.lead_over_second = Math.max(0, (Number(raw.me.lead_over_second) || 0) + delta);
      }
    }

    return {
      key: key,
      unit: key === "learned" ? "词" : "题",
      top3: top3,
      me: me,
      isExcludedSelf: !!state.data.is_excluded_self,
      totalStudents: Number(state.data.total_students) || 0,
    };
  }

  function buildPillText(slice) {
    if (state.loading && !slice) return "班级排行";
    if (state.errorKind === "missing_rpc") return "班级排行";
    if (!slice) return "班级排行";
    if (slice.isExcludedSelf) {
      return "班级榜 · " + slice.totalStudents + "人";
    }
    if (!slice.me) return "班级排行";
    if (slice.me.rank === 1) {
      return "第1名 · 领跑";
    }
    var gap = Math.max(0, Number(slice.me.gap_to_above) || 0);
    if (gap === 0) {
      return "第" + slice.me.rank + "名 · 持平";
    }
    return "第" + slice.me.rank + "名 · 差" + formatCount(gap) + slice.unit;
  }

  function renderMeFooter(slice) {
    if (slice.isExcludedSelf) {
      return (
        '<div class="qm-lb-teacher-note">' +
        "<span>教师视角 · 不计入排名</span>" +
        "<span>共 " + formatCount(slice.totalStudents) + " 人</span>" +
        "</div>"
      );
    }

    var me = slice.me;
    if (!me) {
      return (
        '<div class="qm-lb-me-box">' +
        '<div class="qm-lb-me-top">' +
        '<span class="qm-lb-me-rank">我 · 暂未上榜</span>' +
        '<span class="qm-lb-gap-pill">开始刷词入榜</span>' +
        "</div>" +
        "</div>"
      );
    }

    var rank = Number(me.rank) || 1;
    var val = Number(me.value) || 0;
    var unit = slice.unit;

    if (rank === 1) {
      var leadText =
        me.lead_over_second != null
          ? "领先第2名 " + formatCount(me.lead_over_second) + " " + unit
          : "领跑全班";
      return (
        '<div class="qm-lb-me-box">' +
        '<div class="qm-lb-me-top">' +
        '<span class="qm-lb-me-rank">我 · 第 1 名<span class="qm-lb-me-val">' +
        formatCount(val) + " " + unit +
        "</span></span>" +
        '<span class="qm-lb-gap-pill">' + escapeHtml(leadText) + "</span>" +
        "</div>" +
        '<div class="qm-lb-bar"><div class="qm-lb-bar-fill" style="width:100%"></div></div>' +
        '<div class="qm-lb-me-sub"><span>全班第 1 · 继续保持</span><span>100%</span></div>' +
        "</div>"
      );
    }

    var aboveVal = Math.max(0, Number(me.above_value) || 0);
    var gap = Math.max(0, Number(me.gap_to_above) || 0);
    var pct = aboveVal > 0 ? Math.min(100, Math.round((val / aboveVal) * 100)) : 0;
    var barPct = val > 0 ? Math.max(6, pct) : 0;
    var pillText =
      gap === 0
        ? "与第" + (rank - 1) + "名持平"
        : "差上一名 " + formatCount(gap) + " " + unit;

    return (
      '<div class="qm-lb-me-box">' +
      '<div class="qm-lb-me-top">' +
      '<span class="qm-lb-me-rank">我 · 第 ' + rank + ' 名<span class="qm-lb-me-val">' +
      formatCount(val) + " " + unit +
      "</span></span>" +
      '<span class="qm-lb-gap-pill">' + escapeHtml(pillText) + "</span>" +
      "</div>" +
      '<div class="qm-lb-bar"><div class="qm-lb-bar-fill" style="width:' + barPct + '%"></div></div>' +
      '<div class="qm-lb-me-sub"><span>追赶第' + (rank - 1) + "名</span><span>" + pct + "%</span></div>" +
      "</div>"
    );
  }

  function render() {
    var host = ensureHost();
    if (!state.userId) {
      host.hidden = true;
      host.innerHTML = "";
      return;
    }

    host.hidden = false;
    host.classList.toggle("is-collapsed", !!state.collapsed);

    var slice = getActiveSlice();
    var pillLabel = buildPillText(slice);

    var bodyHtml = "";
    if (state.loading && !slice) {
      bodyHtml = '<div class="qm-lb-status">正在加载班级排行…</div>';
    } else if (state.errorKind === "missing_rpc") {
      bodyHtml =
        '<div class="qm-lb-status">榜单云端函数尚未安装。请在 Supabase SQL 编辑器运行 <code>grok/supabase/class_leaderboard.sql</code> 后刷新。</div>';
    } else if (state.errorKind === "error" && !slice) {
      bodyHtml = '<div class="qm-lb-status">暂时无法读取榜单，请稍后点右上角刷新。</div>';
    } else if (slice) {
      var listHtml = "";
      if (!slice.top3.length) {
        listHtml = '<li class="qm-lb-empty">暂无学生训练记录</li>';
      } else {
        for (var i = 0; i < slice.top3.length; i++) {
          var row = slice.top3[i];
          var cls = "qm-lb-row is-rank-" + row.rank + (row.is_me ? " is-me" : "");
          listHtml +=
            '<li class="' + cls + '">' +
            '<span class="qm-lb-left">' +
            '<span class="qm-lb-rank">' + row.rank + "</span>" +
            '<span class="qm-lb-name" title="' + escapeHtml(row.name) + '">' + escapeHtml(row.name) + "</span>" +
            (row.is_me ? '<span class="qm-lb-me-tag">我</span>' : "") +
            "</span>" +
            '<span class="qm-lb-val">' + formatCount(row.value) + " " + slice.unit + "</span>" +
            "</li>";
        }
      }
      bodyHtml =
        '<ol class="qm-lb-list">' + listHtml + "</ol>" +
        renderMeFooter(slice);
    }

    host.innerHTML =
      '<button type="button" class="qm-lb-pill" data-lb-action="expand" aria-expanded="' + (!state.collapsed) + '">' +
      crownSvg() +
      '<span class="qm-lb-pill-accent">' + escapeHtml(pillLabel) + "</span>" +
      '<span aria-hidden="true">▾</span>' +
      "</button>" +
      '<div class="qm-lb-card">' +
      '<div class="qm-lb-head">' +
      '<div class="qm-lb-title-wrap">' + crownSvg() + '<span class="qm-lb-title">班级排行</span></div>' +
      '<div class="qm-lb-actions">' +
      '<button type="button" class="qm-lb-icon-btn" data-lb-action="refresh" title="刷新榜单" aria-label="刷新榜单">↻</button>' +
      '<button type="button" class="qm-lb-icon-btn" data-lb-action="collapse" title="收起榜单" aria-label="收起榜单">▾</button>' +
      "</div>" +
      "</div>" +
      '<div class="qm-lb-tabs" role="tablist" aria-label="排行榜维度">' +
      '<button type="button" role="tab" class="qm-lb-tab' + (state.tab === "today" ? " is-active" : "") + '" data-lb-tab="today" aria-selected="' + (state.tab === "today") + '">今日答题</button>' +
      '<button type="button" role="tab" class="qm-lb-tab' + (state.tab === "learned" ? " is-active" : "") + '" data-lb-tab="learned" aria-selected="' + (state.tab === "learned") + '">累计已学会</button>' +
      "</div>" +
      bodyHtml +
      "</div>";
  }

  function handleClick(ev) {
    var target = ev.target && ev.target.closest ? ev.target.closest("[data-lb-tab], [data-lb-action]") : null;
    if (!target) return;

    var tab = target.getAttribute("data-lb-tab");
    if (tab === "today" || tab === "learned") {
      if (state.tab !== tab) {
        state.tab = tab;
        saveTab(tab);
        render();
      }
      return;
    }

    var action = target.getAttribute("data-lb-action");
    if (action === "collapse") {
      state.collapsed = true;
      saveCollapsed(true);
      render();
    } else if (action === "expand") {
      state.collapsed = false;
      saveCollapsed(false);
      render();
      refreshFromCloud(false);
    } else if (action === "refresh") {
      refreshFromCloud(true);
    }
  }

  function clearForAccountChange() {
    state.requestSeq++;
    state.userId = "";
    state.data = null;
    state.loading = false;
    state.errorKind = "";
    state.errorText = "";
    state.localToday = null;
    state.localLearned = null;
    if (state.debounceTimer) {
      clearTimeout(state.debounceTimer);
      state.debounceTimer = null;
    }
    if (state.pollTimer) {
      clearInterval(state.pollTimer);
      state.pollTimer = null;
    }
    render();
  }

  function isMissingRpcError(err) {
    var text = String((err && (err.code || "")) + " " + (err && (err.message || err.details || "")) || "");
    return /class_leaderboard_snapshot|PGRST202|could not find the function|schema cache/i.test(text);
  }

  async function refreshFromCloud(forceSpinner) {
    var cc = root.QuizMarioCloudClient;
    var client = cc && typeof cc.client === "function" ? cc.client() : null;
    if (!client) return;

    var seq = ++state.requestSeq;
    var sessionRes;
    try {
      sessionRes = await client.auth.getSession();
    } catch (_) {
      return;
    }
    if (seq !== state.requestSeq) return;

    var user = sessionRes && sessionRes.data && sessionRes.data.session && sessionRes.data.session.user;
    if (!user || !user.id) {
      clearForAccountChange();
      return;
    }

    var uid = String(user.id);
    if (state.userId && state.userId !== uid) {
      state.data = null;
      state.localToday = null;
      state.localLearned = null;
    }
    state.userId = uid;

    var local = readLocalMetrics();
    if (local) {
      state.localToday = local.today;
      state.localLearned = local.learned;
    }

    if (forceSpinner || !state.data) {
      state.loading = true;
      render();
    }

    try {
      var res = await client.rpc("class_leaderboard_snapshot", {
        tz_offset_minutes: new Date().getTimezoneOffset(),
      });
      if (seq !== state.requestSeq || state.userId !== uid) return;
      if (res && res.error) throw res.error;
      var payload = res && res.data;
      if (typeof payload === "string") {
        try { payload = JSON.parse(payload); } catch (_) { payload = null; }
      }
      if (!payload || typeof payload !== "object") {
        throw new Error("invalid leaderboard payload");
      }
      state.data = payload;
      state.errorKind = "";
      state.errorText = "";
    } catch (err) {
      if (seq !== state.requestSeq || state.userId !== uid) return;
      if (isMissingRpcError(err)) {
        state.errorKind = "missing_rpc";
      } else {
        state.errorKind = "error";
      }
      state.errorText = String((err && err.message) || err || "");
    } finally {
      if (seq === state.requestSeq) {
        state.loading = false;
        render();
      }
    }
  }

  function scheduleRefresh() {
    if (!state.userId) return;
    if (state.debounceTimer) clearTimeout(state.debounceTimer);
    state.debounceTimer = setTimeout(function () {
      state.debounceTimer = null;
      refreshFromCloud(false);
    }, REFRESH_DEBOUNCE_MS);
  }

  function onProgress() {
    if (!state.userId) return;
    var local = readLocalMetrics();
    if (local) {
      state.localToday = local.today;
      state.localLearned = local.learned;
      render();
    }
    scheduleRefresh();
  }

  function subscribeAuth() {
    if (state.authSubscribed) return;
    var cc = root.QuizMarioCloudClient;
    var client = cc && typeof cc.client === "function" ? cc.client() : null;
    if (!client || !client.auth || typeof client.auth.onAuthStateChange !== "function") return;
    state.authSubscribed = true;
    client.auth.onAuthStateChange(function (event, session) {
      var nextId = session && session.user && session.user.id ? String(session.user.id) : "";
      if (event === "SIGNED_OUT" || !nextId) {
        clearForAccountChange();
      } else if (nextId !== state.userId) {
        clearForAccountChange();
        refreshFromCloud(true);
      }
    });
  }

  function boot() {
    var host = ensureHost();
    host.addEventListener("click", handleClick);
    subscribeAuth();
    refreshFromCloud(true);

    if (!state.pollTimer) {
      state.pollTimer = setInterval(function () {
        if (document.visibilityState === "visible" && state.userId) {
          refreshFromCloud(false);
        }
      }, POLL_INTERVAL_MS);
    }
  }

  if (typeof document !== "undefined") {
    root.addEventListener("quizmario:session-ready", function () {
      subscribeAuth();
      refreshFromCloud(false);
    });
    root.addEventListener("quizmario:progress", onProgress);

    if (document.readyState === "loading") {
      document.addEventListener("DOMContentLoaded", boot, { once: true });
    } else {
      boot();
    }
  }

  root.QuizMarioClassLeaderboard = {
    refresh: function () { return refreshFromCloud(true); },
    setTab: function (tab) {
      if (tab === "today" || tab === "learned") {
        state.tab = tab;
        saveTab(tab);
        render();
      }
    },
    _computeLocalMetrics: readLocalMetrics,
  };
})(typeof globalThis !== "undefined" ? globalThis : window);
