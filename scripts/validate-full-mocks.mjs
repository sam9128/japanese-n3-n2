// The 全題型模考 have to be the shape of the real paper, 大問 by 大問, and every
// hand-written question — mock or monthly practice — has to be well formed.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { FULL_PAPER } from "./source/jlpt-formats.mjs";
import { hasChineseMarker } from "./source/chinese-marker.mjs";
import { n3 } from "./source/full-mocks/n3.mjs";
import { n2 } from "./source/full-mocks/n2.mjs";
import { n2Practice } from "./source/practice-n2.mjs";

const root = path.resolve(import.meta.dirname, "..", "public", "content", "periods");
const packs = fs
  .readdirSync(root)
  .map((file) => JSON.parse(fs.readFileSync(path.join(root, file), "utf8")));
const papers = packs.flatMap((pack) => pack.assessments).filter((paper) => paper.kind === "full");
assert.deepEqual(papers.map((paper) => paper.level).sort(), ["N2", "N3"]);

const japanese = /[぀-ヿ㐀-鿿０-９0-9]/;
const summary = {};

const signatureOf = (question) =>
  [question.passage, question.audioText, question.prompt, [...question.options].sort().join()].join("|");

// What holds for a hand-written question wherever it is shown.
function checkQuestion(question, optionCount) {
  const at = question.id;
  const answer = question.options[question.answer];
  assert.equal(question.options.length, optionCount, `${at} 選項數`);
  assert.equal(new Set(question.options).size, question.options.length, `${at} 選項重複`);
  assert.ok(answer, `${at} 答案索引`);
  assert.ok(question.options.every((o) => japanese.test(o) && !hasChineseMarker(o)), `${at} 非日文選項`);
  assert.ok(/[㐀-鿿]/.test(question.explanationZh.replace(/「[^」]*」/g, "")), `${at} 缺中文解析`);
  if (["漢字読み", "表記", "言い換え類義"].includes(question.type))
    assert.match(question.passage, /＿[^＿]+＿/, `${at} 沒有標出目標詞`);
  if (question.type === "表記") assert.ok(!question.passage.includes(answer), `${at} 題目洩漏答案`);
  if (["語形成", "文脈規定", "文法形式の判断"].includes(question.type))
    assert.equal(question.passage.split("（　）").length, 2, `${at} 空格數`);
  if (question.type === "用法") {
    const stem = question.prompt.match(/「(.+?)」/)[1].slice(0, 2);
    for (const option of question.options)
      assert.ok(option.match(/＿([^＿]+)＿/)?.[1].startsWith(stem), `${at} 用法句沒有標出「${stem}」`);
  }
  if (question.type === "文の組み立て") {
    assert.equal(question.passage.split("＿★＿").length, 2, `${at} ★`);
    assert.equal(question.passage.split("＿＿＿").length, 4, `${at} 空格數`);
  }
  if (question.type === "文章の文法") {
    const blank = question.prompt.match(/【.】/)[0];
    assert.equal(question.passage.split(blank).length, 2, `${at} 找不到 ${blank}`);
  }
}

// Guessing one number throughout must not pay.
function checkPositions(positions, label) {
  for (const [size, counts] of Object.entries(positions)) {
    const total = counts.reduce((a, b) => a + b, 0);
    assert.ok(Math.max(...counts) <= Math.ceil((total / size) * 1.35), `${label} 答案位置不均 ${counts}`);
  }
}

for (const paper of papers) {
  const spec = FULL_PAPER[paper.level];
  const authored = { N3: n3, N2: n2 }[paper.level];

  // Same 大問, same order, same number of questions, nothing extra.
  const runs = [];
  for (const { section, type } of paper.questions) {
    const last = runs.at(-1);
    if (last?.type === type && last.section === section) last.count += 1;
    else runs.push({ section, type, count: 1 });
  }
  assert.deepEqual(runs, spec.map(({ section, type, count }) => ({ section, type, count })), paper.id);
  assert.deepEqual(Object.keys(authored).sort(), spec.map((part) => part.key).sort(), paper.id);
  assert.equal(paper.questionCount, paper.questions.length);

  const partOf = new Map(spec.map((part) => [`${part.section}${part.type}`, part]));
  const seen = new Set();
  const positions = {};
  for (const question of paper.questions) {
    const at = question.id;
    const part = partOf.get(`${question.section}${question.type}`);
    checkQuestion(question, part.options || 4);
    const signature = signatureOf(question);
    assert.ok(!seen.has(signature), `${at} 重複`);
    seen.add(signature);
    const size = question.options.length;
    ((positions[size] ||= Array(size).fill(0))[question.answer] += 1);

    // An underlined ① in the question must be findable in the passage.
    for (const mark of question.section === "読解" ? question.prompt.match(/[①-③][^\s]*?(?=とあるが)/g) || [] : [])
      assert.ok(question.passage.includes(mark), `${at} 文章中沒有 ${mark}`);
    if (question.section === "聴解") {
      assert.ok(question.audioText, `${at} 沒有聽力稿`);
      for (const option of question.options)
        assert.equal(
          question.audioText.split("\n").some((line) => /^[１-４]。/.test(line) && line.slice(2) === option),
          Boolean(question.heard),
          `${at} 選項朗讀`,
        );
    }
    if (part.heard) assert.equal(question.heard, true, at);
  }

  // Passage length against the official aim. Leaflets are tables, hence the slack.
  const lengths = {};
  for (const part of spec.filter((row) => row.chars)) {
    lengths[part.key] = authored[part.key].map(({ passage }) => passage.replace(/\s/g, "").length);
    for (const n of lengths[part.key])
      assert.ok(n > part.chars * 0.75 && n < part.chars * 1.35, `${paper.id} ${part.key} ${n} 字，目標 ${part.chars}`);
  }
  checkPositions(positions, paper.id);
  summary[paper.id] = { questions: paper.questionCount, positions, lengths };
}

// Monthly practice: same rules, and nothing the learner has already met in a mock.
{
  const practice = packs.flatMap((pack) => pack.practice).filter((item) => item.logic === "authored");
  const seen = new Set(papers.flatMap((paper) => paper.questions.map(signatureOf)));
  const targetOf = (key, row) => (key === "iikae" ? row[0].match(/＿([^＿]+)＿/)[1] : row[0]);
  const targets = new Set([n3, n2].flatMap((mock) => ["iikae", "youhou"].flatMap((key) => mock[key].map((row) => targetOf(key, row)))));
  for (const [period, sets] of Object.entries(n2Practice))
    for (const key of ["iikae", "youhou"])
      for (const row of sets[key]) {
        const target = targetOf(key, row);
        assert.ok(!targets.has(target), `${period} ${target} 重複出題`);
        targets.add(target);
      }
  const positions = { 4: [0, 0, 0, 0] };
  const longest = {};
  for (const item of practice) {
    checkQuestion(item, 4);
    const signature = signatureOf(item);
    assert.ok(!seen.has(signature), `${item.id} 重複`);
    seen.add(signature);
    positions[4][item.answer] += 1;
    // Picking the longest option must not pay either. ★ options are word order, not length.
    if (item.type === "文の組み立て") continue;
    const tally = (longest[item.type] ||= { longest: 0, total: 0 });
    const others = item.options.filter((_, i) => i !== item.answer).map((o) => o.length);
    tally.total += 1;
    if (item.options[item.answer].length > Math.max(...others)) tally.longest += 1;
  }
  checkPositions(positions, "每月練習");
  for (const [type, { longest: n, total }] of Object.entries(longest))
    assert.ok(n / total <= 0.4, `${type} 正解常是最長的選項 ${n}/${total}`);
  summary.practice = { questions: practice.length, positions, longest };
}
console.log(JSON.stringify({ ok: true, summary }));
