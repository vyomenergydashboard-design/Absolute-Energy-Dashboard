const { getConnection } = require('../src/server/db');

function getActiveMs(t) {
	const localMs = t + 5.5 * 3600 * 1000;
	const days = Math.floor(localMs / 86400000);
	const tod = localMs % 86400000;
	const ACTIVE_PER_DAY = 16 * 3600 * 1000;

	let activeMs = days * ACTIVE_PER_DAY;
	if (tod < 6 * 3600 * 1000) {
		// before 6 AM
	} else if (tod <= 22 * 3600 * 1000) {
		// between 6 AM and 10 PM
		activeMs += tod - 6 * 3600 * 1000;
	} else {
		// after 10 PM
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

		// Load rateHistory from global_settings
		const settingsRow = await conn.oneOrNone("SELECT value FROM global_settings WHERE key = 'dashboard_settings'");
		const settings = JSON.parse(settingsRow.value);
		const rateConfig = settings.rateHistory[0];
		console.log("DB Rates:", rateConfig.todRates);
		
		const standardRates = { slot_2206: -1.50, slot_0609: 0, slot_0912: 0.80, slot_1218: 0, slot_1822: 1.10 };
		console.log("Standard Rates:", standardRates);

		const runCalc = (todRates) => {
			const startLocal = new Date(`${startDate}T00:00:00+05:30`);
			const endLocal = new Date(`${endDate}T00:00:00+05:30`);
			let currentDate = new Date(startLocal.getTime());
			const formatter = new Intl.DateTimeFormat('en-US', {
				timeZone: 'Asia/Kolkata',
				year: 'numeric',
				month: '2-digit',
				day: '2-digit'
			});

			const bucketMap = {
				'Night': { kwh: 0, charges: 0 },
				'Morning': { kwh: 0, charges: 0 },
				'Peak Early': { kwh: 0, charges: 0 },
				'Evening': { kwh: 0, charges: 0 },
				'Peak Late': { kwh: 0, charges: 0 }
			};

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
					{ bucket: 'Night', startTs: t22_prev, endTs: t06, rate: todRates.slot_2206 },
					{ bucket: 'Morning', startTs: t06, endTs: t09, rate: todRates.slot_0609 },
					{ bucket: 'Peak Early', startTs: t09, endTs: t12, rate: todRates.slot_0912 },
					{ bucket: 'Evening', startTs: t12, endTs: t18, rate: todRates.slot_1218 },
					{ bucket: 'Peak Late', startTs: t18, endTs: t22, rate: todRates.slot_1822 }
				];

				boundaries.forEach(b => {
					const startKwh = getInterpolatedReading(cleanKwh, b.startTs);
					const endKwh = getInterpolatedReading(cleanKwh, b.endTs);
					if (startKwh && endKwh) {
						const diff = endKwh.reading - startKwh.reading;
						bucketMap[b.bucket].kwh += diff;
						bucketMap[b.bucket].charges += diff * b.rate;
					}
				});

				currentDate = new Date(currentDate.getTime() + 24 * 3600 * 1000);
			}

			return bucketMap;
		};

		console.log("\n--- CALCULATION WITH DB RATES ---");
		const resDb = runCalc(rateConfig.todRates);
		let sumDb = 0;
		for (const [k, v] of Object.entries(resDb)) {
			console.log(`${k}: ${v.kwh.toFixed(2)} units | Surcharge/Rebate: ₹${v.charges.toFixed(2)}`);
			sumDb += v.charges;
		}
		console.log("Total TOD Surcharge: ₹" + sumDb.toFixed(2));

		console.log("\n--- CALCULATION WITH STANDARD RATES ---");
		const resStd = runCalc(standardRates);
		let sumStd = 0;
		for (const [k, v] of Object.entries(resStd)) {
			console.log(`${k}: ${v.kwh.toFixed(2)} units | Surcharge/Rebate: ₹${v.charges.toFixed(2)}`);
			sumStd += v.charges;
		}
		console.log("Total TOD Surcharge: ₹" + sumStd.toFixed(2));

	} catch (e) {
		console.error(e);
	}
	process.exit(0);
}

run();
