import assert from "node:assert/strict";
import {
  backupProblem,
  mergeSnapshots,
  normalizeSnapshot,
  snapshotsEqual,
} from "../src/syncData.js";
import {
  DRIVE_SYNC_VERSION,
  isDriveEnvelope,
  runDriveSnapshotSync,
} from "../src/syncEngine.js";

const local = normalizeSnapshot({
  cardProgress: [
    { id: "a", rating: "good", updatedAt: "2026-07-03T10:00:00Z" },
  ],
  studyEvents: [{ id: "local-event", occurredAt: "2026-07-03T10:00:00Z" }],
  settings: [
    { id: "tts", value: { rate: 0.85, updatedAt: "2026-07-03T10:00:00Z" } },
  ],
});
const mobile = normalizeSnapshot({
  cardProgress: [
    { id: "a", rating: "hard", updatedAt: "2026-07-03T09:00:00Z" },
    { id: "b", rating: "easy", updatedAt: "2026-07-03T09:00:00Z" },
  ],
  studyEvents: [{ id: "mobile-event", occurredAt: "2026-07-03T09:00:00Z" }],
  settings: [
    { id: "tts", value: { rate: 1, updatedAt: "2026-07-03T11:00:00Z" } },
  ],
});
const merged = mergeSnapshots(local, mobile);

assert.equal(merged.cardProgress.length, 2, "不同裝置的卡片進度必須保留");
assert.equal(
  merged.cardProgress.find((item) => item.id === "a").rating,
  "good",
  "同一卡片採用較新的操作",
);
assert.equal(merged.studyEvents.length, 2, "兩台裝置的學習事件不得遺失");
assert.equal(
  merged.settings.find((item) => item.id === "tts").value.rate,
  1,
  "巢狀設定採用較新的時間戳",
);
assert.equal(
  snapshotsEqual(merged, normalizeSnapshot(merged)),
  true,
  "正規化後內容應穩定",
);

function envelope(deviceId, snapshot, updatedAt) {
  return { syncVersion: DRIVE_SYNC_VERSION, deviceId, updatedAt, snapshot };
}

function fakeDrive(initialFiles) {
  let sequence = initialFiles.length + 1;
  const files = initialFiles.map((file) => structuredClone(file));
  let uploads = 0;
  let deletes = 0;
  return {
    adapter: {
      async listSnapshots() {
        return files.map(({ envelope: _ignored, ...file }) =>
          structuredClone(file),
        );
      },
      async downloadSnapshot(file) {
        const found = files.find((item) => item.id === file.id);
        if (found?.corrupted) throw new Error("Malformed JSON");
        return structuredClone(found?.envelope);
      },
      async deleteSnapshots(targets) {
        for (const target of targets) {
          const index = files.findIndex((item) => item.id === target.id);
          if (index >= 0) files.splice(index, 1);
        }
        deletes += targets.length;
      },
      async upsertDeviceSnapshot({ deviceId, existingFile, envelope: next }) {
        uploads += 1;
        const found = files.find((item) => item.id === existingFile?.id);
        if (found) {
          found.envelope = structuredClone(next);
          found.modifiedTime = next.updatedAt;
          return;
        }
        files.push({
          id: `file-${sequence++}`,
          name: `nihongo-stairs-sync-${deviceId}.json`,
          modifiedTime: next.updatedAt,
          envelope: structuredClone(next),
        });
      },
    },
    state: () => ({ files, uploads, deletes }),
  };
}

const drive = fakeDrive([
  {
    id: "mobile-file",
    name: "nihongo-stairs-sync-mobile.json",
    modifiedTime: "2026-07-03T09:00:00Z",
    envelope: envelope("mobile", mobile, "2026-07-03T09:00:00Z"),
  },
  {
    id: "old-desktop-file",
    name: "nihongo-stairs-sync-desktop.json",
    modifiedTime: "2026-07-02T09:00:00Z",
    envelope: envelope("desktop", {}, "2026-07-02T09:00:00Z"),
  },
  {
    id: "new-desktop-file",
    name: "nihongo-stairs-sync-desktop.json",
    modifiedTime: "2026-07-03T08:00:00Z",
    envelope: envelope("desktop", local, "2026-07-03T08:00:00Z"),
  },
  {
    id: "corrupted-file",
    name: "nihongo-stairs-sync-corrupted.json",
    modifiedTime: "2026-07-03T08:30:00Z",
    corrupted: true,
  },
]);
// A device whose records can change while a sync is running, as db.js keeps them.
function fakeDevice(records) {
  const device = {
    records,
    loadLocal: async () => device.records,
    async updateLocal(update) {
      const snapshot = update(device.records);
      const changed = !snapshotsEqual(device.records, snapshot);
      device.records = snapshot;
      return { snapshot, changed };
    },
  };
  return device;
}
const desktop = fakeDevice(local);
const result = await runDriveSnapshotSync({
  adapter: drive.adapter,
  deviceId: "desktop",
  ...desktop,
});
const applied = desktop.records;
assert.equal(result.localChanged, true, "Google Drive 新資料應套用到本機");
assert.equal(applied.studyEvents.length, 2, "手機與電腦事件都必須保留");
assert.equal(drive.state().uploads, 1, "本裝置快照過期時應更新一次");
assert.equal(drive.state().deletes, 1, "同裝置重複舊檔應清除");
assert.equal(
  drive.state().files.find((file) => file.id === "new-desktop-file").envelope
    .snapshot.studyEvents.length,
  2,
  "更新後的本裝置檔案應包含合併結果",
);

const forceDrive = fakeDrive([
  {
    id: "mobile-file",
    name: "nihongo-stairs-sync-mobile.json",
    modifiedTime: "2026-07-03T09:00:00Z",
    envelope: envelope("mobile", mobile, "2026-07-03T09:00:00Z"),
  },
]);
await runDriveSnapshotSync({
  adapter: forceDrive.adapter,
  deviceId: "desktop",
  ...fakeDevice(local),
  force: true,
});
assert.equal(forceDrive.state().deletes, 1, "強制還原應刪除舊裝置快照");
assert.equal(forceDrive.state().files.length, 1, "強制還原後只保留新快照");
assert.equal(
  forceDrive.state().files[0].envelope.snapshot.studyEvents.length,
  1,
  "強制還原不得重新混入舊雲端事件",
);

// ------------------------------------------------- answers given during a sync
// Downloading takes seconds. The merge used to be written over whatever had been
// answered in the meantime, and those answers were gone.
const busy = fakeDevice(local);
const slowDrive = fakeDrive([
  {
    id: "mobile-file",
    name: "nihongo-stairs-sync-mobile.json",
    modifiedTime: "2026-07-03T09:00:00Z",
    envelope: envelope("mobile", mobile, "2026-07-03T09:00:00Z"),
  },
]);
const { downloadSnapshot } = slowDrive.adapter;
slowDrive.adapter.downloadSnapshot = async (file) => {
  const answered = { id: "answered-meanwhile", occurredAt: "2026-07-03T12:00:00Z" };
  busy.records = {
    ...busy.records,
    studyEvents: [...busy.records.studyEvents, answered],
  };
  return downloadSnapshot(file);
};
await runDriveSnapshotSync({
  adapter: slowDrive.adapter,
  deviceId: "desktop",
  ...busy,
});
assert.deepEqual(
  busy.records.studyEvents.map((item) => item.id),
  ["answered-meanwhile", "local-event", "mobile-event"],
  "同步期間作答的紀錄不得被雲端資料蓋掉",
);
assert.equal(
  slowDrive.state().files.find((file) => file.envelope.deviceId === "desktop")
    .envelope.snapshot.studyEvents.length,
  3,
  "同步期間的作答也要一起上傳",
);

// A restore that cannot upload must leave the old cloud copies where they are.
const brokenDrive = fakeDrive([
  {
    id: "mobile-file",
    name: "nihongo-stairs-sync-mobile.json",
    modifiedTime: "2026-07-03T09:00:00Z",
    envelope: envelope("mobile", mobile, "2026-07-03T09:00:00Z"),
  },
]);
brokenDrive.adapter.upsertDeviceSnapshot = async () => {
  throw new Error("offline");
};
await assert.rejects(
  runDriveSnapshotSync({
    adapter: brokenDrive.adapter,
    deviceId: "desktop",
    ...fakeDevice(local),
    force: true,
  }),
);
assert.equal(brokenDrive.state().files.length, 1, "上傳失敗時不得先刪掉雲端舊檔");

// ------------------------------------------- 分科練習 answers from two devices
const session = (updatedAt, view, media) => ({
  settings: [{ id: "ui-session", value: { view, pages: { media }, updatedAt } }],
});
const phone = session("2026-12-26T10:00:00Z", "media", {
  practiceAnswers: { q1: 0, q2: 1 },
  answers: { r1: 2 },
  summaries: { a: "手機寫的摘要" },
});
const laptop = session("2026-12-26T11:00:00Z", "mock", {
  practiceAnswers: { q2: 3, q3: 2 },
  summaries: { a: "電腦寫的摘要" },
});
for (const [name, both] of [
  ["手機端", mergeSnapshots(phone, laptop)],
  ["電腦端", mergeSnapshots(laptop, phone)],
]) {
  const { view, pages } = both.settings[0].value;
  assert.equal(view, "mock", `${name}應停在較新的頁面`);
  assert.deepEqual(pages.media.practiceAnswers, { q1: 0, q2: 3, q3: 2 }, `${name}兩台的作答都要保留`);
  assert.deepEqual(pages.media.answers, { r1: 2 }, `${name}閱讀聽力作答要保留`);
  assert.deepEqual(pages.media.summaries, { a: "電腦寫的摘要" }, `${name}同一篇摘要採用較新的`);
}
const settled = mergeSnapshots(laptop, phone);
assert.equal(
  mergeSnapshots(settled, phone).settings[0],
  settled.settings[0],
  "已合併過的紀錄不得每次同步都再寫一次",
);

// ------------------------------------------------------------- backup files
const backup = { backupVersion: 2, createdAt: "2026-07-03T10:00:00Z", ...local };
assert.equal(backupProblem(backup), "", "完整的備份可以還原");
assert.equal(
  backupProblem({ ...backup, drillResults: undefined }),
  "",
  "錯題複習推出前的舊備份仍可還原",
);
for (const [name, broken] of [
  ["不是備份檔", null],
  ["版本不符", { ...backup, backupVersion: 1 }],
  ["空的檔案", { backupVersion: 2 }],
  ["格式不對", { ...backup, settings: {} }],
  ["中間有一筆沒有 id", { ...backup, studyEvents: [...local.studyEvents, { rating: "good" }] }],
])
  assert.ok(backupProblem(broken), `${name}時必須在覆蓋前擋下`);

assert.equal(isDriveEnvelope(null), false);
assert.equal(isDriveEnvelope({ syncVersion: 99 }), false);
assert.equal(
  isDriveEnvelope(envelope("desktop", local, "2026-07-03T10:00:00Z")),
  true,
);

console.log(
  "Google Drive snapshot merge, duplicate cleanup, malformed file, and restore validation passed.",
);
