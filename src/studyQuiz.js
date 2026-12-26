import { senseProgress, senseRevision } from "./senseProgress.js";
import { dueReviews, isMasteredRating } from "./studyRating.js";

export const STUDY_QUIZ_SIZE = 3;
export const STUDY_QUIZ_OPTION_COUNT = 4;
export const STUDY_QUIZ_RECENT_ROUNDS = 3;
export const STUDY_QUIZ_MIN_WEIGHT = 0.2;

export function shuffleItems(items, random = Math.random) {
  const next = [...items];
  for (let i = next.length - 1; i > 0; i -= 1) {
    const j = Math.floor(random() * (i + 1));
    [next[i], next[j]] = [next[j], next[i]];
  }
  return next;
}

export function quizWeight(item, progressRecord = {}) {
  const attempts = Number(progressRecord.quizAttempts) || 0;
  const correct = Number(progressRecord.quizCorrect) || 0;
  const wrong = Number(progressRecord.quizWrong) || 0;
  const wrongRate = attempts ? wrong / attempts : 0.35;
  const lastWrongBoost = progressRecord.lastQuizCorrect === false ? 1.35 : 0;
  const weight =
    1 + wrongRate * 4 + wrong * 0.45 - correct * 0.18 + lastWrongBoost;
  return Math.max(STUDY_QUIZ_MIN_WEIGHT, Number(weight.toFixed(4)));
}

export function getRecentQuizIds(recentQuizRounds = []) {
  return new Set(
    recentQuizRounds
      .slice(0, STUDY_QUIZ_RECENT_ROUNDS)
      .flatMap((round) => (Array.isArray(round) ? round : [])),
  );
}

function pickWeighted(candidates, progress, random) {
  const weighted = candidates.map((item) => ({
    item,
    weight: quizWeight(item, progress[item.id]),
  }));
  const total = weighted.reduce((sum, entry) => sum + entry.weight, 0);
  let cursor = random() * total;
  for (const entry of weighted) {
    cursor -= entry.weight;
    if (cursor <= 0) return entry.item;
  }
  return weighted.at(-1)?.item;
}

export function pickQuizItems({
  pool,
  progress = {},
  recentQuizRounds = [],
  size = STUDY_QUIZ_SIZE,
  random = Math.random,
}) {
  const available = Array.from(
    new Map(pool.filter(Boolean).map((item) => [item.id, item])).values(),
  );
  const targetSize = Math.min(size, available.length);
  const picked = [];
  const pickedIds = new Set();
  const recentIds = getRecentQuizIds(recentQuizRounds);

  while (picked.length < targetSize) {
    const strictCandidates = available.filter(
      (item) => !pickedIds.has(item.id) && !recentIds.has(item.id),
    );
    const fallbackCandidates = available.filter(
      (item) => !pickedIds.has(item.id),
    );
    const candidates = strictCandidates.length
      ? strictCandidates
      : fallbackCandidates;
    if (!candidates.length) break;
    const next = pickWeighted(candidates, progress, random);
    if (!next) break;
    picked.push(next);
    pickedIds.add(next.id);
  }

  return picked;
}

// A question's wrong answers must come from its own category. Mixing 單字 meanings
// into a 文法 question makes it answerable on shape alone — the learner spots the
// one option phrased like a grammar note and never reads the others.
export function categoryDistractors(item, allCandidates = []) {
  return allCandidates.filter(
    (candidate) =>
      candidate?.id !== item.id && candidate?.category === item.category,
  );
}

/** 動詞, 形容詞, 副詞 and the like, or 名詞, from the card's first part-of-speech code. */
export function wordKind(item) {
  const [tag = ""] = item.tags || [];
  if (/^v/.test(tag)) return "verb";
  if (/^adj/.test(tag)) return "adjective";
  return /^(adv|conj|int|exp|prt)/.test(tag) ? "adverb" : "noun";
}

const meaningsIn = (text) =>
  text.replace(/（[^）]*）/g, "").split(/[；;、，,]/).map((part) => part.trim()).filter(Boolean);

/** Whether two cards share a meaning, which would make both options right. */
export function sharesMeaning(one, other) {
  const meanings = new Set(meaningsIn(one));
  return meaningsIn(other).some((meaning) => meanings.has(meaning));
}

/**
 * Whether to ask how a word is read: always when its characters already show the meaning,
 * otherwise once the meaning has been answered right, and in half of the reviews.
 */
function asksReading(item, record, random) {
  if (!item.wrongReadings) return false;
  if (item.sameInChinese) return true;
  return isMasteredRating(record?.rating) ? random() < 0.5 : record?.streak >= 1;
}

export function buildQuizQuestion(item, allCandidates, random = Math.random, events = [], record) {
  const senses = item.senses?.filter((sense) => sense.quizSentence && sense.meaningZh) ?? [];
  if (new Set(senses.map((sense) => sense.meaningZh)).size >= 2) {
    const states = senseProgress([item], events).get(item.id);
    const unresolved = senses.filter((sense) =>
      (states.get(sense.id)?.correctContexts.size ?? 0) < 2);
    const candidates = unresolved.length ? unresolved : senses;
    const sense = candidates[Math.floor(random() * candidates.length)];
    const state = states.get(sense.id);
    const contextRandom = random();
    const contextId = state?.lastWrongContext
      ?? (state?.correctContexts.size === 1
        ? (state.correctContexts.has("primary") ? "alternate" : "primary")
        : (contextRandom >= 0.5 ? "alternate" : "primary"));
    const alternate = sense.alternateQuiz && contextId === "alternate"
      ? sense.alternateQuiz
      : null;
    const otherMeanings = [...new Set(senses.map((entry) => entry.meaningZh))]
      .filter((meaning) => meaning !== sense.meaningZh);
    const options = shuffleItems([
      sense.meaningZh,
      ...shuffleItems(otherMeanings, random).slice(0, STUDY_QUIZ_OPTION_COUNT - 1),
    ], random);
    return {
      itemId: item.id,
      senseId: sense.id,
      senseRevision: senseRevision(item, sense),
      term: sense.term || item.term,
      reading: sense.reading || item.reading,
      category: item.category,
      audioText: sense.reading || item.audioText || item.term,
      contextId: alternate ? "alternate" : "primary",
      context: alternate?.ja ?? sense.quizSentence,
      contextTranslationZh: alternate?.zh ?? sense.quizTranslationZh,
      correctMeaning: sense.meaningZh,
      correctIndex: options.indexOf(sense.meaningZh),
      options,
    };
  }
  const correctMeaning = item.meaningZh || item.usageZh || "";
  if (asksReading(item, record, random)) {
    const options = shuffleItems(
      [item.reading, ...shuffleItems(item.wrongReadings, random).slice(0, STUDY_QUIZ_OPTION_COUNT - 1)],
      random,
    );
    return {
      itemId: item.id,
      asks: "reading",
      term: item.term,
      reading: item.reading,
      category: item.category,
      audioText: item.audioText,
      correctMeaning,
      correctIndex: options.indexOf(item.reading),
      options,
    };
  }
  // Words of the same kind first: a verb among nouns can be ruled out without reading it.
  const kind = wordKind(item);
  const candidates = shuffleItems(categoryDistractors(item, allCandidates), random);
  const distractors = new Set();
  for (const candidate of [
    ...candidates.filter((other) => wordKind(other) === kind),
    ...candidates.filter((other) => wordKind(other) !== kind),
  ]) {
    if (distractors.size === STUDY_QUIZ_OPTION_COUNT - 1) break;
    const meaning = candidate.meaningZh || candidate.usageZh;
    if (meaning && !sharesMeaning(meaning, correctMeaning)) distractors.add(meaning);
  }
  const options = shuffleItems([correctMeaning, ...distractors].filter(Boolean), random);
  return {
    itemId: item.id,
    term: item.term,
    reading: item.reading,
    category: item.category,
    audioText: item.audioText || item.term,
    correctMeaning,
    correctIndex: options.indexOf(correctMeaning),
    options,
  };
}

/** A round of review mode: the cards that are due, then any others, the shaky ones more often. */
export function buildStudyQuiz({
  pool,
  allCandidates,
  progress = {},
  recentQuizRounds = [],
  random = Math.random,
  events = [],
  now = Date.now(),
}) {
  const due = dueReviews(pool, progress, now, STUDY_QUIZ_SIZE);
  const others = pickQuizItems({
    pool: pool.filter((item) => !due.includes(item)),
    progress,
    recentQuizRounds,
    size: STUDY_QUIZ_SIZE - due.length,
    random,
  });
  return (
    [...due, ...others]
      .map((item) =>
        buildQuizQuestion(
          item,
          allCandidates?.length ? allCandidates : pool,
          random,
          events,
          progress[item.id],
        ),
      )
      // Staying inside one category can leave a question with no wrong answer to
      // offer — early in a month there may be only a handful of 文法 cards. A
      // single-option question is not a question, so drop it rather than pad it
      // with 單字 meanings.
      .filter((question) => question.options.length >= 2)
  );
}

/** Whether a round has asked all its new cards: what is left is reviews, or the last explanation. */
export const isRoundEnding = (quiz) =>
  Boolean(quiz?.questions?.every((question, index) => question.review || quiz.answers?.[index]));

export function rememberQuizRound(recentQuizRounds = [], itemIds = []) {
  return [itemIds, ...recentQuizRounds].slice(0, STUDY_QUIZ_RECENT_ROUNDS);
}
