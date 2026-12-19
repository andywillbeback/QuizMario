const assert = require("assert");
const fs = require("fs");
const path = require("path");

const root = path.join(__dirname, "..");
function read(name) {
  return fs.readFileSync(path.join(root, name), "utf8");
}

const api = require("../grok/teacher.js");
const html = read("grok/teacher.html");
const js = read("grok/teacher.js");
const sql = read("grok/supabase/teacher_read.sql");
const index = read("grok/index.html");
const login = read("grok/login.html");
const config = read("grok/config.js");

assert.strictEqual(
  api.DENIED_MESSAGE,
  "这个账号不是教师，不能打开班级看板。授权只认 app_metadata 里的 role=teacher，不认 user_metadata。"
);
assert.ok(html.includes(api.DENIED_MESSAGE), "teacher page carries the role gate");
assert.ok(html.includes("app_metadata"), "teacher page names app_metadata");
assert.ok(html.includes('id="kpi-strip"') && html.includes("学员数") && html.includes("近7日活跃"));
assert.ok(html.includes("平均进度指数") && html.includes("薄弱词数"));
assert.ok(html.includes('id="chart-mastery"'), "mastery chart");
assert.ok(html.includes('id="chart-activity"'), "activity chart");
assert.ok(html.includes('id="chart-modes"'), "mode donut");
assert.ok(html.includes('id="chart-weak"'), "weak-word chart");
assert.ok(html.includes('id="chart-commonality"'), "class vocabulary commonality chart");
assert.ok(html.includes('id="students"') && html.includes('id="empty-state"') && html.includes('id="detail"'));
assert.ok(html.includes('id="chart-student"'), "personal line");
assert.ok(html.includes('id="chart-radar"'), "ability radar");
assert.ok(html.includes('id="chart-student-mastery"'), "per-student mastery bars");
assert.ok(html.includes('id="chart-student-modes"'), "personal question mix");
assert.ok(html.includes('id="chart-student-accuracy"'), "personal accuracy trend");
assert.ok(html.includes('id="chart-duration"'), "class study-minute chart");
assert.ok(html.includes('id="chart-forget"'), "class forgetting-node chart");
assert.ok(html.includes('id="chart-student-duration"'), "personal study minutes");
assert.ok(html.includes('id="chart-student-forget"'), "personal forgetting nodes");
assert.ok(html.includes('id="student-inventory"'), "personal detail lists practiced, learned, and weak words");
assert.ok(html.includes("已练习") && html.includes("熟练") && html.includes("不熟练"));
assert.ok(html.indexOf('src="study-metrics.js') < html.indexOf('src="teacher.js'), "metrics load before the board boots");
assert.ok(html.includes("近7日学习分钟") && html.includes("遗忘节点"));
assert.ok(html.includes("不进入认词、搭配、产出、巩固雷达") || html.includes("不进入认词 / 搭配 / 产出 / 巩固雷达"), "forget chart stays off the radar");
assert.ok(js.includes("mountChart(specs.duration.id"), "personal minutes chart stays mounted");
assert.ok(js.includes("mountChart(specs.forget.id"), "personal forget chart stays mounted");
assert.ok(html.includes('data-personal-chart="modes"') && html.includes('data-personal-chart="accuracy"'));
assert.ok(html.indexOf('id="chart-student-modes"') < html.indexOf('id="chart-radar"'), "type mix is in the personal panel, above the radar");
assert.ok(html.indexOf('id="chart-student-accuracy"') < html.indexOf('id="chart-student"'), "accuracy chart is in the personal panel");
assert.ok(js.includes("mountChart(specs.modes.id"), "type mix is always mounted");
assert.ok(js.includes("mountChart(specs.accuracy.id"), "accuracy chart is always mounted");
assert.ok(!js.includes("destroyChart(specs.modes.id)") && !js.includes("destroyChart(specs.accuracy.id)"), "thin samples do not remove the personal charts");
assert.ok(html.includes('id="detail-summary"'), "parent summary");
assert.ok(html.includes("简短评价"), "written evaluation label");
assert.ok(js.includes("studentChartSpecs"), "detail charts go through the render hook");
assert.ok(js.includes("inventoryListsHtml"), "personal detail renders the three word lists");
assert.ok(js.includes('document.getElementById("board")'), "teacher boot stays on the board page");
assert.ok(js.includes("spanGaps: false"), "thin radar points stay gaps");
assert.ok(js.includes("不画成 0"), "accuracy copy refuses a fake zero");
assert.ok(html.includes("一键下载全班学情"), "class export button");
assert.ok(html.includes("每位学员一份 HTML 学情页"), "download is one HTML page per student");
assert.ok(html.includes("包里没有目录页，也没有附表"), "pack has no index and no spreadsheet");
assert.ok(!html.includes("请先打开学员报告.html"), "teachers are not sent to a pack index");
assert.ok(js.includes("每位学员一份 HTML 学情页"), "status after download names the student pages");
assert.ok(!js.includes("请先打开学员报告"), "status does not name a pack index");
assert.ok(!js.includes("附表"), "status does not mention a spreadsheet");
assert.ok(html.includes("<th>待复习数量</th>"), "board column is 待复习数量");
assert.ok(html.includes(">今日练习量</th>"), "board column is 今日练习量");
const rosterHead = html.slice(html.indexOf('<table id="students">'), html.indexOf("</thead>"));
assert.ok(
  rosterHead.indexOf("已练卡片") < rosterHead.indexOf("总练习量（次）") &&
  rosterHead.indexOf("总练习量（次）") < rosterHead.indexOf("今日练习量") &&
  rosterHead.indexOf("今日练习量") < rosterHead.indexOf(">正确率</th>") &&
  rosterHead.indexOf(">正确率</th>") < rosterHead.indexOf("待复习数量") &&
  rosterHead.indexOf("今日练习量") < rosterHead.indexOf("近7日"),
  "正确率 replaces 进度指数 between 今日练习量 and 待复习数量"
);
assert.ok(!rosterHead.includes("进度指数"), "the roster header no longer says 进度指数");
assert.ok(html.includes("平均进度指数"), "the top KPI stays 平均进度指数");
assert.ok(rosterHead.includes("一个本地日历日"), "今日练习量 tooltip names the window");
assert.ok(rosterHead.includes("答对 + 答错 + 不会"), "今日练习量 tooltip names the unit");
assert.ok(js.includes('statChip("今日练习量"'), "detail chip repeats 今日练习量");
assert.ok(js.includes("practiceTodayText"), "roster cell reads today's practice count");
const rowsFn = js.slice(js.indexOf("function studentRows"), js.indexOf("function renderTable"));
assert.ok(rowsFn.includes("api.rosterAccuracyText(st)"), "roster cell prints lifetime accuracy");
assert.ok(!rowsFn.includes("mastery"), "roster rows no longer print 进度指数");
assert.ok(js.includes('statChip("进度指数", st.mastery == null ? "—" : st.mastery)'), "detail chip stays 进度指数");
assert.ok(js.includes('data.kpis.mastery == null ? "—" : String(data.kpis.mastery)'), "KPI value stays the progress index");
assert.ok(js.includes("fillLifetimeAccuracy"), "an overview refresh keeps a lifetime total already measured");
assert.ok(js.includes('colspan=\\"12\\"') && !js.includes('colspan=\\"10\\"') && !js.includes('colspan=\\"11\\"'), "class rows span the extra column");
assert.ok(!html.includes("已学会"), "teacher page does not say 已学会");
assert.ok(js.includes('statChip("待复习数量"'), "detail chips include 待复习数量");
assert.ok(!js.includes('statChip("已学会"'), "detail chips do not say 已学会");
assert.ok(html.includes('id="board-class"'), "class filter");
assert.ok(html.includes("未填班级"));
assert.ok(js.includes("下载该班学情"), "per-class zip button");
assert.ok(js.includes("classPack"), "one zip per class");
assert.ok(html.includes("样本不足"), "thin-sample copy");
assert.ok(html.includes("chart.js"), "Chart.js CDN");
assert.ok(html.includes("<h2>教师看板"), "board heading");
assert.ok(html.includes("导入报告码") && html.includes("QMR1"), "legacy paste stays available");

const legacyAt = html.indexOf('id="legacy-report"');
for (const id of ["kpi-strip", "chart-mastery", "chart-activity", "chart-modes", "chart-weak", "empty-state", "students"]) {
  const at = html.indexOf('id="' + id + '"');
  assert.ok(at > 0 && at < legacyAt, id + " is part of the cloud board, above the legacy paste");
}
assert.ok(!/id="legacy-report"[^>]*\sopen\b/.test(html), "legacy report paste is collapsed");

assert.strictEqual(api.isTeacher({ app_metadata: { role: "teacher" } }), true);
assert.strictEqual(api.isTeacher({ user_metadata: { role: "teacher" } }), false);
assert.strictEqual(api.isTeacher({
  app_metadata: { role: "student" },
  user_metadata: { role: "teacher" },
}), false);
assert.strictEqual(api.isTeacher({ app_metadata: { provider: "email" } }), false);
assert.ok(api.isTeacher.toString().includes("app_metadata"));
assert.ok(!api.isTeacher.toString().includes("user_metadata"));

const loadAt = js.indexOf("async function loadClass");
const gateAt = js.indexOf("if (!api.isTeacher(user))", loadAt);
const queryAt = js.indexOf("readClassPayload", gateAt);
assert.ok(loadAt > 0 && gateAt > loadAt && queryAt > gateAt, "class query stays behind the teacher gate");
assert.ok(!js.includes("fetchAll"), "the board does not page full tables");
assert.ok(!js.includes("若只能看到自己的进度"), "a network failure is not blamed on teacher_read.sql");
assert.ok(js.includes("这不是教师权限问题"));
assert.ok(!js.includes("user.user_metadata") && !/user_metadata\.role\s*===/.test(js), "board does not authorize from user_metadata");

for (const file of ["grok/teacher.html", "grok/teacher.js", "grok/config.js", "grok/supabase/teacher_read.sql"]) {
  const src = read(file);
  assert.ok(!/service_role\s*[:=]\s*['"][^'"]+['"]/.test(src), file + " must not embed a service_role secret");
  assert.ok(!/eyJ[A-Za-z0-9_-]{10,}\./.test(src), file + " must not embed a JWT");
  assert.ok(!/sb_secret_/.test(src), file);
}
assert.ok(!/service_role["']?\s*[:=]/i.test(config));

assert.ok(sql.includes("auth.jwt() -> 'app_metadata' ->> 'role'"));
assert.ok(!/auth\.jwt\(\)\s*->\s*'user_metadata'/.test(sql), "policies must not read user_metadata");
assert.ok(!/'user_metadata'/.test(sql) && !/raw_user_meta_data\s*=/.test(sql), "SQL must not authorize from user metadata");
assert.ok(sql.includes("user_progress_select_teacher"));
assert.ok(sql.includes("learner_events_select_teacher"));
assert.ok(sql.includes("public.is_teacher()"));
assert.ok(!sql.includes("drop policy if exists user_progress_select_own"));
assert.ok(!sql.includes("drop policy if exists learner_events_select_own"));
assert.ok(!/create policy[\s\S]*?for (insert|update|delete)[\s\S]*?is_teacher\(\)/i.test(sql));
assert.ok(sql.includes("raw_app_meta_data"));
assert.ok(sql.includes("private.teacher_directory"));
assert.ok(sql.includes("public.teacher_class_board"));
assert.ok(sql.includes("private.board_card_touched"));
assert.ok(sql.includes("interval '14 days'"));
assert.ok(sql.includes("raise exception 'not_teacher'"));
const boardFn = sql.slice(sql.indexOf("function public.teacher_class_board()"));
const boardHead = boardFn.slice(0, boardFn.indexOf("as $$"));
assert.ok(boardHead.includes("security invoker"));
assert.ok(!boardHead.includes("security definer"));
assert.ok(sql.includes("revoke all on function public.teacher_class_board() from anon"));

const overviewSql = read("grok/supabase/teacher_board_overview.sql");
assert.ok(overviewSql.includes("function public.teacher_class_board_overview"));
assert.ok(overviewSql.includes("security invoker"));
assert.ok(overviewSql.includes("raise exception 'not_teacher'"));
assert.ok(overviewSql.includes("statement_timeout = '20s'"));
assert.ok(overviewSql.includes("revoke all on function public.teacher_class_board_overview(integer) from anon"));
assert.ok(overviewSql.includes("grant execute on function public.teacher_class_board_overview(integer) to authenticated"));
assert.ok(overviewSql.includes("teacher-board-overview-v1"));
assert.ok(!/function public\.teacher_class_board_overview[\s\S]{0,240}security definer/.test(overviewSql));
assert.ok(!/user_metadata/.test(overviewSql), "overview SQL must not authorize from user metadata");
assert.ok(!/service_role/.test(overviewSql));
const accuracySql = overviewSql.slice(overviewSql.indexOf("accuracy_roll as ("), overviewSql.indexOf("card_tracks as ("));
assert.ok(accuracySql.indexOf("accuracy_roll as (") === 0, "overview ships lifetime accuracy sums");
assert.ok(accuracySql.includes("->>'c'") && accuracySql.includes("->>'w'") && accuracySql.includes("->>'unk'"));
assert.ok(!accuracySql.includes("from days"), "lifetime accuracy is not the 7-day window");
assert.ok(!/->>'\s*rc'|->>'\s*rw'|->>'\s*n'/.test(accuracySql), "rc, rw, and n are not attempts");
assert.ok(overviewSql.includes("as accuracy_correct") && overviewSql.includes("as accuracy_attempts"));
for (const secret of ["service_role", "eyJ"]) {
  assert.ok(!overviewSql.includes(secret + "_key") && !overviewSql.includes("sb_secret_"));
}
assert.ok(js.includes('rpc("teacher_class_board_overview"'));
assert.ok(js.includes("tz_offset_minutes"));
const overviewCall = js.indexOf('rpc("teacher_class_board_overview"');
const overviewDeadline = js.indexOf("25000", overviewCall);
assert.ok(overviewDeadline > overviewCall && overviewDeadline < overviewCall + 700, "first paint keeps the 25s deadline");
assert.ok(js.includes("timeout: 90000"), "the heavy snapshot does not use the first-paint deadline");
assert.ok(js.indexOf("readClassPayload", js.indexOf("async function loadClass")) > js.indexOf("async function loadClass"));

assert.ok(!index.includes('href="teacher.html"'), "students do not get a teacher-board link");
assert.ok(!login.includes('href="teacher.html"') && !login.includes("教师看板"), "login has no teacher board");

assert.strictEqual(api.maskEmail("anchor@school.com"), "an***@school.com");
assert.strictEqual(api.maskEmail("a@school.com"), "a***@school.com");
assert.strictEqual(api.maskEmail("an***@school.com"), "an***@school.com");
assert.strictEqual(api.maskEmail(""), "—");

assert.strictEqual(api.cardTouched({ state: "new", reps: 0, correct: 0, wrong: 0, mastery: 0 }), false);
assert.strictEqual(api.cardCredit({ state: "review", interval: 1, mastery: 1, reps: 2 }), 1);
assert.strictEqual(api.cardCredit({ state: "learning", interval: 0.01, mastery: 0.5, reps: 1 }), 0.5);
assert.strictEqual(api.isLearned({ state: "review", interval: 1, mastery: 3, mastered: true }), true);
assert.strictEqual(api.isLearned({ state: "review", interval: 1, mastery: 1, mastered: null }), false);
assert.strictEqual(api.isLearned({ state: "review", interval: 1, mastery: 3 }), true);
assert.strictEqual(api.modeLabel({
  event_type: "vocab.answer_correct",
  payload: { task_direction: "recognition", task_direction_detail: "meaning" },
}), "看英选义");
assert.strictEqual(api.modeLabel({ event_type: "vocab.due_review", payload: {} }), "到期信号");

const now = new Date(2026, 9, 24, 12, 0, 0);
const ago = new Date(now);
ago.setDate(ago.getDate() - 3);
ago.setHours(12, 0, 0, 0);
const todayKey = api.dayKey(now);

const progress = [
  {
    user_id: "student-a",
    updated_at: now.toISOString(),
    save: {
      track: "zhongkao",
      points: 10,
      streak: 2,
      bestStreak: 4,
      profile: { name: "小王", cls: "1" },
      cards: {
        "zhongkao|0::advice": { state: "review", interval: 1, mastery: 3, mastered: true, correct: 4, wrong: 2, reps: 4 },
        "zhongkao|0::add": { state: "learning", interval: 0.01, mastery: 0.5, correct: 1, wrong: 0, reps: 1 },
        "zhongkao|0::a": { state: "new", interval: 0, mastery: 0, correct: 0, wrong: 0, reps: 0 },
      },
      wrongBook: {
        "zhongkao::adult": { active: true, lemma: "adult", gloss_zh: "成年人" },
        "zhongkao::gone": { active: false, lemma: "gone" },
      },
      daily: {},
    },
  },
  {
    user_id: "student-b",
    updated_at: now.toISOString(),
    save: {
      track: "core",
      cards: {
        "0::quiet": { state: "new", mastery: 0, reps: 0, correct: 0, wrong: 0 },
      },
      daily: {},
    },
  },
];
progress[0].save.daily[todayKey] = { c: 3, w: 1, unk: 0, n: 1 };

const events = [
  { learner_id: "student-a", event_type: "vocab.answer_wrong", headword: "Advice", payload: { gloss_zh: "建议" }, created_at: now.toISOString() },
  { learner_id: "student-a", event_type: "vocab.answer_correct", headword: "add", payload: { task_direction: "recognition", task_direction_detail: "meaning" }, created_at: new Date(now.getTime() + 1000).toISOString() },
  { learner_id: "student-a", event_type: "vocab.due_review", headword: "add", payload: { track: "zhongkao" }, created_at: now.toISOString() },
  { learner_id: "student-a", event_type: "vocab.wrong_book_add", headword: "adult", payload: {}, created_at: ago.toISOString() },
];

const board = api.buildBoard(progress, events, [
  { user_id: "student-a", masked_email: "anchor@school.com" },
], now);

assert.strictEqual(board.empty, false);
assert.strictEqual(board.kpis.students, 2);
assert.strictEqual(board.kpis.active7, 1);
assert.strictEqual(board.kpis.mastery, 75);
assert.strictEqual(board.kpis.weak, 2);
assert.deepStrictEqual(board.mastery.labels, ["0", "0.5", "1", "2", "3"]);
assert.strictEqual(board.mastery.counts[1], 1, "0.5-star touched card");
assert.strictEqual(board.mastery.counts[4], 1, "3-star touched card");
assert.strictEqual(board.mastery.counts.reduce(function (a, b) { return a + b; }, 0), 2, "untouched new cards stay out of the histogram");
assert.strictEqual(board.activity.counts.length, 7);
const todaySlot = board.activity.labels.indexOf(todayKey.slice(5));
assert.strictEqual(board.activity.counts[todaySlot], 2, "due_review is not practice");
assert.strictEqual(board.activity.counts.reduce(function (a, b) { return a + b; }, 0), 3);
assert.ok(board.modes.labels.indexOf("看英选义") >= 0);
assert.ok(board.modes.labels.indexOf("到期信号") >= 0);
assert.ok(board.modes.labels.indexOf("答对") === -1, "recognition payload replaces the generic correct slice");
const facts = api.overviewFacts(progress, events, [
  { user_id: "student-a", masked_email: "anchor@school.com" },
], now);
const overviewBoard = api.fromOverview(facts);
function classView(data) {
  return {
    kpis: data.kpis,
    mastery: data.mastery,
    activity: data.activity,
    duration: data.duration,
    forget: { labels: data.forget.labels, counts: data.forget.counts },
    modes: data.modes,
    weak: data.weak.map(function (row) { return { word: row.word, score: row.score, students: row.students, gloss: row.gloss }; }),
    students: data.students.map(function (st) {
      return {
        id: st.id, email: st.email, name: st.name, cls: st.cls, trackLabel: st.trackLabel,
        touched: st.touched, mastery: st.mastery, accuracy: api.rosterAccuracyText(st),
        weakCount: st.weakCount, active7: st.active7,
        updatedAt: st.updatedAt, review: api.reviewDueCount(st.forget),
      };
    }),
    groups: (data.groups || []).map(function (group) { return group.key + ":" + group.students.length; }),
  };
}
assert.deepStrictEqual(classView(overviewBoard), classView(board), "overview facts paint the same class board");
assert.strictEqual(overviewBoard.students[0].detailPending, true);
assert.throws(function () { api.fromOverview(Object.assign({}, facts, { snapshot_version: "old" })); }, /校验/);
assert.throws(function () { api.fromOverview(Object.assign({}, facts, { days: ["2000-01-01"] })); }, /本地日期/);
const cumulativeSaves = [
  { user_id: "history", save: {
    daily: { "2026-01-01": { c: 5, w: 3, unk: 2, rc: 1, rw: 2 } },
    practice: { hint: { n: 10 }, meaning: { n: 8 }, spelling: { n: 5 } },
    cards: { "0::answer": { correct: 4, wrong: 3, unknown: 2,
      spelling: { correct: 2, typed: { correct: 2 }, mc: { wrong: 2 } },
      polysemy: { unknown: 1 }, collocationEvidence: { correct: 2, wrong: 1 } } },
  } },
  { user_id: "unknown", save: { cards: { "0::answer": { state: "review" } } } },
  { user_id: "new", save: {} },
];
const cumulativeFacts = api.overviewFacts(cumulativeSaves, [], [], now);
const cumulativeOverview = api.fromOverview(cumulativeFacts);
const cumulativeFull = api.buildBoard(cumulativeSaves, [], [], now);
function practiceCount(board, id) {
  return board.students.find(function (student) { return student.id === id; }).practiceTotal;
}
for (const result of [cumulativeOverview, cumulativeFull]) {
  assert.strictEqual(practiceCount(result, "history"), 19);
  assert.strictEqual(practiceCount(result, "unknown"), null);
  assert.strictEqual(practiceCount(result, "new"), 0);
}
assert.strictEqual(cumulativeFacts.source_counts.practice_total, 19);
for (const result of [cumulativeOverview, cumulativeFull]) {
  assert.strictEqual(result.students.find(function (student) { return student.id === "history"; }).practiceToday, 0, "a past day is not today");
  assert.strictEqual(result.students.find(function (student) { return student.id === "unknown"; }).practiceToday, 0);
  assert.strictEqual(result.students.find(function (student) { return student.id === "new"; }).practiceToday, 0);
}
const yesterday = new Date(now);
yesterday.setDate(yesterday.getDate() - 1);
const todayVolume = { c: 2, w: 1, unk: 1, rc: 2, rw: 1, n: 3, studyMs: 60000 };
const volumeSaves = [
  { user_id: "counted", save: { daily: { [todayKey]: todayVolume } } },
  { user_id: "prior-day", save: { daily: { [api.dayKey(yesterday)]: { c: 9, w: 0, unk: 0 } } } },
  { user_id: "events-only", save: { daily: {} } },
];
const volumeEvents = [
  { learner_id: "events-only", event_type: "vocab.answer_correct", headword: "spell", payload: {}, created_at: now.toISOString() },
];
function todayCount(board, id) {
  return board.students.find(function (student) { return student.id === id; }).practiceToday;
}
for (const result of [
  api.buildBoard(volumeSaves, volumeEvents, [], now),
  api.fromOverview(api.overviewFacts(volumeSaves, volumeEvents, [], now)),
]) {
  assert.strictEqual(todayCount(result, "counted"), 4, "rc, rw, n, and minutes are not extra answers");
  assert.strictEqual(todayCount(result, "prior-day"), 0);
  assert.strictEqual(todayCount(result, "events-only"), 0, "answer events are not added onto the daily count");
}
assert.throws(function () {
  api.fromOverview(Object.assign({}, cumulativeFacts, { source_counts: { practice_total: 20 } }));
}, /总练习量校验/);

assert.strictEqual(api.rosterAccuracyText({ accuracyLifetime: { correct: 0, attempts: 0 } }), "—");
assert.strictEqual(api.rosterAccuracyText({ accuracyLifetime: null }), "—");
assert.strictEqual(api.rosterAccuracyText({}), "—");
assert.strictEqual(api.rosterAccuracyText({ accuracyLifetime: { correct: 4, attempts: 4 } }), "样本不足");
assert.strictEqual(api.rosterAccuracyText({ accuracyLifetime: { correct: 0, attempts: 4 } }), "样本不足", "a thin zero is not shown as 0");
assert.strictEqual(api.rosterAccuracyText({ accuracyLifetime: { correct: 0, attempts: 5 } }), "0%");
assert.strictEqual(api.rosterAccuracyText({ accuracyLifetime: { correct: 5, attempts: 5 } }), "100%");
assert.strictEqual(api.rosterAccuracyText({ accuracyLifetime: { correct: 7, attempts: 8 } }), "88%", "87.5 rounds to a whole percent");
assert.strictEqual(api.rosterAccuracyText({ accuracyLifetime: { correct: 23, attempts: 25 } }), "92%");
assert.strictEqual(api.rosterAccuracyText({ accuracyLifetime: { correct: 8, attempts: 10 } }), "80%");
assert.deepStrictEqual(
  api.lifetimeAccuracy({ daily: { "2020-01-01": { c: 8, w: 0, unk: 2, rc: 100, rw: 0, n: 50 } } }),
  { correct: 8, attempts: 10 },
  "不会 is in the denominator and rc/rw/n are not answers"
);
const lifetimeSaves = [
  { user_id: "lifetime", save: {
    daily: {
      "2020-01-01": { c: 8, w: 1, unk: 1, rc: 40, rw: 20, n: 30 },
      "2020-02-01": { c: 15, w: 0, unk: 0 },
    },
    cards: {},
  } },
  { user_id: "events-only", save: { daily: {} } },
];
const lifetimeEvents = [
  { learner_id: "events-only", event_type: "vocab.answer_correct", headword: "spell", payload: {}, created_at: now.toISOString() },
  { learner_id: "events-only", event_type: "vocab.answer_correct", headword: "spell", payload: {}, created_at: now.toISOString() },
  { learner_id: "events-only", event_type: "vocab.answer_correct", headword: "spell", payload: {}, created_at: now.toISOString() },
  { learner_id: "events-only", event_type: "vocab.answer_correct", headword: "spell", payload: {}, created_at: now.toISOString() },
  { learner_id: "events-only", event_type: "vocab.answer_correct", headword: "spell", payload: {}, created_at: now.toISOString() },
];
const lifetimeFull = api.buildBoard(lifetimeSaves, lifetimeEvents, [], now);
const lifetimeFacts = api.overviewFacts(lifetimeSaves, lifetimeEvents, [], now);
const lifetimeOverview = api.fromOverview(lifetimeFacts);
function accuracyCell(board, id) {
  return api.rosterAccuracyText(board.students.find(function (row) { return row.id === id; }));
}
assert.strictEqual(accuracyCell(lifetimeFull, "lifetime"), "92%");
assert.strictEqual(accuracyCell(lifetimeOverview, "lifetime"), "92%");
assert.ok(lifetimeFull.students.find(function (row) { return row.id === "lifetime"; }).accuracy.scores.every(function (score) { return score == null; }), "近7日 accuracySeries is not the lifetime column");
assert.strictEqual(accuracyCell(lifetimeFull, "events-only"), "—", "answer events are not lifetime attempts");
assert.strictEqual(accuracyCell(lifetimeOverview, "events-only"), "—");
const windowed = JSON.parse(JSON.stringify(lifetimeFacts));
windowed.students.forEach(function (row) { row.daily = { "2026-10-24": { c: 1, w: 0, unk: 0 } }; });
assert.strictEqual(accuracyCell(api.fromOverview(windowed), "lifetime"), "92%", "the 7-day daily object is not the lifetime rate");
const legacyOverview = JSON.parse(JSON.stringify(lifetimeFacts));
legacyOverview.students.forEach(function (row) {
  delete row.accuracy_correct;
  delete row.accuracy_attempts;
  row.daily = { "2026-10-24": { c: 20, w: 0, unk: 0 } };
});
const legacyBoard = api.fromOverview(legacyOverview);
assert.strictEqual(legacyBoard.students.find(function (row) { return row.id === "lifetime"; }).accuracyLifetime, null);
assert.strictEqual(accuracyCell(legacyBoard, "lifetime"), "—", "a windowed daily bucket is not shown as lifetime accuracy");
const kept = api.fillLifetimeAccuracy(
  legacyBoard.students.find(function (row) { return row.id === "lifetime"; }),
  lifetimeFull.students.find(function (row) { return row.id === "lifetime"; })
);
assert.strictEqual(api.rosterAccuracyText(kept), "92%", "a later overview refresh keeps the full-save rate");
const fresh = { accuracyLifetime: { correct: 9, attempts: 10 } };
api.fillLifetimeAccuracy(fresh, { accuracyLifetime: { correct: 1, attempts: 10 } });
assert.strictEqual(api.rosterAccuracyText(fresh), "90%", "a present overview total is not replaced");
const noneYet = { accuracyLifetime: { correct: 0, attempts: 0 } };
api.fillLifetimeAccuracy(noneYet, { accuracyLifetime: { correct: 9, attempts: 10 } });
assert.strictEqual(api.rosterAccuracyText(noneYet), "—", "a measured zero is not replaced with another save");
assert.throws(function () {
  const bad = JSON.parse(JSON.stringify(lifetimeFacts));
  bad.students[0].accuracy_correct = 30;
  api.fromOverview(bad);
}, /正确率校验/);
assert.throws(function () {
  const half = JSON.parse(JSON.stringify(lifetimeFacts));
  delete half.students[0].accuracy_attempts;
  api.fromOverview(half);
}, /正确率校验/);
assert.strictEqual(api.rosterAccuracyText(api.buildBoard(cumulativeSaves, [], [], now).students.find(function (row) { return row.id === "history"; })), "50%");
assert.strictEqual(api.rosterAccuracyText(cumulativeOverview.students.find(function (row) { return row.id === "history"; })), "50%");
assert.strictEqual(api.rosterAccuracyText(cumulativeOverview.students.find(function (row) { return row.id === "new"; })), "—");
function dayKeyFromOffset(ms, offsetMin) {
  var shifted = new Date(ms - offsetMin * 60000);
  var y = shifted.getUTCFullYear();
  var m = shifted.getUTCMonth() + 1;
  var day = shifted.getUTCDate();
  return y + "-" + (m < 10 ? "0" : "") + m + "-" + (day < 10 ? "0" : "") + day;
}
assert.strictEqual(dayKeyFromOffset(now.getTime(), now.getTimezoneOffset()), api.dayKey(now));

assert.strictEqual(board.weak[0].word, "advice");
assert.strictEqual(board.weak[0].score, 2, "save and event may refer to the same failure");
assert.strictEqual(board.weak[1].word, "adult");
assert.strictEqual(board.weak[1].score, 1);
assert.ok(!board.weak.some(function (row) { return row.word === "gone"; }));

const student = board.students[0];
assert.strictEqual(student.email, "an***@school.com");
assert.strictEqual(student.name, "小王");
assert.strictEqual(student.touched, 2);
assert.strictEqual(student.learned, 1);
assert.deepStrictEqual(student.inventory.practiced.map(function (row) { return row.word; }), ["advice", "add", "adult"]);
assert.strictEqual(student.inventory.practiced[1].score, 0.5);
assert.deepStrictEqual(student.inventory.learned.map(function (row) { return row.word; }), ["advice"]);
assert.deepStrictEqual(student.inventory.weak.map(function (row) { return row.word; }), ["advice", "adult"]);
assert.strictEqual(student.inventory.weak[0].score, 2);
assert.strictEqual(student.inventory.weak[0].gloss, "建议");
assert.ok(!student.inventory.practiced.some(function (row) { return row.word === "gone" || row.word === "a"; }));
assert.strictEqual(student.mastery, 75);
assert.strictEqual(api.rosterAccuracyText(student), "样本不足", "4 lifetime attempts do not become a percent");
assert.deepStrictEqual(student.accuracyLifetime, { correct: 3, attempts: 4 });
assert.strictEqual(api.rosterAccuracyText(board.students.find(function (row) { return row.id === "student-b"; })), "—");
assert.strictEqual(api.rosterAccuracyText(overviewBoard.students.find(function (row) { return row.id === "student-a"; })), "样本不足");
assert.strictEqual(api.rosterAccuracyText(overviewBoard.students.find(function (row) { return row.id === "student-b"; })), "—");
assert.strictEqual(student.lineSource, "daily");
assert.strictEqual(student.line[student.line.length - 1], 4);
assert.strictEqual(student.practiceToday, 4, "today is c + w + unk, and n is not added");
assert.strictEqual(board.students.find(function (row) { return row.id === "student-b"; }).practiceToday, 0);
assert.strictEqual(overviewBoard.students.find(function (row) { return row.id === "student-a"; }).practiceToday, 4);
assert.strictEqual(overviewBoard.students.find(function (row) { return row.id === "student-b"; }).practiceToday, 0);
assert.strictEqual(student.timeline[0].word, "add");
assert.ok(student.timeline.some(function (row) { return row.word === "advice" && row.label === "答错"; }));
assert.strictEqual(student.abilities.length, 4);
assert.deepStrictEqual(student.abilities.map(function (axis) { return axis.id; }), ["recognition", "collocation", "production", "retention"]);
assert.strictEqual(student.abilities[0].score, null, "one recognition event is not a score");
assert.ok(student.abilities.every(function (axis) { return axis.score == null; }));
assert.ok(student.summary.indexOf("4 次答题") > 0);
assert.ok(student.summary.indexOf("3 次练习事件") > 0);
assert.ok(student.summary.indexOf("小王") === 0);
assert.ok(student.summary.indexOf("已学会") === -1, "parent summary does not say 已学会");
assert.ok(student.summary.indexOf("待复习数量 2 个") > 0);
assert.strictEqual(api.reviewDueCount(student.forget), 2);
assert.ok(student.summary.indexOf("样本不足") > 0);
assert.ok(student.summary.indexOf("advice") > 0);
assert.ok(student.summary.indexOf("anchor@") === -1);
assert.ok(student.summary.indexOf("student-a") === -1);
assert.ok(!/0分/.test(student.summary), "thin axes are not written as 0分");
assert.ok(sentenceCount(student.summary) >= 2 && sentenceCount(student.summary) <= 4, student.summary);
assert.deepStrictEqual(student.masteryBins, [0, 1, 0, 0, 1]);
assert.strictEqual(student.eventLine.length, 7);
assert.strictEqual(student.eventLine.reduce(function (a, b) { return a + b; }, 0), student.practice7);
assert.deepStrictEqual(student.modes.labels.slice().sort(), ["看英选义", "答错"].sort());
assert.ok(student.accuracy.scores.every(function (score) { return score == null; }), "4 answers in a day stay 样本不足");
assert.ok(student.accuracy.ns.some(function (n) { return n > 0 && n < api.MIN_SAMPLE; }));
const thinSpecs = api.studentChartSpecs(student);
assert.strictEqual(thinSpecs.minSample, 5);
assert.strictEqual(thinSpecs.radar.type, "radar");
assert.ok(thinSpecs.radar.data.every(function (score) { return score == null; }));
assert.ok(thinSpecs.radar.data.indexOf(0) === -1);
assert.strictEqual(thinSpecs.activity.type, "line");
assert.strictEqual(thinSpecs.mastery.type, "bar");
assert.strictEqual(thinSpecs.modes.type, "doughnut");
assert.strictEqual(thinSpecs.modes.empty, false);
assert.strictEqual(thinSpecs.accuracy.type, "line");
assert.strictEqual(thinSpecs.accuracy.empty, true);
assert.ok(thinSpecs.accuracy.data.every(function (score) { return score == null; }));

const quiet = board.students[1];
assert.strictEqual(quiet.mastery, null);
assert.strictEqual(quiet.touched, 0);
assert.strictEqual(quiet.inventory.practiced.length, 0);
assert.strictEqual(quiet.inventory.learned.length, 0);
assert.strictEqual(quiet.inventory.weak.length, 0);
assert.ok(quiet.email.indexOf("@") === -1, "missing directory entry does not invent an email");
assert.ok(quiet.summary.indexOf("样本不足") > 0);
assert.ok(quiet.summary.indexOf("已学会") === -1);
assert.ok(quiet.summary.indexOf("待复习数量 0 个") > 0);
assert.ok(!/0分/.test(quiet.summary));
assert.ok(sentenceCount(quiet.summary) >= 2 && sentenceCount(quiet.summary) <= 4, quiet.summary);
assert.strictEqual(api.studentChartSpecs(quiet).modes.empty, true);
assert.strictEqual(api.studentChartSpecs(quiet).accuracy.empty, true);
assert.deepStrictEqual(board.groups.map(function (group) { return group.label; }), ["1", "未填班级"]);
assert.strictEqual(board.groups[0].students[0].name, "小王");
assert.strictEqual(board.groups[1].students.length, 1);
const classOne = api.classPack(board, "1", now);
assert.strictEqual(classOne.filename, "聚光单词-学情-1-2026-10-24.zip");
assert.strictEqual(classOne.count, 1);
const classOneText = Buffer.from(classOne.bytes).toString("utf8");
assert.ok(classOneText.indexOf("小王") > 0);
assert.ok(classOneText.indexOf("student-b") === -1);
const unfiled = api.classPack(board, "", now);
assert.ok(unfiled.filename.indexOf("未填班级") > 0);
assert.strictEqual(unfiled.count, 1);
assert.ok(Buffer.from(unfiled.bytes).toString("utf8").indexOf("小王") === -1);

const commonRows = api.vocabCommonality([
  { name: "小甲", email: "jia@school.com", id: "u-jia", inventory: { practiced: [{ word: "shared", gloss: "共享" }, { word: "solo-a", gloss: "甲独" }], learned: [{ word: "shared" }], weak: [] } },
  { name: "小乙", email: "yi@school.com", id: "u-yi", inventory: { practiced: [{ word: "shared", gloss: "共享" }, { word: "shared", gloss: "共享" }, { word: "solo-b", gloss: "乙独" }], learned: [], weak: [{ word: "shared" }] } },
  { name: "小丙", email: "bing@school.com", id: "u-bing", inventory: { practiced: [{ word: "shared", gloss: "共享" }], learned: [], weak: [] } },
], 12);
assert.strictEqual(commonRows.length, 1, "shared words are preferred when multiple learners have inventory");
assert.strictEqual(commonRows[0].word, "shared");
assert.strictEqual(commonRows[0].practiced, 3);
assert.strictEqual(commonRows[0].mastered, 1);
assert.strictEqual(commonRows[0].learning, 1);
assert.strictEqual(commonRows[0].weak, 1);
assert.strictEqual(commonRows[0].weak + commonRows[0].learning + commonRows[0].mastered, commonRows[0].practiced);
assert.deepStrictEqual(commonRows[0].weakNames, ["小乙"]);
assert.ok(JSON.stringify(commonRows).indexOf("school.com") === -1 && JSON.stringify(commonRows).indexOf("u-yi") === -1);

const empty = api.buildBoard([], [], [], now);
assert.strictEqual(empty.empty, true);
assert.strictEqual(empty.kpis.students, 0);
assert.strictEqual(empty.kpis.active7, 0);
assert.strictEqual(empty.kpis.mastery, null);
assert.strictEqual(empty.kpis.weak, 0);
assert.deepStrictEqual(empty.activity.counts, [0, 0, 0, 0, 0, 0, 0]);

function axisById(list, id) {
  return list.filter(function (row) { return row.id === id; })[0];
}

function sentenceCount(text) {
  return String(text || "").split("。").filter(function (part) { return part.trim(); }).length;
}

function svgByChart(html, name) {
  const key = 'data-chart="' + name + '"';
  const at = html.indexOf(key);
  assert.ok(at > 0, name + " svg");
  const start = html.lastIndexOf("<svg", at);
  const end = html.indexOf("</svg>", at);
  return html.slice(start, end + 6);
}

const dueMix = api.answerModeMix([
  { event_type: "vocab.due_review", headword: "cat", payload: { task_direction: "meaning" } },
  { event_type: "vocab.answer_wrong", headword: "cat", payload: { task_direction: "spelling" } },
]);
assert.deepStrictEqual(dueMix.labels, ["拼写"]);
assert.deepStrictEqual(dueMix.counts, [1]);
const practiceMix = api.studentModeMix([], { practice: { meaning: { n: 8, good: 6 }, spelling: { n: 2, good: 1 } } });
assert.strictEqual(practiceMix.basis, "practice");
assert.deepStrictEqual(practiceMix.labels, ["看英选义", "拼写"]);
assert.deepStrictEqual(practiceMix.counts, [8, 2]);
const dueSaved = api.studentModeMix([
  { event_type: "vocab.due_review", headword: "cat", payload: {} },
], { practice: { meaning: { n: 6, good: 5 } } });
assert.deepStrictEqual(dueSaved.labels, ["看英选义"]);
assert.strictEqual(dueSaved.basis, "practice");

assert.strictEqual(api.axisOf({
  event_type: "vocab.answer_correct",
  headword: "be able to",
  payload: { task_direction: "meaning", evidence_kind: "mc_recognition" },
}), "collocation");
assert.strictEqual(api.axisOf({
  event_type: "vocab.answer_correct",
  headword: "cat",
  evidence_kind: "typed_spelling",
  payload: {},
}), "production");
assert.strictEqual(api.axisOf({
  event_type: "vocab.answer_wrong",
  headword: "cat",
  payload: { task_direction_detail: "cloze" },
}), "production");
assert.strictEqual(api.axisOf({ event_type: "vocab.due_review", headword: "cat", payload: {} }), "");
assert.strictEqual(api.axisOf({
  event_type: "vocab.answer_correct",
  headword: "cat",
  payload: { task_direction: "meaning" },
}), "recognition");
assert.strictEqual(api.modeLabel({
  event_type: "vocab.answer_correct",
  payload: { task_direction: "meaning" },
}), "看英选义");
assert.strictEqual(api.modeLabel({
  event_type: "vocab.answer_wrong",
  payload: { task_direction: "spelling" },
}), "拼写");
assert.strictEqual(api.modeLabel({
  event_type: "vocab.answer_correct",
  evidence_kind: "mc_production",
  payload: { task_direction: "form" },
}), "看义产出");

function answer(type, word, payload) {
  return { learner_id: "rich", event_type: type, headword: word, payload: payload || {}, created_at: now.toISOString() };
}

const richEvents = [
  answer("vocab.answer_correct", "alpha", { task_direction: "recognition", task_direction_detail: "meaning" }),
  answer("vocab.answer_correct", "beta", { task_direction: "meaning", evidence_kind: "mc_recognition" }),
  answer("vocab.answer_correct", "gamma", { evidence_kind: "mc_recognition" }),
  answer("vocab.answer_correct", "delta", { task_direction_detail: "meaning" }),
  answer("vocab.answer_wrong", "epsilon", { task_direction: "meaning" }),
  answer("vocab.answer_correct", "be able to", { task_direction: "meaning" }),
  answer("vocab.answer_correct", "be afraid of", { task_direction: "form" }),
  answer("vocab.answer_correct", "look after", { evidence_kind: "typed_spelling" }),
  answer("vocab.answer_correct", "be good at", { task_direction: "collocation" }),
  answer("vocab.answer_wrong", "be angry with", { task_direction_detail: "phrase" }),
];

const richSave = {
  track: "zhongkao",
  profile: { name: "小李", cls: "2" },
  practice: { meaning: { n: 20, good: 20 }, spelling: { n: 20, good: 20 } },
  cards: {
    "z|0::alpha": { state: "review", interval: 2, mastery: 3, mastered: true, correct: 4, wrong: 0, reps: 4 },
    "z|0::beta": { state: "review", interval: 2, mastery: 3, mastered: true, correct: 3, wrong: 0, reps: 4 },
    "z|0::gamma": { state: "review", interval: 2, mastery: 3, mastered: true, correct: 3, wrong: 0, reps: 4 },
    "z|0::delta": { state: "review", interval: 2, mastery: 3, mastered: true, correct: 2, wrong: 0, reps: 3 },
    "z|0::cat": {
      state: "learning",
      interval: 0,
      mastery: 0.5,
      correct: 1,
      wrong: 0,
      reps: 1,
      spelling: {
        typed: { correct: 3, wrong: 2, unknown: 0 },
        mc: { correct: 9, wrong: 0, unknown: 0 },
      },
    },
  },
  daily: { "2026-10-20": { c: 4, w: 1, rc: 4, rw: 1, n: 0, unk: 0 } },
};
const rich = api.buildBoard([{ user_id: "rich", updated_at: now.toISOString(), save: richSave }], richEvents, [
  { user_id: "rich", masked_email: "lihua@school.com" },
], now);
const li = rich.students[0];
assert.strictEqual(li.name, "小李");
assert.strictEqual(axisById(li.abilities, "recognition").score, 80);
assert.strictEqual(axisById(li.abilities, "recognition").basis, "events");
assert.strictEqual(axisById(li.abilities, "recognition").n, 5);
assert.strictEqual(axisById(li.abilities, "collocation").score, 80);
assert.strictEqual(axisById(li.abilities, "collocation").n, 5);
assert.strictEqual(axisById(li.abilities, "production").score, 60);
assert.strictEqual(axisById(li.abilities, "production").basis, "typed");
assert.strictEqual(axisById(li.abilities, "retention").score, 80);
assert.strictEqual(axisById(li.abilities, "retention").basis, "retention");
assert.ok(li.summary.indexOf("5 次答题") > 0);
assert.ok(li.summary.indexOf("10 次练习事件") > 0);
assert.ok(li.summary.indexOf("小李") === 0);
assert.ok(li.summary.indexOf("已学会") === -1);
assert.ok(li.summary.indexOf("待复习数量 5 个") > 0);
assert.ok(li.summary.indexOf("80分") > 0);
assert.ok(li.summary.indexOf("lihua@") === -1);
assert.ok(li.summary.indexOf("rich") === -1);
assert.ok(sentenceCount(li.summary) >= 2 && sentenceCount(li.summary) <= 4, li.summary);
assert.ok(li.modes.labels.indexOf("看英选义") >= 0);
assert.ok(li.modes.labels.indexOf("搭配") >= 0);
assert.ok(li.accuracy.scores.indexOf(80) >= 0);
assert.ok(li.accuracy.scores.some(function (score) { return score == null; }), "thin days stay null beside a real 80");
const richSpecs = api.studentChartSpecs(li);
assert.strictEqual(richSpecs.radar.data[0], 80);
assert.ok(richSpecs.radar.data.indexOf(null) === -1, "小李 has a sample on every axis");
assert.strictEqual(richSpecs.modes.empty, false);
assert.strictEqual(richSpecs.accuracy.empty, false);
assert.ok(richSpecs.accuracy.data.indexOf(80) >= 0);
assert.ok(richSpecs.accuracy.data.some(function (score) { return score == null; }));
assert.ok(richSpecs.activity.eventData, "daily answers and practice events both draw");

const csv = api.classCsv(rich);
assert.ok(csv.indexOf("今日练习量") === -1, "class csv does not gain a roster column");
assert.ok(csv.indexOf("姓名,邮箱,班级,词库") === 0);
assert.ok(csv.split("\n")[0].split(",").indexOf("进度指数") >= 0, "export keeps 进度指数");
assert.strictEqual(csv.split("\n")[0].split(",").indexOf("正确率"), -1, "roster accuracy stays off the export");
assert.ok(csv.indexOf("待复习数量") > 0);
assert.ok(csv.indexOf("已学会") === -1, "class csv does not say 已学会");
const csvHeaders = csv.split("\n")[0].split(",");
const csvCells = csv.split("\n")[1].split(",");
assert.strictEqual(csvCells[csvHeaders.indexOf("待复习数量")], "5");
assert.ok(csv.indexOf("小李") > 0);
assert.ok(csv.indexOf("li***@school.com") > 0);
assert.ok(csv.indexOf("lihua@school.com") === -1);
assert.ok(csv.indexOf("rich") === -1);
assert.ok(csv.indexOf("80") > 0);
const quoted = api.classCsv({ students: [{ name: "=1+1", email: "a***@x.com", abilities: [], weak: [], line: [], mastery: null }] });
assert.ok(quoted.indexOf("'=1+1") > 0);

const page = api.studentReportHtml(li, "2026-10-24");
assert.ok((page.match(/<svg/g) || []).length >= 5, "radar, activity, mastery, mix, accuracy");
assert.ok(page.indexOf("学情雷达") > 0);
assert.ok(page.indexOf("近7日") > 0);
assert.ok(page.indexOf("掌握度") > 0);
assert.ok(page.indexOf("题型占比") > 0);
assert.ok(page.indexOf("近7日正确率") > 0);
assert.ok(page.indexOf("进度指数仅对已练卡片作阶段折算，不是正确率") > 0, "parent page still explains 进度指数");
assert.ok(page.indexOf("简短评价") > 0);
assert.ok(page.indexOf(li.summary) > 0);
assert.ok(page.indexOf("薄弱词") > 0);
assert.ok(page.indexOf("已练习") > 0 && page.indexOf("<h2>熟练（") > 0 && page.indexOf("不熟练") > 0, "parent page lists all three buckets");
assert.ok(page.indexOf("已学会") === -1, "parent page does not say 已学会");
assert.ok(page.indexOf("待复习数量") > 0);
assert.ok(page.indexOf("今日练习量") === -1, "parent pack keeps its standing report and does not add the roster column");
assert.ok(page.indexOf('width="360" height="300"') > 0, "radar svg has an explicit size so a parent page still paints it");
assert.ok(page.indexOf("看英选义") > 0);
assert.ok(page.indexOf("不画成0") === -1, "a real accuracy series is drawn");
assert.ok(page.indexOf(">80<") > 0, "accuracy point is labeled on the static chart");
assert.ok(page.indexOf("rgba(46,111,196,.22)") > 0, "full sample draws the radar shape");
assert.ok(page.indexOf('class="chart wide"') > 0);
assert.ok(page.indexOf('data-chart="modes"') > 0);
assert.ok(page.indexOf('data-chart="accuracy"') > 0);
assert.ok(svgByChart(page, "accuracy").indexOf("<circle") > 0, "a real accuracy day is a point on the ZIP chart");
assert.ok(svgByChart(page, "modes").indexOf("看英选义") > 0);
assert.ok(page.indexOf("li***@school.com") > 0);
assert.ok(page.indexOf("lihua@school.com") === -1);
assert.ok(page.indexOf("<script") === -1);
assert.ok(page.indexOf("rich") === -1);
const thinPage = api.studentReportHtml(student, "2026-10-24");
assert.ok(thinPage.indexOf(student.summary) > 0);
assert.ok(thinPage.indexOf("样本不足") > 0);
assert.ok(thinPage.indexOf("不画成0") > 0);
assert.ok(thinPage.indexOf('data-chart="modes"') > 0);
assert.ok(thinPage.indexOf('data-chart="accuracy"') > 0);
const thinAccuracy = svgByChart(thinPage, "accuracy");
assert.ok(thinAccuracy.indexOf("<circle") === -1, "days under 5 attempts are gaps, not zero dots");
assert.ok(thinAccuracy.indexOf(">100<") > 0, "accuracy chart still draws the 0–100 axis");
const thinModes = svgByChart(thinPage, "modes");
assert.ok(thinModes.indexOf("看英选义") > 0);
assert.ok(thinModes.indexOf("到期") === -1);
const quietPage = api.studentReportHtml(quiet, "2026-10-24");
assert.ok(quietPage.indexOf('data-chart="modes"') > 0);
assert.ok(quietPage.indexOf('data-chart="accuracy"') > 0);
assert.ok(svgByChart(quietPage, "modes").indexOf("<circle") > 0, "empty mix is still a chart, with no invented slice count");
assert.ok(svgByChart(quietPage, "accuracy").indexOf("<circle") === -1);
assert.ok(thinPage.indexOf("rgba(46,111,196,.22)") === -1, "thin axes do not invent a radar shape");
assert.ok(thinPage.indexOf("advice") > 0);
assert.ok(thinPage.indexOf("看英选义") > 0);
assert.ok(thinPage.indexOf("<script") === -1);
const escaped = api.studentReportHtml({
  name: "<b>",
  email: "a***@x.com",
  summary: "安全",
  abilities: li.abilities,
  weak: [],
  line: [1],
  lineLabels: ["10-24"],
  masteryBins: [0, 0, 0, 0, 0],
  lineSource: "daily",
}, "2026-10-24");
assert.ok(escaped.indexOf("&lt;b&gt;") > 0);
assert.ok(escaped.indexOf("<b>") === -1);

function zipEntries(buf) {
  const entries = [];
  let o = 0;
  while (o + 30 <= buf.length && buf.readUInt32LE(o) === 0x04034b50) {
    const nameLen = buf.readUInt16LE(o + 26);
    const extraLen = buf.readUInt16LE(o + 28);
    const size = buf.readUInt32LE(o + 18);
    const name = buf.slice(o + 30, o + 30 + nameLen).toString("utf8");
    const start = o + 30 + nameLen + extraLen;
    entries.push({ name: name, data: buf.slice(start, start + size).toString("utf8") });
    o = start + size;
  }
  return entries;
}

function assertReportPack(entries, studentNames) {
  assert.strictEqual(entries.length, studentNames.length, "zip is only one HTML page per student");
  assert.ok(!entries.some(function (entry) {
    return /\.csv$/i.test(entry.name) || entry.name.indexOf("附表") >= 0 || entry.name.indexOf("/") >= 0;
  }), "no spreadsheet, no 附表, no folders");
  assert.ok(!entries.some(function (entry) { return entry.name.indexOf("请先打开") >= 0; }), "no pack index");
  studentNames.forEach(function (name) {
    const page = entries.filter(function (entry) { return entry.name === name + ".html"; })[0];
    assert.ok(page, "missing " + name);
    assert.ok(page.data.indexOf("简短评价") > 0, name);
    assert.ok(page.data.indexOf("待复习数量") > 0, name);
    assert.ok(page.data.indexOf("已学会") === -1, name);
    assert.ok(page.data.indexOf("学情雷达") > 0, name);
    assert.ok(page.data.indexOf("题型占比") > 0, name);
    assert.ok(page.data.indexOf("近7日正确率") > 0, name);
    assert.ok(page.data.indexOf("掌握度") > 0, name);
    assert.ok(page.data.indexOf("<svg") > 0, name);
    assert.ok(page.data.indexOf("<script") === -1, name);
  });
}

const classOneEntries = zipEntries(Buffer.from(classOne.bytes));
assertReportPack(classOneEntries, ["小王"]);
assert.strictEqual(classOneEntries[0].name, "小王.html");
assert.ok(classOneEntries[0].data.indexOf("学员2") === -1);
assert.ok(classOneEntries[0].data.indexOf("小王") > 0);
assert.ok(classOneEntries[0].data.indexOf("student-b") === -1);

const zip = Buffer.from(api.classZip(board, now));
assert.strictEqual(zip[0], 0x50);
assert.strictEqual(zip[1], 0x4b);
const entries = zipEntries(zip);
assertReportPack(entries, ["小王", "学员2"]);
const zipText = zip.toString("utf8");
assert.ok(zipText.indexOf("班级学情.csv") === -1);
assert.ok(zipText.indexOf("附表") === -1);
assert.ok(zipText.indexOf(".csv") === -1);
assert.ok(zipText.indexOf("请先打开学员报告.html") === -1);
assert.ok(zipText.indexOf("小王.html") > 0);
assert.ok(zipText.indexOf("样本不足") > 0);
assert.ok(zipText.indexOf("简短评价") > 0);
assert.ok(zipText.indexOf("题型占比") > 0);
assert.ok(zipText.indexOf("近7日正确率") > 0);
assert.ok(zipText.indexOf("不画成0") > 0);
assert.ok(zipText.indexOf("an***@school.com") > 0);
assert.ok(zipText.indexOf("anchor@school.com") === -1);
assert.ok(zipText.indexOf("student-a") === -1);
assert.ok(!/eyJ[A-Za-z0-9_-]{10,}\./.test(zipText));

const escapedPack = zipEntries(Buffer.from(api.classZip({
  students: [{ name: "<b>", email: "a***@x.com", summary: "安全<script>", cls: "2", abilities: [], weak: [], line: [] }],
}, now)));
assert.strictEqual(escapedPack.length, 1);
assert.strictEqual(escapedPack[0].name, "b.html");
assert.ok(escapedPack[0].data.indexOf("&lt;b&gt;") > 0);
assert.ok(escapedPack[0].data.indexOf("<b>") === -1);
assert.ok(escapedPack[0].data.indexOf("<script") === -1);
assert.ok(escapedPack[0].data.indexOf("待复习数量") > 0);

const zeroLearned = api.parentSummary({
  name: "小陈",
  trackLabel: "中考",
  touched: 213,
  learned: 0,
  forget: { due: 10, overdue: 3 },
  abilities: [],
  weak: [],
  active7: false,
});
assert.ok(api.parentSummary.toString().indexOf("已学会") === -1);
assert.ok(zeroLearned.indexOf("已学会") === -1);
assert.ok(zeroLearned.indexOf("已接触 213 张词条卡，待复习数量 13 个") > 0);
assert.strictEqual(api.reviewDueCount({ due: 10, overdue: 3 }), 13);
assert.strictEqual(api.reviewDueCount(null), 0);

const juniorBoard = api.buildBoard([{
  user_id: "junior",
  updated_at: now.toISOString(),
  save: {
    track: "zhongkao",
    profile: { name: "小初", cls: "初三" },
    cards: {
      "z|0::one": { state: "review", interval: 2, mastery: 1, reps: 2, correct: 2, wrong: 0 },
      "z|0::two": { state: "review", interval: 3, mastery: 1, reps: 3, correct: 3, wrong: 0, due: new Date(2026, 9, 23, 8, 0, 0).getTime() },
    },
    daily: {},
  },
}], [], [], now);
const junior = juniorBoard.students[0];
assert.strictEqual(junior.learned, 0, "strict learned flag stays internal");
assert.ok(junior.summary.indexOf("已学会") === -1);
assert.ok(junior.summary.indexOf("待复习数量 2 个") > 0);
const juniorPack = api.classPack(juniorBoard, "初三", now);
assert.strictEqual(juniorPack.count, 1);
assert.strictEqual(juniorPack.filename, "聚光单词-学情-初三-2026-10-24.zip");
const juniorEntries = zipEntries(Buffer.from(juniorPack.bytes));
assert.deepStrictEqual(juniorEntries.map(function (entry) { return entry.name; }), ["小初.html"]);
assert.ok(juniorEntries[0].data.indexOf(junior.summary) > 0);
assert.ok(juniorEntries[0].data.indexOf("待复习数量 2") > 0);
assert.ok(juniorEntries[0].data.indexOf("已学会") === -1);

const phrases = [];
for (let i = 0; i < 5; i++) {
  phrases.push({ event_type: "vocab.answer_correct", headword: "be able to", payload: { task_direction: "meaning" } });
}
const split = api.scoreAbilities({
  events: phrases,
  save: { practice: { meaning: { n: 10, good: 10 } } },
  cards: {},
  touched: 0,
  learned: 0,
  solid: 0,
});
assert.strictEqual(axisById(split, "collocation").score, 100);
assert.strictEqual(axisById(split, "recognition").score, null);

const fromPractice = api.scoreAbilities({
  events: [],
  save: { practice: { meaning: { n: 8, good: 6 }, spelling: { n: 5, good: 2 } }, daily: {} },
  cards: {},
  touched: 0,
  learned: 0,
  solid: 0,
});
assert.strictEqual(axisById(fromPractice, "recognition").score, 75);
assert.strictEqual(axisById(fromPractice, "recognition").basis, "practice");
assert.strictEqual(axisById(fromPractice, "production").score, 40);
assert.strictEqual(axisById(fromPractice, "production").basis, "practice");
assert.strictEqual(axisById(fromPractice, "collocation").score, null);
assert.strictEqual(axisById(fromPractice, "retention").score, null);

const mcOnly = api.scoreAbilities({
  events: [],
  save: {},
  cards: {
    "0::cat": {
      state: "learning",
      reps: 1,
      correct: 0,
      wrong: 0,
      spelling: { typed: { correct: 0, wrong: 0, unknown: 0 }, mc: { correct: 8, wrong: 1, unknown: 0 } },
    },
  },
  touched: 1,
  learned: 0,
  solid: 0,
});
assert.strictEqual(axisById(mcOnly, "production").score, null);

const phraseCard = api.scoreAbilities({
  events: [],
  save: {},
  cards: {
    "z|1::be able to": { state: "learning", reps: 5, correct: 4, wrong: 1, unknown: 0, mastery: 1 },
  },
  touched: 1,
  learned: 0,
  solid: 0,
});
assert.strictEqual(axisById(phraseCard, "collocation").score, 80);
assert.strictEqual(axisById(phraseCard, "collocation").basis, "cards");
assert.strictEqual(axisById(phraseCard, "recognition").score, null);

const zeroed = api.scoreAbilities({
  events: [],
  save: { daily: {} },
  cards: {},
  touched: 5,
  learned: 0,
  solid: 0,
});
assert.strictEqual(axisById(zeroed, "retention").score, 0);
assert.strictEqual(axisById(zeroed, "retention").basis, "solid");

const reviewEvents = [];
for (let r = 0; r < 4; r++) {
  reviewEvents.push({
    event_type: "vocab.answer_correct",
    headword: "cat",
    payload: { review_interval_days: 2, task_direction: "form" },
  });
}
reviewEvents.push({
  event_type: "vocab.answer_wrong",
  headword: "cat",
  payload: { review_interval_days: 2, task_direction: "form" },
});
const fromReview = api.scoreAbilities({
  events: reviewEvents,
  save: { daily: { "2026-10-01": { rc: 1, rw: 0 } } },
  cards: {},
  touched: 0,
  learned: 0,
  solid: 0,
});
assert.strictEqual(axisById(fromReview, "retention").score, 80);
assert.strictEqual(axisById(fromReview, "retention").basis, "review-events");
assert.strictEqual(axisById(fromReview, "production").score, 80);

const dailyWins = api.scoreAbilities({
  events: reviewEvents,
  save: { daily: { "2026-10-01": { rc: 5, rw: 0 } } },
  cards: {},
  touched: 0,
  learned: 0,
  solid: 0,
});
assert.strictEqual(axisById(dailyWins, "retention").score, 100);
assert.strictEqual(axisById(dailyWins, "retention").basis, "retention");

const fourRight = api.accuracySeries({ daily: { "2026-10-24": { c: 4, w: 0, unk: 0 } } }, [], now);
assert.ok(fourRight.scores.every(function (score) { return score == null; }), "4 correct answers are not a 100");
const fiveRight = api.accuracySeries({ daily: { "2026-10-24": { c: 5, w: 0, unk: 0 } } }, [], now);
assert.strictEqual(fiveRight.scores[fiveRight.scores.length - 1], 100);
const fiveMiss = [];
for (let m = 0; m < 5; m++) {
  fiveMiss.push({
    learner_id: "miss",
    event_type: "vocab.answer_wrong",
    headword: "cat",
    payload: { task_direction: "meaning" },
    created_at: now.toISOString(),
  });
}
const missBoard = api.buildBoard([{
  user_id: "miss",
  updated_at: now.toISOString(),
  save: { profile: { name: "小周" }, cards: {}, daily: {} },
}], fiveMiss, [], now);
const zhou = missBoard.students[0];
assert.ok(zhou.accuracy.scores.indexOf(0) >= 0, "five wrong answers are a real 0, not a gap");
assert.ok(zhou.summary.indexOf("0分") > 0);
assert.ok(zhou.summary.indexOf("样本不足") > 0);
assert.ok(zhou.summary.indexOf("已学会") === -1);
assert.ok(zhou.summary.indexOf("待复习数量 0 个") > 0);
assert.ok(sentenceCount(zhou.summary) >= 2 && sentenceCount(zhou.summary) <= 4, zhou.summary);
assert.strictEqual(api.studentChartSpecs(zhou).accuracy.empty, false);
assert.ok(api.studentChartSpecs(zhou).accuracy.data.indexOf(0) >= 0);
const zhouPage = api.studentReportHtml(zhou, "2026-10-24");
assert.ok(zhouPage.indexOf("不画成0") === -1);
assert.ok(zhouPage.indexOf(zhou.summary) > 0);

const report = api.decodeReport("QMR1." + Buffer.from(JSON.stringify({
  v: 1, n: "a", k: "c", at: "2026-01-01", tr: { core: [1, 10, [1]] }, wk: [["cat", "猫", 2]],
}), "utf8").toString("base64"));
assert.strictEqual(report.n, "a");
assert.strictEqual(api.totals(report).learned, 1);

const networkErr = { name: "TypeError", message: "TypeError: Failed to fetch" };
assert.strictEqual(api.isRetryableLoadError(networkErr), true);
assert.ok(api.boardLoadMessage(networkErr).indexOf("teacher_read.sql") === -1);
assert.ok(api.boardLoadMessage(networkErr).indexOf("只能看到自己的进度") === -1);
assert.ok(api.boardLoadMessage(networkErr).indexOf("网络中断") > 0);
const missingFn = { code: "PGRST202", message: "Could not find the function public.teacher_class_board" };
assert.strictEqual(api.isRetryableLoadError(missingFn), false);
assert.ok(api.boardLoadMessage(missingFn).indexOf("teacher_read.sql") > 0);
assert.strictEqual(api.isNotTeacherError({ message: "not_teacher", code: "42501" }), true);
assert.strictEqual(api.isRetryableLoadError({ message: "not_teacher", code: "42501" }), false);

const packed = api.normalizeClassPayload({
  progress: progress,
  events: events,
  directory: [{ user_id: "student-a", masked_email: "anchor@school.com" }],
});
assert.strictEqual(api.buildBoard(packed.progress, packed.events, packed.directory, now).kpis.students, 2);
assert.throws(function () { api.normalizeClassPayload(null); }, /班级汇总格式不对/);

let attempts = 0;
api.readClassPayload({
  rpc: function () {
    attempts += 1;
    if (attempts < 3) return Promise.resolve({ error: networkErr });
    return Promise.resolve({ data: { progress: [], events: [], directory: [] } });
  },
}, { delays: [0, 0, 0], wait: function () { return Promise.resolve(); } }).then(function (payload) {
  assert.strictEqual(attempts, 3);
  assert.deepStrictEqual(payload, { progress: [], events: [], directory: [] });
  let once = 0;
  return api.readClassPayload({
    rpc: function () {
      once += 1;
      return Promise.resolve({ error: { message: "not_teacher", code: "42501" } });
    },
  }, { delays: [0, 0, 0], wait: function () { return Promise.resolve(); } }).then(function () {
    throw new Error("student rpc should fail");
  }, function (err) {
    assert.strictEqual(once, 1);
    assert.strictEqual(err.code, "not_teacher");
    const teacher = { app_metadata: { role: "teacher" } };
    const calls = [];
    return api.loadClass({
      rpc: function (name) {
        calls.push(name);
        if (name === "teacher_class_board_overview") {
          return Promise.resolve({ error: { code: "PGRST202", message: "Could not find the function public.teacher_class_board_overview" } });
        }
        return Promise.resolve({
          data: { snapshot_version: "teacher-board-v2", generated_at: now.toISOString(), progress: [], events: [], directory: [] },
        });
      },
    }, teacher).then(function (data) {
      assert.deepStrictEqual(calls, ["teacher_class_board_overview", "teacher_class_board"]);
      assert.strictEqual(data.detailReady, true);
      assert.strictEqual(data.empty, true);
      return api.loadClass({
        rpc: function (name, args) {
          assert.strictEqual(name, "teacher_class_board_overview");
          assert.strictEqual(typeof args.tz_offset_minutes, "number");
          return Promise.resolve({ data: facts });
        },
      }, teacher);
    }).then(function (painted) {
      assert.strictEqual(painted.detailReady, false);
      assert.strictEqual(painted.kpis.students, board.kpis.students);
      assert.strictEqual(painted.kpis.weak, board.kpis.weak);
      let deniedCalls = 0;
      return api.loadClass({
        rpc: function () {
          deniedCalls += 1;
          return Promise.resolve({ error: { message: "not_teacher", code: "42501" } });
        },
      }, teacher).then(function () {
        throw new Error("overview not_teacher should fail");
      }, function (err) {
        assert.strictEqual(deniedCalls, 1);
        assert.strictEqual(err.code, "not_teacher");
        console.log("teacher-dashboard ok");
      });
    });
  });
}).catch(function (err) {
  console.error(err);
  process.exit(1);
});
