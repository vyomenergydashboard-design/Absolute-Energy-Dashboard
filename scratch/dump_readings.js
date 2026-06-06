const { getConnection } = require('../src/server/db');

async function run() {
	const conn = getConnection();
	try {
		const startDate = '2026-05-31';
		const endDate = '2026-06-05';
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

		console.log(`Found ${rows.length} readings.`);
		for (const r of rows) {
			console.log(`${r.start_timestamp.toISOString()} | Local: ${r.start_timestamp.format()} | Reading: ${r.reading}`);
		}
	} catch (e) {
		console.error(e);
	}
	process.exit(0);
}

run();
