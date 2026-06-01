/* eslint-disable jsdoc/require-returns */
import './dashboard.css';
import SimpleLinePage from './SimpleLinePage';
import { CircularProgressbar } from 'react-circular-progressbar';
import 'react-circular-progressbar/dist/styles.css';
import * as React from 'react';
import { useAppDispatch, useAppSelector } from '../redux/reduxHooks';
import { selectActiveSourceMeters, metersApi } from '../redux/api/metersApi';
import { useDashboardSettings } from '../hooks/useDashboardSettings';
import { getDeviceFromIdentifier } from '../utils/meterUtils';
import { MeterData } from '../types/redux/meters';
import { selectTheme, selectSelectedDeviceId, setSelectedDeviceId } from '../redux/slices/appStateSlice';
import { selectAllowedSourceIds, selectIsAdmin, selectIsLoggedIn } from '../redux/slices/currentUserSlice';
import { getToken } from '../utils/token';

interface DeviceGroupProps {
	device: string;
	deviceMeters: MeterData[];
	isExpanded: boolean;
	onToggle: (device: string) => void;
}

const DeviceGroup = React.memo(({ device, deviceMeters, isExpanded, onToggle }: DeviceGroupProps) => {
	return (
		<div className="device-group-container">
			<div
				className="device-group-header"
				onClick={() => onToggle(device)}
			>
				<div className="device-info">
					<span className={`material-symbols-rounded expand-icon ${isExpanded ? 'expanded' : ''}`}>
						chevron_right
					</span>
					<span className="material-symbols-rounded device-icon">
						router
					</span>
					<h1 className="device-name">{device}</h1>
				</div>
				<div className="device-count">
					<span>{deviceMeters.length} Telemetry</span>
				</div>
			</div>
			{isExpanded && (
				<div className="device-meters-list show">
					{deviceMeters.map(meter => (
						<div className="meter-status-info" key={meter.id}>
							<div className="meter-stat">
								<div className="stat-icon">
									<span className="material-symbols-rounded" style={{ color: meter.enabled ? '#059669' : '#9CA3AF' }}>
										{meter.enabled ? 'check_circle' : 'cancel'}
									</span>
								</div>
								<div className="stat-heading">
									<h1>{meter.name || meter.identifier}</h1>
									<p>{meter.enabled ? 'Active' : 'Inactive'}</p>
								</div>
							</div>
						</div>
					))}
				</div>
			)}
		</div>
	);
});

DeviceGroup.displayName = 'DeviceGroup';


export type DashboardStats = {
	totalKwh: string;
	totalKvah: string;
	presentUnit?: string;
	currentDemand: string;
	demandTrend: 'up' | 'down';
	loadUtil: string;
	energyBudget: string;
	powerFactor: string;
	latestTs: string | null;
	monthlyConsumption?: string;
	energyBudgetKwh?: number;
	energyRate?: number;
};

interface MqttSourceInfo {
	id: number;
	topic: string;
	broker_url: string;
}

export default function DashboardComponents() {
	// Ensure meters are fetched
	metersApi.useGetMetersQuery();

	const [mqttAlert, setMqttAlert] = React.useState<{ offline: boolean; sourceName?: string; lastSeen?: string } | null>(null);

	React.useEffect(() => {
		const checkMqttAlert = async () => {
			if (document.hidden) return; // Pause polling when tab is inactive / in background
			try {
				const res = await fetch('/api/mqtt/alert-status');
				if (res.ok) {
					const data = await res.json();
					setMqttAlert(data);
				}
			} catch (err) {
				console.error('MQTT alert status fetch error', err);
			}
		};
		checkMqttAlert();
		const interval = setInterval(checkMqttAlert, 30000);
		return () => clearInterval(interval);
	}, []);

	const activeSourceMeters = useAppSelector(selectActiveSourceMeters);
	const { settings, isLoaded } = useDashboardSettings();
	const sidebarCollapsed = useAppSelector(state => state.appState.sidebarCollapsed);
	const theme = useAppSelector(selectTheme);
	const isDarkMode = theme === 'dark';

	const dispatch = useAppDispatch();
	const [mqttSources, setMqttSources] = React.useState<MqttSourceInfo[]>([]);
	const [activeSourceId, setActiveSourceId] = React.useState<number | null>(null);
	const selectedDevice = useAppSelector(selectSelectedDeviceId);
	const allowedSourceIds = useAppSelector(selectAllowedSourceIds);
	const isAdmin = useAppSelector(selectIsAdmin);
	const isLoggedIn = useAppSelector(selectIsLoggedIn);

	const setSelectedDevice = (id: string | null) => {
		dispatch(setSelectedDeviceId(id));
	};

	// Fetch MQTT sources and active source ID (RBAC-filtered)
	React.useEffect(() => {
		const fetchMqttContext = async () => {
			try {
				const token = getToken();
				const headers: Record<string, string> = {};
				if (token) headers['token'] = token;

				// Logged-in non-admin with zero grants = no source access at all
				if (isLoggedIn && !isAdmin && allowedSourceIds.length === 0) {
					setMqttSources([]);
					setActiveSourceId(null);
					return;
				}

				const mqttRes = await fetch('/api/mqtt', { headers });
				if (mqttRes.ok) {
					const data = await mqttRes.json();
					let sources: MqttSourceInfo[] = data.sources || [];

					// Defense-in-depth: client-side filter by allowedSourceIds for non-admin
					if (isLoggedIn && !isAdmin && allowedSourceIds.length > 0) {
						const allowedSet = new Set(allowedSourceIds);
						sources = sources.filter(s => allowedSet.has(s.id));
					}

					setMqttSources(sources);
					// If user only has access to one source, auto-select it
					if (!isAdmin && sources.length === 1) {
						setActiveSourceId(sources[0].id);
					} else {
						setActiveSourceId(data.activeId);
					}
				}
			} catch (err) {
				console.error('Error fetching MQTT context', err);
			}
		};
		fetchMqttContext();
	}, [isAdmin, isLoggedIn, allowedSourceIds]);

	const handleSwitchSource = async (id: number) => {
		try {
			const res = await fetch(`/api/mqtt/active/${id}`, { method: 'PUT' });
			if (res.ok) {
				setActiveSourceId(id);
			}
		} catch (err) {
			console.error('Error switching MQTT source', err);
		}
	};
	
	const [stats, setStats] = React.useState<DashboardStats>({
		totalKwh: '0.00',
		totalKvah: '0.00',
		presentUnit: '0.00',
		currentDemand: '0.00',
		demandTrend: 'up',
		loadUtil: '0.0',
		energyBudget: '0.0',
		powerFactor: '1.000',
		latestTs: null,
		monthlyConsumption: '0.00',
		energyBudgetKwh: 0,
		energyRate: 0
	});
	const [lastDisplayed, setLastDisplayed] = React.useState<string>(new Date().toLocaleTimeString());

	// Sparkline history (last 15 readings)
	const [kwhHistory, setKwhHistory] = React.useState<number[]>([]);
	const [kvahHistory, setKvahHistory] = React.useState<number[]>([]);
	const [demandHistory, setDemandHistory] = React.useState<number[]>([]);
	// Track previous cumulative values to compute deltas for kWh/kVAh sparklines
	const prevKwhRef = React.useRef<number | null>(null);
	const prevKvahRef = React.useRef<number | null>(null);

	// Build smooth cubic-bezier SVG path from a data array
	const buildSparkPath = (data: number[], w = 80, h = 40): string => {
		if (data.length < 2) return `M0 ${h} L${w} ${h / 2}`;
		const min = Math.min(...data);
		const max = Math.max(...data);
		const range = max - min || 1;
		const pts = data.map((v, i) => ({
			x: (i / (data.length - 1)) * w,
			y: h - ((v - min) / range) * (h - 6) - 3
		}));
		// Cubic bezier with horizontal control points for smooth curves
		let d = `M${pts[0].x.toFixed(1)},${pts[0].y.toFixed(1)}`;
		for (let i = 0; i < pts.length - 1; i++) {
			const dx = (pts[i + 1].x - pts[i].x) * 0.5;
			const cp1x = (pts[i].x + dx).toFixed(1);
			const cp1y = pts[i].y.toFixed(1);
			const cp2x = (pts[i + 1].x - dx).toFixed(1);
			const cp2y = pts[i + 1].y.toFixed(1);
			d += ` C${cp1x},${cp1y} ${cp2x},${cp2y} ${pts[i + 1].x.toFixed(1)},${pts[i + 1].y.toFixed(1)}`;
		}
		return d;
	};

	const lastKwhPt = React.useMemo(() => {
		if (kwhHistory.length < 2) return { cx: 100, cy: 4 };
		const min = Math.min(...kwhHistory); const max = Math.max(...kwhHistory); const range = max - min || 1;
		const last = kwhHistory[kwhHistory.length - 1];
		return { cx: 100, cy: 45 - ((last - min) / range) * 39 - 3 };
	}, [kwhHistory]);

	const lastKvahPt = React.useMemo(() => {
		if (kvahHistory.length < 2) return { cx: 100, cy: 4 };
		const min = Math.min(...kvahHistory); const max = Math.max(...kvahHistory); const range = max - min || 1;
		const last = kvahHistory[kvahHistory.length - 1];
		return { cx: 100, cy: 45 - ((last - min) / range) * 39 - 3 };
	}, [kvahHistory]);

	const lastDemandPt = React.useMemo(() => {
		if (demandHistory.length < 2) return { cx: 100, cy: 4 };
		const min = Math.min(...demandHistory); const max = Math.max(...demandHistory); const range = max - min || 1;
		const last = demandHistory[demandHistory.length - 1];
		return { cx: 100, cy: 45 - ((last - min) / range) * 39 - 3 };
	}, [demandHistory]);


	React.useEffect(() => {
		if (!isLoaded) return;
		const fetchStats = async () => {
			try {
				// Get the active tariff (latest entry by effectiveDate)
				const rateHistory = settings.rateHistory ?? [];
				const activeTariff = rateHistory.length > 0
					? [...rateHistory].sort((a, b) => b.effectiveDate.localeCompare(a.effectiveDate))[0]
					: null;
				const contractDemand = activeTariff?.contractDemand ?? 100;
				const energyBudgetKwh = settings.energyBudgetKwh ?? 0;
				const energyRate = activeTariff?.energyRate ?? 0;

				const params = new URLSearchParams();
				
				const customDevice = settings.customDashboardDevices?.find(d => d.id === selectedDevice);
				if (customDevice) {
					if (customDevice.totalKwhMeterId) params.set('meters', String(customDevice.totalKwhMeterId));
					if (customDevice.peakDemandMeterId) params.set('demandMeters', String(customDevice.peakDemandMeterId));
					if (customDevice.powerFactorMeterId) params.set('powerFactorMeters', String(customDevice.powerFactorMeterId));
					if (customDevice.energyMeterId) params.set('budgetMeters', String(customDevice.energyMeterId));
					if (customDevice.totalKvahMeterId) params.set('kvahMeters', String(customDevice.totalKvahMeterId));
					
					// Override budget/rate if specified on the device
					if (customDevice.energyBudgetKwh != null) params.set('energyBudgetKwh', String(customDevice.energyBudgetKwh));
					else params.set('energyBudgetKwh', String(energyBudgetKwh));
					
					if (customDevice.energyRate != null) params.set('energyRate', String(customDevice.energyRate));
					else params.set('energyRate', String(energyRate));
				} else {
					if (settings.totalKwhMeterIds && settings.totalKwhMeterIds.length > 0) {
						params.set('meters', settings.totalKwhMeterIds.join(','));
					}
					if (settings.currentDemandMeterIds && settings.currentDemandMeterIds.length > 0) {
						params.set('demandMeters', settings.currentDemandMeterIds.join(','));
					}
					if (settings.powerFactorMeterIds && settings.powerFactorMeterIds.length > 0) {
						params.set('powerFactorMeters', settings.powerFactorMeterIds.join(','));
					}
					params.set('energyBudgetKwh', String(energyBudgetKwh));
					params.set('energyRate', String(energyRate));
				}

				params.set('contractDemand', String(contractDemand));
				// Pass active MQTT source to filter stats
				if (activeSourceId) {
					params.set('sourceId', String(activeSourceId));
				}

				const res = await fetch(`/api/dashboard/stats?${params.toString()}`);
				if (res.ok) {
					const data = await res.json();
					setStats(data);
					setLastDisplayed(new Date().toLocaleTimeString());
					// Append to sparkline histories (keep last 15 points)
					const kwh = parseFloat(data.totalKwh) || 0;
					const kvah = parseFloat(data.totalKvah) || 0;
					const demand = parseFloat(data.currentDemand) || 0;
					// For cumulative kWh/kVAh, store the delta vs previous reading so
					// the sparkline shows rate-of-change rather than a flat total
					const kwhDelta = prevKwhRef.current !== null ? Math.max(0, kwh - prevKwhRef.current) : 0;
					const kvahDelta = prevKvahRef.current !== null ? Math.max(0, kvah - prevKvahRef.current) : 0;
					prevKwhRef.current = kwh;
					prevKvahRef.current = kvah;
					setKwhHistory(prev => [...prev.slice(-14), kwhDelta]);
					setKvahHistory(prev => [...prev.slice(-14), kvahDelta]);
					setDemandHistory(prev => [...prev.slice(-14), demand]);
				}
			} catch (err) {
				console.error('Error fetching dashboard stats', err);
			}
		};
		fetchStats();
		const interval = setInterval(fetchStats, 10000); // 10s refresh
		return () => clearInterval(interval);
	}, [settings, activeSourceId, selectedDevice]);

	// ✅ Trigger window resize when sidebar toggles to refresh graphs
	React.useEffect(() => {
		const timer = setTimeout(() => {
			window.dispatchEvent(new Event('resize'));
		}, 350); // Slightly more than the 300ms transition
		return () => clearTimeout(timer);
	}, [sidebarCollapsed]);

	const filteredMeters = React.useMemo(() => {
		if (!activeSourceMeters) return [];
		let meters = activeSourceMeters;
		
		// If meter status meters are configured in settings, filter to those
		if (settings.meterStatusMeterIds.length > 0) {
			const statusSet = new Set(settings.meterStatusMeterIds);
			meters = meters.filter(m => statusSet.has(m.id));
		}
		return meters.slice(0, 1000); // Limit to 1000 for performance
	}, [activeSourceMeters, settings.meterStatusMeterIds]);

	const [expandedDevices, setExpandedDevices] = React.useState<Record<string, boolean>>({});

	const toggleDevice = (device: string) => {
		setExpandedDevices(prev => ({
			...prev,
			[device]: !prev[device]
		}));
	};

	const groupedMeters = React.useMemo(() => {
		const groups: Record<string, typeof filteredMeters> = {};
		filteredMeters.forEach(meter => {
			const device = getDeviceFromIdentifier(meter.identifier, meter.name);
			if (!groups[device]) groups[device] = [];
			groups[device].push(meter);
		});
		return groups;
	}, [filteredMeters]);

	React.useEffect(() => {
		if (settings.customDashboardDevices && settings.customDashboardDevices.length > 0) {
			const devices = settings.customDashboardDevices.map(d => d.id);
			if (!selectedDevice && devices.length > 0) {
				setSelectedDevice(devices[0]);
			} else if (selectedDevice && !devices.includes(selectedDevice)) {
				setSelectedDevice(devices.length > 0 ? devices[0] : null);
			}
		} else {
			const devices = Object.keys(groupedMeters);
			if (!selectedDevice && devices.length > 0) {
				setSelectedDevice(devices[0]);
			} else if (selectedDevice && !devices.includes(selectedDevice)) {
				setSelectedDevice(devices.length > 0 ? devices[0] : null);
			}
		}
	}, [groupedMeters, selectedDevice, settings.customDashboardDevices]);

	const customDevice = settings.customDashboardDevices?.find(d => d.id === selectedDevice);

	// Derive graph label from loaded meter names
	const graphLabel = React.useMemo(() => {
		const cd = selectedDevice ? settings.customDashboardDevices?.find(d => d.id === selectedDevice) : null;
		let meterIds: number[] = [];
		if (cd?.energyConsumptionMeterIds && cd.energyConsumptionMeterIds.length > 0) {
			meterIds = cd.energyConsumptionMeterIds.filter(id => id != null) as number[];
		} else if (settings.dashboardMeterIds.length > 0) {
			meterIds = settings.dashboardMeterIds;
		}
		if (meterIds.length === 0 || !activeSourceMeters || activeSourceMeters.length === 0) return 'Energy Consumption';

		const idSet = new Set(meterIds);
		const names = activeSourceMeters
			.filter(m => idSet.has(m.id))
			.map(m => (m.identifier || m.name || '').toLowerCase());
		const combined = names.join(' ');

		// Pattern-based detection from meter identifiers
		// Note: \b doesn't work across underscores (e.g. _Voltage_), so we use [_/\s] or non-alpha boundaries
		const hasVoltage = /(?:^|[_/\s])(?:v[123]n?|v[rsy]|voltage|volt|vll|vln)(?:$|[_/\s])/i.test(combined);
		const hasCurrent = /(?:^|[_/\s])(?:i[123]|i[rsy]|current|amp)(?:$|[_/\s])/i.test(combined);
		const hasPF = /(?:^|[_/\s])(?:pf|power[_\s]?factor)(?:$|[_/\s])/i.test(combined);
		const hasFreq = /(?:^|[_/\s])(?:freq|hz)(?:$|[_/\s])/i.test(combined);
		const hasKwh = /kwh/i.test(combined);
		const hasKvah = /kvah/i.test(combined);
		const hasKw = /(?:^|[_/\s])kw(?:$|[_/\s])/i.test(combined) && !hasKwh;
		const hasKva = /(?:^|[_/\s])kva(?:$|[_/\s])/i.test(combined) && !hasKvah;
		const hasKvar = /kvar/i.test(combined);
		const hasThd = /(?:^|[_/\s])thd(?:$|[_/\s])/i.test(combined);

		if (hasCurrent && !hasVoltage && !hasKwh && !hasPF) return 'Current';
		if (hasVoltage && !hasCurrent && !hasKwh && !hasPF) return 'Voltage';
		if (hasPF && !hasKwh && !hasVoltage && !hasCurrent) return 'Power Factor';
		if (hasFreq && !hasKwh && !hasVoltage && !hasCurrent) return 'Frequency';
		if (hasThd && !hasKwh && !hasVoltage && !hasCurrent) return 'THD';
		if (hasKvah) return 'Apparent Energy (kVAh)';
		if (hasKwh) return 'Energy Consumption';
		if (hasKva) return 'Apparent Power (kVA)';
		if (hasKw) return 'Power';
		if (hasKvar) return 'Reactive Power (kVAR)';

		return 'Energy Consumption';
	}, [selectedDevice, settings.customDashboardDevices, settings.dashboardMeterIds, activeSourceMeters]);

	const isTotalKwhMapped = selectedDevice && (customDevice 
		? !!customDevice.totalKwhMeterId 
		: !!selectedDevice);
		
	const isDemandMapped = selectedDevice && (customDevice 
		? !!customDevice.peakDemandMeterId 
		: !!selectedDevice);
		
	const isPowerFactorMapped = selectedDevice && (customDevice 
		? !!customDevice.powerFactorMeterId 
		: !!selectedDevice);

	const isTotalKvahMapped = selectedDevice && (customDevice 
		? !!customDevice.totalKvahMeterId 
		: !!selectedDevice);

	const displayMeters = React.useMemo(() => {
		if (settings.customDashboardDevices && settings.customDashboardDevices.length > 0 && selectedDevice) {
			const dev = settings.customDashboardDevices.find(d => d.id === selectedDevice);
			if (dev && dev.name) {
				return groupedMeters[dev.name] || [];
			}
		}
		if (selectedDevice) {
			return groupedMeters[selectedDevice] || [];
		}
		return filteredMeters;
	}, [filteredMeters, settings.customDashboardDevices, selectedDevice, groupedMeters]);

	return (
		<main>
			{mqttAlert && mqttAlert.offline && (
				<div className="mqtt-offline-alert-banner" style={{
					background: 'rgba(239, 68, 68, 0.12)',
					border: '1px solid rgba(239, 68, 68, 0.4)',
					borderRadius: '16px',
					padding: '16px 24px',
					marginBottom: '24px',
					display: 'flex',
					alignItems: 'center',
					gap: '16px',
					backdropFilter: 'blur(12px)',
					boxShadow: '0 0 20px rgba(239, 68, 68, 0.25)',
				}}>
					<span className="material-symbols-rounded" style={{ color: '#EF4444', fontSize: '32px', filter: 'drop-shadow(0 0 8px rgba(239, 68, 68, 0.6))' }}>
						warning
					</span>
					<div style={{ flex: 1 }}>
						<h3 style={{ margin: '0 0 4px 0', fontSize: '14px', color: '#EF4444', fontWeight: 700, letterSpacing: '0.3px', textTransform: 'uppercase' }}>
							MQTT Stream Offline Alert
						</h3>
						<p style={{ margin: 0, fontSize: '13px', color: isDarkMode ? '#e2e8f0' : '#1e293b', fontWeight: 500, lineHeight: 1.4 }}>
							No data incoming from active source <strong style={{ color: '#EF4444' }}>{mqttAlert.sourceName || 'Unknown'}</strong>. Last seen: <strong style={{ color: isDarkMode ? '#ffffff' : '#111111' }}>{mqttAlert.lastSeen ? new Date(mqttAlert.lastSeen).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' }) : 'Never'}</strong>
						</p>
					</div>
					<div style={{ fontSize: '11px', fontWeight: 600, color: '#EF4444', background: 'rgba(239, 68, 68, 0.2)', padding: '6px 12px', borderRadius: '10px', textTransform: 'uppercase', letterSpacing: '0.5px' }}>
						Stream Inactive
					</div>
				</div>
			)}
			<div className="main-grids">
					<div className="total-head" style={{ gridArea: 'total', display: 'flex', flexDirection: 'column', justifyContent: 'space-between', padding: '20px' }}>
						<div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '12px' }}>
							<span className="material-symbols-rounded" style={{ color: isDarkMode ? '#3B82F6' : '#3B82F6', fontSize: '20px' }}>offline_bolt</span>
							<h2 style={{ fontSize: '13px', color: isDarkMode ? '#9CA3AF' : '#6B7280', margin: 0, fontWeight: 500, textTransform: 'uppercase', letterSpacing: '0.5px' }}>Total Electricity Usage</h2>
						</div>
						<div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-end' }}>
							<div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
								<div style={{ display: 'flex', alignItems: 'baseline', gap: '4px' }}>
									<span style={{ fontSize: '28px', fontWeight: 800, color: isDarkMode ? '#ffffff' : '#111111', letterSpacing: '-0.5px', textShadow: isDarkMode ? '0 0 16px rgba(255,255,255,0.3)' : 'none' }}>{isTotalKwhMapped ? stats.totalKwh : 'N/A'}</span>
									<span style={{ fontSize: '13px', color: isDarkMode ? '#6B7280' : '#9CA3AF', fontWeight: 500 }}>kWh</span>
								</div>
								<span style={{ fontSize: '10px', color: isDarkMode ? '#6B7280' : '#9CA3AF', opacity: 0.6 }}>Last updated {lastDisplayed}</span>
							</div>
							<svg width="100" height="45" viewBox="0 0 100 45" style={{ flexShrink: 0, display: 'block', overflow: 'visible' }}>
								<defs>
									<filter id="glow-kwh" x="-150%" y="-150%" width="400%" height="400%">
										<feGaussianBlur in="SourceGraphic" stdDeviation="4" result="outerBlur"/>
										<feGaussianBlur in="SourceGraphic" stdDeviation="1.5" result="innerBlur"/>
										<feMerge><feMergeNode in="outerBlur"/><feMergeNode in="outerBlur"/><feMergeNode in="innerBlur"/><feMergeNode in="SourceGraphic"/></feMerge>
									</filter>
									<linearGradient id="fill-kwh" x1="0" y1="0" x2="0" y2="1">
										<stop offset="0%" stopColor="#60A5FA" stopOpacity={isDarkMode ? 0.3 : 0.12}/>
										<stop offset="100%" stopColor="#60A5FA" stopOpacity="0"/>
									</linearGradient>
								</defs>
								<path d={`${buildSparkPath(kwhHistory, 100, 45)} L100,45 L0,45 Z`} fill="url(#fill-kwh)" stroke="none"/>
								{isDarkMode && <path d={buildSparkPath(kwhHistory, 100, 45)} fill="none" stroke="#3B82F6" strokeWidth="5" strokeLinecap="round" strokeLinejoin="round" opacity="0.14" filter="url(#glow-kwh)"/>}
								{isDarkMode && <path d={buildSparkPath(kwhHistory, 100, 45)} fill="none" stroke="#93C5FD" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" opacity="0.6" filter="url(#glow-kwh)"/>}
								<path d={buildSparkPath(kwhHistory, 100, 45)} fill="none" stroke={isDarkMode ? '#ffffff' : '#3B82F6'} strokeWidth={isDarkMode ? 1.5 : 2} strokeLinecap="round" strokeLinejoin="round" opacity={isDarkMode ? 0.92 : 1}/>
							</svg>
						</div>
					</div>
					<div className="total-kvah total-head" style={{ gridArea: 'kvah', display: 'flex', flexDirection: 'column', justifyContent: 'space-between', padding: '20px' }}>
						<div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '12px' }}>
							<span className="material-symbols-rounded" style={{ color: isDarkMode ? '#06B6D4' : '#06B6D4', fontSize: '20px' }}>offline_bolt</span>
							<h2 style={{ fontSize: '13px', color: isDarkMode ? '#9CA3AF' : '#6B7280', margin: 0, fontWeight: 500, textTransform: 'uppercase', letterSpacing: '0.5px' }}>Total Apparent Energy</h2>
						</div>
						<div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-end' }}>
							<div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
								<div style={{ display: 'flex', alignItems: 'baseline', gap: '4px' }}>
									<span style={{ fontSize: '28px', fontWeight: 800, color: isDarkMode ? '#ffffff' : '#111111', letterSpacing: '-0.5px', textShadow: isDarkMode ? '0 0 16px rgba(255,255,255,0.3)' : 'none' }}>{isTotalKvahMapped ? stats.totalKvah : 'N/A'}</span>
									<span style={{ fontSize: '13px', color: isDarkMode ? '#6B7280' : '#9CA3AF', fontWeight: 500 }}>kVAh</span>
								</div>
								<span style={{ fontSize: '10px', color: isDarkMode ? '#6B7280' : '#9CA3AF', opacity: 0.6 }}>Last updated {lastDisplayed}</span>
							</div>
							<svg width="100" height="45" viewBox="0 0 100 45" style={{ flexShrink: 0, display: 'block', overflow: 'visible' }}>
								<defs>
									<filter id="glow-kvah" x="-150%" y="-150%" width="400%" height="400%">
										<feGaussianBlur in="SourceGraphic" stdDeviation="4" result="outerBlur"/>
										<feGaussianBlur in="SourceGraphic" stdDeviation="1.5" result="innerBlur"/>
										<feMerge><feMergeNode in="outerBlur"/><feMergeNode in="outerBlur"/><feMergeNode in="innerBlur"/><feMergeNode in="SourceGraphic"/></feMerge>
									</filter>
									<linearGradient id="fill-kvah" x1="0" y1="0" x2="0" y2="1">
										<stop offset="0%" stopColor="#22D3EE" stopOpacity={isDarkMode ? 0.3 : 0.12}/>
										<stop offset="100%" stopColor="#22D3EE" stopOpacity="0"/>
									</linearGradient>
								</defs>
								<path d={`${buildSparkPath(kvahHistory, 100, 45)} L100,45 L0,45 Z`} fill="url(#fill-kvah)" stroke="none"/>
								{isDarkMode && <path d={buildSparkPath(kvahHistory, 100, 45)} fill="none" stroke="#06B6D4" strokeWidth="5" strokeLinecap="round" strokeLinejoin="round" opacity="0.14" filter="url(#glow-kvah)"/>}
								{isDarkMode && <path d={buildSparkPath(kvahHistory, 100, 45)} fill="none" stroke="#67E8F9" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" opacity="0.6" filter="url(#glow-kvah)"/>}
								<path d={buildSparkPath(kvahHistory, 100, 45)} fill="none" stroke={isDarkMode ? '#ffffff' : '#06B6D4'} strokeWidth={isDarkMode ? 1.5 : 2} strokeLinecap="round" strokeLinejoin="round" opacity={isDarkMode ? 0.92 : 1}/>
							</svg>
						</div>
					</div>
					<div className="load-utilization" style={{ gridArea: 'load', display: 'flex', flexDirection: 'column', minHeight: 0 }}>
						<div className="load-util" style={{ display: 'flex', flexDirection: 'column', height: '100%', padding: '20px' }}>
							<div className="load-heading" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px' }}>
								<h1 className="card-title" style={{ fontSize: '14px', color: isDarkMode ? '#e2e8f0' : '#111111', margin: 0, fontWeight: 600 }}>Power Factor</h1>
								<div className="load-status" style={{ 
									background: parseFloat(stats.powerFactor) > 0.95 
										? 'rgba(16, 185, 129, 0.15)' 
										: parseFloat(stats.powerFactor) < 0.9 
											? 'rgba(239, 68, 68, 0.15)' 
											: 'rgba(255, 0, 127, 0.15)',
									padding: '4px 10px',
									borderRadius: '12px'
								}}>
									<span className="status-text" style={{ 
										color: parseFloat(stats.powerFactor) > 0.95 ? '#10b981' : parseFloat(stats.powerFactor) < 0.9 ? '#ef4444' : '#FF007F',
										fontSize: '11px',
										fontWeight: 600
									}}>
										{parseFloat(stats.powerFactor) > 0.95 ? 'Excellent' : parseFloat(stats.powerFactor) < 0.9 ? 'Poor' : 'Good'}
									</span>
								</div>
							</div>
							<div style={{ display: 'flex', flexDirection: 'row', alignItems: 'center', justifyContent: 'center', flex: 1 }}>
								<div className="load-prog-ring" style={{ width: '160px', height: '140px', position: 'relative', margin: 0 }}>
									<svg style={{ height: 0, width: 0, position: 'absolute' }}>
										<defs>
											<linearGradient id="pfGradient" x1="0%" y1="0%" x2="100%" y2="100%">
												<stop offset="0%" stopColor="#EC4899" />
												<stop offset="50%" stopColor="#8B5CF6" />
												<stop offset="100%" stopColor="#06B6D4" />
											</linearGradient>
										</defs>
									</svg>
									<CircularProgressbar
										value={isPowerFactorMapped ? parseFloat(stats.powerFactor) * 100 : 0}
										text={isPowerFactorMapped ? stats.powerFactor : 'N/A'}
										strokeWidth={6}
										styles={{
											text: {
												fontSize: '20px',
												fontWeight: '700',
												fill: isDarkMode ? '#ffffff' : '#111111'
											},
											path: {
												stroke: 'url(#pfGradient)',
												strokeLinecap: 'round',
												transition: 'stroke-dashoffset 0.8s ease 0s'
											},
											trail: {
												stroke: isDarkMode ? 'rgba(255,255,255,0.05)' : '#e2e8f0'
											}
										}}
									/>

								</div>
							</div>
						</div>
					</div>
					<div className="energy-budget" style={{ gridArea: 'energy', display: 'flex', flexDirection: 'column' }}>
						<div className="energy-util" style={{ display: 'flex', flexDirection: 'column', height: '100%', padding: '20px' }}>
							<div className="energy-heading" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px' }}>
								<h1 className="card-title" style={{ fontSize: '14px', color: isDarkMode ? '#e2e8f0' : '#111111', margin: 0, fontWeight: 600 }}>Energy Utilization</h1>
								<div className="energy-status" style={{ background: parseFloat(stats.energyBudget) >= 80 ? 'rgba(239, 68, 68, 0.2)' : 'rgba(16, 185, 129, 0.2)', padding: '4px 10px', borderRadius: '12px' }}>
									<span className="energy-status-text" style={{ color: parseFloat(stats.energyBudget) >= 80 ? '#ef4444' : '#10b981', fontSize: '11px', fontWeight: 600 }}>
										{parseFloat(stats.energyBudget) >= 80 ? 'High' : 'Normal'}
									</span>
								</div>
							</div>
							<div style={{ display: 'flex', flexDirection: 'row', alignItems: 'center', flex: 1, gap: '20px' }}>
								<div className="energy-prog-ring" style={{ width: '220px', flexShrink: 0, margin: 0, position: 'relative', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
									{isDarkMode && (
										<div style={{
											position: 'absolute',
											top: '50%', left: '50%', transform: 'translate(-50%, -50%)',
											width: '160px', height: '160px',
											background: 'radial-gradient(circle, rgba(59,130,246,0.18) 0%, rgba(16,185,129,0.08) 60%, transparent 100%)',
											filter: 'blur(24px)',
											pointerEvents: 'none',
											zIndex: 0
										}} />
									)}
									<svg style={{ height: 0, width: 0, position: 'absolute' }}>
										<defs>
											<linearGradient id="energyGradient" x1="0%" y1="0%" x2="100%" y2="100%">
												<stop offset="0%" stopColor="#EC4899" />
												<stop offset="50%" stopColor="#3B82F6" />
												<stop offset="100%" stopColor="#10B981" />
											</linearGradient>
										</defs>
									</svg>
									<div style={{ width: '100%', position: 'relative', zIndex: 1 }}>
										<CircularProgressbar
											value={isTotalKwhMapped && settings.energyBudgetKwh ? parseFloat(stats.energyBudget) : 0}
											text={isTotalKwhMapped && settings.energyBudgetKwh ? `${parseFloat(stats.energyBudget).toFixed(0)}%` : 'N/A'}
											strokeWidth={6}
											styles={{
												text: {
													fontSize: '24px',
													fontWeight: '700',
													fill: isDarkMode ? '#ffffff' : '#111111'
												},
												path: {
													stroke: 'url(#energyGradient)',
													strokeLinecap: 'round',
													transition: 'stroke-dashoffset 0.8s ease 0s'
												},
												trail: {
													stroke: isDarkMode ? 'rgba(255,255,255,0.04)' : '#e2e8f0'
												}
											}}
										/>
									</div>
								</div>
								<div style={{ display: 'flex', flexDirection: 'column', gap: '10px', flex: 1, paddingLeft: '10px' }}>
									<div style={{ display: 'flex', flexDirection: 'column', gap: '2px' }}>
										<p style={{ fontSize: '11px', color: isDarkMode ? '#6B7280' : '#9CA3AF', margin: 0, fontWeight: 500, textTransform: 'uppercase', letterSpacing: '0.5px' }}>Current Budget</p>
										<p style={{ fontSize: '16px', color: isDarkMode ? '#ffffff' : '#111111', margin: 0, fontWeight: 700, textShadow: isDarkMode ? '0 0 10px rgba(255,255,255,0.2)' : 'none' }}>₹{stats.energyBudgetKwh || 0}</p>
									</div>
									<div style={{ height: '1px', background: isDarkMode ? 'rgba(255,255,255,0.06)' : 'rgba(0,0,0,0.06)', width: '100%' }} />
									<div style={{ display: 'flex', flexDirection: 'column', gap: '2px' }}>
										<p style={{ fontSize: '11px', color: isDarkMode ? '#6B7280' : '#9CA3AF', margin: 0, fontWeight: 500, textTransform: 'uppercase', letterSpacing: '0.5px' }}>Budget Utilization</p>
										<p style={{ fontSize: '20px', color: isDarkMode ? '#00F2EA' : '#2563EB', margin: 0, fontWeight: 800, letterSpacing: '-0.5px', textShadow: isDarkMode ? '0 0 12px rgba(0,242,234,0.3)' : 'none' }}>
											₹{((parseFloat(stats.monthlyConsumption || '0')) * (stats.energyRate || 0)).toFixed(2)}
										</p>
										<p style={{ fontSize: '13px', color: '#ffffff', margin: 0, opacity: 1 }}>({stats.monthlyConsumption || 0} Units × ₹{stats.energyRate || 0})</p>
									</div>
									<div style={{ height: '1px', background: isDarkMode ? 'rgba(255,255,255,0.06)' : 'rgba(0,0,0,0.06)', width: '100%' }} />
									<div style={{ display: 'flex', flexDirection: 'column', gap: '2px' }}>
										<p style={{ fontSize: '11px', color: isDarkMode ? '#6B7280' : '#9CA3AF', margin: 0, fontWeight: 500, textTransform: 'uppercase', letterSpacing: '0.5px' }}>Present Unit</p>
										<p style={{ fontSize: '16px', color: isDarkMode ? '#ffffff' : '#111111', margin: 0, fontWeight: 700, textShadow: isDarkMode ? '0 0 10px rgba(255,255,255,0.2)' : 'none' }}>
											{stats.presentUnit !== undefined ? stats.presentUnit : '—'}{' '}
											<span style={{ fontSize: '11px', fontWeight: 500, color: isDarkMode ? '#9CA3AF' : '#6B7280' }}>
												units
											</span>
										</p>
									</div>
								</div>
							</div>
						</div>
					</div>
					<div className="meter-status" style={{ gridArea: 'meter', minHeight: 0, background: isDarkMode ? undefined : '#ffffff', borderRadius: '20px', border: isDarkMode ? undefined : '1px solid #E5E7EB', padding: '20px', display: 'flex', flexDirection: 'column', overflow: 'hidden', height: '100%', boxSizing: 'border-box' }}>
						<div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
							<h1 className="card-title" style={{ fontSize: '14px', color: isDarkMode ? '#e2e8f0' : '#111111', margin: 0, fontWeight: 600 }}>Telemetry List</h1>
							<div className="energy-status" style={{ background: isDarkMode ? 'rgba(139, 92, 246, 0.2)' : 'rgba(139, 92, 246, 0.1)', padding: '4px 10px', borderRadius: '4px' }}>
								<span className="energy-status-text" style={{ color: isDarkMode ? '#C4B5FD' : '#7C3AED', fontSize: '11px', fontWeight: 600 }}>
									{displayMeters.length} Active Telemetries
								</span>
							</div>
						</div>
						<div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', marginBottom: '16px' }}>
							<h2 style={{ fontSize: '20px', margin: 0, color: isDarkMode ? '#ffffff' : '#000', fontWeight: 500 }}>
								{(() => {
									if (settings.customDashboardDevices && settings.customDashboardDevices.length > 0 && selectedDevice) {
										const dev = settings.customDashboardDevices.find(d => d.id === selectedDevice);
										return dev?.label || dev?.name || selectedDevice;
									}
									return selectedDevice || 'All Devices';
								})()}
							</h2>
						</div>
						<div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '12px', paddingBottom: '8px', borderBottom: isDarkMode ? '1px solid rgba(255,255,255,0.1)' : '1px solid #E5E7EB' }}>
							<span style={{ fontSize: '12px', color: isDarkMode ? '#e2e8f0' : '#4B5563', fontWeight: 500 }}>Telemetry Name</span>
							<span style={{ fontSize: '12px', color: isDarkMode ? '#e2e8f0' : '#4B5563', fontWeight: 500 }}>Status</span>
						</div>
						<div className="meter-list-container" style={{ overflowY: 'auto', flex: 1, display: 'flex', flexDirection: 'column', gap: '8px' }}>
							{displayMeters.map((meter, index) => {
								const colors = ['#3B82F6', '#EC4899', '#06B6D4', '#8B5CF6', '#10B981', '#F59E0B'];
								const color = isDarkMode ? colors[index % colors.length] : '#3B82F6';
								return (
									<div key={meter.topic || meter.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '8px 0' }}>
										<div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
											<span className="material-symbols-rounded" style={{ color: color, fontSize: '16px' }}>offline_bolt</span>
											<span style={{ fontSize: '13px', color: isDarkMode ? '#ffffff' : '#111111' }}>{(meter.name && meter.name !== meter.identifier) ? meter.name : (meter.metric_name || (meter.topic ? meter.topic.split('/').pop() : meter.name || 'Unknown Telemetry'))}</span>
										</div>
										<span style={{ fontSize: '11px', color: '#10b981', fontWeight: 600, letterSpacing: '0.5px' }}>ACTIVE</span>
									</div>
								);
							})}
							{displayMeters.length === 0 && (
								<p style={{ color: '#6B7280', fontSize: '13px', padding: '10px 0' }}>No telemetry found.</p>
							)}
						</div>
					</div>
					<div className="meter-status" style={{ gridArea: 'filter', minHeight: 0, background: isDarkMode ? undefined : '#ffffff', borderRadius: '20px', border: isDarkMode ? undefined : '1px solid #E5E7EB', padding: '20px', display: 'flex', flexDirection: 'column', gap: '8px', overflow: 'hidden', height: '100%', boxSizing: 'border-box' }}>
						<div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '0px' }}>
							<span className="material-symbols-rounded" style={{ color: isDarkMode ? '#3B82F6' : '#3B82F6', fontSize: '20px' }}>offline_bolt</span>
							<h2 className="card-title" style={{ fontSize: '14px', margin: 0, color: isDarkMode ? '#e2e8f0' : '#6B7280' }}>Selected Meter to display</h2>
						</div>
						<div style={{ display: 'flex', flexDirection: 'column', gap: '4px', flexShrink: 0, marginBottom: '12px' }}>
							{(() => {
								if (settings.customDashboardDevices && settings.customDashboardDevices.length > 0) {
									const dev = settings.customDashboardDevices.find(d => d.id === selectedDevice);
									const displayLabel = dev?.label || dev?.name || 'N/A';
									const deviceName = dev?.name || '';
									return (
										<>
											<h1 style={{ fontSize: '24px', fontWeight: '700', margin: 0, color: isDarkMode ? '#ffffff' : '#000', letterSpacing: '-0.5px', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
												{displayLabel}
											</h1>
											{dev?.label && deviceName && (
												<span style={{ fontSize: '14px', color: isDarkMode ? '#9CA3AF' : '#6B7280', marginTop: '4px', fontWeight: 500 }}>
													{deviceName}
												</span>
											)}
										</>
									);
								}
								return (
									<h1 style={{ fontSize: '24px', fontWeight: '700', margin: 0, color: isDarkMode ? '#ffffff' : '#000', letterSpacing: '-0.5px', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
										{selectedDevice || 'N/A'}
									</h1>
								);
							})()}
						</div>

						<h3 style={{ fontSize: '14px', color: isDarkMode ? '#e2e8f0' : '#111111', margin: '0 0 8px 0', fontWeight: 600 }}>Meter List</h3>

						<div style={{ display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0 }}>
							<select 
								value={selectedDevice || ''}
								onChange={(e) => setSelectedDevice(e.target.value)}
								style={{
									width: '100%',
									padding: '12px 16px',
									borderRadius: '12px',
									border: isDarkMode ? '1px solid rgba(255,255,255,0.1)' : '1px solid #E5E7EB',
									background: isDarkMode ? 'rgba(0,0,0,0.2)' : '#F3F4F6',
									color: isDarkMode ? '#ffffff' : '#111111',
									fontSize: '14px',
									fontWeight: '500',
									outline: 'none',
									cursor: 'pointer'
								}}
							>
								{settings.customDashboardDevices && settings.customDashboardDevices.length > 0 ? (
									settings.customDashboardDevices.map(device => (
										<option key={device.id} value={device.id} style={{ background: isDarkMode ? '#161b22' : '#ffffff' }}>
											{device.label || device.name}
										</option>
									))
								) : (
									Object.keys(groupedMeters).map(device => (
										<option key={device} value={device} style={{ background: isDarkMode ? '#161b22' : '#ffffff' }}>
											{device}
										</option>
									))
								)}
							</select>
						</div>
					</div>
					<div className="peak-demand total-head" style={{ gridArea: 'peak', display: 'flex', flexDirection: 'column', justifyContent: 'space-between', padding: '20px' }}>
						<div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '12px' }}>
							<span className="material-symbols-rounded" style={{ color: isDarkMode ? '#EC4899' : '#EC4899', fontSize: '20px' }}>speed</span>
							<h2 style={{ fontSize: '13px', color: isDarkMode ? '#9CA3AF' : '#6B7280', margin: 0, fontWeight: 500, textTransform: 'uppercase', letterSpacing: '0.5px' }}>Present Demand</h2>
						</div>
						<div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-end' }}>
							<div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
								<div style={{ display: 'flex', alignItems: 'baseline', gap: '4px' }}>
									<span style={{ fontSize: '28px', fontWeight: 800, color: isDarkMode ? '#ffffff' : '#111111', letterSpacing: '-0.5px', textShadow: isDarkMode ? '0 0 16px rgba(255,255,255,0.3)' : 'none' }}>{isDemandMapped ? stats.currentDemand : 'N/A'}</span>
									<span style={{ fontSize: '13px', color: isDarkMode ? '#6B7280' : '#9CA3AF', fontWeight: 500 }}>kW</span>
								</div>
								<span style={{ fontSize: '10px', color: isDarkMode ? '#6B7280' : '#9CA3AF', opacity: 0.6 }}>Last updated {lastDisplayed}</span>
							</div>
							<svg width="100" height="45" viewBox="0 0 100 45" style={{ flexShrink: 0, display: 'block', overflow: 'visible' }}>
								<defs>
									<filter id="glow-demand" x="-150%" y="-150%" width="400%" height="400%">
										<feGaussianBlur in="SourceGraphic" stdDeviation="4" result="outerBlur"/>
										<feGaussianBlur in="SourceGraphic" stdDeviation="1.5" result="innerBlur"/>
										<feMerge><feMergeNode in="outerBlur"/><feMergeNode in="outerBlur"/><feMergeNode in="innerBlur"/><feMergeNode in="SourceGraphic"/></feMerge>
									</filter>
									<linearGradient id="fill-demand" x1="0" y1="0" x2="0" y2="1">
										<stop offset="0%" stopColor="#F472B6" stopOpacity={isDarkMode ? 0.3 : 0.12}/>
										<stop offset="100%" stopColor="#F472B6" stopOpacity="0"/>
									</linearGradient>
								</defs>
								<path d={`${buildSparkPath(demandHistory, 100, 45)} L100,45 L0,45 Z`} fill="url(#fill-demand)" stroke="none"/>
								{isDarkMode && <path d={buildSparkPath(demandHistory, 100, 45)} fill="none" stroke="#EC4899" strokeWidth="5" strokeLinecap="round" strokeLinejoin="round" opacity="0.14" filter="url(#glow-demand)"/>}
								{isDarkMode && <path d={buildSparkPath(demandHistory, 100, 45)} fill="none" stroke="#F9A8D4" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" opacity="0.6" filter="url(#glow-demand)"/>}
								<path d={buildSparkPath(demandHistory, 100, 45)} fill="none" stroke={isDarkMode ? '#ffffff' : '#EC4899'} strokeWidth={isDarkMode ? 1.5 : 2} strokeLinecap="round" strokeLinejoin="round" opacity={isDarkMode ? 0.92 : 1}/>
							</svg>
						</div>
					</div>
					<div className="energy-consumption-graph" style={{ gridArea: 'consumption', minHeight: 0, background: isDarkMode ? undefined : '#ffffff', borderRadius: '20px', border: isDarkMode ? undefined : '1px solid #E5E7EB', overflow: 'hidden', display: 'flex', flexDirection: 'column' }}>
						<div className="energy-body" style={{ padding: '20px 20px 0 20px' }}>
							<div className="energy-graph-heading" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px' }}>
								<div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
									<div className="card-icon" style={{ backgroundColor: isDarkMode ? '#8B5CF6' : 'var(--load-util-color)' }}>
										<span className="material-symbols-rounded">electric_bolt</span>
									</div>
									<h1 className="card-title" style={{ fontSize: '14px', color: isDarkMode ? '#e2e8f0' : '#111111', margin: 0, fontWeight: 600 }}>{graphLabel}</h1>
								</div>
								<div className="energy-graph-stat">
									<div className="energy-graph-cont" style={{ display: 'flex', alignItems: 'center', gap: '6px', background: isDarkMode ? 'rgba(255,255,255,0.05)' : '#F3F4F6', padding: '6px 12px', borderRadius: '16px', border: isDarkMode ? '1px solid rgba(255,255,255,0.1)' : '1px solid #E5E7EB' }}>
										<div className="live-icon" style={{ width: '8px', height: '8px', backgroundColor: '#10B981', borderRadius: '50%', boxShadow: '0 0 8px rgba(16,185,129,0.8)' }}></div>
										<div className="live-text"><p style={{ margin: 0, fontSize: '12px', color: isDarkMode ? '#e2e8f0' : '#111111', fontWeight: 500 }}>Live</p></div>
										<span className="material-symbols-rounded" style={{ fontSize: '16px', color: '#9CA3AF' }}>expand_more</span>
									</div>
								</div>
							</div>
						</div>
						<div
							className="energy-graph-wrapper"
							style={{
								marginLeft: 0,
								position: 'relative',
								borderRadius: '0 0 20px 20px',
								zIndex: 0,
								marginTop: 0,
								overflow: 'hidden',
								flex: 1,
								minHeight: 0
							}}
						>
							<SimpleLinePage selectedDeviceId={selectedDevice} />
						</div>
					</div>
			</div>
		</main>
	);
}

