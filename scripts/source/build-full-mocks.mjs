// Turns a hand-written paper (full-mocks/*.mjs) into an assessment.
//
// Authors write the correct option first; this places it. `heard` questions carry
// their choices inside the audio, because 概要理解, 発話表現 and 即時応答 print
// nothing on the real paper — the app shows only the numbers until the paper is in.
import { FULL_PAPER } from "./jlpt-formats.mjs";

const LETTERS = "１２３４";

// The choices as the recording reads them out.
export const optionLines = (options) => options.map((option, i) => `${LETTERS[i]}。${option}`);

export function flatten(key, source) {
  const passages = (list) =>
    list.flatMap(({ passage, questions }) =>
      questions.map(([prompt, correct, wrong, zh]) => ({ passage, prompt, correct, wrong, zh })),
    );
  switch (key) {
    case "kanji":
    case "orthography":
    case "iikae":
      return source.map(([passage, correct, wrong, zh]) => ({
        passage,
        prompt: {
          kanji: "＿＿＿の読み方はどれですか。",
          orthography: "＿＿＿を漢字で書くとどれですか。",
          iikae: "＿＿＿に意味が最も近いものはどれですか。",
        }[key],
        correct,
        wrong,
        zh,
      }));
    case "gokeisei":
    case "bunmyaku":
    case "bunpou":
      return source.map(([passage, correct, wrong, zh]) => ({
        passage,
        prompt: "（　）に入るものはどれですか。",
        correct,
        wrong,
        zh,
      }));
    case "youhou":
      return source.map(([word, correct, wrong, zh]) => ({
        prompt: `「${word}」の使い方として最もよいものはどれですか。`,
        correct,
        wrong,
        zh,
      }));
    case "kumitate":
      return source.map(([before, chunks, after, star, zh]) => ({
        passage: `${before}　${chunks.map((_, i) => (i === star ? "＿★＿" : "＿＿＿")).join("　")}　${after}`,
        prompt: "★ に入るものはどれですか。",
        correct: chunks[star],
        wrong: chunks.filter((_, i) => i !== star),
        zh: `正確語順：「${before}${chunks.join("")}${after}」。${zh}`,
      }));
    case "bunshou":
      return passages([source]);
    case "kadai":
    case "point":
      // The question is asked before the talk and again after it.
      return source.map(({ s, q, lines, a: [correct, wrong, zh] }) => ({
        prompt: q,
        script: [`${s}${q}`, ...lines, q],
        correct,
        wrong,
        zh,
      }));
    case "gaiyou":
      return source.map(({ s, q, lines, a: [correct, wrong, zh] }) => ({
        prompt: q,
        script: [s, ...lines, q],
        correct,
        wrong,
        zh,
      }));
    case "hatsuwa":
      return source.map(({ s, a: [correct, wrong, zh] }) => ({
        prompt: s,
        script: [s],
        correct,
        wrong,
        zh,
      }));
    case "sokuji":
      return source.map(([line, correct, wrong, zh]) => ({
        prompt: line,
        script: [line],
        correct,
        wrong,
        zh,
      }));
    case "tougouListening":
      return source.flatMap(({ s, heard, lines, questions }) =>
        questions.map(([prompt, correct, wrong, zh]) => ({
          prompt,
          heard,
          script: [s, ...lines, prompt],
          correct,
          wrong,
          zh,
        })),
      );
    default:
      return passages(source);
  }
}

// A fixed scatter: 7 is coprime with 4 and 3, and the n/size term breaks the
// cycle, so positions come out even without repeating a visible pattern.
export function placeAnswer({ correct, wrong }, n) {
  const size = wrong.length + 1;
  const answer = (n * 7 + Math.floor(n / size) * 2 + Math.floor(n / 5)) % size;
  const options = [...wrong];
  options.splice(answer, 0, correct);
  return { options, answer };
}

export function buildFullMock({ id, title, level, period, minutes }, paper) {
  const questions = [];
  for (const part of FULL_PAPER[level]) {
    for (const item of flatten(part.key, paper[part.key])) {
      const n = questions.length;
      const { options, answer } = placeAnswer(item, n);
      const heard = item.heard ?? Boolean(part.heard);
      const script = item.script && [
        ...item.script,
        ...(heard ? optionLines(options) : []),
      ];
      questions.push({
        id: `${id}-q${n + 1}`,
        section: part.section,
        type: part.type,
        instruction: part.instruction,
        ...(item.passage ? { passage: item.passage } : {}),
        ...(script ? { audioText: script.join("\n") } : {}),
        ...(heard ? { heard: true } : {}),
        prompt: item.prompt,
        options,
        answer,
        explanationZh: item.zh,
      });
    }
  }
  return {
    id,
    title,
    level,
    category: "assessment",
    kind: "full",
    unlockPeriod: period,
    durationMinutes: minutes,
    threshold: 60,
    scoreTotal: 100,
    sourceRefs: ["self-authored", "https://www.jlpt.jp/guideline/testsections.html"],
    license: "CC BY 4.0 — 自編題目；官方連結僅供題型參考",
    questionCount: questions.length,
    questions,
  };
}
