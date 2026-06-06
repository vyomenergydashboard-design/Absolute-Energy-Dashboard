const { getConnection } = require('../src/server/db');
async function run() {
	const conn = getConnection();
	const rows = await conn.any(
		'SELECT start_timestamp, reading FROM readings WHERE meter_id=$1 AND start_timestamp >= $2 AND start_timestamp <= $3 AND reading > 0 ORDER BY start_timestamp ASC LIMIT 5',
		[371, '2026-06-04T16:00:00Z', '2026-06-05T04:30:00Z']
	);
	rows.forEach(r => console.log(new Date(r.start_timestamp).toISOString(), '=', r.reading));
	process.exit(0);
}
run().catch(e => { console.error(e.message); process.exit(1); });
