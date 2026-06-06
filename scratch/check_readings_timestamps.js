const { getConnection } = require('../src/server/db');
(async () => {
	const conn = getConnection();
	try {
		const readings363 = await conn.any(`
			SELECT start_timestamp, end_timestamp, reading 
			FROM readings 
			WHERE meter_id = 363 
			ORDER BY start_timestamp ASC 
			LIMIT 3
		`);
		console.log('Meter 363 first 3 readings:');
		console.log(readings363);
		if (readings363.length > 0) {
			console.log('start_timestamp type:', typeof readings363[0].start_timestamp);
			console.log('start_timestamp constructor:', readings363[0].start_timestamp.constructor.name);
		}
	} catch (e) {
		console.error(e);
	}
	process.exit(0);
})();
