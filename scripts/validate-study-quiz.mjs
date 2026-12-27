import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  buildQuizQuestion,
  isRoundEnding,
  buildStudyQuiz,
  categoryDistractors,
  pickQuizItems,
  quizWeight,
  rememberQuizRound,
  sharesMeaning,
  STUDY_QUIZ_MIN_WEIGHT,
  wordKind,
} from "../src/studyQuiz.js";

const cards = Array.from({ length: 8 }, (_, index) => ({
  id: `card-${index + 1}`,
  category: index % 2 ? "grammar" : "vocab",
  term: `語-${index + 1}`,
  reading: `ご-${index + 1}`,
  meaningZh: `中文意思 ${index + 1}`,
  audioText: `語-${index + 1}`,
}));

const weak = {
  quizAttempts: 5,
  quizCorrect: 1,
  quizWrong: 4,
  lastQuizCorrect: false,
};
const strong = {
  quizAttempts: 12,
  quizCorrect: 11,
  quizWrong: 1,
  lastQuizCorrect: true,
};

assert.ok(
  quizWeight(cards[0], weak) > quizWeight(cards[1], strong),
  "錯題權重應高於熟題",
);
assert.ok(
  quizWeight(cards[1], { quizAttempts: 100, quizCorrect: 100, quizWrong: 0 }) >=
    STUDY_QUIZ_MIN_WEIGHT,
  "正確率提升後權重仍不可降為 0",
);

const smallQuiz = buildStudyQuiz({
  pool: cards.slice(0, 2),
  allCandidates: cards,
  progress: {},
  random: () => 0.1,
});
assert.equal(smallQuiz.length, 2, "題庫不足 3 題時應使用可用題數");
assert.ok(
  smallQuiz.every((question) =>
    question.options.includes(question.correctMeaning),
  ),
  "每題選項必須包含正確中文意思",
);

const recentQuizRounds = [
  ["card-1"],
  ["card-2"],
  ["card-3"],
  ["card-8"],
];
const picked = pickQuizItems({
  pool: cards,
  progress: {},
  recentQuizRounds,
  random: () => 0.01,
});
assert.deepEqual(
  picked.map((item) => item.id),
  ["card-4", "card-5", "card-6"],
  "最近 3 輪內出現過的題目應優先排除",
);

// --------------------------------------------------- distractors stay in-category
// A 文法 question offering 單字 meanings can be answered on shape alone, so every
// wrong answer must come from the same category as the item being tested.
const grammarCard = cards.find((card) => card.category === "grammar");
const vocabCard = cards.find((card) => card.category === "vocab");

assert.ok(
  categoryDistractors(grammarCard, cards).every(
    (card) => card.category === "grammar",
  ),
  "文法題的干擾選項只能取自文法",
);
assert.ok(
  categoryDistractors(vocabCard, cards).every(
    (card) => card.category === "vocab",
  ),
  "單字題的干擾選項只能取自單字",
);
assert.ok(
  categoryDistractors(grammarCard, cards).every(
    (card) => card.id !== grammarCard.id,
  ),
  "干擾選項不可包含題目本身",
);

const grammarMeanings = new Set(
  cards.filter((card) => card.category === "grammar").map((card) => card.meaningZh),
);
const grammarQuestion = buildQuizQuestion(grammarCard, cards, () => 0.4);
assert.ok(
  grammarQuestion.options.every((option) => grammarMeanings.has(option)),
  "文法題的所有選項都必須是文法解釋",
);
assert.ok(
  grammarQuestion.options.includes(grammarQuestion.correctMeaning),
  "文法題仍必須包含正解",
);

// With only one grammar card there is no wrong answer to offer, and a
// single-option question is not a question — it must be dropped, not padded
// with 單字 meanings.
const lonely = [grammarCard, ...cards.filter((card) => card.category === "vocab")];
assert.equal(
  buildStudyQuiz({
    pool: [grammarCard],
    allCandidates: lonely,
    progress: {},
    random: () => 0.1,
  }).length,
  0,
  "同類干擾選項不足時應略過該題，而非混入單字",
);

const remembered = rememberQuizRound(recentQuizRounds, ["card-7"]);
assert.equal(remembered.length, 3, "最近題目紀錄只保留 3 輪");
assert.deepEqual(remembered[0], ["card-7"], "最新 quiz 輪次應放在最前面");

const readPack = (path) => JSON.parse(readFileSync(
  new URL(`../public/content/${path}`, import.meta.url), "utf8",
));
const vocabulary = readPack("index.json").periods
  .flatMap((period) => readPack(`periods/${period}.json`).vocabulary);

// ----------------------------------------------------- one right answer, no give-aways
assert.ok(sharesMeaning("開始（做某事）；起步", "開始"), "括號內的補充不影響是否同義");
assert.ok(!sharesMeaning("送達；寄到", "收到"));
for (const card of vocabulary.filter((entry, index) => index % 9 === 0 && !entry.senses)) {
  const question = buildQuizQuestion(card, vocabulary);
  assert.equal(question.options.length, 4, `${card.id} 應有四個選項`);
  // 企業 means 企業, so it is asked by its reading.
  assert.equal(question.asks, card.sameInChinese ? "reading" : undefined, card.id);
  if (question.asks) {
    assert.equal(question.options[question.correctIndex], card.reading);
    assert.ok(question.options.every((option) => option === card.reading || card.wrongReadings.includes(option)));
    continue;
  }
  for (const option of question.options) {
    if (option === question.correctMeaning) continue;
    assert.ok(!sharesMeaning(option, question.correctMeaning),
      `${card.term} 的選項「${option}」也是正確意思`);
    assert.ok(vocabulary.some((other) => other.meaningZh === option && wordKind(other) === wordKind(card)),
      `${card.term} 的選項「${option}」詞性不同，不讀也能刪掉`);
  }
}

// Review mode asks only what is due, so its end can be told; once nothing is, any learned card.
{
  const now = Date.parse("2026-12-20T00:00:00Z");
  const good = (at) => ({ rating: "good", lastQuizCorrect: true, lastQuizAt: at, quizAttempts: 2, quizCorrect: 2 });
  const round = (dueCount) => {
    const progress = Object.fromEntries(cards.map((card, index) => [card.id, good(index < dueCount ? "2026-10-01" : "2026-12-19")]));
    return buildStudyQuiz({ pool: cards, progress, now }).map((question) => question.itemId).sort();
  };
  assert.deepEqual(round(2), ["card-1", "card-2"]);
  assert.equal(round(5).length, 3);
  assert.equal(round(0).length, 3);
}

// A round is over for its batch once only reviews are left to ask.
{
  const questions = [{}, {}, { review: true }];
  assert.ok(!isRoundEnding(null));
  assert.ok(!isRoundEnding({ questions, answers: { 0: {} } }));
  assert.ok(isRoundEnding({ questions, answers: { 0: {}, 1: {} } }));
}

// The other kanji words: meaning first, then the reading, and either in a review.
{
  const card = vocabulary.find((entry) => entry.wrongReadings && !entry.sameInChinese);
  const asks = (record, random) => buildQuizQuestion(card, vocabulary, random, [], record).asks;
  assert.equal(asks(undefined), undefined);
  assert.equal(asks({ rating: "again", streak: 0 }), undefined);
  assert.equal(asks({ rating: "hard", streak: 1 }), "reading");
  assert.equal(asks({ rating: "good", streak: 2 }, () => 0.1), "reading");
  assert.equal(asks({ rating: "good", streak: 2 }, () => 0.9), undefined);
}

const senseCards = vocabulary.filter((card) => card.senses?.length);
assert.ok(senseCards.length > 0, "生成教材應包含多義詞");
for (const card of senseCards) {
  assert.ok(Number.isInteger(card.senseSourceSequence), `${card.id} 應保留字典來源`);
  assert.equal(new Set(card.senses.map((sense) => sense.id)).size, card.senses.length);
  assert.equal(new Set(card.senses.map((sense) => sense.meaningZh)).size, card.senses.length);
  const contextOwners = new Map();
  for (const sense of card.senses) {
    if (sense.term !== undefined) {
      assert.ok(typeof sense.term === "string" && sense.term.trim(), `${card.id}/${sense.id} 義項字形不得空白`);
    }
    if (sense.reading !== undefined) {
      assert.match(sense.reading, /^[ぁ-ゖァ-ヺー]+$/u, `${card.id}/${sense.id} 義項讀音應為假名`);
    }
    for (const [ja, zh] of [
      [sense.example?.ja, sense.example?.zh],
      [sense.quizSentence, sense.quizTranslationZh],
      [sense.alternateQuiz?.ja, sense.alternateQuiz?.zh],
    ]) {
      assert.ok(typeof ja === "string" && ja.trim(), `${card.id}/${sense.id} 缺日文語境`);
      assert.ok(typeof zh === "string" && zh.trim(), `${card.id}/${sense.id} 缺中文翻譯`);
      const normalized = ja.replace(/[\s、。，．！？!?「」『』]/gu, "");
      assert.ok(!contextOwners.has(normalized),
        `${card.id}/${sense.id} 語境與 ${contextOwners.get(normalized)} 重複：${ja}`);
      contextOwners.set(normalized, sense.id);
    }
  }
  const questions = new Map();
  for (let index = 0; index < card.senses.length; index++) {
    const question = buildQuizQuestion(card, [], () => (index + 0.5) / card.senses.length);
    questions.set(question.senseId, question);
  }
  for (const sense of card.senses) {
    const question = questions.get(sense.id);
    assert.ok(question, `${card.id}/${sense.id} 應可出題`);
    assert.ok(question.context && question.contextTranslationZh);
    assert.equal(question.term, sense.term || card.term);
    assert.equal(question.reading, sense.reading || card.reading);
    assert.equal(question.audioText, sense.reading || card.audioText || card.term);
    assert.notEqual(question.context, sense.example.ja);
    assert.equal(question.options[question.correctIndex], sense.meaningZh);
    assert.ok(question.options.length >= 2 && question.options.length <= 4);
    const senseRandom = (card.senses.indexOf(sense) + 0.5) / card.senses.length;
    const variants = [0.1, 0.9].map((variantRandom) => {
      let call = 0;
      return buildQuizQuestion(card, [], () => call++ === 0 ? senseRandom : variantRandom);
    });
    assert.deepEqual(variants.map((variant) => variant.contextId), ["primary", "alternate"]);
    assert.equal(variants[0].context, sense.quizSentence);
    assert.equal(variants[1].context, sense.alternateQuiz.ja);
    assert.ok(variants[1].contextTranslationZh);
    assert.notEqual(variants[0].context, variants[1].context);
    assert.notEqual(variants[1].context, sense.example.ja);
  }
}
console.log("Study quiz validation passed.");
