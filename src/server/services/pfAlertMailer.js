/* Low Power Factor Alert Mailer
 * Sends an email alert whenever a meter's power factor drops below threshold (< 0.95).
 * Uses nodemailer transport configured in config.js. Includes a 30-min cooldown window per meter.
 */

const nodemailer = require('nodemailer');
const config = require('../config');
const { log } = require('../log');
const moment = require('moment-timezone');

// Cooldown map: meterId -> lastAlertTimestamp (in ms)
const lastAlertTimes = new Map();
const COOLDOWN_MS = 30 * 60 * 1000; // 30 minutes

/**
 * Send a low power factor alert email.
 * @param {string} meterName    - Display name of the meter.
 * @param {number} meterId      - ID of the meter.
 * @param {number} pfValue      - Recorded power factor value (< 0.95).
 * @param {number} threshold    - Target threshold (e.g. 0.95).
 * @param {string} customRecipient - Optional custom recipient email.
 * @param {Date}   timestamp    - Timestamp of reading.
 */
async function sendPfAlertNotification(meterName, meterId, pfValue, threshold = 0.95, customRecipient, timestamp = new Date(), cooldownMinutes = 30, intervalMinutes = 15, evalDetails = '') {
	// Check cooldown to avoid spamming user
	const now = Date.now();
	const lastSent = lastAlertTimes.get(meterId) || 0;
	const cooldownMs = (Number(cooldownMinutes) || 30) * 60 * 1000;
	if (now - lastSent < cooldownMs) {
		log.info(`[PfAlertMailer] Skipping alert for meter "${meterName}" (ID ${meterId}) — within ${cooldownMinutes || 30} min cooldown window.`);
		return;
	}

	// Skip if mailer is not configured
	if (!config.mailer || config.mailer.method === 'none' || !config.mailer.method) {
		return;
	}

	const recipient = customRecipient || config.mailer.to;
	if (!recipient || !config.mailer.from) {
		return;
	}

	let transporter;
	try {
		if (config.mailer.method === 'secure-smtp') {
			transporter = nodemailer.createTransport({
				host: config.mailer.smtp,
				port: config.mailer.port,
				secure: true,
				auth: {
					user: config.mailer.ident,
					pass: config.mailer.credential
				}
			});
		} else {
			return;
		}
	} catch (err) {
		log.error(`[PfAlertMailer] Failed to create transporter: ${err.message}`);
		return;
	}

	const formattedTime = moment(timestamp).tz('Asia/Kolkata').format('DD/MM/YYYY, hh:mm:ss A');
	const org = config.mailer.org || 'Absolute Energy';
	const deficit = (threshold - pfValue).toFixed(4);

	const subject = `⚠️ [${org}] Sustained Low Power Factor Alert: ${meterName} avg dropped to ${pfValue.toFixed(3)}`;

	const html = `
		<div style="font-family:'Segoe UI',Arial,sans-serif;max-width:600px;margin:auto;border:1px solid #e5e7eb;border-radius:10px;overflow:hidden;box-shadow:0 4px 12px rgba(0,0,0,0.05);">
			<div style="background:linear-gradient(135deg, #dc2626, #991b1b);padding:24px;color:#ffffff;">
				<h2 style="margin:0;font-size:20px;font-weight:700;display:flex;align-items:center;gap:8px;">
					⚠️ Sustained Low Power Factor Alert
				</h2>
				<p style="margin:6px 0 0;font-size:13px;opacity:0.9;">${org} Dashboard Monitoring System</p>
			</div>

			<div style="padding:24px;background:#ffffff;color:#1e293b;">
				<div style="background:#fef2f2;border-left:4px solid #ef4444;padding:14px;border-radius:4px;margin-bottom:20px;">
					<strong style="color:#991b1b;font-size:14px;">Warning: Sustained Power Factor Below Threshold</strong>
					<p style="margin:4px 0 0;font-size:13px;color:#7f1d1d;">
						Meter <strong>${meterName}</strong> recorded a sustained average Power Factor of <strong style="font-size:15px;color:#dc2626;">${pfValue.toFixed(3)}</strong> over the last <strong>${intervalMinutes} minutes</strong> (Threshold: ${threshold}).
					</p>
				</div>

				<table style="width:100%;border-collapse:collapse;margin:16px 0;font-size:13px;">
					<tr style="border-bottom:1px solid #f1f5f9;">
						<td style="padding:10px 0;color:#64748b;font-weight:600;">Meter Identifier:</td>
						<td style="padding:10px 0;text-align:right;font-weight:700;color:#0f172a;">${meterName} (ID: ${meterId})</td>
					</tr>
					<tr style="border-bottom:1px solid #f1f5f9;">
						<td style="padding:10px 0;color:#64748b;font-weight:600;">Evaluation Interval:</td>
						<td style="padding:10px 0;text-align:right;font-weight:700;color:#0f172a;">${intervalMinutes} Minutes Average</td>
					</tr>
					<tr style="border-bottom:1px solid #f1f5f9;">
						<td style="padding:10px 0;color:#64748b;font-weight:600;">Average Power Factor:</td>
						<td style="padding:10px 0;text-align:right;font-weight:700;color:#dc2626;">${pfValue.toFixed(4)}</td>
					</tr>
					<tr style="border-bottom:1px solid #f1f5f9;">
						<td style="padding:10px 0;color:#64748b;font-weight:600;">Configured Threshold:</td>
						<td style="padding:10px 0;text-align:right;font-weight:600;">${threshold}</td>
					</tr>
					<tr style="border-bottom:1px solid #f1f5f9;">
						<td style="padding:10px 0;color:#64748b;font-weight:600;">Deficit Below Threshold:</td>
						<td style="padding:10px 0;text-align:right;font-weight:700;color:#b91c1c;">-${deficit}</td>
					</tr>
					${evalDetails ? `
					<tr style="border-bottom:1px solid #f1f5f9;">
						<td style="padding:10px 0;color:#64748b;font-weight:600;">Interval Summary:</td>
						<td style="padding:10px 0;text-align:right;font-weight:600;color:#334155;">${evalDetails}</td>
					</tr>` : ''}
					<tr>
						<td style="padding:10px 0;color:#64748b;font-weight:600;">Timestamp (IST):</td>
						<td style="padding:10px 0;text-align:right;font-weight:600;">${formattedTime}</td>
					</tr>
				</table>

				<div style="margin-top:24px;padding-top:16px;border-top:1px solid #e2e8f0;text-align:center;">
					<p style="font-size:12px;color:#64748b;margin-bottom:12px;">Sustained operation below ${threshold} PF may incur utility penalty charges on your energy bill.</p>
				</div>
			</div>

			<div style="background:#f8fafc;padding:16px 24px;text-align:center;font-size:12px;color:#94a3b8;border-top:1px solid #e2e8f0;">
				This is an automated alert generated by Absolute Energy Dashboard (Repeat Cooldown: ${cooldownMinutes}m).
			</div>
		</div>
	`;

	const mailOptions = {
		from: `"${org}" <${config.mailer.from}>`,
		to: recipient,
		subject: subject,
		html: html
	};

	try {
		const info = await transporter.sendMail(mailOptions);
		lastAlertTimes.set(meterId, now);
		log.info(`[PfAlertMailer] Sustained Low PF alert sent for meter "${meterName}" (${pfValue.toFixed(3)}) to ${recipient} — ${info.response}`);
	} catch (err) {
		log.error(`[PfAlertMailer] Failed to send Low PF alert: ${err.message}`);
	}
}

module.exports = { sendPfAlertNotification };
