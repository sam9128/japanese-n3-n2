export const SNAPSHOT_STORES = [
  "cardProgress",
  "studyEvents",
  "assessmentResults",
  "drillResults",
  "reports",
  "settings",
];

function timestamp(record) {
  const value =
    record?.updatedAt ||
    record?.occurredAt ||
    record?.completedAt ||
    record?.value?.updatedAt;
  const time = Date.parse(value || "");
  return Number.isFinite(time) ? time : 0;
}

// 分科練習 keeps its answers and 摘要 in the UI session, which is one record for the whole
// app: taking the newer session whole dropped what had been answered on the other device.
const KEPT_BY_QUESTION = ["answers", "practiceAnswers", "summaries", "times"];

function withPracticeOf(session, other) {
  const mine = session.value?.pages?.media || {};
  const theirs = other.value?.pages?.media || {};
  const missing = KEPT_BY_QUESTION.filter((key) =>
    Object.keys(theirs[key] || {}).some((id) => !(id in (mine[key] || {}))),
  );
  if (!missing.length) return session; // the same object, so nothing is written back
  const media = { ...mine };
  for (const key of missing) media[key] = { ...theirs[key], ...mine[key] };
  return {
    ...session,
    value: { ...session.value, pages: { ...session.value?.pages, media } },
  };
}

function mergeStore(localRecords = [], cloudRecords = []) {
  const merged = new Map();
  for (const record of cloudRecords)
    if (record?.id) merged.set(record.id, record);
  for (const record of localRecords) {
    if (!record?.id) continue;
    const cloudRecord = merged.get(record.id);
    const keepLocal = !cloudRecord || timestamp(record) >= timestamp(cloudRecord);
    const [newer, older] = keepLocal ? [record, cloudRecord] : [cloudRecord, record];
    merged.set(
      record.id,
      record.id === "ui-session" && older ? withPracticeOf(newer, older) : newer,
    );
  }
  return [...merged.values()].sort((a, b) =>
    String(a.id).localeCompare(String(b.id)),
  );
}

export function normalizeSnapshot(snapshot = {}) {
  return Object.fromEntries(
    SNAPSHOT_STORES.map((store) => [
      store,
      [...(Array.isArray(snapshot[store]) ? snapshot[store] : [])].sort(
        (a, b) => String(a.id).localeCompare(String(b.id)),
      ),
    ]),
  );
}

export function mergeSnapshots(localSnapshot, cloudSnapshot) {
  return Object.fromEntries(
    SNAPSHOT_STORES.map((store) => [
      store,
      mergeStore(localSnapshot?.[store], cloudSnapshot?.[store]),
    ]),
  );
}

/** Why a backup file cannot be restored, or "" when it can. */
export function backupProblem(json) {
  if (json?.backupVersion !== 2) return "備份版本不符";
  if (!Array.isArray(json.cardProgress) || !Array.isArray(json.studyEvents))
    return "檔案裡沒有學習紀錄";
  for (const store of SNAPSHOT_STORES) {
    const records = json[store] ?? []; // drillResults is newer than the format
    if (!Array.isArray(records)) return `${store} 的格式不對`;
    const bad = records.findIndex((record) => !record?.id);
    if (bad >= 0) return `${store} 第 ${bad + 1} 筆資料損壞`;
  }
  return "";
}

export function snapshotsEqual(left, right) {
  return (
    JSON.stringify(normalizeSnapshot(left)) ===
    JSON.stringify(normalizeSnapshot(right))
  );
}
