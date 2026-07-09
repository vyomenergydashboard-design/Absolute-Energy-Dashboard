const express = require('express');
const { getConnection } = require('../db');
const router = express.Router();

router.get('/stats', async (req, res) => {
    try {
        const db = getConnection();

        // ── Determine which MQTT source to filter by ──
        let sourceFilter = '';
        const sourceId = parseInt(req.query.sourceId, 10);
        if (!isNaN(sourceId) && sourceId > 0) {
            sourceFilter = `AND m.mqtt_source_id = ${sourceId}`;
        } else {
            // Fallback: check active source from global_settings
            const activeRow = await db.oneOrNone(
                `SELECT value FROM global_settings WHERE key = 'active_mqtt_source_id'`
            );
            if (activeRow && activeRow.value) {
                sourceFilter = `AND m.mqtt_source_id = ${parseInt(activeRow.value, 10)}`;
            }
        }
        
        // Cumulative kWh: Sum of the latest reading for any meter that is a kWh meter
        let cumulativeKwhQuery = `
            SELECT SUM(latest.reading) as total
            FROM (
                SELECT DISTINCT ON (r.meter_id) r.reading
                FROM readings r
                JOIN meters m ON r.meter_id = m.id
                JOIN units u ON m.unit_id = u.id
                WHERE u.name ILIKE '%kwh%' {METER_FILTER} ${sourceFilter}
                AND r.start_timestamp > NOW() - INTERVAL '3 days'
                ORDER BY r.meter_id, r.start_timestamp DESC
            ) latest;
        `;
        
        let meterFilter = 'AND 1=0'; // Default to nothing unless meters are specified
        if (req.query.meters) {
            const meterIds = req.query.meters.split(',').map(id => parseInt(id, 10)).filter(id => !isNaN(id));
            if (meterIds.length > 0) {
                meterFilter = `AND r.meter_id IN (${meterIds.join(',')})`;
            }
        }
        cumulativeKwhQuery = cumulativeKwhQuery.replace('{METER_FILTER}', meterFilter);


        // Separate filter for demand calculation (if provided)
        let demandMeterFilter = 'AND 1=0'; // Default to nothing
        if (req.query.demandMeters) {
            const dMeterIds = req.query.demandMeters.split(',').map(id => parseInt(id, 10)).filter(id => !isNaN(id));
            if (dMeterIds.length > 0) {
                demandMeterFilter = `AND r.meter_id IN (${dMeterIds.join(',')})`;
            }
        }

        // Separate filter for present demand calculation (if provided)
        let presentDemandMeterFilter = 'AND 1=0'; // Default to nothing
        if (req.query.presentDemandMeters) {
            const pMeterIds = req.query.presentDemandMeters.split(',').map(id => parseInt(id, 10)).filter(id => !isNaN(id));
            if (pMeterIds.length > 0) {
                presentDemandMeterFilter = `AND r.meter_id IN (${pMeterIds.join(',')})`;
            }
        } else {
            presentDemandMeterFilter = demandMeterFilter;
        }

        // Read client-provided settings for gauges (passed as query params)
        // contractDemand: sanctioned/contracted load in kW (from tariff settings)
        // energyBudgetKwh: monthly energy budget in kWh (optional, defaults to 0 = disabled)
        const contractDemand = parseFloat(req.query.contractDemand) || 100;
        const energyBudgetKwh = parseFloat(req.query.energyBudgetKwh) || 0;
        
        const cumulativeKwhRow = await db.oneOrNone(cumulativeKwhQuery);
        const cumulativeKwh = cumulativeKwhRow && cumulativeKwhRow.total ? parseFloat(cumulativeKwhRow.total) : 0;

        // Cumulative kVAh query: Sum of the latest reading for any meter that is a kVAh meter
        let cumulativeKvahQuery = `
            SELECT SUM(latest.reading) as total
            FROM (
                SELECT DISTINCT ON (r.meter_id) r.reading
                FROM readings r
                JOIN meters m ON r.meter_id = m.id
                JOIN units u ON m.unit_id = u.id
                WHERE u.name ILIKE '%kvah%' {METER_FILTER} ${sourceFilter}
                AND r.start_timestamp > NOW() - INTERVAL '3 days'
                ORDER BY r.meter_id, r.start_timestamp DESC
            ) latest;
        `;
        let kvahMeterFilter = 'AND 1=0'; // Default to nothing unless meters are specified
        if (req.query.kvahMeters) {
            const kvahMeterIds = req.query.kvahMeters.split(',').map(id => parseInt(id, 10)).filter(id => !isNaN(id));
            if (kvahMeterIds.length > 0) {
                kvahMeterFilter = `AND r.meter_id IN (${kvahMeterIds.join(',')})`;
            }
        }
        cumulativeKvahQuery = cumulativeKvahQuery.replace('{METER_FILTER}', kvahMeterFilter);

        const cumulativeKvahRow = await db.oneOrNone(cumulativeKvahQuery);
        const cumulativeKvah = cumulativeKvahRow && cumulativeKvahRow.total ? parseFloat(cumulativeKvahRow.total) : 0;

        let kvahDiff = 0;

        // Power Factor (PF) Calculation
        let powerFactor = 1.0;
        let pfMeterFilter = 'AND 1=0';
        if (req.query.powerFactorMeters) {
            const pfMeterIds = req.query.powerFactorMeters.split(',').map(id => parseInt(id, 10)).filter(id => !isNaN(id));
            if (pfMeterIds.length > 0) {
                pfMeterFilter = `AND r.meter_id IN (${pfMeterIds.join(',')})`;
                
                const directPfRow = await db.oneOrNone(`
                    SELECT AVG(latest.reading) as avg_pf
                    FROM (
                        SELECT DISTINCT ON (r.meter_id) r.reading
                        FROM readings r
                        JOIN meters m ON r.meter_id = m.id
                        WHERE 1=1 AND r.reading IS NOT NULL ${pfMeterFilter} ${sourceFilter}
                        AND r.start_timestamp > NOW() - INTERVAL '3 days'
                        ORDER BY r.meter_id, r.start_timestamp DESC
                    ) latest;
                `);
                
                if (directPfRow && directPfRow.avg_pf !== null) {
                    powerFactor = parseFloat(directPfRow.avg_pf);
                }
            }
        } 
        
        if (!pfMeterFilter) {
            // Fallback: Power Factor (PF) = Total kWh / Total kVAh (Cumulative)
            powerFactor = (cumulativeKvah > 0 && cumulativeKwh > 0) ? Math.min(1.0, cumulativeKwh / cumulativeKvah) : 1.0;
        }

        // Peak Demand (kW) = ΔEnergy (kWh) / Time (hours)
        // Uses LAG() to diff consecutive readings, handling cumulative meter readings correctly.
        // If readings are already differential, the diff is still valid (current - prev ≈ current interval energy).
        // Current Demand (kW) calculation
        // Supports two modes: 
        // 1. Direct kW meters: If unit is kW, use latest reading directly.
        // 2. Cumulative kWh: Calculate ΔEnergy (kWh) / ΔTime (hours) between consecutive readings.
        const demandRow = await db.oneOrNone(`
            WITH intervals AS (
                SELECT
                    r.meter_id,
                    u.name as unit,
                    r.reading,
                    r.start_timestamp,
                    CASE
                        WHEN u.name ILIKE '%kwh%' THEN
                            (r.reading - LAG(r.reading) OVER (PARTITION BY r.meter_id ORDER BY r.start_timestamp)) /
                            NULLIF(EXTRACT(EPOCH FROM (r.start_timestamp - LAG(r.start_timestamp) OVER (PARTITION BY r.meter_id ORDER BY r.start_timestamp))) / 3600.0, 0)
                        ELSE
                            r.reading
                    END as demand,
                    ROW_NUMBER() OVER (PARTITION BY r.meter_id ORDER BY r.start_timestamp DESC) as rn
                FROM readings r
                JOIN meters m ON r.meter_id = m.id
                JOIN units u ON m.unit_id = u.id
                WHERE (u.name ILIKE '%kwh%' OR u.name ILIKE '%kw%') ${presentDemandMeterFilter} ${sourceFilter}
                  AND r.start_timestamp > NOW() - INTERVAL '2 hours'
                  AND r.start_timestamp IS NOT NULL
            )
            SELECT 
                COALESCE(SUM(CASE WHEN rn = 1 THEN demand ELSE 0 END), 0) as current_demand,
                COALESCE(SUM(CASE WHEN rn = 2 THEN demand ELSE 0 END), 0) as prev_demand,
                MAX(CASE WHEN rn = 1 THEN start_timestamp ELSE NULL END) as latest_ts
            FROM intervals
            WHERE rn <= 2;
        `);
        let currentDemand = demandRow ? parseFloat(demandRow.current_demand) : 0;
        let prevDemand = demandRow ? parseFloat(demandRow.prev_demand) : 0;

        // Fallback: If latest is 0, it might be an open/empty interval. Use rn=2 as "current" and rn=3 as "prev"?
        // Or just show rn=2 if it's the latest stable value.
        if (currentDemand === 0 && prevDemand > 0) {
            currentDemand = prevDemand;
            // Get prev_demand from rn=3 if we want a real trend, but for now we fallback for value stability.
        }

        const demandTrend = currentDemand >= prevDemand ? 'up' : 'down';
        
        // For backward compatibility or internal usage, keep peakDemand as the max if needed 
        // (but for this dashboard update we'll use currentDemand as primary)
        const peakDemand = currentDemand; 
        
        // Load utilization = (Peak Demand kW / Contracted Load kW) × 100
        // Uses contractDemand from the client's tariff settings
        const loadUtil = contractDemand > 0 && peakDemand > 0
            ? Math.min(100, (peakDemand / contractDemand) * 100)
            : 0;

        // Calculate Monthly Consumption for the Budget Gauge
        const startOfMonth = new Date();
        startOfMonth.setUTCDate(1);
        startOfMonth.setUTCHours(0, 0, 0, 0);
        const startOfMonthISO = startOfMonth.toISOString();

        // ── Budget Meter Filter ──
        let budgetMeterFilter = meterFilter;
        if (req.query.budgetMeters) {
            const bMeterIds = req.query.budgetMeters.split(',').map(id => parseInt(id, 10)).filter(id => !isNaN(id));
            if (bMeterIds.length > 0) {
                budgetMeterFilter = `AND r.meter_id IN (${bMeterIds.join(',')})`;
            }
        }

        const consumptionQuery = `
            SELECT SUM(latest.reading - first.reading) as total
            FROM (
                SELECT DISTINCT ON (r.meter_id) r.reading, r.meter_id
                FROM readings r
                JOIN meters m ON r.meter_id = m.id
                JOIN units u ON m.unit_id = u.id
                WHERE u.name ILIKE '%kwh%' ${budgetMeterFilter} ${sourceFilter}
                  AND r.start_timestamp >= '${startOfMonthISO}'
                ORDER BY r.meter_id, r.start_timestamp ASC
            ) first
            JOIN (
                SELECT DISTINCT ON (r.meter_id) r.reading, r.meter_id
                FROM readings r
                JOIN meters m ON r.meter_id = m.id
                JOIN units u ON m.unit_id = u.id
                WHERE u.name ILIKE '%kwh%' ${budgetMeterFilter} ${sourceFilter}
                  AND r.start_timestamp > NOW() - INTERVAL '3 days'
                ORDER BY r.meter_id, r.start_timestamp DESC
            ) latest ON first.meter_id = latest.meter_id;
        `;
        const consumptionRow = await db.oneOrNone(consumptionQuery);
        const monthlyConsumption = consumptionRow && consumptionRow.total ? parseFloat(consumptionRow.total) : 0;

        const selectedKwhConsumptionQuery = `
            SELECT SUM(latest.reading - first.reading) as total
            FROM (
                SELECT DISTINCT ON (r.meter_id) r.reading, r.meter_id
                FROM readings r
                JOIN meters m ON r.meter_id = m.id
                JOIN units u ON m.unit_id = u.id
                WHERE u.name ILIKE '%kwh%' ${meterFilter} ${sourceFilter}
                  AND r.start_timestamp >= '${startOfMonthISO}'
                ORDER BY r.meter_id, r.start_timestamp ASC
            ) first
            JOIN (
                SELECT DISTINCT ON (r.meter_id) r.reading, r.meter_id
                FROM readings r
                JOIN meters m ON r.meter_id = m.id
                JOIN units u ON m.unit_id = u.id
                WHERE u.name ILIKE '%kwh%' ${meterFilter} ${sourceFilter}
                  AND r.start_timestamp > NOW() - INTERVAL '3 days'
                ORDER BY r.meter_id, r.start_timestamp DESC
            ) latest ON first.meter_id = latest.meter_id;
        `;
        const selectedKwhConsumptionRow = await db.oneOrNone(selectedKwhConsumptionQuery);
        const selectedKwhMonthlyConsumption = selectedKwhConsumptionRow && selectedKwhConsumptionRow.total ? parseFloat(selectedKwhConsumptionRow.total) : 0;

        // Present Unit calculation: same calculation (latest - first reading of the month) for kVAh
        const kvahDiffQuery = `
            SELECT SUM(latest.reading - first.reading) as total
            FROM (
                SELECT DISTINCT ON (r.meter_id) r.reading, r.meter_id
                FROM readings r
                JOIN meters m ON r.meter_id = m.id
                JOIN units u ON m.unit_id = u.id
                WHERE u.name ILIKE '%kvah%' ${kvahMeterFilter} ${sourceFilter}
                  AND r.start_timestamp >= '${startOfMonthISO}'
                ORDER BY r.meter_id, r.start_timestamp ASC
            ) first
            JOIN (
                SELECT DISTINCT ON (r.meter_id) r.reading, r.meter_id
                FROM readings r
                JOIN meters m ON r.meter_id = m.id
                JOIN units u ON m.unit_id = u.id
                WHERE u.name ILIKE '%kvah%' ${kvahMeterFilter} ${sourceFilter}
                  AND r.start_timestamp > NOW() - INTERVAL '3 days'
                ORDER BY r.meter_id, r.start_timestamp DESC
            ) latest ON first.meter_id = latest.meter_id;
        `;
        const kvahDiffRow = await db.oneOrNone(kvahDiffQuery);
        kvahDiff = kvahDiffRow && kvahDiffRow.total ? parseFloat(kvahDiffRow.total) : 0;

        const energyRate = parseFloat(req.query.energyRate) || 0;

        // If kvah is used for billing/present units, use kVAh monthly consumption as monthlyConsumption
        const finalMonthlyConsumption = req.query.kvahMeters ? kvahDiff : monthlyConsumption;

        const totalKwh = cumulativeKwh;
        const totalKvah = cumulativeKvah;

        // Energy budget = (((Monthly consumption * rate) / Monthly budget limit) × 100)
        // If energyRate is 0, we treat the budget limit as a kWh limit directly.
        const energyBudget = energyBudgetKwh > 0
            ? Math.min(100, (energyRate > 0 
                ? ((finalMonthlyConsumption * energyRate) / energyBudgetKwh) * 100
                : (finalMonthlyConsumption / energyBudgetKwh) * 100))
            : 0;
        
        // --- Sparkline History ---
        const getHistory = async (filter, limit = 15, isCumulative = false) => {
            if (!filter || filter === 'AND 1=0') return Array(limit).fill(0);
            try {
                const rows = await db.any(`
                    SELECT r.start_timestamp, SUM(r.reading) as val
                    FROM readings r
                    JOIN meters m ON r.meter_id = m.id
                    WHERE 1=1 ${filter} ${sourceFilter}
                      AND r.start_timestamp > NOW() - INTERVAL '3 days'
                    GROUP BY r.start_timestamp
                    ORDER BY r.start_timestamp DESC
                    LIMIT $1
                `, [isCumulative ? limit + 1 : limit]);
                
                const sorted = rows.reverse();
                if (isCumulative) {
                    const deltas = [];
                    for (let i = 1; i < sorted.length; i++) {
                        deltas.push(Math.max(0, parseFloat(sorted[i].val) - parseFloat(sorted[i - 1].val)));
                    }
                    while (deltas.length < limit) deltas.unshift(0);
                    return deltas;
                } else {
                    const vals = sorted.map(r => parseFloat(r.val) || 0);
                    while (vals.length < limit) vals.unshift(0);
                    return vals;
                }
            } catch (e) {
                console.error("History query error:", e);
                return Array(limit).fill(0);
            }
        };

        const kwhHistory = await getHistory(meterFilter, 15, true);
        const kvahHistory = await getHistory(kvahMeterFilter, 15, true);

        let demandHistory = Array(15).fill(0);
        if (req.query.demandMeters) {
            try {
                const histRows = await db.any(`
                    WITH intervals AS (
                        SELECT
                            r.meter_id,
                            r.start_timestamp,
                            CASE
                                WHEN u.name ILIKE '%kwh%' THEN
                                    (r.reading - LAG(r.reading) OVER (PARTITION BY r.meter_id ORDER BY r.start_timestamp)) /
                                    NULLIF(EXTRACT(EPOCH FROM (r.start_timestamp - LAG(r.start_timestamp) OVER (PARTITION BY r.meter_id ORDER BY r.start_timestamp))) / 3600.0, 0)
                                ELSE
                                    r.reading
                            END as demand
                        FROM readings r
                        JOIN meters m ON r.meter_id = m.id
                        JOIN units u ON m.unit_id = u.id
                        WHERE (u.name ILIKE '%kwh%' OR u.name ILIKE '%kw%') ${demandMeterFilter} ${sourceFilter}
                          AND r.start_timestamp > NOW() - INTERVAL '24 hours'
                          AND r.start_timestamp IS NOT NULL
                    )
                    SELECT start_timestamp, SUM(demand) as val
                    FROM intervals
                    GROUP BY start_timestamp
                    ORDER BY start_timestamp DESC
                    LIMIT 15;
                `);
                const sortedDemand = histRows.reverse();
                demandHistory = sortedDemand.map(r => parseFloat(r.val) || 0);
                while (demandHistory.length < 15) demandHistory.unshift(0);
            } catch (e) {
                console.error("Demand history error:", e);
            }
        }

        let presentDemandHistory = Array(15).fill(0);
        if (req.query.presentDemandMeters || req.query.demandMeters) {
            try {
                const histRows = await db.any(`
                    WITH intervals AS (
                        SELECT
                            r.meter_id,
                            r.start_timestamp,
                            CASE
                                WHEN u.name ILIKE '%kwh%' THEN
                                    (r.reading - LAG(r.reading) OVER (PARTITION BY r.meter_id ORDER BY r.start_timestamp)) /
                                    NULLIF(EXTRACT(EPOCH FROM (r.start_timestamp - LAG(r.start_timestamp) OVER (PARTITION BY r.meter_id ORDER BY r.start_timestamp))) / 3600.0, 0)
                                ELSE
                                    r.reading
                            END as demand
                        FROM readings r
                        JOIN meters m ON r.meter_id = m.id
                        JOIN units u ON m.unit_id = u.id
                        WHERE (u.name ILIKE '%kwh%' OR u.name ILIKE '%kw%') ${presentDemandMeterFilter} ${sourceFilter}
                          AND r.start_timestamp > NOW() - INTERVAL '24 hours'
                          AND r.start_timestamp IS NOT NULL
                    )
                    SELECT start_timestamp, SUM(demand) as val
                    FROM intervals
                    GROUP BY start_timestamp
                    ORDER BY start_timestamp DESC
                    LIMIT 15;
                `);
                const sortedDemand = histRows.reverse();
                presentDemandHistory = sortedDemand.map(r => parseFloat(r.val) || 0);
                while (presentDemandHistory.length < 15) presentDemandHistory.unshift(0);
            } catch (e) {
                console.error("Present demand history error:", e);
            }
        }

        res.json({
            totalKwh: totalKwh.toFixed(2),
            totalKvah: totalKvah.toFixed(2),
            cumulativeKwh: cumulativeKwh.toFixed(2),
            cumulativeKvah: cumulativeKvah.toFixed(2),
            presentUnit: kvahDiff.toFixed(2),
            currentDemand: currentDemand.toFixed(2),
            demandTrend: demandTrend, // 'up' or 'down'
            loadUtil: loadUtil.toFixed(1),
            energyBudget: energyBudget.toFixed(1),
            powerFactor: powerFactor.toFixed(3),
            latestTs: demandRow ? demandRow.latest_ts : null,
            monthlyConsumption: finalMonthlyConsumption.toFixed(2),
            monthlyConsumptionKwh: selectedKwhMonthlyConsumption.toFixed(2),
            energyBudgetKwh: energyBudgetKwh,
            energyRate: energyRate,
            kwhHistory,
            kvahHistory,
            demandHistory,
            presentDemandHistory
        });
    } catch (e) {
        console.error("Dashboard stats error: ", e);
        res.status(500).send('Error calculation dashboard stats');
    }
});

router.get('/get-logo', async (req, res) => {
    try {
        const db = getConnection();
        const row = await db.oneOrNone('SELECT value FROM global_settings WHERE key = $1', ['siteLogoDataUrl']);
        if (row && row.value) {
            return res.json({ logoUrl: row.value });
        }
        res.json({ logoUrl: null });
    } catch (e) {
        console.error("Error fetching logo: ", e);
        res.status(500).json({ error: 'Database error' });
    }
});

router.post('/set-logo', async (req, res) => {
    try {
        const db = getConnection();
        const { logoUrl } = req.body;
        if (!logoUrl) {
           await db.none('DELETE FROM global_settings WHERE key = $1', ['siteLogoDataUrl']);
        } else {
           await db.none(`
               INSERT INTO global_settings (key, value) VALUES ($1, $2)
               ON CONFLICT (key) DO UPDATE SET value = $2
           `, ['siteLogoDataUrl', logoUrl]);
        }
        res.json({ success: true });
    } catch (e) {
        console.error("Error saving logo: ", e);
        res.status(500).json({ error: 'Database error' });
    }
});

/* ─────────────────────────────────────────────
   GET /api/dashboard/active-meter-ids
   RBAC-aware: returns meter IDs the user is allowed to see.
   - Admin → all enabled meters
   - Authenticated user → meters from their granted sources
   - Unauthenticated → all enabled meters (public backward compat)
   ───────────────────────────────────────────── */
router.get('/active-meter-ids', async (req, res) => {
    try {
        const db = getConnection();
        const jwt = require('jsonwebtoken');
        const secretToken = require('../config').secretToken;
        const User = require('../models/User');
        const UserSourceAccess = require('../models/UserSourceAccess');

        const token = req.headers.token || req.query.token;

        // If no token, return all enabled meters (public/backward-compatible behavior)
        if (!token) {
            const rows = await db.any(`SELECT id FROM meters WHERE enabled = true`);
            return res.json({ sourceId: null, meterIds: rows.map(r => r.id) });
        }

        let decoded;
        try {
            decoded = jwt.verify(token, secretToken);
        } catch (_) {
            const rows = await db.any(`SELECT id FROM meters WHERE enabled = true`);
            return res.json({ sourceId: null, meterIds: rows.map(r => r.id) });
        }

        const userId = decoded.data;
        const user = await User.getByID(userId, db);

        // Admin sees everything
        if (user.role === User.role.ADMIN) {
            const rows = await db.any(`SELECT id FROM meters WHERE enabled = true`);
            return res.json({ sourceId: null, meterIds: rows.map(r => r.id) });
        }

        // Regular user — filter by source access
        const sourceIds = await UserSourceAccess.getSourceIdsForUser(userId, db);
        if (sourceIds.length === 0) {
            return res.json({ sourceId: null, meterIds: [] });
        }

        const meterIds = await UserSourceAccess.getAllowedMeterIds(userId, db);
        res.json({
            sourceId: sourceIds[0], // primary source for backward compat
            meterIds
        });
    } catch (e) {
        console.error('Error fetching active meter ids:', e);
        res.status(500).json({ error: 'Database error' });
    }
});

router.get('/settings', async (req, res) => {
    try {
        const db = getConnection();
        
        // Retrieve active MQTT source to partition settings
        const activeRow = await db.oneOrNone(
            `SELECT value FROM global_settings WHERE key = 'active_mqtt_source_id'`
        );
        const activeId = activeRow && activeRow.value ? parseInt(activeRow.value, 10) : null;
        
        let settingsKey = 'dashboard_settings';
        if (activeId !== null && !isNaN(activeId)) {
            settingsKey = `dashboard_settings_${activeId}`;
        }
        
        // 1. Fetch dashboard_settings (try source-specific key first)
        let row = await db.oneOrNone('SELECT value FROM global_settings WHERE key = $1', [settingsKey]);
        
        // Fallback: if source-specific settings don't exist yet, load global dashboard settings
        if ((!row || !row.value) && settingsKey !== 'dashboard_settings') {
            row = await db.oneOrNone('SELECT value FROM global_settings WHERE key = $1', ['dashboard_settings']);
        }
        
        // 2. Fetch legacy settings
        let legacyRow = await db.oneOrNone('SELECT value FROM global_settings WHERE key = $1', ['settings']);
        
        let settings = null;
        if (row && row.value) {
            settings = JSON.parse(row.value);
        }
        
        let legacySettings = null;
        if (legacyRow && legacyRow.value) {
            legacySettings = JSON.parse(legacyRow.value);
        }
        
        // 3. Auto-migration / self-healing logic:
        if (legacySettings && !settings) {
            settings = legacySettings;
        }
        
        if (settings) {
            return res.json(settings);
        }
        res.json({});
    } catch (e) {
        console.error("Error fetching dashboard settings: ", e);
        res.status(500).json({ error: 'Database error' });
    }
});

router.post('/settings', async (req, res) => {
    try {
        const db = getConnection();
        const settings = req.body;
        
        // Retrieve active MQTT source to partition settings
        const activeRow = await db.oneOrNone(
            `SELECT value FROM global_settings WHERE key = 'active_mqtt_source_id'`
        );
        const activeId = activeRow && activeRow.value ? parseInt(activeRow.value, 10) : null;
        
        let settingsKey = 'dashboard_settings';
        if (activeId !== null && !isNaN(activeId)) {
            settingsKey = `dashboard_settings_${activeId}`;
        }
        
        await db.none(`
            INSERT INTO global_settings (key, value) VALUES ($1, $2)
            ON CONFLICT (key) DO UPDATE SET value = $2
        `, [settingsKey, JSON.stringify(settings)]);
        
        // Re-initialize scheduler with new settings
        const { initScheduler } = require('../services/billMailer');
        initScheduler(settings, activeId);

        res.json({ success: true });
    } catch (e) {
        console.error("Error saving dashboard settings: ", e);
        res.status(500).json({ error: 'Database error' });
    }
});

router.post('/mail-monthly-bill', (req, res) => {
    const { sendMonthlyBill } = require('../services/billMailer');
    const { reportId } = req.body;

    sendMonthlyBill(reportId)
        .then(() => res.json({ success: true }))
        .catch(err => res.status(500).json({ error: err.message }));
});

router.post('/test-automated-bill', async (req, res) => {
    try {
        const db = getConnection();
        const { sendMonthlyBill } = require('../services/billMailer');
        const { log } = require('../log');

        const activeRow = await db.oneOrNone(`SELECT value FROM global_settings WHERE key = 'active_mqtt_source_id'`);
        const activeSourceId = activeRow && activeRow.value ? parseInt(activeRow.value, 10) : null;

        if (activeSourceId) {
            log.info(`[Dashboard] Manual trigger of automated bill for active source ID: ${activeSourceId}`);
            await sendMonthlyBill(null, activeSourceId);
            res.json({ success: true, message: `Automated report triggered for active source ${activeSourceId}.` });
        } else {
            // No active source — fall back to global/legacy
            log.info(`[Dashboard] Manual trigger of automated bill: no active source found, sending global bill.`);
            await sendMonthlyBill(null, null);
            res.json({ success: true, message: `Automated report triggered for global source.` });
        }
    } catch (e) {
        console.error("Error triggering manual automated bill: ", e);
        res.status(500).json({ error: e.message });
    }
});

router.get('/live', (req, res) => {
    res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        'Connection': 'keep-alive',
        'X-Accel-Buffering': 'no'
    });
    res.flushHeaders();

    // Send an initial connected message so the client knows it is connected
    res.write('data: connected\n\n');
    if (res.flush) res.flush();

    const mqttEmitter = require('../services/mqttEmitter');

    let isCleanupDone = false;
    const cleanup = () => {
        if (isCleanupDone) return;
        isCleanupDone = true;
        clearInterval(keepAliveInterval);
        mqttEmitter.off('new_reading', onNewReading);
        mqttEmitter.off('new_meter', onNewMeter);
    };

    const onNewReading = () => {
        try {
            res.write('data: new_reading\n\n');
            if (res.flush) res.flush();
        } catch (err) {
            console.error('[SSE] Error writing new_reading payload, cleaning up connection:', err.message);
            cleanup();
        }
    };

    mqttEmitter.on('new_reading', onNewReading);

    const onNewMeter = () => {
        try {
            res.write('data: new_meter\n\n');
            if (res.flush) res.flush();
        } catch (err) {
            console.error('[SSE] Error writing new_meter payload, cleaning up connection:', err.message);
            cleanup();
        }
    };

    mqttEmitter.on('new_meter', onNewMeter);

    const keepAliveInterval = setInterval(() => {
        try {
            res.write(': keep-alive\n\n');
            if (res.flush) res.flush();
        } catch (err) {
            console.error('[SSE] Error writing keep-alive payload, cleaning up connection:', err.message);
            cleanup();
        }
    }, 20000); // 20 seconds keep-alive heartbeat

    req.on('close', () => {
        cleanup();
    });

    req.on('error', (err) => {
        console.error('[SSE] Request error received:', err.message);
        cleanup();
    });
});

module.exports = router;
