// Splitting a paper into pages must lose, repeat or reorder nothing.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { examPages, passageGroups } from "../src/examPages.js";

const dir = path.resolve(import.meta.dirname, "../public/content/periods");
const exams = fs.readdirSync(dir).flatMap((file) => JSON.parse(fs.readFileSync(path.join(dir, file), "utf8")).assessments);
for (const exam of exams) {
  const pages = examPages(exam);
  const indexes = pages.flatMap((page) => passageGroups(page.rows).flatMap((group) => group.rows.map((row) => row.index)));
  assert.deepEqual(indexes, exam.questions.map((_, index) => index), exam.id);
  assert.equal(new Set(pages.map((page) => page.section + page.name)).size, pages.length, `${exam.id}: a 大問 is split over two pages`);
}

const row = (passage) => ({ question: { passage } });
assert.deepEqual(passageGroups([row("a"), row("a"), row("b"), row(""), row("")]).map((group) => group.rows.length), [2, 1, 1, 1]);
assert.deepEqual(examPages(undefined), []);
console.log(JSON.stringify({ ok: true, papers: exams.length }));
