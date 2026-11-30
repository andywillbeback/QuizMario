"use strict";

const assert = require("assert");
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const root = path.join(__dirname, "..");
function read(name) {
  return fs.readFileSync(path.join(root, name), "utf8");
}

const api = require("../grok/teacher.js");
const names = require("../grok/profile-name.js");
const core = require("../grok/sync-core.js");
const html = read("grok/teacher.html");
const js = read("grok/teacher.js");
const sql = read("grok/supabase/teacher_assign_class.sql");
const readSql = read("grok/supabase/teacher_read.sql");

assert.ok(html.includes('id="class-drop-bar"'), "roster shows class drop targets");
assert.ok(js.includes("拖到班级"));
assert.ok(html.includes("把学员拖到另一个班级"));
assert.ok(html.includes("触屏请按住左侧「拖」"));
assert.ok(html.includes('class="drag-col"'));
assert.ok(html.includes('src="profile-name.js'), "class move uses the student class-name check");
assert.ok(html.indexOf('src="profile-name.js') < html.indexOf('src="teacher.js'));
assert.ok(html.includes("teacher.js?v=20261130-classmove2"), "teacher.js cache is busted");
assert.ok(html.includes("study-metrics.js?v=20261130-practice-total1"), "lifetime practice metrics stay on the board");
assert.ok(html.includes("总练习量（次）"));
assert.ok(js.includes("data-drag-handle"));
assert.ok(js.includes("teacher_assign_class"));
assert.ok(js.includes("pointerdown") && js.includes("pointermove") && js.includes("pointerup"));
assert.ok(!js.includes("user_metadata"), "the board does not authorize a class move from user_metadata");

assert.strictEqual(names.validateClassName("  乙班  ").cls, "乙班");
assert.strictEqual(api.classIsDroppable("乙班"), true);
assert.strictEqual(api.classIsDroppable(""), false);
assert.strictEqual(api.classIsDroppable("未填班级"), true);

const tooLong = "一二三四五六七八九十一二三四五六七八九十extra";
assert.strictEqual(tooLong.length > 20, true);
assert.strictEqual(api.assignClassArgs("student-a", tooLong).ok, false);
assert.strictEqual(api.assignClassArgs("student-a", tooLong).error, "班级名最多 20 个字。");
assert.strictEqual(api.assignClassArgs("student-a", "   ").ok, false);
assert.strictEqual(api.assignClassArgs("student-a", "  乙班 \n ").cls, undefined);
const args = api.assignClassArgs("student-a", "  乙班  ");
assert.strictEqual(args.ok, true);
assert.strictEqual(args.fn, "teacher_assign_class");
assert.deepStrictEqual(args.args, { student_id: "student-a", class_name: "乙班" });
assert.deepStrictEqual(Object.keys(args.args).sort(), ["class_name", "student_id"]);

function student(id, cls, extra) {
  return Object.assign({
    id: id,
    email: id + "@school.test",
    name: "测试" + id,
    cls: cls,
    touched: 2,
    cards: { keep: true },
    mustPractice: ["keep"],
    practice: { n: 3 },
  }, extra || {});
}

const board = {
  students: [student("student-a", "甲班"), student("student-b", "乙班", { touched: 9 })],
  groups: [],
};
board.groups = api.groupStudents(board.students);
const cards = board.students[0].cards;
const moved = api.applyStudentClassMove(board, "student-a", "乙班");
assert.strictEqual(moved.ok, true);
assert.strictEqual(moved.unchanged, false);
assert.strictEqual(moved.previous, "甲班");
assert.strictEqual(board.students[0].cls, "乙班");
assert.strictEqual(board.students[0].cards, cards, "a class move does not replace the student's other fields");
assert.strictEqual(board.students[0].touched, 2);
assert.deepStrictEqual(board.students[0].mustPractice, ["keep"]);
assert.strictEqual(board.students[1].cls, "乙班");
assert.strictEqual(board.students[1].touched, 9);
assert.deepStrictEqual(board.groups.map(function (group) { return group.key; }), ["乙班"]);
assert.strictEqual(board.groups[0].students.length, 2);
assert.strictEqual(api.applyStudentClassMove(board, "student-a", "乙班").unchanged, true);
assert.strictEqual(api.applyStudentClassMove(board, "missing", "乙班").ok, false);

const sourceCards = { "gaokao|0::apple": { correct: 4, wrong: 1, reps: 4, state: "learning" } };
const source = {
  students: [student("student-a", "甲班")],
  sourcePayload: {
    progress: [{
      user_id: "student-a",
      updated_at: "2026-11-08T00:00:00.000Z",
      source_card_count: 1,
      save: {
        profile: { name: "小林", cls: "甲班" },
        cards: sourceCards,
        practice: { n: 4 },
        mustPractice: ["apple"],
        daily: { "2026-11-08": { c: 1 } },
      },
    }],
  },
};
assert.strictEqual(api.rememberClassOnSource(source, "student-a", "乙班", "2026-11-30T01:02:03.004Z", "2026-11-30T01:02:03.004Z"), true);
const saved = source.sourcePayload.progress[0];
assert.strictEqual(saved.save.profile.cls, "乙班");
assert.strictEqual(saved.save.profile.name, "小林");
assert.strictEqual(saved.save.cards, sourceCards);
assert.deepStrictEqual(saved.save.practice, { n: 4 });
assert.deepStrictEqual(saved.save.mustPractice, ["apple"]);
assert.deepStrictEqual(saved.save.daily, { "2026-11-08": { c: 1 } });
assert.strictEqual(saved.save.updatedAt, "2026-11-30T01:02:03.004Z");
assert.strictEqual(saved.updated_at, "2026-11-30T01:02:03.004Z");
assert.strictEqual(saved.source_card_count, 1);

const stale = {
  students: [student("student-a", "甲班"), student("student-b", "乙班")],
};
const overrides = { "student-a": { cls: "乙班", stamp: 2 } };
const kept = api.reconcileClassMoves(stale, overrides, 1);
assert.strictEqual(kept.changed, true);
assert.strictEqual(stale.students[0].cls, "乙班");
assert.strictEqual(kept.overrides["student-a"].cls, "乙班");
assert.deepStrictEqual(stale.groups.map(function (group) { return group.key; }), ["乙班"]);
const fresh = {
  students: [student("student-a", "甲班"), student("student-b", "乙班")],
};
const trusted = api.reconcileClassMoves(fresh, overrides, 2);
assert.strictEqual(fresh.students[0].cls, "甲班", "a read that started after the move trusts the server");
assert.strictEqual(trusted.overrides["student-a"], undefined);

function save(cls, updatedAt, correct) {
  return {
    updatedAt: updatedAt,
    profile: { name: "小林", cls: cls },
    cards: { a: { correct: correct, wrong: 0, unknown: 0 } },
    practice: { n: correct },
    mustPractice: ["apple"],
  };
}
const base = save("甲班", "2026-11-01T00:00:00.000Z", 1);
const local = save("甲班", "2026-11-30T00:00:00.000Z", 4);
const remote = save("乙班", "2026-11-29T00:00:00.000Z", 1);
const merged = core.reconcile(base, local, remote);
assert.strictEqual(merged.profile.cls, "乙班", "an unedited class takes the newer cloud class");
assert.strictEqual(merged.profile.name, "小林");
assert.strictEqual(merged.cards.a.correct, 4, "practice counts stay with the student");
assert.strictEqual(merged.practice.n, 4);
assert.deepStrictEqual(merged.mustPractice, ["apple"]);
const editedLocal = save("自选班", "2026-11-30T00:00:00.000Z", 4);
assert.strictEqual(core.reconcile(base, editedLocal, remote).profile.cls, "自选班");

assert.ok(sql.includes("function private.teacher_assign_class(student_id uuid, class_name text)"));
assert.ok(sql.includes("function public.teacher_assign_class(student_id uuid, class_name text)"));
assert.ok(sql.includes("security definer"));
assert.ok(sql.includes("auth.jwt() -> 'app_metadata' ->> 'role'"));
assert.ok(sql.includes("auth.uid() is null"));
assert.ok(!/auth\.jwt\(\)\s*->\s*'user_metadata'/.test(sql));
assert.ok(!/jsonb_build_object\('role'/.test(sql), "the class move does not seed a role");
assert.ok(!/raw_app_meta_data/.test(sql));
assert.ok(!/create policy/i.test(sql), "teachers still have no write policy on user_progress");
assert.ok(!/service_role\s*[:=]\s*['"][^'"]+['"]/.test(sql), "the class move SQL must not embed a service_role secret");
assert.ok(!/sb_secret_/.test(sql));
assert.ok(sql.includes("jsonb_set(next_save, '{profile,cls}'"));
assert.ok(sql.includes("jsonb_set(next_save, '{updatedAt}'"));
assert.ok(sql.includes("jsonb_build_object('class_name', cls)"));
assert.ok(sql.includes("(existing - 'profile' - 'updatedAt') is distinct from (next_save - 'profile' - 'updatedAt')"));
assert.ok(sql.includes("class_move_would_change_save"));
assert.ok(sql.includes("char_length(cls) > 20"));
assert.ok(sql.includes("class_name_required"));
assert.ok(sql.includes("student_save_missing"));
assert.ok(/update public\.user_progress\s+set save = next_save/.test(sql));
assert.ok(!/set\s+cards\b/i.test(sql));
const privateFn = sql.slice(sql.indexOf("function private.teacher_assign_class"));
const privateHead = privateFn.slice(0, privateFn.indexOf("as $$"));
assert.ok(privateHead.includes("security definer"));
assert.ok(privateHead.includes("set search_path = ''"));
const publicFn = sql.slice(sql.indexOf("function public.teacher_assign_class"));
const publicHead = publicFn.slice(0, publicFn.indexOf("as $$"));
assert.ok(publicHead.includes("security invoker"));
assert.ok(!publicHead.includes("security definer"));
assert.ok(sql.includes("revoke all on function private.teacher_assign_class(uuid, text) from public"));
assert.ok(sql.includes("revoke all on function private.teacher_assign_class(uuid, text) from anon"));
assert.ok(sql.includes("revoke all on function public.teacher_assign_class(uuid, text) from anon"));
assert.ok(sql.includes("grant usage on schema private to authenticated"));
assert.ok(sql.includes("grant execute on function public.teacher_assign_class(uuid, text) to authenticated"));
assert.ok(sql.includes("if not public.is_teacher()"));
assert.ok(readSql.includes("security invoker"));
assert.ok(!/create policy[\s\S]*?for update[\s\S]*?is_teacher\(\)/i.test(readSql));

assert.strictEqual(api.assignClassMessage({ message: "class_name_required", code: "22023" }), "请填写班级名。");
assert.strictEqual(api.assignClassMessage({ message: "class_name_too_long" }), "班级名最多 20 个字。");
assert.ok(api.assignClassMessage({ code: "PGRST202", message: "Could not find the function public.teacher_assign_class" }).indexOf("teacher_assign_class.sql") > 0);
assert.strictEqual(api.assignClassMessage({ message: "not_teacher", code: "42501" }), api.DENIED_MESSAGE);

function classList() {
  const set = new Set();
  return {
    add: function (c) { set.add(c); },
    remove: function (c) { set.delete(c); },
    toggle: function (c, on) {
      if (on === undefined) { if (set.has(c)) set.delete(c); else set.add(c); }
      else if (on) set.add(c); else set.delete(c);
      return set.has(c);
    },
    contains: function (c) { return set.has(c); },
  };
}

async function settle() {
  for (let i = 0; i < 40; i++) await Promise.resolve();
}

(async function dragBoard() {
  const progress = [
    {
      user_id: "student-a",
      updated_at: "2026-11-08T00:00:00.000Z",
      source_card_count: 1,
      save: {
        track: "gaokao",
        updatedAt: "2026-11-08T00:00:00.000Z",
        profile: { name: "小林", cls: "甲班" },
        cards: { "gaokao|0::apple": { correct: 2, wrong: 0, reps: 2, state: "learning", mastery: 1 } },
        practice: { n: 2 },
        mustPractice: ["apple"],
      },
    },
    {
      user_id: "student-b",
      updated_at: "2026-11-08T00:00:00.000Z",
      source_card_count: 1,
      save: {
        track: "gaokao",
        updatedAt: "2026-11-08T00:00:00.000Z",
        profile: { name: "小周", cls: "乙班" },
        cards: { "gaokao|0::apple": { correct: 1, wrong: 0, reps: 1, state: "learning", mastery: 1 } },
        practice: { n: 1 },
        mustPractice: ["apple"],
      },
    },
  ];
  const calls = [];
  let failAssign = true;
  const timers = new Map();
  let timerKey = 0;
  const els = {};
  function makeNode(id) {
    return els[id] || (els[id] = {
      id: id,
      hidden: false,
      textContent: "",
      innerHTML: "",
      value: "",
      style: {},
      classList: classList(),
      listeners: {},
      setPointerCapture: function () {},
      addEventListener: function (type, fn) {
        (this.listeners[type] || (this.listeners[type] = [])).push(fn);
      },
      getAttribute: function () { return null; },
      closest: function () { return null; },
      querySelector: function () { return null; },
      appendChild: function (node) { if (node && node.id) els[node.id] = node; },
      remove: function () { delete els[id]; },
    });
  }
  function el(id) {
    if (["btn-parse", "codes", "login-form"].indexOf(id) >= 0) return null;
    return makeNode(id);
  }
  function row(attrs, parts) {
    return {
      attrs: attrs,
      classList: classList(),
      getAttribute: function (key) {
        return Object.prototype.hasOwnProperty.call(attrs, key) ? String(attrs[key]) : null;
      },
      closest: function (sel) {
        for (let i = 0; i < parts.length; i++) if (sel.indexOf(parts[i]) >= 0) return this;
        return null;
      },
    };
  }
  const studentA = row(
    { "data-id": "student-a", "data-class-key": "甲班" },
    ["student-row", "data-id", "data-class-key"]
  );
  const handle = {
    classList: classList(),
    getAttribute: function () { return null; },
    closest: function (sel) {
      if (sel.indexOf("data-drag-handle") >= 0) return handle;
      if (sel.indexOf("student-row") >= 0 || sel.indexOf("data-id") >= 0 || sel.indexOf("data-class-key") >= 0) return studentA;
      return null;
    },
  };
  const classB = row(
    { "data-class-key": "乙班", "data-droppable": "1" },
    ["class-row", "data-class-key"]
  );
  let under = null;
  const user = { id: "teacher", app_metadata: { role: "teacher" } };
  const client = {
    auth: {
      getSession: async function () { return { data: { session: { user: user } } }; },
      onAuthStateChange: function () {},
    },
    rpc: async function (name, args) {
      calls.push({ name: name, args: args || null });
      if (name === "teacher_assign_class") {
        if (failAssign) return { error: { message: "class_name_required", code: "22023" } };
        const found = progress.filter(function (item) { return item.user_id === args.student_id; })[0];
        const before = {
          cards: JSON.stringify(found.save.cards),
          practice: JSON.stringify(found.save.practice),
          mustPractice: JSON.stringify(found.save.mustPractice),
          name: found.save.profile.name,
        };
        found.save.profile.cls = args.class_name;
        found.save.updatedAt = "2026-11-30T01:02:03.004Z";
        found.updated_at = "2026-11-30T01:02:03.004Z";
        assert.strictEqual(JSON.stringify(found.save.cards), before.cards);
        assert.strictEqual(JSON.stringify(found.save.practice), before.practice);
        assert.strictEqual(JSON.stringify(found.save.mustPractice), before.mustPractice);
        assert.strictEqual(found.save.profile.name, before.name);
        return {
          data: {
            user_id: args.student_id,
            cls: args.class_name,
            updatedAt: found.save.updatedAt,
            updated_at: found.updated_at,
            unchanged: false,
          },
        };
      }
      return {
        data: {
          snapshot_version: "teacher-board-v2",
          generated_at: "2026-11-08T00:00:00.000Z",
          event_since: "2026-10-25T00:00:00.000Z",
          progress: progress,
          events: [],
          directory: [],
        },
      };
    },
  };
  const context = {
    QMTeacherCore: api,
    QuizMarioProfileName: names,
    QuizMarioSyncCore: core,
    QuizMarioCloudClient: { client: function () { return client; }, isConfigured: function () { return true; } },
    console: console,
    Date: Date,
    Promise: Promise,
    JSON: JSON,
    Object: Object,
    Array: Array,
    Math: Math,
    Number: Number,
    String: String,
    Error: Error,
    isFinite: isFinite,
    navigator: { onLine: true },
    document: {
      visibilityState: "visible",
      getElementById: el,
      createElement: function () { return makeNode("class-drag-ghost"); },
      body: { classList: classList(), appendChild: function (node) { if (node && node.id) els[node.id] = node; } },
      addEventListener: function () {},
      elementFromPoint: function () { return under; },
      querySelectorAll: function () { return []; },
    },
    addEventListener: function () {},
    setTimeout: function (fn, ms) {
      const id = ++timerKey;
      timers.set(id, { fn: fn, ms: ms });
      return id;
    },
    clearTimeout: function (id) { timers.delete(id); },
  };
  context.window = context;
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(path.join(root, "grok/teacher.js"), "utf8"), context);
  await settle();
  assert.ok(els["student-body"].innerHTML.indexOf("甲班") > 0, "both classes paint before a move");
  assert.ok(els["student-body"].innerHTML.indexOf("乙班") > 0);
  assert.ok(els["class-drop-bar"].innerHTML.indexOf("甲班") > 0);
  assert.ok(els["class-drop-bar"].innerHTML.indexOf("乙班") > 0);
  assert.ok(els["student-body"].innerHTML.indexOf('data-drag-handle="1"') > 0);

  function fire(type, target, x, y, pointerType) {
    const ev = {
      type: type,
      target: target,
      clientX: x,
      clientY: y,
      pointerId: 1,
      pointerType: pointerType || "mouse",
      button: 0,
      preventDefault: function () {},
    };
    (els["student-body"].listeners[type] || []).forEach(function (fn) { fn(ev); });
  }

  const before = calls.length;
  under = studentA;
  fire("pointerdown", studentA, 0, 0, "touch");
  fire("pointermove", studentA, 0, 40, "touch");
  fire("pointerup", studentA, 0, 40, "touch");
  await settle();
  assert.strictEqual(calls.length, before, "a touch on the row, not the handle, does not move a student");

  under = classB;
  fire("pointerdown", handle, 0, 0, "touch");
  fire("pointermove", handle, 30, 0, "touch");
  fire("pointerup", handle, 30, 0, "touch");
  await settle();
  function plain(value) { return JSON.parse(JSON.stringify(value)); }
  const failed = calls.filter(function (call) { return call.name === "teacher_assign_class"; });
  assert.strictEqual(failed.length, 1);
  assert.deepStrictEqual(plain(failed[0].args), { student_id: "student-a", class_name: "乙班" });
  assert.ok(String(els["cloud-status"].textContent).indexOf("请填写班级名") >= 0);
  assert.ok(els["student-body"].innerHTML.indexOf(">甲班<") > 0, "a rejected move puts the student back");
  assert.strictEqual(progress[0].save.profile.cls, "甲班");
  assert.strictEqual(progress[0].save.cards["gaokao|0::apple"].correct, 2);

  failAssign = false;
  const seen = calls.length;
  under = classB;
  fire("pointerdown", studentA, 10, 10, "mouse");
  fire("pointermove", studentA, 10, 40, "mouse");
  fire("pointerup", studentA, 10, 40, "mouse");
  await settle();
  const wrote = calls.slice(seen).filter(function (call) { return call.name === "teacher_assign_class"; });
  assert.strictEqual(wrote.length, 1);
  assert.deepStrictEqual(Object.keys(plain(wrote[0].args)).sort(), ["class_name", "student_id"]);
  assert.strictEqual(plain(wrote[0].args).class_name, "乙班");
  assert.ok(calls.slice(seen).some(function (call) { return call.name === "teacher_class_board_overview"; }), "the next board read follows the write");
  assert.ok(els["student-body"].innerHTML.indexOf(">甲班<") === -1, "an emptied class group disappears");
  assert.ok(els["class-drop-bar"].innerHTML.indexOf("甲班") === -1);
  assert.ok(els["student-body"].innerHTML.indexOf(">乙班<") > 0);
  assert.ok(els["student-body"].innerHTML.indexOf("小林") > 0);
  assert.ok(els["student-body"].innerHTML.indexOf("小周") > 0);
  assert.strictEqual(progress[0].save.profile.cls, "乙班");
  assert.strictEqual(progress[0].save.cards["gaokao|0::apple"].correct, 2);
  assert.deepStrictEqual(progress[0].save.mustPractice, ["apple"]);
  assert.strictEqual(progress[0].save.practice.n, 2);
  console.log("teacher-class-move ok");
})().catch(function (err) {
  console.error(err);
  process.exitCode = 1;
});
