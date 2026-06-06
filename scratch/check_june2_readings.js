const { getConnection } = require('../src/server/db');

async function run() {
	const conn = getConnection();
	try {
		const from = '2026-06-01T12:00:00Z'; // June 1 17:30 IST
		const to = '2026-06-03T12:00:00Z';   // June 3 17:30 IST
		const rows = await conn.any(`
			SELECT start_timestamp, reading 
			FROM readings 
			WHERE meter_id = 363 
			  AND start_timestamp >= $1
			  AND start_timestamp <= $2
			ORDER BY start_timestamp ASC
		`, [from, to]);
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
