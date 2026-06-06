const { getConnection } = require('../src/server/db');

function calculateTOD_Old(startDate, endDate) {
	const startLocal = new Date(`${startDate}T00:00:00+05:30`);
	const endLocal = new Date(`${endDate}T00:00:00+05:30`);
	let currentDate = new Date(startLocal.getTime());
	const datesCalculated = [];

	while (currentDate.getTime() <= endLocal.getTime()) {
		const year = currentDate.getFullYear();
		const month = String(currentDate.getMonth() + 1).padStart(2, '0');
		const day = String(currentDate.getDate()).padStart(2, '0');
		datesCalculated.push(`${year}-${month}-${day}`);
		currentDate = new Date(currentDate.getTime() + 24 * 3600 * 1000);
	}
	return datesCalculated;
}

function calculateTOD_New(startDate, endDate) {
	const startLocal = new Date(`${startDate}T00:00:00+05:30`);
	const endLocal = new Date(`${endDate}T00:00:00+05:30`);
	let currentDate = new Date(startLocal.getTime());
	const datesCalculated = [];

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
		datesCalculated.push(`${year}-${month}-${day}`);
		currentDate = new Date(currentDate.getTime() + 24 * 3600 * 1000);
	}
	return datesCalculated;
}

console.log('--- RUNNING WITH UTC TIMEZONE ---');
console.log('Old logic calculated dates:', calculateTOD_Old('2026-06-01', '2026-06-04'));
console.log('New logic calculated dates:', calculateTOD_New('2026-06-01', '2026-06-04'));
