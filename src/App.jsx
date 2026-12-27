import {
  addTransitionType,
  startTransition,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  ViewTransition,
} from "react";
import {
  formatPeriod,
  isUnlocked,
  loadStudyData,
  PERIODS,
} from "./data";
import {
  getAll,
  loadSnapshot,
  migrateLegacyProgress,
  notifyRemoteApplied,
  put,
  REMOTE_APPLIED_EVENT,
  resetReissuedProgress,
  restoreSnapshot,
} from "./db";
import { getJapaneseVoices, playQuestions, speakJapanese, stopSpeech } from "./speech";
import { examPages, passageGroups } from "./examPages";
import { calculateDailyProgress } from "./dailyProgress";
import { planToday, unlockedThrough as unlockedThroughFor } from "./unlockSchedule";
import { studyBalance } from "./studyBalance";
import { readingSpeed } from "./readingSpeed";
import { drillQueue, nextDrillRecord, practiceQuestions, weakQuestions, SECTIONS } from "./weakQuestions";
import { assessmentStats, isPassed, passEstimate, typeAccuracy } from "./assessmentStats";
import { masteredSenseCount } from "./senseProgress";
import { buildMonthlyReport, reportablePeriods } from "./monthlyReport";
import DriveSyncPanel from "./DriveSyncPanel";
import { backupProblem } from "./syncData";
import { buildQuizQuestion, buildStudyQuiz, isRoundEnding, rememberQuizRound } from "./studyQuiz";
import {
  dueReviews,
  isMissed,
  MASTERY_STREAK,
  markAlreadyKnown,
  nextProgressFromAnswer,
  nextReviews,
  roundCards,
} from "./studyRating";
import {
  DEFAULT_SCHEDULE_SETTINGS,
  normalizeScheduleSettings,
  withScheduleUpdatedAt,
} from "./scheduleSettings";
import { useGoogleDriveSync } from "./useGoogleDriveSync";

const NAV = [
  ["today", "今日學習", "今"],
  ["library", "教材庫", "本"],
  ["media", "分科練習", "練"],
  ["mock", "模考", "試"],
  ["progress", "進度成果", "績"],
  ["settings", "設定", "設"],
];
const MEDIA_TABS = [
  ["vocab", "文字・語彙"],
  ["grammar", "文法"],
  ["reading", "閱讀"],
  ["listening", "聽力"],
];
const EMPTY = {
  vocabulary: [],
  grammar: [],
  reading: [],
  listening: [],
  assessments: [],
  index: { counts: {} },
};
const STRONG_RATINGS = new Set(["good", "easy"]);
const RATING_LABELS = { again: "答錯", hard: "練習中", good: "記得", easy: "很熟" };
const LIBRARY_PAGE_SIZES = [30, 60, 120];
const DEFAULT_PAGE_STATES = {
  today: {
    scrollY: 0,
    quiz: null,
    recentQuizRounds: [],
    reviewRound: 0,
    reviewFirst: null, // the day the learner chose to take the due cards first
  },
  library: {
    query: "",
    type: "vocabulary",
    period: "all",
    onlyWeak: false,
    page: 1,
    pageSize: 30,
    scrollY: 0,
  },
  media: {
    type: "reading",
    selected: 0,
    answers: {},
    times: {},
    startedAt: null,
    summaries: {},
    scrollY: 0,
  },
  mock: {
    examId: null,
    answers: {},
    startedAt: null,
    review: null,
    scrollY: 0,
  },
  progress: { scrollY: 0, reportPeriod: null },
  settings: { scrollY: 0 },
};

/**
 * Changes which <Screen> is shown, moving the way the two really lie:
 * "left" / "right" for neighbours on a strip, "up" / "down" for what comes before or
 * after in a list, "in" / "out" for opening something and coming back from it.
 * null fades: the same thing in another state.
 */
function swap(motion, update) {
  // A closing screen shrinks around the part in view, however far down it is.
  document.documentElement.style.setProperty("--scrolled", `${window.scrollY}px`);
  startTransition(() => {
    if (motion) addTransitionType(motion);
    update();
  });
}
const sideways = (step) => (step > 0 ? "right" : "left");
const MOTIONS = { left: "left", right: "right", up: "up", down: "down", in: "in", out: "out", default: "fade" };

/** One screenful that is swapped as a whole: give it a new key and change it through swap(). */
function Screen({ children }) {
  return (
    <ViewTransition enter={MOTIONS} exit={MOTIONS} default="none">
      {children}
    </ViewTransition>
  );
}

/**
 * Moves the page to `node`. Returns the jump, for held(): until the reader scrolls on,
 * the question jumped to stays the current one, even where it cannot reach the top.
 */
function jumpTo(node, smooth) {
  if (!node) return null;
  if (!smooth || matchMedia("(prefers-reduced-motion: reduce)").matches) {
    node.scrollIntoView();
    return { y: window.scrollY, until: 0 };
  }
  const { scrollY, innerHeight } = window;
  const top = scrollY + node.getBoundingClientRect().top - parseFloat(getComputedStyle(node).scrollMarginTop);
  const y = Math.max(0, Math.min(top, document.documentElement.scrollHeight - innerHeight));
  // From far away, start one screen short: whole pages rushing past are only a blur.
  if (Math.abs(y - scrollY) > innerHeight) window.scrollTo(0, y - Math.sign(y - scrollY) * innerHeight);
  window.scrollTo({ top: y, behavior: "smooth" });
  return { y, until: performance.now() + 1000 };
}
const held = (jump) =>
  Boolean(jump) && (performance.now() < jump.until || Math.abs(window.scrollY - jump.y) < 100);
/** Points out the question jumped to, which may not have moved at all. */
const glow = (node) =>
  node?.animate({ outline: ["2px solid var(--gold)", "2px solid transparent"], outlineOffset: ["4px", "4px"] }, 1200);

function mergeUiSession(saved, defaultPeriod) {
  const pages = Object.fromEntries(
    Object.entries(DEFAULT_PAGE_STATES).map(([key, value]) => [
      key,
      { ...value, ...(saved?.pages?.[key] || {}) },
    ]),
  );
  // `viewPeriod` is only which month the learner is browsing. Unlocking is derived
  // from the date now.
  //
  // The legacy `activePeriod` is deliberately NOT inherited: it doubled as the
  // unlock gate and was frozen at whichever month the app was first opened, so a
  // saved 115-07 was never a browsing choice the learner made. Carrying it over
  // would leave old sessions parked on the wrong month.
  const savedPeriod = saved?.viewPeriod;
  const candidate = PERIODS.includes(savedPeriod) ? savedPeriod : defaultPeriod;
  // Still clamped, so a session restored from Drive cannot point past today.
  const viewPeriod =
    PERIODS.indexOf(candidate) > PERIODS.indexOf(defaultPeriod)
      ? defaultPeriod
      : candidate;
  return {
    view: NAV.some(([id]) => id === saved?.view) ? saved.view : "today",
    viewPeriod,
    pages,
    updatedAt: saved?.updatedAt || new Date(0).toISOString(),
  };
}

function useUiSession(defaultPeriod) {
  const [session, setSession] = useState(() =>
    mergeUiSession(null, defaultPeriod),
  );
  const [ready, setReady] = useState(false);
  useEffect(() => {
    const load = () =>
      getAll("settings")
        .then((items) => {
          let local = null;
          try {
            local = JSON.parse(
              localStorage.getItem("nihongo-stairs-ui-session"),
            );
          } catch {
            /* ignore malformed local mirror */
          }
          const stored = items.find((item) => item.id === "ui-session")?.value;
          const saved =
            new Date(local?.updatedAt || 0) > new Date(stored?.updatedAt || 0)
              ? local
              : stored;
          setSession(mergeUiSession(saved, defaultPeriod));
        })
        .finally(() => setReady(true));
    void load();
    window.addEventListener(REMOTE_APPLIED_EVENT, load);
    return () => window.removeEventListener(REMOTE_APPLIED_EVENT, load);
  }, [defaultPeriod]);
  useEffect(() => {
    if (!ready) return;
    localStorage.setItem("nihongo-stairs-ui-session", JSON.stringify(session));
    void put("settings", { id: "ui-session", value: session });
  }, [ready, session]);
  const updatePage = useCallback(
    (page, updater) =>
      setSession((current) => {
        const previous = current.pages[page] || {};
        const next =
          typeof updater === "function"
            ? updater(previous)
            : { ...previous, ...updater };
        return {
          ...current,
          pages: { ...current.pages, [page]: next },
          updatedAt: new Date().toISOString(),
        };
      }),
    [],
  );
  const setView = useCallback((nextView, motion) => {
    const { scrollY } = window; // the updater runs later, once the new page renders
    const at = (id) => NAV.findIndex(([x]) => x === id);
    // On a phone 設定 is not on the bottom bar, so it is opened rather than moved to.
    const aside = [nextView, session.view].includes("settings") && matchMedia("(max-width: 700px)").matches;
    const way = aside ? (nextView === "settings" ? "in" : "out") : sideways(at(nextView) - at(session.view));
    swap(motion || way, () =>
      setSession((current) => ({
        ...current,
        view: nextView,
        pages: {
          ...current.pages,
          [current.view]: { ...current.pages[current.view], scrollY },
        },
        updatedAt: new Date().toISOString(),
      })),
    );
  }, [session.view]);
  const setViewPeriod = useCallback(
    (viewPeriod) =>
      setSession((current) => ({
        ...current,
        viewPeriod,
        updatedAt: new Date().toISOString(),
      })),
    [],
  );
  return { session, ready, updatePage, setView, setViewPeriod };
}

// Re-derives the unlocked period from the clock so a month or week boundary takes
// effect on a session that is simply left open, without a reload.
function useUnlockedThrough() {
  const [period, setPeriod] = useState(() => unlockedThroughFor());
  useEffect(() => {
    const tick = () => {
      const next = unlockedThroughFor();
      setPeriod((current) => (current === next ? current : next));
    };
    const timer = setInterval(tick, 60000);
    document.addEventListener("visibilitychange", tick);
    window.addEventListener("focus", tick);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", tick);
      window.removeEventListener("focus", tick);
    };
  }, []);
  return period;
}

// The clock value the weekly cap is measured against. Kept in state for the same
// reason: crossing Monday midnight must lift the cap on an open session.
function useToday() {
  const [today, setToday] = useState(() => new Date());
  useEffect(() => {
    const tick = () => {
      const next = new Date();
      setToday((current) =>
        current.toDateString() === next.toDateString() ? current : next,
      );
    };
    const timer = setInterval(tick, 60000);
    document.addEventListener("visibilitychange", tick);
    window.addEventListener("focus", tick);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", tick);
      window.removeEventListener("focus", tick);
    };
  }, []);
  return today;
}

/**
 * One question of a study round.
 *
 * This replaced the flip card: daily study is answering, not revealing. The
 * answer panel therefore has to carry everything the card's back used to —
 * meaning, usage note, example, translation, audio — because this is now the
 * only place the learner is taught the word. Showing just "correct / wrong"
 * would quiz them on material they were never shown.
 */
function StudyQuizPanel({
  quiz,
  settings,
  cardsById,
  reviewMode = false,
  outstanding = 0,
  onAnswer,
  onNext,
  onFinish,
  onKnown = null,
  switcher = null,
  slideIn = false,
}) {
  const questions = quiz?.questions || [];
  const currentIndex = Math.min(quiz?.current || 0, questions.length - 1);
  const question = questions[currentIndex];
  const isReview = reviewMode || question?.review;
  const answers = quiz?.answers || {};
  const answer = answers[currentIndex];
  const answeredCount = Object.keys(answers).length;
  const correctCount = Object.values(answers).filter((item) => item.correct)
    .length;
  const finished = questions.length > 0 && answeredCount >= questions.length;
  const cardRef = useRef(null);
  const advance = finished ? onFinish : onNext;
  // A mouse or a finger leaves the focus on what it pressed, and Enter, which moves on, would
  // press that again. A control reached with Tab keeps the focus: its click has no detail.
  useEffect(() => {
    const onClick = (event) => {
      if (event.detail) event.target.closest("a, summary, button")?.blur();
    };
    window.addEventListener("click", onClick, true); // on the way down: 播放例句 stops its clicks
    return () => window.removeEventListener("click", onClick, true);
  }, []);
  // Advancing used to leave the reader parked wherever the previous answer had
  // pushed them — the new question rendered above the fold. Bring the card back
  // to the top of the viewport on every change instead.
  useEffect(() => {
    const node = cardRef.current;
    if (!node) return;
    // Measured after a frame: removing the previous answer panel shrinks the
    // page, so a position read during this render is already stale and lands
    // short of the question.
    // Straight after commit, with no animation and no rAF. The card's own top
    // does not move when the answer panel goes — the panel is inside it — so
    // there is nothing to wait for. Both alternatives were tried and neither
    // holds: a smooth scroll is cancelled by the page shrinking underneath it,
    // and a scroll issued from inside requestAnimationFrame is reset before the
    // next paint.
    const top = node.getBoundingClientRect().top + window.scrollY - 12;
    // Only ever scroll up — never drag the reader down to a card they can see.
    if (window.scrollY > top) window.scrollTo(0, top);
  }, [currentIndex, quiz?.id]);
  // On a computer an answer sends the question and its options to the left half of the
  // card, beside the explanation. They glide there from where they stood, and a card that
  // a low screen cuts off comes into view on the way.
  const stood = useRef(null);
  const choose = useCallback((optionIndex) => {
    const parts = ".study-quiz-prompt, .study-quiz-options button, .study-quiz-footer";
    stood.current = [...cardRef.current.querySelectorAll(parts)].map((node) => [node, node.getBoundingClientRect()]);
    onAnswer(optionIndex);
  }, [onAnswer]);
  useLayoutEffect(() => {
    const moved = stood.current;
    stood.current = null;
    if (!moved || !matchMedia("(min-width: 900px)").matches) return;
    const { scrollY } = window;
    cardRef.current.scrollIntoView({ block: "nearest" });
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const scrolled = window.scrollY - scrollY;
    const glide = (node, x, y) =>
      node.animate({ transform: [`translate(${x}px, ${y}px)`, "none"] }, { duration: 240, easing: "cubic-bezier(0.2, 0, 0, 1)" });
    for (const [node, from] of moved) {
      const to = node.getBoundingClientRect();
      glide(node, from.left - to.left, from.top - to.top - scrolled);
    }
    if (scrolled) glide(cardRef.current.closest(".today-view"), 0, scrolled);
  }, [answer]);
  // On a keyboard: 1–4 answers, Enter or Space moves on. Cheap, and it makes a
  // long study session on a laptop far less tedious than reaching for the mouse.
  useEffect(() => {
    const onKey = (event) => {
      if (event.target.matches?.("input, textarea, select")) return;
      // Ctrl+2 is the browser's own, for changing tabs; it used to answer the question.
      if (event.ctrlKey || event.altKey || event.metaKey) return;
      if (!answer && /^[1-4]$/.test(event.key)) {
        const index = Number(event.key) - 1;
        if (index < (question?.options.length || 0)) {
          event.preventDefault();
          choose(index);
        }
        return;
      }
      if (answer && (event.key === "Enter" || event.key === " ")) {
        // A focused link or button keeps its own Enter; an answered option is disabled.
        if (event.target.closest?.("a, summary, button:enabled")) return;
        event.preventDefault();
        advance();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [answer, question, choose, advance]);
  if (!question) return null;
  const card = cardsById?.get(question.itemId);
  const assessedSense = card?.senses?.find((sense) => sense.id === question.senseId);
  const feedbackExample = assessedSense?.example ?? card?.examples?.[0];
  const streak = Number(answer?.streak) || 0;
  const asksReading = question.asks === "reading";
  return (
    <div className="lesson-card study-quiz-card" ref={cardRef}>
      <div className="lesson-top">
        <span>
          {isReview ? "複習" : "本批練習"} · 第 {currentIndex + 1} /{" "}
          {questions.length} 題
        </span>
        {switcher}
        <button
          disabled={asksReading && !answer}
          onClick={() => speakJapanese(question.audioText, settings)}
        >
          {asksReading ? "播放讀音" : "播放題目"}
        </button>
      </div>
      <div key={`${quiz.id}-${currentIndex}`} className={`study-quiz-main${slideIn ? " slide-in" : ""}${answer ? " answered" : ""}`}>
        <div className="study-quiz-prompt">
          <span className="quiz-type">
            {question.category === "grammar" ? "文法" : asksReading ? "單字 · 讀音" : "單字"}
          </span>
          <h2 lang="ja">{question.term}</h2>
          {!asksReading && <p className="reading" lang="ja">{question.reading}</p>}
          {question.context && <p lang="ja">{question.context}</p>}
          <p>
            {asksReading
              ? "這個詞怎麼讀？"
              : question.context
                ? "這個詞在句中是什麼意思？"
                : "請選出最接近的中文意思。"}
          </p>
        </div>
        <div className="study-quiz-options">
          {question.options.map((option, optionIndex) => {
            const isSelected = answer?.selectedIndex === optionIndex;
            const isCorrect = question.correctIndex === optionIndex;
            const stateClass = answer
              ? isCorrect
                ? "correct"
                : isSelected
                  ? "wrong"
                  : ""
              : "";
            return (
              <button
                key={`${question.itemId}:${option}`}
                className={`${isSelected ? "selected" : ""} ${stateClass}`}
                disabled={Boolean(answer)}
                onClick={() => choose(optionIndex)}
              >
                <b>{String.fromCharCode(65 + optionIndex)}</b>
                <span lang={asksReading ? "ja" : undefined}>{option}</span>
              </button>
            );
          })}
        </div>
        {answer && (
          <div
            className={`study-quiz-feedback ${
              answer.correct ? "correct" : "wrong"
            }`}
            role="status"
          >
            <strong>
              {answer.correct
                ? isReview
                  ? "答對了"
                  : streak >= MASTERY_STREAK
                    ? "答對了 · 這張達標"
                    : "答對了 · 再答對一次就達標"
                : "這題要再加強"}
            </strong>
            {/* Teach the assessed sense first, with the others available for comparison. */}
            {card ? (
              <div className="answer">
                <strong>{assessedSense ? `本題義項：${question.correctMeaning}` : card.meaningZh}</strong>
                {!assessedSense && <span className="usage-note">{card.usageZh}</span>}
                <div className="example-line">
                  <p lang="ja">{feedbackExample?.ja}</p>
                  <ExampleAudio
                    text={feedbackExample?.ja}
                    settings={settings}
                  />
                </div>
                <ExampleTranslation example={feedbackExample} />
                <VocabularySenses senses={card.senses} settings={settings} />
              </div>
            ) : (
              <span>正確意思：{question.correctMeaning}</span>
            )}
            {question.contextTranslationZh && <p>{question.contextTranslationZh}</p>}
            {card && onKnown && !question.review && answer.correct && (
              // Pressed again it would only store the same thing twice.
              answer.known ? (
                <span>✓ 已標為很熟，不會再問</span>
              ) : (
                <button
                  className="text-button already-known"
                  onClick={() => onKnown(question.itemId)}
                >
                  很熟，別再問我
                </button>
              )
            )}
          </div>
        )}
      </div>
      <footer className="study-quiz-footer">
        <span>
          已答 {answeredCount} · 正確 {correctCount} · 共 {questions.length}
          {outstanding > 0 ? ` · ${reviewMode ? "到期待複習" : "本批還剩"} ${outstanding} 張` : ""}
          <b className="quiz-hint">
            {answer ? "Enter 繼續" : "按 1–4 選答案"}
          </b>
        </span>
        <button disabled={!answer} onClick={advance}>
          {finished ? (reviewMode && outstanding > 0 ? "下一輪" : "完成這一輪") : "下一題"}
        </button>
      </footer>
    </div>
  );
}

function useLearningStore() {
  const [progress, setProgress] = useState({});
  const [events, setEvents] = useState([]);
  const [results, setResults] = useState([]);
  // The 錯題複習 record of each missed question. Kept apart from assessmentResults because a
  // drill is not a sitting: it has no score and no paper.
  const [drills, setDrills] = useState([]);
  const [ready, setReady] = useState(false);
  const load = useCallback(async () => {
    const [savedProgress, savedEvents, savedResults, savedDrills] = await Promise.all([
      getAll("cardProgress"),
      getAll("studyEvents"),
      getAll("assessmentResults"),
      getAll("drillResults"),
    ]);
    setProgress(Object.fromEntries(savedProgress.map((x) => [x.id, x])));
    setEvents(savedEvents);
    setResults(savedResults);
    setDrills(savedDrills);
  }, []);
  useEffect(() => {
    migrateLegacyProgress()
      .then(load)
      .finally(() => setReady(true));
    window.addEventListener(REMOTE_APPLIED_EVENT, load);
    return () => window.removeEventListener(REMOTE_APPLIED_EVENT, load);
  }, [load]);
  async function rate(item, rating, detail = {}) {
    const previous = progress[item.id] || {};
    const record = {
      ...previous,
      id: item.id,
      rating,
      attempts: (previous.attempts || 0) + 1,
      updatedAt: new Date().toISOString(),
    };
    const event = {
      id: crypto.randomUUID(),
      cardId: item.id,
      category: item.category,
      rating,
      occurredAt: record.updatedAt,
      ...detail,
    };
    await Promise.all([put("cardProgress", record), put("studyEvents", event)]);
    setProgress((old) => ({ ...old, [item.id]: record }));
    setEvents((old) => [...old, event]);
  }
  async function recordQuizAnswer(item, correct, detail = {}) {
    const previous = progress[item.id] || {};
    const now = new Date().toISOString();
    const record = {
      ...previous,
      id: item.id,
      quizAttempts: (previous.quizAttempts || 0) + 1,
      quizCorrect: (previous.quizCorrect || 0) + (correct ? 1 : 0),
      quizWrong: (previous.quizWrong || 0) + (correct ? 0 : 1),
      reviews: nextReviews(previous, correct),
      lastQuizCorrect: correct,
      lastQuizAt: now,
      updatedAt: now,
    };
    const event = {
      id: crypto.randomUUID(),
      cardId: item.id,
      category: item.category,
      type: "quiz",
      rating: correct ? "quiz-correct" : "quiz-wrong",
      quizCorrect: correct,
      occurredAt: now,
      ...detail,
    };
    await Promise.all([put("cardProgress", record), put("studyEvents", event)]);
    setProgress((old) => ({ ...old, [item.id]: record }));
    setEvents((old) => [...old, event]);
  }
  /**
   * Answering a card during daily study.
   *
   * Unlike recordQuizAnswer, this also grades the card: the daily flow is the
   * quiz now, so this is where `rating` comes from. It writes one study event,
   * not one per phase, so the monthly report still counts one answer as one
   * piece of work.
   */
  async function answerStudyCard(item, correct, detail = {}) {
    const previous = progress[item.id] || {};
    const now = new Date().toISOString();
    const { streak, rating } = nextProgressFromAnswer(previous, correct);
    const record = {
      ...previous,
      id: item.id,
      streak,
      rating,
      attempts: (previous.attempts || 0) + 1,
      quizAttempts: (previous.quizAttempts || 0) + 1,
      quizCorrect: (previous.quizCorrect || 0) + (correct ? 1 : 0),
      quizWrong: (previous.quizWrong || 0) + (correct ? 0 : 1),
      lastQuizCorrect: correct,
      lastQuizAt: now,
      updatedAt: now,
    };
    const event = {
      id: crypto.randomUUID(),
      cardId: item.id,
      category: item.category,
      rating,
      streak,
      quizCorrect: correct,
      occurredAt: now,
      ...detail,
    };
    await Promise.all([put("cardProgress", record), put("studyEvents", event)]);
    setProgress((old) => ({ ...old, [item.id]: record }));
    setEvents((old) => [...old, event]);
  }
  // "很熟，別再問我" — skip a word the learner already knows without making them
  // answer it twice.
  async function markKnown(item) {
    const previous = progress[item.id] || {};
    const now = new Date().toISOString();
    const { streak, rating } = markAlreadyKnown();
    const record = { ...previous, id: item.id, streak, rating, updatedAt: now };
    const event = {
      id: crypto.randomUUID(),
      cardId: item.id,
      category: item.category,
      rating,
      streak,
      skipped: true,
      occurredAt: now,
    };
    await Promise.all([put("cardProgress", record), put("studyEvents", event)]);
    setProgress((old) => ({ ...old, [item.id]: record }));
    setEvents((old) => [...old, event]);
  }
  async function saveResult(result) {
    await put("assessmentResults", result);
    setResults((old) => [...old.filter((x) => x.id !== result.id), result]);
  }
  // A review answer, or a miss in 分科練習 — `picked` is passed for the latter.
  async function recordDrillAnswer(questionId, examId, correct, picked) {
    const previous = drills.find((row) => row.id === questionId);
    const record = {
      ...previous,
      id: questionId,
      examId,
      picked: picked ?? previous?.picked,
      ...nextDrillRecord(previous, correct),
    };
    await put("drillResults", record);
    setDrills((old) => [...old.filter((row) => row.id !== questionId), record]);
  }
  return {
    progress,
    events,
    results,
    drills,
    recordDrillAnswer,
    ready,
    rate,
    recordQuizAnswer,
    answerStudyCard,
    markKnown,
    saveResult,
    reload: () => location.reload(),
  };
}

function Header({ view, setView, completed, menuOpen, setMenuOpen, drive }) {
  return (
    <>
      <header className="topbar">
        <button className="brand" onClick={() => setView("today")}>
          日語階梯 <span>N3 → N2</span>
        </button>
        <nav>
          {NAV.map(([id, label]) => (
            <button
              key={id}
              className={view === id ? "active" : ""}
              onClick={() => setView(id)}
            >
              {label}
            </button>
          ))}
        </nav>
        <button
          className={`account-chip ${drive.status}`}
          onClick={() => setView("settings")}
          title="使用 Google 雲端硬碟同步"
        >
          <i />
          {drive.connected ? "硬碟已連結" : "雲端硬碟"}
        </button>
        <ThemeButton />
        <div className="header-progress">
          <strong>{completed}</strong>
          <span>已完成</span>
        </div>
        <button
          className="hamburger"
          onClick={() => setMenuOpen(!menuOpen)}
          aria-label={menuOpen ? "關閉選單" : "開啟選單"}
          aria-expanded={menuOpen}
        >
          ☰
        </button>
      </header>
      <div className="drawer-backdrop" hidden={!menuOpen} onClick={() => setMenuOpen(false)} />
      <div className="drawer" hidden={!menuOpen}>
        {NAV.map(([id, label]) => (
          <button
            key={id}
            onClick={() => {
              setView(id);
              setMenuOpen(false);
            }}
          >
            {label}
          </button>
        ))}
      </div>
    </>
  );
}

function ExampleAudio({ text, settings, label = "例句" }) {
  if (!text) return null;
  return (
    <button
      className="example-audio"
      type="button"
      onClick={(event) => {
        event.stopPropagation();
        speakJapanese(text, settings);
      }}
      aria-label={`播放${label}`}
    >
      ▶ 播放{label}
    </button>
  );
}

function ExampleTranslation({ example }) {
  if (!example?.zh) return null;
  return (
    <div className="example-translation">
      <p>
        <strong>中文翻譯：</strong>
        {example.zh}
      </p>
      {example.explanationZh ? (
        <p>
          <strong>中文解析：</strong>
          {example.explanationZh}
        </p>
      ) : null}
    </div>
  );
}

function DailyPaceCard({ pace, compact = false }) {
  const statusText = pace.beforePlan
    ? "計畫尚未開始"
    : pace.afterPlan
      ? "年度計畫已結束"
      : pace.status === "ahead"
        ? `超前 ${pace.delta} 項`
        : pace.status === "behind"
          ? `落後 ${Math.abs(pace.delta)} 項`
          : "符合進度";
  const guidance = pace.beforePlan
    ? "可以先熟悉操作，正式進度會從 115/07 開始計算。"
    : pace.afterPlan
      ? "已按年度總目標計算，請前往進度成果確認結案完成率。"
      : pace.status === "behind"
        ? `再完成 ${pace.remainingToExpected} 項即可追上今天進度。`
        : pace.status === "ahead"
          ? "目前已超前，可以安排複習或挑戰閱讀聽力。"
          : "今天已達標，保持目前節奏即可。";
  return (
    <section className={`daily-pace ${pace.status} ${compact ? "compact" : ""}`}>
      <div className="daily-pace-head">
        <div>
          <span className="eyebrow">
            DAILY PACE · {formatPeriod(pace.currentPeriod)} · 第 {pace.day}/
            {pace.daysInMonth} 天
          </span>
          <h2>
            實際 {pace.actualTotal.toLocaleString()} / 今日應達{" "}
            {pace.expectedTotal.toLocaleString()}
          </h2>
          <p>
            今日新增目標 {pace.todayTargetTotal} 項。{guidance}
          </p>
        </div>
        <strong className="pace-indicator" aria-label={`學習進度：${statusText}`}>
          {statusText}
        </strong>
      </div>
      <div
        className="daily-pace-bar"
        role="progressbar"
        aria-valuemin="0"
        aria-valuemax={Math.max(1, pace.expectedTotal)}
        aria-valuenow={Math.min(pace.actualTotal, pace.expectedTotal)}
      >
        <i style={{ width: `${pace.percent}%` }} />
      </div>
      <div className="daily-pace-grid">
        {pace.categories.map((item) => (
          <article key={item.key}>
            <span>{item.label}</span>
            <strong>
              {item.actual.toLocaleString()} / {item.expected.toLocaleString()}
            </strong>
            <small>今日目標 +{item.todayTarget}</small>
          </article>
        ))}
      </div>
    </section>
  );
}

const systemDark = window.matchMedia("(prefers-color-scheme: dark)");

/**
 * 暗黑模式. index.html sets the first theme before anything is drawn. The choice stays on
 * this device, and choosing what the system already shows goes back to following it.
 */
function ThemeButton() {
  const [theme, setTheme] = useState(document.documentElement.dataset.theme);
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);
  useEffect(() => {
    const follow = () => {
      if (!localStorage.getItem("nihongo-stairs-theme")) setTheme(systemDark.matches ? "dark" : "light");
    };
    systemDark.addEventListener("change", follow);
    return () => systemDark.removeEventListener("change", follow);
  }, []);
  const next = theme === "dark" ? "light" : "dark";
  const label = next === "dark" ? "切換到暗黑模式" : "切換到淺色模式";
  return (
    <button
      type="button"
      className="theme-button"
      aria-label={label}
      title={label}
      onClick={() => {
        if (systemDark.matches === (next === "dark")) localStorage.removeItem("nihongo-stairs-theme");
        else localStorage.setItem("nihongo-stairs-theme", next);
        setTheme(next);
      }}
    >
      {next === "dark" ? "☾" : "☀"}
    </button>
  );
}

/** Month switcher for 分科練習. It offers only the months that hold something. */
function PeriodPicker({ months, period, setViewPeriod, currentPeriod, hint }) {
  const index = months.indexOf(period);
  return (
    <div className="period-picker">
      <b>教材月份</b>
      {/* The stylesheet shows the row of months where it fits, else the menu and arrows. */}
      <div className="period-tabs" role="group" aria-label="教材月份">
        {months.map((month) => (
          <button
            key={month}
            type="button"
            className={month === period ? "active" : ""}
            aria-pressed={month === period}
            onClick={() => setViewPeriod(month)}
          >
            {formatPeriod(month)}
            {month === currentPeriod && <small>本月</small>}
          </button>
        ))}
      </div>
        <select
          value={period}
          aria-label="教材月份"
          onChange={(event) => setViewPeriod(event.target.value)}
        >
          {months.map((month) => (
            <option key={month} value={month}>
              {formatPeriod(month)}
              {month === currentPeriod ? "（本月）" : ""}
            </option>
          ))}
        </select>
      <div className="period-step">
        <button
          type="button"
          onClick={() => setViewPeriod(months[index - 1])}
          disabled={index <= 0}
          aria-label="上一個月份"
        >
          ‹
        </button>
        <button
          type="button"
          onClick={() => setViewPeriod(months[index + 1])}
          disabled={index >= months.length - 1}
          aria-label="下一個月份"
        >
          ›
        </button>
      </div>
      {hint ? <span className="period-hint">{hint}</span> : null}
    </div>
  );
}

// Where to send the surplus. Used twice: by the ahead-of-pace nudge while cards
// are still open, and by the month-complete screen once they are not.
//
// It leads with what each section still owes rather than with a time estimate,
// because that number is the whole argument — "還差 7 題" is a reason to go, and
// "06 分" is not.
function MediaJump({ balance, goMedia }) {
  const line = (owed) =>
    owed > 0 ? `本月還差 ${owed} 題` : "本月已達標，可再練保持手感";
  return (
    <div className="media-jump">
      <button onClick={() => goMedia("reading")}>
        <strong>去做閱讀</strong>
        <small>{line(balance.reading)}</small>
      </button>
      <button onClick={() => goMedia("listening")}>
        <strong>去做聽力</strong>
        <small>{line(balance.listening)}</small>
      </button>
    </div>
  );
}

function MediaShortcuts({ goMedia, unlocked, children }) {
  return (
    <aside className="today-side">
      <h3>接下來</h3>
      <button className="task" onClick={() => goMedia("reading")}>
        <b>08 分</b>
        <span>
          閱讀理解
          <br />
          <small>{unlocked.r[0]?.term || "本月閱讀"}</small>
        </span>
      </button>
      <button className="task" onClick={() => goMedia("listening")}>
        <b>06 分</b>
        <span>
          逐句聽力
          <br />
          <small>{unlocked.l[0]?.term || "本月聽力"}</small>
        </span>
      </button>
      {children}
    </aside>
  );
}

function TodayView({
  data,
  activePeriod,
  today,
  store,
  settings,
  goMedia,
  pageState,
  updatePage,
  dailyPace,
  reviewCard,
}) {
  const unlocked = useMemo(
    () => ({
      v: data.vocabulary.filter((x) => isUnlocked(x, activePeriod)),
      g: data.grammar.filter((x) => isUnlocked(x, activePeriod)),
      r: data.reading.filter((x) => isUnlocked(x, activePeriod)),
      l: data.listening.filter((x) => isUnlocked(x, activePeriod)),
    }),
    [data, activePeriod],
  );
  const plan = useMemo(
    () =>
      planToday({
        vocabulary: unlocked.v,
        grammar: unlocked.g,
        isMastered: (item) => STRONG_RATINGS.has(store.progress[item.id]?.rating),
        date: today,
      }),
    [unlocked.v, unlocked.g, store.progress, today],
  );
  const { batches, reviewReason } = plan;
  const quizCandidates = useMemo(
    () => [...unlocked.v, ...unlocked.g],
    [unlocked.v, unlocked.g],
  );
  const quizItemsById = useMemo(
    () => new Map(quizCandidates.map((item) => [item.id, item])),
    [quizCandidates],
  );
  // What review mode drills: anything already studied. It used to also include
  // cards merely seen in this batch, which mattered when seeing a card was a
  // separate step from answering it. Answering is the only step now, so having
  // a progress record is the same thing as having met the card.
  // "easy" is 很熟，別再問我, and that holds here too.
  const learnedQuizPool = useMemo(
    () => quizCandidates.filter((item) => store.progress[item.id] && store.progress[item.id].rating !== "easy"),
    [quizCandidates, store.progress],
  );
  const dueCards = useMemo(
    () => dueReviews(learnedQuizPool, store.progress, today, Infinity),
    [learnedQuizPool, store.progress, today],
  );
  // In review mode each finished round bumps the counter, which changes the key
  // and lets the quiz effect below start the next one.
  const reviewRound = Number(pageState.reviewRound) || 0;
  const reviewKey = `${activePeriod}:review:${reviewRound}`;
  // The learner may take the due cards first while new ones wait: a choice for one day, or with
  // hundreds due the new ones would not come up again. A round that has begun stays until it is
  // closed, or the explanation of its last card would vanish.
  const reviewFirst =
    !plan.reviewMode &&
    (pageState.quiz?.batchKey === reviewKey ||
      (pageState.reviewFirst === today.toDateString() && dueCards.length > 0));
  // Mastering the last card of a batch opens the next one. The page stays until the round is
  // over, or that card's explanation would vanish and the reviews after it never be asked.
  const [quizPeriod, quizBatch] = pageState.quiz?.batchKey?.split(":") ?? [];
  const ending = quizPeriod === activePeriod && isRoundEnding(pageState.quiz) && batches[quizBatch];
  const { batchIndex, cards, reviewMode } = reviewFirst
    ? { ...plan, reviewMode: true }
    : ending
      ? { batchIndex: Number(quizBatch), cards: ending, reviewMode: false }
      : plan;
  // Read the pace per half rather than as one total: this page only teaches 單字
  // and 文法, so a surplus here is spendable only somewhere else.
  const balance = useMemo(() => studyBalance(dailyPace), [dailyPace]);
  const completedInBatch = cards.filter((item) =>
    STRONG_RATINGS.has(store.progress[item.id]?.rating),
  ).length;
  const batchCards = useMemo(() => {
    const grammar = cards.filter((item) => item.category === "grammar").length;
    return { grammar, vocabulary: cards.length - grammar };
  }, [cards]);
  const [notice, setNotice] = useState("");
  // The day the learner chose to go on drilling with nothing left that is due.
  const [extraDay, setExtraDay] = useState(null);
  const extra = extraDay === today.toDateString();
  const batchKey = reviewMode ? reviewKey : `${activePeriod}:${batchIndex}`;
  const activeQuiz =
    pageState.quiz?.batchKey === batchKey ? pageState.quiz : null;
  // The question the page opened on arrives with the page; the ones after it slide in.
  const questionKey = activeQuiz && `${activeQuiz.id}-${activeQuiz.current}`;
  const openedOn = useRef(null);
  openedOn.current ??= questionKey;
  const slideIn = questionKey !== openedOn.current;
  const previousBatchKey = useRef(batchKey);
  // These three run before the screen is painted, or the "batch done" card would flash
  // between one round and the next.
  useLayoutEffect(() => {
    if (previousBatchKey.current !== batchKey) {
      updatePage((current) => ({
        ...current,
        quiz: null,
      }));
      previousBatchKey.current = batchKey;
    }
  }, [batchKey, updatePage]);
  // The batch is the quiz now. A round asks every card in the batch that has not
  // reached 記得 exactly once — which is what stops a card filling its two-correct
  // streak twice in the same pass — and cards answered wrong simply reappear in
  // the next round, so there is no separate re-queue to keep in step.
  useLayoutEffect(() => {
    if (reviewMode || !cards.length || activeQuiz) return;
    const outstanding = roundCards(cards, store.progress);
    if (!outstanding.length) return;
    const ask = (item) =>
      buildQuizQuestion(item, quizCandidates, Math.random, store.events, store.progress[item.id]);
    const questions = [
      ...outstanding.map(ask),
      ...dueReviews(quizCandidates, store.progress).map((item) => ({ ...ask(item), review: true })),
    ].filter((question) => question.options.length >= 2);
    if (!questions.length) return;
    updatePage((current) => {
      if (current.quiz?.batchKey === batchKey) return current;
      return {
        ...current,
        quiz: {
          id: crypto.randomUUID(),
          batchKey,
          questions,
          current: 0,
          answers: {},
          startedAt: new Date().toISOString(),
        },
      };
    });
  }, [
    activeQuiz,
    batchKey,
    cards,
    quizCandidates,
    reviewMode,
    store.progress,
    store.events,
    updatePage,
  ]);
  // Review mode has no cards to reveal, so the quiz starts straight away and a
  // new round begins as soon as the previous one is finished, while cards are due.
  useLayoutEffect(() => {
    if (!reviewMode || activeQuiz || !(dueCards.length || extra)) return;
    const questions = buildStudyQuiz({
      pool: learnedQuizPool.length ? learnedQuizPool : quizCandidates,
      allCandidates: quizCandidates,
      progress: store.progress,
      events: store.events,
      recentQuizRounds: pageState.recentQuizRounds || [],
    });
    if (!questions.length) return;
    updatePage((current) => {
      if (current.quiz?.batchKey === batchKey) return current;
      return {
        ...current,
        quiz: {
          id: crypto.randomUUID(),
          batchKey,
          questions,
          current: 0,
          answers: {},
          startedAt: new Date().toISOString(),
        },
      };
    });
  }, [
    reviewMode,
    activeQuiz,
    batchKey,
    dueCards,
    extra,
    learnedQuizPool,
    pageState.recentQuizRounds,
    quizCandidates,
    store.progress,
    store.events,
    updatePage,
  ]);
  // The answer being stored. The next round is picked from what is stored, so it waits for
  // this: a slow phone would otherwise be asked the same card again.
  const storing = useRef(null);
  const answerQuiz = useCallback(
    (selectedIndex) => {
      const quiz = pageState.quiz;
      const currentIndex = quiz?.current || 0;
      const question = quiz?.questions?.[currentIndex];
      if (!question || quiz.answers?.[currentIndex]) return;
      const correct = selectedIndex === question.correctIndex;
      const answeredAt = new Date().toISOString();
      // The same pure rule the store is about to apply, so the panel can tell
      // the learner whether this answer finished the card or got it halfway.
      const { streak: resultStreak } = nextProgressFromAnswer(
        store.progress[question.itemId],
        correct,
      );
      updatePage((current) => {
        if (current.quiz?.id !== quiz.id) return current;
        return {
          ...current,
          quiz: {
            ...current.quiz,
            answers: {
              ...(current.quiz.answers || {}),
              [currentIndex]: { selectedIndex, correct, answeredAt, streak: resultStreak },
            },
          },
        };
      });
      const item = quizItemsById.get(question.itemId);
      if (item) {
        // Daily study grades the card — this is where `rating` now comes from.
        // Review mode is drilling material already mastered, so it only records
        // the attempt and must not be able to knock a card back down.
        const record = reviewMode || question.review ? store.recordQuizAnswer : store.answerStudyCard;
        storing.current = record(item, correct, {
          selectedOption: question.options[selectedIndex],
          correctOption: question.options[question.correctIndex],
          ...(question.senseId ? { senseId: question.senseId } : {}),
          ...(question.senseRevision ? { senseRevision: question.senseRevision } : {}),
          ...(question.contextId ? { contextId: question.contextId } : {}),
          quizRoundId: quiz.id,
          quizQuestion: currentIndex + 1,
          dailyBatch: reviewMode || question.review ? undefined : batchIndex + 1,
          unlockPeriod: activePeriod,
        });
      }
    },
    [
      activePeriod,
      batchIndex,
      pageState.quiz,
      quizItemsById,
      reviewMode,
      store,
      updatePage,
    ],
  );
  const nextQuizQuestion = useCallback(() => {
    updatePage((current) => {
      if (!current.quiz) return current;
      const maxIndex = Math.max(0, (current.quiz.questions || []).length - 1);
      return {
        ...current,
        quiz: {
          ...current.quiz,
          current: Math.min((current.quiz.current || 0) + 1, maxIndex),
        },
      };
    });
  }, [updatePage]);
  const finishQuiz = useCallback(async () => {
    const { quiz } = pageState;
    const itemIds = quiz.questions.map((question) => question.itemId);
    const moreDue = dueCards.some((item) => !itemIds.includes(item.id));
    await storing.current?.catch(() => {});
    if (reviewFirst && !moreDue) setNotice("到期的單字文法都複習完了，接著學新卡。");
    updatePage((current) => {
      if (current.quiz?.id !== quiz.id) return current; // pressed twice while it waited
      return {
        ...current,
        // Clearing the round lets the effect build the next one from whatever is
        // still outstanding — which is how a card answered wrong comes back.
        quiz: null,
        reviewFirst: moreDue ? current.reviewFirst : null,
        // Bumping the round is what makes review mode loop: the key changes, so
        // the effect above immediately builds the next set of questions.
        reviewRound: reviewMode
          ? (Number(current.reviewRound) || 0) + 1
          : current.reviewRound,
        recentQuizRounds: rememberQuizRound(current.recentQuizRounds || [], itemIds),
      };
    });
  }, [dueCards, pageState, reviewFirst, reviewMode, updatePage]);
  // The round goes too, or one that is ending would hold the page.
  const setReviewFirst = async (on) => {
    await storing.current?.catch(() => {});
    updatePage((current) => ({ ...current, quiz: null, reviewFirst: on ? today.toDateString() : null }));
  };
  // The unlock notice used to be raised by the rating buttons. Answering masters
  // a card now, so it is raised by the batch pointer moving on.
  //
  // It cannot be derived from "the current batch has nothing outstanding":
  // mastering the last card advances `batchIndex` in the same render, so `cards`
  // is already the next batch by the time anything could look at it.
  const seenBatchIndex = useRef(batchIndex);
  useEffect(() => {
    if (batchIndex <= seenBatchIndex.current) {
      seenBatchIndex.current = batchIndex;
      return;
    }
    seenBatchIndex.current = batchIndex;
    const hasNextBatch = Boolean(batches[batchIndex]?.length);
    const withinWeeklyCap = batchIndex < plan.allowedBatches;
    setNotice(
      hasNextBatch && withinWeeklyCap
        ? `上一批全部答對兩次，已自動開放第 ${batchIndex + 1} 批新內容。`
        : hasNextBatch
          ? "本批完成，但已達本週開放上限；先進入複習模式，下週一自動開放新進度。"
          : "本月單字與文法進度完成，去學學閱讀聽力吧！",
    );
  }, [batchIndex, batches, plan.allowedBatches]);
  if (!cards.length) {
    const nextUnlock = plan.nextUnlockAt;
    const nextUnlockText = `${nextUnlock.getMonth() + 1} 月 ${nextUnlock.getDate()} 日（週一）`;
    // The month's cards are done and nothing more opens until the next period
    // starts — a different wait from the weekly cap's, and a much longer one, so
    // it gets its own date and its own instruction.
    const monthDone = reviewReason === "month";
    const nextMonth = new Date(today.getFullYear(), today.getMonth() + 1, 1);
    const nextMonthText = `${nextMonth.getMonth() + 1} 月 ${nextMonth.getDate()} 日`;
    return (
      <section className="today-view">
        <div className="page-intro">
          <div>
            <span className="eyebrow">
              TODAY · {formatPeriod(activePeriod)} ·{" "}
              {monthDone ? "本月完成" : `複習第 ${reviewRound + 1} 輪`}
            </span>
            <h1>
              {monthDone
                ? "本月單字與文法進度完成，去學學閱讀聽力吧。"
                : "本週的新教材已全部開放。"}
            </h1>
            <p>
              {monthDone
                ? // Kept short on purpose: the card below carries the dates and
                  // the numbers, and this paragraph sits right above it.
                  "這個月的單字與文法都達標了。剩下的時間交給閱讀和聽力 —— 檢定的四個科目是分開計分的，另外兩科不會因為卡片背得多而變好。"
                : `到第 ${plan.allowance.week} 週為止，累計可開放 ${plan.allowance.vocabulary} 個單字、${plan.allowance.grammar} 條文法，都已放出。接下來先複習到期的卡，${nextUnlockText}自動開放新進度。`}
            </p>
          </div>
          <div className="today-ring">
            {monthDone ? (
              <>
                <strong>{balance.mediaOwed}</strong>
                <span>題</span>
                <small>閱讀聽力待做</small>
              </>
            ) : (
              <>
                <strong>{reviewRound + 1}</strong>
                <span>輪</span>
                <small>複習中</small>
              </>
            )}
          </div>
        </div>
        <div className="today-status">
          <DailyPaceCard pace={dailyPace} />
          {reviewCard}
        </div>
        <div className="dashboard-grid">
          {activeQuiz ? (
            <StudyQuizPanel
              quiz={activeQuiz}
              settings={settings}
              cardsById={quizItemsById}
              reviewMode
              slideIn={slideIn}
              outstanding={dueCards.length}
              onAnswer={answerQuiz}
              onNext={nextQuizQuestion}
              onFinish={finishQuiz}
            />
          ) : dueCards.length || extra ? (
            <Empty text="正在準備下一輪小測驗…" />
          ) : (
            <div className="lesson-card batch-done" role="status">
              <div className="lesson-top">
                <span>複習完成</span>
              </div>
              <div className="batch-done-main">
                <strong>今天的單字文法都複習完了</strong>
                <p>想多練，可以再抽其他背過的單字和文法。</p>
                <button className="primary" onClick={() => setExtraDay(today.toDateString())}>
                  繼續加練
                </button>
              </div>
            </div>
          )}
          <MediaShortcuts goMedia={goMedia} unlocked={unlocked}>
            {monthDone ? (
              <div className="week-card pace-nudge" role="status">
                <span>下個月才開放</span>
                <strong>本月的單字與文法已全部完成</strong>
                <p>
                  {nextMonthText}才會放出下個月的新卡，這個月不會再有新的單字文法。
                  {balance.mediaOwed > 0
                    ? `現在還推得動的只剩閱讀聽力：閱讀還差 ${balance.reading} 題、聽力還差 ${balance.listening} 題。`
                    : "閱讀與聽力也都達標了，接下來用複習和模考保持手感就好。"}
                </p>
                <MediaJump balance={balance} goMedia={goMedia} />
              </div>
            ) : (
              <div className="week-card unlock-notice" role="status">
                ↻ 複習模式：{nextUnlockText} 自動開放新教材
              </div>
            )}
          </MediaShortcuts>
        </div>
      </section>
    );
  }
  return (
    <section className="today-view">
      <div className="page-intro">
        <div>
          <span className="eyebrow">
            TODAY · {formatPeriod(activePeriod)} · 第 {batchIndex + 1} 批
          </span>
          <h1>把零碎時間，疊成日語實力。</h1>
          {/* Counted off the batch rather than written down: a month holds more
              words than patterns, so the rounds between two patterns are words
              only and a fixed sentence would be wrong on most of them. */}
          {cards.length > 0 && (
            <p>
              本批 {batchCards.vocabulary} 個單字
              {batchCards.grammar ? `、${batchCards.grammar} 個文法` : ""}
              ；全部標為「記得」或「很熟」後，自動開放下一批。
            </p>
          )}
        </div>
        <div className="today-ring">
          <strong>{completedInBatch}</strong>
          <span>/ {cards.length}</span>
          <small>本批達標</small>
        </div>
      </div>
      <div className="today-status">
        <DailyPaceCard pace={dailyPace} />
        {reviewCard}
      </div>
      {notice && (
        <div className="week-card unlock-notice" role="status">
          ✓ {notice}
        </div>
      )}
      <div className="dashboard-grid">
        {activeQuiz ? (
          <StudyQuizPanel
            quiz={activeQuiz}
            settings={settings}
            cardsById={quizItemsById}
            reviewMode={reviewMode}
            slideIn={slideIn}
            outstanding={reviewMode ? dueCards.length : roundCards(cards, store.progress).length}
            onAnswer={answerQuiz}
            onNext={nextQuizQuestion}
            onFinish={finishQuiz}
            // Two buttons rather than one that changes: focus would stay on it, and Enter
            // for the next question would switch back instead.
            switcher={
              reviewFirst ? (
                <button key="new" className="switcher" onClick={() => setReviewFirst(false)}>
                  回到新卡
                </button>
              ) : dueCards.length > 0 && (
                <button key="due" className="switcher" onClick={() => setReviewFirst(true)}>
                  先複習<span>到期的</span> {dueCards.length} 張
                </button>
              )
            }
            onKnown={
              reviewMode
                ? null
                : (itemId) => {
                    updatePage(({ quiz, ...page }) => {
                      const answer = { ...quiz.answers[quiz.current], streak: MASTERY_STREAK, known: true };
                      return { ...page, quiz: { ...quiz, answers: { ...quiz.answers, [quiz.current]: answer } } };
                    });
                    const item = quizItemsById.get(itemId);
                    if (item) storing.current = store.markKnown(item);
                  }
            }
          />
        ) : (
          <div className="lesson-card batch-done">
            <div className="lesson-top">
              <span>本批完成</span>
            </div>
            <div className="batch-done-main">
              <strong>這一批都答對兩次了</strong>
              <p>正在開放下一批…</p>
            </div>
          </div>
        )}
        <MediaShortcuts goMedia={goMedia} unlocked={unlocked}>
          {balance.suggestMedia && (
            <div className="week-card pace-nudge" role="status">
              <span>建議</span>
              <strong>
                單字文法已超前 {balance.cardsDelta} 項
                {balance.daysAhead >= 1 ? `（約 ${balance.daysAhead} 天份）` : ""}
              </strong>
              <p>
                這一批可以照常做完，但今天多出來的時間換到閱讀聽力更划算 ——
                閱讀還差 {balance.reading} 題、聽力還差 {balance.listening}{" "}
                題，而檢定四個科目是分開計分的。
              </p>
              <MediaJump balance={balance} goMedia={goMedia} />
            </div>
          )}
          <div className="week-card">
            <span>自動解鎖</span>
            <strong>
              {completedInBatch} / {cards.length} 張達標
            </strong>
            <p>
              本批全部達到「記得」以上就立即開放下一批。到第 {plan.allowance.week} 週為止，累計可開放{" "}
              {plan.allowance.vocabulary} 個單字、{plan.allowance.grammar} 條文法。
            </p>
          </div>
        </MediaShortcuts>
      </div>
    </section>
  );
}

function VocabularySenses({ senses, settings }) {
  if (!senses?.length) return null;
  return (
    <details>
      <summary>比較詞義（{senses.length}）</summary>
      <ol>
        {senses.map((sense) => (
          <li key={sense.id}>
            <strong>{sense.meaningZh}</strong>
            {sense.term && <p lang="ja">{sense.term}</p>}
            {sense.reading && (
              <button
                type="button"
                className="text-button"
                onClick={() => speakJapanese(sense.reading, settings)}
                aria-label={`播放義項讀音（${sense.reading}）`}
              >
                {sense.reading} · 播放讀音
              </button>
            )}
            <p lang="ja">{sense.example.ja}</p>
            <p>{sense.example.zh}</p>
          </li>
        ))}
      </ol>
    </details>
  );
}

function LibraryView({
  data,
  unlockedThrough,
  store,
  settings,
  pageState,
  updatePage,
}) {
  const listTop = useRef(null);
  const period = pageState.period || "all";
  const query = pageState.query || "";
  const type = pageState.type || "vocabulary";
  const onlyWeak = Boolean(pageState.onlyWeak);
  const pageSize = LIBRARY_PAGE_SIZES.includes(Number(pageState.pageSize))
    ? Number(pageState.pageSize)
    : 30;
  const filteredItems = useMemo(
    () =>
      data[type]
        .filter((x) => isUnlocked(x, unlockedThrough))
        .filter((x) => period === "all" || x.unlockPeriod === period)
        .filter((x) => !onlyWeak || isMissed(store.progress[x.id]))
        .filter((x) =>
          `${x.term}${x.reading}${x.meaningZh}`
            .toLowerCase()
            .includes(query.toLowerCase()),
        ),
    [data, type, query, onlyWeak, store.progress, period, unlockedThrough],
  );
  const totalPages = Math.max(1, Math.ceil(filteredItems.length / pageSize));
  const currentPage = Math.min(
    Math.max(Number(pageState.page) || 1, 1),
    totalPages,
  );
  const pageStart = filteredItems.length ? (currentPage - 1) * pageSize : 0;
  const items = useMemo(
    () => filteredItems.slice(pageStart, pageStart + pageSize),
    [filteredItems, pageStart, pageSize],
  );
  const pageEnd = Math.min(pageStart + items.length, filteredItems.length);
  const updateLibraryFilter = useCallback(
    (changes) =>
      updatePage((current) => ({
        ...current,
        ...changes,
        page: 1,
        scrollY: 0,
      })),
    [updatePage],
  );
  const goToPage = useCallback(
    (page) => {
      swap(page > currentPage ? "down" : "up", () =>
        updatePage((current) => ({
          ...current,
          page: Math.min(Math.max(page, 1), totalPages),
          scrollY: 0,
        })),
      );
    },
    [updatePage, currentPage, totalPages],
  );
  // From the pager under the list, the next page would otherwise open at its end.
  const shownPage = useRef(currentPage);
  useLayoutEffect(() => {
    if (shownPage.current === currentPage) return;
    shownPage.current = currentPage;
    if (listTop.current.getBoundingClientRect().top < 0) listTop.current.scrollIntoView();
  }, [currentPage]);
  const listKey = [type, period, pageSize, onlyWeak, currentPage].join();
  return (
    <section>
      <PageTitle
        eyebrow="LIBRARY"
        title="教材庫"
        text="搜尋、播放與重練目前已解鎖的教材。"
      />
      <div className="toolbar">
        <input
          value={query}
          onChange={(e) => updateLibraryFilter({ query: e.target.value })}
          placeholder="搜尋單字、讀音或中文意思"
          aria-label="搜尋教材"
        />
        <select
          value={type}
          aria-label="教材類別"
          onChange={({ target: { value } }) =>
            swap(null, () => updateLibraryFilter({ type: value, period: "all" }))
          }
        >
          <option value="vocabulary">單字</option>
          <option value="grammar">文法</option>
        </select>
        <select
          value={period}
          aria-label="教材月份"
          onChange={({ target: { value } }) => swap(null, () => updateLibraryFilter({ period: value }))}
        >
          <option value="all">全部月份</option>
          {PERIODS.slice(0, PERIODS.indexOf(unlockedThrough) + 1)
            .filter((month) => data[type].some((x) => x.unlockPeriod === month))
            .map((month) => (
              <option key={month} value={month}>
                {formatPeriod(month)}
              </option>
            ))}
        </select>
        <select
          value={pageSize}
          aria-label="每頁顯示筆數"
          onChange={({ target: { value } }) =>
            swap(null, () => updateLibraryFilter({ pageSize: Number(value) }))
          }
        >
          {LIBRARY_PAGE_SIZES.map((size) => (
            <option key={size} value={size}>
              每頁 {size} 筆
            </option>
          ))}
        </select>
        <label>
          <input
            type="checkbox"
            checked={onlyWeak}
            onChange={({ target: { checked } }) =>
              swap(null, () => updateLibraryFilter({ onlyWeak: checked }))
            }
          />{" "}
          只看錯題
        </label>
      </div>
      <div ref={listTop} className="library-top" />
      <LibraryPagination
        total={filteredItems.length}
        pageStart={pageStart}
        pageEnd={pageEnd}
        currentPage={currentPage}
        totalPages={totalPages}
        onPageChange={goToPage}
      />
      <Screen key={listKey}>
        <div className="library-list">
          {items.map((item) => (
            <article key={item.id}>
              <span className="level-pill">{item.level}</span>
              <div>
                <h2 lang="ja">
                  {item.term} <small>{item.reading}</small>
                </h2>
                <p>{item.meaningZh}</p>
                <small className="library-usage">{item.usageZh}</small>
                <details className="library-example">
                  <summary>查看例句</summary>
                  <p lang="ja">{item.examples?.[0]?.ja}</p>
                  <ExampleAudio
                    text={item.examples?.[0]?.ja}
                    settings={settings}
                  />
                  <ExampleTranslation example={item.examples?.[0]} />
                  <VocabularySenses senses={item.senses} settings={settings} />
                </details>
              </div>
              <button
                onClick={() => speakJapanese(item.audioText, settings)}
                aria-label={`播放${item.term}`}
              >
                ▶
              </button>
              <b className={isMissed(store.progress[item.id]) ? "again" : store.progress[item.id]?.rating || "new"}>
                {isMissed(store.progress[item.id])
                  ? RATING_LABELS.again
                  : RATING_LABELS[store.progress[item.id]?.rating] || "未學"}
              </b>
            </article>
          ))}
        </div>
      </Screen>
      {!filteredItems.length && <Empty text="沒有符合條件的教材。" />}
      {filteredItems.length > pageSize && (
        <LibraryPagination
          total={filteredItems.length}
          pageStart={pageStart}
          pageEnd={pageEnd}
          currentPage={currentPage}
          totalPages={totalPages}
          onPageChange={goToPage}
          compact
        />
      )}
      <aside className="reference-panel" role="note">
        <strong>教材修訂原則</strong>
        <span>
          N3／N2 分級、主題與文法接續交叉參考
          <a href="https://www.sigure.tw/" target="_blank" rel="noreferrer">
            時雨之町
          </a>
          ；中文說明、例句與題目均重新編寫，不轉載原文。
        </span>
      </aside>
    </section>
  );
}

function LibraryPagination({
  total,
  pageStart,
  pageEnd,
  currentPage,
  totalPages,
  onPageChange,
  compact = false,
}) {
  if (!total) {
    return (
      <div className="library-pagination">
        <span>共 0 筆教材</span>
      </div>
    );
  }

  return (
    <nav
      className={`library-pagination${compact ? " compact" : ""}`}
      aria-label="教材庫分頁"
    >
      <span>
        顯示 {pageStart + 1}–{pageEnd}／共 {total} 筆
      </span>
      <div>
        <button
          type="button"
          onClick={() => onPageChange(1)}
          disabled={currentPage === 1}
        >
          第一頁
        </button>
        <button
          type="button"
          onClick={() => onPageChange(currentPage - 1)}
          disabled={currentPage === 1}
        >
          上一頁
        </button>
        <strong>
          {currentPage} / {totalPages}
        </strong>
        <button
          type="button"
          onClick={() => onPageChange(currentPage + 1)}
          disabled={currentPage === totalPages}
        >
          下一頁
        </button>
        <button
          type="button"
          onClick={() => onPageChange(totalPages)}
          disabled={currentPage === totalPages}
        >
          最後頁
        </button>
      </div>
    </nav>
  );
}

// The right option is marked as soon as one is picked, whichever it was.
function optionState(index, picked, answer) {
  if (picked === undefined || picked === null) return "";
  if (index === answer) return "correct";
  return index === picked ? "wrong" : "";
}

// Where a question starts on screen: at its passage when it is the first one under it.
function questionAnchor(index) {
  const question = document.getElementById(`exam-question-${index + 1}`);
  const group = question?.closest(".exam-group, .review-item");
  return group?.querySelector('[id^="exam-question-"]') === question ? group : question;
}

/** A passage once, beside its questions when it is long and the screen is wide. */
function PassageGroup({ passage, audio, settings, className = "", head, children }) {
  return (
    <div className={`passage-group ${className}${passage?.length > 120 ? " split" : ""}`}>
      {head}
      {passage && (
        <div className="passage-side">
          <p className="exam-passage" lang="ja">
            {passage}
          </p>
          {audio && <ExampleAudio text={audio} settings={settings} />}
        </div>
      )}
      <div className="passage-questions">{children}</div>
    </div>
  );
}

/** The list down the left of 分科練習, the same for all four sections. */
function LessonList({ head, entries, selected, onSelect }) {
  const list = useRef(null);
  // Follow the open question inside the list's own scroll area, never the page's.
  useEffect(() => {
    const box = list.current.getBoundingClientRect();
    const at = list.current.querySelector(".active")?.getBoundingClientRect();
    if (at && (at.top < box.top || at.bottom > box.bottom || at.left < box.left || at.right > box.right))
      list.current.scrollBy(at.left - box.left - 10, at.top - box.top - 10);
  }, [selected, head]);
  return (
    <aside className="lesson-list" ref={list}>
      <p className="lesson-list-head">{head}</p>
      {entries.map(({ id, title, note, state }, i) => (
        <button
          key={id}
          className={`${i === selected ? "active" : ""}${state ? ` answered ${state}` : ""}`}
          aria-current={i === selected ? "true" : undefined}
          onClick={() => onSelect(i)}
        >
          <b>{String(i + 1).padStart(2, "0")}</b>
          <span lang="ja">
            {title}
            <small>{note}</small>
          </span>
          {state ? (
            <i className="answered-mark" title={state === "correct" ? "已作答，全對" : "已作答，有錯"}>
              {state === "correct" ? "✓" : "!"}
            </i>
          ) : null}
        </button>
      ))}
    </aside>
  );
}

/** One list entry per question, except that questions sharing a passage are one entry. */
const practiceGroups = (items) => passageGroups(items.map((question, index) => ({ question, index })));

/**
 * The 文字・語彙 and 文法 practice sets.
 *
 * Answers are deliberately not graded. Practice must not be a second route to
 * unlocking new material — that is what the daily rounds are for — so nothing
 * here touches cardProgress, and the answers live in page state only.
 */
function PracticePanel({ period, items, groups, selected, onSelect, answers, onAnswer, settings }) {
  if (!items.length) {
    return <Empty text="這個月份尚無練習題，請切換到其他月份。" />;
  }
  const answered = items.filter((item) => answers[item.id] !== undefined).length;
  const correct = items.filter(
    (item) => answers[item.id] === item.answer,
  ).length;
  const stateOf = ({ rows }) => {
    if (rows.some(({ question }) => answers[question.id] === undefined)) return null;
    return rows.every(({ question }) => answers[question.id] === question.answer) ? "correct" : "partial";
  };
  return (
    <div className="media-layout one-line">
      <LessonList
        head={`${formatPeriod(period)} · 共 ${items.length} 題 · 已作答 ${answered} · 答對 ${correct}`}
        entries={groups.map((entry) => {
          const { question } = entry.rows[0];
          return {
            id: question.id,
            title: (entry.passage || question.prompt).split("\n")[0],
            note: question.type + (entry.rows.length > 1 ? ` · ${entry.rows.length} 題` : ""),
            state: stateOf(entry),
          };
        })}
        selected={selected}
        onSelect={onSelect}
      />
      <div className="lesson-stack">
      {groups.map((group, at) => (
      <article key={group.rows[0].question.id} className="lesson media-workspace" id={`lesson-${at}`}>
        <PassageGroup
          passage={group.passage}
          // ★ and 【１】 blanks cannot be read aloud, and a 漢字読み sentence says its own answer.
          audio={
            /[★【]/.test(group.passage) ||
            group.rows.some(({ question: { id, type } }) => type === "漢字読み" && answers[id] === undefined)
              ? ""
              : group.passage.replace(/[＿（）　]/g, "")
          }
          settings={settings}
          className="practice-item"
          head={
            <div className="passage-head">
              <div className="question-meta">
                <span>{group.rows[0].question.section}</span>
                <b>{group.rows[0].question.type}</b>
              </div>
              <p className="exam-instruction" lang="ja">{group.rows[0].question.instruction}</p>
            </div>
          }
        >
          {group.rows.map(({ question: item, index }) => {
            const chosen = answers[item.id];
            return (
              <div key={item.id}>
                <h3 lang="ja">
                  {index + 1}. {item.prompt}
                </h3>
                <div className="option-grid" lang="ja">
                  {item.options.map((option, optionIndex) => (
                    <button
                      key={option}
                      className={optionState(optionIndex, chosen, item.answer)}
                      disabled={chosen !== undefined}
                      onClick={() => onAnswer(item, optionIndex, at)}
                    >
                      {optionIndex + 1}. {option}
                    </button>
                  ))}
                </div>
                {chosen !== undefined && (
                  <p className="explanation">
                    {chosen === item.answer ? "答對了。" : "再看一次句子。"}{" "}
                    {item.explanationZh}
                  </p>
                )}
              </div>
            );
          })}
        </PassageGroup>
      </article>
      ))}
      </div>
    </div>
  );
}

function MediaView({
  data,
  viewPeriod,
  setViewPeriod,
  unlockedThrough,
  settings,
  store,
  pageState,
  updatePage,
}) {
  const type = pageState.type || "reading";
  // That month's own material, not everything unlocked up to it. Cumulative
  // meant the list grew every month and the current month's items sat at the
  // bottom, so "switch month" barely changed what was on screen.
  // 文字・語彙 and 文法 practice live in the same page because the exam has four
  // sections and this page only ever covered two of them.
  const sectionOf = { vocab: "文字・語彙", grammar: "文法" };
  const practiceSection = sectionOf[type];
  // A month can lack a section (115/12 has no 閱讀 or 聽力), so each tab offers its own
  // months and falls back to the nearest earlier one instead of opening an empty page.
  const itemsOf = (tab, month) =>
    // data.grammar holds the study cards, not the 文法 questions.
    (sectionOf[tab] ? data.practice.filter((x) => x.section === sectionOf[tab]) : data[tab])
      .filter((x) => x.unlockPeriod === month);
  const monthsOf = (tab) =>
    PERIODS.slice(0, PERIODS.indexOf(unlockedThrough) + 1).filter((month) => itemsOf(tab, month).length);
  const monthFor = (tab) => {
    const months = monthsOf(tab);
    return months.findLast((month) => month <= viewPeriod) || months[0] || viewPeriod;
  };
  const activePeriod = monthFor(type);
  const practiceItems = practiceSection ? itemsOf(type, activePeriod) : [];
  const groups = practiceGroups(practiceItems);
  const list = practiceSection ? [] : itemsOf(type, activePeriod);
  // Answered means every question of the item has been answered: that is when
  // the item gets rated, and the rating says whether they were all correct.
  const answeredState = (item) => {
    const rating = store.progress[item.id]?.rating;
    if (!rating) return null;
    return rating === "good" ? "correct" : "partial";
  };
  const answeredCount = list.filter((x) => answeredState(x)).length;
  // The question being read: the list marks it and the clock runs on it.
  const count = practiceSection ? groups.length : list.length;
  const selected = Math.max(0, Math.min(Number(pageState.selected) || 0, count - 1));
  const openItem = list[selected];
  const [replays, setReplays] = useState({});
  // Answers are keyed by question id, not item id: a 長文 carries three questions
  // and a 統合理解 conversation two, so one slot per item lost all but the first.
  // 再做一次 keeps its picks apart: only the first pass counts, or reading the
  // explanation and answering again would turn a miss into a perfect score.
  const redoOf = (item) => (pageState.redo?.id === item.id ? pageState.redo : null);
  const answersOf = (item) => redoOf(item)?.answers || pageState.answers || {};
  const startedAt = pageState.startedAt ? Number(pageState.startedAt) : null;
  const [clock, setClock] = useState(Date.now());
  useEffect(() => {
    if (!startedAt) return;
    setClock(Date.now());
    const id = setInterval(() => setClock(Date.now()), 1000);
    return () => clearInterval(id);
  }, [startedAt]);
  const previousPeriod = useRef(activePeriod);
  useEffect(() => {
    if (previousPeriod.current !== activePeriod) {
      updatePage((current) => ({
        ...current,
        selected: 0,
      }));
      previousPeriod.current = activePeriod;
    }
  }, [activePeriod, updatePage]);
  const elapsedOf = (item) =>
    (Number(pageState.times?.[item.id]) || 0) +
    (item === openItem && startedAt ? Math.max(0, Math.floor((clock - startedAt) / 1000)) : 0);
  // The clock runs only on the item being read, so 字／分 counts reading time only;
  // coming back to an unfinished item carries on from where it stopped.
  const openId = openItem?.id;
  const openDone = openItem?.questions.every((q) => pageState.answers?.[q.id] !== undefined);
  useEffect(() => {
    if (!openId) return;
    updatePage((current) => ({ ...current, startedAt: openDone ? null : Date.now() }));
    return () =>
      updatePage((current) =>
        current.startedAt
          ? {
              ...current,
              times: {
                ...current.times,
                [openId]:
                  (Number(current.times?.[openId]) || 0) +
                  Math.floor((Date.now() - current.startedAt) / 1000),
              },
              startedAt: null,
            }
          : current,
      );
    // openDone is read once on opening; answering freezes the clock itself.
  }, [openId, updatePage]);
  // Clicking the list or answering says which question is open; that holds until the
  // reader scrolls away, because the last ones can never reach the top of the screen.
  const heldAt = useRef(null);
  const select = useCallback(
    (next) => {
      heldAt.current = { y: window.scrollY, until: 0 };
      updatePage((current) => (current.selected === next ? current : { ...current, selected: next }));
    },
    [updatePage],
  );
  const goToLesson = useCallback(
    (next, smooth = true) => {
      const lesson = document.getElementById(`lesson-${next}`);
      select(next);
      heldAt.current = jumpTo(lesson, smooth);
      glow(lesson);
    },
    [select],
  );
  const opensAtQuestion = useRef(pageState.scrollY === null);
  const shown = useRef(selected);
  shown.current = selected;
  useEffect(() => {
    const follow = () => {
      if (held(heldAt.current)) return;
      heldAt.current = null;
      const lessons = [...document.querySelectorAll(".lesson")];
      const atEnd = window.scrollY + window.innerHeight >= document.documentElement.scrollHeight - 4;
      const next = atEnd
        ? lessons.length - 1
        : Math.max(0, lessons.findLastIndex((x) => x.getBoundingClientRect().top < window.innerHeight * 0.4));
      if (lessons.length && next !== shown.current)
        updatePage((current) => ({ ...current, selected: next }));
    };
    if (!opensAtQuestion.current) follow();
    window.addEventListener("scroll", follow, { passive: true });
    return () => window.removeEventListener("scroll", follow);
  }, [updatePage]);
  // Opened from another page at one particular question (see goMedia).
  useLayoutEffect(() => {
    if (pageState.scrollY === null) goToLesson(shown.current, false);
  }, [pageState.scrollY, goToLesson]);
  // Declared above the early returns: the section tabs live in the header, and
  // the practice branch returns before this point, which left the tab handlers
  // reaching a const that had not been initialised in that render.
  const selectType = (nextType) => {
    if (nextType === type) return; // would stop the clock on the item being read
    const at = (id) => MEDIA_TABS.findIndex(([key]) => key === id);
    swap(sideways(at(nextType) - at(type)), () =>
      updatePage((current) => ({
        ...current,
        type: nextType,
        selected: 0,
        scrollY: 0,
      })),
    );
  };
  const selectPeriod = (month) =>
    swap(sideways(PERIODS.indexOf(month) - PERIODS.indexOf(activePeriod)), () => {
      setViewPeriod(month);
      updatePage((current) => ({ ...current, scrollY: 0 }));
    });
  const contentKey = `${type}-${activePeriod}`;

  // The header carries the month switcher and the section tabs, so both have to
  // render even when the chosen section is empty — otherwise the learner lands
  // on a dead end with no way back.
  const tabs = (
    <div className="segmented four-up">
      {MEDIA_TABS.map(([key, label]) => (
        <button
          key={key}
          className={type === key ? "active" : ""}
          onClick={() => selectType(key)}
        >
          {label} <small>{itemsOf(key, monthFor(key)).length}</small>
        </button>
      ))}
    </div>
  );
  const header = (
    <>
      <PageTitle
        eyebrow="PRACTICE"
        title="分科練習"
        text="大問、級別、選項數與篇幅依日檢正式考試；文字・語彙與文法每月各是一份正式考卷的題數，不計入學習進度。"
      />
      <PeriodPicker
        months={monthsOf(type)}
        period={activePeriod}
        setViewPeriod={selectPeriod}
        currentPeriod={unlockedThrough}
        hint={
          activePeriod === viewPeriod
            ? "只列出這個月的題目"
            : `${formatPeriod(viewPeriod)} 沒有這一科的教材，先顯示 ${formatPeriod(activePeriod)}`
        }
      />
      {tabs}
    </>
  );
  if (practiceSection)
    return (
      <section>
        {header}
        <Screen key={contentKey}>
          <PracticePanel
            period={activePeriod}
            items={practiceItems}
            groups={groups}
            selected={selected}
            onSelect={goToLesson}
            answers={pageState.practiceAnswers || {}}
            settings={settings}
            onAnswer={({ id, answer }, choice, at) => {
              select(at);
              updatePage((current) => ({
                ...current,
                practiceAnswers: {
                  ...(current.practiceAnswers || {}),
                  [id]: choice,
                },
              }));
              if (choice !== answer)
                void store.recordDrillAnswer(id, `practice-${activePeriod}`, false, choice);
            }}
          />
        </Screen>
      </section>
    );
  if (!openItem)
    return (
      <section>
        {header}
        <Screen key={contentKey}>
          <Empty text="這個月份尚無閱讀／聽力教材，請切換到其他月份。" />
        </Screen>
      </section>
    );
  const answerMedia = (item, at, question, choice) => {
    select(at);
    const nextAnswers = { ...answersOf(item), [question.id]: choice };
    if (redoOf(item)) {
      updatePage((current) => ({ ...current, redo: { id: item.id, answers: nextAnswers } }));
      return;
    }
    updatePage((current) => ({
      ...current,
      answers: { ...(current.answers || {}), [question.id]: choice },
    }));
    if (choice !== question.answer)
      void store.recordDrillAnswer(question.id, `practice-${item.unlockPeriod}`, false, choice);
    // Rate the item once, when its last question is answered, so a three-question
    // 長文 logs one study event rather than three.
    const done = item.questions.every((q) => nextAnswers[q.id] !== undefined);
    if (!done) return;
    const allCorrect = item.questions.every(
      (q) => nextAnswers[q.id] === q.answer,
    );
    // chars only for 読解: 字/分 is the comparable figure across a short notice and a
    // long article, and a 聴解 script's length says nothing about how long it took.
    const chars =
      type === "reading" ? (item.content || "").replace(/\s+/g, "").length : 0;
    store.rate(item, allCorrect ? "good" : "hard", {
      replays: replays[item.id] || 0,
      seconds: elapsedOf(item),
      ...(chars ? { chars } : {}),
    });
    // Freeze the clock on the number that was recorded.
    if (item === openItem) stopClock(item);
  };
  const stopClock = (item) =>
    updatePage((current) => ({
      ...current,
      times: { ...current.times, [item.id]: elapsedOf(item) },
      startedAt: null,
    }));
  const replay = (item, at, text) => {
    select(at);
    speakJapanese(text, settings);
    setReplays((current) => ({ ...current, [item.id]: (current[item.id] || 0) + 1 }));
  };
  const toggleTimer = (item, at) => {
    if (item !== openItem) select(at); // opening it starts its clock
    else if (startedAt) stopClock(item);
    else updatePage((current) => ({ ...current, startedAt: Date.now() }));
  };
  return (
    <section>
      {header}
      <Screen key={contentKey}>
        <div className="media-layout">
          <LessonList
            head={`${formatPeriod(activePeriod)} · 共 ${list.length} 題 · 已作答 ${answeredCount}`}
            entries={list.map((x) => ({
              id: x.id,
              title: x.term,
              note: `${x.level} · ${x.estimatedMinutes} 分鐘`,
              state: answeredState(x),
            }))}
            selected={selected}
            onSelect={goToLesson}
          />
          <div className="lesson-stack">
          {list.map((item, at) => {
            const answers = answersOf(item);
            const elapsed = elapsedOf(item);
            const transcript = Boolean(pageState.transcripts?.[item.id]);
            return (
          <article key={item.id} className="lesson media-workspace" id={`lesson-${at}`}>
            <div className="media-head">
              <div>
                <div className="news-meta">
                  <span>
                    {item.level} · <b className="jlpt-badge">{item.jlptType}</b>
                    {item.reading && item.reading !== item.jlptType ? ` · ${item.reading}` : ""}
                  </span>
                  <time>{item.dateline}</time>
                </div>
                <h2 lang="ja">
                  {item.headline || item.term}
                  {answeredState(item) ? (
                    <span className={`answered-tag ${answeredState(item)}`}>
                      {answeredState(item) === "correct" ? "已作答 · 全對" : "已作答 · 有錯"}
                    </span>
                  ) : null}
                </h2>
                {item.meaningZh ? (
                  <p className="format-hint">{item.meaningZh}</p>
                ) : null}
              </div>
              <div className="timer">
                {String(Math.floor(elapsed / 60)).padStart(2, "0")}:
                {String(elapsed % 60).padStart(2, "0")}
                <button onClick={() => toggleTimer(item, at)}>
                  {item === openItem && startedAt ? "暫停" : "計時"}
                </button>
              </div>
            </div>
            <div className={type === "reading" ? "media-split" : ""}>
            {type === "reading" ? (
              <div className="reading-copy">
                <article
                  lang="ja"
                  className={`news-article${item.jlptFormat === "jouhou" ? " info-table" : ""}`}
                >
                  {item.content.split("\n").map((p, i) => (
                    <p key={i} className={p.startsWith("【") && i === 0 ? "article-tag" : ""}>
                      {p}
                    </p>
                  ))}
                </article>
              </div>
            ) : (
              <div className="listening-player">
                <button
                  className="play-big"
                  aria-label="完整播放"
                  onClick={() => replay(item, at, item.audioText)}
                >
                  ▶
                </button>
                <div>
                  <strong>完整播放</strong>
                  <p>
                    速度 {settings.rate}× · 已重播 {replays[item.id] || 0} 次
                  </p>
                </div>
                <button onClick={stopSpeech}>停止</button>
                <details className="line-replay">
                  <summary>逐句重播（{item.lines.length} 句）</summary>
                  <div className="line-buttons">
                    {item.lines.map((line, i) => (
                      <button key={i} onClick={() => replay(item, at, line)}>
                        第 {i + 1} 句 ▶
                      </button>
                    ))}
                  </div>
                </details>
                <button
                  className="text-button"
                  onClick={() =>
                    updatePage((current) => ({
                      ...current,
                      transcripts: { ...current.transcripts, [item.id]: !current.transcripts?.[item.id] },
                    }))
                  }
                >
                  {transcript ? "隱藏" : "顯示"}聽力稿
                </button>
                {transcript && (
                  <div className="transcript" lang="ja">
                    {item.lines.map((x, i) => (
                      <p key={i}>{x}</p>
                    ))}
                  </div>
                )}
              </div>
            )}
            <div className="media-questions">
              {item.questions.map((question, qi) => {
                const answer = answers[question.id] ?? null;
                const heardOnly = item.heard && answer === null;
                return (
                  <div className="question" key={question.id}>
                    <h3 lang="ja">
                      {item.questions.length > 1 && (
                        <span className="question-number">問{qi + 1}</span>
                      )}
                      {heardOnly ? HEARD_ONLY : question.prompt}
                    </h3>
                    <div className="option-grid" lang="ja">
                      {question.options.map((option, i) => (
                        <button
                          key={option}
                          className={optionState(i, answer, question.answer)}
                          disabled={answer !== null}
                          onClick={() => answerMedia(item, at, question, i)}
                        >
                          {heardOnly ? i + 1 : `${i + 1}. ${option}`}
                        </button>
                      ))}
                    </div>
                    {answer !== null && (
                      <p className="explanation">
                        {answer === question.answer
                          ? "答對了。"
                          : type === "reading"
                            ? "再讀一次關鍵句。"
                            : "再聽一次關鍵句。"}{" "}
                        {question.explanation}
                      </p>
                    )}
                  </div>
                );
              })}
              {item.questions.every((q) => answers[q.id] !== undefined) && (
                <button
                  className="redo-button"
                  type="button"
                  onClick={() =>
                    updatePage((current) => ({ ...current, redo: { id: item.id, answers: {} } }))
                  }
                >
                  再做一次（不計成績）
                </button>
              )}
            </div>
            {type === "reading" && (
              <div className="reading-notes">
                {item.sourceNoteZh ? (
                  <aside className="source-note">
                    <strong>編寫說明：</strong>
                    {item.sourceNoteZh}
                    {item.sourceRefs
                      ?.filter((ref) => ref.startsWith("http"))
                      .map((ref) => (
                        <a key={ref} href={ref} target="_blank" rel="noreferrer">
                          參考頁
                        </a>
                      ))}
                  </aside>
                ) : null}
                <textarea
                  value={pageState.summaries?.[item.id] || ""}
                  onChange={(event) =>
                    updatePage((current) => ({
                      ...current,
                      summaries: {
                        ...(current.summaries || {}),
                        [item.id]: event.target.value,
                      },
                    }))
                  }
                  aria-label="摘要"
                  placeholder={item.summaryPromptZh || "用 2–3 句寫下摘要…"}
                />
              </div>
            )}
            </div>
          </article>
            );
          })}
          </div>
        </div>
      </Screen>
    </section>
  );
}

function ExamAnswerCard({
  questions,
  answers,
  mode = "practice",
  onJump,
  page,
  currentIndex = null,
  answeredCount,
  totalQuestions,
  unansweredCount,
  title = "成績答題卡",
  clock,
  children,
}) {
  // "practice" hides the marks until the paper is handed in; "drill" marks each answer
  // as it is given; "review" marks everything, a blank being wrong.
  const graded = mode !== "practice";
  const resultStats = graded
    ? questions.reduce(
        (stats, question, index) => {
          if (answers[index] === question.answer) stats.correct += 1;
          else if (mode === "review" || answers[index] !== undefined) stats.wrong += 1;
          return stats;
        },
        { correct: 0, wrong: 0 },
      )
    : null;
  return (
    <aside
      className="exam-answer-card"
      aria-label={mode === "review" ? "成績答題卡" : "答題卡"}
    >
      <div className="answer-card-head">
        <div>
          <span className="eyebrow">ANSWER CARD</span>
          <h3>{title}</h3>
        </div>
        {clock || <strong>共 {totalQuestions} 題</strong>}
      </div>
      <div className="answer-card-stats">
        {graded ? (
          <>
            <article>
              <span>正確</span>
              <strong>{resultStats.correct}</strong>
            </article>
            <article>
              <span>錯誤</span>
              <strong>{resultStats.wrong}</strong>
            </article>
            <article>
              <span>{mode === "drill" ? "未答" : "總題數"}</span>
              <strong>{mode === "drill" ? unansweredCount : totalQuestions}</strong>
            </article>
          </>
        ) : (
          <>
            <article>
              <span>已答</span>
              <strong>{answeredCount}</strong>
            </article>
            <article>
              <span>未答</span>
              <strong>{unansweredCount}</strong>
            </article>
            <article>
              <span>總題數</span>
              <strong>{totalQuestions}</strong>
            </article>
          </>
        )}
      </div>
      <div className="answer-card-grid">
        {examPages({ questions }).map(({ section, rows }) => (
          <div key={rows[0].index} className="answer-card-section">
            <b>{section}</b>
            <div>
        {rows.map(({ question, index }) => {
          const hasAnswer = answers[index] !== undefined;
          const correct = answers[index] === question.answer;
          const marked = mode === "review" || (graded && hasAnswer);
          const status =
            marked
              ? correct
                ? "correct"
                : "wrong"
              : hasAnswer
                ? "answered"
                : "unanswered";
          const onPage = page?.rows.some((row) => row.index === index);
          return (
            <button
              key={question.id}
              type="button"
              className={`${status} ${onPage ? "on-page" : ""} ${currentIndex === index ? "current" : ""}`}
              aria-current={currentIndex === index ? "true" : undefined}
              onClick={() => onJump?.(index)}
              aria-label={`第 ${index + 1} 題，${
                marked
                  ? correct
                    ? "正確"
                    : "錯誤"
                  : hasAnswer
                    ? "已答"
                    : "未答"
              }`}
            >
              {index + 1}
            </button>
          );
        })}
            </div>
          </div>
        ))}
      </div>
      <div className="answer-card-legend">
        {graded ? (
          <>
            <span>
              <i className="correct" /> 正確
            </span>
            <span>
              <i className="wrong" /> 錯誤
            </span>
          </>
        ) : (
          <>
            <span>
              <i className="answered" /> 已答
            </span>
            <span>
              <i className="unanswered" /> 未答
            </span>
          </>
        )}
      </div>
      <div className="answer-card-actions">{children}</div>
    </aside>
  );
}

// "2026/08/28 14:05" — long enough to tell two attempts on the same day apart.
function attemptStamp(value) {
  const at = new Date(value || "");
  if (Number.isNaN(at.getTime())) return "";
  const pad = (n) => String(n).padStart(2, "0");
  return `${at.getFullYear()}/${pad(at.getMonth() + 1)}/${pad(at.getDate())} ${pad(at.getHours())}:${pad(at.getMinutes())}`;
}

function examClock(seconds) {
  const total = Math.max(0, Number(seconds) || 0);
  return `${Math.floor(total / 60)} 分 ${total % 60} 秒`;
}

// 概要理解・発話表現・即時応答 print neither question nor options in the real test
// booklet; showing them would turn a listening question into a reading one.
const HEARD_ONLY = "質問と選択肢は印刷されていません。音声を聞いて、番号を選んでください。";

// The test times on https://www.jlpt.jp/e/guideline/testsections.html; they add up to durationMinutes.
const EXAM_TIMES = {
  N3: "文字・語彙 30 分、文法・読解 70 分、聴解 40 分",
  N2: "文字・語彙・文法・読解 105 分、聴解 50 分",
};

function reviewDate(value) {
  const at = new Date(value);
  return `${at.getMonth() + 1} 月 ${at.getDate()} 日`;
}

function PassEstimate({ exam, answers }) {
  const estimate = passEstimate(exam, answers);
  if (!estimate) return null;
  const failing = estimate.parts.filter((part) => !part.passed);
  return (
    <div className="data-card exam-stats">
      <span>合格線估算</span>
      <strong>
        約 {estimate.total} / 180 分 · {exam.level} 合格線 {estimate.passTotal} 分
      </strong>
      <p>
        {failing.length
          ? `${failing.map((part) => part.name).join("、")}未達 ${estimate.minimum} 分；正式考試只要一科沒過，總分再高也不合格。`
          : `三科都過了 ${estimate.minimum} 分的最低門檻。`}
        這是用答對率換算的粗估，未作答算錯；正式分數會依題目難度調整。
      </p>
      <ol className="section-bars">
        {estimate.parts.map((part) => (
          <li key={part.name} className={part.passed ? "" : "weakest"}>
            <em>{part.name}</em>
            <i>
              <b style={{ width: `${(part.score / 60) * 100}%` }} />
            </i>
            <small>
              約 {part.score}/60 · {part.correct}/{part.asked} 題
            </small>
          </li>
        ))}
      </ol>
    </div>
  );
}

function ListeningScript({ text }) {
  if (!text) return null;
  return (
    <details>
      <summary>聽力原文</summary>
      <p className="exam-passage" lang="ja">
        {text}
      </p>
    </details>
  );
}

function MockView({
  data,
  unlockedThrough,
  store,
  settings,
  weak,
  startDrill,
  pageState,
  updatePage,
}) {
  const list = data.assessments.filter((x) => isUnlocked(x, unlockedThrough));
  // Every submission was already being stored, answer by answer, but nothing ever
  // read them back: once the learner left the review screen the paper was gone.
  // Group them per assessment so each card can offer its own history.
  const attemptsById = useMemo(() => {
    const byExam = new Map();
    for (const result of store.results || []) {
      if (!result?.assessmentId) continue;
      const attempts = byExam.get(result.assessmentId) || [];
      attempts.push(result);
      byExam.set(result.assessmentId, attempts);
    }
    for (const attempts of byExam.values())
      attempts.sort((a, b) =>
        String(b.completedAt || "").localeCompare(String(a.completedAt || "")),
      );
    return byExam;
  }, [store.results]);
  // 錯題複習. The set shrinks as questions are cleared, but the drill in progress
  // reads from the unfiltered map: clearing the question you are looking at must not
  // pull it out from under you.
  const weakById = useMemo(
    () => new Map(weak.all.map((row) => [row.question.id, row])),
    [weak],
  );
  const drill = pageState.drill?.keys?.length ? pageState.drill : null;
  // Laid out as a paper, so the drill gets the mock's pages, card and jumps.
  const drillRows = useMemo(
    () => (drill?.keys || []).map((key) => weakById.get(key)).filter(Boolean),
    [drill?.keys, weakById],
  );
  const drillExam = useMemo(
    () => ({ questions: drillRows.map((row) => row.question) }),
    [drillRows],
  );
  async function answerDrill(index, choice) {
    const row = drillRows[index];
    setCurrentQuestionIndex(index);
    updatePage((current) => ({
      ...current,
      drill: {
        ...current.drill,
        picked: { ...(current.drill?.picked || {}), [row.question.id]: choice },
      },
    }));
    await store.recordDrillAnswer(
      row.question.id,
      row.examId,
      choice === row.question.answer,
    );
  }
  function leaveDrill() {
    swap("out", () => updatePage((current) => ({ ...current, drill: null, scrollY: 0 })));
  }
  const exam = data.assessments.find((item) => item.id === pageState.examId);
  const answers = pageState.answers || {};
  // A mock plays at normal speed: practising only at the slowed-down rate hides how
  // fast the real recording is.
  const examSettings = exam?.kind === "monthly" ? settings : { ...settings, rate: 1 };
  const review = pageState.review;
  const reviewExam = data.assessments.find(
    (item) => item.id === review?.examId,
  );
  const questions = exam?.questions || [];
  const answeredCount = Object.keys(answers).length;
  const totalQuestions = questions.length;
  const unansweredCount = Math.max(0, totalQuestions - answeredCount);
  const startedAt = pageState.startedAt ? Number(pageState.startedAt) : null;
  const [currentQuestionIndex, setCurrentQuestionIndex] = useState(0);
  const [clock, setClock] = useState(Date.now());
  useEffect(() => {
    if (!startedAt) return;
    setClock(Date.now());
    const id = setInterval(() => setClock(Date.now()), 1000);
    return () => clearInterval(id);
  }, [startedAt]);
  useEffect(() => {
    setCurrentQuestionIndex(0);
  }, [exam?.id, review?.examId, drill?.keys]);
  const seconds = startedAt
    ? Math.max(0, Math.floor((clock - startedAt) / 1000))
    : Number(review?.seconds) || 0;
  const shownExam = drill ? drillExam : (review && reviewExam) || exam;
  const pages = useMemo(() => examPages(shownExam), [shownExam]);
  const pageIndex = Math.min(
    Number(drill ? drill.page : pageState.examPage) || 0,
    Math.max(0, pages.length - 1),
  );
  // The drill keeps its own page: a paper left open underneath stays where it was.
  const openPage = (next) =>
    updatePage((current) =>
      current.drill?.keys?.length
        ? { ...current, drill: { ...current.drill, page: next } }
        : { ...current, examPage: next },
    );
  const page = pages[pageIndex];
  // The answer card follows the reader: the question under the sticky bar is the current one.
  // A jump near the page end cannot reach that bar, so the jump holds until the reader scrolls away.
  const jumpedTo = useRef(null);
  useLayoutEffect(() => {
    if (!page) return;
    const follow = () => {
      if (held(jumpedTo.current)) return;
      jumpedTo.current = null;
      const passed = page.rows.filter(
        ({ index }) => questionAnchor(index)?.getBoundingClientRect().top < 200,
      );
      setCurrentQuestionIndex((passed.at(-1) || page.rows[0]).index);
    };
    window.addEventListener("scroll", follow, { passive: true });
    return () => window.removeEventListener("scroll", follow);
  }, [page]);
  // Keep the current number in view inside the card's own scroll area, also when
  // that area changes size: the top bar coming back, or the phone being turned.
  useEffect(() => {
    const centre = new ResizeObserver((entries) => {
      for (const { target: grid } of entries) {
        const at = grid.querySelector(".current")?.getBoundingClientRect();
        if (!at) continue;
        const box = grid.getBoundingClientRect();
        grid.scrollBy(
          at.left - box.left - box.width / 2,
          at.top - box.top - box.height / 2,
        );
      }
    });
    for (const grid of document.querySelectorAll(".answer-card-grid"))
      centre.observe(grid); // reports once straight away
    return () => centre.disconnect();
  }, [currentQuestionIndex, shownExam]);
  // Refs, because 連續播放 keeps calling the jumpToQuestion it started with.
  const shownPage = useRef(pageIndex);
  const jumpingTo = useRef(null);
  function jumpToQuestion(index) {
    const next = pages.findIndex((item) => item.rows.some((row) => row.index === index));
    if (next !== shownPage.current) return turnPage(next, index);
    setCurrentQuestionIndex(index);
    showQuestion(index, true);
  }
  function showQuestion(index, smooth) {
    jumpedTo.current = jumpTo(questionAnchor(index), smooth);
    glow(document.getElementById(`exam-question-${index + 1}`));
  }
  function turnPage(next, question = null) {
    jumpingTo.current = question;
    swap(sideways(next - shownPage.current), () => {
      addTransitionType("turn"); // keeps the answer card out of the slide
      setCurrentQuestionIndex(question ?? pages[next].rows[0].index);
      openPage(next);
    });
  }
  useLayoutEffect(() => {
    if (shownPage.current === pageIndex) return;
    shownPage.current = pageIndex;
    if (jumpingTo.current !== null) showQuestion(jumpingTo.current, false);
    else document.getElementById("exam-page")?.scrollIntoView({ block: "start" });
  }, [pageIndex]);
  // 連續播放: the real recording does not wait for a click between questions.
  const [playing, setPlaying] = useState(false);
  const stopPlaying = useRef(null);
  useEffect(
    () => () => {
      stopPlaying.current?.();
      stopPlaying.current = null;
      setPlaying(false);
    },
    [exam?.id],
  );
  function playFromHere() {
    const rows = questions
      .map((question, index) => ({ question, index }))
      .filter((row) => row.question.audioText && row.index >= page.rows[0].index);
    setPlaying(true);
    stopPlaying.current = playQuestions(
      rows.map((row) => row.question.audioText),
      examSettings,
      { onQuestion: (at) => jumpToQuestion(rows[at].index), onDone: () => setPlaying(false) },
    );
  }
  function stopListening() {
    stopPlaying.current?.();
    setPlaying(false);
  }
  function answerQuestion(index, optionIndex) {
    setCurrentQuestionIndex(index);
    updatePage((current) => ({
      ...current,
      answers: {
        ...(current.answers || {}),
        [index]: optionIndex,
      },
    }));
  }
  async function finish() {
    if (
      answeredCount < questions.length &&
      !window.confirm(
        `還有 ${questions.length - answeredCount} 題尚未作答，確定要提前交卷嗎？`,
      )
    )
      return;
    const correct = questions.filter(
      (question, index) => answers[index] === question.answer,
    ).length;
    const score = Math.round((correct / questions.length) * 100);
    const finishedSeconds = seconds;
    // One timestamp for both, so the stored paper and the screen showing it agree.
    const completedAt = new Date().toISOString();
    await store.saveResult({
      // One sitting, one result: a double tap on 交卷 stores the same record twice.
      id: `${exam.id}-${startedAt || Date.now()}`,
      assessmentId: exam.id,
      title: exam.title,
      score,
      seconds: finishedSeconds,
      answeredCount,
      answers,
      submittedEarly: answeredCount < questions.length,
      completedAt,
    });
    swap(null, () =>
      updatePage((current) => ({
        ...current,
        examId: null,
        answers: {},
        startedAt: null,
        review: {
          examId: exam.id,
          answers,
          score,
          seconds: finishedSeconds,
          completedAt,
        },
        examPage: 0,
        scrollY: 0,
      })),
    );
  }
  // Reopen a stored paper. The review screen already renders from nothing but
  // {examId, answers, score, seconds}, so a past attempt needs no separate view.
  function openAttempt(result) {
    swap("in", () =>
      updatePage((current) => ({
        ...current,
        examId: null,
        answers: {},
        startedAt: null,
        review: {
          examId: result.assessmentId,
          answers: result.answers || {},
          score: result.score,
          seconds: Number(result.seconds) || 0,
          completedAt: result.completedAt,
        },
        examPage: 0,
        scrollY: 0,
      })),
    );
  }
  function cancelExam() {
    if (
      answeredCount > 0 &&
      !window.confirm("確定要取消本次作答嗎？目前答案會被清除，且不會留下成績。")
    )
      return;
    swap("out", () =>
      updatePage((current) => ({
        ...current,
        examId: null,
        answers: {},
        startedAt: null,
        review: null,
        examPage: 0,
        scrollY: 0,
      })),
    );
  }
  function leaveReview() {
    swap("out", () =>
      updatePage((current) => ({
        ...current,
        review: null,
        answers: {},
        examPage: 0,
        scrollY: 0,
      })),
    );
  }
  const pageHead = page && (
    <div className="exam-page-head" id="exam-page">
      <h2 lang="ja">
        {page.section}
        {page.name !== page.section && `｜${page.name}`}
      </h2>
      <span>
        第 {pageIndex + 1} / {pages.length} 部分 · 問題 {page.rows[0].index + 1}–
        {page.rows.at(-1).index + 1}
      </span>
    </div>
  );
  const pageNav = page && (
    <div className="media-nav-actions" aria-label="上下一部分">
      <button type="button" disabled={pageIndex === 0} onClick={() => turnPage(pageIndex - 1)}>
        ← 上一部分
      </button>
      <span>
        {pageIndex + 1} / {pages.length}
      </span>
      <button
        type="button"
        disabled={pageIndex === pages.length - 1}
        onClick={() => turnPage(pageIndex + 1)}
      >
        下一部分 →
      </button>
    </div>
  );
  if (drill) {
    const picked = drill.picked || {};
    const drillAnswers = drillRows.map((row) => picked[row.question.id]);
    const left = drillAnswers.filter((choice) => choice === undefined).length;
    return (
      <section>
        <PageTitle
          eyebrow="DRILL"
          title="錯題複習"
          text="月檢核、模考與分科練習答錯的題目；隔幾天再答一次，連續答對三次才移除。"
        />
        {!page ? (
          <>
            <Empty text="這些題目的來源教材已不存在，請結束練習後重新開始。" />
            <button className="primary" type="button" onClick={leaveDrill}>
              結束練習
            </button>
          </>
        ) : (
          <div className="exam-layout">
            <ExamAnswerCard
              questions={drillExam.questions}
              answers={drillAnswers}
              mode="drill"
              title="錯題複習"
              onJump={jumpToQuestion}
              page={page}
              currentIndex={currentQuestionIndex}
              totalQuestions={drillRows.length}
              unansweredCount={left}
            >
              <button type="button" onClick={leaveDrill}>
                結束練習
              </button>
            </ExamAnswerCard>
            <Screen key={pageIndex}>
              <div className="exam-sheet">
                {pageHead}
                {passageGroups(page.rows).map((group) => {
                  const first = drillRows[group.rows[0].index];
                  return (
                    <div key={first.question.id} className="exam-group">
                      <p className="exam-instruction">
                        <b lang="ja">{first.question.type}</b>　{first.examTitle}
                      </p>
                      <PassageGroup passage={group.passage}>
                        {group.rows.map(({ question, index }) => {
                          const row = drillRows[index];
                          const choice = drillAnswers[index];
                          const hidden = question.heard && choice === undefined;
                          return (
                            <fieldset key={question.id} id={`exam-question-${index + 1}`}>
                              {question.audioText && (
                                <ExampleAudio
                                  text={question.audioText}
                                  settings={settings}
                                  label="聽力音檔"
                                />
                              )}
                              <legend lang="ja">
                                {index + 1}. {hidden ? HEARD_ONLY : question.prompt}
                              </legend>
                              <div className="option-grid" lang="ja">
                                {question.options.map((option, optionIndex) => (
                                  <label
                                    key={`${option}-${optionIndex}`}
                                    className={optionState(optionIndex, choice, question.answer)}
                                  >
                                    <input
                                      type="radio"
                                      name={`drill-${index}`}
                                      checked={choice === optionIndex}
                                      disabled={choice !== undefined}
                                      onChange={() => answerDrill(index, optionIndex)}
                                    />
                                    <span>{optionIndex + 1}</span>
                                    {!hidden && option}
                                  </label>
                                ))}
                              </div>
                              {choice !== undefined && (
                                <div className="drill-feedback" role="status">
                                  <strong className={choice === question.answer ? "pass" : "fail"}>
                                    {choice === question.answer
                                      ? row.cleared
                                        ? "連續答對三次，這題過關了"
                                        : row.due
                                          ? "答對了" // the record is still being saved
                                          : `答對了，連續 ${row.streak} 次；${reviewDate(row.dueAt)}再考一次`
                                      : "這題明天會再出現，先看解析。"}
                                  </strong>
                                  <ListeningScript text={question.audioText} />
                                  <p className="answer-explanation">
                                    中文解析：{question.explanationZh}
                                  </p>
                                </div>
                              )}
                            </fieldset>
                          );
                        })}
                      </PassageGroup>
                    </div>
                  );
                })}
                {pageNav}
                {pageIndex === pages.length - 1 && (
                  <div className="exam-actions">
                    <button className="primary" type="button" onClick={leaveDrill}>
                      {left ? `結束練習（還有 ${left} 題未答）` : "完成練習"}
                    </button>
                  </div>
                )}
              </div>
            </Screen>
          </div>
        )}
      </section>
    );
  }
  if (review && reviewExam) {
    const reviewQuestions = reviewExam.questions;
    const reviewAnswers = review.answers || {};
    const reviewTotal = reviewQuestions.length;
    const reviewAnswered = Object.keys(reviewAnswers).length;
    return (
      <section>
        <PageTitle
          eyebrow="REVIEW"
          title={`${reviewExam.title}｜${review.score} 分`}
          text="交卷後才顯示中文解析；紅色是你的答案，綠色是正確答案。"
        />
        <div className="review-summary">
          <strong>
            {isPassed(reviewExam, review) ? "合格" : "需要再加強"}
          </strong>
          <span>作答時間 {examClock(review.seconds)}</span>
          {review.completedAt && (
            <span>{attemptStamp(review.completedAt)} 交卷</span>
          )}
        </div>
        <PassEstimate exam={reviewExam} answers={reviewAnswers} />
        <div className="exam-layout review-layout">
          <ExamAnswerCard
            questions={reviewQuestions}
            answers={reviewAnswers}
            mode="review"
            onJump={jumpToQuestion}
            page={page}
            currentIndex={currentQuestionIndex}
            answeredCount={reviewAnswered}
            totalQuestions={reviewTotal}
            unansweredCount={Math.max(0, reviewTotal - reviewAnswered)}
          >
            <button type="button" onClick={leaveReview}>
              返回模考列表
            </button>
          </ExamAnswerCard>
        <Screen key={pageIndex}>
          <div className="exam-review">
            {pageHead}
            {passageGroups(page.rows).map((group) => (
              <PassageGroup key={group.rows[0].index} passage={group.passage} className="review-item">
                {group.rows.map(({ question, index }) => (
                  <article key={question.id} id={`exam-question-${index + 1}`}>
                    <span>
                      {question.type} · 問題 {index + 1}
                      {reviewAnswers[index] === undefined ? " · 未作答" : ""}
                    </span>
                    <h3 lang="ja">{question.prompt}</h3>
                    {question.audioText && (
                      <ExampleAudio
                        text={question.audioText}
                        settings={settings}
                        label="聽力音檔"
                      />
                    )}
                    <ol className="option-grid" lang="ja">
                      {question.options.map((option, optionIndex) => (
                        <li
                          key={`${option}-${optionIndex}`}
                          className={
                            optionIndex === question.answer
                              ? "correct"
                              : optionIndex === reviewAnswers[index]
                                ? "wrong"
                                : ""
                          }
                        >
                          {option}
                        </li>
                      ))}
                    </ol>
                    <ListeningScript text={question.audioText} />
                    <p className="answer-explanation">
                      中文解析：{question.explanationZh}
                    </p>
                  </article>
                ))}
              </PassageGroup>
            ))}
            {pageNav}
          </div>
        </Screen>
        </div>
      </section>
    );
  }
  const overTime = seconds > (exam?.durationMinutes ?? 0) * 60;
  if (exam)
    return (
      <section className="mock-exam-section">
        <PageTitle
          eyebrow="SIMULATION"
          title={exam.title}
          text={`自編模擬試驗 · ${exam.durationMinutes} 分鐘 · ${exam.questionCount} 題 · 及格 ${exam.threshold} 分`}
        />
        <div className="exam-layout">
          <ExamAnswerCard
            questions={questions}
            answers={answers}
            onJump={jumpToQuestion}
            page={page}
            currentIndex={currentQuestionIndex}
            answeredCount={answeredCount}
            totalQuestions={totalQuestions}
            unansweredCount={unansweredCount}
            title={exam.title}
            clock={
              <div className={`answer-card-clock${overTime ? " over" : ""}`}>
                {Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, "0")}
                <small>{overTime ? "已超時" : `限 ${exam.durationMinutes} 分`}</small>
              </div>
            }
          >
            {playing ? (
              <button type="button" onClick={stopListening}>
                ■ 停止連播
              </button>
            ) : (
              <button type="button" onClick={cancelExam}>
                取消作答
              </button>
            )}
            <button className="primary" type="button" onClick={finish}>
              {unansweredCount ? "提前交卷" : "交卷"}
            </button>
          </ExamAnswerCard>
          <div>
        <div className="exam-notice">
          <b>受験上の注意</b>
          <p>
            問題と選択肢はすべて日本語です。最もよい答えを一つ選んでください。解説は答案を提出した後に表示されます。
          </p>
          {exam.kind === "full" && (
            <p>
              時間分配：{EXAM_TIMES[exam.level]}。正式考試的聽力只播一次而且不停頓，到聴解時請按「連續播放」。
            </p>
          )}
        </div>
          <Screen key={pageIndex}>
            <div className="exam-sheet">
            {pageHead}
            {page.section === "聴解" && !playing && (
              <div className="listen-through">
                <button className="primary" type="button" onClick={playFromHere}>
                  ▶ 從這裡連續播放
                </button>
                <span>像正式考試一樣一題接一題，每題播完留 10 秒作答，會自動翻到下一題。</span>
              </div>
            )}
            {passageGroups(page.rows).map((group) => {
              const first = group.rows[0];
              return (
              <div key={first.index} className="exam-group">
                {(first.index === page.rows[0].index ||
                  first.question.instruction !== questions[first.index - 1].instruction) && (
                  <p className="exam-instruction" lang="ja">
                    {page.name !== first.question.type && <b>{first.question.type}　</b>}
                    {first.question.instruction}
                  </p>
                )}
              <PassageGroup passage={group.passage}>
                {group.rows.map(({ question, index }) => (
                  <fieldset key={question.id} id={`exam-question-${index + 1}`}>
                    {question.audioText && !playing && (
                      <ExampleAudio
                        text={question.audioText}
                        settings={examSettings}
                        label="聴解音声"
                      />
                    )}
                    <legend lang="ja">
                      {index + 1}. {question.heard ? HEARD_ONLY : question.prompt}
                    </legend>
                    <div className="option-grid" lang="ja">
                      {question.options.map((option, optionIndex) => (
                        <label key={`${option}-${optionIndex}`}>
                          <input
                            type="radio"
                            name={`q${index}`}
                            checked={answers[index] === optionIndex}
                            onChange={() => answerQuestion(index, optionIndex)}
                          />
                          <span>{optionIndex + 1}</span>
                          {!question.heard && option}
                        </label>
                      ))}
                    </div>
                  </fieldset>
                ))}
              </PassageGroup>
              </div>
              );
            })}
            {pageNav}
            {pageIndex === pages.length - 1 && (
            <div className="exam-actions">
              <button className="primary" type="button" onClick={finish}>
                {unansweredCount ? "提前交卷" : "答案を提出する（交卷）"}
              </button>
            </div>
            )}
            <p className="answer-count">
              已答：{answeredCount} / {totalQuestions}，未答：{unansweredCount}
            </p>
            </div>
          </Screen>
          </div>
        </div>
      </section>
    );
  return (
    <section>
      <PageTitle
        eyebrow="ASSESSMENT"
        title="月檢核與模考"
        text="全部為自編題目；官方資源只提供題型參考連結。"
      />
      <div className="data-card drill-summary">
        <span>錯題複習</span>
        {weak.total ? (
          <>
            <strong>
              今天到期 {weak.due.length} 題 · 待過關 {weak.total} 題
            </strong>
            <p>
              {SECTIONS.filter((section) => weak.bySection[section]).map(
                (section) => `${section} ${weak.bySection[section]}`,
              ).join("　·　")}
              {weak.unanswered
                ? `（另有 ${weak.unanswered} 題未作答，不列入錯題）`
                : ""}
            </p>
            {weak.due.length > 0 && (
              <button className="primary" type="button" onClick={startDrill}>
                開始複習
              </button>
            )}
          </>
        ) : (
          <>
            <strong>目前沒有待練習的錯題</strong>
            <p>
              月檢核、模考與分科練習答錯的題目會自動集中到這裡，隔幾天再考，連續答對三次才移除。
              {weak.unanswered ? `目前有 ${weak.unanswered} 題未作答。` : ""}
            </p>
          </>
        )}
      </div>
      {[
        ["full", "全題型模考", "題型、題數和時間都照正式考試，考前請至少完整做一次。"],
        ["mock", "自編模考", "約三分之一的題數，適合平日練習。"],
        ["monthly", "月檢核", "每月一份，檢查當月學過的內容。"],
      ].map(([kind, name, note]) => {
        const papers = list.filter((x) => x.kind === kind);
        if (!papers.length) return null;
        const taken = papers.filter((x) => attemptsById.has(x.id)).length;
        return (
      <div key={kind} className="assessment-group">
      <h2>
        {name}
        <small>
          已作答 {taken} / {papers.length} 份 · {note}
        </small>
      </h2>
      <div className="assessment-grid">
        {papers.map((x) => {
          const attempts = attemptsById.get(x.id) || [];
          const best = attempts.length
            ? Math.max(...attempts.map((a) => Number(a.score) || 0))
            : null;
          return (
            <article key={x.id}>
              <span>
                {x.level} · {{ monthly: "月檢核", full: "全題型模考" }[x.kind] || "完整模考"}
              </span>
              <h3>{x.title}</h3>
              <p>
                {x.durationMinutes} 分鐘 · {x.questionCount} 題 · 門檻{" "}
                {x.threshold}
              </p>
              <button
                onClick={() =>
                  swap("in", () =>
                    updatePage((current) => ({
                      ...current,
                      examId: x.id,
                      answers: {},
                      startedAt: Date.now(),
                      examPage: 0,
                      review: null,
                      scrollY: 0,
                    })),
                  )
                }
              >
                {attempts.length ? "再作答一次" : "開始作答"}
              </button>
              <div className="attempt-log">
                {attempts.length ? (
                  <>
                    <h4>
                      作答記錄 · {attempts.length} 次
                      {best !== null && `，最佳 ${best} 分`}
                    </h4>
                    <ol>
                      {attempts.map((attempt) => (
                        <li key={attempt.id}>
                          <button
                            type="button"
                            onClick={() => openAttempt(attempt)}
                          >
                            <b
                              className={
                                isPassed(x, attempt)
                                  ? "pass"
                                  : "fail"
                              }
                            >
                              {attempt.score} 分
                            </b>
                            <time>{attemptStamp(attempt.completedAt)}</time>
                            <small>
                              {examClock(attempt.seconds)} · 作答{" "}
                              {attempt.answeredCount ??
                                Object.keys(attempt.answers || {}).length}
                              /{x.questionCount}
                              {attempt.submittedEarly ? " · 提前交卷" : ""}
                            </small>
                          </button>
                        </li>
                      ))}
                    </ol>
                  </>
                ) : (
                  <p className="attempt-empty">尚無作答記錄</p>
                )}
              </div>
            </article>
          );
        })}
      </div>
      </div>
        );
      })}
      <a
        className="source-link"
        href="https://www.jlpt.jp/e/samples/sampleindex.html"
        target="_blank"
        rel="noreferrer"
      >
        JLPT 官方題型與著作權說明 ↗
      </a>
    </section>
  );
}

/**
 * 長文速度 — the plan's 116/05 line asks for speed and accuracy, and only accuracy
 * was ever visible. Speed needs a history to mean anything, so the card leads with
 * the average and says whether the later half of the runs is faster than the earlier.
 */
/**
 * 檢核與模考分析 — which of the four sections is costing marks, and whether the
 * mocks are improving. Both were already in the stored submissions; what the page
 * had was a count of cards rated 有點難, which says nothing about either.
 */
function AssessmentStatsCard({ assessments, results }) {
  const stats = useMemo(
    () => assessmentStats(assessments, results),
    [assessments, results],
  );
  if (!stats.papers)
    return (
      <div className="data-card exam-stats">
        <span>檢核與模考分析</span>
        <strong>還沒有作答紀錄</strong>
        <p>交卷後這裡會按文字・語彙、文法、読解、聴解分開統計正確率，並顯示模考的分數趨勢。</p>
      </div>
    );
  const mockText = {
    up: `自編模考平均由 ${stats.mocks.earlier} 分進步到 ${stats.mocks.later} 分`,
    down: `自編模考平均由 ${stats.mocks.earlier} 分退到 ${stats.mocks.later} 分`,
    flat: `自編模考平均維持在 ${stats.mocks.later} 分左右`,
    unknown:
      stats.mocks.papers.length
        ? `自編模考已作答 ${stats.mocks.papers.length} 回，滿三回才看趨勢`
        : "自編模考尚未作答",
  }[stats.mocks.direction];
  return (
    <div className="data-card exam-stats">
      <span>檢核與模考分析</span>
      <strong>
        已作答 {stats.papers} 份 · 整體正確率 {stats.overall}%
        {stats.weakest ? ` · 最弱是${stats.weakest.section}（${stats.weakest.percent}%）` : ""}
      </strong>
      <p>
        {mockText}
        {stats.blank ? `；另有 ${stats.blank} 題未作答，不計入正確率。` : "。"}
      </p>
      <ol className="section-bars">
        {stats.sections.map((row) => (
          <li key={row.section} className={row === stats.weakest ? "weakest" : ""}>
            <em>{row.section}</em>
            <i>
              <b style={{ width: `${row.percent}%` }} />
            </i>
            <small>
              {row.percent}% · {row.correct}/{row.answered} 題
            </small>
          </li>
        ))}
      </ol>
      <ol className="score-trend">
        {stats.trend.slice(-8).map((paper) => (
          <li key={paper.id} className={paper.kind === "mock" ? "is-mock" : ""}>
            <i style={{ height: `${Math.max(4, paper.score)}%` }} className={paper.passed ? "pass" : "fail"} />
            <em>{paper.score}</em>
            <small>{paper.kind === "monthly" ? `${Number(paper.period.slice(4))} 月` : paper.title.replace(" 自編模考 ", "模").replace(" 全題型模考 ", "全")}</small>
          </li>
        ))}
      </ol>
    </div>
  );
}

const PRACTICE_TABS = { "文字・語彙": "vocab", 文法: "grammar", 読解: "reading", 聴解: "listening" };

function TypeAccuracyCard({ rows, goType }) {
  return (
    <div className="data-card exam-stats">
      <span>各大問正確率</span>
      <strong>{rows.length ? `先補${rows[0].key}（${rows[0].percent}%）` : "資料還不夠"}</strong>
      <p>
        {rows.length
          ? "分科練習、月檢核與模考合計，由弱到強列出最弱的六種；點大問就去練還沒做過的同類題。"
          : "同一種大問作答滿五題後，這裡會列出最弱的幾種。"}
      </p>
      <ol className="section-bars type-bars">
        {rows.slice(0, 6).map((row, index) => (
          <li key={row.key} className={index ? "" : "weakest"}>
            <button type="button" onClick={() => goType(row)}>
              {row.key}
            </button>
            <i>
              <b style={{ width: `${row.percent}%` }} />
            </i>
            <small>
              {row.percent}% · {row.correct}/{row.answered} 題
            </small>
          </li>
        ))}
      </ol>
    </div>
  );
}

function ReadingSpeedCard({ events }) {
  const speed = useMemo(() => readingSpeed(events), [events]);
  if (!speed.count)
    return (
      <div className="data-card reading-speed">
        <span>長文速度</span>
        <strong>還沒有計時紀錄</strong>
        <p>
          在分科練習讀完一篇並答完題目就會記下用時；累積四篇之後這裡會顯示速度有沒有變快。
        </p>
      </div>
    );
  const trendText = {
    faster: `比先前快 ${speed.changePercent}%`,
    slower: `比先前慢 ${Math.abs(speed.changePercent)}%`,
    steady: "與先前持平",
    unknown: `再讀 ${4 - speed.count} 篇就能看出趨勢`,
  }[speed.trend];
  return (
    <div className="data-card reading-speed">
      <span>長文速度</span>
      <strong>
        平均 {speed.averageCpm.toLocaleString()} 字／分 · {trendText}
      </strong>
      <div className="speed-stats">
        <div>
          <b>{speed.fastestCpm.toLocaleString()}</b>
          <small>最快 字／分</small>
        </div>
        <div>
          <b>{speed.accuracy}%</b>
          <small>全對比例</small>
        </div>
        <div>
          <b>{speed.count}</b>
          <small>計時篇數</small>
        </div>
        {speed.hasTrend && (
          <div>
            <b>
              {speed.earlierCpm} → {speed.laterCpm}
            </b>
            <small>前半 → 後半</small>
          </div>
        )}
      </div>
      <ol className="speed-runs">
        {speed.runs.slice(-6).reverse().map((run) => (
          <li key={run.id}>
            <i
              style={{
                width: `${Math.round((run.cpm / Math.max(1, speed.fastestCpm)) * 100)}%`,
              }}
              className={run.allCorrect ? "correct" : ""}
            />
            <em>{run.cpm.toLocaleString()} 字／分</em>
            <small>
              {run.chars.toLocaleString()} 字 · {examClock(run.seconds)} ·{" "}
              {run.allCorrect ? "全對" : "有錯"}
            </small>
          </li>
        ))}
      </ol>
    </div>
  );
}

function ProgressView({
  data,
  // The month whose material is available. Only the default for the report and
  // the ceiling of its picker — the report itself has its own selection, kept
  // separate from the rail so browsing old material does not change the report.
  currentPeriod,
  store,
  pageState,
  updatePage,
  dailyPace,
  typeRows,
  goType,
}) {
  const options = reportablePeriods(currentPeriod);
  const selected = options.includes(pageState.reportPeriod)
    ? pageState.reportPeriod
    : currentPeriod;
  const report = useMemo(
    () =>
      buildMonthlyReport({
        data,
        progress: store.progress,
        events: store.events,
        period: selected,
      }),
    [data, store.progress, store.events, selected],
  );
  const isCurrentMonth = selected === currentPeriod;
  const weak = Object.values(store.progress).filter(isMissed).length;
  // Distinct papers finished, against however many the plan holds. This counted
  // submissions against a hand-written 19, so retaking one check moved a progress
  // figure that no new material had been covered for. Ids with no matching
  // assessment are dropped too, so a result left over from removed material
  // cannot inflate it either.
  const assessmentProgress = useMemo(() => {
    const existing = new Set(data.assessments.map((item) => item.id));
    const done = new Set(
      store.results
        .map((result) => result.assessmentId)
        .filter((id) => existing.has(id)),
    );
    return { done: done.size, total: existing.size };
  }, [data.assessments, store.results]);
  function exportCsv() {
    // One row per period, each with that period's own figures rather than the
    // selected month's rate repeated down the column.
    const rows = [
      [
        "月份",
        "原訂累積單字",
        "原訂累積文法",
        "當月新增教材",
        "累積已解鎖",
        "累積完成",
        "當月新完成",
        "完成率",
        "當月學習事件",
      ],
      ...reportablePeriods(currentPeriod).map((period) => {
        const row = buildMonthlyReport({
          data,
          progress: store.progress,
          events: store.events,
          period,
        });
        return [
          period,
          row.planned.vocabulary,
          row.planned.grammar,
          row.newTotal,
          row.unlockedTotal,
          row.completedTotal,
          row.completedThisMonth,
          `${row.rate}%`,
          row.events,
        ];
      }),
    ];
    download(
      `日語階梯成果-${selected}.csv`,
      rows.map((r) => r.map(csvCell).join(",")).join("\n"),
      "text/csv;charset=utf-8",
    );
  }
  return (
    <section>
      <PageTitle
        eyebrow="PROGRESS"
        title="進度成果"
        text="每次練習都有紀錄；可輸出 CSV 或直接列印。"
      />
      <DailyPaceCard pace={dailyPace} compact />
      {/* Side by side on a desktop: two full-width panels stacked under the metric
          grid made this page a long scroll for two answers. */}
      <div className="analysis-grid">
        <ReadingSpeedCard events={store.events} />
        <AssessmentStatsCard assessments={data.assessments} results={store.results} />
        <TypeAccuracyCard rows={typeRows} goType={goType} />
      </div>
      <div className="metric-grid">
        <article>
          <span>需加強</span>
          <strong>{weak}</strong>
          <small>項，最近一次答錯</small>
        </article>
        <article>
          <span>已完成考卷</span>
          <strong>{assessmentProgress.done}</strong>
          <small>/ {assessmentProgress.total} 份</small>
        </article>
        <article>
          <span>已掌握義項</span>
          <strong>{masteredSenseCount(data.vocabulary, store.events)}</strong>
          <small>個，一個單字可能有好幾個意思</small>
        </article>
      </div>
      <div className="report-card">
        <div className="report-head">
          <div>
            <span>月報 · {formatPeriod(selected)}</span>
            <h2>計畫與實際進度</h2>
          </div>
          <label className="report-period">
            報告月份
            <select
              value={selected}
              onChange={(event) =>
                updatePage((current) => ({
                  ...current,
                  reportPeriod: event.target.value,
                }))
              }
            >
              {options.map((period) => (
                <option key={period} value={period}>
                  {formatPeriod(period)}
                  {period === currentPeriod ? "（本月）" : ""}
                </option>
              ))}
            </select>
          </label>
        </div>
        <div className="progress-bar">
          <i style={{ width: `${report.rate}%` }} />
        </div>
        <p key={selected} className="appear">
          原訂累積：單字 {report.planned.vocabulary}、文法{" "}
          {report.planned.grammar}；當月新增教材{" "}
          {report.newTotal.toLocaleString()} 項。
          {isCurrentMonth ? "截至今日" : `截至 ${formatPeriod(selected)} 月底`}
          已解鎖 {report.unlockedTotal.toLocaleString()} 項，累積完成{" "}
          {report.completedTotal.toLocaleString()} 項（{report.rate}%）；
          當月新完成 {report.completedThisMonth.toLocaleString()} 項，
          記錄 {report.events} 次學習事件。
          累積掌握 {report.masteredSenses} 個義項。
        </p>
        {!isCurrentMonth && (
          <p>
            這是{formatPeriod(selected)}的封存月報；每日進度只適用於本月，因此不列在這裡。
          </p>
        )}
        <div>
          <button className="primary" onClick={exportCsv}>
            匯出 CSV
          </button>
          <button onClick={() => window.print()}>列印成果報告</button>
        </div>
      </div>
    </section>
  );
}

// The ceiling is whatever the content holds, so it is read from the one place that
// records it rather than typed again here. This list carried its own copy and kept
// listening at 104 after the bank grew to 124.
const SCHEDULE_TARGET_FIELDS = [
  ["vocabulary", "單字目標"],
  ["grammar", "文法目標"],
  ["reading", "閱讀篇數"],
  ["listening", "聽力組數"],
].map(([key, label]) => [key, label, DEFAULT_SCHEDULE_SETTINGS.targets[key]]);

function ScheduleSettingsPanel({
  scheduleSettings,
  setScheduleSettings,
  resetScheduleSettings,
}) {
  const startTime = Date.parse(`${scheduleSettings.startDate}T00:00:00`);
  const endTime = Date.parse(`${scheduleSettings.endDate}T00:00:00`);
  const invalidRange =
    Number.isFinite(startTime) && Number.isFinite(endTime) && endTime < startTime;
  return (
    <article className="schedule-settings-card">
      <div className="settings-card-head">
        <div>
          <span className="eyebrow">SCHEDULE</span>
          <h2>日程與目標設定</h2>
        </div>
        <span className={`status-dot ${scheduleSettings.enabled ? "active" : ""}`}>
          {scheduleSettings.enabled ? "使用自訂進度" : "使用預設年度安排"}
        </span>
      </div>
      <p>
        這裡只調整「每日進度指標」怎麼判斷超前或落後；教材原本的
        115/07～116/06 解鎖時間不會被變動。
      </p>
      <label className="toggle-row">
        <input
          type="checkbox"
          checked={scheduleSettings.enabled}
          onChange={(event) =>
            setScheduleSettings((current) => ({
              ...current,
              enabled: event.target.checked,
            }))
          }
        />
        <span>啟用自訂進度與目標</span>
      </label>
      <label>
        目標名稱
        <input
          type="text"
          value={scheduleSettings.goalName}
          onChange={(event) =>
            setScheduleSettings((current) => ({
              ...current,
              goalName: event.target.value,
            }))
          }
        />
      </label>
      <div className="schedule-form-grid">
        <label>
          開始日期
          <input
            type="date"
            value={scheduleSettings.startDate}
            onChange={(event) =>
              setScheduleSettings((current) => ({
                ...current,
                startDate: event.target.value,
              }))
            }
          />
        </label>
        <label>
          結束日期
          <input
            type="date"
            value={scheduleSettings.endDate}
            onChange={(event) =>
              setScheduleSettings((current) => ({
                ...current,
                endDate: event.target.value,
              }))
            }
          />
        </label>
        <label>
          每週學習分鐘
          <input
            type="number"
            min="0"
            max="10080"
            value={scheduleSettings.weeklyMinutes}
            onChange={(event) =>
              setScheduleSettings((current) => ({
                ...current,
                weeklyMinutes: event.target.value,
              }))
            }
          />
        </label>
      </div>
      {invalidRange && (
        <p className="form-error">結束日期不可早於開始日期；系統會先以單日目標計算。</p>
      )}
      <div className="schedule-target-grid">
        {SCHEDULE_TARGET_FIELDS.map(([key, label, max]) => (
          <label key={key}>
            {label}
            <input
              type="number"
              min="0"
              max={max}
              value={scheduleSettings.targets[key]}
              onChange={(event) =>
                setScheduleSettings((current) => ({
                  ...current,
                  targets: {
                    ...current.targets,
                    [key]: event.target.value,
                  },
                }))
              }
            />
            <small>最多 {max.toLocaleString()}，不會新增或刪除教材。</small>
          </label>
        ))}
      </div>
      <label>
        學習備註
        <textarea
          value={scheduleSettings.notes}
          onChange={(event) =>
            setScheduleSettings((current) => ({
              ...current,
              notes: event.target.value,
            }))
          }
          placeholder="例如：每天通勤 20 分鐘、週末補閱讀與模考。"
        />
      </label>
      <div className="schedule-actions">
        <button type="button" onClick={resetScheduleSettings}>
          重設為預設年度安排
        </button>
      </div>
    </article>
  );
}

function SettingsView({
  settings,
  setSettings,
  scheduleSettings,
  setScheduleSettings,
  resetScheduleSettings,
  onRestored,
  drive,
}) {
  const [voices, setVoices] = useState([]);
  const [preview, setPreview] = useState(null);
  const [localEvents, setLocalEvents] = useState(0);
  const fileRef = useRef();
  useEffect(() => {
    const update = () => setVoices(getJapaneseVoices());
    update();
    speechSynthesis?.addEventListener?.("voiceschanged", update);
    return () =>
      speechSynthesis?.removeEventListener?.("voiceschanged", update);
  }, []);
  async function backup() {
    const snapshot = await loadSnapshot();
    download(
      `nihongo-stairs-backup-${new Date().toISOString().slice(0, 10)}.json`,
      JSON.stringify(
        { backupVersion: 2, createdAt: new Date().toISOString(), ...snapshot },
        null,
        2,
      ),
      "application/json",
    );
  }
  async function chooseFile({ target }) {
    const [file] = target.files;
    if (!file) return;
    setPreview(null);
    try {
      const json = JSON.parse(await file.text());
      const problem = backupProblem(json);
      if (problem) throw new Error(problem);
      setLocalEvents((await getAll("studyEvents")).length);
      setPreview(json);
    } catch (error) {
      alert(`無法讀取備份：${error.message}`);
    }
    target.value = ""; // or choosing the same file again does nothing
  }
  async function restore() {
    try {
      await backup(); // what is about to be replaced
      await restoreSnapshot(preview, { forceDrive: true });
    } catch (error) {
      alert(`還原失敗，本機資料沒有變動：${error.message}`);
      return;
    }
    setPreview(null);
    onRestored();
  }
  return (
    <section>
      <PageTitle
        eyebrow="SETTINGS"
        title="設定與資料"
        text="連結 Google 雲端硬碟後同步手機與電腦；離線時仍保存在本機。"
      />
      <div className="settings-grid">
        <DriveSyncPanel drive={drive} />
        <ScheduleSettingsPanel
          scheduleSettings={scheduleSettings}
          setScheduleSettings={setScheduleSettings}
          resetScheduleSettings={resetScheduleSettings}
        />
        <article>
          <h2>日語語音</h2>
          <label>
            速度 <output>{settings.rate}×</output>
            <input
              type="range"
              aria-label="語音速度"
              min="0.6"
              max="1.3"
              step="0.05"
              value={settings.rate}
              onChange={(e) =>
                setSettings((x) => ({ ...x, rate: Number(e.target.value) }))
              }
            />
          </label>
          <label>
            語音
            <select
              value={settings.voiceURI}
              onChange={(e) =>
                setSettings((x) => ({ ...x, voiceURI: e.target.value }))
              }
            >
              <option value="">自動選擇</option>
              {voices.map((v) => (
                <option key={v.voiceURI} value={v.voiceURI}>
                  {v.name}
                </option>
              ))}
            </select>
          </label>
          <button
            onClick={() =>
              speakJapanese("毎日少しずつ、前へ進みましょう。", settings)
            }
          >
            測試播放
          </button>
          {!voices.length && (
            <p className="warning">
              找不到日語語音。請至 Android「文字轉語音輸出」下載日文語音資料。
            </p>
          )}
        </article>
        <article>
          <h2>完整教材</h2>
          <p>
            下載單一 UTF-8
            文字檔，包含全部單字、文法、閱讀、聽力、試題、答案與中文解析。
          </p>
          <a
            className="primary download-link"
            href={`${import.meta.env.BASE_URL}日語階梯_完整教材.txt`}
            download
          >
            下載完整教材 TXT
          </a>
          <small>約 4.76 MB，可離線保存與列印。</small>
        </article>
        <article>
          <h2>備份與還原</h2>
          <p>JSON 包含進度、學習事件、檢核結果、報告與設定。</p>
          <button className="primary" onClick={backup}>
            匯出 JSON 備份
          </button>
          <button onClick={() => fileRef.current.click()}>選擇備份檔</button>
          <input
            ref={fileRef}
            hidden
            type="file"
            accept="application/json"
            onChange={chooseFile}
          />
          {preview && (
            <div className="restore-preview">
              <b>備份預覽</b>
              <p>
                {preview.createdAt && `${new Date(preview.createdAt).toLocaleString()} · `}
                {preview.cardProgress.length.toLocaleString()} 張卡片 ·{" "}
                {preview.studyEvents.length.toLocaleString()} 筆事件（本機目前{" "}
                {localEvents.toLocaleString()} 筆）
              </p>
              <strong>
                確認後會完整覆蓋本機資料，不會合併；覆蓋前會先自動下載一份目前的資料。
              </strong>
              <button className="danger" onClick={restore}>
                確認覆蓋
              </button>
              <button onClick={() => setPreview(null)}>取消</button>
            </div>
          )}
        </article>
        <article>
          <h2>安裝與離線</h2>
          <p>
            Android Chrome：選單
            →「新增至主畫面」或「安裝應用程式」。首次連線後，教材可離線重開。
          </p>
        </article>
        <article>
          <h2>內容來源</h2>
          <p>
            <a href="https://www.edrdg.org/" target="_blank" rel="noreferrer">
              EDRDG / JMdict ↗
            </a>
          </p>
          <p>
            <a
              href="https://tadoku.org/japanese/en/free-books-en/"
              target="_blank"
              rel="noreferrer"
            >
              Tadoku 延伸閱讀 ↗
            </a>
          </p>
          <p>
            <a href="https://minato-jf.jp/" target="_blank" rel="noreferrer">
              Minato 線上課程 ↗
            </a>
          </p>
        </article>
      </div>
    </section>
  );
}

function PageTitle({ eyebrow, title, text }) {
  return (
    <div className="page-title">
      <span className="eyebrow">{eyebrow}</span>
      <h1>{title}</h1>
      <p>{text}</p>
    </div>
  );
}
function Empty({ text }) {
  return <div className="empty">{text}</div>;
}
function csvCell(value) {
  return `"${String(value).replaceAll('"', '""')}"`;
}
function download(name, content, type) {
  // Excel needs the mark to read a CSV as UTF-8; JSON must not have one.
  const mark = type === "application/json" ? "" : "\uFEFF";
  const url = URL.createObjectURL(new Blob([mark, content], { type }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  URL.revokeObjectURL(url);
}

function useScheduleSettings() {
  const [scheduleSettings, setScheduleSettings] = useState(
    DEFAULT_SCHEDULE_SETTINGS,
  );
  const [ready, setReady] = useState(false);
  const load = useCallback(() => {
    getAll("settings")
      .then((xs) => {
        const saved = xs.find((x) => x.id === "schedule-plan")?.value;
        setScheduleSettings(normalizeScheduleSettings(saved));
      })
      .finally(() => setReady(true));
  }, []);
  useEffect(() => {
    void load();
    window.addEventListener(REMOTE_APPLIED_EVENT, load);
    return () => window.removeEventListener(REMOTE_APPLIED_EVENT, load);
  }, [load]);
  useEffect(() => {
    if (!ready) return;
    void put("settings", {
      id: "schedule-plan",
      value: scheduleSettings,
      updatedAt: scheduleSettings.updatedAt,
    });
  }, [ready, scheduleSettings]);
  const updateScheduleSettings = useCallback((updater) => {
    setScheduleSettings(withScheduleUpdatedAt(updater));
  }, []);
  const resetScheduleSettings = useCallback(() => {
    setScheduleSettings(
      normalizeScheduleSettings({
        ...DEFAULT_SCHEDULE_SETTINGS,
        updatedAt: new Date().toISOString(),
      }),
    );
  }, []);
  return {
    scheduleSettings,
    scheduleReady: ready,
    updateScheduleSettings,
    resetScheduleSettings,
  };
}

export default function App() {
  const [data, setData] = useState(EMPTY);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [menuOpen, setMenuOpen] = useState(false);
  const [topbarCollapsed, setTopbarCollapsed] = useState(false);
  const drive = useGoogleDriveSync();
  // Derived from the clock every minute; never read from the saved session.
  const unlockedThrough = useUnlockedThrough();
  const today = useToday();
  const {
    session,
    ready: sessionReady,
    updatePage,
    setView,
    setViewPeriod,
  } = useUiSession(unlockedThrough);
  const [settings, setSettings] = useState({ rate: 0.85, voiceURI: "" });
  const [settingsReady, setSettingsReady] = useState(false);
  const {
    scheduleSettings,
    scheduleReady,
    updateScheduleSettings,
    resetScheduleSettings,
  } = useScheduleSettings();
  const updateSettings = useCallback((updater) => {
    setSettings((current) => {
      const next = typeof updater === "function" ? updater(current) : updater;
      return { ...next, updatedAt: new Date().toISOString() };
    });
  }, []);
  const store = useLearningStore();
  const pageActions = useMemo(
    () =>
      Object.fromEntries(
        Object.keys(DEFAULT_PAGE_STATES).map((page) => [
          page,
          (updater) => updatePage(page, updater),
        ]),
      ),
    [updatePage],
  );
  const view = session.view;
  // 模考 holds several screens; opening or leaving a paper moves like changing page.
  const { drill, review, examId } = session.pages.mock;
  const screen =
    view === "mock"
      ? `mock-${drill?.keys?.length ? "drill" : review ? "review" : examId || "list"}`
      : view;
  // The month chosen in 分科練習. Everything else runs off unlockedThrough.
  const viewPeriod = session.viewPeriod;
  const dailyPace = useMemo(
    () => calculateDailyProgress(data, store.progress, new Date(), scheduleSettings),
    [data, store.progress, scheduleSettings],
  );
  const practice = useMemo(() => practiceQuestions(data), [data]);
  const mediaPage = session.pages.media;
  const answered = useMemo(
    () => ({
      assessments: data.assessments,
      results: store.results,
      drills: store.drills,
      practice,
      practiceAnswers: { ...mediaPage.practiceAnswers, ...mediaPage.answers },
    }),
    [data.assessments, store.results, store.drills, practice, mediaPage.practiceAnswers, mediaPage.answers],
  );
  // `today` only turns over at midnight, which is when more questions fall due.
  const weak = useMemo(() => weakQuestions(answered), [answered, today]);
  const typeRows = useMemo(() => typeAccuracy(answered), [answered]);
  // An exam or review left open stays as it was underneath.
  function startDrill() {
    const keys = drillQueue(weak.due).map((row) => row.question.id);
    const open = () =>
      pageActions.mock((current) => ({ ...current, drill: { keys, page: 0, picked: {} }, scrollY: 0 }));
    if (view === "mock") return swap("in", open);
    open();
    setView("mock", "in");
  }
  function goMedia(type, selected = 0) {
    pageActions.media((current) => ({
      ...current,
      type,
      selected,
      scrollY: selected ? null : 0, // null: 分科練習 scrolls to that question itself
    }));
    setView("media");
  }
  // To the first question of that 大問 not answered yet. Not every month has every 大問,
  // and N2 opens later, so fall back to the same section in the newest open month.
  function goType({ level, section, type }) {
    const open = practice.filter((row) => row.section === section && isUnlocked(row, unlockedThrough));
    const same = open.filter((row) => row.level === level && row.question.type === type);
    const target =
      same.find((row) => answered.practiceAnswers[row.question.id] === undefined) || same[0] || open.at(-1);
    const tab = PRACTICE_TABS[section];
    setViewPeriod(target.unlockPeriod);
    const inMonth = (item) => item.unlockPeriod === target.unlockPeriod;
    const entries = ["reading", "listening"].includes(tab)
      ? data[tab].filter(inMonth).map((item) => item.questions)
      : practiceGroups(data.practice.filter((item) => item.section === section && inMonth(item))).map(
          (group) => group.rows.map((row) => row.question),
        );
    goMedia(tab, Math.max(0, entries.findIndex((questions) => questions.some((q) => q.id === target.question.id))));
  }
  useEffect(() => {
    loadStudyData()
      .then(async (loaded) => {
        setData(loaded);
        // Ids whose word changed in the rebuild carry ratings that describe a
        // different word; drop those once so the learner re-meets them fresh.
        await resetReissuedProgress(
          loaded.index?.contentVersion,
          loaded.index?.reissuedIds,
        );
      })
      .catch((e) => setError(e.message))
      .finally(() => setLoading(false));
  }, []);
  useEffect(() => {
    const load = () =>
      getAll("settings")
        .then((xs) => {
          const saved = xs.find((x) => x.id === "tts")?.value;
          if (saved) setSettings(saved);
        })
        .finally(() => setSettingsReady(true));
    void load();
    window.addEventListener(REMOTE_APPLIED_EVENT, load);
    return () => window.removeEventListener(REMOTE_APPLIED_EVENT, load);
  }, []);
  useEffect(() => {
    if (settingsReady)
      void put("settings", {
        id: "tts",
        value: settings,
      });
  }, [settings, settingsReady]);
  // The phone's back gesture: every page sits one step above 今日學習, so going back
  // returns there first and only leaves the app from there.
  useEffect(() => {
    if (!sessionReady) return;
    window.history.scrollRestoration = "manual"; // each page restores its own below
    const above = Boolean(window.history.state?.aboveHome);
    if (view === "today") {
      if (above) window.history.back();
      return;
    }
    if (!above) window.history.pushState({ aboveHome: true }, "");
    // React never animates inside popstate, so step out of it, unless the browser
    // has already played its own back animation.
    const goHome = (event) =>
      event.hasUAVisualTransition ? setView("today") : setTimeout(() => setView("today"));
    window.addEventListener("popstate", goHome);
    return () => window.removeEventListener("popstate", goHome);
  }, [sessionReady, view, setView]);
  // Before paint, or the new page fades in at the old page's scroll and then jumps.
  useLayoutEffect(() => {
    if (!sessionReady || session.pages[view]?.scrollY === null) return;
    window.scrollTo(0, Number(session.pages[view]?.scrollY) || 0);
  }, [sessionReady, screen]);
  useEffect(() => {
    let previousY = window.scrollY;
    const update = () => {
      const currentY = window.scrollY;
      if (menuOpen || currentY < 24) {
        setTopbarCollapsed(false);
        previousY = currentY;
        return;
      }
      if (currentY > previousY + 8 && currentY > 90)
        setTopbarCollapsed(true);
      else if (currentY < previousY - 8) setTopbarCollapsed(false);
      previousY = currentY;
    };
    update();
    window.addEventListener("scroll", update, { passive: true });
    window.addEventListener("resize", update);
    return () => {
      window.removeEventListener("scroll", update);
      window.removeEventListener("resize", update);
    };
  }, [menuOpen]);
  if (loading || !sessionReady || !settingsReady || !scheduleReady || !store.ready)
    return (
      <div className="loading-screen">
        <b>日語階梯</b>
        <span>正在恢復教材與學習進度…</span>
      </div>
    );
  if (error)
    return (
      <div className="loading-screen">
        <b>教材載入失敗</b>
        <span>請確認網路後再試一次，學習紀錄不受影響。（{error}）</span>
        <button onClick={() => location.reload()}>重新載入</button>
      </div>
    );
  const completed = dailyPace.actualTotal;
  return (
    <div className={`app-shell${topbarCollapsed ? " topbar-collapsed" : ""}`}>
      <Header
        view={view}
        setView={setView}
        completed={completed}
        menuOpen={menuOpen}
        setMenuOpen={setMenuOpen}
        drive={drive}
      />
      <div className="app-body">
        <main className={session.pages[view]?.scrollY === 0 ? "from-top" : undefined}>
          <Screen key={screen}>
            {view === "today" && (
              <TodayView
                data={data}
                activePeriod={unlockedThrough}
                today={today}
                store={store}
                settings={settings}
                pageState={session.pages.today}
                updatePage={pageActions.today}
                dailyPace={dailyPace}
                goMedia={goMedia}
                reviewCard={
                  weak.due.length > 0 && (
                    <div className="review-row" role="status">
                      <strong>今天有 {weak.due.length} 題錯題到期</strong>
                      <span>連續答對三次才算過關，一次最多 20 題</span>
                      <button className="primary" type="button" onClick={startDrill}>
                        開始複習
                      </button>
                    </div>
                  )
                }
              />
            )}
            {view === "library" && (
              <LibraryView
                data={data}
                unlockedThrough={unlockedThrough}
                store={store}
                settings={settings}
                pageState={session.pages.library}
                updatePage={pageActions.library}
              />
            )}{" "}
            {view === "media" && (
              <MediaView
                data={data}
                viewPeriod={viewPeriod}
                setViewPeriod={setViewPeriod}
                unlockedThrough={unlockedThrough}
                settings={settings}
                store={store}
                pageState={session.pages.media}
                updatePage={pageActions.media}
              />
            )}{" "}
            {view === "mock" && (
              <MockView
                data={data}
                unlockedThrough={unlockedThrough}
                store={store}
                settings={settings}
                weak={weak}
                startDrill={startDrill}
                pageState={session.pages.mock}
                updatePage={pageActions.mock}
              />
            )}{" "}
            {view === "progress" && (
              <ProgressView
                data={data}
                currentPeriod={unlockedThrough}
                store={store}
                pageState={session.pages.progress}
                updatePage={pageActions.progress}
                dailyPace={dailyPace}
                typeRows={typeRows}
                goType={goType}
              />
            )}{" "}
            {view === "settings" && (
              <SettingsView
                settings={settings}
                setSettings={updateSettings}
                scheduleSettings={scheduleSettings}
                setScheduleSettings={updateScheduleSettings}
                resetScheduleSettings={resetScheduleSettings}
                drive={drive}
                onRestored={() => {
                  localStorage.removeItem("nihongo-stairs-ui-session");
                  notifyRemoteApplied();
                }}
              />
            )}
          </Screen>
        </main>
      </div>
      <nav className="bottom-nav">
        {NAV.slice(0, 5).map(([id, label, icon]) => (
          <button
            key={id}
            className={view === id ? "active" : ""}
            onClick={() => setView(id)}
          >
            <b>{icon}</b>
            <span>{label.replace("學習", "")}</span>
          </button>
        ))}
      </nav>
    </div>
  );
}
