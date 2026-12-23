// The 全題型模考 have to be the shape of the real paper, 大問 by 大問, and every
// hand-written question — mock or monthly practice — has to be well formed.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { FULL_PAPER } from "./source/jlpt-formats.mjs";
import { hasChineseMarker } from "./source/chinese-marker.mjs";
import { n3 } from "./source/full-mocks/n3.mjs";
import { n2 } from "./source/full-mocks/n2.mjs";
import { n3Practice } from "./source/practice-n3.mjs";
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
  assert.ok(/[㐀-鿿]/.test((question.explanationZh || question.explanation).replace(/「[^」]*」/g, "")), `${at} 缺中文解析`);
  if (["漢字読み", "表記", "言い換え類義"].includes(question.type))
    assert.match(question.passage, /＿[^＿]+＿/, `${at} 沒有標出目標詞`);
  if (question.type === "表記") assert.ok(!question.passage.includes(answer), `${at} 題目洩漏答案`);
  if (["語形成", "文脈規定", "文法形式の判断"].includes(question.type))
    assert.equal(question.passage.split("（　）").length, 2, `${at} 空格數`);
  if (question.type === "用法") {
    const word = question.prompt.match(/「(.+?)」/)[1];
    // 編む appears as 編んで: only what comes before the inflected ending is fixed.
    const stem = word.slice(0, /[ぁ-ん]$/.test(word) ? Math.min(2, word.length - 1) : 2);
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

// Same 大問, same order, same number of questions, nothing extra.
const shapeOf = (spec) => spec.map(({ section, type, count }) => ({ section, type, count }));
function runsOf(questions) {
  const runs = [];
  for (const { section, type } of questions) {
    const last = runs.at(-1);
    if (last?.type === type && last.section === section) last.count += 1;
    else runs.push({ section, type, count: 1 });
  }
  return runs;
}

// The official book's own passages run from 88% to 121% of the length they aim for.
function checkLength(passage, part, at) {
  const n = passage.replace(/\s/g, "").length;
  assert.ok(n > part.chars * 0.85 && n < part.chars * 1.3, `${at} ${n} 字，目標 ${part.chars}`);
  return n;
}

// Characters of a whole script, choices included where they are read out: shortest
// allowed, longest allowed, and the average in the 公式問題集 第二集 scripts. The
// shortest is the shortest official item, give or take a few characters.
const spoken = {
  N3: { kadai: [280, 430, 331], point: [255, 500, 372], gaiyou: [295, 380, 320], hatsuwa: [60, 110, 80], sokuji: [58, 100, 78] },
  N2: { kadai: [415, 540, 453], point: [313, 460, 395], gaiyou: [299, 420, 342], sokuji: [70, 110, 84], tougouListening: [615, 720, 646] },
};
// `scripts` is every script of one 大問 as [id, text without line breaks].
function checkSpoken(level, key, scripts, label) {
  const [low, high, average] = spoken[level][key];
  for (const [at, { length: n }] of scripts)
    assert.ok(n >= low && n <= high, `${at} 聽力稿 ${n} 字，應為 ${low}–${high}`);
  const mean = scripts.reduce((sum, [, text]) => sum + text.length, 0) / scripts.length;
  assert.ok(mean >= average * 0.9, `${label} ${level} ${key} 平均 ${Math.round(mean)} 字，官方 ${average}`);
}

for (const paper of papers) {
  const spec = FULL_PAPER[paper.level];
  const authored = { N3: n3, N2: n2 }[paper.level];

  assert.deepEqual(runsOf(paper.questions), shapeOf(spec), paper.id);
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

  const lengths = {};
  for (const part of spec.filter((row) => row.chars))
    lengths[part.key] = authored[part.key].map(({ passage }) => checkLength(passage, part, `${paper.id} ${part.key}`));
  for (const part of spec.filter((row) => row.section === "聴解"))
    checkSpoken(
      paper.level,
      part.key,
      paper.questions.filter((q) => q.section === "聴解" && q.type === part.type).map((q) => [q.id, q.audioText.replaceAll("\n", "")]),
      paper.id,
    );
  checkPositions(positions, paper.id);
  summary[paper.id] = { questions: paper.questionCount, positions, lengths };
}

// Monthly practice: same rules, and nothing the learner has already met in a mock.
{
  const practice = packs.flatMap((pack) => pack.practice);
  const seen = new Set(papers.flatMap((paper) => paper.questions.map(signatureOf)));
  const targetOf = (key, row) => (key === "iikae" ? row[0].match(/＿([^＿]+)＿/)[1] : row[0]);
  const targets = new Set([n3, n2].flatMap((mock) => ["iikae", "youhou"].flatMap((key) => mock[key].map((row) => targetOf(key, row)))));
  for (const [period, sets] of Object.entries({ ...n3Practice, ...n2Practice }))
    for (const key of ["iikae", "youhou"])
      for (const row of sets[key]) {
        const target = targetOf(key, row);
        assert.ok(!targets.has(target), `${period} ${target} 重複出題`);
        targets.add(target);
      }
  for (const pack of packs)
    assert.deepEqual(
      runsOf(pack.practice),
      shapeOf(FULL_PAPER[pack.practice[0].level].filter((part) => /文字|文法/.test(part.section))),
      `${pack.period} 每月練習`,
    );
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

// 読解 and 聴解 practice: only 大問 that level has, at the length and with the number
// of questions and choices the real paper gives them.
{
  const perText = { chuubun: 3, choubun: 4, tougou: 2, shuchou: 3, jouhou: 2 };
  const scripts = {};
  const positions = {};
  const longest = {};
  for (const pack of packs)
    for (const item of [...pack.reading, ...pack.listening]) {
      const at = item.id;
      const part = FULL_PAPER[item.level].find((row) => row.key === item.jlptFormat);
      assert.ok(part, `${at} ${item.level} 沒有這個大問`);
      if (item.category === "reading") {
        checkLength(item.content, part, at);
        assert.equal(item.questions.length, perText[part.key] || 1, `${at} 每篇題數`);
      } else {
        ((scripts[item.level] ||= {})[part.key] ||= []).push([at, item.lines.join("")]);
        // 統合理解 is either one question that is only heard, or two with printed choices.
        assert.equal(item.questions.length, part.key === "tougouListening" && !item.heard ? 2 : 1, `${at} 題數`);
        if (part.heard) assert.equal(item.heard, true, at);
      }
      for (const question of item.questions) {
        checkQuestion({ ...question, type: part.type }, part.options || 4);
        for (const mark of question.prompt.match(/[①-③][^\s]*?(?=とあるが)/g) || [])
          assert.ok(item.content.includes(mark), `${at} 文章中沒有 ${mark}`);
        const size = question.options.length;
        ((positions[size] ||= Array(size).fill(0))[question.answer] += 1);
        if (item.lines)
          assert.equal(item.lines.some((line) => /^[１-４]。/.test(line)), Boolean(item.heard), `${at} 選項朗讀`);
        const tally = (longest[item.category] ||= { longest: 0, total: 0 });
        const others = question.options.filter((_, i) => i !== question.answer).map((o) => o.length);
        tally.total += 1;
        if (question.options[question.answer].length > Math.max(...others)) tally.longest += 1;
      }
    }
  for (const [level, byKey] of Object.entries(scripts))
    for (const [key, list] of Object.entries(byKey)) checkSpoken(level, key, list, "每月練習");
  checkPositions(positions, "閱讀聽力");
  for (const [category, { longest: n, total }] of Object.entries(longest))
    assert.ok(n / total <= 0.4, `${category} 正解常是最長的選項 ${n}/${total}`);
  // Every 大問 of the level turns up somewhere in its half of the year.
  for (const level of ["N3", "N2"])
    for (const part of FULL_PAPER[level].filter((row) => /読解|聴解/.test(row.section)))
      assert.ok(
        packs.some((pack) => [...pack.reading, ...pack.listening].some((x) => x.level === level && x.jlptFormat === part.key)),
        `${level} 缺少 ${part.type}`,
      );
  summary.media = { positions, longest };
}
console.log(JSON.stringify({ ok: true, summary }));
