const { getConnection } = require('../db');
const nodemailer = require('nodemailer');
const config = require('../config');
const { log } = require('../log');
const moment = require('moment-timezone');

let alertInterval = null;
let lastEmailSentTime = 0;
const EMAIL_COOLDOWN = 1 * 60 * 60 * 1000; // 1 hour cooldown to prevent email spam
let isOfflineState = false;

async function getTransporter() {
	if (!config.mailer || config.mailer.method === 'none' || !config.mailer.method) return null;
	if (config.mailer.method !== 'secure-smtp') return null;

	return nodemailer.createTransport({
		host: config.mailer.smtp,
		port: config.mailer.port,
		secure: true,
		auth: {
			user: config.mailer.ident,
			pass: config.mailer.credential
		}
	});
}

async function sendMqttOfflineAlertEmail(sourceName, lastSeenTime, alertIntervalMinutes, reportRecipientEmail) {
	const transporter = await getTransporter();
	if (!transporter) return;

	const recipientEmail = reportRecipientEmail || config.mailer.to;
	if (!recipientEmail) return;

	const formattedTime = lastSeenTime 
		? moment.tz(lastSeenTime, 'Asia/Kolkata').format('DD/MM/YYYY, hh:mm:ss A') 
		: 'Never';
	const org = config.mailer.org || 'OED';
	const subject = `[🚨 ALERT] [${org}] MQTT Data Stream Offline!`;

	const html = `
		<div style="font-family:Arial,sans-serif;max-width:560px;margin:auto;border:1px solid #ef4444;border-radius:8px;overflow:hidden;box-shadow: 0 4px 6px rgba(0,0,0,0.1);">
			<div style="background:#ef4444;padding:20px 24px;color:#ffffff;">
				<h2 style="margin:0;font-size:20px;">🚨 MQTT Stream Offline</h2>
				<p style="margin:4px 0 0;font-size:13px;opacity:0.9;">${org} Energy Dashboard Alert</p>
			</div>
			<div style="padding:24px;background:#fdf2f2;">
				<p style="margin:0 0 16px;color:#9b1c1c;font-size:15px;font-weight:bold;">
					Warning: No incoming data has been detected from your active MQTT source!
				</p>
				<table style="width:100%;border-collapse:collapse;font-size:14px;background:#ffffff;border-radius:6px;overflow:hidden;border:1px solid #f3f4f6;">
					<tr style="border-bottom:1px solid #f3f4f6;">
						<td style="padding:12px 10px;color:#6b7280;width:40%;">Active Source</td>
						<td style="padding:12px 10px;color:#111827;font-weight:600;">${sourceName}</td>
					</tr>
					<tr style="border-bottom:1px solid #f3f4f6;">
						<td style="padding:12px 10px;color:#6b7280;">Status</td>
						<td style="padding:12px 10px;color:#ef4444;font-weight:bold;">OFFLINE</td>
					</tr>
					<tr>
						<td style="padding:12px 10px;color:#6b7280;">Last Telemetry Seen</td>
						<td style="padding:12px 10px;color:#111827;">${formattedTime} (IST)</td>
					</tr>
				</table>
				<p style="margin:20px 0 0;font-size:12px;color:#9ca3af;line-height:1.4;">
					This email is generated automatically because the inactive interval has exceeded ${alertIntervalMinutes} minutes. Please verify your MQTT Broker URL, credentials, topic subscriptions, and broker connection.
				</p>
			</div>
		</div>
	`;

	const mailOptions = {
		from: config.mailer.from,
		to: recipientEmail,
		subject,
		html
	};

	try {
		const info = await transporter.sendMail(mailOptions);
		log.info(`[MQTT Alert] Email alert sent successfully to ${recipientEmail} — ${info.response}`);
	} catch (err) {
		log.error(`[MQTT Alert] Failed to send email alert: ${err.message}`);
	}
}

async function sendMqttOnlineAlertEmail(sourceName, reportRecipientEmail) {
	const transporter = await getTransporter();
	if (!transporter) return;

	const recipientEmail = reportRecipientEmail || config.mailer.to;
	if (!recipientEmail) return;

	const org = config.mailer.org || 'OED';
	const subject = `[✅ RESOLVED] [${org}] MQTT Data Stream Online`;

	const html = `
		<div style="font-family:Arial,sans-serif;max-width:560px;margin:auto;border:1px solid #10b981;border-radius:8px;overflow:hidden;box-shadow: 0 4px 6px rgba(0,0,0,0.1);">
			<div style="background:#10b981;padding:20px 24px;color:#ffffff;">
				<h2 style="margin:0;font-size:20px;">✅ MQTT Stream Online</h2>
				<p style="margin:4px 0 0;font-size:13px;opacity:0.9;">${org} Energy Dashboard Alert</p>
			</div>
			<div style="padding:24px;background:#ecfdf5;">
				<p style="margin:0 0 16px;color:#065f46;font-size:15px;font-weight:bold;">
					Good News: Incoming data has been detected from your active MQTT source!
				</p>
				<table style="width:100%;border-collapse:collapse;font-size:14px;background:#ffffff;border-radius:6px;overflow:hidden;border:1px solid #f3f4f6;">
					<tr style="border-bottom:1px solid #f3f4f6;">
						<td style="padding:12px 10px;color:#6b7280;width:40%;">Active Source</td>
						<td style="padding:12px 10px;color:#111827;font-weight:600;">${sourceName}</td>
					</tr>
					<tr style="border-bottom:1px solid #f3f4f6;">
						<td style="padding:12px 10px;color:#6b7280;">Status</td>
						<td style="padding:12px 10px;color:#10b981;font-weight:bold;">ONLINE</td>
					</tr>
					<tr>
						<td style="padding:12px 10px;color:#6b7280;">Time Restored</td>
						<td style="padding:12px 10px;color:#111827;">${moment().tz('Asia/Kolkata').format('DD/MM/YYYY, hh:mm:ss A')} (IST)</td>
					</tr>
				</table>
				<p style="margin:20px 0 0;font-size:12px;color:#9ca3af;line-height:1.4;">
					This email is generated automatically because the MQTT stream has resumed sending data.
				</p>
			</div>
		</div>
	`;

	const mailOptions = {
		from: config.mailer.from,
		to: recipientEmail,
		subject,
		html
	};

	try {
		const info = await transporter.sendMail(mailOptions);
		log.info(`[MQTT Alert] Online email alert sent successfully to ${recipientEmail} — ${info.response}`);
	} catch (err) {
		log.error(`[MQTT Alert] Failed to send online email alert: ${err.message}`);
	}
}

async function checkMqttStatus() {
	try {
		const db = getConnection();

		// 1. Get the active MQTT source
		const activeRow = await db.oneOrNone(
			`SELECT value FROM global_settings WHERE key = 'active_mqtt_source_id'`
		);
		if (!activeRow || !activeRow.value) return;
		const activeId = parseInt(activeRow.value, 10);

		const activeSource = await db.oneOrNone(
			`SELECT * FROM mqtt_sources WHERE id = $1`, [activeId]
		);
		if (!activeSource || !activeSource.broker_url) return;

		// Read the configured interval from dashboard_settings
		const dsRow = await db.oneOrNone(`SELECT value FROM global_settings WHERE key = 'dashboard_settings'`);
		let alertIntervalMinutes = 15;
		let reportRecipientEmail = null;
		if (dsRow && dsRow.value) {
			try {
				const ds = JSON.parse(dsRow.value);
				if (ds.mqttOfflineAlertIntervalMinutes) {
					alertIntervalMinutes = Number(ds.mqttOfflineAlertIntervalMinutes);
				}
				if (ds.reportRecipientEmail) {
					reportRecipientEmail = ds.reportRecipientEmail;
				}
			} catch(e) {}
		}

		// 2. Query the latest reading timestamp for meters of this source using an index-optimized query
		const latestReadingRow = await db.oneOrNone(`
			SELECT r.start_timestamp as last_time
			FROM readings r
			JOIN meters m ON r.meter_id = m.id
			WHERE m.mqtt_source_id = $1 AND m.enabled = true
			ORDER BY r.start_timestamp DESC
			LIMIT 1
		`, [activeId]);

		const lastTime = latestReadingRow ? latestReadingRow.last_time : null;
		
		let lastTimeIST = null;
		if (lastTime) {
			// DB timestamps are stored as 'timestamp with time zone', so pg-promise returns a Moment object mapped to UTC.
			// Clone it and shift the display timezone to IST so the email displays the correct time, without shifting the absolute unix time.
			lastTimeIST = lastTime.clone().tz('Asia/Kolkata');
		}

		const thresholdMs = alertIntervalMinutes * 60 * 1000;
		const sourceName = activeSource.topic || activeSource.broker_url;

		let offline = false;
		if (!lastTimeIST) {
			offline = true;
		} else {
			const lastTimeMs = lastTimeIST.valueOf();
			const diff = Date.now() - lastTimeMs;
			if (diff > thresholdMs) {
				offline = true;
			}
		}

		if (offline) {
			if (!isOfflineState) {
				isOfflineState = true;
				log.alarm(`[MQTT Alert] Alert Triggered! Active MQTT source "${sourceName}" is offline. Last seen: ${lastTimeIST ? lastTimeIST.format() : 'Never'}`);
			}

			// Send email with 1 hour cooldown limit
			const now = Date.now();
			if (now - lastEmailSentTime > EMAIL_COOLDOWN) {
				lastEmailSentTime = now;
				sendMqttOfflineAlertEmail(sourceName, lastTimeIST, alertIntervalMinutes, reportRecipientEmail);
			}
		} else {
			if (isOfflineState) {
				isOfflineState = false;
				lastEmailSentTime = 0;
				log.alarm(`[MQTT Alert] Alert Cleared! Active MQTT source "${sourceName}" is back online.`);
				sendMqttOnlineAlertEmail(sourceName, reportRecipientEmail);
			}
		}
	} catch (err) {
		log.error(`[MQTT Alert] Status check failed: ${err.message}`);
	}
}

function startMqttAlertService() {
	if (alertInterval) {
		clearInterval(alertInterval);
	}
	// Check immediately and then every 60 seconds
	checkMqttStatus();
	alertInterval = setInterval(checkMqttStatus, 60000);
	log.info('[MQTT Alert] Service started (checking every 60 seconds, 15min threshold).');
}

module.exports = {
	startMqttAlertService,
	checkMqttStatus
};
