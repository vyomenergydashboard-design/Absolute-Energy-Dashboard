/**
 * verify_july_tod.js
 * Validates the TOD calculation against manually verified July 1–3 readings.
 * Expected (user-verified):
 *   July 1: Night=0, Morning=0, PeakEarly=17.47, Evening=80.99, PeakLate=0
 *   July 2: Night=0, Morning=0, PeakEarly=9.7,   Evening=75.5,  PeakLate=0
 *   July 3: Night=0, Morning=14.14, PeakEarly=32.4, Evening=77.7, PeakLate=0
 */
const { getConnection } = require('../src/server/db');

// 3-hour fallback window (matching the corrected production logic)
const FALLBACK_WINDOW_MS = 3 * 3600 * 1000;

function getInterpolatedReading(data, targetTs) {
	if (!data || data.length === 0) return null;

	let prev = null;
	let next = null;

	for (const dp of data) {
		if (dp.startTimestamp === targetTs) return dp;
		if (dp.startTimestamp < targetTs) {
			if (!prev || dp.startTimestamp > prev.startTimestamp) prev = dp;
		}
		if (dp.startTimestamp > targetTs) {
			if (!next || dp.startTimestamp < next.startTimestamp) next = dp;
		}
	}

	// Case 1: bracketed — interpolate
	if (prev && next) {
		const timeDiff = next.startTimestamp - prev.startTimestamp;
		const valDiff = next.reading - prev.reading;
		const interpolatedValue = prev.reading + valDiff * (targetTs - prev.startTimestamp) / timeDiff;
		return { reading: interpolatedValue, startTimestamp: targetTs, isInterpolated: true };
	}

	// Case 2: only future reading exists — fallback within 3h only
	if (next && !prev) {
		if (next.startTimestamp - targetTs <= FALLBACK_WINDOW_MS) {
			return { reading: next.reading, startTimestamp: targetTs, isFallback: true };
		}
	}

	// Case 3: only past reading exists — fallback within 3h only
	if (prev && !next) {
		if (targetTs - prev.startTimestamp <= FALLBACK_WINDOW_MS) {
			return { reading: prev.reading, startTimestamp: targetTs, isFallback: true };
		}
	}

	return null;
}

const EXPECTED = {
	'2026-07-01': { Night: 0, Morning: 0, 'Peak Early': 17.47, Evening: 80.99, 'Peak Late': 0 },
	'2026-07-02': { Night: 0, Morning: 0, 'Peak Early': 9.7,   Evening: 75.5,  'Peak Late': 0 },
	'2026-07-03': { Night: 0, Morning: 14.14, 'Peak Early': 32.4, Evening: 77.7, 'Peak Late': 0 }
};

async function run() {
	const conn = getConnection();
	try {
		const startDate = '2026-07-01';
		const endDate = '2026-07-03';

		const startTs = new Date(`${startDate}T00:00:00+05:30`).getTime();
		const from = new Date(startTs - 24 * 3600 * 1000).toISOString();
		const to = new Date(`${endDate}T23:59:59.999+05:30`).toISOString();

		// Fetch KVAH readings (Meter 371)
		const kvahData = await conn.any(`
			SELECT start_timestamp, reading 
			FROM readings 
			WHERE meter_id = 371 
			  AND start_timestamp >= $1
			  AND start_timestamp <= $2
			ORDER BY start_timestamp ASC
		`, [from, to]);

		const cleanKvah = kvahData
			.filter(dp => dp.reading > 0)
			.map(dp => ({
				reading: Number(dp.reading),
				startTimestamp: dp.start_timestamp.valueOf()
			}));

		console.log(`\nLoaded ${cleanKvah.length} KVAH readings`);

		const formatter = new Intl.DateTimeFormat('en-US', {
			timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit'
		});

		let allPass = true;
		const dates = ['2026-07-01', '2026-07-02', '2026-07-03'];

		for (const dateStr of dates) {
			const currentDate = new Date(`${dateStr}T00:00:00+05:30`);
			const parts = formatter.formatToParts(currentDate);
			const year = parts.find(p => p.type === 'year').value;
			const month = parts.find(p => p.type === 'month').value;
			const day = parts.find(p => p.type === 'day').value;

			const prevDate = new Date(currentDate.getTime() - 24 * 3600 * 1000);
			const pParts = formatter.formatToParts(prevDate);
			const pYear = pParts.find(p => p.type === 'year').value;
			const pMonth = pParts.find(p => p.type === 'month').value;
			const pDay = pParts.find(p => p.type === 'day').value;

			const t22_prev = new Date(`${pYear}-${pMonth}-${pDay}T22:00:00+05:30`).getTime();
			const t06 = new Date(`${year}-${month}-${day}T06:00:00+05:30`).getTime();
			const t09 = new Date(`${year}-${month}-${day}T09:00:00+05:30`).getTime();
			const t12 = new Date(`${year}-${month}-${day}T12:00:00+05:30`).getTime();
			const t18 = new Date(`${year}-${month}-${day}T18:00:00+05:30`).getTime();
			const t22 = new Date(`${year}-${month}-${day}T22:00:00+05:30`).getTime();

			const boundaries = [
				{ bucket: 'Night', startTs: t22_prev, endTs: t06 },
				{ bucket: 'Morning', startTs: t06, endTs: t09 },
				{ bucket: 'Peak Early', startTs: t09, endTs: t12 },
				{ bucket: 'Evening', startTs: t12, endTs: t18 },
				{ bucket: 'Peak Late', startTs: t18, endTs: t22 }
			];

			console.log(`\n======== ${dateStr} ========`);
			const expected = EXPECTED[dateStr];

			for (const b of boundaries) {
				const startVal = getInterpolatedReading(cleanKvah, b.startTs);
				const endVal = getInterpolatedReading(cleanKvah, b.endTs);

				let diff = 0;
				if (startVal && endVal && endVal.reading >= startVal.reading) {
					diff = endVal.reading - startVal.reading;
				}
				diff = Math.round(diff * 100) / 100;

				const exp = expected[b.bucket];
				const tolerance = 0.5; // Allow ±0.5 units tolerance
				const pass = Math.abs(diff - exp) <= tolerance;
				if (!pass) allPass = false;

				const slotStart = new Date(b.startTs).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit' });
				const slotEnd = new Date(b.endTs).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit' });
				console.log(`  ${pass ? '✅' : '❌'} ${b.bucket} (${slotStart}–${slotEnd}): got=${diff.toFixed(2)}, expected≈${exp}`);
				if (!pass) {
					if (startVal) console.log(`       startVal: ${startVal.reading.toFixed(4)} (${startVal.isInterpolated ? 'interpolated' : startVal.isFallback ? 'fallback' : 'exact'})`);
					else console.log(`       startVal: null`);
					if (endVal) console.log(`       endVal:   ${endVal.reading.toFixed(4)} (${endVal.isInterpolated ? 'interpolated' : endVal.isFallback ? 'fallback' : 'exact'})`);
					else console.log(`       endVal:   null`);
				}
			}
		}

		console.log(`\n${ allPass ? '✅ ALL CHECKS PASSED' : '❌ SOME CHECKS FAILED'}`);

	} catch (e) {
		console.error(e);
	}
	process.exit(0);
}

run();
