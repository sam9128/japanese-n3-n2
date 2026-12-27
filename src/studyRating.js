// What an answer does to a card's record.
//
// The study flow used to be flip-the-card then rate yourself, so `rating` came
// straight from the learner. It now comes from answering a question, which
// creates a problem the self-rating did not have: a four-option question is
// right one time in four by chance, and `rating` is what unlocks the next batch
// of new material. Marking a card learned on one correct answer would let a
// guess open new lessons.
//
// So a card needs two correct answers in a row, and — enforced by the caller —
// at most one of them per round, meaning they cannot both come from the same
// pass through the batch.

export const MASTERY_STREAK = 2;

/**
 * The next `streak` and `rating` for a card, given how it was just answered.
 *
 * Ratings keep their existing meanings because everything downstream reads
 * them: `unlockSchedule` opens the next batch when every card is good/easy,
 * and the monthly report and daily pace both count good/easy as complete.
 * Nothing there had to change — only where the rating comes from.
 *
 * "hard" carries the in-between state of answered-right-once. It is not a
 * perfect fit for the label 有點難, but it is the only non-mastered rating that
 * is not 再一次, and it behaves correctly: the card still shows as outstanding
 * and still blocks the batch.
 */
export function nextProgressFromAnswer(previous = {}, correct) {
  if (!correct) return { streak: 0, rating: "again" };
  const streak = (Number(previous.streak) || 0) + 1;
  return { streak, rating: streak >= MASTERY_STREAK ? "good" : "hard" };
}

// The escape hatch for a word the learner already knows cold. Sets the streak to
// the mastery threshold as well, so a later wrong answer drops it to a genuine
// zero rather than to a value that would re-master it on the next correct one.
export function markAlreadyKnown() {
  return { streak: MASTERY_STREAK, rating: "easy" };
}

/**
 * Got wrong last time. "hard" alone does not say so: on a card it means answered right
 * once, and those carry a streak; on a 閱讀 or 聽力 item it means some answers were wrong.
 */
export const isMissed = (record) =>
  record?.lastQuizCorrect === false ||
  record?.rating === "again" ||
  (record?.rating === "hard" && !record.streak);

export const isMasteredRating = (rating) => rating === "good" || rating === "easy";

/**
 * The cards a round should ask about: everything in the batch not yet mastered.
 *
 * A round asks each outstanding card exactly once, which is what keeps a streak
 * from being filled twice in the same pass. Cards answered wrong simply come
 * back in the next round, so there is no separate re-queue to keep in sync.
 */
export function roundCards(batch = [], progress = {}) {
  return batch.filter((item) => !isMasteredRating(progress[item.id]?.rating));
}

const REVIEWS_PER_ROUND = 2;
const DAY = 24 * 60 * 60 * 1000;
// Days until a learned card is asked again, by how many reviews in a row were right.
const REVIEW_GAPS = [7, 14, 30, 60, 120];

const midnight = (time) => new Date(time).setHours(0, 0, 0, 0);

/**
 * How far through its gap a card is: 1 is due today, 2 is twice as long as planned.
 * Counted in dates, so a card missed at night is due in the morning.
 */
function lateness(record, now) {
  const gap = record.lastQuizCorrect === false ? 1 : REVIEW_GAPS[Math.min(record.reviews || 0, REVIEW_GAPS.length - 1)];
  const last = Date.parse(record.lastQuizAt || record.updatedAt) || 0;
  return Math.round((midnight(now) - midnight(last)) / DAY) / gap;
}

/**
 * Reviews in a row that were right, which is what makes the gap grow. A card asked before it
 * was due says little, so that one does not count; after a miss the first right answer only
 * brings the card back to the shortest gap.
 */
export function nextReviews(previous = {}, correct, now = Date.now()) {
  if (!correct || previous.lastQuizCorrect === false) return 0;
  return (previous.reviews || 0) + (lateness(previous, now) >= 1 ? 1 : 0);
}

/**
 * Learned cards that are due again: missed ones first, a day later, then the most overdue.
 * "easy" is the learner's own 很熟，別再問我, so those stay out.
 */
export function dueReviews(items = [], progress = {}, now = Date.now(), count = REVIEWS_PER_ROUND) {
  return items
    .filter((item) => progress[item.id]?.rating === "good")
    .map((item) => {
      const record = progress[item.id];
      return { item, missed: record.lastQuizCorrect === false, late: lateness(record, now) };
    })
    .filter(({ late }) => late >= 1)
    .sort((a, b) => b.missed - a.missed || b.late - a.late)
    .slice(0, count)
    .map(({ item }) => item);
}
