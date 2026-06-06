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
		if (dp.startTimestamp === targetTs) return dp;
		if (dp.startTimestamp < targetTs) {
			if (!prev || dp.startTimestamp > prev.startTimestamp) prev = dp;
		}
		if (dp.startTimestamp > targetTs) {
			if (!next || dp.startTimestamp < next.startTimestamp) next = dp;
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
		return { reading: interpolatedValue, startTimestamp: targetTs };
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

async function run() {
	const conn = getConnection();
	try {
		const startDate = '2026-06-01';
		const endDate = '2026-06-04';
		const startTs = new Date(`${startDate}T00:00:00+05:30`).getTime();
		const endTs = new Date(`${endDate}T23:59:59.999+05:30`).getTime();
		const from = new Date(startTs - 24 * 3600 * 1000).toISOString();
		const to = new Date(endTs).toISOString();

		const kvahData = await conn.any(`
			SELECT start_timestamp, reading 
			FROM readings 
			WHERE meter_id = 371 
			  AND start_timestamp >= $1
			  AND start_timestamp <= $2
			ORDER BY start_timestamp ASC
		`, [from, to]);

		const cleanKvah = kvahData
			.filter(dp => Number(dp.reading) > 0)
			.map(dp => ({
				reading: Number(dp.reading),
				startTimestamp: dp.start_timestamp.valueOf()
			}));

		const startVal = getInterpolatedReading(cleanKvah, startTs);
		const endVal = getInterpolatedReading(cleanKvah, endTs);
		const overallDiff = endVal.reading - startVal.reading;

		console.log("Overall Start KVAH:", startVal ? startVal.reading.toFixed(4) : "null");
		console.log("Overall End KVAH:", endVal ? endVal.reading.toFixed(4) : "null");
		console.log("Overall difference (fetchedKvah):", overallDiff.toFixed(4));

		const startLocal = new Date(`${startDate}T00:00:00+05:30`);
		const endLocal = new Date(`${endDate}T00:00:00+05:30`);
		let currentDate = new Date(startLocal.getTime());
		const formatter = new Intl.DateTimeFormat('en-US', {
			timeZone: 'Asia/Kolkata',
			year: 'numeric',
			month: '2-digit',
			day: '2-digit'
		});

		let sumBuckets = 0;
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
				const startVal = getInterpolatedReading(cleanKvah, b.startTs);
				const endVal = getInterpolatedReading(cleanKvah, b.endTs);
				if (startVal && endVal) {
					sumBuckets += (endVal.reading - startVal.reading);
				}
			});

			currentDate = new Date(currentDate.getTime() + 24 * 3600 * 1000);
		}

		console.log("Sum of TOD buckets (totalUnits):", sumBuckets.toFixed(4));
		console.log("Mismatch:", (overallDiff - sumBuckets).toFixed(4));

	} catch (e) {
		console.error(e);
	}
	process.exit(0);
}

run();
