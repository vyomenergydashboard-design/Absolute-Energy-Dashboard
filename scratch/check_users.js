const { getConnection } = require('../src/server/db');

async function run() {
	const conn = getConnection();
	try {
		const users = await conn.any(`
			SELECT * 
			FROM users
		`);
		console.log("Users in database:", users);
	} catch (e) {
		console.error(e);
	}
	process.exit(0);
}

run();
