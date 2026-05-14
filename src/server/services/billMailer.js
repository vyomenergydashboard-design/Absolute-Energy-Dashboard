const nodemailer = require('nodemailer');
const cron = require('node-cron');
const config = require('../config');
const { getConnection } = require('../db');
const { log } = require('../log');

let activeCronJob = null;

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

function initScheduler(settings) {
    if (activeCronJob) {
        activeCronJob.stop();
        activeCronJob = null;
    }
    
    // Only schedule if we have a recipient and mailer is configured
    if (!settings.reportRecipientEmail || !config.mailer || config.mailer.method === 'none') {
        log.info('[Cron] Automated report mailer disabled (no recipients or mailer not configured).');
        return;
    }

    const scheduleMode = settings.reportSchedule || 'monthly_1st';
    const cronStr = getCronString(scheduleMode, settings);

    activeCronJob = cron.schedule(cronStr, () => {
        log.info('[Cron] Running automated report mailer...');
        sendMonthlyBill().catch(err => {
            log.error('[Cron] Automated bill error:', err);
        });
    });
    log.info(`[Cron] Automated report email scheduled (${scheduleMode}) with cron: ${cronStr}`);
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

async function sendMonthlyBill(reportId = null) {
	const transporter = getTransporter();
	if (!transporter) {
		log.info('[BillMailer] Mailer not configured — skipping monthly bill email.');
		return;
	}

	try {
		const db = getConnection();
		
		// 1. Fetch dashboard settings for the recipient email
		const settingsRow = await db.oneOrNone(
			"SELECT value FROM global_settings WHERE key = 'dashboard_settings'"
		);
		let settings = {};
		if (settingsRow && settingsRow.value) {
			try { 
				settings = typeof settingsRow.value === 'string' ? JSON.parse(settingsRow.value) : settingsRow.value; 
			} catch (e) { /* ignore */ }
		}
		
		const recipientEmail = settings.reportRecipientEmail || config.mailer.to;
		if (!recipientEmail) {
			log.error('[BillMailer] No recipient email configured in settings or environment.');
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
				<div style="font-family:Arial,sans-serif;max-width:600px;margin:auto;border:1px solid #e5e7eb;border-radius:12px;overflow:hidden;box-shadow:0 4px 6px -1px rgba(0,0,0,0.1);">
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
			
            let dateWhereClause = '';
            let reportPeriodName = '';

            switch(settings.reportDateRange) {
                case 'last_30_days':
                    dateWhereClause = "r.start_timestamp >= (current_date - interval '30 days') AND r.start_timestamp < current_date";
                    reportPeriodName = 'Last 30 Days';
                    break;
                case 'last_7_days':
                    dateWhereClause = "r.start_timestamp >= (current_date - interval '7 days') AND r.start_timestamp < current_date";
                    reportPeriodName = 'Last 7 Days';
                    break;
                case 'yesterday':
                    dateWhereClause = "r.start_timestamp >= (current_date - interval '1 day') AND r.start_timestamp < current_date";
                    reportPeriodName = 'Yesterday';
                    break;
                case 'custom_range':
                    if (settings.reportCustomStartDate && settings.reportCustomEndDate) {
                        dateWhereClause = `r.start_timestamp >= '${settings.reportCustomStartDate}T00:00:00Z' AND r.start_timestamp <= '${settings.reportCustomEndDate}T23:59:59Z'`;
                        reportPeriodName = `${settings.reportCustomStartDate} to ${settings.reportCustomEndDate}`;
                        break;
                    }
                    // fallback to previous month if dates are missing
                case 'previous_month':
                default: {
                    const lastMonth = new Date();
                    lastMonth.setDate(0); // Go to last day of previous month
                    reportPeriodName = lastMonth.toLocaleString('default', { month: 'long', year: 'numeric' });
                    dateWhereClause = "r.start_timestamp >= date_trunc('month', current_date - interval '1 month') AND r.start_timestamp < date_trunc('month', current_date)";
                    break;
                }
            }

			// We must find the difference between max and min reading for the target report meter (kVAh for accurate billing)
            const reportMeterId = settings.reportMeterId || 16;
            let kvahMeterId = reportMeterId;
            
            if (settings.reportKvahMeterId) {
                kvahMeterId = settings.reportKvahMeterId;
            } else {
                const mainMeter = await db.oneOrNone('SELECT identifier FROM meters WHERE id = $1', [reportMeterId]);
                if (mainMeter && mainMeter.identifier) {
                    const basePathMatch = mainMeter.identifier.match(/^(.*\/)/);
                    const basePath = basePathMatch ? basePathMatch[1] : mainMeter.identifier.replace(/kwh.*$/i, '');
                    const kvahRow = await db.oneOrNone(`
                        SELECT id FROM meters 
                        WHERE identifier ILIKE $1 
                        AND id != $2 
                        AND identifier ILIKE '%kvah%' 
                        LIMIT 1
                    `, [basePath + '%', reportMeterId]);
                    if (kvahRow) kvahMeterId = kvahRow.id;
                }
            }

			const stats = await db.oneOrNone(`
				SELECT COALESCE(SUM(diff), 0) as total_units FROM (
					SELECT 
						MAX(r.reading) - MIN(r.reading) as diff
					FROM readings r 
					WHERE ${dateWhereClause}
					  AND r.meter_id = $1
				) sub
			`, [kvahMeterId]);

			const totalUnits = stats?.total_units || 0;
            
            // Replicate the perfect calculations from ReportsPage.tsx
            const rateHistory = settings.rateHistory || [];
            const rateConfig = rateHistory.length > 0 ? rateHistory[0] : null; // Use latest rate
            
            const energyRate = rateConfig ? (rateConfig.energyRate || 7.76) : 7.76;
            const wheelingRate = rateConfig ? (rateConfig.wheelingRate || 1.39) : 1.39;
            const facRate = rateConfig ? (rateConfig.facRate || 0.30) : 0.30;
            const electricityDutyPct = rateConfig ? (rateConfig.electricityDuty || 7.5) : 7.5;
            const taxOnSaleRate = rateConfig ? (rateConfig.taxOnSale || 0.29) : 0.29;
            const demandChargeRate = rateConfig ? (rateConfig.demandChargeRate || 400) : 400;
            const billedDemand = rateConfig ? (rateConfig.billedDemand ?? 8) : 8;

            const baseEnergyCharge = totalUnits * energyRate;
            const wheelingCharge = totalUnits * wheelingRate;
            const facCharge = totalUnits * facRate;
            const demandCharge = billedDemand * demandChargeRate;
            
            const totalEnergyCharges = baseEnergyCharge + wheelingCharge + facCharge + demandCharge;
            const duty = totalEnergyCharges * (electricityDutyPct / 100);
            const tax = totalUnits * taxOnSaleRate;
            
            const grandTotal = totalEnergyCharges + duty + tax;

			subject = `Energy Summary - ${reportPeriodName}`;
			htmlBody = `
				<div style="font-family:Arial,sans-serif;max-width:640px;margin:auto;border:1px solid #e5e7eb;border-radius:12px;overflow:hidden;">
					<div style="background:linear-gradient(135deg,#1e293b 0%,#0f172a 100%);padding:28px 32px;">
						<h2 style="color:#ffffff;margin:0;font-size:22px;">⚡ Automated Energy Report</h2>
						<p style="color:#94a3b8;margin:8px 0 0;font-size:14px;">Summary for ${reportPeriodName}</p>
					</div>
					<div style="padding:28px 32px;background:#f8fafc;">
						<table style="width:100%;border-collapse:collapse;font-size:14px;background:#fff;border-radius:8px;overflow:hidden;border:1px solid #e5e7eb;">
							<tr><td style="padding:12px;border-bottom:1px solid #eee;color:#475569;">Total Consumption (kVAh)</td><td style="padding:12px;text-align:right;border-bottom:1px solid #eee;font-weight:600;">${totalUnits.toLocaleString('en-IN', {maximumFractionDigits: 2})}</td></tr>
							<tr><td style="padding:12px;border-bottom:1px solid #eee;color:#475569;">Base Energy Charge</td><td style="padding:12px;text-align:right;border-bottom:1px solid #eee;">₹${baseEnergyCharge.toLocaleString('en-IN', {maximumFractionDigits: 2})}</td></tr>
							<tr><td style="padding:12px;border-bottom:1px solid #eee;color:#475569;">Wheeling Charge</td><td style="padding:12px;text-align:right;border-bottom:1px solid #eee;">₹${wheelingCharge.toLocaleString('en-IN', {maximumFractionDigits: 2})}</td></tr>
							<tr><td style="padding:12px;border-bottom:1px solid #eee;color:#475569;">FAC Charge</td><td style="padding:12px;text-align:right;border-bottom:1px solid #eee;">₹${facCharge.toLocaleString('en-IN', {maximumFractionDigits: 2})}</td></tr>
							<tr><td style="padding:12px;border-bottom:1px solid #eee;color:#475569;">Demand Charges (kVA)</td><td style="padding:12px;text-align:right;border-bottom:1px solid #eee;">₹${demandCharge.toLocaleString('en-IN', {maximumFractionDigits: 2})}</td></tr>
							<tr><td style="padding:12px;border-bottom:1px solid #eee;color:#475569;">Electricity Duty (${electricityDutyPct}%)</td><td style="padding:12px;text-align:right;border-bottom:1px solid #eee;">₹${duty.toLocaleString('en-IN', {maximumFractionDigits: 2})}</td></tr>
							<tr><td style="padding:12px;border-bottom:1px solid #eee;color:#475569;">Tax on Sale</td><td style="padding:12px;text-align:right;border-bottom:1px solid #eee;">₹${tax.toLocaleString('en-IN', {maximumFractionDigits: 2})}</td></tr>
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

module.exports = { sendMonthlyBill, initScheduler };
