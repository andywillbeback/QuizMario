/* Teacher board UI. Pure metrics live in study-metrics.js.
 * This file boots only on teacher.html (#board). It does not run on the student home.
 */
(function (root) {
  "use strict";

  var api = root.QMTeacherCore || null;
  if (!api && typeof require === "function") api = require("./study-metrics.js");
  if (!api) throw new Error("study-metrics.js did not load");
  var syncCore = root.QuizMarioSyncCore || (typeof require === 'function' ? require('./sync-core.js') : null);
  root.QMTeacher = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;

  function wait(ms) {
    return new Promise(function (resolve) { setTimeout(resolve, ms); });
  }

  function isNotTeacherError(err) {
    if (!err) return false;
    if (err.code === "not_teacher") return true;
    return /not_teacher/.test(String(err.message || ""));
  }

  /** Network drops while reading the class snapshot. Not a missing-SQL or role error. */
  function isRetryableLoadError(err) {
    if (!err || isNotTeacherError(err)) return false;
    var code = String(err.code || "");
    if (code === "42501" || code === "PGRST202" || code === "PGRST301") return false;
    var name = String(err.name || "");
    if (name === "AbortError" || name === "TypeError") return true;
    var text = String(err.message || err.details || "");
    return /failed to fetch|networkerror|network request failed|load failed|aborted/i.test(text);
  }

  function boardLoadMessage(err) {
    var text = String((err && (err.message || err.details)) || err || "");
    if (isRetryableLoadError(err)) {
      return "读取失败。网络中断了，班级数据没有下完。请再点一次刷新。这不是教师权限问题。";
    }
    if (/teacher_class_board|PGRST202|could not find the function|schema cache/i.test(text)) {
      return "读取失败。云端还没有班级汇总。请在 Supabase SQL 编辑器运行本目录 supabase/teacher_read.sql，然后刷新。";
    }
    return "读取失败。" + (text || "请再试一次。");
  }

  function normalizeClassPayload(data) {
    var body = data;
    if (typeof body === "string") {
      try { body = JSON.parse(body); } catch (e) { body = null; }
    }
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      throw new Error("班级汇总格式不对");
    }
    var normalized = {
      progress: Array.isArray(body.progress) ? body.progress : [],
      events: Array.isArray(body.events) ? body.events : [],
      directory: Array.isArray(body.directory) ? body.directory : [],
    };
    if (typeof body.generated_at === "string" && body.generated_at) normalized.generated_at = body.generated_at;
    if (typeof body.snapshot_version === "string" && body.snapshot_version) normalized.snapshot_version = body.snapshot_version;
    if (typeof body.event_since === "string" && body.event_since) normalized.event_since = body.event_since;
    return normalized;
  }

  function parseRpcBody(data) {
    if (typeof data === "string") {
      try { data = JSON.parse(data); } catch (e) { data = null; }
    }
    return data;
  }

  function deniedError() {
    var denied = new Error(api.DENIED_MESSAGE);
    denied.code = "not_teacher";
    return denied;
  }

  /** The overview RPC is not installed yet. Fall back to the full snapshot. */
  function isMissingOverviewError(err) {
    if (!err || isNotTeacherError(err)) return false;
    var text = String(err.code || "") + " " + String(err.message || err.details || "");
    return /teacher_class_board_overview|PGRST202|could not find the function|schema cache/i.test(text);
  }

  /**
   * First paint. One 25s deadline, same as sync-core already uses for the board.
   * A v2 body (tests, or a server that still answers the old shape) is returned
   * as the full snapshot. A missing function is not a network failure.
   */
  async function readOverview(client, opts) {
    opts = opts || {};
    var delays = opts.delays || [0, 800, 2000];
    var pause = opts.wait || wait;
    var last = null;
    for (var i = 0; i < delays.length; i++) {
      if (delays[i]) await pause(delays[i]);
      try {
        var query = client.rpc("teacher_class_board_overview", {
          tz_offset_minutes: new Date().getTimezoneOffset(),
        });
        var res = await (syncCore ? syncCore.request(query, 25000) : query);
        if (res && res.error) throw res.error;
        var body = parseRpcBody(res && res.data);
        if (body && body.snapshot_version === (api.SNAPSHOT_VERSION || "teacher-board-v2")) {
          return { kind: "full", payload: normalizeClassPayload(body) };
        }
        return { kind: "overview", payload: body };
      } catch (err) {
        last = err;
        if (isNotTeacherError(err)) throw deniedError();
        if (!isRetryableLoadError(err) || i === delays.length - 1) throw err;
      }
    }
    throw last || new Error("读取失败");
  }

  /** Full snapshot for detail and 一键下载. Does not gate the first paint. */
  async function readClassPayload(client, opts) {
    opts = opts || {};
    var delays = opts.delays || [0, 800, 2000];
    var pause = opts.wait || wait;
    var timeout = opts.timeout || 25000;
    var last = null;
    for (var i = 0; i < delays.length; i++) {
      if (delays[i]) await pause(delays[i]);
      try {
        var query = client.rpc("teacher_class_board");
        var res = await (syncCore ? syncCore.request(query, timeout) : query);
        if (res && res.error) throw res.error;
        return normalizeClassPayload(res && res.data);
      } catch (err) {
        last = err;
        if (isNotTeacherError(err)) throw deniedError();
        if (!isRetryableLoadError(err) || i === delays.length - 1) throw err;
      }
    }
    throw last || new Error("读取失败");
  }

  api.isNotTeacherError = isNotTeacherError;
  api.isRetryableLoadError = isRetryableLoadError;
  api.boardLoadMessage = boardLoadMessage;
  api.normalizeClassPayload = normalizeClassPayload;
  api.isMissingOverviewError = isMissingOverviewError;
  api.readOverview = readOverview;
  api.readClassPayload = readClassPayload;
  api.loadClass = loadClass;

  if (typeof document === "undefined") return;
  if (!document.getElementById("board")) return;

  var maskEmail = api.maskEmail;
  var parseMany = api.parseMany;
  var mergeReports = api.merge;
  var reportTotals = api.totals;
  var classWeakReports = api.classWeak;

  var $ = function (id) { return document.getElementById(id); };
  var charts = {};
  var board = null;
  var fullBoard = null;
  var fullBoardAt = 0;
  var detailById = null;
  var detailEpoch = 0;
  var fullToken = 0;
  var fullRunning = false;
  var downloadQueued = false;
  var downloadKey = null;
  var selectedId = "";
  var loadEpoch = 0;
  var autoTimer = null, autoUser = null, loadInProgress = false, autoFailures = 0;
  var AUTO_REFRESH_MS = 20000;
  /** null = every class. "" = 未填班级. */
  var selectedClass = null;
  var PALETTE = ["#8eb7ff", "#e6c98a", "#7ddec8", "#f0a0c0", "#c9b6ff", "#f3d37a", "#9fd0ff"];

  function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"]/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c];
    });
  }

  function show(id, on) {
    var el = $(id);
    if (el) el.hidden = !on;
  }

  function setGate(text, bad) {
    var el = $("gate-msg");
    if (!el) return;
    el.hidden = !text;
    el.textContent = text || "";
    el.className = bad ? "is-bad" : "";
  }

  function destroyChart(id) {
    if (charts[id]) {
      charts[id].destroy();
      charts[id] = null;
    }
  }

  function showFallback(id, lines) {
    var el = $(id + "-fallback");
    if (!el) return;
    el.hidden = !lines;
    el.textContent = lines || "";
  }

  function chartBoxWidth(id) {
    var canvas = $(id);
    var box = canvas && canvas.parentNode;
    return box ? box.clientWidth : 0;
  }

  function resizeCharts() {
    var ids = Object.keys(charts);
    for (var i = 0; i < ids.length; i++) {
      if (charts[ids[i]] && charts[ids[i]].resize) {
        try { charts[ids[i]].resize(); } catch (e) {}
      }
    }
  }

  /** Defer one frame when the panel was hidden, so Chart.js does not lock in a 0-width canvas. */
  function mountChart(id, config, fallback, attempt) {
    attempt = attempt || 0;
    var canvas = $(id);
    if (!canvas || !root.Chart) {
      destroyChart(id);
      showFallback(id, fallback);
      return;
    }
    if (chartBoxWidth(id) === 0 && attempt < 4 && root.requestAnimationFrame) {
      root.requestAnimationFrame(function () { mountChart(id, config, fallback, attempt + 1); });
      return;
    }
    showFallback(id, "");
    destroyChart(id);
    try {
      charts[id] = new root.Chart(canvas, config);
    } catch (err) {
      destroyChart(id);
      showFallback(id, fallback);
    }
  }

  function axisColor() {
    return "#d5e2fb";
  }

  function baseScales() {
    return {
      x: { ticks: { color: axisColor() }, grid: { color: "rgba(190,214,255,.12)" } },
      y: { beginAtZero: true, ticks: { color: axisColor(), precision: 0 }, grid: { color: "rgba(190,214,255,.12)" } },
    };
  }

  function sumCounts(list) {
    var total = 0;
    for (var i = 0; i < (list || []).length; i++) total += Number(list[i]) || 0;
    return total;
  }

  function pctLabel(value, total, unit) {
    var n = Number(value) || 0;
    var suffix = unit || "次";
    if (!total) return n + " " + suffix;
    var pct = Math.round((n / total) * 1000) / 10;
    return n + " " + suffix + " (" + pct + "%)";
  }

  function renderCommonalityChart(data) {
    if (!data) return;
    var rows = [];
    if (selectedClass === null) {
      if (Array.isArray(data.vocabCommonality) && data.vocabCommonality.length) {
        rows = data.vocabCommonality;
      } else if (api.vocabCommonality) {
        var allFull = (data.students || []).map(function (st) { return st.full || st; });
        rows = api.vocabCommonality(allFull, 12);
      }
    } else if (api.vocabCommonality) {
      var groups = visibleGroups(data);
      var classStudents = [];
      for (var g = 0; g < groups.length; g++) {
        var gs = groups[g].students || [];
        for (var k = 0; k < gs.length; k++) classStudents.push(gs[k].full || gs[k]);
      }
      rows = api.vocabCommonality(classStudents, 12);
    }
    if (rows.length) {
      mountChart("chart-commonality", {
        type: "bar",
        data: {
          labels: rows.map(function (r) { return r.word; }),
          datasets: [
            { label: "仍薄弱", data: rows.map(function (r) { return r.weak; }), backgroundColor: "#c45b7a", borderRadius: 4 },
            { label: "巩固中", data: rows.map(function (r) { return r.learning; }), backgroundColor: "#e6c98a", borderRadius: 4 },
            { label: "已熟练", data: rows.map(function (r) { return r.mastered; }), backgroundColor: "#7ddec8", borderRadius: 4 },
          ],
        },
        options: {
          indexAxis: "y",
          responsive: true,
          maintainAspectRatio: false,
          plugins: {
            legend: { position: "bottom", labels: { color: axisColor(), boxWidth: 12 } },
            tooltip: {
              callbacks: {
                title: function (items) {
                  var idx = items && items[0] ? items[0].dataIndex : -1;
                  var row = rows[idx];
                  if (!row) return "";
                  return row.word + (row.gloss ? "（" + row.gloss + "）" : "") + " · 共 " + row.practiced + " 人已练";
                },
                label: function (ctx) {
                  var row = rows[ctx.dataIndex];
                  var pct = row && row.practiced ? Math.round((Number(ctx.raw) / row.practiced) * 100) : 0;
                  return ctx.dataset.label + "：" + ctx.raw + " 人 (" + pct + "%)";
                },
                afterBody: function (items) {
                  var idx = items && items[0] ? items[0].dataIndex : -1;
                  var row = rows[idx];
                  if (!row || !row.weakNames || !row.weakNames.length) return "";
                  var shown = row.weakNames.slice(0, 6).join("、");
                  return "仍薄弱名单：" + shown + (row.weak > 6 ? " 等" + row.weak + "人" : "");
                },
              },
            },
          },
          scales: {
            x: { stacked: true, beginAtZero: true, ticks: { color: axisColor(), precision: 0 }, grid: { color: "rgba(190,214,255,.12)" } },
            y: { stacked: true, ticks: { color: axisColor() }, grid: { color: "rgba(190,214,255,.12)" } },
          },
        },
      }, rows.map(function (r) {
        return r.word + "（共" + r.practiced + "人：薄弱" + r.weak + " / 巩固中" + r.learning + " / 已熟练" + r.mastered + "）";
      }).join("\n"));
    } else {
      destroyChart("chart-commonality");
      showFallback("chart-commonality", data.detailReady === false ? "正在同步全班共学词分布…" : "暂无多人共学词汇数据");
    }
  }

  function renderCharts(data) {
    if (!data) return;
    renderCommonalityChart(data);
    var masteryTotal = sumCounts(data.mastery.counts);
    mountChart("chart-mastery", {
      type: "bar",
      data: {
        labels: data.mastery.labels,
        datasets: [{ label: "词条", data: data.mastery.counts, backgroundColor: "#8eb7ff", borderRadius: 6 }],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: {
          legend: { display: false },
          tooltip: {
            callbacks: {
              label: function (ctx) { return pctLabel(ctx.raw, masteryTotal, "张"); },
            },
          },
        },
        scales: baseScales(),
      },
    }, data.mastery.labels.map(function (label, i) { return label + "星 " + data.mastery.counts[i]; }).join("\n"));

    mountChart("chart-activity", {
      type: "line",
      data: {
        labels: data.activity.labels,
        datasets: [{
          label: "练习次数",
          data: data.activity.counts,
          borderColor: "#e6c98a",
          backgroundColor: "rgba(230,201,138,.18)",
          fill: true,
          tension: 0.3,
          pointRadius: 3,
        }],
      },
      options: { responsive: true, maintainAspectRatio: false, plugins: { legend: { display: false } }, scales: baseScales() },
    }, data.activity.labels.map(function (label, i) { return label + " " + data.activity.counts[i]; }).join("\n"));

    var modeColors = data.modes.labels.map(function (_, i) { return PALETTE[i % PALETTE.length]; });
    var modeTotal = sumCounts(data.modes.counts);
    if (data.modes.labels.length) {
      mountChart("chart-modes", {
        type: "doughnut",
        data: { labels: data.modes.labels, datasets: [{ data: data.modes.counts, backgroundColor: modeColors, borderWidth: 0 }] },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          cutout: "62%",
          plugins: {
            legend: { position: "bottom", labels: { color: axisColor(), boxWidth: 12 } },
            tooltip: {
              callbacks: {
                label: function (ctx) { return ctx.label + "：" + pctLabel(ctx.raw, modeTotal, "次"); },
              },
            },
          },
        },
      }, data.modes.labels.map(function (label, i) { return label + " " + data.modes.counts[i]; }).join("\n"));
    } else {
      destroyChart("chart-modes");
      showFallback("chart-modes", "还没有答题事件");
    }

    if (data.weak.length) {
      mountChart("chart-weak", {
        type: "bar",
        data: {
          labels: data.weak.map(function (row) { return row.word; }),
          datasets: [{ label: "涉及人数", data: data.weak.map(function (row) { return row.students; }), backgroundColor: "#7ddec8", borderRadius: 6 }],
        },
        options: {
          indexAxis: "y",
          responsive: true,
          maintainAspectRatio: false,
          plugins: {
            legend: { display: false },
            tooltip: {
              callbacks: {
                title: function (items) {
                  var idx = items && items[0] ? items[0].dataIndex : -1;
                  var row = data.weak[idx];
                  if (!row) return "";
                  return row.word + (row.gloss ? "（" + row.gloss + "）" : "");
                },
                label: function (ctx) {
                  var row = data.weak[ctx.dataIndex];
                  if (!row) return String(ctx.raw);
                  return "涉及 " + row.students + " 人 · 累计信号 " + row.score;
                },
              },
            },
          },
          scales: baseScales(),
        },
      }, data.weak.map(function (row) { return row.word + "（" + row.students + "人 · 信号" + row.score + "）"; }).join("\n"));
    } else {
      destroyChart("chart-weak");
      showFallback("chart-weak", "还没有当前薄弱词");
    }

    var fsrsFresh = Array.isArray(data.fsrsFreshness) && data.fsrsFreshness.length === 3 ? data.fsrsFreshness : [0, 0, 0];
    var fsrsFreshTotal = sumCounts(fsrsFresh);
    var fsrsFreshLabels = ["短期(<7天)", "中期(7-30天)", "长期(30天+)"];
    if (fsrsFreshTotal > 0) {
      mountChart("chart-fsrs-freshness", {
        type: "bar",
        data: {
          labels: fsrsFreshLabels,
          datasets: [{
            label: "词卡数",
            data: fsrsFresh,
            backgroundColor: ["#c9842e", "#8eb7ff", "#7ddec8"],
            borderRadius: 6,
          }],
        },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          plugins: {
            legend: { display: false },
            tooltip: {
              callbacks: {
                label: function (ctx) { return pctLabel(ctx.raw, fsrsFreshTotal, "张"); },
              },
            },
          },
          scales: baseScales(),
        },
      }, fsrsFreshLabels.map(function (label, i) { return label + " " + fsrsFresh[i]; }).join("\n"));
    } else {
      destroyChart("chart-fsrs-freshness");
      showFallback("chart-fsrs-freshness", data.detailReady === false ? "正在同步词卡保鲜度…" : "暂无已练词卡");
    }

    var duration = data.duration || { labels: [], counts: [] };
    mountChart("chart-duration", {
      type: "line",
      data: {
        labels: duration.labels,
        datasets: [{
          label: "学习分钟",
          data: duration.counts,
          borderColor: "#7ddec8",
          backgroundColor: "rgba(125,222,200,.18)",
          fill: true,
          tension: 0.3,
          pointRadius: 3,
        }],
      },
      options: { responsive: true, maintainAspectRatio: false, plugins: { legend: { display: false } }, scales: baseScales() },
    }, (duration.labels || []).map(function (label, i) { return label + " " + duration.counts[i] + "分钟"; }).join("\n"));

    var forget = data.forget || { labels: [], counts: [] };
    var forgetTotal = sumCounts(forget.counts);
    mountChart("chart-forget", {
      type: "bar",
      data: {
        labels: forget.labels,
        datasets: [{
          label: "词条",
          data: forget.counts,
          backgroundColor: ["#c9842e", "#c45b7a", "#8eb7ff", "#7ddec8"],
          borderRadius: 6,
        }],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: {
          legend: { display: false },
          tooltip: {
            callbacks: {
              label: function (ctx) { return pctLabel(ctx.raw, forgetTotal, "张"); },
            },
          },
        },
        scales: baseScales(),
      },
    }, (forget.labels || []).map(function (label, i) { return label + " " + forget.counts[i]; }).join("\n"));
  }

  function renderKpis(data) {
    $("kpi-students").textContent = String(data.kpis.students);
    $("kpi-active").textContent = String(data.kpis.active7);
    var retEl = $("kpi-fsrs-retention");
    if (retEl) {
      var rate = data.fsrsRetention && data.fsrsRetention.rate != null ? data.fsrsRetention.rate : null;
      retEl.textContent = rate == null ? "—" : rate + "%";
    }
    var longEl = $("kpi-fsrs-long");
    if (longEl) {
      var fresh = Array.isArray(data.fsrsFreshness) ? data.fsrsFreshness : null;
      longEl.textContent = fresh && sumCounts(fresh) > 0 ? String(fresh[2]) : "—";
    }
    $("kpi-mastery").textContent = data.kpis.mastery == null ? "—" : String(data.kpis.mastery);
    $("kpi-weak").textContent = String(data.kpis.weak);
  }

  function optionValueForClass(key) {
    return key ? key : "__none__";
  }

  function classKeyFromOption(value) {
    if (!value || value === "*") return null;
    if (value === "__none__") return "";
    return value;
  }

  function visibleGroups(data) {
    var groups = (data && data.groups) || api.groupStudents((data && data.students) || []);
    if (selectedClass === null) return groups;
    var picked = [];
    for (var i = 0; i < groups.length; i++) {
      if (groups[i].key === selectedClass) picked.push(groups[i]);
    }
    return picked;
  }

  function renderClassSelect(data) {
    var sel = $("board-class");
    if (!sel) return;
    var groups = (data && data.groups) || [];
    var html = '<option value="*">全部班级</option>';
    var alive = selectedClass === null;
    for (var i = 0; i < groups.length; i++) {
      var group = groups[i];
      if (group.key === selectedClass) alive = true;
      html += '<option value="' + esc(optionValueForClass(group.key)) + '">' +
        esc(group.label) + "（" + group.students.length + "）</option>";
    }
    if (!alive) selectedClass = null;
    sel.innerHTML = html;
    sel.value = selectedClass === null ? "*" : optionValueForClass(selectedClass);
  }

  function practiceTodayText(st) {
    var n = st && st.practiceToday;
    if (!Number.isSafeInteger(n) || n < 0) n = 0;
    return n.toLocaleString("zh-CN");
  }

  function alertBadgesHtml(st) {
    var tags = [];
    if (st && st.forget && st.forget.overdue > 30) {
      tags.push('<span class="alert-pill is-danger">逾期&gt;30</span>');
    }
    var rate = st && st.fsrsRetention ? st.fsrsRetention.rate : null;
    if (rate != null && rate < 75) {
      tags.push('<span class="alert-pill is-warn">记住率' + esc(rate) + '%</span>');
    }
    if (st && !st.active7) {
      tags.push('<span class="alert-pill is-idle">断签</span>');
    }
    return tags.length ? tags.join("") : '<span class="alert-pill is-ok">正常</span>';
  }

  function studentRows(list) {
    return list.map(function (st) {
      return "<tr data-id=\"" + esc(st.id) + "\"" + (st.id === selectedId ? " class=\"is-on\"" : "") + ">" +
        "<td>" + esc(st.email) + "</td>" +
        "<td>" + esc(st.name || "—") + "</td>" +
        "<td>" + esc(st.trackLabel) + "</td>" +
        "<td>" + st.touched + "</td>" +
        "<td>" + (st.practiceTotal == null ? "—" : st.practiceTotal.toLocaleString("zh-CN")) + "</td>" +
        "<td>" + practiceTodayText(st) + "</td>" +
        "<td>" + api.rosterAccuracyText(st) + "</td>" +
        "<td>" + api.reviewDueCount(st.forget) + "</td>" +
        "<td>" + st.weakCount + "</td>" +
        "<td>" + (st.active7 ? "活跃" : "—") + "</td>" +
        "<td>" + esc(st.updatedAt || "—") + "</td>" +
        "<td>" + alertBadgesHtml(st) + "</td></tr>";
    }).join("");
  }

  function renderTable(data) {
    var body = $("student-body");
    if (!body) return;
    var groups = visibleGroups(data);
    if (!groups.length) {
      body.innerHTML = "<tr class=\"class-row\"><td colspan=\"12\">这个班级还没有学员。</td></tr>";
      return;
    }
    body.innerHTML = groups.map(function (group) {
      var note = group.key ? "" : " · 学生可在学习首页改班级名";
      return "<tr class=\"class-row\"><td colspan=\"12\"><strong>" + esc(group.label) + "</strong> · " +
        group.students.length + " 人" + esc(note) +
        "<button type=\"button\" class=\"ghost\" data-export-class=\"" + esc(optionValueForClass(group.key)) + "\">下载该班学情</button></td></tr>" +
        studentRows(group.students);
    }).join("");
  }

  function abilityLegend(st) {
    var el = $("ability-legend");
    if (!el) return;
    var axes = (st && st.abilities) || [];
    el.innerHTML = axes.map(function (axis) {
      var thin = axis.score == null;
      var text = thin ? "样本不足" : axis.score + "分";
      return "<span" + (thin ? " class=\"is-thin\"" : "") + ">" + esc(axis.label) + " " + text + "</span>";
    }).join("");
  }

  function renderRadar(st, spec) {
    var axes = (st && st.abilities) || [];
    spec = spec || { data: [], thin: [], labels: [] };
    var fallback = axes.map(function (axis) {
      return axis.label + " " + (axis.score == null ? "样本不足" : axis.score);
    }).join("\n");
    var allThin = spec.thin.length > 0;
    for (var t = 0; t < spec.thin.length; t++) if (!spec.thin[t]) allThin = false;
    mountChart(spec.id || "chart-radar", {
      type: "radar",
      data: {
        labels: spec.labels,
        datasets: [{
          label: "学情",
          data: spec.data,
          borderColor: "#8eb7ff",
          backgroundColor: "rgba(142,183,255,.22)",
          pointBackgroundColor: "#e6c98a",
          pointRadius: 4,
          spanGaps: false,
        }],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: {
          legend: { display: false },
          tooltip: {
            callbacks: {
              label: function (ctx) {
                var axis = axes[ctx.dataIndex];
                if (!axis) return "样本不足";
                var n = Number(axis.n) || 0;
                if (axis.score == null) {
                  return "样本不足（当前 " + n + "/" + api.MIN_SAMPLE + " 次）";
                }
                var basisNames = {
                  events: "答题事件",
                  practice: "累计练习",
                  typed: "手动拼写",
                  cards: "词条卡",
                  "learned+retention": "已学会+跨天复习",
                  "learned+review-events": "已学会+复习事件",
                  "learned+solid": "已学会+已巩固",
                  learned: "已学会占比",
                  retention: "跨天复习",
                  "review-events": "复习事件",
                  solid: "已巩固占比",
                };
                var basis = basisNames[axis.basis] || axis.basis || "累计记录";
                return axis.score + "分（" + basis + " · 样本 " + n + "）";
              },
            },
          },
        },
        scales: {
          r: {
            min: 0,
            max: 100,
            ticks: { display: false, stepSize: 25 },
            grid: { color: allThin ? "rgba(139,147,167,.35)" : "rgba(190,214,255,.2)" },
            angleLines: { color: allThin ? "rgba(139,147,167,.9)" : "rgba(190,214,255,.28)", lineWidth: allThin ? 2 : 1 },
            pointLabels: {
              color: function (ctx) {
                var i = ctx && ctx.index != null ? ctx.index : 0;
                return spec.thin[i] ? "#8b93a7" : "#d5e2fb";
              },
              font: { size: 13 },
            },
          },
        },
      },
    }, fallback);
  }

  var personalEmptyPlugin = {
    id: "personalEmpty",
    afterDraw: function (chart) {
      var msg = chart.options && chart.options.plugins && chart.options.plugins.personalEmpty;
      if (!msg) return;
      var area = chart.chartArea || { left: 0, right: chart.width, top: 0, bottom: chart.height };
      var ctx = chart.ctx;
      ctx.save();
      ctx.fillStyle = "#d5e2fb";
      ctx.font = "13px sans-serif";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(msg, (area.left + area.right) / 2, (area.top + area.bottom) / 2);
      ctx.restore();
    },
  };

  function statChip(label, value) {
    return "<span><b>" + esc(value) + "</b>" + esc(label) + "</span>";
  }

  function clearStudentCharts() {
    destroyChart("chart-student");
    destroyChart("chart-radar");
    destroyChart("chart-student-mastery");
    destroyChart("chart-student-modes");
    destroyChart("chart-student-accuracy");
    destroyChart("chart-student-duration");
    destroyChart("chart-student-forget");
    destroyChart("chart-student-fsrs-freshness");
  }

  function renderDetail(st) {
    if (st && st.full && !st.detailReady) st = st.full;
    if (document.body) document.body.classList.toggle("student-open", !!st);
    show("detail", !!st);
    if (st && st.detailPending) {
      clearStudentCharts();
      $("detail-title").textContent = (st.name ? st.name + " · " : "") + (st.email || "学员");
      var waiting = $("detail-summary");
      if (waiting) waiting.textContent = "这名学员的明细还在读取。班级概览已经可以看，读完后这里会补上个人曲线和词表。";
      var waitingNotes = $("detail-data-notes");
      if (waitingNotes) waitingNotes.textContent = "";
      var waitingStats = $("detail-stats");
      if (waitingStats) waitingStats.innerHTML = "";
      var waitingProgress = $("detail-progress");
      if (waitingProgress) waitingProgress.textContent = "";
      var waitingLegend = $("ability-legend");
      if (waitingLegend) waitingLegend.innerHTML = "";
      var waitingLists = $("student-inventory");
      if (waitingLists) waitingLists.innerHTML = "";
      var waitingLine = $("student-timeline");
      if (waitingLine) waitingLine.innerHTML = "";
      return;
    }
    if (!st) {
      clearStudentCharts();
      var legend = $("ability-legend");
      if (legend) legend.innerHTML = "";
      var cleared = $("detail-stats");
      if (cleared) cleared.innerHTML = "";
      var clearedLists = $("student-inventory");
      if (clearedLists) clearedLists.innerHTML = "";
      if (root.requestAnimationFrame) root.requestAnimationFrame(resizeCharts);
      return;
    }
    var specs = api.studentChartSpecs(st);
    $("detail-title").textContent = (st.name ? st.name + " · " : "") + st.email;
    var summary = $("detail-summary");
    if (summary) summary.textContent = st.summary || "";
    var fsrsRet = st.fsrsRetention || { hits: 0, total: 0, rate: null };
    var pBanner = $("detail-fsrs-personal");
    if (pBanner && api.fsrsPersonalStatus) {
      var fp = api.fsrsPersonalStatus(st.id, fsrsRet);
      pBanner.hidden = false;
      pBanner.className = "fsrs-banner" + (fp.unlocked ? " unlocked" : "");
      pBanner.innerHTML = fp.unlocked
        ? '<div class="fsrs-banner-head"><strong>✅ 已启用个人专属 19 维遗忘曲线</strong><span class="fsrs-tag ok">私人定制已激活</span></div>' +
          '<div class="fsrs-bar-track"><div class="fsrs-bar-fill ok" style="width:100%"></div></div>' +
          '<p>已基于本人 <strong>' + fp.count + ' 次</strong>跨天复习定制个人参数（满 ' + fp.threshold + ' 次自动解锁），后续持续校准。</p>'
        : '<div class="fsrs-banner-head"><strong>⏳ 个人专属记忆曲线建模进度：' + fp.count + ' / ' + fp.threshold + '</strong><span class="fsrs-tag">FSRS-5 通用曲线运行中</span></div>' +
          '<div class="fsrs-bar-track"><div class="fsrs-bar-fill" style="width:' + fp.pct + '%"></div></div>' +
          '<p>再累积 <strong>' + Math.max(0, fp.threshold - fp.count) + ' 次</strong>跨天复习即可自动解锁个人专属 19 维遗忘曲线。</p>';
    }
    var rBanner = $("detail-fsrs-retention");
    if (rBanner) {
      rBanner.hidden = false;
      rBanner.className = "fsrs-banner" + (fsrsRet.rate != null && fsrsRet.rate >= 85 ? " unlocked" : "");
      if (fsrsRet.rate != null) {
        var fillCls = fsrsRet.rate >= 85 ? " ok" : (fsrsRet.rate < 75 ? " warn" : "");
        rBanner.innerHTML =
          '<div class="fsrs-banner-head"><span>跨天复测记住率：<strong>' + fsrsRet.rate + '%</strong>（共 ' + fsrsRet.total + ' 次）</span><span class="fsrs-tag">FSRS-5 目标线：90%</span></div>' +
          '<div class="fsrs-bar-track"><div class="fsrs-bar-fill' + fillCls + '" style="width:' + Math.min(100, Math.max(0, fsrsRet.rate)) + '%"></div><div class="fsrs-target-mark" title="目标 90%"></div></div>' +
          '<p>' + (fsrsRet.rate >= 85 ? '复习时机精准卡在快忘未忘区间，效率高。' : '系统已识别偏易遗忘词条，会自动缩短复习间隔以逼近 90% 留存目标。') + '</p>';
      } else {
        rBanner.innerHTML =
          '<div class="fsrs-banner-head"><span>跨天复测记住率：<strong>积累中</strong>（' + fsrsRet.total + ' / ' + api.MIN_SAMPLE + ' 次）</span><span class="fsrs-tag">FSRS-5 目标线：90%</span></div>' +
          '<p>满 ' + api.MIN_SAMPLE + ' 次跨天复习后自动显示实测记住率。</p>';
      }
    }
    var stats = $("detail-stats");
    if (stats) {
      stats.innerHTML = [
        statChip("词库", st.trackLabel || "—"),
        statChip("已练卡片", st.touched),
        statChip("总练习量", st.practiceTotal == null ? "—" : st.practiceTotal.toLocaleString("zh-CN") + " 次"),
        statChip("今日练习量", practiceTodayText(st) + " 次"),
        statChip("累计正确率", api.rosterAccuracyText(st)),
        statChip("进度指数", st.mastery == null ? "—" : st.mastery),
        statChip("待复习数量", api.reviewDueCount(st.forget)),
        statChip("近7日分钟", st.minutes7 == null ? "—" : st.minutes7),
        statChip("薄弱词", st.weakCount),
      ].join("");
    }
    var notes = $("detail-data-notes");
    if (notes) notes.textContent = api.reportDataNotes(st);
    abilityLegend(st);
    $("detail-progress").textContent =
      (st.cls ? "班级 " + st.cls + " · " : "") +
      "积分 " + st.points +
      " · 连续打卡 " + st.streak +
      " · 最佳 " + st.bestStreak +
      " · 错词本 " + st.bookActive +
      " · 近7日练习事件 " + st.practice7 +
      " · 待复习数量 " + api.reviewDueCount(st.forget) +
      (st.forget ? " · 今日到期 " + st.forget.due + " · 学习中 " + st.forget.learning + " · 已巩固 " + st.forget.solid : "");
    var lineHint = $("detail-line-hint");
    if (lineHint) {
      lineHint.textContent = specs.activity.eventData
        ? "实线是存档 daily 的答题次数（答对 + 答错 + 不会）。虚线是练习事件。两套数字不相加。"
        : (st.lineSource === "daily"
          ? "折线是存档 daily 的答题次数（答对 + 答错 + 不会）。"
          : "这份存档近 7 日没有 daily 答题，折线改用该学员的练习事件。");
    }
    var sfSpec = specs.fsrsFreshness || { id: "chart-student-fsrs-freshness", labels: ["短期(<7天)", "中期(7-30天)", "长期(30天+)"], data: [0, 0, 0] };
    var sfTotal = sumCounts(sfSpec.data);
    var sfHint = $("detail-fsrs-fresh-hint");
    if (sfHint) {
      sfHint.textContent = sfSpec.data[2] > 0
        ? "已有 " + sfSpec.data[2] + " 个词记忆保鲜期拉长到 30 天以上，系统自动减少熟词重复刷词。"
        : (sfSpec.data[1] > 0 ? "已有 " + sfSpec.data[1] + " 个词进入 7–30 天中期牢记区。" : "按 FSRS-5 跨天复习后，熟词保鲜期会自动拉长。");
    }
    mountChart(sfSpec.id, {
      type: "bar",
      data: {
        labels: sfSpec.labels,
        datasets: [{ label: "词卡数", data: sfSpec.data, backgroundColor: ["#c9842e", "#8eb7ff", "#7ddec8"], borderRadius: 6 }],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: {
          legend: { display: false },
          tooltip: {
            callbacks: {
              label: function (ctx) { return pctLabel(ctx.raw, sfTotal, "张"); },
            },
          },
        },
        scales: baseScales(),
      },
    }, sfSpec.labels.map(function (label, i) { return label + " " + sfSpec.data[i]; }).join("\n"));
    renderRadar(st, specs.radar);
    if (!specs.mastery.empty) {
      var studentMasteryTotal = sumCounts(specs.mastery.data);
      mountChart(specs.mastery.id, {
        type: "bar",
        data: {
          labels: specs.mastery.labels,
          datasets: [{ label: "词条", data: specs.mastery.data, backgroundColor: "#7ddec8", borderRadius: 6 }],
        },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          plugins: {
            legend: { display: false },
            tooltip: {
              callbacks: {
                label: function (ctx) { return pctLabel(ctx.raw, studentMasteryTotal, "张"); },
              },
            },
          },
          scales: baseScales(),
        },
      }, specs.mastery.labels.map(function (label, i) { return label + "星 " + specs.mastery.data[i]; }).join("\n"));
    } else {
      destroyChart(specs.mastery.id);
      showFallback(specs.mastery.id, "还没有已接触的词");
    }
    var activitySets = [{
      label: st.lineSource === "daily" ? "答题" : "练习",
      data: specs.activity.data,
      borderColor: "#8eb7ff",
      backgroundColor: "rgba(142,183,255,.18)",
      fill: !specs.activity.eventData,
      tension: 0.3,
      pointRadius: 3,
    }];
    if (specs.activity.eventData) {
      activitySets.push({
        label: "练习事件",
        data: specs.activity.eventData,
        borderColor: "#e6c98a",
        backgroundColor: "transparent",
        fill: false,
        borderDash: [5, 4],
        tension: 0.3,
        pointRadius: 3,
      });
    }
    mountChart(specs.activity.id, {
      type: "line",
      data: { labels: specs.activity.labels, datasets: activitySets },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: { legend: { display: !!specs.activity.eventData, labels: { color: axisColor(), boxWidth: 12 } } },
        scales: baseScales(),
      },
    }, specs.activity.labels.map(function (label, i) { return label + " " + specs.activity.data[i]; }).join("\n"));
    mountChart(specs.duration.id, {
      type: "line",
      data: {
        labels: specs.duration.labels,
        datasets: [{
          label: "学习分钟",
          data: specs.duration.data,
          borderColor: "#7ddec8",
          backgroundColor: "rgba(125,222,200,.16)",
          fill: true,
          tension: 0.3,
          pointRadius: 3,
        }],
      },
      options: { responsive: true, maintainAspectRatio: false, plugins: { legend: { display: false } }, scales: baseScales() },
    }, specs.duration.labels.map(function (label, i) { return label + " " + specs.duration.data[i] + "分钟"; }).join("\n"));
    var studentForgetTotal = sumCounts(specs.forget.data);
    mountChart(specs.forget.id, {
      type: "bar",
      data: {
        labels: specs.forget.labels,
        datasets: [{
          label: "词条",
          data: specs.forget.data,
          backgroundColor: ["#c9842e", "#c45b7a", "#8eb7ff", "#7ddec8"],
          borderRadius: 6,
        }],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: {
          legend: { display: false },
          tooltip: {
            callbacks: {
              label: function (ctx) { return pctLabel(ctx.raw, studentForgetTotal, "张"); },
              afterBody: function () {
                return specs.forget.lapsed > 0 ? "曾遗忘重学词卡：" + specs.forget.lapsed + " 张" : "";
              },
            },
          },
        },
        scales: baseScales(),
      },
    }, specs.forget.labels.map(function (label, i) { return label + " " + specs.forget.data[i]; }).join("\n"));
    var modesHint = $("detail-modes-hint");
    if (modesHint) {
      modesHint.textContent = st.modes && st.modes.basis === "practice"
        ? "事件里没有题型，这张图用存档里的练习次数。到期信号不计入，也不和事件相加。"
        : "只统计该学员的答题。到期信号不计入。没有答题就不编造占比。";
    }
    var modeColors = specs.modes.labels.map(function (_, i) { return PALETTE[i % PALETTE.length]; });
    var modeNote = specs.modes.empty ? "暂无答题，不编造占比" : "";
    var studentModeTotal = sumCounts(specs.modes.data);
    mountChart(specs.modes.id, {
      type: "doughnut",
      data: {
        labels: specs.modes.labels,
        datasets: [{ data: specs.modes.data, backgroundColor: modeColors, borderWidth: 0 }],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        cutout: "62%",
        plugins: {
          legend: { display: !specs.modes.empty, position: "bottom", labels: { color: axisColor(), boxWidth: 12 } },
          personalEmpty: modeNote,
          tooltip: {
            callbacks: {
              label: function (ctx) { return ctx.label + "：" + pctLabel(ctx.raw, studentModeTotal, "次"); },
            },
          },
        },
      },
      plugins: [personalEmptyPlugin],
    }, specs.modes.labels.length
      ? specs.modes.labels.map(function (label, i) { return label + " " + specs.modes.data[i]; }).join("\n")
      : modeNote);
    var accuracyHint = $("detail-accuracy-hint");
    if (accuracyHint && specs.accuracy.empty) {
      accuracyHint.textContent = "近 7 日没有一天达到 " + api.MIN_SAMPLE + " 次答题。坐标还在，缺口不是 0 分。";
    }
    var accuracyNs = specs.accuracy.ns || [];
    mountChart(specs.accuracy.id, {
      type: "line",
      data: {
        labels: specs.accuracy.labels,
        datasets: [{
          label: "正确率",
          data: specs.accuracy.data,
          borderColor: "#e6c98a",
          backgroundColor: "rgba(230,201,138,.16)",
          fill: false,
          tension: 0.25,
          spanGaps: false,
          pointRadius: function (ctx) { return ctx.raw == null ? 0 : 4; },
        }],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: {
          legend: { display: false },
          personalEmpty: specs.accuracy.empty ? "样本不足，不画成 0" : "",
          tooltip: {
            callbacks: {
              label: function (ctx) {
                var n = Number(accuracyNs[ctx.dataIndex]) || 0;
                if (ctx.raw == null) {
                  return n > 0
                    ? "样本不足（当天仅 " + n + " 次，需至少 " + api.MIN_SAMPLE + " 次）"
                    : "样本不足";
                }
                return ctx.raw + "%（当天样本 " + n + " 次）";
              },
            },
          },
        },
        scales: {
          x: { ticks: { color: axisColor() }, grid: { color: "rgba(190,214,255,.12)" } },
          y: {
            min: 0,
            max: 100,
            ticks: {
              color: axisColor(),
              stepSize: 25,
              callback: function (v) { return v + "%"; },
            },
            grid: { color: "rgba(190,214,255,.12)" },
          },
        },
      },
      plugins: [personalEmptyPlugin],
    }, specs.accuracy.labels.map(function (label, i) {
      var score = specs.accuracy.data[i];
      return label + " " + (score == null ? "样本不足" : score);
    }).join("\n"));
    var inventoryHost = $("student-inventory");
    if (inventoryHost) {
      inventoryHost.innerHTML = api.inventoryListsHtml(st.inventory || {
        practiced: [],
        learned: [],
        weak: st.weak || [],
      }, { parent: true });
    }
    $("student-timeline").innerHTML = st.timeline.length
      ? st.timeline.map(function (row) {
        return "<li>" + esc(row.at) + " · " + esc(row.label) + (row.word ? " · " + esc(row.word) : "") + "</li>";
      }).join("")
      : "<li>还没有学习事件</li>";
  }

  function statusLine(data) {
    if (!data) return "";
    if (data.detailReady) {
      return "已核对 " + data.kpis.students + " 个账号 · 隔离与数量校验通过 · 每20秒自动更新 · 数据读取 " + data.dataReadAt;
    }
    return "已核对 " + data.kpis.students + " 个账号 · 班级概览已显示 · 每20秒自动更新 · 数据读取 " + data.dataReadAt;
  }

  function resetDetailCache() {
    detailEpoch++;
    fullToken++;
    fullRunning = false;
    fullBoard = null;
    fullBoardAt = 0;
    detailById = null;
    downloadQueued = false;
    downloadKey = null;
  }

  function paint(data) {
    if (data && data.detailReady) {
      fullBoard = data;
      fullBoardAt = Date.now();
      detailById = Object.create(null);
      var owned = data.students || [];
      for (var n = 0; n < owned.length; n++) detailById[owned[n].id] = owned[n];
    } else if (data && detailById) {
      var list = data.students || [];
      var freshAgg = [0, 0, 0];
      var hitsAgg = 0;
      var missesAgg = 0;
      for (var j = 0; j < list.length; j++) {
        if (detailById[list[j].id]) {
          list[j].full = detailById[list[j].id];
          api.fillLifetimeAccuracy(list[j], list[j].full);
          if (!list[j].fsrsRetention && list[j].full.fsrsRetention) list[j].fsrsRetention = list[j].full.fsrsRetention;
          if (!list[j].fsrsFreshness && list[j].full.fsrsFreshness) list[j].fsrsFreshness = list[j].full.fsrsFreshness;
        }
        var rf = list[j].fsrsFreshness || [0, 0, 0];
        freshAgg[0] += Number(rf[0]) || 0;
        freshAgg[1] += Number(rf[1]) || 0;
        freshAgg[2] += Number(rf[2]) || 0;
        var rr = list[j].fsrsRetention || {};
        hitsAgg += Number(rr.hits) || 0;
        missesAgg += Number(rr.misses) || 0;
      }
      if (sumCounts(freshAgg) > 0) {
        data.fsrsFreshness = freshAgg;
      }
      var rtAgg = hitsAgg + missesAgg;
      if (rtAgg >= api.MIN_SAMPLE) {
        var rateAgg = Math.round((hitsAgg / rtAgg) * 100);
        data.fsrsRetention = { hits: hitsAgg, misses: missesAgg, total: rtAgg, rate: rateAgg };
      }
      if ((!data.vocabCommonality || !data.vocabCommonality.length) && api.vocabCommonality) {
        var fullList = [];
        for (var m = 0; m < list.length; m++) {
          if (list[m].full) fullList.push(list[m].full);
        }
        if (fullList.length) data.vocabCommonality = api.vocabCommonality(fullList, 12);
      }
    }
    board = data;
    renderClassSelect(data);
    renderKpis(data);
    show("empty-state", data.empty);
    show("chart-grid", !data.empty);
    renderCharts(data);
    renderTable(data);
    var current = null;
    for (var i = 0; i < data.students.length; i++) {
      if (data.students[i].id === selectedId) current = data.students[i];
    }
    if (!current) selectedId = "";
    renderDetail(current);
  }

  async function loadClass(client, user) {
    if (!api.isTeacher(user)) throw deniedError();
    try {
      var first = await readOverview(client);
      if (first.kind === "full") {
        var ready = api.fromSnapshot(first.payload);
        ready.detailReady = true;
        ready.note = "";
        return ready;
      }
      var overview = api.fromOverview(first.payload);
      overview.detailReady = false;
      overview.note = "";
      return overview;
    } catch (err) {
      if (isNotTeacherError(err) || !isMissingOverviewError(err)) throw err;
    }
    var payload = await readClassPayload(client);
    var data = api.fromSnapshot(payload);
    data.detailReady = true;
    data.note = "";
    return data;
  }

  function humanAuthError(err) {
    var text = (err && err.message) || String(err || "");
    if (/invalid login credentials/i.test(text)) return "邮箱或密码不正确。";
    if (/email not confirmed/i.test(text)) return "邮箱还没确认。请先点邮件里的链接，再回到这个页面登录。";
    if (/invalid email/i.test(text)) return "邮箱格式不对。";
    if (/rate limit|too many/i.test(text)) return "尝试太频繁，请稍后再试。";
    return text || "登录失败。";
  }

  function clientOrNull() {
    var cloud = root.QuizMarioCloudClient;
    if (!cloud || !cloud.isConfigured() || !cloud.client()) return null;
    return cloud.client();
  }

  async function currentUser(client) {
    var sessionRes = await client.auth.getSession();
    var session = sessionRes && sessionRes.data && sessionRes.data.session;
    var user = session && session.user;
    if (!user) return null;
    if (api.isTeacher(user)) return user;
    try {
      var refreshed = await client.auth.refreshSession();
      var next = refreshed && refreshed.data && refreshed.data.session && refreshed.data.session.user;
      if (next) return next;
    } catch (e) {}
    return user;
  }

  function clearPrivateDisplay() {
    resetDetailCache();
    board = null; selectedId = '';
    Object.keys(charts).forEach(destroyChart);
    ['student-body','detail-summary','detail-data-notes','detail-title','detail-progress','detail-stats','student-inventory','student-timeline'].forEach(function(id){var el=$(id);if(el){el.innerHTML='';el.textContent='';}});
    ['kpi-students','kpi-active','kpi-fsrs-retention','kpi-fsrs-long','kpi-mastery','kpi-weak'].forEach(function(id){var el=$(id);if(el)el.textContent='—';});
    ['detail-fsrs-personal','detail-fsrs-retention'].forEach(function(id){var el=$(id);if(el){el.hidden=true;el.innerHTML='';}});
  }
  function showLogin() {
    stopAutoRefresh();clearPrivateDisplay();
    show("gate", true);
    show("board", false);
    show("login-form", true);
    show("btn-logout-gate", false);
    setGate("", false);
  }

  function showDenied() {
    stopAutoRefresh();clearPrivateDisplay();
    show("gate", true);
    show("board", false);
    show("login-form", false);
    show("btn-logout-gate", true);
    setGate(api.DENIED_MESSAGE, true);
  }

  function showBoard(user) {
    show("gate", false);
    show("board", true);
    var who = $("who");
    if (who) who.textContent = maskEmail(user && user.email) ;
  }

  function stopAutoRefresh() {
    if (autoTimer) clearTimeout(autoTimer);
    autoTimer = null; autoUser = null;
  }
  function scheduleAutoRefresh() {
    if (autoTimer) clearTimeout(autoTimer);
    if (!autoUser) return;
    autoTimer = setTimeout(function () { autoTimer = null; automaticRefresh(); }, Math.min(60000, AUTO_REFRESH_MS * Math.pow(2,autoFailures)));
  }
  async function automaticRefresh() {
    if (!autoUser) return;
    if (document.visibilityState === 'hidden' || (root.navigator && root.navigator.onLine === false)) { scheduleAutoRefresh(); return; }
    var client = clientOrNull();
    if (!client) return;
    try {
      var user = await currentUser(client);
      if (!user) { loadEpoch++; board = null; showLogin(); return; }
      await openBoard(client,user);
    } catch (_) { autoFailures++; scheduleAutoRefresh(); }
  }
  async function readCloudFsrsCounts(client) {
    if (!client || typeof client.from !== "function" || !api.setCloudFsrsCounts) return;
    try {
      var query = client.from("user_fsrs_params").select("user_id, cross_day_review_count");
      var res = await (syncCore ? syncCore.request(query, 5000) : query);
      if (!res || res.error || !Array.isArray(res.data)) return;
      var map = Object.create(null);
      for (var i = 0; i < res.data.length; i++) {
        var r = res.data[i];
        if (r && r.user_id && r.cross_day_review_count != null) {
          map[r.user_id] = Number(r.cross_day_review_count) || 0;
        }
      }
      api.setCloudFsrsCounts(map);
    } catch (_) {}
  }

  async function ensureFull(client, epoch, force) {
    if (!client) return;
    if (fullRunning && !force) return;
    if (!force && fullBoard && fullBoard.detailReady && Date.now() - fullBoardAt < 45000) return;
    var token = ++fullToken;
    fullRunning = true;
    try {
      await readCloudFsrsCounts(client);
      var payload = await readClassPayload(client, { timeout: 90000, delays: [0] });
      if (token !== fullToken || epoch !== detailEpoch) return;
      var data = api.fromSnapshot(payload);
      data.detailReady = true;
      data.note = "";
      paint(data);
      var status = $("cloud-status");
      if (status) status.textContent = statusLine(data);
      if (downloadQueued) {
        var key = downloadKey;
        downloadQueued = false;
        downloadKey = null;
        downloadClass(key);
      }
    } catch (err) {
      if (token !== fullToken || epoch !== detailEpoch) return;
      if (isNotTeacherError(err)) {
        showDenied();
        return;
      }
      var el = $("cloud-status");
      if (el && board && !fullBoard) {
        var extra = "学员明细稍后自动补全。";
        if (el.textContent.indexOf(extra) === -1) el.textContent = el.textContent + " · " + extra;
      }
    } finally {
      if (token === fullToken) fullRunning = false;
    }
  }

  async function openBoard(client, user, opts) {
    opts = opts || {};
    if (loadInProgress) return;
    var epoch = ++loadEpoch;
    if (opts.fresh) detailEpoch++;
    if (!api.isTeacher(user)) {
      showDenied();
      return;
    }
    autoUser = user; loadInProgress = true;
    if (autoTimer) { clearTimeout(autoTimer); autoTimer = null; }
    showBoard(user);
    $("cloud-status").textContent = "正在读取云端进度…";
    try {
      var data = await loadClass(client, user);
      if (epoch !== loadEpoch) return;
      if (data.detailReady) await readCloudFsrsCounts(client);
      autoFailures = 0;
      paint(data);
      $("cloud-status").textContent = data.note || statusLine(data);
      if (!data.detailReady) ensureFull(client, detailEpoch, !!opts.fresh);
    } catch (err) {
      if (epoch !== loadEpoch) return;
      if (err && err.code === "not_teacher") {
        showDenied();
        return;
      }
      $("cloud-status").textContent = boardLoadMessage(err) + (board && board.dataReadAt ? " 当前仍为上次读取的数据：" + board.dataReadAt : "");
      autoFailures++;
    } finally {
      if (epoch === loadEpoch) { loadInProgress = false; scheduleAutoRefresh(); }
    }
  }

  async function boot() {
    var client = clientOrNull();
    if (!client) {
      showLogin();
      setGate("还不能登录：请确认本目录 config.js 已填写 SUPABASE_URL 和 SUPABASE_ANON_KEY。页面不会使用 service 密钥。", true);
      return;
    }
    var user = await currentUser(client);
    if (!user) showLogin();
    else await openBoard(client, user);
  }

  var login = $("login-form");
  if (login) {
    login.addEventListener("submit", function (ev) {
      ev.preventDefault();
      var client = clientOrNull();
      if (!client) return;
      var email = $("email").value.trim();
      var password = $("password").value;
      setGate("正在登录…", false);
      client.auth.signInWithPassword({ email: email, password: password }).then(function (res) {
        if (res.error) throw res.error;
        return currentUser(client);
      }).then(function (user) {
        return openBoard(client, user);
      }).catch(function (err) {
        setGate(humanAuthError(err), true);
      });
    });
  }

  async function logout() {
    loadEpoch++;
    loadInProgress = false; board = null; stopAutoRefresh();
    var client = clientOrNull();
    if (client) {
      try { await client.auth.signOut(); } catch (e) {}
    }
    selectedId = "";
    selectedClass = null;
    board = null;
    showLogin();
  }

  function downloadClass(key) {
    var status = $("cloud-status");
    if (!fullBoard || !fullBoard.detailReady) {
      downloadQueued = true;
      downloadKey = key;
      if (status) status.textContent = "正在准备全班学情，明细读完后会开始下载。";
      var client = clientOrNull();
      if (client) ensureFull(client, detailEpoch, true);
      return;
    }
    var checked = api.auditBoardSnapshot(fullBoard, fullBoard.sourcePayload, new Date(fullBoard.dataReadAt));
    if (!checked.ok) {
      if (status) status.textContent = "统计校验未通过，已停止生成报告。请刷新重新核对。";
      return;
    }
    try {
      var pack = api.classPack(fullBoard, key, new Date());
      if (!pack.count) {
        if (status) status.textContent = "这个班级还没有学员，没有打包。";
        return;
      }
      var blob = new Blob([pack.bytes], { type: "application/zip" });
      var link = document.createElement("a");
      var url = URL.createObjectURL(blob);
      link.href = url;
      link.download = pack.filename;
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(function () { URL.revokeObjectURL(url); }, 1500);
      if (status) {
        status.textContent = "已下载「" + pack.label + "」学情（" + pack.count +
          " 名学员）。解压后是每位学员一份 HTML 学情页，直接给家长打开。";
      }
    } catch (err) {
      if (status) status.textContent = "下载失败。请再试一次。";
    }
  }

  var out = $("btn-logout");
  document.addEventListener('visibilitychange', function () { if (document.visibilityState !== 'hidden') automaticRefresh(); });
  root.addEventListener('online', function () { autoFailures = 0; automaticRefresh(); });
  root.addEventListener('offline', function () {
    if (board && $("cloud-status")) $("cloud-status").textContent = '连接中断，联网后自动更新。当前数据读取于 '+board.dataReadAt;
  });
  var teacherClient = clientOrNull();
  if (teacherClient && teacherClient.auth.onAuthStateChange) teacherClient.auth.onAuthStateChange(function (_,session) {
    if (autoUser && (!session || !session.user || session.user.id !== autoUser.id)) {
      loadEpoch++; loadInProgress = false; board = null; selectedId = ''; stopAutoRefresh(); showLogin();
      setTimeout(function () { boot(); },0);
    }
  });
  if (out) out.addEventListener("click", logout);
  var outGate = $("btn-logout-gate");
  if (outGate) outGate.addEventListener("click", logout);
  var refresh = $("btn-refresh");
  if (refresh) {
    refresh.addEventListener("click", function () {
      var client = clientOrNull();
      if (!client) return;
      currentUser(client).then(function (user) { return openBoard(client, user, { fresh: true }); });
    });
  }
  var exportClass = $("btn-export-class");
  if (exportClass) {
    exportClass.addEventListener("click", function () {
      var status = $("cloud-status");
      if (!board) {
        if (status) status.textContent = "还没有可下载的班级数据。请先刷新。";
        return;
      }
      if (selectedClass !== null) {
        downloadClass(selectedClass);
        return;
      }
      var groups = board.groups || [];
      if (groups.length === 1) {
        downloadClass(groups[0].key);
        return;
      }
      if (status) {
        status.textContent = "一次只打包一个班级。请先在名单上方选定班级，或点该班的「下载该班学情」。";
      }
    });
  }
  var classSelect = $("board-class");
  if (classSelect) {
    classSelect.addEventListener("change", function () {
      selectedClass = classKeyFromOption(classSelect.value);
      if (board) {
        renderTable(board);
        renderCommonalityChart(board);
      }
      if (selectedClass === null || !board) return;
      var still = false;
      var students = board.students || [];
      for (var i = 0; i < students.length; i++) {
        if (students[i].id === selectedId && api.classKeyOf(students[i]) === selectedClass) still = true;
      }
      if (!still) {
        selectedId = "";
        renderDetail(null);
      }
    });
  }
  var body = $("student-body");
  if (body) {
    body.addEventListener("click", function (ev) {
      var exportBtn = ev.target.closest ? ev.target.closest("[data-export-class]") : null;
      if (exportBtn) {
        ev.preventDefault();
        downloadClass(classKeyFromOption(exportBtn.getAttribute("data-export-class")));
        return;
      }
      var tr = ev.target.closest ? ev.target.closest("tr[data-id]") : null;
      if (!tr || !board) return;
      selectedId = tr.getAttribute("data-id");
      renderTable(board);
      var st = null;
      for (var i = 0; i < board.students.length; i++) {
        if (board.students[i].id === selectedId) st = board.students[i];
      }
      renderDetail(st);
      var panel = $("detail");
      if (panel && panel.scrollIntoView) panel.scrollIntoView({ behavior: "smooth", block: "start" });
    });
  }
  var detailPanel = $("detail");
  if (detailPanel) {
    detailPanel.addEventListener("click", function (ev) {
      var btn = ev.target && ev.target.closest ? ev.target.closest("[data-own-more]") : null;
      if (!btn) return;
      var section = btn.closest(".own-bucket");
      if (!section) return;
      section.classList.add("is-open");
      btn.hidden = true;
    });
  }
  var back = $("btn-detail-back");
  if (back) {
    back.addEventListener("click", function () {
      selectedId = "";
      if (board) renderTable(board);
      renderDetail(null);
      var roster = $("roster");
      if (roster && roster.scrollIntoView) roster.scrollIntoView({ behavior: "smooth", block: "start" });
    });
  }

  bindLegacy();
  boot().catch(function (err) {
    setGate(humanAuthError(err), true);
  });

  function bindLegacy() {
    if (!$("btn-parse") || !$("codes")) return;
    var KEY = "vocabSpotlight_teacher_v1";
    var all = [];
    try { all = JSON.parse(localStorage.getItem(KEY) || "[]"); } catch (e) { all = []; }
    function filtered() {
      var c = $("cls").value;
      return all.filter(function (r) { return !c || r.k === c; });
    }
    function renderLegacy() {
      try { localStorage.setItem(KEY, JSON.stringify(all)); } catch (e) {}
      var classes = [];
      var seen = {};
      for (var i = 0; i < all.length; i++) {
        if (!seen[all[i].k]) { seen[all[i].k] = true; classes.push(all[i].k); }
      }
      classes.sort();
      var cur = $("cls").value;
      $("cls").innerHTML = '<option value="">全部</option>' + classes.map(function (c) {
        return "<option" + (c === cur ? " selected" : "") + ">" + esc(c) + "</option>";
      }).join("");
      var rs = filtered();
      $("legacy-summary").innerHTML = "<div><b>" + rs.length + "</b>旧报告</div>";
      var rows = rs.map(function (r) { return { r: r, t: reportTotals(r) }; });
      rows.sort(function (a, b) { return b.t.learned - a.t.learned; });
      $("legacy-tbl").innerHTML = "<tr><th>姓名</th><th>班级</th><th>已学会</th><th>易错词</th><th>报告时间</th></tr>" +
        rows.map(function (item) {
          var r = item.r;
          var t = item.t;
          return "<tr><td>" + esc(r.n) + "</td><td>" + esc(r.k) + "</td><td>" + t.learned + "</td><td>" +
            esc((r.wk || []).slice(0, 5).map(function (x) { return x[0]; }).join(", ")) + "</td><td>" +
            esc(String(r.at).slice(0, 16).replace("T", " ")) + "</td></tr>";
        }).join("");
      $("legacy-weak").innerHTML = "<tr><th>单词</th><th>中文</th><th>出错学生数</th><th>总错次</th></tr>" +
        classWeakReports(rs, 20).map(function (x) {
          return "<tr><td>" + esc(x.w) + "</td><td>" + esc(x.zh) + "</td><td>" + x.students + "</td><td>" + x.wrong + "</td></tr>";
        }).join("");
    }
    function ingest(text) {
      var parsed = parseMany(text);
      all = mergeReports(all, parsed.reports);
      $("legacy-status").textContent = "导入 " + parsed.reports.length + " 份" +
        (parsed.errors.length ? "，" + parsed.errors.length + " 份无法识别" : "") +
        "。当前 " + all.length + " 名学生。";
      renderLegacy();
    }
    $("btn-parse").onclick = function () { ingest($("codes").value); $("codes").value = ""; };
    $("btn-file").onclick = function () { $("file").click(); };
    $("file").onchange = function (e) {
      var files = e.target.files;
      function readOne(file) {
        var rd = new FileReader();
        rd.onload = function () { ingest(String(rd.result)); };
        rd.readAsText(file);
      }
      for (var i = 0; i < files.length; i++) readOne(files[i]);
      e.target.value = "";
    };
    $("cls").onchange = renderLegacy;
    $("btn-clear").onclick = function () {
      if (confirm("清空本机保存的全部旧报告？")) { all = []; renderLegacy(); }
    };
    $("btn-csv").onclick = function () {
      var lines = ["班级码,姓名,已学会"];
      var rs = filtered();
      for (var i = 0; i < rs.length; i++) {
        lines.push([rs[i].k, rs[i].n, reportTotals(rs[i]).learned].join(","));
      }
      var blob = new Blob(["\ufeff" + lines.join("\n")], { type: "text/csv;charset=utf-8" });
      var a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = "legacy-report.csv";
      document.body.appendChild(a);
      a.click();
      a.remove();
    };
    renderLegacy();
  }
})(typeof window !== "undefined" ? window : globalThis);
