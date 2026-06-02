const { getConnection } = require('./src/server/db');
async function fix() {
    const db = getConnection();
    try {
        await db.none("ALTER TYPE log_msg_type ADD VALUE IF NOT EXISTS 'ALARM'");
        console.log("Enum updated successfully");
    } catch(e) {
        console.error(e);
    }
    process.exit(0);
}
fix();
