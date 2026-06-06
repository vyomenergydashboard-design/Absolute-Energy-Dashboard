/**
 * verify_june4_tod.js
 * Verifies the 3-hour fallback window works correctly on June 4 data.
 * June 4 data starts at ~12:48 IST, so:
 *   Night (22:00 prev → 06:00) = 0 (no data near either boundary)
 *   Morning (06:00 → 09:00)    = 0 (no data near either boundary)
 *   PeakEarly (09:00 → 12:00)  = 0 (no data near either boundary — nearest reading is 12:48, >3h from 12:00 end)
 *   Evening (12:00 → 18:00)    = non-zero (data exists, first at 12:48)
 *   PeakLate (18:00 → 22:00)   = non-zero
 */
const { getConnection } = require('../src/server/db');

const FALLBACK_MS = 3 * 3600 * 1000;

function getInterp(data, targetTs) {
	let prev = null, next = null;
	for (const dp of data) {
		if (dp.startTimestamp === targetTs) return { reading: dp.reading, exact: true };
		if (dp.startTimestamp < targetTs && (!prev || dp.startTimestamp > prev.startTimestamp)) prev = dp;
		if (dp.startTimestamp > targetTs && (!next || dp.startTimestamp < next.startTimestamp)) next = dp;
	}
	if (prev && next) {
		const v = prev.reading + (next.reading - prev.reading) * (targetTs - prev.startTimestamp) / (next.startTimestamp - prev.startTimestamp);
		return { reading: v, interpolated: true };
	}
	if (next && !prev && (next.startTimestamp - targetTs <= FALLBACK_MS)) return { reading: next.reading, fallback: true };
	if (prev && !next && (targetTs - prev.startTimestamp <= FALLBACK_MS)) return { reading: prev.reading, fallback: true };
	return null;
}

async function run() {
	const conn = getConnection();
	const from = '2026-06-03T18:00:00Z';   // 2026-06-03 23:30 IST (safe before 22:00 of June 3)
	const to   = '2026-06-04T18:29:59Z';   // 2026-06-04 23:59:59 IST

	const rows = await conn.any(
		'SELECT start_timestamp, reading FROM readings WHERE meter_id=$1 AND start_timestamp >= $2 AND start_timestamp <= $3 AND reading > 0 ORDER BY start_timestamp ASC',
		[371, from, to]
	);

	const data = rows.map(r => ({
		startTimestamp: r.start_timestamp.valueOf(),
		reading: Number(r.reading)
	}));

	console.log(`Total KVAH readings loaded: ${data.length}`);
	if (data.length > 0) {
		console.log(`First: ${new Date(data[0].startTimestamp).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })} = ${data[0].reading}`);
		console.log(`Last:  ${new Date(data[data.length-1].startTimestamp).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })} = ${data[data.length-1].reading}`);
	}

	const slots = [
		{ name: 'Night',     start: new Date('2026-06-03T22:00:00+05:30').getTime(), end: new Date('2026-06-04T06:00:00+05:30').getTime() },
		{ name: 'Morning',   start: new Date('2026-06-04T06:00:00+05:30').getTime(), end: new Date('2026-06-04T09:00:00+05:30').getTime() },
		{ name: 'PeakEarly', start: new Date('2026-06-04T09:00:00+05:30').getTime(), end: new Date('2026-06-04T12:00:00+05:30').getTime() },
		{ name: 'Evening',   start: new Date('2026-06-04T12:00:00+05:30').getTime(), end: new Date('2026-06-04T18:00:00+05:30').getTime() },
		{ name: 'PeakLate',  start: new Date('2026-06-04T18:00:00+05:30').getTime(), end: new Date('2026-06-04T22:00:00+05:30').getTime() },
	];

	console.log('\n--- June 4 Slot Results ---');
	for (const s of slots) {
		const sv = getInterp(data, s.start);
		const ev = getInterp(data, s.end);
		const diff = (sv && ev && ev.reading >= sv.reading) ? (ev.reading - sv.reading) : 0;
		const svStr = sv ? `${sv.reading.toFixed(2)} (${sv.interpolated ? 'interp' : sv.fallback ? 'fallback' : 'exact'})` : 'null';
		const evStr = ev ? `${ev.reading.toFixed(2)} (${ev.interpolated ? 'interp' : ev.fallback ? 'fallback' : 'exact'})` : 'null';
		console.log(`  ${s.name}: ${diff.toFixed(2)} kVAh | start=${svStr} | end=${evStr}`);
	}
	process.exit(0);
}

run().catch(e => { console.error(e); process.exit(1); });
