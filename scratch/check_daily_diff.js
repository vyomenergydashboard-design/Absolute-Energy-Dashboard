const { getConnection } = require('../src/server/db');

async function run() {
	const conn = getConnection();
	try {
		// Let's query readings for meter 363 and 371 for each day in June 1-4
		// We want to see the reading at the beginning of each day (00:00) and end of day (24:00/00:00 next day)
		const dates = [
			'2026-06-01',
			'2026-06-02',
			'2026-06-03',
			'2026-06-04',
			'2026-06-05'
		];

		for (const meterId of [363, 371]) {
			console.log(`\n================ METER ${meterId} ================`);
			for (let i = 0; i < dates.length - 1; i++) {
				const start = `${dates[i]}T00:00:00+05:30`;
				const end = `${dates[i+1]}T00:00:00+05:30`;

				const startReading = await conn.oneOrNone(`
					SELECT start_timestamp, reading 
					FROM readings 
					WHERE meter_id = $1 AND start_timestamp >= $2
					ORDER BY start_timestamp ASC LIMIT 1
				`, [meterId, start]);

				const endReading = await conn.oneOrNone(`
					SELECT start_timestamp, reading 
					FROM readings 
					WHERE meter_id = $1 AND start_timestamp < $2
					ORDER BY start_timestamp DESC LIMIT 1
				`, [meterId, end]);

				if (startReading && endReading) {
					console.log(`Day: ${dates[i]}`);
					console.log(`  Start reading at ${startReading.start_timestamp.format()}: ${startReading.reading}`);
					console.log(`  End reading at ${endReading.start_timestamp.format()}: ${endReading.reading}`);
					console.log(`  Difference: ${endReading.reading - startReading.reading}`);
				} else {
					console.log(`Day: ${dates[i]} - No readings`);
				}
			}
		}
	} catch (e) {
		console.error(e);
	}
	process.exit(0);
}

run();
