const { getConnection } = require('../src/server/db');

async function run() {
    const db = getConnection();
    try {
        const meters = await db.any("SELECT id, name, identifier, default_graphic_unit FROM meters WHERE LOWER(identifier) LIKE '%kva%' OR LOWER(identifier) LIKE '%kw%'");
        console.log("Meters containing 'kva' or 'kw':");
        console.log(JSON.stringify(meters, null, 2));

        for (const meter of meters) {
            console.log(`\nReadings for meter ID ${meter.id} (${meter.identifier}):`);
            const readings = await db.any(`
                SELECT start_timestamp, end_timestamp, reading 
                FROM readings 
                WHERE meter_id = $1 
                  AND start_timestamp >= '2026-05-30 00:00:00+05:30'
                  AND start_timestamp <= '2026-06-04 00:00:00+05:30'
                ORDER BY start_timestamp ASC
            `, [meter.id]);
            console.log(`Total readings: ${readings.length}`);
            if (readings.length > 0) {
                console.log("First 3 readings:");
                console.log(JSON.stringify(readings.slice(0, 3), null, 2));
                console.log("Last 3 readings:");
                console.log(JSON.stringify(readings.slice(-3), null, 2));
            }
        }
    } catch (e) {
        console.error(e);
    }
    process.exit(0);
}

run();
