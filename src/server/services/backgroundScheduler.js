const { log } = require('../log');
const { getConnection } = require('../db');
const Reading = require('../models/Reading');
const { refreshAllReadingViews } = require('./refreshAllReadingViews');

/**
 * Optimized Background Scheduler
 * Manages periodic database tasks with staggered intervals and overlap prevention.
 */
class BackgroundScheduler {
    constructor() {
        this.hourlyTimer = null;
        this.dailyTimer = null;
        this.isRefreshingHourly = false;
        this.isRefreshingDaily = false;
        
        // Intervals (configurable via env if needed)
        this.HOURLY_INTERVAL = 4 * 60 * 60 * 1000; // 4 hours — keeps CPU spikes well under 20%
        this.DAILY_INTERVAL = 12 * 60 * 60 * 1000;  // 12 hours (twice a day is plenty for daily views)
    }

    start() {
        log.info('Background Scheduler: Starting optimized periodic tasks...');
        
        // Run once immediately with a safe staggered delay to let the server stabilize
        setTimeout(() => this.refreshHourly(), 5 * 60 * 1000);  // 5 minutes
        setTimeout(() => this.refreshDaily(), 15 * 60 * 1000);  // 15 minutes

        // Schedule periodic runs
        this.hourlyTimer = setInterval(() => this.refreshHourly(), this.HOURLY_INTERVAL);
        this.dailyTimer = setInterval(() => this.refreshDaily(), this.DAILY_INTERVAL);
    }

    stop() {
        if (this.hourlyTimer) clearInterval(this.hourlyTimer);
        if (this.dailyTimer) clearInterval(this.dailyTimer);
        log.info('Background Scheduler: Stopped.');
    }

    async refreshHourly() {
        if (this.isRefreshingHourly || this.isRefreshingDaily) {
            log.warn('Background Scheduler: Database refresh already in progress, skipping hourly refresh.');
            return;
        }

        this.isRefreshingHourly = true;
        try {
            const conn = getConnection();
            log.info('[Scheduler] Refreshing Hourly Materialized Views...');
            await Reading.refreshHourlyReadings(conn);
            log.info('[Scheduler] Hourly Materialized Views Refreshed.');
        } catch (err) {
            log.error('[Scheduler] Hourly Refresh Error:', err);
        } finally {
            this.isRefreshingHourly = false;
        }
    }

    async refreshDaily() {
        if (this.isRefreshingHourly || this.isRefreshingDaily) {
            log.warn('Background Scheduler: Database refresh already in progress, skipping daily refresh.');
            return;
        }

        this.isRefreshingDaily = true;
        try {
            const conn = getConnection();
            log.info('[Scheduler] Refreshing Daily Materialized Views...');
            await Reading.refreshDailyReadings(conn);
            log.info('[Scheduler] Daily Materialized Views Refreshed.');
        } catch (err) {
            log.error('[Scheduler] Daily Refresh Error:', err);
        } finally {
            this.isRefreshingDaily = false;
        }
    }
}

const scheduler = new BackgroundScheduler();
module.exports = scheduler;
