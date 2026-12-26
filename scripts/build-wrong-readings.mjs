// Wrong readings for the 讀音 questions of the daily quiz.
//
// They follow the way 漢字読み misleads on the real paper: another reading of the same
// kanji (作業 さくぎょう), a slip in a long vowel, a small っ or a voiced sound (欠点
// けつてん), another word that sounds close (決定 けってい), and for a word with
// okurigana another verb with the same ending (届ける あずける).
//
// A wrong reading must be wrong: whatever JMdict lists for the written form is left out,
// even readings marked rare, so 十分 never offers じゅっぷん.
//
// Input (regeneration only, kept outside the site): ../tmp/jmdict/jmdict-index.json
// Output: scripts/source/vocab-wrong-readings.json, read by generate-content.mjs
import fs from "node:fs";
import path from "node:path";
import { loadVocabAuthority } from "./source/vocab-authority.mjs";

const here = import.meta.dirname;
const { entries } = JSON.parse(
  fs.readFileSync(path.resolve(here, "..", "..", "tmp", "jmdict", "jmdict-index.json"), "utf8"),
);
const senses = JSON.parse(fs.readFileSync(path.join(here, "source", "vocab-teaching-senses.json"), "utf8"));

const WANTED = 5;
const KANJI = /[一-龯]/;
const HIRAGANA = /^[ぁ-ゖー]+$/;
const spell = (form) => form.replace(/(.)々/g, "$1$1");
const hiragana = (text) => text.replace(/[ァ-ヶ]/g, (kana) => String.fromCharCode(kana.charCodeAt(0) - 0x60));

// ------------------------------------------------------------ what the dictionary knows
const readingsOf = new Map(); // written form -> every reading it has
const vulgar = new Set();
const common = []; // everyday words, for endings the deck itself has too few of
const pairs = []; // [form, reading] of the usual words, to learn from
for (const entry of entries) {
  const rude = entry.senses.some((sense) => sense.misc.some((tag) => tag === "vulg" || tag === "X"));
  if (rude) for (const { t } of entry.readings) vulgar.add(t);
  for (const { t: form } of entry.kanji) {
    if (!readingsOf.has(form)) readingsOf.set(form, new Set());
    for (const { t, restr } of entry.readings)
      if (!restr.length || restr.includes(form)) readingsOf.get(form).add(hiragana(t));
  }
  const [kanji] = entry.kanji;
  const [reading] = entry.readings;
  if (!kanji || kanji.inf.length || reading.nokanji || reading.inf?.length) continue;
  if (kanji.pri.includes("ichi1") && HIRAGANA.test(reading.t)) common.push([kanji.t, reading.t]);
  const form = spell(kanji.t);
  if ((kanji.pri.length || reading.pri.length) && form.length <= 5 && /^[一-龯ぁ-ゖ]+$/.test(form) && KANJI.test(form) && HIRAGANA.test(reading.t))
    pairs.push([form, reading.t]);
}

// ------------------------------------------- which part of a reading each kanji carries
// Learned from the dictionary itself: start with every split equally likely and let the
// readings that recur across words win (expectation-maximisation). A kanji with kana after
// it is kept apart, as "引+": 引く says ひ, but 割引 can only say ひき or いん.
const LONGEST = 5;
const cannotStart = /^[ゃゅょぁぃぅぇぉっんー]/;
let share = new Map(); // kanji -> Map(reading -> weight)
let seen = new Map(); // the same, as the number of words
const weight = (kanji, reading) => share.get(kanji)?.get(reading) ?? (share.size ? 1e-6 : 1);

function eachSplit(form, reading, visit) {
  const parts = [];
  const walk = (at, from) => {
    if (at === form.length) return from === reading.length && visit(parts);
    const char = form[at];
    if (!KANJI.test(char)) return reading[from] === char && walk(at + 1, from + 1);
    const kanji = HIRAGANA.test(form[at + 1] ?? "") ? `${char}+` : char;
    const most = Math.min(LONGEST, reading.length - from - (form.length - at - 1));
    for (let size = 1; size <= most; size += 1) {
      if (cannotStart.test(reading.slice(from + size))) continue;
      parts.push([kanji, reading.slice(from, from + size)]);
      walk(at + 1, from + size);
      parts.pop();
    }
  };
  if (!cannotStart.test(reading)) walk(0, 0);
}
const likelihood = (parts) => parts.reduce((product, [kanji, part]) => product * weight(kanji, part), 1);

for (let round = 0; round < 8; round += 1) {
  const counts = new Map();
  for (const [form, reading] of pairs) {
    const splits = [];
    eachSplit(form, reading, (parts) => splits.push([[...parts], likelihood(parts)]));
    const total = splits.reduce((sum, [, p]) => sum + p, 0);
    for (const [parts, p] of splits)
      for (const [kanji, part] of parts) {
        if (!counts.has(kanji)) counts.set(kanji, new Map());
        const row = counts.get(kanji);
        row.set(part, (row.get(part) || 0) + p / total);
      }
  }
  share = new Map();
  seen = counts;
  for (const [kanji, row] of counts) {
    const total = [...row.values()].reduce((sum, count) => sum + count, 0);
    share.set(kanji, new Map([...row].map(([part, count]) => [part, count / total])));
  }
}
function align(form, reading) {
  let best = null;
  let top = 0;
  eachSplit(form, reading, (parts) => {
    const p = likelihood(parts);
    if (p > top) [best, top] = [parts.map((part) => [...part]), p];
  });
  return best;
}
const recurs = ([kanji, part]) => (seen.get(kanji)?.get(part) ?? 0) >= 1.5;
const isUsual = ([kanji, part]) => recurs([kanji, part]) && weight(kanji, part) >= 0.06;
const morae = (part) => part.replace(/[ゃゅょ]/g, "").length;
/**
 * Other readings of a kanji that really occur, the commonest first. At the start of a
 * word, not the ones that are only voiced inside one: 高 is だか in 残高, never first.
 * Nor long ones beside a short one: nobody takes 企業 for くわだぎょう.
 */
const otherReadings = (kanji, reading, first) =>
  [...(share.get(kanji) || [])]
    .filter(([part, p]) => part !== reading && p >= 0.02 && recurs([kanji, part]))
    .filter(([part]) => morae(part) <= Math.max(2, morae(reading)))
    .filter(([part, p]) => !first || (!/^[ぱぴぷぺぽ]/.test(part) &&
      !(VOICED.includes(part[0]) && weight(kanji, revoice(part)) > p)))
    .sort((a, b) => b[1] - a[1])
    .map(([part]) => part);

// ------------------------------------------------------------------ slips of the ear
const PLAIN = "かきくけこさしすせそたちつてとはひふへほ";
const VOICED = "がぎぐげござじずぜぞだぢづでどばびぶべぼ";
const revoice = (part) => {
  const [first] = part;
  const plain = PLAIN.indexOf(first);
  const voiced = VOICED.indexOf(first);
  if (plain >= 0) return VOICED[plain] + part.slice(1);
  if (voiced >= 0) return PLAIN[voiced] + part.slice(1);
  return first >= "ぱ" && "ぱぴぷぺぽ".includes(first) ? "はひふへほ"["ぱぴぷぺぽ".indexOf(first)] + part.slice(1) : null;
};
const O_OR_U = /[おこごそぞとどのほぼぽもよろゆゅょ]$/;
function slips(part, next, first) {
  const out = [];
  if (/[おこごそぞとどのほぼぽもよろゆゅょ]う$/.test(part)) out.push(part.slice(0, -1));
  else if (O_OR_U.test(part) && part.length <= 2) out.push(`${part}う`);
  if (next && /^[かきくけこさしすせそたちつてとぱぴぷぺぽ]/.test(next)) {
    if (part.endsWith("っ")) out.push(`${part.slice(0, -1)}つ`, `${part.slice(0, -1)}く`, part.slice(0, -1));
    else if (/.[つく]$/.test(part)) out.push(`${part.slice(0, -1)}っ`);
  }
  if (part.includes("ょう")) out.push(part.replace("ょう", "ゅう"));
  if (part.includes("ゅう")) out.push(part.replace("ゅう", "ょう"));
  else if (/ゅ$/.test(part)) out.push(part.replace("ゅ", "ょ"));
  else if (/ょ$/.test(part)) out.push(part.replace("ょ", "ゅ"));
  // A voiced sound is misheard where two words meet more than at the very start.
  const other = revoice(part);
  if (other) first ? out.push(other) : out.unshift(other);
  return out;
}

// ------------------------------------------------------------------ the words we teach
const ROWS = ["あいうえお", "かきくけこがぎぐげご", "さしすせそざじずぜぞ", "たちつてとだぢづでど", "なにぬねの",
  "はひふへほばびぶべぼぱぴぷぺぽ", "まみむめも", "やゆよゃゅょ", "らりるれろ", "わをん"];
const COLUMNS = ["あかさたなはまやらわがざだばぱゃ", "いきしちにひみりぎじぢびぴ", "うくすつぬふむゆるぐずづぶぷゅ",
  "えけせてねへめれげぜでべぺ", "おこそとのほもよろをごぞどぼぽょ"];
const ALIKE = new Set([...ROWS, ...COLUMNS].flatMap((line) => [...line].flatMap((a) => [...line].map((b) => a + b))));
/** How far two readings are apart by ear: a sound in the same row or column counts half. */
const distance = (a, b) => {
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i += 1) {
    const next = [i];
    for (let j = 1; j <= b.length; j += 1) {
      const swap = a[i - 1] === b[j - 1] ? 0 : ALIKE.has(a[i - 1] + b[j - 1]) ? 0.5 : 1;
      next[j] = Math.min(next[j - 1] + 1, row[j] + 1, row[j - 1] + swap);
    }
    row = next;
  }
  return row[b.length];
};
// The same order on every run, without favouring readings that begin with あ.
const mix = (text) => [...text].reduce((hash, char) => (hash * 31 + char.codePointAt(0)) % 9973, 7);
// Kana in the written form are visible in the question, so every option keeps them.
const shapeOf = (term) => term.replace(/[一-龯々]+/g, "漢");
const words = loadVocabAuthority()
  .filter((row) => KANJI.test(row.term) && HIRAGANA.test(row.reading) && /^[一-龯々ぁ-ゖ]+$/.test(row.term))
  .filter((row) => new Set([row.reading, ...(senses[row.id] ?? []).map((sense) => sense.reading || row.reading)]).size === 1)
  .map((row) => ({ id: row.id, term: row.term, reading: row.reading, shape: shapeOf(row.term), size: [...spell(row.term)].filter((char) => KANJI.test(char)).length }));

const sayable = (text) => HIRAGANA.test(text) && !cannotStart.test(text) && !/^[ぢづ]|っ(?![かきくけこさしすせそたちつてとぱぴぷぺぽ])|んん|っっ|ーー|[ぢづ]$/.test(text);

function wrongReadings(word) {
  const valid = readingsOf.get(word.term) || new Set();
  const groups = { kanji: [], slip: [], sound: [] };
  const add = (group, text) => {
    if (text === word.reading || valid.has(text) || vulgar.has(text) || !sayable(text)) return;
    if (!Object.values(groups).some((list) => list.includes(text))) groups[group].push(text);
  };
  const form = spell(word.term);
  const parts = align(form, word.reading);
  if (parts) {
    const own = parts.map(([, reading]) => reading);
    const build = (readings) => {
      const left = [...readings];
      return form.replace(/[一-龯]/g, () => left.shift());
    };
    // Kana after a kanji settle how it is read, 上がる against 上る.
    const choices = (at, reading) =>
      parts[at][0].endsWith("+") ? [] : otherReadings(parts[at][0], reading, at === 0 && KANJI.test(form[0]));
    // 大人 is おとな as a whole; the mistake is to read it kanji by kanji.
    if (word.size > 1 && !parts.every(isUsual))
      own
        .map((reading, at) => [...choices(at, "").slice(0, 2), reading].slice(0, 2))
        .reduce((heads, next) => heads.flatMap((head) => next.map((reading) => [...head, reading])), [[]])
        .forEach((readings) => add("kanji", build(readings)));
    else
      own.forEach((reading, at) =>
        choices(at, reading)
          .filter((other) => word.size > 1 || other.length > 1 || reading.length === 1)
          .slice(0, 3)
          .forEach((other) => add("kanji", build(own.with(at, other)))));
    if (word.size > 1)
      own.forEach((reading, at) =>
        slips(reading, own[at + 1], at === 0).slice(0, 3).forEach((other) => add("slip", build(own.with(at, other)))));
  }
  // Words that could stand in the same place: 届ける beside 預ける, 滝 beside 谷, 欠点
  // beside 決定. With one kanji and an ending it is the ending that has to match.
  const ending = /^漢([ぁ-ゖ]+)$/.exec(word.shape)?.[1];
  const near = (list) =>
    list
      .filter((reading) => Math.abs(reading.length - word.reading.length) <= 1)
      .map((reading) => [reading, distance(reading, word.reading)])
      .filter(([, gap]) => word.size === 1 || gap <= 2)
      .sort((a, b) => a[1] - b[1] || mix(a[0] + word.id) - mix(b[0] + word.id))
      .slice(0, 12)
      .forEach(([reading]) => add("sound", reading));
  const single = word.size === 1 && ending;
  const fits = (reading) => reading.length > ending.length && reading.endsWith(ending);
  near(words.filter((other) => (single ? other.shape !== "漢" && fits(other.reading) : other.shape === word.shape && other.size === word.size)).map((other) => other.reading));
  if (single && groups.sound.length < WANTED) near(common.map(([, reading]) => reading).filter(fits));
  // In turn from each group, so the right one is not simply what all the others resemble.
  const order = word.size === 1 ? ["sound", "kanji", "slip"] : ["kanji", "slip", "sound"];
  const picked = [];
  for (let turn = 0; picked.length < WANTED && turn < 12; turn += 1)
    for (const group of order) if (groups[group][turn] && picked.length < WANTED) picked.push(groups[group][turn]);
  return picked;
}

const wrong = {};
const short = [];
for (const word of words) {
  const list = wrongReadings(word);
  if (list.length >= 3) wrong[word.id] = list;
  else short.push(`${word.term}(${word.reading}) ${list.join("/")}`);
}
fs.writeFileSync(
  path.join(here, "source", "vocab-wrong-readings.json"),
  `${JSON.stringify(
    {
      _note: [
        "每日小測驗「讀音題」的錯誤選項，由 scripts/build-wrong-readings.mjs 產生：同一漢字的其他讀法、",
        "長音／促音／濁音的常見誤讀、讀音相近的其他單字，以及相同送假名的其他動詞。",
        "JMdict 對該寫法列出的任何讀音都已排除，所以不會有兩個正確答案。",
      ],
      wrong,
    },
    null,
    1,
  )}\n`,
);
console.log({ words: words.length, written: Object.keys(wrong).length, tooFew: short.length });
if (short.length) console.log(short.join("\n"));
