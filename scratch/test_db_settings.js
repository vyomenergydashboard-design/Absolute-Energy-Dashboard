const { getConnection } = require('../src/server/db');
(async () => {
	const conn = getConnection();
	try {
		const row = await conn.oneOrNone("SELECT value FROM global_settings WHERE key = 'dashboard_settings'");
		console.log('Settings:', JSON.stringify(row ? JSON.parse(row.value) : null, null, 2));
	} catch (e) {
		console.error(e);
	}
	process.exit(0);
})();
