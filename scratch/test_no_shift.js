const { getConnection } = require('../src/server/db');

// Linear interpolation function
function getInterpolatedReading(data, targetTs) {
	if (!data || data.length === 0) return null;

	// Find the reading exactly at targetTs, or the ones bounding it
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

	// Case 1: Target is between two readings
	if (prev && next) {
		const timeDiff = next.startTimestamp - prev.startTimestamp;
		const valDiff = next.reading - prev.reading;
		const interpolatedValue = prev.reading + valDiff * (targetTs - prev.startTimestamp) / timeDiff;
		return {
			reading: interpolatedValue,
			startTimestamp: targetTs,
			isInterpolated: true
		};
	}

	// Case 2: Target is before the first reading
	if (next && !prev) {
		// If close enough (within 24 hours), fallback to the first reading
		if (next.startTimestamp - targetTs <= 24 * 3600 * 1000) {
			return {
				reading: next.reading,
				startTimestamp: targetTs,
				isFallback: true
			};
		}
	}

	// Case 3: Target is after the last reading
	if (prev && !next) {
		// If close enough (within 24 hours), fallback to the last reading
		if (targetTs - prev.startTimestamp <= 24 * 3600 * 1000) {
			return {
				reading: prev.reading,
				startTimestamp: targetTs,
				isFallback: true
			};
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

async function run() {
	const conn = getConnection();
	try {
		const startDate = '2026-06-01';
		const endDate = '2026-06-04';

		const startTs = new Date(`${startDate}T00:00:00+05:30`).getTime();
		const endTs = new Date(`${endDate}T23:59:59.999+05:30`).getTime();
		const from = new Date(startTs - 24 * 3600 * 1000).toISOString();
		const to = new Date(endTs).toISOString();

		const kwhMData = await conn.any(`
			SELECT start_timestamp, reading 
			FROM readings 
			WHERE meter_id = 363 
			  AND start_timestamp >= $1
			  AND start_timestamp <= $2
			ORDER BY start_timestamp ASC
		`, [from, to]);

		const makeClean = (dRaw) => dRaw
			.filter((dp) => dp.reading > 0)
			.map((dp) => ({
				reading: dp.reading,
				startTimestamp: dp.start_timestamp.valueOf() // NO 5.5h SHIFT!
			}));

		const cleanKwh = makeClean(kwhMData);

		const bucketMap = {};
		TOD_ZONES.forEach(z => (bucketMap[z.name] = { kwh: 0 }));

		const startLocal = new Date(`${startDate}T00:00:00+05:30`);
		const endLocal = new Date(`${endDate}T00:00:00+05:30`);
		let currentDate = new Date(startLocal.getTime());

		while (currentDate.getTime() <= endLocal.getTime()) {
			const year = currentDate.getFullYear();
			const month = String(currentDate.getMonth() + 1).padStart(2, '0');
			const day = String(currentDate.getDate()).padStart(2, '0');

			let prevDate = new Date(currentDate.getTime() - 24 * 3600 * 1000);
			const pYear = prevDate.getFullYear();
			const pMonth = String(prevDate.getMonth() + 1).padStart(2, '0');
			const pDay = String(prevDate.getDate()).padStart(2, '0');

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

			boundaries.forEach(b => {
				const startKwh = getInterpolatedReading(cleanKwh, b.startTs);
				const endKwh = getInterpolatedReading(cleanKwh, b.endTs);
				let diffKwh = 0;
				if (startKwh && endKwh && endKwh.reading >= startKwh.reading) {
					diffKwh = endKwh.reading - startKwh.reading;
					bucketMap[b.bucket].kwh += diffKwh;
				}
			});

			currentDate = new Date(currentDate.getTime() + 24 * 3600 * 1000);
		}

		console.log('\n--- BUCKET MAP TOTALS (NO SHIFT, WITH INTERPOLATION) ---');
		console.log(JSON.stringify(bucketMap, null, 2));

	} catch (e) {
		console.error(e);
	}
	process.exit(0);
}

run();
