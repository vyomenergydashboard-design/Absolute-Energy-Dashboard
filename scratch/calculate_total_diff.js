const { getConnection } = require('../src/server/db');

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
		const interpolatedValue = prev.reading + valDiff * (targetTs - prev.startTimestamp) / timeDiff;
		return {
			reading: interpolatedValue,
			startTimestamp: targetTs,
			isInterpolated: true
		};
	}

	if (next && !prev) {
		if (next.startTimestamp - targetTs <= 24 * 3600 * 1000) {
			return { reading: next.reading, startTimestamp: targetTs };
		}
	}

	if (prev && !next) {
		if (targetTs - prev.startTimestamp <= 24 * 3600 * 1000) {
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

		const cleanKwh = kwhMData
			.filter((dp) => dp.reading > 0)
			.map((dp) => ({
				reading: dp.reading,
				startTimestamp: dp.start_timestamp.valueOf()
			}));

		// 1. Calculate start and end readings for the entire range (June 1st 00:00 to June 5th 00:00)
		const rangeStartTs = new Date(`2026-06-01T00:00:00+05:30`).getTime();
		const rangeEndTs = new Date(`2026-06-05T00:00:00+05:30`).getTime();

		const startVal = getInterpolatedReading(cleanKwh, rangeStartTs);
		const endVal = getInterpolatedReading(cleanKwh, rangeEndTs);

		console.log(`Range Start (June 1st 00:00):`, startVal);
		console.log(`Range End (June 5th 00:00):`, endVal);
		const totalDiff = (endVal ? endVal.reading : 0) - (startVal ? startVal.reading : 0);
		console.log(`Total Difference (End - Start): ${totalDiff}`);

		// 2. Sum the TOD buckets
		const bucketMap = {};
		TOD_ZONES.forEach(z => (bucketMap[z.name] = { kwh: 0 }));

		const startLocal = new Date(`${startDate}T00:00:00+05:30`);
		const endLocal = new Date(`${endDate}T00:00:00+05:30`);
		let currentDate = new Date(startLocal.getTime());

		const formatter = new Intl.DateTimeFormat('en-US', {
			timeZone: 'Asia/Kolkata',
			year: 'numeric',
			month: '2-digit',
			day: '2-digit'
		});

		while (currentDate.getTime() <= endLocal.getTime()) {
			const parts = formatter.formatToParts(currentDate);
			const year = parts.find(p => p.type === 'year').value;
			const month = parts.find(p => p.type === 'month').value;
			const day = parts.find(p => p.type === 'day').value;

			let prevDate = new Date(currentDate.getTime() - 24 * 3600 * 1000);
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

			boundaries.forEach(b => {
				const startKwh = getInterpolatedReading(cleanKwh, b.startTs);
				const endKwh = getInterpolatedReading(cleanKwh, b.endTs);
				if (startKwh && endKwh && endKwh.reading >= startKwh.reading) {
					bucketMap[b.bucket].kwh += endKwh.reading - startKwh.reading;
				}
			});

			currentDate = new Date(currentDate.getTime() + 24 * 3600 * 1000);
		}

		console.log('\n--- BUCKET MAP TOTALS ---');
		console.log(JSON.stringify(bucketMap, null, 2));

		const sumBuckets = Object.values(bucketMap).reduce((sum, b) => sum + b.kwh, 0);
		console.log(`Sum of all buckets: ${sumBuckets}`);

	} catch (e) {
		console.error(e);
	}
	process.exit(0);
}

run();
