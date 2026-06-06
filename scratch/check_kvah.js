const { getConnection } = require('../src/server/db');

async function run() {
	const conn = getConnection();
	try {
		const startDate = '2026-06-01';
		const endDate = '2026-06-04';

		const startTs = new Date(`${startDate}T00:00:00+05:30`).getTime();
		const endTs = new Date(`${endDate}T23:59:59.999+05:30`).getTime();
		const from = new Date(startTs).toISOString();
		const to = new Date(endTs).toISOString();

		const kvahData = await conn.any(`
			SELECT start_timestamp, reading 
			FROM readings 
			WHERE meter_id = 371 
			  AND start_timestamp >= $1
			  AND start_timestamp <= $2
			ORDER BY start_timestamp ASC
		`, [from, to]);

		console.log(`Found ${kvahData.length} records for KVAH meter 371:`);
		if (kvahData.length > 0) {
			console.log("First record:", kvahData[0]);
			console.log("Last record:", kvahData[kvahData.length - 1]);
		}
	} catch (e) {
		console.error(e);
	}
	process.exit(0);
}

run();
