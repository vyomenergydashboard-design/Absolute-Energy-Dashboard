const t = 1780651748350; // 2026-06-04T12:09:08.350Z
const localMs = t + 5.5 * 3600 * 1000;
const days = Math.floor(localMs / 86400000);
const tod = localMs % 86400000;

console.log("t ISO:", new Date(t).toISOString());
console.log("localMs ISO (incorrect representation but shows shift):", new Date(localMs).toISOString());
console.log("days since epoch:", days);
console.log("tod (ms):", tod);
console.log("tod (hours):", tod / 3600000);
