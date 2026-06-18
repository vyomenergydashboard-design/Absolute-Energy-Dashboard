const nodemailer = require('nodemailer');
const cron = require('node-cron');
const config = require('../config');
const { getConnection } = require('../db');
const { log } = require('../log');

const activeCronJobs = new Map();

function getCronString(schedule, settings) {
    let min = 0;
    let hr = 0;
    if (settings && settings.reportTimeOfDay) {
        const timeParts = settings.reportTimeOfDay.split(':');
        if (timeParts.length >= 2) {
            hr = parseInt(timeParts[0], 10) || 0;
            min = parseInt(timeParts[1], 10) || 0;
        }
    }

    switch(schedule) {
        case 'monthly_1st': return `${min} ${hr} 1 * *`;
        case 'monthly_15th': return `${min} ${hr} 15 * *`;
        case 'weekly_mon': return `${min} ${hr} * * 1`;
        case 'weekly_sun': return `${min} ${hr} * * 0`;
        case 'daily': return `${min} ${hr} * * *`;
        case 'custom_date': {
            if (settings && settings.reportCustomScheduleDate) {
                // reportCustomScheduleDate is "YYYY-MM-DD"
                const parts = settings.reportCustomScheduleDate.split('-');
                if (parts.length === 3) {
                    const month = parseInt(parts[1], 10);
                    const day = parseInt(parts[2], 10);
                    return `${min} ${hr} ${day} ${month} *`;
                }
            }
            return `${min} ${hr} 1 * *`; // fallback
        }
        default: return `${min} ${hr} 1 * *`;
    }
}

function initScheduler(settings, sourceId = null) {
    const jobKey = sourceId !== null ? String(sourceId) : 'global';

    if (activeCronJobs.has(jobKey)) {
        activeCronJobs.get(jobKey).stop();
        activeCronJobs.delete(jobKey);
    }
    
    // Only schedule if we have a recipient and mailer is configured
    if (!settings.reportRecipientEmail || !config.mailer || config.mailer.method === 'none') {
        log.info(`[Cron] Automated report mailer disabled for source: ${jobKey} (no recipients or mailer not configured).`);
        return;
    }

    const scheduleMode = settings.reportSchedule || 'monthly_1st';
    const cronStr = getCronString(scheduleMode, settings);

    const job = cron.schedule(cronStr, () => {
        log.info(`[Cron] Running automated report mailer for source: ${jobKey}...`);
        sendMonthlyBill(null, sourceId).catch(err => {
            log.error(`[Cron] Automated bill error for source ${jobKey}:`, err);
        });
    });

    activeCronJobs.set(jobKey, job);
    log.info(`[Cron] Automated report email scheduled for source: ${jobKey} (${scheduleMode}) with cron: ${cronStr}`);
}

async function initAllSchedulers() {
    const db = getConnection();
    
    // 1. Fetch active MQTT source id
    const activeRow = await db.oneOrNone("SELECT value FROM global_settings WHERE key = 'active_mqtt_source_id'");
    const activeSourceId = activeRow && activeRow.value ? parseInt(activeRow.value, 10) : null;
    
    // 2. Fetch global/legacy settings
    const globalRow = await db.oneOrNone("SELECT value FROM global_settings WHERE key = 'dashboard_settings'");
    let globalSettings = {};
    if (globalRow && globalRow.value) {
        try {
            globalSettings = typeof globalRow.value === 'string' ? JSON.parse(globalRow.value) : globalRow.value;
        } catch (e) { /* ignore */ }
    }

    // Stop all existing cron jobs
    for (const [jobKey, job] of activeCronJobs.entries()) {
        job.stop();
        activeCronJobs.delete(jobKey);
    }

    // 3. Initialize scheduler for the active device only
    if (activeSourceId) {
        const key = `dashboard_settings_${activeSourceId}`;
        const row = await db.oneOrNone("SELECT value FROM global_settings WHERE key = $1", [key]);
        let settings = {};
        if (row && row.value) {
            try {
                settings = typeof row.value === 'string' ? JSON.parse(row.value) : row.value;
            } catch (e) { /* ignore */ }
        } else {
            // Fallback to globalSettings if source specific settings don't exist yet
            settings = globalSettings;
        }
        initScheduler(settings, activeSourceId);
    } else {
        // If no active source, schedule global
        initScheduler(globalSettings, null);
    }
}

/**
 * sendMonthlyBill
 * Called by the cron scheduler on the 1st of every month or manually from the UI.
 * If reportId is provided, it fetches and mails that specific saved report PDF.
 * Otherwise, it calculates the previous month's bill extract on the fly (Automated).
 */

// Reusable SMTP transporter (created once, reused across sends to avoid
// repeated TLS handshakes which are the main source of latency).
let _transporter = null;
function getTransporter() {
	if (_transporter) return _transporter;
	if (!config.mailer || config.mailer.method === 'none' || !config.mailer.method) return null;
	if (config.mailer.method !== 'secure-smtp') return null;

	_transporter = nodemailer.createTransport({
		host: config.mailer.smtp,
		port: config.mailer.port,
		secure: true,
		pool: true,          // keep the connection alive for reuse
		maxConnections: 3,
		auth: {
			user: config.mailer.ident,
			pass: config.mailer.credential
		}
	});
	return _transporter;
}

const TOD_ZONES = [
	{ name: 'Night', time: '22:00 - 06:00', rate: -1.5, badge: 'Off-Peak', badgeClass: 'b-offpeak' },
	{ name: 'Morning', time: '06:00 - 09:00', rate: 0, badge: 'Normal', badgeClass: 'b-normal' },
	{ name: 'Peak Early', time: '09:00 - 12:00', rate: 0.8, badge: 'Peak', badgeClass: 'b-peak' },
	{ name: 'Evening', time: '12:00 - 18:00', rate: 0, badge: 'Normal', badgeClass: 'b-normal' },
	{ name: 'Peak Late', time: '18:00 - 22:00', rate: 1.1, badge: 'Peak', badgeClass: 'b-peak' }
];

function getRateForTimestamp(timestamp, rateHistory) {
	if (!rateHistory || rateHistory.length === 0) return null;
	const sorted = [...rateHistory].sort((a, b) => new Date(b.effectiveDate).getTime() - new Date(a.effectiveDate).getTime());
	for (const rate of sorted) {
		const rateDate = new Date(`${rate.effectiveDate}T00:00:00Z`).getTime();
		if (timestamp >= rateDate) {
			return rate;
		}
	}
	return sorted[sorted.length - 1];
}

function getActiveMs(t) {
	const localMs = t + 5.5 * 3600 * 1000;
	const days = Math.floor(localMs / 86400000);
	const tod = localMs % 86400000;
	const ACTIVE_PER_DAY = 16 * 3600 * 1000;

	let activeMs = days * ACTIVE_PER_DAY;
	if (tod < 6 * 3600 * 1000) {
		// before 6 AM
	} else if (tod <= 22 * 3600 * 1000) {
		// between 6 AM and 10 PM
		activeMs += tod - 6 * 3600 * 1000;
	} else {
		// after 10 PM
		activeMs += ACTIVE_PER_DAY;
	}
	return activeMs;
}

function getInterpolatedReading(data, targetTs) {
	if (!data || data.length === 0) return null;

	let prev = null;
	let next = null;

	for (let i = 0; i < data.length; i++) {
		const dp = data[i];
		if (dp.startTimestamp === targetTs) {
			return dp;
		}
		if (dp.startTimestamp < targetTs) {
			if (!prev || dp.startTimestamp > prev.startTimestamp) {
				prev = dp;
			}
		}
		if (dp.startTimestamp > targetTs) {
			if (!next || dp.startTimestamp < next.startTimestamp) {
				next = dp;
			}
		}
	}

	// Case 1: Target is bracketed by two readings — interpolate only if gap is small.
	// If gap > 3h the meter was offline across this boundary; fall through to proximity checks.
	if (prev && next) {
		const timeDiff = next.startTimestamp - prev.startTimestamp;
		if (timeDiff <= 3 * 3600 * 1000) {
			const valDiff = next.reading - prev.reading;
			const activeTimeDiff = getActiveMs(next.startTimestamp) - getActiveMs(prev.startTimestamp);
			let interpolatedValue;
			if (activeTimeDiff > 0) {
				interpolatedValue = prev.reading + valDiff * (getActiveMs(targetTs) - getActiveMs(prev.startTimestamp)) / activeTimeDiff;
			} else {
				interpolatedValue = prev.reading + valDiff * (targetTs - prev.startTimestamp) / timeDiff;
			}
			return {
				reading: interpolatedValue,
				startTimestamp: targetTs,
				isInterpolated: true
			};
		}
		// Gap is too large to interpolate — fall through to proximity-based fallback below.
	}

	// Case 2: Use the nearest future reading as a fallback if it is within 3 hours.
	// Works whether or not a past reading exists (large-gap case falls through to here).
	if (next && (next.startTimestamp - targetTs <= 3 * 3600 * 1000)) {
		return {
			reading: next.reading,
			startTimestamp: targetTs
		};
	}

	// Case 3: Use the nearest past reading as a fallback if it is within 3 hours.
	// Works whether or not a future reading exists (large-gap case falls through to here).
	if (prev && (targetTs - prev.startTimestamp <= 3 * 3600 * 1000)) {
		return {
			reading: prev.reading,
			startTimestamp: targetTs
		};
	}

	return null;
}

function calculateTOD(
	meterData,
	kvahDataRaw,
	startDate,
	endDate,
	rateHistory,
	useKvah
) {
	const bucketMap = {};
	TOD_ZONES.forEach(z => (bucketMap[z.name] = { kwh: 0, kvah: 0, start: null, end: null, baseCharges: 0, todCharges: 0, totalCharges: 0 }));

	const startTs = new Date(`${startDate}T00:00:00+05:30`).getTime();

	const rateConfig = getRateForTimestamp(startTs, rateHistory);
	const todRates = rateConfig?.todRates;
	const energyRate = rateConfig ? rateConfig.energyRate : 7.76;
	const wheelingRate = rateConfig ? rateConfig.wheelingRate : 1.39;
	const facRate = rateConfig ? rateConfig.facRate : 0.30;
	const electricityDutyPct = rateConfig ? rateConfig.electricityDuty : 7.5;
	const taxOnSaleRate = rateConfig ? rateConfig.taxOnSale : 0.29;
	const currentContractDemand = rateConfig?.contractDemand || 100;
	const currentDemandChargeRate = rateConfig?.demandChargeRate || 400;
	const currentBilledDemand = rateConfig?.billedDemand ?? 8;

	const startLocal = new Date(`${startDate}T00:00:00+05:30`);
	const endLocal = new Date(`${endDate}T00:00:00+05:30`);
	let currentDate = new Date(startLocal.getTime());

	const formatter = new Intl.DateTimeFormat('en-US', {
		timeZone: 'Asia/Kolkata',
		year: 'numeric',
		month: '2-digit',
		day: '2-digit'
	});

	while (currentDate.getTime() <= endLocal.getTime()) {
		const parts = formatter.formatToParts(currentDate);
		const year = parts.find(p => p.type === 'year').value;
		const month = parts.find(p => p.type === 'month').value;
		const day = parts.find(p => p.type === 'day').value;

		let prevDate = new Date(currentDate.getTime() - 24 * 3600 * 1000);
		const pParts = formatter.formatToParts(prevDate);
		const pYear = pParts.find(p => p.type === 'year').value;
		const pMonth = pParts.find(p => p.type === 'month').value;
		const pDay = pParts.find(p => p.type === 'day').value;

		const t22_prev = new Date(`${pYear}-${pMonth}-${pDay}T22:00:00+05:30`).getTime();
		const t06 = new Date(`${year}-${month}-${day}T06:00:00+05:30`).getTime();
		const t09 = new Date(`${year}-${month}-${day}T09:00:00+05:30`).getTime();
		const t12 = new Date(`${year}-${month}-${day}T12:00:00+05:30`).getTime();
		const t18 = new Date(`${year}-${month}-${day}T18:00:00+05:30`).getTime();
		const t22 = new Date(`${year}-${month}-${day}T22:00:00+05:30`).getTime();

		const boundaries = [
			{ bucket: 'Night', startTs: t22_prev, endTs: t06 },
			{ bucket: 'Morning', startTs: t06, endTs: t09 },
			{ bucket: 'Peak Early', startTs: t09, endTs: t12 },
			{ bucket: 'Evening', startTs: t12, endTs: t18 },
			{ bucket: 'Peak Late', startTs: t18, endTs: t22 }
		];

		boundaries.forEach(b => {
			const startKwh = getInterpolatedReading(meterData, b.startTs);
			const endKwh = getInterpolatedReading(meterData, b.endTs);
			if (startKwh && endKwh && endKwh.reading >= startKwh.reading) {
				bucketMap[b.bucket].kwh += endKwh.reading - startKwh.reading;
			}

			const startKvah = getInterpolatedReading(kvahDataRaw, b.startTs);
			const endKvah = getInterpolatedReading(kvahDataRaw, b.endTs);
			if (startKvah && endKvah && endKvah.reading >= startKvah.reading) {
				bucketMap[b.bucket].kvah += endKvah.reading - startKvah.reading;
			}
		});

		currentDate = new Date(currentDate.getTime() + 24 * 3600 * 1000);
	}

	let totalUnits = 0;
	TOD_ZONES.forEach(z => {
		const data = bucketMap[z.name];

		let dynamicTodRate = z.rate;
		if (todRates) {
			if (z.name === 'Night') dynamicTodRate = todRates.slot_2206;
			if (z.name === 'Morning') dynamicTodRate = todRates.slot_0609;
			if (z.name === 'Peak Early') dynamicTodRate = todRates.slot_0912;
			if (z.name === 'Evening') dynamicTodRate = todRates.slot_1218;
			if (z.name === 'Peak Late') dynamicTodRate = todRates.slot_1822;
		}

		const units = useKvah ? data.kvah : data.kwh;
		data.baseCharges = units * energyRate;
		data.todCharges = units * dynamicTodRate;
		data.totalCharges = data.baseCharges + data.todCharges;

		totalUnits += data.kwh; // always kwh for totalUnits, matches ReportsPage
	});

	return {
		bucketMap,
		totalUnits,
		energyRate,
		wheeling: wheelingRate,
		facRate,
		electicityDutyPct: electricityDutyPct,
		taxOnSaleRate,
		currentContractDemand,
		currentDemandChargeRate,
		currentBilledDemand,
		todRates
	};
}

async function detectMetersForSource(sourceId) {
	const db = getConnection();
	const meters = await db.any('SELECT id, identifier FROM meters WHERE mqtt_source_id = $1', [sourceId]);
	let kwhId = null;
	let kvahId = null;
	let kwId = null;
	let kvaId = null;

	// Find kwh meter
	const kwhCandidates = meters.filter(m => 
		/active_eng_del_p_rec/i.test(m.identifier) || 
		/active_eng_del/i.test(m.identifier) || 
		/kwh/i.test(m.identifier)
	);
	if (kwhCandidates.length > 0) {
		kwhCandidates.sort((a, b) => {
			const rank = (ident) => {
				if (/active_eng_del_p_rec/i.test(ident)) return 1;
				if (/active_eng_del/i.test(ident)) return 2;
				return 3;
			};
			return rank(a.identifier) - rank(b.identifier);
		});
		kwhId = kwhCandidates[0].id;
	}

	// Find kvah meter
	const kvahCandidates = meters.filter(m => 
		/apparent_eng_del_p_rec/i.test(m.identifier) || 
		/apparent_eng_del_p_re/i.test(m.identifier) || 
		/apparent_eng_del/i.test(m.identifier) || 
		/kvah/i.test(m.identifier)
	);
	if (kvahCandidates.length > 0) {
		kvahCandidates.sort((a, b) => {
			const rank = (ident) => {
				if (/apparent_eng_del_p_rec/i.test(ident)) return 1;
				if (/apparent_eng_del_p_re/i.test(ident)) return 2;
				if (/apparent_eng_del/i.test(ident)) return 3;
				return 4;
			};
			return rank(a.identifier) - rank(b.identifier);
		});
		kvahId = kvahCandidates[0].id;
	}

	// Find kw meter
	const kwCandidates = meters.filter(m => 
		/peak_demand_kw/i.test(m.identifier) || 
		/max_active_power/i.test(m.identifier) || 
		/active_power_total/i.test(m.identifier) || 
		/total_kw/i.test(m.identifier) || 
		/kw/i.test(m.identifier)
	);
	if (kwCandidates.length > 0) {
		kwCandidates.sort((a, b) => {
			const rank = (ident) => {
				if (/peak_demand_kw/i.test(ident)) return 1;
				if (/max_active_power/i.test(ident)) return 2;
				if (/active_power_total/i.test(ident)) return 3;
				if (/total_kw/i.test(ident)) return 4;
				return 5;
			};
			return rank(a.identifier) - rank(b.identifier);
		});
		kwId = kwCandidates[0].id;
	}

	// Find kva meter
	const kvaCandidates = meters.filter(m => 
		/peak_demand_kva/i.test(m.identifier) || 
		/max_apparent_power/i.test(m.identifier) || 
		/apparent_power_total/i.test(m.identifier) || 
		/total_kva/i.test(m.identifier) || 
		/kva/i.test(m.identifier)
	);
	if (kvaCandidates.length > 0) {
		kvaCandidates.sort((a, b) => {
			const rank = (ident) => {
				if (/peak_demand_kva/i.test(ident)) return 1;
				if (/max_apparent_power/i.test(ident)) return 2;
				if (/apparent_power_total/i.test(ident)) return 3;
				if (/total_kva/i.test(ident)) return 4;
				return 5;
			};
			return rank(a.identifier) - rank(b.identifier);
		});
		kvaId = kvaCandidates[0].id;
	}

	return { kwhId, kvahId, kwId, kvaId };
}

async function sendMonthlyBill(reportId = null, sourceId = null) {
	const transporter = getTransporter();
	if (!transporter) {
		log.info('[BillMailer] Mailer not configured — skipping monthly bill email.');
		return;
	}

	try {
		const db = getConnection();
		
		// 1. Fetch dashboard settings for the recipient email
		let settingsKey = 'dashboard_settings';
		if (sourceId !== null && !isNaN(parseInt(sourceId, 10))) {
			settingsKey = `dashboard_settings_${sourceId}`;
		}
		
		let settingsRow = await db.oneOrNone(
			'SELECT value FROM global_settings WHERE key = $1',
			[settingsKey]
		);
		
		// Fallback: if source-specific settings don't exist yet, load global dashboard settings
		if ((!settingsRow || !settingsRow.value) && settingsKey !== 'dashboard_settings') {
			settingsRow = await db.oneOrNone(
				"SELECT value FROM global_settings WHERE key = 'dashboard_settings'"
			);
		}
		
		let settings = {};
		if (settingsRow && settingsRow.value) {
			try { 
				settings = typeof settingsRow.value === 'string' ? JSON.parse(settingsRow.value) : settingsRow.value; 
			} catch (e) { /* ignore */ }
		}
		
		const recipientEmail = settings.reportRecipientEmail || config.mailer.to;
		if (!recipientEmail) {
			log.error(`[BillMailer] No recipient email configured in settings or environment for source: ${sourceId || 'global'}.`);
			return;
		}

		let subject = '';
		let htmlBody = '';
		let attachments = [];
		const org = config.mailer.org || 'Industry';

		// Case 1: Manual dispatch of a specific saved report (from Report Log)
		if (reportId !== null && reportId !== undefined && reportId !== '') {
			const id = Number(reportId);
			log.info(`[BillMailer] Fetching saved report ID: ${id} for manual dispatch...`);
			
			const report = await db.oneOrNone('SELECT * FROM saved_reports WHERE id = $1', [id]);
			if (!report) {
				log.error(`[BillMailer] Report with ID ${id} not found.`);
				return;
			}

			const monthName = report.bill_month || 'Archive';
			subject = `Energy Report: ${report.target_name || org} - ${monthName}`;
			
			// Simple HTML body for manual reports (just "find attached")
			htmlBody = `
				<div style="font-family:Arial,sans-serif;max-width:640px;margin:auto;border:1px solid #e5e7eb;border-radius:12px;overflow:hidden;box-shadow:0 4px 6px -1px rgba(0,0,0,0.1);">
					<div style="background:#0d2d5e;padding:24px;text-align:center;">
						<h2 style="color:#ffffff;margin:0;">📁 Energy Report Attached</h2>
					</div>
					<div style="padding:32px;background:#ffffff;text-align:center;">
						<p style="font-size:16px;color:#1e293b;margin:0 0 16px;">Hello,</p>
						<p style="font-size:15px;color:#475569;line-height:1.6;margin:0 0 24px;">
							The energy report for <strong>${monthName}</strong> has been generated and is attached to this email as a PDF.
						</p>
						<div style="display:inline-block;padding:12px 24px;background:#f1f5f9;border-radius:8px;color:#0d2d5e;font-weight:600;font-size:14px;">
							${report.target_name || 'Consumer'} • ${report.meter_name || 'Main Meter'}
						</div>
					</div>
					<div style="padding:16px;background:#f8fafc;text-align:center;font-size:12px;color:#94a3b8;border-top:1px solid #e5e7eb;">
						Sent via ${org} Energy Dashboard
					</div>
				</div>
			`;

			if (report.pdf_data && report.pdf_data.includes('base64,')) {
				const base64Content = report.pdf_data.split('base64,').pop();
				attachments.push({
					filename: `Energy_Report_${monthName.replace(/\s+/g, '_')}_${id}.pdf`,
					content: Buffer.from(base64Content, 'base64'),
					contentType: 'application/pdf'
				});
				log.info(`[BillMailer] Attached PDF from saved_reports (ID: ${id})`);
			} else {
				log.warn(`[BillMailer] No valid PDF data found for report ${id}. Sending email without attachment.`);
			}

		} else {
			// Case 2: Automated Monthly Dispatch (calculated on the fly)
			log.info('[BillMailer] Generating automated bill extracts...');
			
			let reportPeriodName = '';
			const dateBounds = await db.one(`
				SELECT 
					TO_CHAR(
						CASE 
							WHEN $1 = 'last_30_days' THEN (current_date - interval '30 days')
							WHEN $1 = 'last_7_days' THEN (current_date - interval '7 days')
							WHEN $1 = 'yesterday' THEN (current_date - interval '1 day')
							WHEN $1 = 'custom_range' AND $2 IS NOT NULL THEN ($2)::date
							ELSE date_trunc('month', current_date - interval '1 month')::date
						END, 'YYYY-MM-DD'
					) as start_date,
					TO_CHAR(
						CASE 
							WHEN $1 = 'last_30_days' THEN (current_date - interval '1 day')
							WHEN $1 = 'last_7_days' THEN (current_date - interval '1 day')
							WHEN $1 = 'yesterday' THEN (current_date - interval '1 day')
							WHEN $1 = 'custom_range' AND $3 IS NOT NULL THEN ($3)::date
							ELSE (date_trunc('month', current_date) - interval '1 day')::date
						END, 'YYYY-MM-DD'
					) as end_date
			`, [
				settings.reportDateRange,
				settings.reportCustomStartDate || null,
				settings.reportCustomEndDate || null
			]);
			const startDate = dateBounds.start_date;
			const endDate = dateBounds.end_date;

			if (settings.reportDateRange === 'last_30_days') {
				reportPeriodName = 'Last 30 Days';
			} else if (settings.reportDateRange === 'last_7_days') {
				reportPeriodName = 'Last 7 Days';
			} else if (settings.reportDateRange === 'yesterday') {
				reportPeriodName = 'Yesterday';
			} else if (settings.reportDateRange === 'custom_range' && settings.reportCustomStartDate && settings.reportCustomEndDate) {
				reportPeriodName = `${settings.reportCustomStartDate} to ${settings.reportCustomEndDate}`;
			} else {
				const lastMonth = new Date();
				lastMonth.setDate(0); // Go to last day of previous month
				reportPeriodName = lastMonth.toLocaleString('default', { month: 'long', year: 'numeric' });
			}

			let reportMeterId = settings.reportMeterId || 16;
			let kvahMeterId = reportMeterId;
			let kwMeterId = settings.reportKwMeterId || null;
			let kvaMeterId = settings.reportKvaMeterId || null;

			if (sourceId !== null) {
				let resolvedKwhId = null;
				let resolvedKvahId = null;
				let resolvedKwId = null;
				let resolvedKvaId = null;

				// 1. Try resolving from customDashboardDevices first
				// Find the device whose mqttSourceId matches the current sourceId
				if (settings.customDashboardDevices && Array.isArray(settings.customDashboardDevices) && settings.customDashboardDevices.length > 0) {
					const numericSourceId = parseInt(sourceId, 10);
					const dev = settings.customDashboardDevices.find(
						d => parseInt(d.mqttSourceId, 10) === numericSourceId
					) || settings.customDashboardDevices[0];
					resolvedKwhId = dev.totalKwhMeterId || null;
					resolvedKvahId = dev.totalKvahMeterId || null;
					resolvedKwId = dev.peakDemandMeterId || null;
					resolvedKvaId = dev.peakDemandMeterId || null;
					log.info(`[BillMailer] Resolved device for source ${sourceId}: kwhId=${resolvedKwhId}, kvahId=${resolvedKvahId}, kwId=${resolvedKwId}, kvaId=${resolvedKvaId}`);
				}

				// 2. Validate if the resolved KWh meter belongs to the sourceId
				let isSourceValid = false;
				if (resolvedKwhId) {
					const meterRow = await db.oneOrNone('SELECT mqtt_source_id FROM meters WHERE id = $1', [resolvedKwhId]);
					if (meterRow && parseInt(meterRow.mqtt_source_id, 10) === parseInt(sourceId, 10)) {
						isSourceValid = true;
					}
				}

				// 3. Apply resolved IDs if valid, otherwise perform in-memory auto-detection
				if (isSourceValid) {
					reportMeterId = resolvedKwhId;
					if (resolvedKvahId) kvahMeterId = resolvedKvahId;
					if (resolvedKwId) kwMeterId = resolvedKwId;
					if (resolvedKvaId) kvaMeterId = resolvedKvaId;
				} else {
					log.info(`[BillMailer] Settings meter IDs for source ${sourceId} are invalid or belong to another source. Auto-detecting meters...`);
					const detected = await detectMetersForSource(sourceId);
					if (detected.kwhId) reportMeterId = detected.kwhId;
					if (detected.kvahId) kvahMeterId = detected.kvahId;
					if (detected.kwId) kwMeterId = detected.kwId;
					if (detected.kvaId) kvaMeterId = detected.kvaId;
				}

				if (!kvahMeterId) kvahMeterId = reportMeterId;
			} else {
				// Legacy/Global fallback (sourceId === null)
				const mainMeter = await db.oneOrNone('SELECT identifier FROM meters WHERE id = $1', [reportMeterId]);
				if (mainMeter && mainMeter.identifier) {
					const basePathMatch = mainMeter.identifier.match(/^(.*\/)/);
					const basePath = basePathMatch ? basePathMatch[1] : mainMeter.identifier.replace(/kwh.*$/i, '');

					if (settings.reportKvahMeterId) {
						kvahMeterId = settings.reportKvahMeterId;
					} else {
						const kvahRow = await db.oneOrNone(`
							SELECT id FROM meters 
							WHERE identifier ILIKE $1 
							AND id != $2 
							AND identifier ILIKE '%kvah%' 
							LIMIT 1
						`, [basePath + '%', reportMeterId]);
						if (kvahRow) kvahMeterId = kvahRow.id;
					}

					if (!kwMeterId) {
						const kwRow = await db.oneOrNone(`
							SELECT id FROM meters 
							WHERE identifier ILIKE $1 
							AND id != $2 
							AND (identifier ILIKE '%md_kw%' OR identifier ILIKE '%kw_md%' OR identifier ILIKE '%kw%')
							LIMIT 1
						`, [basePath + '%', reportMeterId]);
						if (kwRow) kwMeterId = kwRow.id;
					}

					if (!kvaMeterId) {
						const kvaRow = await db.oneOrNone(`
							SELECT id FROM meters 
							WHERE identifier ILIKE $1 
							AND id != $2 
							AND (identifier ILIKE '%md_kva%' OR identifier ILIKE '%kva_md%' OR identifier ILIKE '%kva%')
							LIMIT 1
						`, [basePath + '%', reportMeterId]);
						if (kvaRow) kvaMeterId = kvaRow.id;
					}
				}
			}

			// Query raw database records for the target window
			// Fetch from 1 day before to safely grab prev22:00 interpolations for the very first day
			const startTs = new Date(`${startDate}T00:00:00+05:30`).getTime();
			const queryFrom = new Date(startTs - 24 * 3600 * 1000).toISOString();
			const queryTo = new Date(`${endDate}T23:59:59.999+05:30`).toISOString();

			const kwhRaw = await db.any(`
				SELECT start_timestamp, reading 
				FROM readings 
				WHERE meter_id = $1 
				  AND start_timestamp >= $2
				  AND start_timestamp <= $3
				ORDER BY start_timestamp ASC
			`, [reportMeterId, queryFrom, queryTo]);

			const kvahRaw = await db.any(`
				SELECT start_timestamp, reading 
				FROM readings 
				WHERE meter_id = $1 
				  AND start_timestamp >= $2
				  AND start_timestamp <= $3
				ORDER BY start_timestamp ASC
			`, [kvahMeterId, queryFrom, queryTo]);

			// Preprocess readings — filter zero-readings, convert timestamps
			const makeClean = (dRaw) => dRaw
				.filter(dp => Number(dp.reading) > 0)
				.map(dp => ({
					reading: Number(dp.reading),
					// DB timestamps are returned as Moment objects (IST-aware) by pg-promise.
					// .valueOf() / getTime() already gives correct UTC milliseconds — no offset needed.
					startTimestamp: new Date(dp.start_timestamp).getTime()
				}));

			const cleanTodMeterData = makeClean(kwhRaw);
			const cleanTodKvahData = makeClean(kvahRaw);

			const rangeStartTs = new Date(`${startDate}T00:00:00+05:30`).getTime();
			const rangeEndTs = new Date(`${endDate}T23:59:59.999+05:30`).getTime();

			// Match ReportsPage fallback: use first/last reading if interpolation fails
			const startKwhReading = getInterpolatedReading(cleanTodMeterData, rangeStartTs)?.reading || cleanTodMeterData[0]?.reading || 0;
			const endKwhReading = getInterpolatedReading(cleanTodMeterData, rangeEndTs)?.reading || cleanTodMeterData[cleanTodMeterData.length - 1]?.reading || 0;
			const fetchedKwh = startKwhReading && endKwhReading ? (endKwhReading - startKwhReading) : 0;

			const startKvahReading = getInterpolatedReading(cleanTodKvahData, rangeStartTs)?.reading || cleanTodKvahData[0]?.reading || 0;
			const endKvahReading = getInterpolatedReading(cleanTodKvahData, rangeEndTs)?.reading || cleanTodKvahData[cleanTodKvahData.length - 1]?.reading || 0;
			const fetchedKvah = startKvahReading && endKvahReading ? (endKvahReading - startKvahReading) : 0;

			const useKvah = fetchedKvah > 0;

			// calculateTOD now returns all rate config values (matches ReportsPage)
			const {
				bucketMap,
				totalUnits,
				energyRate,
				wheeling: wheelingRate,
				facRate,
				electicityDutyPct: electricityDutyPct,
				taxOnSaleRate,
				currentContractDemand,
				currentDemandChargeRate,
				currentBilledDemand
			} = calculateTOD(
				cleanTodMeterData,
				cleanTodKvahData,
				startDate,
				endDate,
				settings.rateHistory || [],
				useKvah
			);

			// Aggregate TOD charges — exactly as ReportsPage
			const netTOD = TOD_ZONES.reduce((sum, z) => sum + bucketMap[z.name].todCharges, 0);

			// billingUnits: kvah preferred over kwh sum (matches ReportsPage line 399)
			const billingUnits = fetchedKvah > 0 ? fetchedKvah : totalUnits;

			// Fetch actual KVA MD — last reading in period (matches ReportsPage kvaData.value)
			let actualDemand = 12; // default fallback
			if (kvaMeterId) {
				const kvaRow = await db.oneOrNone(`
					SELECT reading 
					FROM readings 
					WHERE meter_id = $1 
					  AND start_timestamp >= $2
					  AND start_timestamp <= $3
					  AND reading > 0
					ORDER BY start_timestamp DESC 
					LIMIT 1
				`, [kvaMeterId, queryFrom, queryTo]);
				if (kvaRow) actualDemand = Number(kvaRow.reading);
			}

			// --- STEP 1 & 2: Calculate all charges (exactly as ReportsPage lines 403-422) ---
			const industrialCharges = billingUnits * energyRate;
			const totalWheeling = billingUnits * wheelingRate;
			const totalFAC = billingUnits * facRate;

			// Demand calculation
			const primaryDemandCharge = currentBilledDemand * currentDemandChargeRate;
			const taxableExcessDemand = actualDemand > currentContractDemand ? (actualDemand - currentContractDemand) * currentDemandChargeRate : 0;
			const totalTaxableDemand = primaryDemandCharge + taxableExcessDemand;

			// --- STEP 3: ED Base ---
			const edBase = industrialCharges + totalWheeling + totalFAC + netTOD + totalTaxableDemand;

			// --- STEP 4: Electricity Duty on full taxable base (Energy + Wheeling + FAC + TOD + Demand) ---
			const totalElectricityDuty = edBase * (electricityDutyPct / 100);

			// --- STEP 5: Final adjustments ---
			const totalTaxOnSale = billingUnits * taxOnSaleRate;
			const powerFactorPenalty = 0;
			const excessDemandPenaltyPart = actualDemand > currentContractDemand ? (actualDemand - currentContractDemand) * (currentDemandChargeRate * 0.5) : 0;
			const excessDemandCharges = taxableExcessDemand + excessDemandPenaltyPart;

			const rawGrandTotal = edBase + totalElectricityDuty + totalTaxOnSale + powerFactorPenalty + excessDemandPenaltyPart;
			const grandTotal = Math.round(rawGrandTotal);

			log.info(`[BillMailer] Source ${sourceId || 'global'} | ${reportPeriodName}: kWh=${fetchedKwh.toFixed(2)}, kVAh=${fetchedKvah.toFixed(2)}, billingUnits=${billingUnits.toFixed(2)}, netTOD=${netTOD.toFixed(2)}, ED=${totalElectricityDuty.toFixed(2)}, grandTotal=₹${grandTotal}`);


			let sourceName = '';
			if (sourceId !== null) {
				const srcRow = await db.oneOrNone('SELECT topic, broker_url FROM mqtt_sources WHERE id = $1', [sourceId]);
				if (srcRow) {
					sourceName = srcRow.topic || srcRow.broker_url || `Source #${sourceId}`;
				}
			}

			const displaySource = sourceName ? ` (${sourceName})` : '';
			subject = `Energy Summary${displaySource} - ${reportPeriodName}`;
			htmlBody = `
				<div style="font-family:Arial,sans-serif;max-width:640px;margin:auto;border:1px solid #e5e7eb;border-radius:12px;overflow:hidden;">
					<div style="background:linear-gradient(135deg,#1e293b 0%,#0f172a 100%);padding:28px 32px;">
						<h2 style="color:#ffffff;margin:0;font-size:22px;">⚡ Automated Energy Report</h2>
						<p style="color:#94a3b8;margin:8px 0 0;font-size:14px;">Summary for ${reportPeriodName}${sourceName ? ` - ${sourceName}` : ''}</p>
					</div>
					<div style="padding:28px 32px;background:#f8fafc;">
						<table style="width:100%;border-collapse:collapse;font-size:14px;background:#fff;border-radius:8px;overflow:hidden;border:1px solid #e5e7eb;">
							<tr><td style="padding:12px;border-bottom:1px solid #eee;color:#475569;">Total Consumption (${useKvah ? 'kVAh' : 'kWh'})</td><td style="padding:12px;text-align:right;border-bottom:1px solid #eee;font-weight:600;">${billingUnits.toLocaleString('en-IN', {maximumFractionDigits: 2})}</td></tr>
							<tr><td style="padding:12px;border-bottom:1px solid #eee;color:#475569;">Base Energy Charge</td><td style="padding:12px;text-align:right;border-bottom:1px solid #eee;">₹${industrialCharges.toLocaleString('en-IN', {maximumFractionDigits: 2})}</td></tr>
							<tr><td style="padding:12px;border-bottom:1px solid #eee;color:#475569;">Wheeling Charge</td><td style="padding:12px;text-align:right;border-bottom:1px solid #eee;">₹${totalWheeling.toLocaleString('en-IN', {maximumFractionDigits: 2})}</td></tr>
							<tr><td style="padding:12px;border-bottom:1px solid #eee;color:#475569;">FAC Charge</td><td style="padding:12px;text-align:right;border-bottom:1px solid #eee;">₹${totalFAC.toLocaleString('en-IN', {maximumFractionDigits: 2})}</td></tr>
							<tr><td style="padding:12px;border-bottom:1px solid #eee;color:#475569;">TOD Tariff Adjustment</td><td style="padding:12px;text-align:right;border-bottom:1px solid #eee;">₹${netTOD.toLocaleString('en-IN', {maximumFractionDigits: 2})}</td></tr>
							<tr><td style="padding:12px;border-bottom:1px solid #eee;color:#475569;">Demand Charges (kVA)</td><td style="padding:12px;text-align:right;border-bottom:1px solid #eee;">₹${primaryDemandCharge.toLocaleString('en-IN', {maximumFractionDigits: 2})}</td></tr>
							${excessDemandCharges > 0 ? `<tr><td style="padding:12px;border-bottom:1px solid #eee;color:#475569;">Charges For Excess Demand</td><td style="padding:12px;text-align:right;border-bottom:1px solid #eee;">₹${excessDemandCharges.toLocaleString('en-IN', {maximumFractionDigits: 2})}</td></tr>` : ''}
							<tr><td style="padding:12px;border-bottom:1px solid #eee;color:#475569;">Electricity Duty (${electricityDutyPct}%)</td><td style="padding:12px;text-align:right;border-bottom:1px solid #eee;">₹${totalElectricityDuty.toLocaleString('en-IN', {maximumFractionDigits: 2})}</td></tr>
							<tr><td style="padding:12px;border-bottom:1px solid #eee;color:#475569;">Tax on Sale</td><td style="padding:12px;text-align:right;border-bottom:1px solid #eee;">₹${totalTaxOnSale.toLocaleString('en-IN', {maximumFractionDigits: 2})}</td></tr>
							<tr style="background:#1e293b;"><td style="padding:16px;color:#fff;font-weight:bold;font-size:16px;">Total Billed Amount</td><td style="padding:16px;color:#10b981;text-align:right;font-weight:bold;font-size:18px;">₹${grandTotal.toLocaleString('en-IN', {maximumFractionDigits: 2})}</td></tr>
						</table>
					</div>
					<div style="padding:16px;text-align:center;font-size:12px;color:#64748b;">
						This is an automated summary generated based on your dashboard's active tariff configuration. For exact Time-of-Day (TOD) penalties and itemized graphs, please export the PDF manually via the Dashboard.
					</div>
				</div>
			`;
		}

		// 3. Dispatch Email
		const mailOptions = {
			from: `"Energy Dashboard" <${config.mailer.from}>`,
			to: recipientEmail,
			subject: subject,
			html: htmlBody,
			attachments: attachments
		};

		const info = await transporter.sendMail(mailOptions);
		log.info(`[BillMailer] Energy report sent to ${recipientEmail} successfully (ReportID: ${reportId || 'AUTO'}) — ${info.response}`);

	} catch (error) {
		log.error(`[BillMailer] Failed to send monthly bill: ${error.message}`);
		throw error;
	}
}

module.exports = { sendMonthlyBill, initScheduler, initAllSchedulers };
