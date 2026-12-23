export function getJapaneseVoices() {
  if (!("speechSynthesis" in window)) return [];
  return window.speechSynthesis.getVoices().filter((voice) => voice.lang.toLowerCase().startsWith("ja"));
}

// One browser voice reads every part, so 男／女 are told apart by pitch, and the
// labels themselves are not read out — on the real recording nobody says「男」.
const SPEAKER_PITCH = { 男: 0.75, 女: 1.25, 男2: 0.55, 女2: 1.5 };

export function speechSegments(text) {
  return String(text || "")
    .split(/\n|(?=[男女]2?：)/)
    .map((part) => {
      const [, speaker, line] = part.trim().match(/^(?:([男女]2?)：)?([\s\S]*)$/);
      return { text: line.trim(), pitch: SPEAKER_PITCH[speaker] || 1 };
    })
    .filter((segment) => segment.text);
}

// Chrome drops the end event of an utterance nothing refers to any more.
let lastUtterance = null;

export function speakJapanese(text, { rate = 0.85, voiceURI = "" } = {}, onEnd) {
  if (!("speechSynthesis" in window)) return false;
  window.speechSynthesis.cancel();
  const voice = getJapaneseVoices().find((item) => item.voiceURI === voiceURI) || getJapaneseVoices()[0];
  const segments = speechSegments(text);
  segments.forEach((segment, index) => {
    const utterance = new SpeechSynthesisUtterance(segment.text);
    utterance.lang = "ja-JP";
    utterance.rate = rate;
    utterance.pitch = segment.pitch;
    if (voice) utterance.voice = voice;
    if (onEnd && index === segments.length - 1) {
      utterance.onend = onEnd;
      lastUtterance = utterance;
    }
    window.speechSynthesis.speak(utterance);
  });
  return true;
}

export function stopSpeech() {
  if ("speechSynthesis" in window) window.speechSynthesis.cancel();
}

/**
 * Questions back to back, with a pause to answer after each. Returns a stop function.
 * `speak` is a parameter only so the order can be checked without a browser.
 */
export function playQuestions(texts, settings, { onQuestion, onDone, gapMs = 10000, speak = speakJapanese }) {
  let stopped = false;
  let timer = null;
  const play = (index) => {
    if (stopped) return;
    if (index >= texts.length) return onDone();
    onQuestion(index);
    const started = speak(texts[index], settings, () => {
      if (!stopped) timer = setTimeout(() => play(index + 1), gapMs);
    });
    if (!started) onDone();
  };
  play(0);
  return () => {
    stopped = true;
    clearTimeout(timer);
    stopSpeech();
  };
}
