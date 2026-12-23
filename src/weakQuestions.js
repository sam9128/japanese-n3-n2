/**
 * 錯題複習 — every question the learner got wrong, on a paper or in 分科練習, brought
 * back a few days apart until it has been answered right three times.
 *
 * Papers: only the latest attempt counts, so a retake that gets a question right
 * takes it out. 分科練習: a miss is written down when it happens (`drills`), and the
 * saved answers cover the misses made before that record existed.
 */

export const SECTIONS = ["文字・語彙", "文法", "読解", "聴解"];

// Days until the next try after 0, 1 and 2 right answers in a row. The third clears it.
export const DRILL_GAPS = [1, 3, 7];
const DRILL_SIZE = 20;

/** The most recent submission per assessment. */
export function latestAttempts(results = []) {
  const latest = new Map();
  for (const result of results) {
    if (!result?.assessmentId) continue;
    const seen = latest.get(result.assessmentId);
    const at = String(result.completedAt || "");
    if (!seen || at > String(seen.completedAt || "")) latest.set(result.assessmentId, result);
  }
  return latest;
}

/** What one more answer does to a question's drill record. */
export function nextDrillRecord(previous, correct, now = new Date()) {
  // A question cleared earlier and missed again starts over.
  const streak = correct ? (previous?.correct ? 0 : previous?.streak || 0) + 1 : 0;
  // Local midnight, so a question answered at night is due in the morning.
  const due = new Date(now.getFullYear(), now.getMonth(), now.getDate() + (DRILL_GAPS[streak] || 0));
  return {
    streak,
    correct: streak >= DRILL_GAPS.length,
    dueAt: due.toISOString(),
    attempts: (previous?.attempts || 0) + 1,
    updatedAt: now.toISOString(),
  };
}

/** 分科練習 in the shape the papers use, whichever of its four parts it came from. */
export function practiceQuestions(data) {
  const row = (item, question, index) => ({
    question,
    index,
    examId: `practice-${item.unlockPeriod}`,
    examTitle: `分科練習 ${item.unlockPeriod.replace("-", "/")}`,
    kind: "practice",
    level: item.level,
    unlockPeriod: item.unlockPeriod,
    section: question.section,
  });
  const media = (items, section) =>
    items.flatMap((item, index) =>
      item.questions.map((question) =>
        row(
          item,
          {
            ...question,
            section,
            type: question.jlptType,
            passage: item.content,
            audioText: item.audioText,
            heard: item.heard,
            explanationZh: question.explanation,
          },
          index,
        ),
      ),
    );
  return [
    ...(data.practice || []).map((question, index) => row(question, question, index)),
    ...media(data.reading || [], "読解"),
    ...media(data.listening || [], "聴解"),
  ];
}

/**
 * Unanswered questions are deliberately not wrong answers — an early submission
 * would otherwise flood the set with questions the learner never saw. They are
 * counted separately so the summary can say so.
 *
 * `all` also holds the cleared ones, because the drill on screen still has to show a
 * question it has just cleared.
 */
export function weakQuestions({
  assessments = [],
  results = [],
  practice = [],
  practiceAnswers = {},
  drills = [],
  now = new Date(),
} = {}) {
  const byId = new Map(assessments.map((item) => [item.id, item]));
  const records = new Map(drills.map((record) => [record.id, record]));
  const all = [];
  let unanswered = 0;
  const add = (row, picked, record) =>
    all.push({
      ...row,
      picked,
      streak: record?.streak || 0,
      cleared: Boolean(record?.correct),
      dueAt: record?.dueAt,
      due: !record?.correct && (!record?.dueAt || new Date(record.dueAt) <= now),
    });
  for (const [assessmentId, result] of latestAttempts(results)) {
    const exam = byId.get(assessmentId);
    if (!exam) continue; // a result left over from material that no longer exists
    exam.questions.forEach((question, index) => {
      const picked = result.answers?.[index];
      if (picked === undefined || picked === null) {
        unanswered += 1;
        return;
      }
      if (picked === question.answer) return;
      const record = records.get(question.id);
      // Missed again on a later sitting: what was cleared before no longer counts.
      const stale = String(result.completedAt || "") > String(record?.updatedAt || "");
      add(
        { question, index, examId: exam.id, examTitle: exam.title, kind: exam.kind, level: exam.level, section: question.section },
        picked,
        stale ? undefined : record,
      );
    });
  }
  for (const row of practice) {
    const record = records.get(row.question.id);
    const picked = practiceAnswers[row.question.id];
    if (record || (picked !== undefined && picked !== row.question.answer))
      add(row, record?.picked ?? picked, record);
  }
  // Group the drill by section so it reads like the paper, and keep papers in order
  // inside each section.
  all.sort((a, b) => {
    const bySection = SECTIONS.indexOf(a.section) - SECTIONS.indexOf(b.section);
    if (bySection !== 0) return bySection;
    if (a.examId !== b.examId) return a.examId.localeCompare(b.examId);
    return a.index - b.index;
  });
  const wrong = all.filter((row) => !row.cleared);
  const bySection = Object.fromEntries(
    SECTIONS.map((section) => [section, wrong.filter((row) => row.section === section).length]),
  );
  return { all, wrong, due: wrong.filter((row) => row.due), total: wrong.length, unanswered, bySection };
}

/** One sitting's worth, taken from the sections in turn so no section is crowded out. */
export function drillQueue(due, size = DRILL_SIZE) {
  const groups = SECTIONS.map((section) => due.filter((row) => row.section === section));
  const picked = new Set();
  for (let index = 0; picked.size < size && groups.some((group) => group[index]); index += 1)
    for (const group of groups) if (group[index] && picked.size < size) picked.add(group[index]);
  return due.filter((row) => picked.has(row));
}
