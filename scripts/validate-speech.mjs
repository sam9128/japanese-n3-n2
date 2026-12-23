// Dialogue lines must be split per speaker, whichever way the script joins them.
import assert from "node:assert/strict";
import { speechSegments } from "../src/speech.js";

assert.deepEqual(speechSegments("毎日少しずつ。"), [{ text: "毎日少しずつ。", pitch: 1 }]);
assert.deepEqual(speechSegments(""), []);
const spaced = speechSegments("男：行く？ 女：うん。");
assert.deepEqual(spaced.map((s) => s.text), ["行く？", "うん。"]);
assert.notEqual(spaced[0].pitch, spaced[1].pitch);
const lines = speechSegments("会社で話しています。\n女2：はい。\n何をしますか。\n１。休む");
assert.deepEqual(lines.map((s) => s.text), ["会社で話しています。", "はい。", "何をしますか。", "１。休む"]);
assert.equal(lines[2].pitch, 1);
console.log(JSON.stringify({ ok: true }));
