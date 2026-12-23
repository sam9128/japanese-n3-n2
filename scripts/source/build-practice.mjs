// The 文字・語彙 and 文法 sets on the 分科練習 page: every month holds those two
// sections of one real paper, 大問 by 大問.
//
// Answering them does not grade a card: practice must not be a second route to
// unlocking new material, which is why nothing here carries a rating.
import { flatten, placeAnswer } from "./build-full-mocks.mjs";
import { FULL_PAPER } from "./jlpt-formats.mjs";
import { n3Practice } from "./practice-n3.mjs";
import { n2Practice } from "./practice-n2.mjs";

export function buildPractice() {
  const items = [];
  Object.entries({ N3: n3Practice, N2: n2Practice }).forEach(([level, months]) =>
    Object.entries(months).forEach(([period, sets], monthIndex) => {
      let n = 0;
      for (const part of FULL_PAPER[level].filter((row) => sets[row.key])) {
        for (const item of flatten(part.key, sets[part.key])) {
          n += 1;
          items.push({
            section: part.section,
            type: part.type,
            instruction: part.instruction,
            ...(item.passage ? { passage: item.passage } : {}),
            prompt: item.prompt,
            // Months are the same length; without the offset their answer keys repeat.
            ...placeAnswer(item, items.length + monthIndex),
            explanationZh: item.zh,
            id: `practice-${level.toLowerCase()}-${period}-${String(n).padStart(2, "0")}`,
            category: "practice",
            level,
            unlockPeriod: period,
            sourceRefs: ["self-authored", "https://www.jlpt.jp/e/samples/sampleindex.html"],
            license: "CC BY 4.0 — 自編題目；官方連結僅供題型參考",
          });
        }
      }
    }),
  );
  return items;
}
