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
		if (timeDiff <= 3 * 3600 * 1000) {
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
	}

	if (next && (next.startTimestamp - targetTs <= 3 * 3600 * 1000)) {
		return { reading: next.reading, startTimestamp: targetTs };
	}

	if (prev && (targetTs - prev.startTimestamp <= 3 * 3600 * 1000)) {
		return { reading: prev.reading, startTimestamp: targetTs };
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

async function getMetric(conn, meterId, from, to, accuracy) {
	// Query meter readings using the meter_line_readings_unit function
	const rows = await conn.func('meter_line_readings_unit', [
		[meterId], 
		meterId === 363 ? 1 : 20, 
		from, 
		to, 
		accuracy, 
		1440,
		1440
	]);

	return rows
		.filter(dp => Number(dp.reading_rate) > 0)
		.map(dp => ({
			reading: Number(dp.reading_rate),
			startTimestamp: dp.start_timestamp.valueOf()
		}));
}

function calculateTOD(meterData, kvahDataRaw, startDate, endDate, useKvah) {
	const bucketMap = {};
	TOD_ZONES.forEach(z => (bucketMap[z.name] = { kwh: 0, kvah: 0 }));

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
			const startKwh = getInterpolatedReading(meterData, b.startTs);
			const endKwh = getInterpolatedReading(meterData, b.endTs);
			if (startKwh && endKwh && endKwh.reading >= startKwh.reading) {
				bucketMap[b.bucket].kwh += endKwh.reading - startKwh.reading;
			}
			if (b.bucket === 'Peak Early' || b.bucket === 'Evening') {
				console.log(`      [${b.bucket}] start=${startKwh ? startKwh.reading.toFixed(2) : 'null'}, end=${endKwh ? endKwh.reading.toFixed(2) : 'null'}`);
			}

			const startKvah = getInterpolatedReading(kvahDataRaw, b.startTs);
			const endKvah = getInterpolatedReading(kvahDataRaw, b.endTs);
			if (startKvah && endKvah && endKvah.reading >= startKvah.reading) {
				bucketMap[b.bucket].kvah += endKvah.reading - startKvah.reading;
			}
		});

		currentDate = new Date(currentDate.getTime() + 24 * 3600 * 1000);
	}

	return bucketMap;
}

async function simulateReport(conn, startDate, endDate) {
	const startTs = new Date(`${startDate}T00:00:00+05:30`).getTime();
	const from = new Date(startTs - 24 * 3600 * 1000).toISOString();
	const to = new Date(`${endDate}T23:59:59.999+05:30`).toISOString();

	// Determine accuracy exactly like Reading.js does
	const fromDate = new Date(from);
	const toDate = new Date(to);
	const diffDays = (toDate - fromDate) / (1000 * 60 * 60 * 24);
	const accuracy = diffDays > 2 ? 'hourly' : 'raw';

	const cleanTodMeterData = await getMetric(conn, 363, from, to, accuracy);
	const cleanTodKvahData = await getMetric(conn, 371, from, to, accuracy);

	const rangeStartTs = new Date(`${startDate}T00:00:00+05:30`).getTime();
	const rangeEndTs = new Date(`${endDate}T23:59:59.999+05:30`).getTime();

	const startKwhReading = getInterpolatedReading(cleanTodMeterData, rangeStartTs)?.reading || 0;
	const endKwhReading = getInterpolatedReading(cleanTodMeterData, rangeEndTs)?.reading || 0;
	const fetchedKwh = startKwhReading && endKwhReading ? (endKwhReading - startKwhReading) : 0;

	const startKvahReading = getInterpolatedReading(cleanTodKvahData, rangeStartTs)?.reading || 0;
	const endKvahReading = getInterpolatedReading(cleanTodKvahData, rangeEndTs)?.reading || 0;
	const fetchedKvah = startKvahReading && endKvahReading ? (endKvahReading - startKvahReading) : 0;

	const useKvah = fetchedKvah > 0;
	console.log(`Debug: rangeStartTs=${new Date(rangeStartTs).toLocaleString('en-IN', {timeZone: 'Asia/Kolkata'})}, rangeEndTs=${new Date(rangeEndTs).toLocaleString('en-IN', {timeZone: 'Asia/Kolkata'})}`);
	console.log(`Debug: startKwh=${startKwhReading.toFixed(2)}, endKwh=${endKwhReading.toFixed(2)}, fetchedKwh=${fetchedKwh.toFixed(2)}`);
	console.log(`Debug: startKvah=${startKvahReading.toFixed(2)}, endKvah=${endKvahReading.toFixed(2)}, fetchedKvah=${fetchedKvah.toFixed(2)}`);
	console.log(`Debug: useKvah=${useKvah}`);

	const bucketMap = calculateTOD(cleanTodMeterData, cleanTodKvahData, startDate, endDate, useKvah);

	const result = {};
	TOD_ZONES.forEach(z => {
		result[z.name] = fetchedKvah > 0 ? bucketMap[z.name].kvah : bucketMap[z.name].kwh;
	});
	return { result, accuracy };
}

async function run() {
	const conn = getConnection();
	try {
		console.log("--- INDIVIDUAL DAY REPORTS ---");
		const r1 = await simulateReport(conn, '2026-06-01', '2026-06-01');
		const r2 = await simulateReport(conn, '2026-06-02', '2026-06-02');
		const r3 = await simulateReport(conn, '2026-06-03', '2026-06-03');

		console.log("\nDay 1 (June 1st, accuracy=" + r1.accuracy + "):");
		console.log(JSON.stringify(r1.result, null, 2));
		console.log("\nDay 2 (June 2nd, accuracy=" + r2.accuracy + "):");
		console.log(JSON.stringify(r2.result, null, 2));
		console.log("\nDay 3 (June 3rd, accuracy=" + r3.accuracy + "):");
		console.log(JSON.stringify(r3.result, null, 2));

		console.log("\n--- COMBINED 3-DAY REPORT (HOURLY) ---");
		const rCombinedHourly = await simulateReport(conn, '2026-06-01', '2026-06-03');
		console.log("Combined (June 1st-3rd, accuracy=" + rCombinedHourly.accuracy + "):");
		console.log(JSON.stringify(rCombinedHourly.result, null, 2));

		console.log("\n--- COMBINED 3-DAY REPORT (RAW) ---");
		// Manually override accuracy to raw for simulation
		const simulateReportRaw = async (conn, startDate, endDate) => {
			const startTs = new Date(`${startDate}T00:00:00+05:30`).getTime();
			const from = new Date(startTs - 24 * 3600 * 1000).toISOString();
			const to = new Date(`${endDate}T23:59:59.999+05:30`).toISOString();
			const cleanTodMeterData = await getMetric(conn, 363, from, to, 'raw');
			const cleanTodKvahData = await getMetric(conn, 371, from, to, 'raw');

			const rangeStartTs = new Date(`${startDate}T00:00:00+05:30`).getTime();
			const rangeEndTs = new Date(`${endDate}T23:59:59.999+05:30`).getTime();

			const startKwhReading = getInterpolatedReading(cleanTodMeterData, rangeStartTs)?.reading || 0;
			const endKwhReading = getInterpolatedReading(cleanTodMeterData, rangeEndTs)?.reading || 0;
			const fetchedKwh = startKwhReading && endKwhReading ? (endKwhReading - startKwhReading) : 0;

			const startKvahReading = getInterpolatedReading(cleanTodKvahData, rangeStartTs)?.reading || 0;
			const endKvahReading = getInterpolatedReading(cleanTodKvahData, rangeEndTs)?.reading || 0;
			const fetchedKvah = startKvahReading && endKvahReading ? (endKvahReading - startKvahReading) : 0;

			const useKvah = fetchedKvah > 0;
			const bucketMap = calculateTOD(cleanTodMeterData, cleanTodKvahData, startDate, endDate, useKvah);
			const result = {};
			TOD_ZONES.forEach(z => {
				result[z.name] = useKvah ? bucketMap[z.name].kvah : bucketMap[z.name].kwh;
			});
			return result;
		};
		const rCombinedRaw = await simulateReportRaw(conn, '2026-06-01', '2026-06-03');
		console.log("Combined (June 1st-3rd, accuracy=raw):");
		console.log(JSON.stringify(rCombinedRaw, null, 2));

	} catch (e) {
		console.error(e);
	}
	process.exit(0);
}

run();
