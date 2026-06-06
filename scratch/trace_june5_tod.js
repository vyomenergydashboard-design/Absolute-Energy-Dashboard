const { getConnection } = require('../src/server/db');

const FALLBACK_MS = 3 * 3600 * 1000;
const MAX_GAP_MS  = 3 * 3600 * 1000;

function getInterp(data, targetTs) {
	let prev = null, next = null;
	for (const dp of data) {
		if (dp.startTimestamp === targetTs) return { reading: dp.reading, exact: true };
		if (dp.startTimestamp < targetTs && (!prev || dp.startTimestamp > prev.startTimestamp)) prev = dp;
		if (dp.startTimestamp > targetTs && (!next || dp.startTimestamp < next.startTimestamp)) next = dp;
	}

	// Case 1: bracketed — but skip if gap is too large (meter was offline)
	if (prev && next) {
		const gap = next.startTimestamp - prev.startTimestamp;
		if (gap > MAX_GAP_MS) {
			// Gap too large, fall through to case 2/3
		} else {
			const v = prev.reading + (next.reading - prev.reading) * (targetTs - prev.startTimestamp) / gap;
			return { reading: v, interpolated: true };
		}
	}

	// Case 2: only future reading exists
	if (next && !prev && (next.startTimestamp - targetTs <= FALLBACK_MS)) return { reading: next.reading, fallback: true };
	// Also Case 2 variant: prev exists but gap was too large, use next fallback
	if (next && prev && (next.startTimestamp - prev.startTimestamp > MAX_GAP_MS) && (next.startTimestamp - targetTs <= FALLBACK_MS)) return { reading: next.reading, fallback: true };

	// Case 3: only past reading exists
	if (prev && !next && (targetTs - prev.startTimestamp <= FALLBACK_MS)) return { reading: prev.reading, fallback: true };
	// Also Case 3 variant: next exists but gap was too large, use prev fallback
	if (prev && next && (next.startTimestamp - prev.startTimestamp > MAX_GAP_MS) && (targetTs - prev.startTimestamp <= FALLBACK_MS)) return { reading: prev.reading, fallback: true };

	return null;
}

async function run() {
	const conn = getConnection();
	// Fetch from 1 day before June 5 to capture context
	const rows = await conn.any(
		'SELECT start_timestamp, reading FROM readings WHERE meter_id=$1 AND start_timestamp >= $2 AND start_timestamp <= $3 AND reading > 0 ORDER BY start_timestamp ASC',
		[371, '2026-06-04T00:00:00Z', '2026-06-05T18:30:00Z']
	);
	const data = rows.map(r => ({ startTimestamp: r.start_timestamp.valueOf(), reading: Number(r.reading) }));
	console.log(`Loaded ${data.length} readings`);

	const slots = [
		{ name: 'Night',     start: new Date('2026-06-04T22:00:00+05:30').getTime(), end: new Date('2026-06-05T06:00:00+05:30').getTime() },
		{ name: 'Morning',   start: new Date('2026-06-05T06:00:00+05:30').getTime(), end: new Date('2026-06-05T09:00:00+05:30').getTime() },
		{ name: 'PeakEarly', start: new Date('2026-06-05T09:00:00+05:30').getTime(), end: new Date('2026-06-05T12:00:00+05:30').getTime() },
		{ name: 'Evening',   start: new Date('2026-06-05T12:00:00+05:30').getTime(), end: new Date('2026-06-05T18:00:00+05:30').getTime() },
		{ name: 'PeakLate',  start: new Date('2026-06-05T18:00:00+05:30').getTime(), end: new Date('2026-06-05T22:00:00+05:30').getTime() },
	];

	for (const s of slots) {
		const sv = getInterp(data, s.start);
		const ev = getInterp(data, s.end);
		const diff = (sv && ev && ev.reading >= sv.reading) ? (ev.reading - sv.reading) : 0;
		const svStr = sv ? `${sv.reading.toFixed(2)} (${sv.interpolated?'interp':sv.fallback?'fallback':'exact'})` : 'null';
		const evStr = ev ? `${ev.reading.toFixed(2)} (${ev.interpolated?'interp':ev.fallback?'fallback':'exact'})` : 'null';
		console.log(`  ${s.name}: ${diff.toFixed(2)} | start=${svStr} | end=${evStr}`);
	}
	process.exit(0);
}
run().catch(e => { console.error(e.message); process.exit(1); });
