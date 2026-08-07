import * as React from 'react';
import { useAppSelector } from '../../../redux/reduxHooks';
import { selectTheme } from '../../../redux/slices/appStateSlice';
import { selectCurrentUserProfile } from '../../../redux/slices/currentUserSlice';
import { preferencesApi } from '../../../redux/api/preferencesApi';
import { useDashboardSettings } from '../../../hooks/useDashboardSettings';
import { selectAllMeters } from '../../../redux/api/metersApi';
import { defaultAdminState } from '../../../redux/slices/adminSlice';
import TooltipHelpComponent from '../../TooltipHelpComponent';
import '../../dashboard.css';

const METER_ID = 16;
const GRAPHIC_UNIT_ID = 6; // kWh

const TOD_ZONES = [
	{ name: 'Night', time: '22:00 - 06:00', rate: -1.5, badge: 'Off-Peak', badgeClass: 'b-offpeak' },
	{ name: 'Morning', time: '06:00 - 09:00', rate: 0, badge: 'Normal', badgeClass: 'b-normal' },
	{ name: 'Peak Early', time: '09:00 - 12:00', rate: 0.8, badge: 'Peak', badgeClass: 'b-peak' },
	{ name: 'Evening', time: '12:00 - 18:00', rate: 0, badge: 'Normal', badgeClass: 'b-normal' },
	{ name: 'Peak Late', time: '18:00 - 22:00', rate: 1.1, badge: 'Peak', badgeClass: 'b-peak' }
];

function getTODZone(hour: number) {
	if (hour >= 22 || hour < 6) return 'Night';
	if (hour >= 6 && hour < 9) return 'Morning';
	if (hour >= 9 && hour < 12) return 'Peak Early';
	if (hour >= 12 && hour < 18) return 'Evening';
	return 'Peak Late';
}

function preprocessData(data: any[]) {
	return data.sort((a: any, b: any) => a.startTimestamp - b.startTimestamp);
}

function getRateForTimestamp(timestamp: number, rateHistory: any[]) {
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

function getActiveMs(t: number): number {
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

const kolkataFormatter = new Intl.DateTimeFormat('en-IN', {
	timeZone: 'Asia/Kolkata',
	year: 'numeric',
	month: '2-digit',
	day: '2-digit',
	hour: '2-digit',
	minute: '2-digit',
	second: '2-digit',
	hour12: true
});

function formatKolkata(ts: number | Date): string {
	return kolkataFormatter.format(typeof ts === 'number' ? new Date(ts) : ts);
}

function getInterpolatedReading(data: any[], targetTs: number) {
	if (!data || data.length === 0) return null;

	let low = 0;
	let high = data.length - 1;
	let prev: any = null;
	let next: any = null;

	while (low <= high) {
		const mid = (low + high) >> 1;
		const midTs = data[mid].startTimestamp;
		if (midTs === targetTs) {
			return data[mid];
		}
		if (midTs < targetTs) {
			prev = data[mid];
			low = mid + 1;
		} else {
			next = data[mid];
			high = mid - 1;
		}
	}

	// Case 1: Target is bracketed by two readings — interpolate only if gap is small.
	// If gap > 3h the meter was offline across this boundary; fall through to proximity checks.
	if (prev && next) {
		const timeDiff = next.startTimestamp - prev.startTimestamp;
		if (timeDiff <= 3 * 3600 * 1000) {
			const valDiff = next.reading - prev.reading;
			const activeTimeDiff = getActiveMs(next.startTimestamp) - getActiveMs(prev.startTimestamp);
			let interpolatedValue: number;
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
	meterData: any[],
	kvahDataRaw: any[],
	startDate: string,
	endDate: string,
	rateHistory: any[],
	useKvah: boolean
) {
	const bucketMap: Record<string, { kwh: number, kvah: number, start: number | null, end: number | null, baseCharges: number, todCharges: number, totalCharges: number }> = {};
	TOD_ZONES.forEach(z => (bucketMap[z.name] = { kwh: 0, kvah: 0, start: null, end: null, baseCharges: 0, todCharges: 0, totalCharges: 0 }));

	const startTs = new Date(`${startDate}T00:00:00+05:30`).getTime();

	const rateConfig = getRateForTimestamp(startTs, rateHistory);
	const todRates = rateConfig?.todRates;
	const energyRate = rateConfig ? rateConfig.energyRate : 7.76;
	const wheelingRate = rateConfig ? rateConfig.wheelingRate : 1.39;
	const facRate = rateConfig ? rateConfig.facRate : 0.30;
	const electricityDutyPct = rateConfig ? rateConfig.electricityDuty : 7.5;
	const taxOnSaleRate = rateConfig ? rateConfig.taxOnSale : 0.29;
	let currentTariffCategory = rateConfig?.tariffCategory || 'Industrial (LT-V B II)';
	let currentContractDemand = rateConfig?.contractDemand || 100;
	let currentDemandChargeRate = rateConfig?.demandChargeRate || 400;
	let currentBilledDemand = rateConfig?.billedDemand ?? 8;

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
		const year = parts.find(p => p.type === 'year')!.value;
		const month = parts.find(p => p.type === 'month')!.value;
		const day = parts.find(p => p.type === 'day')!.value;

		let prevDate = new Date(currentDate.getTime() - 24 * 3600 * 1000);
		const pParts = formatter.formatToParts(prevDate);
		const pYear = pParts.find(p => p.type === 'year')!.value;
		const pMonth = pParts.find(p => p.type === 'month')!.value;
		const pDay = pParts.find(p => p.type === 'day')!.value;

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

		let dailyKwhSum = 0;
		let dailyKvahSum = 0;

		boundaries.forEach(b => {
			const startKwh = getInterpolatedReading(meterData, b.startTs);
			const endKwh = getInterpolatedReading(meterData, b.endTs);
			let diffKwh = 0;
			if (startKwh && endKwh && endKwh.reading >= startKwh.reading) {
				diffKwh = endKwh.reading - startKwh.reading;
				bucketMap[b.bucket].kwh += diffKwh;
			}

			const startKvah = getInterpolatedReading(kvahDataRaw, b.startTs);
			const endKvah = getInterpolatedReading(kvahDataRaw, b.endTs);
			let diffKvah = 0;
			if (startKvah && endKvah && endKvah.reading >= startKvah.reading) {
				diffKvah = endKvah.reading - startKvah.reading;
				bucketMap[b.bucket].kvah += diffKvah;
			}

			dailyKwhSum += diffKwh;
			dailyKvahSum += diffKvah;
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

		totalUnits += data.kwh;
	});

	return { bucketMap, currentTariffCategory, currentContractDemand, currentDemandChargeRate, currentBilledDemand, energyRate, wheelingRate, facRate, electricityDutyPct, taxOnSaleRate, todRates };
}

// @ts-ignore
const html2canvas = (require('html2canvas') as any);
const { jsPDF } = (require('jspdf') as any);

function formatDuration(ms: number) {
	const totalMinutes = Math.floor(ms / 60000);
	const hours = Math.floor(totalMinutes / 60);
	const mins = totalMinutes % 60;
	if (hours > 0) {
		return `${hours}h ${mins}m`;
	}
	return `${mins}m`;
}

/**
 * @returns radar plotly component
 */
export default function ReportsPage() {
	const theme = useAppSelector(selectTheme);
	const userProfile = useAppSelector(selectCurrentUserProfile);
	const { data: adminPreferences = defaultAdminState } = preferencesApi.useGetPreferencesQuery();
	const { settings, updateSettings } = useDashboardSettings();
	const allMeters = useAppSelector(selectAllMeters);
	const isDarkMode = theme === 'dark';

	const METER_ID = settings.reportMeterId || 16;
	const selectedMeter = allMeters?.find((m: any) => m.id === METER_ID);
	const meterName = selectedMeter ? (selectedMeter.name || selectedMeter.identifier) : '055-X1807184';

	const [startDate, setStartDate] = React.useState<string>(() => {
		const d = new Date(); d.setDate(1);
		return d.toISOString().split('T')[0];
	});
	const [endDate, setEndDate] = React.useState<string>(new Date().toISOString().split('T')[0]);
	const [generating, setGenerating] = React.useState(false);
	const [reportData, setReportData] = React.useState<any | null>(null);
	const [error, setError] = React.useState<string>('');
	const [saving, setSaving] = React.useState(false);
	const [savedMsg, setSavedMsg] = React.useState<string>('');
	const [activeReportType, setActiveReportType] = React.useState<'billing' | 'power_cut' | 'power_factor'>('billing');
	const [pfTimeInterval, setPfTimeInterval] = React.useState<'episodes' | '15m' | '30m' | '1h' | 'raw'>('episodes');

	const handleGenerate = async () => {
		setGenerating(true);
		setError('');
		setReportData(null);
		try {
			// Fetch from 1 day before to safely grab prev22:00 interpolations for the very first day
			const startTs = new Date(`${startDate}T00:00:00+05:30`).getTime();
			const from = new Date(startTs - 24 * 3600 * 1000).toISOString();
			const to = new Date(`${endDate}T23:59:59.999+05:30`).toISOString();

			if (activeReportType === 'power_factor') {
				const pfMeterId = settings.reportPfMeterId || settings.reportMeterId || (allMeters && allMeters[0]?.id);
				const pfMeter = allMeters?.find((m: any) => m.id === pfMeterId);
				if (!pfMeter) throw new Error('No Power Factor meter selected. Please select a Power Factor meter in settings.');

				const pfMeterName = pfMeter.name || pfMeter.identifier;
				const threshold = Number(settings.lowPfThreshold) || 0.95;

				const mRes = await fetch(`/api/unitReadings/line/meters/${pfMeterId}?timeInterval=${from}_${to}&graphicUnitId=${pfMeter.defaultGraphicUnit || 1}&pointAccuracy=raw`);
				if (!mRes.ok) throw new Error('Failed to fetch readings for Power Factor analysis.');
				const mData = await mRes.json();
				const list = preprocessData(mData[String(pfMeterId)] || []);

				const rangeStartTs = new Date(`${startDate}T00:00:00+05:30`).getTime();
				const rangeEndTs = new Date(`${endDate}T23:59:59.999+05:30`).getTime();

				const validReadings = list
					.filter((r: any) => typeof r.reading === 'number' && r.startTimestamp >= rangeStartTs && r.startTimestamp <= rangeEndTs)
					.sort((a: any, b: any) => a.startTimestamp - b.startTimestamp);

				const lowPfReadings = validReadings.filter((r: any) => Number(r.reading) < threshold);

				let minPf = 1.0;
				let sumLowPf = 0;
				lowPfReadings.forEach((r: any) => {
					const val = Number(r.reading);
					if (val < minPf) minPf = val;
					sumLowPf += val;
				});

				let incidents: any[] = [];

				if (pfTimeInterval === 'episodes') {
					// Group contiguous readings (gap <= 15 min) into episode events
					const episodes: any[] = [];
					let currentEpisode: any = null;

					lowPfReadings.forEach((r: any) => {
						const ts = r.startTimestamp;
						const val = Number(r.reading);

						if (!currentEpisode) {
							currentEpisode = {
								startTimestamp: ts,
								endTimestamp: ts,
								minPf: val,
								sumPf: val,
								count: 1
							};
						} else if (ts - currentEpisode.endTimestamp <= 15 * 60 * 1000) {
							currentEpisode.endTimestamp = ts;
							if (val < currentEpisode.minPf) currentEpisode.minPf = val;
							currentEpisode.sumPf += val;
							currentEpisode.count += 1;
						} else {
							episodes.push(currentEpisode);
							currentEpisode = {
								startTimestamp: ts,
								endTimestamp: ts,
								minPf: val,
								sumPf: val,
								count: 1
							};
						}
					});
					if (currentEpisode) episodes.push(currentEpisode);

					incidents = episodes.map((ep: any, idx: number) => {
						const durationMs = Math.max(ep.endTimestamp - ep.startTimestamp, 60000);
						const durationStr = formatDuration(durationMs);
						const startStr = formatKolkata(ep.startTimestamp);
						const endStr = formatKolkata(ep.endTimestamp);
						const avgPf = ep.sumPf / ep.count;
						const maxDeficit = (threshold - ep.minPf).toFixed(4);

						return {
							id: idx + 1,
							startTimestamp: ep.startTimestamp,
							endTimestamp: ep.endTimestamp,
							startStr,
							endStr,
							timestampStr: `${startStr} to ${endStr}`,
							durationStr,
							meterName: pfMeterName,
							minPfStr: ep.minPf.toFixed(4),
							avgPfStr: avgPf.toFixed(4),
							deficit: maxDeficit,
							readingCount: ep.count
						};
					});
				} else if (pfTimeInterval === 'raw') {
					let idx = 0;
					incidents = lowPfReadings.map((r: any) => {
						idx++;
						const val = Number(r.reading);
						const startMs = r.startTimestamp;
						const formattedTime = formatKolkata(startMs);
						return {
							id: idx,
							startTimestamp: startMs,
							endTimestamp: startMs,
							startStr: formattedTime,
							endStr: formattedTime,
							timestampStr: formattedTime,
							durationStr: 'Instant',
							meterName: pfMeterName,
							minPfStr: val.toFixed(4),
							avgPfStr: val.toFixed(4),
							deficit: (threshold - val).toFixed(4),
							readingCount: 1
						};
					});
				} else {
					// Time interval bucket (15m, 30m, 1h)
					const bucketMs = (pfTimeInterval === '15m' ? 15 : (pfTimeInterval === '30m' ? 30 : 60)) * 60 * 1000;
					const bucketsMap = new Map<number, { sumPf: number, minPf: number, count: number, startTs: number }>();

					lowPfReadings.forEach((r: any) => {
						const bKey = Math.floor(r.startTimestamp / bucketMs) * bucketMs;
						const val = Number(r.reading);
						if (!bucketsMap.has(bKey)) {
							bucketsMap.set(bKey, { sumPf: val, minPf: val, count: 1, startTs: bKey });
						} else {
							const b = bucketsMap.get(bKey)!;
							b.sumPf += val;
							if (val < b.minPf) b.minPf = val;
							b.count += 1;
						}
					});

					let idx = 0;
					incidents = Array.from(bucketsMap.values())
						.sort((a: any, b: any) => a.startTs - b.startTs)
						.map((b: any) => {
							idx++;
							const startMs = b.startTs;
							const endMs = startMs + bucketMs;
							const startStr = formatKolkata(startMs);
							const endStr = formatKolkata(endMs);
							const avgPf = b.sumPf / b.count;
							return {
								id: idx,
								startTimestamp: startMs,
								endTimestamp: endMs,
								startStr,
								endStr,
								timestampStr: `${startStr} - ${endStr}`,
								durationStr: formatDuration(bucketMs),
								meterName: pfMeterName,
								minPfStr: b.minPf.toFixed(4),
								avgPfStr: avgPf.toFixed(4),
								deficit: (threshold - b.minPf).toFixed(4),
								readingCount: b.count
							};
						});
				}

				const totalIncidents = incidents.length;
				const totalReadings = list.length;
				const avgLowPf = lowPfReadings.length > 0 ? (sumLowPf / lowPfReadings.length).toFixed(4) : 'N/A';
				const lowPfPercentage = totalReadings > 0 ? ((lowPfReadings.length / totalReadings) * 100).toFixed(2) : '0.00';

				setReportData({
					type: 'power_factor',
					timeInterval: pfTimeInterval,
					meterId: pfMeterId,
					meterName: pfMeterName,
					threshold: threshold,
					period: `${startDate} to ${endDate}`,
					generatedAt: formatKolkata(new Date()),
					userName: userProfile?.username || 'Admin User',
					targetName: adminPreferences?.displayTitle || 'ABSOLUTE ENERGY',
					address: settings.defaultAddress || 'Plot R-226, TTC Industrial Area, MIDC Rabale, Navi Mumbai, MH 400701',
					activity: settings.defaultActivity || 'Manufacturing Facility',
					totalReadings,
					totalIncidents,
					minPfRecorded: lowPfReadings.length > 0 ? minPf.toFixed(4) : 'N/A',
					avgLowPf,
					lowPfPercentage,
					incidents
				});
				return;
			}

			if (activeReportType === 'power_cut') {
				if (!selectedMeter) throw new Error('No active meter selected');
				
				const gapIntervalMinutes = Number(settings.mqttOfflineAlertIntervalMinutes) || 15;
				const gapThresholdMs = gapIntervalMinutes * 60 * 1000;
				
				const mRes = await fetch(`/api/unitReadings/line/meters/${METER_ID}?timeInterval=${from}_${to}&graphicUnitId=${selectedMeter.defaultGraphicUnit}&pointAccuracy=raw`);
				if (!mRes.ok) throw new Error('Failed to fetch readings for power cut off analysis.');
				const mData = await mRes.json();
				const list = preprocessData(mData[String(METER_ID)] || []);
				
				const rangeStartTs = new Date(`${startDate}T00:00:00+05:30`).getTime();
				const rangeEndTs = new Date(`${endDate}T23:59:59.999+05:30`).getTime();
				
				// Cap evaluation range at current time if analyzing today to prevent false future outages
				const now = Date.now();
				const evaluationEndTs = Math.min(rangeEndTs, now);
				const totalPeriodMs = evaluationEndTs - rangeStartTs;

				const outages = [];
				
				if (list.length === 0) {
					// 1. Entire period is offline
					outages.push({
						id: 1,
						start: formatKolkata(rangeStartTs),
						end: formatKolkata(evaluationEndTs),
						durationMs: totalPeriodMs,
						durationStr: formatDuration(totalPeriodMs),
						startTimestamp: rangeStartTs,
						endTimestamp: evaluationEndTs
					});
				} else {
					// 2. Check beginning boundary gap
					const firstTs = list[0].startTimestamp;
					const startGap = firstTs - rangeStartTs;
					if (startGap > gapThresholdMs) {
						outages.push({
							id: outages.length + 1,
							start: formatKolkata(rangeStartTs),
							end: formatKolkata(firstTs),
							durationMs: startGap,
							durationStr: formatDuration(startGap),
							startTimestamp: rangeStartTs,
							endTimestamp: firstTs
						});
					}

					// 3. Check gaps between consecutive readings
					for (let i = 0; i < list.length - 1; i++) {
						const sTs = list[i].startTimestamp;
						const eTs = list[i+1].startTimestamp;
						const diff = eTs - sTs;
						if (diff > gapThresholdMs) {
							outages.push({
								id: outages.length + 1,
								start: formatKolkata(sTs),
								end: formatKolkata(eTs),
								durationMs: diff,
								durationStr: formatDuration(diff),
								startTimestamp: sTs,
								endTimestamp: eTs
							});
						}
					}

					// 4. Check ending boundary gap (capping at evaluationEndTs)
					const lastTs = list[list.length - 1].startTimestamp;
					const endGap = evaluationEndTs - lastTs;
					if (endGap > gapThresholdMs) {
						outages.push({
							id: outages.length + 1,
							start: formatKolkata(lastTs),
							end: formatKolkata(evaluationEndTs),
							durationMs: endGap,
							durationStr: formatDuration(endGap),
							startTimestamp: lastTs,
							endTimestamp: evaluationEndTs
						});
					}
				}
				
				const totalDowntimeMs = outages.reduce((acc, o) => acc + o.durationMs, 0);
				
				const availabilityPct = totalPeriodMs > 0 
					? Math.max(0, Math.min(100, ((totalPeriodMs - totalDowntimeMs) / totalPeriodMs) * 100))
					: 100;
				
				const avgDurationMs = outages.length > 0 ? (totalDowntimeMs / outages.length) : 0;
				
				// Build visual timeline segments
				const segments = [];
				let cursor = rangeStartTs;
				outages.forEach(o => {
					if (o.startTimestamp > cursor) {
						segments.push({
							type: 'online',
							widthPct: ((o.startTimestamp - cursor) / totalPeriodMs) * 100,
							startStr: formatKolkata(cursor),
							endStr: formatKolkata(o.startTimestamp)
						});
					}
					segments.push({
						type: 'offline',
						widthPct: (o.durationMs / totalPeriodMs) * 100,
						startStr: o.start,
						endStr: o.end
					});
					cursor = o.endTimestamp;
				});
				if (cursor < evaluationEndTs) {
					segments.push({
						type: 'online',
						widthPct: ((evaluationEndTs - cursor) / totalPeriodMs) * 100,
						startStr: formatKolkata(cursor),
						endStr: formatKolkata(evaluationEndTs)
					});
				}

				setReportData({
					type: 'power_cut',
					targetName: adminPreferences.displayTitle || 'Absolute Motion Pvt. Ltd',
					address: settings.defaultAddress || 'R-601/1 Absolute Motion, Rabale.',
					activity: settings.defaultActivity || 'Downtime Analysis',
					meterName: meterName,
					period: `${new Date(startDate).toLocaleDateString('en-IN')} to ${new Date(endDate).toLocaleDateString('en-IN')}`,
					billMonth: 'Downtime',
					generatedAt: formatKolkata(new Date()),
					gapThresholdMinutes: gapIntervalMinutes,
					outages: outages,
					totalDowntimeStr: formatDuration(totalDowntimeMs),
					availabilityPct: availabilityPct,
					mttrStr: formatDuration(avgDurationMs),
					totalPeriodStr: formatDuration(totalPeriodMs),
					rawReadingsCount: list.length,
					userName: userProfile?.username || 'ADMIN',
					segments: segments,
					evaluationEndTs: evaluationEndTs
				});
				return;
			}

			// --- Fetch additional meter metrics ---
			const getSiblingMeter = (tokens: string[]) => {
				if (!selectedMeter || !allMeters) return null;
				// Attempt to extract the device prefix (e.g. Device01/kWh_Import -> Device01/)
				const basePathMatch = selectedMeter.identifier.match(/^(.*\/)/);
				const basePath = basePathMatch ? basePathMatch[1] : selectedMeter.identifier.replace(/kwh.*$/i, '');

				return allMeters.find((m: any) => {
					const mLower = m.identifier.toLowerCase();
					return mLower.startsWith(basePath.toLowerCase()) &&
						tokens.some(t => mLower.includes(t)) &&
						m.id !== selectedMeter.id;
				});
			};

			const kvahMeter = settings.reportKvahMeterId
				? allMeters?.find((m: any) => m.id === settings.reportKvahMeterId)
				: getSiblingMeter(['kvah']);
			const lagMeter = getSiblingMeter(['kvarh_lag', 'rkvah_lag']);
			const leadMeter = getSiblingMeter(['kvarh_lead', 'rkvah_lead']);
			const kwMeter = settings.reportKwMeterId
				? allMeters?.find((m: any) => m.id === settings.reportKwMeterId)
				: getSiblingMeter(['md_kw', 'kw_md', 'kw']);
			const kvaMeter = settings.reportKvaMeterId
				? allMeters?.find((m: any) => m.id === settings.reportKvaMeterId)
				: getSiblingMeter(['md_kva', 'kva_md', 'kva']);

			const fetchMetric = async (meter: any, isPower: boolean) => {
				if (!meter) return { value: 0, start: 0, end: 0, raw: [] };
				try {
					const mRes = await fetch(`/api/unitReadings/line/meters/${meter.id}?timeInterval=${from}_${to}&graphicUnitId=${meter.defaultGraphicUnit}&pointAccuracy=raw`);
					if (!mRes.ok) return { value: 0, start: 0, end: 0, raw: [] };
					const mData = await mRes.json();
					const list = preprocessData(mData[String(meter.id)] || []);
					if (list.length === 0) return { value: 0, start: 0, end: 0, raw: [] };
					if (isPower) {
						return { value: list[list.length - 1].reading, start: list[0].reading, end: list[list.length - 1].reading, raw: list };
					} else {
						return {
							value: list[list.length - 1].reading - list[0].reading,
							start: list[0].reading,
							end: list[list.length - 1].reading,
							raw: list
						};
					}
				} catch {
					return { value: 0, start: 0, end: 0, raw: [] };
				}
			};

			const [kwhData, kvahData, lagData, leadData, kwData, kvaData] = await Promise.all([
				fetchMetric(selectedMeter, false),
				fetchMetric(kvahMeter, false),
				fetchMetric(lagMeter, false),
				fetchMetric(leadMeter, false),
				fetchMetric(kwMeter, true),
				fetchMetric(kvaMeter, true)
			]);

			// Extract true cumulative dial readings, filtering out temporary '0' pings to prevent 
			// geometric artificial inflation during interpolation climbs.
			// Furthermore, peel off the +5.5h timezone ghosting created by the node-pg driver parsing naive IST inserts as UTC.
			const makeClean = (dRaw: any[]) => dRaw
				.filter((dp: any) => dp.reading > 0)
				.map((dp: any) => ({
					...dp,
					startTimestamp: dp.startTimestamp
				}));

			const cleanTodMeterData = makeClean(kwhData.raw);
			const cleanTodKvahData = makeClean(kvahData.raw);

			const rangeStartTs = new Date(`${startDate}T00:00:00+05:30`).getTime();
			const rangeEndTs = new Date(`${endDate}T23:59:59.999+05:30`).getTime();

			const startKwhReading = getInterpolatedReading(cleanTodMeterData, rangeStartTs)?.reading || cleanTodMeterData[0]?.reading || 0;
			const endKwhReading = getInterpolatedReading(cleanTodMeterData, rangeEndTs)?.reading || cleanTodMeterData[cleanTodMeterData.length - 1]?.reading || 0;
			const fetchedKwh = startKwhReading && endKwhReading ? (endKwhReading - startKwhReading) : 0;

			const startKvahReading = getInterpolatedReading(cleanTodKvahData, rangeStartTs)?.reading || cleanTodKvahData[0]?.reading || 0;
			const endKvahReading = getInterpolatedReading(cleanTodKvahData, rangeEndTs)?.reading || cleanTodKvahData[cleanTodKvahData.length - 1]?.reading || 0;
			const fetchedKvah = startKvahReading && endKvahReading ? (endKvahReading - startKvahReading) : 0;

			const fetchedLag = lagData.value;
			const fetchedLead = leadData.value;
			const fetchedKw = kwData.value;
			const fetchedKva = kvaData.value;

			const { bucketMap, currentTariffCategory, currentContractDemand, currentDemandChargeRate, currentBilledDemand, energyRate, wheelingRate, facRate, electricityDutyPct, taxOnSaleRate, todRates } = calculateTOD(cleanTodMeterData, cleanTodKvahData, startDate, endDate, settings.rateHistory || [], fetchedKvah > 0);

			const buckets = TOD_ZONES.map(zone => {
				const data = bucketMap[zone.name];
				let dynamicTodRate = zone.rate;
				if (todRates) {
					if (zone.name === 'Night') dynamicTodRate = todRates.slot_2206;
					if (zone.name === 'Morning') dynamicTodRate = todRates.slot_0609;
					if (zone.name === 'Peak Early') dynamicTodRate = todRates.slot_0912;
					if (zone.name === 'Evening') dynamicTodRate = todRates.slot_1218;
					if (zone.name === 'Peak Late') dynamicTodRate = todRates.slot_1822;
				}
				return { ...zone, rate: dynamicTodRate, consumption: fetchedKvah > 0 ? data.kvah : data.kwh, baseCharges: data.baseCharges, todCharges: data.todCharges, totalCharges: data.totalCharges, start: data.start, end: data.end };
			});

			const totalUnits = buckets.reduce((a, b) => a + b.consumption, 0);
			const totalBaseCharges = buckets.reduce((a, b) => a + b.baseCharges, 0);
			const netTOD = buckets.reduce((a, b) => a + b.todCharges, 0);

			// Constant defaults as per requirements but use DB if found
			const actualDemand = kvaData.value > 0 ? kvaData.value : 12;
			const billedDemand = currentBilledDemand;
			const powerFactor = fetchedKvah > 0 && fetchedKwh > 0 ? (fetchedKwh / fetchedKvah) : 0.996;
			const actualKwMd = kwData.value > 0 ? kwData.value : 0;

			// The unit baseline for all grand billing metrics follows KVAH for HT / primary formulas
			const billingUnits = fetchedKvah > 0 ? fetchedKvah : totalUnits;

			// --- STEP 1 & 2: Calculate all charges and Select ED-applicable ones ---
			// Included in ED Base: Energy, Wheeling, FAC, TOD adjustment, and single-rate Demand charges.
			const industrialCharges = billingUnits * energyRate;
			const totalWheeling = billingUnits * wheelingRate;
			const totalFAC = billingUnits * facRate;
			
			// Demand calculation for ED Base (excludes the 1.5x penalty surcharge portion)
			const primaryDemandCharge = billedDemand * currentDemandChargeRate;
			const taxableExcessDemand = actualDemand > currentContractDemand ? (actualDemand - currentContractDemand) * currentDemandChargeRate : 0;
			const totalTaxableDemand = primaryDemandCharge + taxableExcessDemand;

			// --- STEP 3: Add them → ED Base ---
			const edBase = industrialCharges + totalWheeling + totalFAC + netTOD + totalTaxableDemand;

			// --- STEP 4: Apply ED Rate on full taxable base (Energy + Wheeling + FAC + TOD + Demand) ---
			const totalElectricityDuty = edBase * (electricityDutyPct / 100);

			// --- STEP 5: Final Adjustments (Other charges, Tax on Sale, Penalty) ---
			const totalTaxOnSale = billingUnits * taxOnSaleRate;
			const powerFactorPenalty = 0;
			const excessDemandPenaltyPart = actualDemand > currentContractDemand ? (actualDemand - currentContractDemand) * (currentDemandChargeRate * 0.5) : 0; 
			const excessDemandCharges = taxableExcessDemand + excessDemandPenaltyPart; // Total MD charges (taxable + penalty)

			const rawGrandTotal = edBase + totalElectricityDuty + totalTaxOnSale + powerFactorPenalty + excessDemandPenaltyPart;
			
			// Final rounding as per standard rules (Round to nearest integer for display, final bill to nearest 10 if specified)
			const grandTotal = Math.round(rawGrandTotal);

			// Get overall readings for the strip
			const overallStart = startKwhReading;
			const overallEnd = endKwhReading;

			const offPeak = buckets.find(b => b.name === 'Night')!;
			const peak = buckets.find(b => b.name === 'Peak Late')!;
			const normals = buckets.filter(b => b.badge === 'Normal');
			const normalSurcharge = normals.reduce((a, b) => a + b.todCharges, 0);

			const start = new Date(startDate);
			const end = new Date(endDate);

			setReportData({
				type: 'billing',
				targetName: adminPreferences.displayTitle || 'Absolute Motion Pvt. Ltd',
				address: settings.defaultAddress || 'R-601/1 Absolute Motion, Rabale.',
				activity: settings.defaultActivity || 'Energy Metering',
				meterName: meterName,
				period: `${start.toLocaleDateString('en-IN')} to ${end.toLocaleDateString('en-IN')}`,
				billMonth: start.toLocaleDateString('en-IN', { month: 'short', year: 'numeric' }),
				billDate: new Date().toLocaleDateString('en-IN'),
				dueDate: new Date(Date.now() + 20 * 86400000).toLocaleDateString('en-IN'),
				userEmail: (userProfile as any)?.email || 'admin@oed.com',
				mobileNo: (userProfile as any)?.mobileNo || '95******86',
				userName: userProfile?.username || 'ADMIN',
				units: totalUnits,
				overallStart,
				overallEnd,
				buckets,
				totalBaseCharges,
				industrialCharges,
				baseEnergyRate: energyRate,
				netTOD,
				grandTotal,
				offPeakUnits: offPeak.consumption,
				offPeakSavings: offPeak.todCharges,
				peakUnits: peak.consumption,
				peakSurcharge: peak.todCharges,
				normalSurcharge,
				currentTariffCategory,
				billedDemand,
				currentContractDemand,
				currentDemandChargeRate,
				powerFactor,
				actualKwMd,
				fetchedKvah,
				fetchedLag: lagData.value,
				fetchedLead: leadData.value,
				kvahData: {
					...kvahData,
					start: startKvahReading,
					end: endKvahReading,
					value: fetchedKvah
				},
				lagData,
				leadData,
				demandCharges: primaryDemandCharge,
				excessDemandCharges,
				powerFactorPenalty,
				totalWheeling,
				totalFAC,
				totalTaxOnSale,
				totalElectricityDuty,
				taxableBase: edBase,
				electricityDutyPct,
				actualDemand,
				roundedPayable: Math.round(grandTotal / 10) * 10
			});
		} catch (e: any) {
			setError(e.message || 'Failed to generate report');
		} finally {
			setGenerating(false);
		}
	};

	const handleSaveReport = async () => {
		if (!reportData) return;
		setSaving(true);
		setSavedMsg('Generating PDF...');
		try {
			// Generate PDF on the fly
			const element = document.getElementById('bill-print-area');
			if (!element) throw new Error('Report element not found');

			const canvas = await html2canvas(element, { 
				scale: 1.5,
				useCORS: true,
				logging: false,
				backgroundColor: '#ffffff'
			});
			const imgData = canvas.toDataURL('image/png');
			const pdf = new jsPDF('p', 'mm', 'a4');
			const pdfWidth = pdf.internal.pageSize.getWidth();
			const pdfHeight = (canvas.height * pdfWidth) / canvas.width;
			const pageHeight = pdf.internal.pageSize.getHeight();
			
			let heightLeft = pdfHeight;
			let position = 0;

			pdf.addImage(imgData, 'PNG', 0, position, pdfWidth, pdfHeight);
			heightLeft -= pageHeight;

			while (heightLeft >= 0) {
				position = heightLeft - pdfHeight;
				pdf.addPage();
				pdf.addImage(imgData, 'PNG', 0, position, pdfWidth, pdfHeight);
				heightLeft -= pageHeight;
			}
			const pdfBase64 = pdf.output('datauristring');

			const isCut = reportData.type === 'power_cut';
			const isPf = reportData.type === 'power_factor';
			const payload = {
				billMonth: isCut ? 'Downtime' : (isPf ? 'Power Factor' : (reportData.billMonth || 'Report')),
				periodStart: startDate,
				periodEnd: endDate,
				meterName: reportData.meterName || 'Meter',
				targetName: reportData.targetName || '',
				totalKvah: isCut ? reportData.availabilityPct : (isPf ? Number(reportData.avgLowPf || 0) : (reportData.fetchedKvah || 0)),
				totalKwh: isCut ? reportData.outages?.length : (isPf ? reportData.totalIncidents : (reportData.units || 0)),
				energyCharges: (isCut || isPf) ? 0 : (reportData.industrialCharges || 0),
				wheelingCharges: (isCut || isPf) ? 0 : (reportData.totalWheeling || 0),
				todEc: (isCut || isPf) ? 0 : (reportData.netTOD || 0),
				demandCharges: (isCut || isPf) ? 0 : (reportData.demandCharges || 0),
				fac: (isCut || isPf) ? 0 : (reportData.totalFAC || 0),
				electricityDuty: (isCut || isPf) ? 0 : (reportData.totalElectricityDuty || 0),
				taxOnSale: (isCut || isPf) ? 0 : (reportData.totalTaxOnSale || 0),
				excessDemand: (isCut || isPf) ? 0 : (reportData.excessDemandCharges || 0),
				grandTotal: (isCut || isPf) ? 0 : (reportData.grandTotal || 0),
				powerFactor: isPf ? Number(reportData.avgLowPf || 0) : (isCut ? 0 : (reportData.powerFactor || 0)),
				billedDemand: (isCut || isPf) ? 0 : (reportData.billedDemand || 0),
				actualDemand: (isCut || isPf) ? 0 : (reportData.actualDemand || 0),
				fullReport: reportData,
				createdBy: reportData.userName || 'ADMIN',
				pdfData: pdfBase64
			};
			const res = await fetch('/api/saved-reports', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify(payload)
			});
			if (res.ok) {
				setSavedMsg(`✅ Report saved at ${new Date().toLocaleTimeString('en-IN')}`);
			} else {
				const d = await res.json();
				throw new Error(d.error || 'Save failed');
			}
		} catch (e: any) {
			setSavedMsg(`❌ ${e.message}`);
		} finally {
			setSaving(false);
		}
	};

	const handleDownloadReport = async () => {
		if (!reportData) return;
		setSaving(true);
		setSavedMsg('Generating PDF for download...');
		try {
			const element = document.getElementById('bill-print-area');
			if (!element) throw new Error('Report element not found');

			const canvas = await html2canvas(element, { 
				scale: 1.5,
				useCORS: true,
				logging: false,
				backgroundColor: '#ffffff'
			});
			const imgData = canvas.toDataURL('image/png');
			const pdf = new jsPDF('p', 'mm', 'a4');
			const pdfWidth = pdf.internal.pageSize.getWidth();
			const pdfHeight = (canvas.height * pdfWidth) / canvas.width;
			const pageHeight = pdf.internal.pageSize.getHeight();
			
			let heightLeft = pdfHeight;
			let position = 0;

			pdf.addImage(imgData, 'PNG', 0, position, pdfWidth, pdfHeight);
			heightLeft -= pageHeight;

			while (heightLeft >= 0) {
				position = heightLeft - pdfHeight;
				pdf.addPage();
				pdf.addImage(imgData, 'PNG', 0, position, pdfWidth, pdfHeight);
				heightLeft -= pageHeight;
			}
			const isCut = reportData.type === 'power_cut';
			const isPf = reportData.type === 'power_factor';

			const periodClean = (reportData.period || '').replace(/\s+/g, '_');
			const monthClean = (reportData.billMonth || reportData.period || 'Report').replace(/\s+/g, '_');
			const meterClean = (reportData.meterName || 'Meter').replace(/[^a-z0-9]/gi, '_');

			let fileName = `Bill_Report_${monthClean}_${meterClean}.pdf`;
			if (isCut) {
				fileName = `Outage_Report_${periodClean}_${meterClean}.pdf`;
			} else if (isPf) {
				fileName = `PowerFactor_Report_${periodClean}_${meterClean}.pdf`;
			}

			pdf.save(fileName);
			setSavedMsg(`✅ Report downloaded: ${fileName}`);
		} catch (e: any) {
			setSavedMsg(`❌ Download failed: ${e.message}`);
		} finally {
			setSaving(false);
		}
	};


	return (
		<div className="reports-page-container" style={{ padding: '24px', height: '100%', overflowY: 'auto', background: isDarkMode ? '#0d1117' : '#ffffff' }}>
			<style>{`
				.bill-page { max-width: 900px; margin: 0 auto; background: #fff; box-shadow: 0 8px 32px rgba(0,0,0,0.15); font-family: Arial, sans-serif; color: #000; font-size: 11px; }
				.header-bar { background: #0d2d5e; color: #fff; padding: 6px 12px; text-align: center; } /* Original Theme Color */
				.header-bar h2 { font-size: 15px; font-weight: bold; letter-spacing: 0.5px; margin: 0; }
				.doc-no { background: #0d2d5e; color: #fff; padding: 2px 8px; font-size: 10px; }
				.gstin-row, .admin-row { display: flex; justify-content: space-between; background: #0d2d5e; color: #fff; padding: 2px 8px; font-size: 10px; border-top: 1px solid #4466bb; }
				.admin-row span { font-weight: bold; }

				.consumer-section { display: grid; grid-template-columns: 1fr 1fr; border: 1px solid #000; border-top: none; }
				.consumer-left { border-right: 1px solid #000; padding: 4px 6px; }
				.consumer-right { padding: 4px 6px; }
				.info-row { display: flex; margin-bottom: 2px; font-size: 10.5px; }
				.info-label { color: #0d2d5e; font-weight: bold; min-width: 110px; font-size: 10px; }

				.tech-section { border: 1px solid #000; border-top: none; }
				.tech-row { display: grid; border-bottom: 1px solid #ccc; }
				.tech-row:last-child { border-bottom: none; }
				.tech-cell { padding: 2px 5px; border-right: 1px solid #ccc; font-size: 9.5px; }
				.tech-cell:last-child { border-right: none; }
				.tech-label { color: #0d2d5e; font-weight: bold; font-size: 9px; }

				.section-title { background: #0d2d5e; color: #fff; text-align: center; font-weight: bold; font-size: 12px; padding: 4px; border: 1px solid #000; border-top: none; }
				.data-table { width: 100%; border-collapse: collapse; font-size: 10px; border: 1px solid #000; border-top: none; }
				.data-table th { background: #0d2d5e; color: #fff; padding: 4px 6px; text-align: center; border: 1px solid #4466bb; }
				.data-table td { padding: 3px 6px; border: 1px solid #ccc; text-align: right; }
				.data-table td:first-child { text-align: left; font-weight: bold; color: #0d2d5e; }
				.data-table tr:nth-child(even) { background: #e8f0ff; }

				.billing-details-section { display: grid; grid-template-columns: 1fr 1fr; border: 1px solid #000; border-top: none; }
				.bd-left { border-right: 1px solid #000; padding: 6px; }
				.bd-right { padding: 6px; }
				.bd-section-title { background: #0d2d5e; color: #fff; text-align: center; font-weight: bold; font-size: 12px; padding: 4px; margin: -6px -6px 6px -6px; }
				.bd-table { width: 100%; border-collapse: collapse; font-size: 10px; }
				.bd-table td { padding: 2px 4px; border: 1px solid #ccc; }
				.bd-table th { background: #164080; color: #fff; padding: 2px 4px; border: 1px solid #4466bb; font-size: 10px; }
				.bd-table .right { text-align: right; }

				.charges-table { width: 100%; border-collapse: collapse; font-size: 10px; }
				.charges-table td { padding: 2px 5px; border: 1px solid #ccc; }
				.charges-table .right { text-align: right; font-weight: bold; }
				.charges-table .highlight { background: #fffbe6; }

				.tod-table { width: 100%; border-collapse: collapse; font-size: 9.5px; margin-top: 4px; }
				.tod-table th { background: #164080; color: #fff; padding: 2px 4px; border: 1px solid #4466bb; }
				.tod-table td { padding: 2px 4px; border: 1px solid #ccc; text-align: right; }
				.tod-table td:first-child { text-align: left; }

				.amount-words { font-size: 9.5px; font-style: italic; color: #333; padding: 3px 5px; background: #fffbe6; border: 1px solid #e8a000; margin: 4px 0; }
				
				.bg-blue-row, .bg-blue-row td { background-color: #0d2d5e !important; color: #fff !important; }
				.bg-red-row, .bg-red-row td { background-color: #e30613 !important; color: #fff !important; }

				body.dark-mode .bill-page table th,
				body.dark-mode .bill-page table td {
					background-color: unset !important;
					color: #000 !important;
					border-color: #ccc !important;
				}
				body.dark-mode .bill-page .data-table tr:nth-child(even) td {
					background-color: #e8f0ff !important;
				}
				body.dark-mode .bill-page .charges-table .highlight td {
					background-color: #fffbe6 !important;
				}

				@media print { .no-print { display: none !important; } .bill-page { box-shadow: none !important; } }
			`}</style>

			<TooltipHelpComponent page='reports' />

			{/* Tabs Navigation */}
			<div className="no-print" style={{ display: 'flex', gap: '8px', margin: '0 auto 16px', maxWidth: '1000px', borderBottom: isDarkMode ? '1px solid #30363d' : '1px solid #E5E7EB', paddingBottom: '10px' }}>
				<button 
					onClick={() => { setReportData(null); setError(''); setActiveReportType('billing'); }} 
					style={{
						padding: '8px 16px',
						borderRadius: '8px',
						fontWeight: 600,
						fontSize: '13px',
						cursor: 'pointer',
						border: 'none',
						background: activeReportType === 'billing' ? 'linear-gradient(135deg, #4f46e5, #6366f1)' : 'transparent',
						color: activeReportType === 'billing' ? '#ffffff' : (isDarkMode ? '#94a3b8' : '#4b5563')
					}}
				>
					Utility Billing Report
				</button>
				<button 
					onClick={() => { setReportData(null); setError(''); setActiveReportType('power_cut'); }} 
					style={{
						padding: '8px 16px',
						borderRadius: '8px',
						fontWeight: 600,
						fontSize: '13px',
						cursor: 'pointer',
						border: 'none',
						background: activeReportType === 'power_cut' ? 'linear-gradient(135deg, #4f46e5, #6366f1)' : 'transparent',
						color: activeReportType === 'power_cut' ? '#ffffff' : (isDarkMode ? '#94a3b8' : '#4b5563')
					}}
				>
					Power Cut Off Report
				</button>
				<button 
					onClick={() => { setReportData(null); setError(''); setActiveReportType('power_factor'); }} 
					style={{
						padding: '8px 16px',
						borderRadius: '8px',
						fontWeight: 600,
						fontSize: '13px',
						cursor: 'pointer',
						border: 'none',
						background: activeReportType === 'power_factor' ? 'linear-gradient(135deg, #4f46e5, #6366f1)' : 'transparent',
						color: activeReportType === 'power_factor' ? '#ffffff' : (isDarkMode ? '#94a3b8' : '#4b5563')
					}}
				>
					Power Factor Report
				</button>
			</div>

			{/* Controls */}
			<div className="no-print mb-4" style={{
				background: isDarkMode ? '#161b22' : '#fff',
				padding: '20px',
				borderRadius: '12px',
				border: isDarkMode ? '1px solid #30363d' : '1px solid #E5E7EB',
				maxWidth: '1000px',
				margin: '0 auto 24px'
			}}>
				<h3 style={{ fontSize: '16px', fontWeight: '700', marginBottom: '20px', color: isDarkMode ? '#fff' : '#0d2d5e' }}>
					{activeReportType === 'billing' ? 'MSEDCL TOD Billing Extract Generator' : (activeReportType === 'power_cut' ? 'Telemetry Gap & Power Cut Off Analyzer' : 'Low Power Factor Incident Analyzer (< 0.95)')}
				</h3>
				<div style={{ display: 'flex', gap: '12px', alignItems: 'flex-end', flexWrap: 'wrap' }}>
					{activeReportType !== 'power_factor' && (
						<div style={{ flex: 1, minWidth: '160px' }}>
							<label style={{ fontSize: '11px', color: isDarkMode ? '#8b949e' : '#6B7280', display: 'block', marginBottom: '4px', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>Main Meter (Configure in settings)</label>
							<select
								className="form-select"
								value={METER_ID}
								onChange={(e: React.ChangeEvent<HTMLSelectElement>) => updateSettings({ reportMeterId: Number(e.target.value) })}
								style={{ fontSize: '12px', background: isDarkMode ? '#0d1117' : '#ffffff', color: isDarkMode ? '#e6edf3' : '#000', borderColor: isDarkMode ? '#30363d' : '#ccc' }}
							>
								{allMeters?.slice().sort((a: any, b: any) => (a.identifier || '').localeCompare(b.identifier || '')).map((m: any) => (
									<option key={m.id} value={m.id}>{m.name || m.identifier}</option>
								))}
							</select>
						</div>
					)}
					{activeReportType === 'power_factor' && (
						<>
							<div style={{ flex: 1, minWidth: '200px' }}>
								<label style={{ fontSize: '11px', color: isDarkMode ? '#8b949e' : '#6B7280', display: 'block', marginBottom: '4px' }}>Power Factor Meter</label>
								<select
									className="form-select"
									value={settings.reportPfMeterId || METER_ID}
									onChange={(e: React.ChangeEvent<HTMLSelectElement>) => updateSettings({ reportPfMeterId: Number(e.target.value) })}
									style={{ fontSize: '12px', background: isDarkMode ? '#0d1117' : '#ffffff', color: isDarkMode ? '#e6edf3' : '#000', borderColor: isDarkMode ? '#30363d' : '#ccc' }}
								>
									{allMeters?.slice().sort((a: any, b: any) => (a.identifier || '').localeCompare(b.identifier || '')).map((m: any) => (
										<option key={m.id} value={m.id}>{m.name || m.identifier}</option>
									))}
								</select>
							</div>
							<div style={{ flex: 1, minWidth: '150px' }}>
								<label style={{ fontSize: '11px', color: isDarkMode ? '#8b949e' : '#6B7280', display: 'block', marginBottom: '4px' }}>Low PF Threshold</label>
								<input
									type="number"
									step="0.01"
									min="0.5"
									max="1.0"
									className="form-control"
									value={settings.lowPfThreshold ?? 0.95}
									onChange={(e: React.ChangeEvent<HTMLInputElement>) => updateSettings({ lowPfThreshold: Number(e.target.value) })}
									style={{ fontSize: '12px', background: isDarkMode ? '#0d1117' : '#ffffff', color: isDarkMode ? '#e6edf3' : '#000', borderColor: isDarkMode ? '#30363d' : '#ccc' }}
								/>
							</div>
							<div style={{ flex: 1, minWidth: '220px' }}>
								<label style={{ fontSize: '11px', color: isDarkMode ? '#8b949e' : '#6B7280', display: 'block', marginBottom: '4px' }}>Report Time Interval / View</label>
								<select
									className="form-select"
									value={pfTimeInterval}
									onChange={(e: React.ChangeEvent<HTMLSelectElement>) => setPfTimeInterval(e.target.value as any)}
									style={{ fontSize: '12px', background: isDarkMode ? '#0d1117' : '#ffffff', color: isDarkMode ? '#e6edf3' : '#000', borderColor: isDarkMode ? '#30363d' : '#ccc' }}
								>
									<option value="episodes">Grouped Episodes (Recommended)</option>
									<option value="15m">15 Minutes Interval</option>
									<option value="30m">30 Minutes Interval</option>
									<option value="1h">1 Hour Interval</option>
									<option value="raw">Raw (Every Reading)</option>
								</select>
							</div>
						</>
					)}
					{activeReportType === 'billing' && (
						<>
							<div style={{ flex: 1, minWidth: '160px' }}>
								<label style={{ fontSize: '11px', color: isDarkMode ? '#8b949e' : '#6B7280', display: 'block', marginBottom: '4px' }}>KVAH Data Source</label>
								<select
									className="form-select"
									value={settings.reportKvahMeterId || ''}
									onChange={(e: React.ChangeEvent<HTMLSelectElement>) => updateSettings({ reportKvahMeterId: e.target.value ? Number(e.target.value) : null })}
									style={{ fontSize: '12px', background: isDarkMode ? '#0d1117' : '#ffffff', color: isDarkMode ? '#e6edf3' : '#000', borderColor: isDarkMode ? '#30363d' : '#ccc' }}
								>
									<option value="">Auto-detect KVAH sibling</option>
									{allMeters?.slice().sort((a: any, b: any) => (a.identifier || '').localeCompare(b.identifier || '')).map((m: any) => (
										<option key={m.id} value={m.id}>{m.name || m.identifier}</option>
									))}
								</select>
							</div>
							<div style={{ flex: 1, minWidth: '160px' }}>
								<label style={{ fontSize: '11px', color: isDarkMode ? '#8b949e' : '#6B7280', display: 'block', marginBottom: '4px' }}>KW Data Source</label>
								<select
									className="form-select"
									value={settings.reportKwMeterId || ''}
									onChange={(e: React.ChangeEvent<HTMLSelectElement>) => updateSettings({ reportKwMeterId: e.target.value ? Number(e.target.value) : null })}
									style={{ fontSize: '12px', background: isDarkMode ? '#0d1117' : '#ffffff', color: isDarkMode ? '#e6edf3' : '#000', borderColor: isDarkMode ? '#30363d' : '#ccc' }}
								>
									<option value="">Auto-detect KW sibling</option>
									{allMeters?.slice().sort((a: any, b: any) => (a.identifier || '').localeCompare(b.identifier || '')).map((m: any) => (
										<option key={m.id} value={m.id}>{m.name || m.identifier}</option>
									))}
								</select>
							</div>
							<div style={{ flex: 1, minWidth: '160px' }}>
								<label style={{ fontSize: '11px', color: isDarkMode ? '#8b949e' : '#6B7280', display: 'block', marginBottom: '4px' }}>KVA Data Source</label>
								<select
									className="form-select"
									value={settings.reportKvaMeterId || ''}
									onChange={(e: React.ChangeEvent<HTMLSelectElement>) => updateSettings({ reportKvaMeterId: e.target.value ? Number(e.target.value) : null })}
									style={{ fontSize: '12px', background: isDarkMode ? '#0d1117' : '#ffffff', color: isDarkMode ? '#e6edf3' : '#000', borderColor: isDarkMode ? '#30363d' : '#ccc' }}
								>
									<option value="">Auto-detect KVA sibling</option>
									{allMeters?.slice().sort((a: any, b: any) => (a.identifier || '').localeCompare(b.identifier || '')).map((m: any) => (
										<option key={m.id} value={m.id}>{m.name || m.identifier}</option>
									))}
								</select>
							</div>
						</>
					)}
					{activeReportType === 'power_cut' && (
						<div style={{ flex: 1, minWidth: '180px' }}>
							<label style={{ fontSize: '11px', color: isDarkMode ? '#8b949e' : '#6B7280', display: 'block', marginBottom: '4px' }}>
								Gap Detection Interval (Minutes)
							</label>
							<input
								type="number"
								className="form-control"
								value={settings.mqttOfflineAlertIntervalMinutes || 15}
								onChange={(e: React.ChangeEvent<HTMLInputElement>) => updateSettings({ mqttOfflineAlertIntervalMinutes: Number(e.target.value) })}
								style={{ fontSize: '12px', background: isDarkMode ? '#0d1117' : '#ffffff', color: isDarkMode ? '#e6edf3' : '#000', borderColor: isDarkMode ? '#30363d' : '#ccc' }}
							/>
						</div>
					)}
					<div style={{ minWidth: '130px' }}>
						<label style={{ fontSize: '11px', color: isDarkMode ? '#8b949e' : '#6B7280', display: 'block', marginBottom: '4px' }}>From</label>
						<input type="date" className="form-control" value={startDate} onChange={(e: React.ChangeEvent<HTMLInputElement>) => setStartDate(e.target.value)} style={{ fontSize: '12px' }} />
					</div>
					<div style={{ minWidth: '130px' }}>
						<label style={{ fontSize: '11px', color: isDarkMode ? '#8b949e' : '#6B7280', display: 'block', marginBottom: '4px' }}>To</label>
						<input type="date" className="form-control" value={endDate} onChange={(e: React.ChangeEvent<HTMLInputElement>) => setEndDate(e.target.value)} style={{ fontSize: '12px' }} />
					</div>
					<div>
						<button className="btn btn-primary" onClick={handleGenerate} disabled={generating}
							style={{ padding: '8px 20px', fontWeight: '600', fontSize: '12px', whiteSpace: 'nowrap' }}>
							{generating ? 'Processing...' : (activeReportType === 'billing' ? 'Generate Bill Extract' : (activeReportType === 'power_cut' ? 'Generate Outage Report' : 'Generate PF Report'))}
						</button>
					</div>
				</div>
				{error && <div style={{ color: '#c0291c', marginTop: '12px', fontSize: '12px' }}>{error}</div>}
			</div>

			{/* Empty state */}
			{!reportData && !generating && (
				<div style={{ textAlign: 'center', padding: '80px 0', opacity: 0.5 }}>
					<span className="material-symbols-rounded" style={{ fontSize: '64px', color: isDarkMode ? '#fff' : '#0d2d5e' }}>receipt_long</span>
					<h4 style={{ color: isDarkMode ? '#fff' : '#0d2d5e', marginTop: '16px' }}>Ready to generate report</h4>
					<p style={{ color: isDarkMode ? '#8b949e' : '#6B7280' }}>Select a date range and click Generate.</p>
				</div>
			)}

			{/* Loading */}
			{generating && (
				<div style={{ textAlign: 'center', padding: '80px 0' }}>
					<div className="spinner-border text-primary" role="status"></div>
					<p style={{ marginTop: '20px', color: isDarkMode ? '#8b949e' : '#6B7280' }}>Fetching meter data &amp; calculations...</p>
				</div>
			)}

			{/* Outage Analysis Report Layout */}
			{reportData && reportData.type === 'power_cut' && (
				<div className="bill-page shadow-lg" id="bill-print-area" style={{ padding: '24px', background: '#ffffff', color: '#000000' }}>
					{/* Professional Header with Logo */}
					<div style={{ display: 'flex', alignItems: 'center', padding: '12px 20px', border: '1px solid #000', borderBottom: 'none' }}>
						<img src="abs-logo.png" alt="Absolute Logo" style={{ height: '45px', objectFit: 'contain' }} />
						<div style={{ flex: 1, textAlign: 'center', paddingRight: '45px' }}>
							<h1 style={{ margin: 0, fontSize: '22px', fontWeight: 'bold', color: '#0d2d5e', letterSpacing: '1px' }}>
								{reportData.targetName}
							</h1>
							<p style={{ margin: 0, fontSize: '10px', color: '#666', fontWeight: '600', textTransform: 'uppercase' }}>
								Downtime &amp; Power Cut Off Analysis Report
							</p>
						</div>
					</div>

					{/* Metadata Row */}
					<div className="consumer-section">
						<div className="consumer-left">
							<div className="info-row"><span className="info-label">Meter Name :</span><span>{reportData.meterName}</span></div>
							<div className="info-row"><span className="info-label">Activity :</span><span>{reportData.activity}</span></div>
							<div className="info-row"><span className="info-label">Address :</span><span>{reportData.address}</span></div>
						</div>
						<div className="consumer-right">
							<div className="info-row"><span className="info-label">Period Analyzed :</span><span>{reportData.period}</span></div>
							<div className="info-row"><span className="info-label">Generated On :</span><span>{reportData.generatedAt}</span></div>
							<div className="info-row"><span className="info-label">Generated By :</span><span>{reportData.userName}</span></div>
						</div>
					</div>

					{/* Stats Cards Section */}
					<div className="section-title">DOWNTIME &amp; AVAILABILITY METRICS</div>
					<div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr 1fr', border: '1px solid #000', borderTop: 'none', padding: '12px', gap: '12px', background: '#f8fafc' }}>
						<div style={{ border: '1px solid #ccc', borderRadius: '8px', padding: '10px', textAlign: 'center', background: '#fff' }}>
							<div style={{ fontSize: '10px', color: '#666', fontWeight: 'bold' }}>SYSTEM AVAILABILITY</div>
							<div style={{ fontSize: '20px', fontWeight: 'bold', color: reportData.availabilityPct > 99 ? '#10b981' : (reportData.availabilityPct > 95 ? '#f59e0b' : '#ef4444'), marginTop: '4px' }}>
								{reportData.availabilityPct.toFixed(3)}%
							</div>
						</div>
						<div style={{ border: '1px solid #ccc', borderRadius: '8px', padding: '10px', textAlign: 'center', background: '#fff' }}>
							<div style={{ fontSize: '10px', color: '#666', fontWeight: 'bold' }}>TOTAL DOWNTIME</div>
							<div style={{ fontSize: '20px', fontWeight: 'bold', color: '#0d2d5e', marginTop: '4px' }}>
								{reportData.totalDowntimeStr}
							</div>
						</div>
						<div style={{ border: '1px solid #ccc', borderRadius: '8px', padding: '10px', textAlign: 'center', background: '#fff' }}>
							<div style={{ fontSize: '10px', color: '#666', fontWeight: 'bold' }}>TOTAL POWER CUTS</div>
							<div style={{ fontSize: '20px', fontWeight: 'bold', color: '#0d2d5e', marginTop: '4px' }}>
								{reportData.outages.length} Events
							</div>
						</div>
						<div style={{ border: '1px solid #ccc', borderRadius: '8px', padding: '10px', textAlign: 'center', background: '#fff' }}>
							<div style={{ fontSize: '9px', color: '#666', fontWeight: 'bold' }}>MEAN TIME TO RESTORE (MTTR)</div>
							<div style={{ fontSize: '20px', fontWeight: 'bold', color: '#0d2d5e', marginTop: '4px' }}>
								{reportData.mttrStr}
							</div>
						</div>
					</div>

					{/* Visual Timeline Section */}
					<div className="section-title">AVAILABILITY TIMELINE TRACK</div>
					<div style={{ border: '1px solid #000', borderTop: 'none', padding: '16px 12px', background: '#fff' }}>
						<div style={{ display: 'flex', width: '100%', height: '24px', borderRadius: '4px', overflow: 'hidden', border: '1px solid #ccc', background: '#ef4444' }}>
							{reportData.segments.map((seg: any, idx: number) => (
								<div 
									key={idx} 
									style={{ 
										width: `${seg.widthPct}%`, 
										height: '100%', 
										backgroundColor: seg.type === 'online' ? '#10b981' : '#ef4444',
										cursor: 'pointer'
									}}
									title={`${seg.type.toUpperCase()}: ${seg.startStr} - ${seg.endStr}`}
								/>
							))}
						</div>
						<div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '9px', color: '#666', marginTop: '4px' }}>
							<span>{startDate} 12:00 AM</span>
							<div style={{ display: 'flex', gap: '12px' }}>
								<span style={{ display: 'flex', alignItems: 'center', gap: '4px' }}><span style={{ display: 'inline-block', width: '8px', height: '8px', backgroundColor: '#10b981', borderRadius: '50%' }}></span>Online</span>
								<span style={{ display: 'flex', alignItems: 'center', gap: '4px' }}><span style={{ display: 'inline-block', width: '8px', height: '8px', backgroundColor: '#ef4444', borderRadius: '50%' }}></span>Power Cut (No Telemetry)</span>
							</div>
							<span>{endDate} {new Date(reportData.evaluationEndTs).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', hour12: true })}</span>
						</div>
					</div>

					{/* Outage list table */}
					<div className="section-title">DETAILED OUTAGE EVENTS LOG</div>
					<table className="data-table">
						<thead>
							<tr>
								<th style={{ width: '80px', textAlign: 'center' }}>Event ID</th>
								<th style={{ textAlign: 'left' }}>Outage Start Time (IST)</th>
								<th style={{ textAlign: 'left' }}>Power Restoration Time (IST)</th>
								<th style={{ width: '120px', textAlign: 'right' }}>Downtime Duration</th>
							</tr>
						</thead>
						<tbody>
							{reportData.outages.length === 0 ? (
								<tr>
									<td colSpan={4} style={{ textAlign: 'center', padding: '16px', color: '#666' }}>
										✅ Perfect Uptime: No power cut-offs or telemetry gaps detected for the selected period.
									</td>
								</tr>
							) : (
								reportData.outages.map((o: any, idx: number) => (
									<tr key={idx}>
										<td style={{ textAlign: 'center', fontWeight: 'bold' }}>#{o.id}</td>
										<td style={{ textAlign: 'left' }}>{o.start}</td>
										<td style={{ textAlign: 'left' }}>{o.end}</td>
										<td style={{ textAlign: 'right', fontWeight: 'bold', color: '#e30613' }}>{o.durationStr}</td>
									</tr>
								))
							)}
						</tbody>
					</table>
					
					{/* Save and Download Buttons */}
					<div className="no-print mt-4 pb-4 px-4" style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '10px' }}>
						<div style={{ display: 'flex', gap: '12px', justifyContent: 'center' }}>
							<button 
								className="btn btn-dark" 
								onClick={handleDownloadReport} 
								disabled={saving}
								style={{ minWidth: '180px' }}
							>
								<span className="material-symbols-rounded align-middle me-2">{(saving && savedMsg.includes('download')) ? 'hourglass_top' : 'download'}</span>
								{(saving && savedMsg.includes('download')) ? 'Generating...' : 'Download PDF'}
							</button>
							<button
								className="btn btn-success"
								onClick={handleSaveReport}
								disabled={saving}
								style={{ minWidth: '180px' }}
							>
								<span className="material-symbols-rounded align-middle me-2">{(saving && !savedMsg.includes('download')) ? 'hourglass_top' : 'save'}</span>
								{(saving && !savedMsg.includes('download')) ? 'Saving...' : 'Save Report'}
							</button>
						</div>
						{savedMsg && (
							<div style={{ fontSize: '13px', color: savedMsg.startsWith('✅') ? '#22c55e' : '#ef4444', fontWeight: 500 }}>
								{savedMsg}
							</div>
						)}
					</div>
				</div>
			)}

			{/* Power Factor Report Layout */}
			{reportData && reportData.type === 'power_factor' && (
				<div className="bill-page shadow-lg" id="bill-print-area" style={{ padding: '24px', background: '#ffffff', color: '#000000' }}>
					{/* Professional Header with Logo */}
					<div style={{ display: 'flex', alignItems: 'center', padding: '12px 20px', border: '1px solid #000', borderBottom: 'none' }}>
						<img src="abs-logo.png" alt="Absolute Logo" style={{ height: '45px', objectFit: 'contain' }} />
						<div style={{ flex: 1, textAlign: 'center', paddingRight: '45px' }}>
							<h1 style={{ margin: 0, fontSize: '22px', fontWeight: 'bold', color: '#0d2d5e', letterSpacing: '1px' }}>
								{reportData.targetName}
							</h1>
							<p style={{ margin: 0, fontSize: '10px', color: '#666', fontWeight: '600', textTransform: 'uppercase' }}>
								Low Power Factor (&lt; {reportData.threshold}) Incident Analysis Report
							</p>
						</div>
					</div>

					{/* Metadata Row */}
					<div className="consumer-section">
						<div className="consumer-left">
							<div className="info-row"><span className="info-label">PF Meter Name :</span><span>{reportData.meterName}</span></div>
							<div className="info-row"><span className="info-label">Activity :</span><span>{reportData.activity}</span></div>
							<div className="info-row"><span className="info-label">Address :</span><span>{reportData.address}</span></div>
						</div>
						<div className="consumer-right">
							<div className="info-row"><span className="info-label">Period Analyzed :</span><span>{reportData.period}</span></div>
							<div className="info-row"><span className="info-label">PF Threshold :</span><span>{reportData.threshold}</span></div>
							<div className="info-row"><span className="info-label">Generated On :</span><span>{reportData.generatedAt}</span></div>
						</div>
					</div>

					{/* Stats Cards Section */}
					<div className="section-title">POWER FACTOR ANALYSIS & METRICS</div>
					<div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr 1fr', border: '1px solid #000', borderTop: 'none', padding: '12px', gap: '12px', background: '#f8fafc' }}>
						<div style={{ border: '1px solid #ccc', borderRadius: '8px', padding: '10px', textAlign: 'center', background: '#fff' }}>
							<div style={{ fontSize: '10px', color: '#666', fontWeight: 'bold' }}>LOW PF INCIDENTS</div>
							<div style={{ fontSize: '20px', fontWeight: 'bold', color: reportData.totalIncidents === 0 ? '#10b981' : '#ef4444', marginTop: '4px' }}>
								{reportData.totalIncidents}
							</div>
						</div>
						<div style={{ border: '1px solid #ccc', borderRadius: '8px', padding: '10px', textAlign: 'center', background: '#fff' }}>
							<div style={{ fontSize: '10px', color: '#666', fontWeight: 'bold' }}>MINIMUM RECORDED PF</div>
							<div style={{ fontSize: '20px', fontWeight: 'bold', color: '#0d2d5e', marginTop: '4px' }}>
								{reportData.minPfRecorded}
							</div>
						</div>
						<div style={{ border: '1px solid #ccc', borderRadius: '8px', padding: '10px', textAlign: 'center', background: '#fff' }}>
							<div style={{ fontSize: '10px', color: '#666', fontWeight: 'bold' }}>AVG LOW PF (DURING INCIDENTS)</div>
							<div style={{ fontSize: '20px', fontWeight: 'bold', color: '#6366f1', marginTop: '4px' }}>
								{reportData.avgLowPf}
							</div>
						</div>
						<div style={{ border: '1px solid #ccc', borderRadius: '8px', padding: '10px', textAlign: 'center', background: '#fff' }}>
							<div style={{ fontSize: '10px', color: '#666', fontWeight: 'bold' }}>INCIDENT RATIO</div>
							<div style={{ fontSize: '20px', fontWeight: 'bold', color: reportData.totalIncidents === 0 ? '#10b981' : '#f59e0b', marginTop: '4px' }}>
								{reportData.lowPfPercentage}%
							</div>
						</div>
					</div>

					{/* Incident Table */}
					<div className="section-title" style={{ marginTop: '16px' }}>
						LOG OF POWER FACTOR DROPS (&lt; {reportData.threshold}) {reportData.timeInterval === 'episodes' ? '— GROUPED INCIDENT EPISODES' : `— ${reportData.timeInterval.toUpperCase()} VIEW`}
					</div>
					<table className="bill-table" style={{ width: '100%', borderCollapse: 'collapse', marginTop: '0px' }}>
						<thead>
							<tr style={{ background: '#0d2d5e', color: '#ffffff' }}>
								<th style={{ padding: '8px', fontSize: '11px', textAlign: 'center' }}>#</th>
								{reportData.timeInterval === 'episodes' ? (
									<>
										<th style={{ padding: '8px', fontSize: '11px', textAlign: 'left' }}>Episode Start Time (IST)</th>
										<th style={{ padding: '8px', fontSize: '11px', textAlign: 'left' }}>Episode End Time (IST)</th>
										<th style={{ padding: '8px', fontSize: '11px', textAlign: 'center' }}>Duration</th>
										<th style={{ padding: '8px', fontSize: '11px', textAlign: 'center' }}>Min PF</th>
										<th style={{ padding: '8px', fontSize: '11px', textAlign: 'center' }}>Avg PF</th>
										<th style={{ padding: '8px', fontSize: '11px', textAlign: 'center' }}>Max Deficit</th>
									</>
								) : (
									<>
										<th style={{ padding: '8px', fontSize: '11px', textAlign: 'left' }}>Date &amp; Timestamp (IST)</th>
										<th style={{ padding: '8px', fontSize: '11px', textAlign: 'left' }}>Meter Name</th>
										<th style={{ padding: '8px', fontSize: '11px', textAlign: 'center' }}>Measured PF</th>
										<th style={{ padding: '8px', fontSize: '11px', textAlign: 'center' }}>Threshold</th>
										<th style={{ padding: '8px', fontSize: '11px', textAlign: 'center' }}>Deficit Below {reportData.threshold}</th>
									</>
								)}
							</tr>
						</thead>
						<tbody>
							{reportData.incidents.length === 0 ? (
								<tr>
									<td colSpan={7} style={{ padding: '24px', textAlign: 'center', color: '#10b981', fontWeight: 'bold' }}>
										✅ Great news! No power factor drops below {reportData.threshold} were recorded during this period.
									</td>
								</tr>
							) : (
								reportData.incidents.map((inc: any) => (
									<tr key={inc.id} style={{ borderBottom: '1px solid #ddd' }}>
										<td style={{ padding: '6px 8px', fontSize: '11px', textAlign: 'center' }}>{inc.id}</td>
										{reportData.timeInterval === 'episodes' ? (
											<>
												<td style={{ padding: '6px 8px', fontSize: '11px', fontWeight: 600 }}>{inc.startStr}</td>
												<td style={{ padding: '6px 8px', fontSize: '11px' }}>{inc.endStr}</td>
												<td style={{ padding: '6px 8px', fontSize: '11px', textAlign: 'center', fontWeight: 600, color: '#4f46e5' }}>{inc.durationStr}</td>
												<td style={{ padding: '6px 8px', fontSize: '11px', textAlign: 'center' }}>
													<span style={{ background: '#fee2e2', color: '#b91c1c', fontWeight: 'bold', padding: '2px 8px', borderRadius: '4px' }}>
														{inc.minPfStr}
													</span>
												</td>
												<td style={{ padding: '6px 8px', fontSize: '11px', textAlign: 'center' }}>{inc.avgPfStr}</td>
												<td style={{ padding: '6px 8px', fontSize: '11px', textAlign: 'center', color: '#dc2626', fontWeight: 600 }}>
													-{inc.deficit}
												</td>
											</>
										) : (
											<>
												<td style={{ padding: '6px 8px', fontSize: '11px', fontWeight: 600 }}>{inc.timestampStr}</td>
												<td style={{ padding: '6px 8px', fontSize: '11px' }}>{inc.meterName}</td>
												<td style={{ padding: '6px 8px', fontSize: '11px', textAlign: 'center' }}>
													<span style={{ background: '#fee2e2', color: '#b91c1c', fontWeight: 'bold', padding: '2px 8px', borderRadius: '4px' }}>
														{inc.minPfStr}
													</span>
												</td>
												<td style={{ padding: '6px 8px', fontSize: '11px', textAlign: 'center' }}>{reportData.threshold}</td>
												<td style={{ padding: '6px 8px', fontSize: '11px', textAlign: 'center', color: '#dc2626', fontWeight: 600 }}>
													-{inc.deficit}
												</td>
											</>
										)}
									</tr>
								))
							)}
						</tbody>
					</table>
					
					{/* Save, Download PDF & CSV Export Buttons */}
					<div className="no-print mt-4 pb-4 px-4" style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '10px' }}>
						<div style={{ display: 'flex', gap: '12px', justifyContent: 'center' }}>
							<button 
								className="btn btn-primary" 
								onClick={() => {
									let csvContent = 'data:text/csv;charset=utf-8,';
									if (reportData.timeInterval === 'episodes') {
										csvContent += `S.No,Start Time (IST),End Time (IST),Duration,Meter Name,Min Power Factor,Avg Power Factor,Max Deficit Below ${reportData.threshold}\n`;
										reportData.incidents.forEach((inc: any) => {
											csvContent += `"${inc.id}","${inc.startStr}","${inc.endStr}","${inc.durationStr}","${inc.meterName}","${inc.minPfStr}","${inc.avgPfStr}","${inc.deficit}"\n`;
										});
									} else {
										csvContent += `S.No,Timestamp (IST),Meter Name,Measured Power Factor,Threshold,Deficit Below ${reportData.threshold}\n`;
										reportData.incidents.forEach((inc: any) => {
											csvContent += `"${inc.id}","${inc.timestampStr}","${inc.meterName}","${inc.minPfStr}","${reportData.threshold}","${inc.deficit}"\n`;
										});
									}
									const encodedUri = encodeURI(csvContent);
									const link = document.createElement('a');
									link.setAttribute('href', encodedUri);
									link.setAttribute('download', `power_factor_report_${reportData.meterName}_${startDate}_to_${endDate}.csv`);
									document.body.appendChild(link);
									link.click();
									document.body.removeChild(link);
								}}
								style={{ minWidth: '180px' }}
							>
								<span className="material-symbols-rounded align-middle me-2">csv</span>
								Export CSV
							</button>
							<button 
								className="btn btn-dark" 
								onClick={handleDownloadReport} 
								disabled={saving}
								style={{ minWidth: '180px' }}
							>
								<span className="material-symbols-rounded align-middle me-2">{(saving && savedMsg.includes('download')) ? 'hourglass_top' : 'download'}</span>
								{(saving && savedMsg.includes('download')) ? 'Generating...' : 'Download PDF'}
							</button>
							<button
								className="btn btn-success"
								onClick={handleSaveReport}
								disabled={saving}
								style={{ minWidth: '180px' }}
							>
								<span className="material-symbols-rounded align-middle me-2">{(saving && !savedMsg.includes('download')) ? 'hourglass_top' : 'save'}</span>
								{(saving && !savedMsg.includes('download')) ? 'Saving...' : 'Save Report'}
							</button>
						</div>
						{savedMsg && (
							<div style={{ fontSize: '13px', color: savedMsg.startsWith('✅') ? '#22c55e' : '#ef4444', fontWeight: 500 }}>
								{savedMsg}
							</div>
						)}
					</div>
				</div>
			)}

			{/* Bill Report Output */}
			{reportData && reportData.type === 'billing' && (
				<div className="bill-page shadow-lg" id="bill-print-area">
					{/* Professional Header with Logo */}
					<div style={{ display: 'flex', alignItems: 'center', padding: '12px 20px', border: '1px solid #000', borderBottom: 'none' }}>
						<img src="abs-logo.png" alt="Absolute Logo" style={{ height: '45px', objectFit: 'contain' }} />
						<div style={{ flex: 1, textAlign: 'center', paddingRight: '45px' }}>
							<h1 style={{ margin: 0, fontSize: '22px', fontWeight: 'bold', color: '#0d2d5e', letterSpacing: '1px' }}>
								ABSOLUTE Motion Pvt. Ltd.
							</h1>
							<p style={{ margin: 0, fontSize: '10px', color: '#666', fontWeight: '600', textTransform: 'uppercase' }}>
								Industrial Energy Management Dashboard • Billing Extract
							</p>
						</div>
					</div>

					{/* Header */}
					<div className="header-bar"><h2>BILL OF SUPPLY FOR THE MONTH OF {reportData.billMonth.toUpperCase()}</h2></div>

					{/* Consumer Info + Bill Amounts */}
					<div className="consumer-section">
						<div className="consumer-left">
							{/* Removed Consumer No. as requested */}
							<div className="info-row"><span className="info-label">Consumer Name :</span><span>{reportData.targetName}</span></div>
							<div className="info-row"><span className="info-label">Address :</span><span>{reportData.address}</span></div>
						</div>
						<div className="consumer-right">
							<table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '10.5px' }}>
								<tbody>
									<tr>
										<td style={{ padding: '3px 6px', border: '1px solid #ccc', color: '#e30613', fontWeight: 'bold' }}>BILL DATE</td>
										<td style={{ padding: '3px 6px', border: '1px solid #ccc' }}>{reportData.billDate}</td>
										<td rowSpan={2} className="bg-blue-row" style={{ fontWeight: 'bold', fontSize: '16px', textAlign: 'center', padding: '6px 10px', border: '2px solid #0d2d5e', verticalAlign: 'middle' }}>
											{reportData.grandTotal.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
										</td>
									</tr>
									<tr>
										<td style={{ padding: '3px 6px', border: '1px solid #ccc', color: '#e30613', fontWeight: 'bold' }}>DUE DATE</td>
										<td style={{ padding: '3px 6px', border: '1px solid #ccc' }}>{reportData.dueDate}</td>
									</tr>
									<tr>
										<td style={{ padding: '3px 6px', border: '1px solid #ccc', color: '#008000', fontWeight: 'bold' }}>IF PAID UPTO</td>
										<td style={{ padding: '3px 6px', border: '1px solid #ccc' }}>{/* Usually some early payment date */} -- </td>
										<td style={{ padding: '3px 6px', border: '1px solid #ccc', color: '#008000', fontWeight: 'bold', textAlign: 'right' }}>
											{/* Early payment amount */} --
										</td>
									</tr>
									<tr>
										<td style={{ padding: '3px 6px', border: '1px solid #ccc', color: '#e30613', fontWeight: 'bold' }}>IF PAID AFTER</td>
										<td style={{ padding: '3px 6px', border: '1px solid #ccc' }}>{reportData.dueDate}</td>
										<td style={{ padding: '3px 6px', border: '1px solid #ccc', color: '#e30613', fontWeight: 'bold', textAlign: 'right' }}>
											{/* Late payment amount roughly */} --
										</td>
									</tr>
									<tr>
										<td style={{ padding: '3px 6px', border: '1px solid #ccc', fontWeight: 'bold' }}>Last Receipt No./Date</td>
										<td colSpan={2} style={{ padding: '3px 6px', border: '1px solid #ccc' }}>/--</td>
									</tr>
									<tr>
										<td style={{ padding: '3px 6px', border: '1px solid #ccc', fontWeight: 'bold' }}>Last Month Payment</td>
										<td colSpan={2} style={{ padding: '3px 6px', border: '1px solid #ccc' }}>00.00</td>
									</tr>
									<tr>
										<td style={{ padding: '3px 6px', border: '1px solid #ccc', fontWeight: 'bold' }}>Scale / Sector</td>
										<td colSpan={2} style={{ padding: '3px 6px', border: '1px solid #ccc' }}>Small Scale /Private Sector</td>
									</tr>
								</tbody>
							</table>
						</div>
					</div>

					{/* Technical Details */}
					<div className="tech-section">
						<div className="tech-row" style={{ gridTemplateColumns: 'repeat(6,1fr)' }}>
							<div className="tech-cell"><div className="tech-label">Email ID :</div><div>{reportData.userEmail}</div></div>
							<div className="tech-cell"><div className="tech-label">Activity :</div><div>{reportData.activity}</div></div>
							<div className="tech-cell"><div className="tech-label">Meter Name :</div><div>{reportData.meterName}</div></div>
							<div className="tech-cell"><div className="tech-label">Seasonal :</div><div>N</div></div>
							<div className="tech-cell" style={{ gridColumn: 'span 2' }}><div className="tech-label">Load Shed Ind :</div></div>
						</div>
						<div className="tech-row" style={{ gridTemplateColumns: 'repeat(6,1fr)' }}>
							<div className="tech-cell"><div className="tech-label">Mobile No. :</div><div>{reportData.mobileNo}</div></div>
							<div className="tech-cell"><div className="tech-label">Tariff :</div><div>{reportData.currentTariffCategory}</div></div>
							<div className="tech-cell"><div className="tech-label">Connected Load (KW):</div><div>--</div></div>
							<div className="tech-cell"><div className="tech-label">Urban/Rural Flag :</div><div>--</div></div>
							<div className="tech-cell"><div className="tech-label">Express Feeder Flag :</div><div>N</div></div>
							<div className="tech-cell"></div>
						</div>
						<div className="tech-row" style={{ gridTemplateColumns: 'repeat(6,1fr)' }}>
							<div className="tech-cell"><div className="tech-label">Contract Demand (KVA) :</div><div>{reportData.currentContractDemand}</div></div>
							<div className="tech-cell"><div className="tech-label">40% of Con. Demand(KVA) :</div><div>{reportData.currentContractDemand * 0.4}</div></div>
							<div className="tech-cell"><div className="tech-label">Feeder Voltage (KV) :</div><div>--</div></div>
							<div className="tech-cell"><div className="tech-label">LIS Indicator :</div></div>
							<div className="tech-cell" style={{ gridColumn: 'span 2' }}></div>
						</div>
						<div className="tech-row" style={{ gridTemplateColumns: 'repeat(6,1fr)' }}>
							<div className="tech-cell"><div className="tech-label">Sanctioned load (KW) :</div><div>--</div></div>
							<div className="tech-cell" style={{ gridColumn: 'span 5' }}></div>
						</div>
						<div className="tech-row" style={{ gridTemplateColumns: 'repeat(6,1fr)' }}>
							<div className="tech-cell"><div className="tech-label">DTC :</div><div>--</div></div>
							<div className="tech-cell"><div className="tech-label">PC-MR-ROUTE-SEQ :</div><div>--</div></div>
							<div className="tech-cell"><div className="tech-label">BU :</div><div>--</div></div>
							<div className="tech-cell"><div className="tech-label">PC :</div><div>--</div></div>
							<div className="tech-cell" style={{ gridColumn: 'span 2' }}></div>
						</div>
						<div className="tech-row" style={{ gridTemplateColumns: 'repeat(6,1fr)' }}>
							<div className="tech-cell"><div className="tech-label">Date of Connection :</div><div>--</div></div>
							<div className="tech-cell"><div className="tech-label">Category :</div><div>LT Industry General</div></div>
							<div className="tech-cell"><div className="tech-label">GSTIN :</div></div>
							<div className="tech-cell" style={{ gridColumn: 'span 3' }}></div>
						</div>
						<div className="tech-row" style={{ gridTemplateColumns: 'repeat(6,1fr)' }}>
							<div className="tech-cell"><div className="tech-label">Supply at :</div><div>LT</div></div>
							<div className="tech-cell"><div className="tech-label">Elec. Duty :</div><div>--</div></div>
							<div className="tech-cell"><div className="tech-label">PAN :</div></div>
							<div className="tech-cell" style={{ gridColumn: 'span 3' }}></div>
						</div>
						<div className="tech-row" style={{ gridTemplateColumns: 'repeat(6,1fr)' }}>
							<div className="tech-cell"><div className="tech-label">Prev. Highest (Mth) :</div></div>
							<div className="tech-cell"><div className="tech-label">Prev. Highest Demand (KVA) :</div></div>
							<div className="tech-cell" style={{ gridColumn: 'span 4' }}></div>
						</div>
						<div className="tech-row" style={{ gridTemplateColumns: 'repeat(6,1fr)' }}>
							<div className="tech-cell"><div className="tech-label">Security Deposit Rs. :</div><div>--</div></div>
							<div className="tech-cell"><div className="tech-label">Addl. S.D.Demanded Rs :</div><div>00.00</div></div>
							<div className="tech-cell" style={{ gridColumn: 'span 4' }}></div>
						</div>
						<div className="tech-row" style={{ gridTemplateColumns: 'repeat(6,1fr)' }}>
							<div className="tech-cell"><div className="tech-label">Bank Guarantee Rs. :</div><div>0.00</div></div>
							<div className="tech-cell"><div className="tech-label">S.D. Arrears Rs. :</div><div>--</div></div>
							<div className="tech-cell" style={{ gridColumn: 'span 4' }}></div>
						</div>
					</div>

					{/* Current Consumption Details */}
					<div className="section-title">CURRENT CONSUMPTION DETAILS</div>
					<table className="data-table">
						<thead>
							<tr>
								<th>Reading Date</th>
								<th>KWH</th>
								<th>KVAH</th>
								<th>RKVAH(LAG)</th>
								<th>RKVAH(LEAD)</th>
								<th>KW(MD)</th>
								<th>KVA(MD)</th>
							</tr>
						</thead>
						<tbody>
							<tr>
								<td>Current {reportData.period.split(' to ')[1]}</td>
								<td>{reportData.overallEnd.toLocaleString('en-IN', { maximumFractionDigits: 3 })}</td>
								<td>{reportData.kvahData?.end > 0 ? reportData.kvahData.end.toLocaleString('en-IN', { maximumFractionDigits: 3 }) : '--'}</td>
								<td>{reportData.lagData?.end > 0 ? reportData.lagData.end.toLocaleString('en-IN', { maximumFractionDigits: 3 }) : '--'}</td>
								<td>{reportData.leadData?.end > 0 ? reportData.leadData.end.toLocaleString('en-IN', { maximumFractionDigits: 3 }) : '--'}</td>
								<td rowSpan={8} style={{ verticalAlign: 'middle', textAlign: 'center', background: '#fff' }}>
									{reportData.actualKwMd > 0 ? reportData.actualKwMd.toLocaleString('en-IN', { maximumFractionDigits: 3 }) : '0.000'}
								</td>
								<td rowSpan={8} style={{ verticalAlign: 'middle', textAlign: 'center', background: '#fff' }}>
									{reportData.actualDemand.toLocaleString('en-IN', { maximumFractionDigits: 3 })}
								</td>
							</tr>
							<tr>
								<td>Previous {reportData.period.split(' to ')[0]}</td>
								<td>{reportData.overallStart.toLocaleString('en-IN', { maximumFractionDigits: 3 })}</td>
								<td>{reportData.kvahData?.start > 0 ? reportData.kvahData.start.toLocaleString('en-IN', { maximumFractionDigits: 3 }) : '--'}</td>
								<td>{reportData.lagData?.start > 0 ? reportData.lagData.start.toLocaleString('en-IN', { maximumFractionDigits: 3 }) : '--'}</td>
								<td>{reportData.leadData?.start > 0 ? reportData.leadData.start.toLocaleString('en-IN', { maximumFractionDigits: 3 }) : '--'}</td>
							</tr>
							<tr>
								<td>Difference</td>
								<td>{(reportData.overallEnd - reportData.overallStart).toLocaleString('en-IN', { maximumFractionDigits: 3 })}</td>
								<td>{reportData.fetchedKvah > 0 ? reportData.fetchedKvah.toLocaleString('en-IN', { maximumFractionDigits: 3 }) : '0.000'}</td>
								<td>{reportData.fetchedLag > 0 ? reportData.fetchedLag.toLocaleString('en-IN', { maximumFractionDigits: 3 }) : '0.000'}</td>
								<td>{reportData.fetchedLead > 0 ? reportData.fetchedLead.toLocaleString('en-IN', { maximumFractionDigits: 3 }) : '0.000'}</td>
							</tr>
							<tr>
								<td>Multiplying Factor</td>
								<td>1.000</td>
								<td>1.000</td>
								<td>1.000</td>
								<td>1.000</td>
							</tr>
							<tr>
								<td>Consumption</td>
								<td>{((reportData.overallEnd - reportData.overallStart) * 1).toLocaleString('en-IN', { maximumFractionDigits: 3 })}</td>
								<td>{reportData.fetchedKvah > 0 ? reportData.fetchedKvah.toLocaleString('en-IN', { maximumFractionDigits: 3 }) : '0.000'}</td>
								<td>{reportData.fetchedLag > 0 ? reportData.fetchedLag.toLocaleString('en-IN', { maximumFractionDigits: 3 }) : '0.000'}</td>
								<td>{reportData.fetchedLead > 0 ? reportData.fetchedLead.toLocaleString('en-IN', { maximumFractionDigits: 3 }) : '0.000'}</td>
							</tr>
							<tr>
								<td>LT Metering</td>
								<td>0.000</td>
								<td>0.000</td>
								<td>0.000</td>
								<td>0.000</td>
							</tr>
							<tr>
								<td>Adjustment</td>
								<td>0.000</td>
								<td>0.000</td>
								<td>0.000</td>
								<td>0.000</td>
							</tr>
							<tr>
								<td>Assessed Consump</td>
								<td>0.000</td>
								<td>0.000</td>
								<td>0.000</td>
								<td>0.000</td>
							</tr>
							<tr className="bg-blue-row" style={{ fontWeight: 'bold' }}>
								<td>Total Consumption</td>
								<td>{((reportData.overallEnd - reportData.overallStart) * 1).toLocaleString('en-IN', { maximumFractionDigits: 3 })}</td>
								<td>{reportData.fetchedKvah > 0 ? reportData.fetchedKvah.toLocaleString('en-IN', { maximumFractionDigits: 3 }) : '0.000'}</td>
								<td>{reportData.fetchedLag > 0 ? reportData.fetchedLag.toLocaleString('en-IN', { maximumFractionDigits: 3 }) : '0.000'}</td>
								<td>{reportData.fetchedLead > 0 ? reportData.fetchedLead.toLocaleString('en-IN', { maximumFractionDigits: 3 }) : '0.000'}</td>
								<td style={{ textAlign: 'center' }}>{reportData.actualKwMd > 0 ? reportData.actualKwMd.toLocaleString('en-IN', { maximumFractionDigits: 3 }) : '0.000'}</td>
								<td style={{ textAlign: 'center' }}>{reportData.actualDemand.toLocaleString('en-IN', { maximumFractionDigits: 3 })}</td>
							</tr>
						</tbody>
					</table>

					{/* Billing Details */}
					<div className="billing-details-section">
						<div className="bd-left">
							<div className="bd-section-title">BILLING DETAILS</div>
							<table className="bd-table" style={{ marginBottom: '4px' }}>
								<tbody>
									<tr><td>Billed Demand (KVA)</td><td className="right">{reportData.billedDemand.toFixed(2)}</td><td>@ Rs.</td><td className="right">{reportData.currentDemandChargeRate.toFixed(2)}</td></tr>
									<tr><td>Assessed P.F.</td><td></td><td>Avg. P.F.</td><td className="right">{reportData.powerFactor.toFixed(3)}</td></tr>
									<tr><td>Billed P.F.</td><td className="right">{reportData.powerFactor.toFixed(3)}</td><td>L.F.</td><td></td></tr>
								</tbody>
							</table>
							<table className="bd-table" style={{ marginBottom: '4px' }}>
								<thead><tr><th>Consumption Type</th><th>Units</th><th>Rate</th><th>Charges Rs.</th></tr></thead>
								<tbody>
									<tr><td>Industrial</td><td className="right">{reportData.fetchedKvah > 0 ? reportData.fetchedKvah.toLocaleString('en-IN', { maximumFractionDigits: 2 }) : reportData.units.toLocaleString('en-IN', { maximumFractionDigits: 2 })}</td><td className="right">{reportData.baseEnergyRate.toFixed(2)}</td><td className="right">{reportData.industrialCharges.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</td></tr>
									<tr><td>Residential</td><td className="right">0</td><td className="right">0.00</td><td className="right">0.00</td></tr>
									<tr><td>Commercial</td><td className="right">0</td><td className="right">0.00</td><td className="right">0.00</td></tr>
								</tbody>
							</table>
							<table className="bd-table" style={{ marginBottom: '4px' }}>
								<thead><tr><th>E.D. on(Rs)</th><th>Rate %</th><th colSpan={2}>Amount Rs.</th></tr></thead>
								<tbody>
									<tr><td className="right">{reportData.taxableBase.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</td><td className="right">{reportData.electricityDutyPct}%</td><td colSpan={2} className="right">{reportData.totalElectricityDuty.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</td></tr>
									<tr><td className="right">0.00</td><td className="right">0</td><td colSpan={2} className="right">0.00</td></tr>
									<tr><td className="right">0.00</td><td className="right">0</td><td colSpan={2} className="right">0.00</td></tr>
								</tbody>
							</table>
							<table className="tod-table">
								<thead><tr><th>TOD Zone</th><th>Rate</th><th>Units</th><th>Cost Rs.</th><th>Charges Rs.</th></tr></thead>
								<tbody>
									{reportData.buckets.map((b: any, i: number) => (
										<tr key={i}>
											<td>{b.name} ({b.time})</td>
											<td>{b.rate}</td>
											<td>{b.consumption.toLocaleString('en-IN', { maximumFractionDigits: 2 })}</td>
											<td>{b.baseCharges.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</td>
											<td>{b.todCharges.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</td>
										</tr>
									))}
								</tbody>
							</table>
							<div className="amount-words" style={{ marginTop: '6px' }}>
								Amount<br />
								<strong>₹ {reportData.grandTotal.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</strong>
							</div>
						</div>

						<div className="bd-right">
							<div className="bd-section-title">&nbsp;</div>
							<table className="charges-table">
								<tbody>
									<tr><td>Demand Charges</td><td className="right">{reportData.demandCharges.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</td></tr>
									<tr><td>Wheeling Charge</td><td className="right">{reportData.totalWheeling.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</td></tr>
									<tr><td>Energy Charges</td><td className="right">{reportData.industrialCharges.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</td></tr>
									<tr><td>TOD Tariff EC</td><td className="right">{reportData.netTOD.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</td></tr>
									<tr><td>FAC</td><td className="right">{reportData.totalFAC.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</td></tr>
									<tr><td>Electricity Duty</td><td className="right">{reportData.totalElectricityDuty.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</td></tr>
									<tr><td>Other charges</td><td className="right">0.00</td></tr>
									<tr><td>Tax on Sale</td><td className="right">{reportData.totalTaxOnSale.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</td></tr>
									<tr><td>P.F. Penal Charges/P.F. Inc.</td><td className="right">{reportData.powerFactorPenalty.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</td></tr>
									<tr><td>Charges For Excess Demand</td><td className="right">{reportData.excessDemandCharges.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</td></tr>
									<tr><td>Debit Bill Adjustment</td><td className="right">0.00</td></tr>
									<tr className="bg-blue-row">
										<td style={{ fontWeight: 'bold' }}>TOTAL CURRENT BILL</td>
										<td className="right" style={{ fontWeight: 'bold' }}>
											{reportData.grandTotal.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
										</td>
									</tr>
									<tr><td>Current Interest</td><td className="right">0.00</td></tr>
									<tr><td>Principle Arrears</td><td className="right">0.00</td></tr>
									<tr><td>Interest Arrears</td><td className="right">0.00</td></tr>
									<tr className="bg-red-row">
										<td style={{ fontWeight: 'bold', fontSize: '12px' }}>Total Bill (Rounded) Rs.</td>
										<td className="right" style={{ fontWeight: 'bold', fontSize: '12px' }}>
											{reportData.grandTotal.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
										</td>
									</tr>
									<tr className="highlight"><td>Delayed Payment Charges Rs.</td><td className="right">0.00</td></tr>
									<tr className="bg-blue-row">
										<td style={{ fontSize: '9px' }}>Amount Payable {reportData.dueDate} After<br />Amount Rounded to Nearest Rs.(10/-)</td>
										<td className="right" style={{ fontWeight: 'bold', fontSize: '13px' }}>
											₹ {reportData.roundedPayable?.toLocaleString('en-IN') || reportData.grandTotal.toLocaleString('en-IN')}
										</td>
									</tr>
								</tbody>
							</table>
						</div>
					</div>

					<div className="no-print mt-4 pb-4 px-4" style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '10px' }}>
						<div style={{ display: 'flex', gap: '12px', justifyContent: 'center' }}>
							<button 
								className="btn btn-dark" 
								onClick={handleDownloadReport} 
								disabled={saving}
								style={{ minWidth: '180px' }}
							>
								<span className="material-symbols-rounded align-middle me-2">{(saving && savedMsg.includes('download')) ? 'hourglass_top' : 'download'}</span>
								{(saving && savedMsg.includes('download')) ? 'Generating...' : 'Download PDF'}
							</button>
							<button
								className="btn btn-success"
								onClick={handleSaveReport}
								disabled={saving}
								style={{ minWidth: '180px' }}
							>
								<span className="material-symbols-rounded align-middle me-2">{(saving && !savedMsg.includes('download')) ? 'hourglass_top' : 'save'}</span>
								{(saving && !savedMsg.includes('download')) ? 'Saving...' : 'Save Report'}
							</button>
						</div>
						{savedMsg && (
							<div style={{ fontSize: '13px', color: savedMsg.startsWith('✅') ? '#22c55e' : '#ef4444', fontWeight: 500 }}>
								{savedMsg}
							</div>
						)}
					</div>
				</div>
			)}
		</div>
	);
}