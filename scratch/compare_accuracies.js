const { getConnection } = require('../src/server/db');

function getActiveMs(t) {
	const localMs = t + 5.5 * 3600 * 1000;
	const days = Math.floor(localMs / 86400000);
	const tod = localMs % 86400000;
	const ACTIVE_PER_DAY = 16 * 3600 * 1000;

	let activeMs = days * ACTIVE_PER_DAY;
	if (tod < 6 * 3600 * 1000) {
	} else if (tod <= 22 * 3600 * 1000) {
		activeMs += tod - 6 * 3600 * 1000;
	} else {
		activeMs += ACTIVE_PER_DAY;
	}
	return activeMs;
}

function getInterpolatedReading(data, targetTs) {
	if (!data || data.length === 0) return null;

	let prev = null;
	let next = null;

	for (const dp of data) {
		if (dp.startTimestamp === targetTs) {
			return dp;
		}
		if (dp.startTimestamp < targetTs) {
			if (!prev || dp.startTimestamp > prev.startTimestamp) {
				prev = dp;
			}
		}
		if (dp.startTimestamp > targetTs) {
			if (!next || dp.startTimestamp < next.startTimestamp) {
				next = dp;
			}
		}
	}

	if (prev && next) {
		const timeDiff = next.startTimestamp - prev.startTimestamp;
		const valDiff = next.reading - prev.reading;
		
		const activeTimeDiff = getActiveMs(next.startTimestamp) - getActiveMs(prev.startTimestamp);
		let interpolatedValue;
		if (activeTimeDiff > 0) {
			interpolatedValue = prev.reading + valDiff * (getActiveMs(targetTs) - getActiveMs(prev.startTimestamp)) / activeTimeDiff;
		} else {
			interpolatedValue = prev.reading + valDiff * (targetTs - prev.startTimestamp) / timeDiff;
		}

		return {
			reading: interpolatedValue,
			startTimestamp: targetTs,
			isInterpolated: true
		};
	}

	if (next && !prev) {
		if (next.startTimestamp - targetTs <= 3 * 3600 * 1000) {
			return { reading: next.reading, startTimestamp: targetTs };
		}
	}

	if (prev && !next) {
		if (targetTs - prev.startTimestamp <= 3 * 3600 * 1000) {
			return { reading: prev.reading, startTimestamp: targetTs };
		}
	}

	return null;
}

const TOD_ZONES = [
	{ name: 'Night', time: '22:00 - 06:00' },
	{ name: 'Morning', time: '06:00 - 09:00' },
	{ name: 'Peak Early', time: '09:00 - 12:00' },
	{ name: 'Evening', time: '12:00 - 18:00' },
	{ name: 'Peak Late', time: '18:00 - 22:00' }
];

async function calculateForMeter(conn, meterId) {
	// 1. Raw readings (as used for individual days or when accuracy = raw)
	// Query raw readings for June 1-3 (including buffer for interpolation)
	const from = new Date(new Date('2026-06-01T00:00:00+05:30').getTime() - 24 * 3600 * 1000).toISOString();
	const to = new Date('2026-06-03T23:59:59.999+05:30').toISOString();

	const rawRows = await conn.any(`
		SELECT start_timestamp, reading 
		FROM readings 
		WHERE meter_id = $1 
		  AND start_timestamp >= $2
		  AND start_timestamp <= $3
		ORDER BY start_timestamp ASC
	`, [meterId, from, to]);

	const cleanRaw = rawRows
		.filter(dp => Number(dp.reading) > 0)
		.map(dp => ({
			reading: Number(dp.reading),
			startTimestamp: dp.start_timestamp.valueOf()
		}));

	const unitId = meterId === 363 ? 1 : 20;
	// 2. Hourly readings (as used for combined 3 days when accuracy = hourly)
	const hourlyRows = await conn.func('meter_line_readings_unit', [
		[meterId], 
		unitId, 
		from, 
		to, 
		'hourly', 
		1440,
		1440
	]);

	const cleanHourly = hourlyRows
		.filter(dp => Number(dp.reading_rate) > 0)
		.map(dp => ({
			reading: Number(dp.reading_rate),
			startTimestamp: dp.start_timestamp.valueOf()
		}));

	console.log(`\n================ METER ${meterId} ================`);
	
	// Print daily totals for each slot under RAW vs HOURLY
	const days = ['2026-06-01', '2026-06-02', '2026-06-03'];
	for (const day of days) {
		console.log(`\n  --- Date: ${day} ---`);
		const year = day.split('-')[0];
		const month = day.split('-')[1];
		const dateVal = day.split('-')[2];

		const currentDate = new Date(`${day}T00:00:00+05:30`);
		let prevDate = new Date(currentDate.getTime() - 24 * 3600 * 1000);
		const pYear = prevDate.getFullYear();
		const pMonth = String(prevDate.getMonth() + 1).padStart(2, '0');
		const pDay = String(prevDate.getDate()).padStart(2, '0');

		const t22_prev = new Date(`${pYear}-${pMonth}-${pDay}T22:00:00+05:30`).getTime();
		const t06 = new Date(`${year}-${month}-${dateVal}T06:00:00+05:30`).getTime();
		const t09 = new Date(`${year}-${month}-${dateVal}T09:00:00+05:30`).getTime();
		const t12 = new Date(`${year}-${month}-${dateVal}T12:00:00+05:30`).getTime();
		const t18 = new Date(`${year}-${month}-${dateVal}T18:00:00+05:30`).getTime();
		const t22 = new Date(`${year}-${month}-${dateVal}T22:00:00+05:30`).getTime();

		const boundaries = [
			{ bucket: 'Night', startTs: t22_prev, endTs: t06 },
			{ bucket: 'Morning', startTs: t06, endTs: t09 },
			{ bucket: 'Peak Early', startTs: t09, endTs: t12 },
			{ bucket: 'Evening', startTs: t12, endTs: t18 },
			{ bucket: 'Peak Late', startTs: t18, endTs: t22 }
		];

		boundaries.forEach(b => {
			const startRaw = getInterpolatedReading(cleanRaw, b.startTs);
			const endRaw = getInterpolatedReading(cleanRaw, b.endTs);
			const diffRaw = startRaw && endRaw ? (endRaw.reading - startRaw.reading) : 0;

			const startHour = getInterpolatedReading(cleanHourly, b.startTs);
			const endHour = getInterpolatedReading(cleanHourly, b.endTs);
			const diffHour = startHour && endHour ? (endHour.reading - startHour.reading) : 0;

			console.log(`    ${b.bucket.padEnd(12)}: RAW = ${diffRaw.toFixed(2).padStart(6)} | HOURLY = ${diffHour.toFixed(2).padStart(6)}`);
		});
	}
}

async function run() {
	const conn = getConnection();
	try {
		await calculateForMeter(conn, 363);
		await calculateForMeter(conn, 371);
	} catch (e) {
		console.error(e);
	}
	process.exit(0);
}

run();
