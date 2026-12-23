// The 読解 and 聴解 practice items, from the hand-written material in media/.
import { flatten, optionLines, placeAnswer } from "./build-full-mocks.mjs";
import { FULL_PAPER, MEDIA_FORMATS } from "./jlpt-formats.mjs";
import { n3Reading } from "./media/reading-n3.mjs";
import { n2Reading } from "./media/reading-n2.mjs";
import { n3Listening } from "./media/listening-n3.mjs";
import { n2Listening } from "./media/listening-n2.mjs";

// Months in order, and inside a month the 大問 in the order the paper asks them.
function paperOrder(level, items) {
  const order = FULL_PAPER[level].map((part) => part.key);
  return items
    .map((item) => ({ ...item, level }))
    .sort((a, b) => a.period.localeCompare(b.period) || order.indexOf(a.key) - order.indexOf(b.key));
}

// Choices that only name a number or a letter (一番〜四番, Ａ〜Ｄ) are printed in that
// order on the real paper; scrambled, 「3. 四番」 would only invite a slip.
const ORDER = [..."一二三四五六七八ＡＢＣＤ"];
function inOrder({ options, answer }) {
  const listed = options.every((o) => ORDER.includes(o[0]) && o.slice(1) === options[0].slice(1));
  if (!listed) return { options, answer };
  const sorted = [...options].sort((x, y) => ORDER.indexOf(x[0]) - ORDER.indexOf(y[0]));
  return { options: sorted, answer: sorted.indexOf(options[answer]) };
}

function buildItems(category, items) {
  let asked = 0;
  return items.map(({ id, level, period, key, theme, title, genre, source, ...rest }, index) => {
    const part = FULL_PAPER[level].find((row) => row.key === key);
    const { labelZh, minutes, hintZh } = MEDIA_FORMATS[key];
    const flat = flatten(key, source);
    const heard = flat[0].heard ?? Boolean(part.heard);
    // "-p", not the old "-q": an answer saved against a replaced question must not
    // show up on the one that took its place.
    const questions = flat.map((item, i) => ({
      id: `${id}-p${i + 1}`,
      jlptType: part.type,
      prompt: item.prompt,
      ...inOrder(placeAnswer(item, asked++)),
      explanation: item.zh,
    }));
    // 統合理解 asks two questions about one talk: play the talk once, then both.
    const lines = flat[0].script && [
      ...flat[0].script,
      ...flat.slice(1).map((item) => item.prompt),
      ...(heard ? optionLines(questions[0].options) : []),
    ];
    return {
      id,
      level,
      category,
      jlptFormat: key,
      jlptType: part.type,
      formatLabelZh: labelZh,
      term: `${labelZh}｜${title || theme}`,
      reading: genre || part.type,
      meaningZh: hintZh,
      audioText: lines ? lines.join("\n") : "",
      unlockPeriod: period,
      tags: [theme, part.type],
      license: "CC BY 4.0 — 本計畫自編",
      estimatedMinutes: minutes,
      dateline: `${part.type}・第 ${String(index + 1).padStart(2, "0")} 題`,
      ...(heard ? { heard } : {}),
      ...(lines ? { lines } : {}),
      questions,
      ...rest,
    };
  });
}

export function buildReading() {
  const items = [...paperOrder("N3", n3Reading), ...paperOrder("N2", n2Reading)];
  return buildItems(
    "reading",
    items.map(({ passage, questions, ...item }) => ({
      ...item,
      source: [{ passage, questions }],
      sourceRefs: ["self-authored", "https://www.sigure.tw/quiz/reading/medium/"],
      sourceNoteZh:
        "題型、篇幅與每篇題數依日本語能力試驗公開的大問說明；本文、標題、選項與解析均為本計畫自編，並非考古題或任何網站文章轉載。",
      headline: item.title,
      summaryPromptZh: MEDIA_FORMATS[item.key].hintZh,
      content: passage,
    })),
  );
}

export function buildListening() {
  const named = (rows) =>
    rows.map(([id, period, key, theme, source]) => ({
      id,
      period,
      key,
      theme,
      source: [source],
      sourceRefs: ["self-authored", "https://www.jlpt.jp/e/samples/sampleindex.html"],
    }));
  return buildItems("listening", [
    ...paperOrder("N3", named(n3Listening)),
    ...paperOrder("N2", named(n2Listening)),
  ]);
}
