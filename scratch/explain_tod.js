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
			isInterpolated: true,
			prev,
			next
		};
	}

	if (next && !prev) {
		if (next.startTimestamp - targetTs <= 24 * 3600 * 1000) {
			return { reading: next.reading, startTimestamp: targetTs, isFallback: true, next };
		}
	}

	if (prev && !next) {
		if (targetTs - prev.startTimestamp <= 24 * 3600 * 1000) {
			return { reading: prev.reading, startTimestamp: targetTs, isFallback: true, prev };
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

		const startLocal = new Date(`${startDate}T00:00:00+05:30`);
		const endLocal = new Date(`${endDate}T00:00:00+05:30`);
		let currentDate = new Date(startLocal.getTime());

		const formatter = new Intl.DateTimeFormat('en-US', {
			timeZone: 'Asia/Kolkata',
			year: 'numeric',
			month: '2-digit',
			day: '2-digit'
		});

		console.log(`\n================ STEP-BY-STEP CALCULATION FOR METER 363 (June 1-4) ================`);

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

			console.log(`\nBilling Day: ${year}-${month}-${day}`);
			console.log(`-----------------------------------`);
			console.log(`Night slot range: ${new Date(t22_prev).toISOString()} to ${new Date(t06).toISOString()}`);
			console.log(`                  Local: ${pYear}-${pMonth}-${pDay} 22:00 to ${year}-${month}-${day} 06:00`);

			const startKwh = getInterpolatedReading(cleanKwh, t22_prev);
			const endKwh = getInterpolatedReading(cleanKwh, t06);

			if (startKwh && endKwh) {
				console.log(`Start boundary reading (at 22:00): ${startKwh.reading.toFixed(3)}`);
				if (startKwh.isInterpolated) {
					console.log(`  -> Interpolated between:`);
					console.log(`     Prev Reading: ${startKwh.prev.reading} at ${new Date(startKwh.prev.startTimestamp).toISOString()} (Local: ${new Date(startKwh.prev.startTimestamp).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })})`);
					console.log(`     Next Reading: ${startKwh.next.reading} at ${new Date(startKwh.next.startTimestamp).toISOString()} (Local: ${new Date(startKwh.next.startTimestamp).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })})`);
				} else {
					console.log(`  -> Exact / Fallback value used`);
				}

				console.log(`End boundary reading (at 06:00): ${endKwh.reading.toFixed(3)}`);
				if (endKwh.isInterpolated) {
					console.log(`  -> Interpolated between:`);
					console.log(`     Prev Reading: ${endKwh.prev.reading} at ${new Date(endKwh.prev.startTimestamp).toISOString()} (Local: ${new Date(endKwh.prev.startTimestamp).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })})`);
					console.log(`     Next Reading: ${endKwh.next.reading} at ${new Date(endKwh.next.startTimestamp).toISOString()} (Local: ${new Date(endKwh.next.startTimestamp).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })})`);
				} else {
					console.log(`  -> Exact / Fallback value used`);
				}

				const diff = endKwh.reading - startKwh.reading;
				console.log(`=> Calculated Night slot consumption: ${diff.toFixed(3)} units`);
			} else {
				console.log(`=> No readings available for calculation.`);
			}

			currentDate = new Date(currentDate.getTime() + 24 * 3600 * 1000);
		}

	} catch (e) {
		console.error(e);
	}
	process.exit(0);
}

run();
