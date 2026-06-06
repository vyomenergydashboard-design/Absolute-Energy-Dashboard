const { getConnection } = require('../src/server/db');
async function run() {
	const conn = getConnection();
	// Check first 5 readings today June 5 for meter 371 (KVAH)
	const rows = await conn.any(
		'SELECT start_timestamp, reading FROM readings WHERE meter_id=$1 AND start_timestamp >= $2 AND reading > 0 ORDER BY start_timestamp ASC LIMIT 5',
		[371, '2026-06-05T00:00:00Z']
	);
	console.log('=== First June 5 KVAH readings ===');
	rows.forEach(r => console.log(
		new Date(r.start_timestamp).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' }),
		'=', r.reading
	));

	// Also check meter 363 (kWh)
	const rows2 = await conn.any(
		'SELECT start_timestamp, reading FROM readings WHERE meter_id=$1 AND start_timestamp >= $2 AND reading > 0 ORDER BY start_timestamp ASC LIMIT 5',
		[363, '2026-06-05T00:00:00Z']
	);
	console.log('\n=== First June 5 KWH readings ===');
	rows2.forEach(r => console.log(
		new Date(r.start_timestamp).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' }),
		'=', r.reading
	));

	// Check if ANY readings exist between 09:00 and 12:00 today
	const morningRows = await conn.any(
		'SELECT count(*) FROM readings WHERE meter_id=$1 AND start_timestamp >= $2 AND start_timestamp <= $3 AND reading > 0',
		[371, '2026-06-05T03:30:00Z', '2026-06-05T06:30:00Z'] // 09:00-12:00 IST = 03:30-06:30 UTC
	);
	console.log('\n=== KVAH readings in 09:00-12:00 IST today ===', morningRows[0].count, 'readings');

	process.exit(0);
}
run().catch(e => { console.error(e.message); process.exit(1); });
