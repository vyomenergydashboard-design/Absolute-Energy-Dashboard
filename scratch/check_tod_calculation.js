const { getConnection } = require('../src/server/db');

async function run() {
	const conn = getConnection();
	try {
		const from = '2026-05-31T18:30:00Z'; // 2026-06-01 00:00:00 IST
		const to = '2026-06-01T18:30:00Z';   // 2026-06-02 00:00:00 IST
		const mData = await conn.any(`
			SELECT start_timestamp, reading 
			FROM readings 
			WHERE meter_id = 363 
			  AND start_timestamp >= $1
			  AND start_timestamp <= $2
			ORDER BY start_timestamp ASC
		`, [from, to]);

		console.log(`Total readings for June 1: ${mData.length}`);
		console.log(mData.map(d => `${d.start_timestamp.format()} (reading=${d.reading})`));
	} catch (e) {
		console.error(e);
	}
	process.exit(0);
}

run();
