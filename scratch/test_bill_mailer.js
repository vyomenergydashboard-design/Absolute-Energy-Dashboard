const nodemailer = require('nodemailer');
nodemailer.createTransport = () => ({
	sendMail: async (options) => {
		console.log('--- Mock sendMail called ---');
		console.log('Subject:', options.subject);
		console.log('To:', options.to);
		console.log('HTML Body length:', options.html.length);
		console.log('\n--- EMAIL HTML CONTENT ---');
		console.log(options.html);
		console.log('---------------------------');
		return { response: 'Mock sent successfully' };
	}
});

const config = require('../src/server/config');
config.mailer = {
	method: 'secure-smtp',
	smtp: 'localhost',
	port: 465,
	from: 'sender@oed.com',
	to: 'recipient@oed.com'
};

const { getConnection } = require('../src/server/db');
const { sendMonthlyBill } = require('../src/server/services/billMailer');

async function test() {
	const db = getConnection();
	try {
		console.log('Updating settings to test custom range June 1 - June 4...');
		const settingsRow = await db.one("SELECT value FROM global_settings WHERE key = 'dashboard_settings'");
		const settings = typeof settingsRow.value === 'string' ? JSON.parse(settingsRow.value) : settingsRow.value;
		
		const originalSettings = { ...settings };
		
		settings.reportDateRange = 'custom_range';
		settings.reportCustomStartDate = '2026-06-01';
		settings.reportCustomEndDate = '2026-06-04';
		
		await db.none("UPDATE global_settings SET value = $1 WHERE key = 'dashboard_settings'", [JSON.stringify(settings)]);
		
		console.log('Starting automated bill mailer test run for custom range...');
		await sendMonthlyBill();
		
		// Restore original settings
		console.log('Restoring original settings...');
		await db.none("UPDATE global_settings SET value = $1 WHERE key = 'dashboard_settings'", [JSON.stringify(originalSettings)]);
		
		console.log('Bill mailer test run finished successfully.');
	} catch (e) {
		console.error('Error during test run:', e);
	}
	process.exit(0);
}

test();
