const { getConnection } = require('../src/server/db');

async function run() {
	const conn = getConnection();
	try {
		const tables = await conn.any(`
			SELECT table_name 
			FROM information_schema.tables 
			WHERE table_schema = 'public'
			ORDER BY table_name
		`);
		console.log("Tables in database:", tables.map(t => t.table_name));

		// Check rate_history or similar if they exist
		for (const t of tables.map(t => t.table_name)) {
			if (t.includes('rate') || t.includes('tariff') || t.includes('setting')) {
				console.log(`\n--- Table: ${t} ---`);
				const cols = await conn.any(`
					SELECT column_name, data_type 
					FROM information_schema.columns 
					WHERE table_name = $1
				`, [t]);
				console.log("Columns:", cols.map(c => `${c.column_name} (${c.data_type})`));
				const rows = await conn.any(`SELECT * FROM ${t} LIMIT 5`);
				console.log("Sample rows:", rows);
			}
		}
	} catch (e) {
		console.error(e);
	}
	process.exit(0);
}

run();
