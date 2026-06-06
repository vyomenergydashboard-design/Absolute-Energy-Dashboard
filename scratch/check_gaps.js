const { getConnection } = require('../src/server/db');

async function run() {
	const conn = getConnection();
	try {
		const startDate = '2026-06-01';
		const endDate = '2026-06-04';
		const startTs = new Date(`${startDate}T00:00:00+05:30`);
		const endTs = new Date(`${endDate}T23:59:59.999+05:30`);

		const rows = await conn.any(`
			SELECT start_timestamp, reading 
			FROM readings 
			WHERE meter_id = 363 
			  AND start_timestamp >= $1
			  AND start_timestamp <= $2
			ORDER BY start_timestamp ASC
		`, [startTs.toISOString(), endTs.toISOString()]);

		console.log(`Total readings: ${rows.length}`);
		if (rows.length > 0) {
			console.log(`First reading: ${rows[0].start_timestamp.format()} | Value: ${rows[0].reading}`);
			console.log(`Last reading: ${rows[rows.length - 1].start_timestamp.format()} | Value: ${rows[rows.length - 1].reading}`);
		}

		for (let i = 0; i < rows.length - 1; i++) {
			const diffMin = (rows[i+1].start_timestamp.valueOf() - rows[i].start_timestamp.valueOf()) / 60000;
			if (diffMin > 15) { // gap larger than 15 minutes
				console.log(`Gap of ${diffMin.toFixed(1)} mins between ${rows[i].start_timestamp.format()} and ${rows[i+1].start_timestamp.format()}`);
				console.log(`  Readings: ${rows[i].reading} -> ${rows[i+1].reading} (diff: ${rows[i+1].reading - rows[i].reading})`);
			}
		}
	} catch (e) {
		console.error(e);
	}
	process.exit(0);
}

run();
