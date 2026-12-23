// Tests for 錯題複習.
//
// The set is derived from stored submissions, so the rules that decide what counts
// as a miss are the whole feature: only the latest attempt, an unanswered question
// is not a wrong answer, and a question clears after three right answers days apart.
import assert from "node:assert/strict";
import { drillQueue, latestAttempts, nextDrillRecord, practiceQuestions, weakQuestions } from "../src/weakQuestions.js";

const failures = [];
const check = (name, fn) => {
  try {
    fn();
  } catch (error) {
    failures.push({ name, message: error.message });
  }
};

const exam = {
  id: "monthly-01",
  title: "115/07 月檢核",
  kind: "monthly",
  questions: [
    { id: "q1", section: "文字・語彙", prompt: "一", options: ["a", "b"], answer: 0, explanationZh: "" },
    { id: "q2", section: "文法", prompt: "二", options: ["a", "b"], answer: 1, explanationZh: "" },
    { id: "q3", section: "読解", prompt: "三", options: ["a", "b"], answer: 0, explanationZh: "" },
    { id: "q4", section: "聴解", prompt: "四", options: ["a", "b"], answer: 1, explanationZh: "" },
  ],
};
const attempt = (id, answers, completedAt) => ({
  id,
  assessmentId: "monthly-01",
  answers,
  completedAt,
});

check("a wrong answer lands in the set, a right one does not", () => {
  const set = weakQuestions({ assessments: [exam], results: [attempt("a", { 0: 1, 1: 1 }, "2026-08-01T10:00:00Z")] });
  assert.equal(set.total, 1);
  assert.equal(set.wrong[0].question.id, "q1");
  assert.equal(set.wrong[0].picked, 1, "records what the learner actually chose");
});

check("an unanswered question is not a wrong answer", () => {
  // Submitting early leaves blanks; drilling questions never seen is not 錯題.
  const set = weakQuestions({ assessments: [exam], results: [attempt("a", { 0: 1 }, "2026-08-01T10:00:00Z")] });
  assert.equal(set.total, 1);
  assert.equal(set.unanswered, 3);
});

check("only the latest attempt counts", () => {
  const set = weakQuestions({ assessments: [exam], results: [
    attempt("first", { 0: 1, 1: 0, 2: 1, 3: 0 }, "2026-08-01T10:00:00Z"),
    attempt("second", { 0: 0, 1: 1, 2: 1, 3: 1 }, "2026-08-09T10:00:00Z"),
  ] });
  assert.equal(set.total, 1, "the retake fixed three of the four");
  assert.equal(set.wrong[0].question.id, "q3");
});

check("latestAttempts picks by timestamp, not by arrival order", () => {
  const latest = latestAttempts([
    attempt("new", {}, "2026-08-09T10:00:00Z"),
    attempt("old", {}, "2026-08-01T10:00:00Z"),
  ]);
  assert.equal(latest.get("monthly-01").id, "new");
});

const cleared = (id) => ({ id, correct: true, updatedAt: "2026-08-02T10:00:00Z" });

check("a cleared question leaves the set", () => {
  const results = [attempt("a", { 0: 1, 1: 0 }, "2026-08-01T10:00:00Z")];
  assert.equal(weakQuestions({ assessments: [exam], results }).total, 2);
  assert.equal(weakQuestions({ assessments: [exam], results, drills: ["q1"].map(cleared) }).total, 1);
  assert.equal(weakQuestions({ assessments: [exam], results, drills: ["q1", "q2"].map(cleared) }).total, 0);
});

check("a result for an assessment that no longer exists is ignored", () => {
  const orphan = { id: "x", assessmentId: "monthly-99", answers: { 0: 1 }, completedAt: "2026-08-01T10:00:00Z" };
  assert.equal(weakQuestions({ assessments: [exam], results: [orphan] }).total, 0);
});

check("the set is grouped by section in paper order", () => {
  const set = weakQuestions({ assessments: [exam], results: [attempt("a", { 0: 1, 1: 0, 2: 1, 3: 0 }, "2026-08-01T10:00:00Z")] });
  assert.deepEqual(
    set.wrong.map((row) => row.section),
    ["文字・語彙", "文法", "読解", "聴解"],
  );
  assert.deepEqual(set.bySection, { "文字・語彙": 1, 文法: 1, 読解: 1, 聴解: 1 });
});

check("misses from several papers are gathered together", () => {
  const other = { ...exam, id: "mock-n3-1", title: "N3 自編模考 1", kind: "mock" };
  const set = weakQuestions({
    assessments: [exam, other],
    results: [
      attempt("a", { 0: 1 }, "2026-08-01T10:00:00Z"),
      { id: "b", assessmentId: "mock-n3-1", answers: { 1: 0 }, completedAt: "2026-08-02T10:00:00Z" },
    ],
  });
  assert.equal(set.total, 2);
  assert.deepEqual(set.wrong.map((row) => row.examId), ["monthly-01", "mock-n3-1"]);
});

check("no submissions means an empty set, not a crash", () => {
  const set = weakQuestions({ assessments: [exam], results: [] });
  assert.equal(set.total, 0);
  assert.equal(set.unanswered, 0);
  assert.deepEqual(weakQuestions().wrong, []);
});

check("a question cleared before is back when a later sitting misses it", () => {
  const results = [attempt("a", { 0: 1 }, "2026-08-09T10:00:00Z")];
  const set = weakQuestions({ assessments: [exam], results, drills: [cleared("q1")] });
  assert.equal(set.due.length, 1);
});

check("three right answers, 3 then 7 days apart, clear a question", () => {
  const now = new Date(2026, 7, 1, 22, 0);
  const first = nextDrillRecord(undefined, true, now);
  assert.equal(new Date(first.dueAt).getTime(), new Date(2026, 7, 4).getTime(), "due by local midnight");
  const second = nextDrillRecord(first, true, now);
  assert.equal(new Date(second.dueAt).getTime(), new Date(2026, 7, 8).getTime());
  assert.equal(second.correct, false);
  assert.equal(nextDrillRecord(second, true, now).correct, true);
});

check("a wrong answer starts the count again, tomorrow", () => {
  const now = new Date(2026, 7, 1, 9, 0);
  const missed = nextDrillRecord({ streak: 2, attempts: 2 }, false, now);
  assert.equal(missed.streak, 0);
  assert.equal(new Date(missed.dueAt).getTime(), new Date(2026, 7, 2).getTime());
  assert.equal(nextDrillRecord({ streak: 3, correct: true }, true, now).streak, 1, "a cleared one starts over");
});

const practice = practiceQuestions({
  practice: [{ id: "p1", section: "文法", type: "文の組み立て", unlockPeriod: "115-07", level: "N3", answer: 0 }],
  reading: [{ unlockPeriod: "115-07", level: "N3", content: "本文", questions: [{ id: "r1", jlptType: "情報検索", answer: 1, explanation: "解" }] }],
  listening: [{ unlockPeriod: "115-07", level: "N3", audioText: "音", heard: true, questions: [{ id: "l1", jlptType: "即時応答", answer: 2, explanation: "解" }] }],
});

check("分科練習 misses join the set with what the drill has to show", () => {
  const set = weakQuestions({ practice, practiceAnswers: { p1: 1, r1: 0, l1: 2 } });
  assert.deepEqual(set.due.map((row) => row.question.id), ["p1", "r1"]);
  assert.equal(set.due[1].question.passage, "本文");
  assert.equal(set.due[1].question.explanationZh, "解");
});

check("a practice miss stays after the answer on screen is changed, and waits for its day", () => {
  const drills = [{ id: "r1", picked: 0, ...nextDrillRecord(undefined, false, new Date(2026, 7, 1)) }];
  const on = (day) => weakQuestions({ practice, practiceAnswers: { r1: 1 }, drills, now: new Date(2026, 7, day, 8) });
  assert.equal(on(1).total, 1);
  assert.equal(on(1).due.length, 0);
  assert.equal(on(2).due.length, 1);
});

check("a cleared question stays readable for the drill showing it", () => {
  const set = weakQuestions({ practice, practiceAnswers: { p1: 1 }, drills: [cleared("p1")] });
  assert.equal(set.total, 0);
  assert.equal(set.all.length, 1);
});

check("one drill takes from every section", () => {
  const due = [
    ...Array.from({ length: 30 }, (_, i) => ({ id: `v${i}`, section: "文字・語彙" })),
    { id: "l", section: "聴解" },
  ];
  const queue = drillQueue(due, 20);
  assert.equal(queue.length, 20);
  assert.ok(queue.some((row) => row.id === "l"));
  assert.deepEqual(drillQueue([]), []);
});

if (failures.length) {
  console.error(JSON.stringify({ ok: false, failures }, null, 2));
  process.exit(1);
}
console.log(JSON.stringify({ ok: true, checks: "weak questions" }, null, 2));
