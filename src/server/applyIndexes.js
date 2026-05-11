const { getConnection, sqlFile } = require('./db');
const { log } = require('./log');

async function applyIndexes() {
    try {
        const db = getConnection();
        log.info('Applying performance indexes...');
        await db.none(sqlFile('reading/add_performance_indexes.sql'));
        log.info('Performance indexes applied successfully.');
        process.exit(0);
    } catch (err) {
        log.error('Error applying performance indexes:', err);
        process.exit(1);
    }
}

applyIndexes();
