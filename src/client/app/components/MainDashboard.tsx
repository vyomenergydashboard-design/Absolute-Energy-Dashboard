/* eslint-disable jsdoc/require-returns */
import './dashboard.css';
import TrendsPage from './TrendsPage';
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
import { sseClient } from '../utils/sseClient';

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
	monthlyConsumptionKwh?: string;
	energyBudgetKwh?: number;
	energyRate?: number;
	cumulativeKwh?: string;
	cumulativeKvah?: string;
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
			if (document.hidden) return;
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

	const setSelectedDevice = async (id: string | null) => {
		dispatch(setSelectedDeviceId(id));
		if (id && settings.customDashboardDevices) {
			const dev = settings.customDashboardDevices.find(d => d.id === id);
			if (dev && dev.mqttSourceId && dev.mqttSourceId !== activeSourceId) {
				await handleSwitchSource(dev.mqttSourceId);
			}
		}
	};

	// Fetch MQTT sources and active source ID (RBAC-filtered)
	React.useEffect(() => {
		const fetchMqttContext = async () => {
			try {
				const token = getToken();
				const headers: Record<string, string> = {};
				if (token) headers['token'] = token;

				if (isLoggedIn && !isAdmin && allowedSourceIds.length === 0) {
					setMqttSources([]);
					setActiveSourceId(null);
					return;
				}

				const mqttRes = await fetch('/api/mqtt', { headers });
				if (mqttRes.ok) {
					const data = await mqttRes.json();
					let sources: MqttSourceInfo[] = data.sources || [];

					if (isLoggedIn && !isAdmin && allowedSourceIds.length > 0) {
						const allowedSet = new Set(allowedSourceIds);
						sources = sources.filter(s => allowedSet.has(s.id));
					}

					setMqttSources(sources);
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
	}, [isAdmin, isLoggedIn, allowedSourceIds.join(',')]);

	const handleSwitchSource = async (id: number) => {
		try {
			const res = await fetch(`/api/mqtt/active/${id}`, { method: 'PUT' });
			if (res.ok) {
				setActiveSourceId(id);
				dispatch(metersApi.util.invalidateTags(['ActiveMqttSource', 'MeterData']));
				window.dispatchEvent(new CustomEvent('mqtt-source-switched'));
			}
		} catch (err) {
			console.error('Error switching MQTT source', err);
		}
	};

	const [stats, setStats] = React.useState<DashboardStats>({
		totalKwh: '0.00',
		totalKvah: '0.00',
		cumulativeKwh: '0.00',
		cumulativeKvah: '0.00',
		presentUnit: '0.00',
		currentDemand: '0.00',
		demandTrend: 'up',
		loadUtil: '0.0',
		energyBudget: '0.0',
		powerFactor: '1.000',
		latestTs: null,
		monthlyConsumption: '0.00',
		monthlyConsumptionKwh: '0.00',
		energyBudgetKwh: 0,
		energyRate: 0
	});
	const [lastDisplayed, setLastDisplayed] = React.useState<string>(new Date().toLocaleTimeString());
	const [lastSyncSecs, setLastSyncSecs] = React.useState<number>(0);
	const [refreshKey, setRefreshKey] = React.useState<number>(0);
	const [isRefreshing, setIsRefreshing] = React.useState<boolean>(false);

	// Sparkline history (last 15 readings)
	const [kwhHistory, setKwhHistory] = React.useState<number[]>([]);
	const [kvahHistory, setKvahHistory] = React.useState<number[]>([]);
	const [presentDemandHistory, setPresentDemandHistory] = React.useState<number[]>([]);
	const [peakDemandHistory, setPeakDemandHistory] = React.useState<number[]>([]);
	const prevKwhRef = React.useRef<number | null>(null);
	const prevKvahRef = React.useRef<number | null>(null);

	const handleRefresh = () => {
		setIsRefreshing(true);
		setStats({
			totalKwh: '0.00',
			totalKvah: '0.00',
			cumulativeKwh: '0.00',
			cumulativeKvah: '0.00',
			presentUnit: '0.00',
			currentDemand: '0.00',
			demandTrend: 'up',
			loadUtil: '0.0',
			energyBudget: '0.0',
			powerFactor: '1.000',
			latestTs: null,
			monthlyConsumption: '0.00',
			monthlyConsumptionKwh: '0.00',
			energyBudgetKwh: 0,
			energyRate: 0
		});
		setKwhHistory([]);
		setKvahHistory([]);
		setPresentDemandHistory([]);
		setPeakDemandHistory([]);
		prevKwhRef.current = null;
		prevKvahRef.current = null;
		setRefreshKey(prev => prev + 1);
	};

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

	React.useEffect(() => {
		if (!isLoaded) return;
		const fetchStats = async () => {
			if (document.hidden) return; // Skip fetch when tab is not visible
			try {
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
					if (customDevice.presentDemandMeterId) params.set('presentDemandMeters', String(customDevice.presentDemandMeterId));
					if (customDevice.peakDemandMeterId) params.set('demandMeters', String(customDevice.peakDemandMeterId));
					if (customDevice.powerFactorMeterId) params.set('powerFactorMeters', String(customDevice.powerFactorMeterId));
					if (customDevice.energyMeterId) params.set('budgetMeters', String(customDevice.energyMeterId));
					if (customDevice.totalKvahMeterId) params.set('kvahMeters', String(customDevice.totalKvahMeterId));
					if (customDevice.energyBudgetKwh != null) params.set('energyBudgetKwh', String(customDevice.energyBudgetKwh));
					else params.set('energyBudgetKwh', String(energyBudgetKwh));
					if (customDevice.energyRate != null) params.set('energyRate', String(customDevice.energyRate));
					else params.set('energyRate', String(energyRate));
				} else {
					if (settings.totalKwhMeterIds && settings.totalKwhMeterIds.length > 0) {
						params.set('meters', settings.totalKwhMeterIds.join(','));
					}
					if (settings.presentDemandMeterIds && settings.presentDemandMeterIds.length > 0) {
						params.set('presentDemandMeters', settings.presentDemandMeterIds.join(','));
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
				if (activeSourceId) {
					params.set('sourceId', String(activeSourceId));
				}

				const res = await fetch(`/api/dashboard/stats?${params.toString()}`);
				if (res.ok) {
					const data = await res.json();
					setStats(data);
					setLastDisplayed(new Date().toLocaleTimeString());
					setLastSyncSecs(0);
					// Fire sync event for Nav chip
					window.dispatchEvent(new CustomEvent('dashboard-synced'));

					const kwh = parseFloat(data.totalKwh) || 0;
					const kvah = parseFloat(data.totalKvah) || 0;
					const demand = parseFloat(data.currentDemand) || 0;
					const kwhDelta = prevKwhRef.current !== null ? Math.max(0, kwh - prevKwhRef.current) : 0;
					const kvahDelta = prevKvahRef.current !== null ? Math.max(0, kvah - prevKvahRef.current) : 0;
					prevKwhRef.current = kwh;
					prevKvahRef.current = kvah;
					setKwhHistory(prev => [...prev.slice(-14), kwhDelta]);
					setKvahHistory(prev => [...prev.slice(-14), kvahDelta]);
					
					if (data.presentDemandHistory) {
						setPresentDemandHistory(data.presentDemandHistory);
					} else {
						setPresentDemandHistory(prev => [...prev.slice(-29), demand]);
					}

					if (data.demandHistory) {
						setPeakDemandHistory(data.demandHistory);
					} else {
						setPeakDemandHistory(prev => [...prev.slice(-29), demand]);
					}
				}
			} catch (err) {
				console.error('Error fetching dashboard stats', err);
			} finally {
				setIsRefreshing(false);
			}
		};
		fetchStats();
		
		// Real-time updates via Shared SSE Client (throttled to at most once every 15 seconds)
		let timeout: NodeJS.Timeout;
		let lastFetchTime = 0;
		const unsubscribe = sseClient.subscribe((data) => {
			if (data === 'new_reading') {
				clearTimeout(timeout);
				const now = Date.now();
				const cooldown = 15000; // 15 seconds cooldown
				const timeSinceLastFetch = now - lastFetchTime;

				if (timeSinceLastFetch >= cooldown) {
					timeout = setTimeout(() => {
						lastFetchTime = Date.now();
						fetchStats();
					}, 1000);
				} else {
					timeout = setTimeout(() => {
						lastFetchTime = Date.now();
						fetchStats();
					}, cooldown - timeSinceLastFetch);
				}
			}
		});

		// Resume polling immediately when the user returns to this tab
		const onVisibilityChange = () => {
			if (!document.hidden) fetchStats();
		};
		document.addEventListener('visibilitychange', onVisibilityChange);

		return () => {
			unsubscribe();
			clearTimeout(timeout);
			document.removeEventListener('visibilitychange', onVisibilityChange);
		};
	}, [settings, activeSourceId, selectedDevice, refreshKey]);

	// Increment sync counter
	React.useEffect(() => {
		const tick = setInterval(() => setLastSyncSecs(s => s + 1), 1000);
		return () => clearInterval(tick);
	}, []);

	// Trigger window resize when sidebar toggles to refresh graphs
	React.useEffect(() => {
		const timer = setTimeout(() => {
			window.dispatchEvent(new Event('resize'));
		}, 350);
		return () => clearTimeout(timer);
	}, [sidebarCollapsed]);

	const filteredMeters = React.useMemo(() => {
		if (!activeSourceMeters) return [];
		let meters = activeSourceMeters;
		if (settings.meterStatusMeterIds.length > 0) {
			const statusSet = new Set(settings.meterStatusMeterIds);
			meters = meters.filter(m => statusSet.has(m.id));
		}
		return meters.slice(0, 1000);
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
		if (!isLoaded) return;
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
	}, [groupedMeters, selectedDevice, settings.customDashboardDevices, isLoaded]);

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
		if (meterIds.length === 0 || !activeSourceMeters || activeSourceMeters.length === 0) return 'Power Consumption';

		const idSet = new Set(meterIds);
		const names = activeSourceMeters
			.filter(m => idSet.has(m.id))
			.map(m => (m.identifier || m.name || '').toLowerCase());
		const combined = names.join(' ');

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
		if (hasKwh) return 'Power Consumption';
		if (hasKva) return 'Apparent Power (kVA)';
		if (hasKw) return 'Power Consumption';
		if (hasKvar) return 'Reactive Power (kVAR)';

		return 'Power Consumption';
	}, [selectedDevice, settings.customDashboardDevices, settings.dashboardMeterIds, activeSourceMeters]);

	const isTotalKwhMapped = selectedDevice && (customDevice
		? !!customDevice.totalKwhMeterId
		: !!selectedDevice);

	const isPresentDemandMapped = selectedDevice && (customDevice
		? !!customDevice.presentDemandMeterId
		: !!selectedDevice);

	const isPeakDemandMapped = selectedDevice && (customDevice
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

	// PF label
	const pfValue = isPowerFactorMapped ? parseFloat(stats.powerFactor) : 0;
	const pfStatus = pfValue > 0.95 ? 'Excellent' : pfValue < 0.9 ? 'Poor' : 'Good';
	const pfStatusColor = pfValue > 0.95 ? '#10b981' : pfValue < 0.9 ? '#ef4444' : '#f59e0b';
	const pfLag = pfValue < 1.0 ? 'Lagging' : 'Unity';

	// Energy budget values
	const rateHistory = settings.rateHistory ?? [];
	const activeTariff = rateHistory.length > 0
		? [...rateHistory].sort((a, b) => b.effectiveDate.localeCompare(a.effectiveDate))[0]
		: null;
	const contractDemand = activeTariff?.contractDemand ?? 100;
	const peakDemandVal = peakDemandHistory.length > 0 ? Math.max(...peakDemandHistory) : parseFloat(stats.currentDemand) || 0;

	const budgetKwh = stats.energyBudgetKwh || 0;
	const usedKwh = parseFloat(stats.monthlyConsumption || '0');
	const currentRate = stats.energyRate || activeTariff?.energyRate || 7.76;
	const budgetUtilized = usedKwh * currentRate;
	const utilizationPct = budgetKwh > 0 ? (budgetUtilized / budgetKwh) * 100 : 0;

	// Sync label
	const syncLabel = lastSyncSecs < 60 ? `${lastSyncSecs} sec ago` : `${Math.floor(lastSyncSecs / 60)} min ago`;

	// Display meter label for center panel
	const selectedMeterLabel = (() => {
		if (settings.customDashboardDevices && settings.customDashboardDevices.length > 0 && selectedDevice) {
			const dev = settings.customDashboardDevices.find(d => d.id === selectedDevice);
			return dev?.name || selectedDevice;
		}
		return selectedDevice || 'N/A';
	})();

	// Color palette for meter list
	const METER_COLORS = [
		'#6C6AF9', '#0EA5E9', '#51B4AF', '#88BD2F', '#9291f7', '#38bdf8',
		'#72cdc8', '#a3d441', '#6C6AF9', '#0EA5E9'
	];

	const cardBg = isDarkMode ? 'var(--card-bg)' : '#ffffff';
	const cardBorder = isDarkMode ? 'var(--card-border)' : '#e2e8f0';
	const textMain = isDarkMode ? '#ffffff' : '#1a1a2e';
	const textSub = isDarkMode ? '#9CA3AF' : '#6B7280';

	return (
		<main>
			{/* MQTT Offline Alert */}
			{mqttAlert && mqttAlert.offline && (
				<div className="mqtt-offline-alert-banner" style={{
					background: 'rgba(239, 68, 68, 0.12)',
					border: '1px solid rgba(239, 68, 68, 0.4)',
					borderRadius: '12px',
					padding: '12px 20px',
					marginBottom: '16px',
					display: 'flex',
					alignItems: 'center',
					gap: '12px',
					backdropFilter: 'blur(12px)',
				}}>
					<span className="material-symbols-rounded" style={{ color: '#EF4444', fontSize: '24px' }}>warning</span>
					<div style={{ flex: 1 }}>
						<h3 style={{ margin: '0 0 2px 0', fontSize: '13px', color: '#EF4444', fontWeight: 700 }}>
							MQTT Stream Offline
						</h3>
						<p style={{ margin: 0, fontSize: '12px', color: isDarkMode ? '#e2e8f0' : '#1e293b', fontWeight: 500 }}>
							No data from <strong style={{ color: '#EF4444' }}>{mqttAlert.sourceName || 'Unknown'}</strong>. Last seen: <strong>{mqttAlert.lastSeen ? new Date(mqttAlert.lastSeen).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' }) : 'Never'}</strong>
						</p>
					</div>
					<div style={{ fontSize: '11px', fontWeight: 600, color: '#EF4444', background: 'rgba(239, 68, 68, 0.15)', padding: '4px 10px', borderRadius: '8px' }}>
						Stream Inactive
					</div>
				</div>
			)}

			{/* ============ MAIN GRID ============ */}
			<div className="main-grids">

				{/* ── ROW 1: 4 Stat Cards ── */}

				{/* Card 1: Total Electricity Usage */}
				<div className="dash-stat-card" style={{ gridArea: 'total', borderTopColor: '#6C6AF9' }}>
					<div className="dash-stat-top">
						<div className="dash-stat-icon" style={{ background: 'linear-gradient(135deg, #6C6AF9, #9291f7)' }}>
							<span className="material-symbols-rounded">offline_bolt</span>
						</div>
						<span className="dash-stat-label">Total Electricity Usage</span>
					</div>
					<div className="dash-stat-body">
						<div>
							<div className="dash-stat-value">
								<span className="dash-stat-number">{isTotalKwhMapped ? stats.totalKwh : '—'}</span>
								<span className="dash-stat-unit">kWh</span>
							</div>
							<div className="dash-stat-change" style={{ color: textSub, gap: '4px' }}>
								<span className="material-symbols-rounded" style={{ fontSize: '14px', color: '#6C6AF9' }}>calendar_month</span>
								<span>This Month: <strong>{(parseFloat(stats.monthlyConsumptionKwh || '0') || 0).toLocaleString('en-IN', { maximumFractionDigits: 2 })} kWh</strong></span>
							</div>
						</div>
						<svg width="90" height="44" viewBox="0 0 90 44" style={{ flexShrink: 0, overflow: 'hidden' }}>
							<defs>
								<linearGradient id="grad-kwh" x1="0" y1="0" x2="0" y2="1">
									<stop offset="0%" stopColor="#6C6AF9" stopOpacity="0.25" />
									<stop offset="100%" stopColor="#6C6AF9" stopOpacity="0.0" />
								</linearGradient>
							</defs>
							<path d={buildSparkPath(kwhHistory, 90, 44) + ' L90,44 L0,44 Z'} fill="url(#grad-kwh)" />
							<path d={buildSparkPath(kwhHistory, 90, 44)} fill="none" stroke="#6C6AF9" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
						</svg>
					</div>
				</div>

				{/* Card 2: Present Demand */}
				<div className="dash-stat-card" style={{ gridArea: 'peak', borderTopColor: '#0EA5E9' }}>
					<div className="dash-stat-top">
						<div className="dash-stat-icon" style={{ background: 'linear-gradient(135deg, #0EA5E9, #38bdf8)' }}>
							<span className="material-symbols-rounded">speed</span>
						</div>
						<span className="dash-stat-label">Present Demand</span>
					</div>
					<div className="dash-stat-body">
						<div>
							<div className="dash-stat-value">
								<span className="dash-stat-number">{isPresentDemandMapped ? stats.currentDemand : '—'}</span>
								<span className="dash-stat-unit">kW</span>
							</div>
							<div className="dash-stat-change" style={{ color: textSub, gap: '4px' }}>
								<span className="material-symbols-rounded" style={{ fontSize: '14px', color: '#0EA5E9' }}>info</span>
								<span>Contract Limit: <strong>{contractDemand.toLocaleString()} kW</strong></span>
							</div>
						</div>
						<svg width="90" height="44" viewBox="0 0 90 44" style={{ flexShrink: 0, overflow: 'hidden' }}>
							<defs>
								<linearGradient id="grad-demand" x1="0" y1="0" x2="0" y2="1">
									<stop offset="0%" stopColor="#0EA5E9" stopOpacity="0.25" />
									<stop offset="100%" stopColor="#0EA5E9" stopOpacity="0.0" />
								</linearGradient>
							</defs>
							<path d={buildSparkPath(presentDemandHistory, 90, 44) + ' L90,44 L0,44 Z'} fill="url(#grad-demand)" />
							<path d={buildSparkPath(presentDemandHistory, 90, 44)} fill="none" stroke="#0EA5E9" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
						</svg>
					</div>
				</div>

				{/* Card 3: Total Apparent Energy */}
				<div className="dash-stat-card" style={{ gridArea: 'kvah', borderTopColor: '#51B4AF' }}>
					<div className="dash-stat-top">
						<div className="dash-stat-icon" style={{ background: 'linear-gradient(135deg, #51B4AF, #72cdc8)' }}>
							<span className="material-symbols-rounded">electric_meter</span>
						</div>
						<span className="dash-stat-label">Total Apparent Energy</span>
					</div>
					<div className="dash-stat-body">
						<div>
							<div className="dash-stat-value">
								<span className="dash-stat-number">{isTotalKvahMapped ? stats.totalKvah : '—'}</span>
								<span className="dash-stat-unit">kVAh</span>
							</div>
							<div className="dash-stat-change" style={{ color: textSub, gap: '4px' }}>
								<span className="material-symbols-rounded" style={{ fontSize: '14px', color: '#51B4AF' }}>calendar_month</span>
								<span>This Month: <strong>{parseFloat(stats.presentUnit || '0').toLocaleString('en-IN', { maximumFractionDigits: 2 })} kVAh</strong></span>
							</div>
						</div>
						<svg width="90" height="44" viewBox="0 0 90 44" style={{ flexShrink: 0, overflow: 'hidden' }}>
							<defs>
								<linearGradient id="grad-kvah" x1="0" y1="0" x2="0" y2="1">
									<stop offset="0%" stopColor="#51B4AF" stopOpacity="0.25" />
									<stop offset="100%" stopColor="#51B4AF" stopOpacity="0.0" />
								</linearGradient>
							</defs>
							<path d={buildSparkPath(kvahHistory, 90, 44) + ' L90,44 L0,44 Z'} fill="url(#grad-kvah)" />
							<path d={buildSparkPath(kvahHistory, 90, 44)} fill="none" stroke="#51B4AF" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
						</svg>
					</div>
				</div>

				{/* Card 4: Peak Demand (top) */}
				<div className="dash-stat-card" style={{ gridArea: 'energy-card', borderTopColor: '#88BD2F' }}>
					<div className="dash-stat-top">
						<div className="dash-stat-icon" style={{ background: 'linear-gradient(135deg, #88BD2F, #a3d441)' }}>
							<span className="material-symbols-rounded">trending_up</span>
						</div>
						<span className="dash-stat-label">Peak Demand</span>
					</div>
					<div className="dash-stat-body">
						<div>
							<div className="dash-stat-value" style={{ marginBottom: '4px' }}>
								<span className="dash-stat-number">{isPeakDemandMapped ? peakDemandVal.toFixed(2) : '—'}</span>
								<span className="dash-stat-unit">kW</span>
							</div>
							<div className={`dash-stat-change ${(peakDemandVal / contractDemand) >= 0.8 ? 'down' : 'up'}`}>
								<span className="material-symbols-rounded" style={{ fontSize: '14px' }}>
									{(peakDemandVal / contractDemand) >= 0.8 ? 'warning' : 'check_circle'}
								</span>
								<span>of Contract Limit</span>
							</div>
						</div>
						<svg width="90" height="44" viewBox="0 0 90 44" style={{ flexShrink: 0, overflow: 'hidden' }}>
							<defs>
								<linearGradient id="grad-peak" x1="0" y1="0" x2="0" y2="1">
									<stop offset="0%" stopColor="#88BD2F" stopOpacity="0.25" />
									<stop offset="100%" stopColor="#88BD2F" stopOpacity="0.0" />
								</linearGradient>
							</defs>
							<path d={buildSparkPath(peakDemandHistory, 90, 44) + ' L90,44 L0,44 Z'} fill="url(#grad-peak)" />
							<path d={buildSparkPath(peakDemandHistory, 90, 44)} fill="none" stroke="#88BD2F" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
						</svg>
					</div>
				</div>

				{/* ── ROW 2 LEFT: Power Consumption Chart ── */}
				<div className="dash-chart-card" style={{ gridArea: 'consumption' }}>
					<div className="dash-chart-header">
						<div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
							<span style={{ fontSize: '15px', fontWeight: 600, color: textMain }}>{graphLabel}</span>
							<span className="material-symbols-rounded" style={{ fontSize: '16px', color: textSub, cursor: 'pointer' }}>info</span>
						</div>
						<div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
							<button style={{ background: 'none', border: 'none', cursor: 'pointer', color: textSub, padding: '4px' }}>
								<span className="material-symbols-rounded" style={{ fontSize: '20px' }}>more_horiz</span>
							</button>
						</div>
					</div>
					<div className="dash-chart-body">
						<TrendsPage selectedDeviceId={selectedDevice} />
					</div>
				</div>

				{/* ── ROW 2 RIGHT: Energy Utilization Detail ── */}
				<div className="dash-energy-detail" style={{ gridArea: 'energy-detail' }}>
					{/* SVG Gradient Defs for progress bar */}
					<svg style={{ height: 0, width: 0, position: 'absolute' }}>
						<defs>
							<linearGradient id="utilization-gradient" x1="1" y1="1" x2="0" y2="0">
								<stop offset="0%" stopColor="#51B4AF" />
								<stop offset="50%" stopColor="#0EA5E9" />
								<stop offset="100%" stopColor="#6C6AF9" />
							</linearGradient>
						</defs>
					</svg>

					<div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '20px' }}>
						<span style={{ fontSize: '14px', fontWeight: 600, color: textMain }}>
							Energy Utilization ({new Date().toLocaleString('default', { month: 'long', year: 'numeric' })})
						</span>
						{/* Status Badge */}
						<div style={{
							display: 'flex',
							alignItems: 'center',
							padding: '4px 12px',
							borderRadius: '20px',
							fontSize: '12px',
							fontWeight: '600',
							background: utilizationPct > 100 
								? 'rgba(239, 68, 68, 0.1)' 
								: utilizationPct >= 80 
									? 'rgba(245, 158, 11, 0.1)' 
									: 'rgba(16, 185, 129, 0.1)',
							color: utilizationPct > 100 
								? '#EF4444' 
								: utilizationPct >= 80 
									? '#F59E0B' 
									: '#10B981',
							border: `1px solid ${
								utilizationPct > 100 
									? 'rgba(239, 68, 68, 0.2)' 
									: utilizationPct >= 80 
										? 'rgba(245, 158, 11, 0.2)' 
										: 'rgba(16, 185, 129, 0.2)'
							}`
						}}>
							{utilizationPct > 100 ? 'Over Budget' : utilizationPct >= 80 ? 'Warning' : 'Normal'}
						</div>
					</div>

					{/* Horizontal split body */}
					<div style={{ display: 'flex', flexDirection: 'row', alignItems: 'center', gap: '24px', flex: 1 }}>
						{/* Left: Circular progress bar */}
						<div style={{ width: '140px', height: '140px', position: 'relative', display: 'flex', justifyContent: 'center', alignItems: 'center', flexShrink: 0 }}>
							<CircularProgressbar
								value={budgetKwh > 0 ? Math.min(utilizationPct, 100) : 0}
								text=""
								strokeWidth={8}
								styles={{
									path: {
										stroke: 'url(#utilization-gradient)',
										strokeLinecap: 'round',
										transition: 'stroke-dashoffset 0.8s ease 0s'
									},
									trail: {
										stroke: isDarkMode ? 'rgba(255, 255, 255, 0.05)' : '#e2e8f0'
									}
								}}
							/>
							{/* Center Text */}
							<div style={{
								position: 'absolute',
								textAlign: 'center'
							}}>
								<div style={{
									fontSize: '32px',
									fontWeight: 800,
									color: textMain,
									lineHeight: 1,
									letterSpacing: '-1px',
									textShadow: isDarkMode ? '0 0 15px rgba(108, 106, 249, 0.35)' : 'none'
								}}>
									{budgetKwh > 0 ? `${utilizationPct.toFixed(0)}%` : '—'}
								</div>
							</div>
						</div>

						{/* Right: Detailed stats */}
						<div style={{ display: 'flex', flexDirection: 'column', gap: '12px', flex: 1 }}>
							{/* Budget block */}
							<div style={{ 
								borderBottom: `1px solid ${isDarkMode ? 'rgba(255, 255, 255, 0.06)' : '#e2e8f0'}`,
								paddingBottom: '10px'
							}}>
								<div style={{ fontSize: '10px', fontWeight: 600, color: textSub, letterSpacing: '0.8px', textTransform: 'uppercase', marginBottom: '4px' }}>
									Budget
								</div>
								<div style={{ fontSize: '20px', fontWeight: 800, color: textMain, display: 'flex', alignItems: 'center' }}>
									₹{budgetKwh.toLocaleString('en-IN', { maximumFractionDigits: 0 })}
								</div>
							</div>

							{/* Budget Utilization block */}
							<div style={{ 
								borderBottom: `1px solid ${isDarkMode ? 'rgba(255, 255, 255, 0.06)' : '#e2e8f0'}`,
								paddingBottom: '10px'
							}}>
								<div style={{ fontSize: '10px', fontWeight: 600, color: textSub, letterSpacing: '0.8px', textTransform: 'uppercase', marginBottom: '4px' }}>
									Budget Utilization
								</div>
								<div style={{ fontSize: '20px', fontWeight: 800, color: isDarkMode ? '#00f2fe' : '#0EA5E9', display: 'flex', alignItems: 'center', lineHeight: 1.2 }}>
									₹{budgetUtilized.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
								</div>
								<div style={{ fontSize: '11px', color: textSub, marginTop: '4px', fontWeight: 500 }}>
									({usedKwh.toLocaleString('en-IN', { maximumFractionDigits: 2 })} Units × ₹{currentRate.toFixed(2)})
								</div>
							</div>

							{/* Present Unit block */}
							<div>
								<div style={{ fontSize: '10px', fontWeight: 600, color: textSub, letterSpacing: '0.8px', textTransform: 'uppercase', marginBottom: '4px' }}>
									Present Unit
								</div>
								<div style={{ fontSize: '20px', fontWeight: 800, color: textMain }}>
									{usedKwh.toLocaleString('en-IN', { maximumFractionDigits: 2 })}{' '}
									<span style={{ fontSize: '12px', fontWeight: 500, color: textSub }}>units</span>
								</div>
							</div>
						</div>
					</div>
				</div>

				{/* ── ROW 3 LEFT: Power Factor ── */}
				<div className="dash-pf-card" style={{ gridArea: 'pf' }}>
					<div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '12px' }}>
						<span style={{ fontSize: '14px', fontWeight: 600, color: textMain }}>Power Factor</span>
						<button style={{ background: 'none', border: 'none', cursor: 'pointer', color: textSub, padding: '2px' }}>
							<span className="material-symbols-rounded" style={{ fontSize: '20px' }}>more_horiz</span>
						</button>
					</div>

					<div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', flex: 1, justifyContent: 'center', gap: '12px' }}>
						<div style={{ width: '150px', height: '150px', position: 'relative' }}>
							<CircularProgressbar
								value={isPowerFactorMapped ? pfValue * 100 : 0}
								text=""
								strokeWidth={7}
								styles={{
									path: {
										stroke: '#6C6AF9',
										strokeLinecap: 'round',
										transition: 'stroke-dashoffset 0.8s ease 0s'
									},
									trail: {
										stroke: isDarkMode ? 'rgba(255,255,255,0.05)' : '#e2e8f0'
									}
								}}
							/>
							{/* Center label */}
							<div style={{
								position: 'absolute', top: '50%', left: '50%',
								transform: 'translate(-50%, -50%)',
								textAlign: 'center'
							}}>
								<div style={{ fontSize: '32px', fontWeight: 800, color: textMain, lineHeight: 1 }}>
									{isPowerFactorMapped ? stats.powerFactor : '—'}
								</div>
							</div>
						</div>

						{/* Status badge */}
						<div style={{
							display: 'flex', alignItems: 'center', gap: '6px',
							background: pfValue > 0.95 ? 'rgba(16,185,129,0.1)' : pfValue < 0.9 ? 'rgba(239,68,68,0.1)' : 'rgba(245,158,11,0.1)',
							border: `1px solid ${pfStatusColor}40`,
							padding: '6px 16px', borderRadius: '20px'
						}}>
							<span className="material-symbols-rounded" style={{ fontSize: '14px', color: pfStatusColor }}>
								{pfValue > 0.95 ? 'check_circle' : pfValue < 0.9 ? 'error' : 'warning'}
							</span>
							<span style={{ fontSize: '12px', fontWeight: 600, color: pfStatusColor }}>{pfStatus}</span>
						</div>
					</div>
				</div>

				{/* ── ROW 3 CENTER: Selected Meter to Display ── */}
				<div className="dash-meter-select-card" style={{ gridArea: 'meter-select' }}>
					<div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '14px' }}>
						<span style={{ fontSize: '14px', fontWeight: 600, color: textMain }}>Selected Meter to Display</span>
						<button style={{ background: 'none', border: 'none', cursor: 'pointer', color: textSub, padding: '2px' }}>
							<span className="material-symbols-rounded" style={{ fontSize: '20px' }}>more_horiz</span>
						</button>
					</div>

					{/* Selected meter pill */}
					<div style={{
						display: 'flex', alignItems: 'center', gap: '10px',
						background: isDarkMode ? 'rgba(108,106,249,0.15)' : '#EEEEFF',
						border: isDarkMode ? '1px solid rgba(108,106,249,0.3)' : '1px solid #c0bfff',
						borderRadius: '10px', padding: '10px 14px', marginBottom: '16px'
					}}>
						<div style={{
							width: '32px', height: '32px', borderRadius: '8px',
							background: 'linear-gradient(135deg, #6C6AF9, #8b89fb)',
							display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0
						}}>
							<span className="material-symbols-rounded" style={{ fontSize: '18px', color: '#fff' }}>electric_bolt</span>
						</div>
						<span style={{ fontSize: '14px', fontWeight: 600, color: isDarkMode ? '#a5b4fc' : '#6C6AF9', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
							{selectedMeterLabel}
						</span>
					</div>

					{/* Telemetry List label + dropdown */}
					<div style={{ marginBottom: '12px' }}>
						<p style={{ fontSize: '12px', fontWeight: 600, color: textSub, margin: '0 0 6px 0', textTransform: 'uppercase', letterSpacing: '0.5px' }}>Telemetry List</p>
						<select
							value={selectedDevice || ''}
							onChange={(e) => setSelectedDevice(e.target.value)}
							style={{
								width: '100%',
								padding: '10px 14px',
								borderRadius: '10px',
								border: isDarkMode ? '1px solid rgba(255,255,255,0.1)' : '1px solid #E5E7EB',
								background: isDarkMode ? 'rgba(0,0,0,0.2)' : '#F9FAFB',
								color: isDarkMode ? '#ffffff' : '#111111',
								fontSize: '14px',
								fontWeight: '500',
								outline: 'none',
								cursor: 'pointer',
								appearance: 'none',
								backgroundImage: `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='16' height='16' viewBox='0 0 24 24'%3E%3Cpath fill='%236B7280' d='M7 10l5 5 5-5z'/%3E%3C/svg%3E")`,
								backgroundRepeat: 'no-repeat',
								backgroundPosition: 'right 12px center'
							}}
						>
							{settings.customDashboardDevices && settings.customDashboardDevices.length > 0 ? (
								settings.customDashboardDevices.map(device => (
									<option key={device.id} value={device.id} style={{ background: isDarkMode ? '#161b22' : '#ffffff' }}>
										{device.name}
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

					{/* Live status row */}
					<div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginTop: 'auto' }}>
						<div style={{ display: 'flex', alignItems: 'center', gap: '5px' }}>
							<div className="live-icon" style={{ width: '8px', height: '8px', background: '#10B981', borderRadius: '50%', boxShadow: '0 0 6px rgba(16,185,129,0.7)', flexShrink: 0 }} />
							<span style={{ fontSize: '12px', color: '#10B981', fontWeight: 600 }}>Live</span>
						</div>
						<span style={{ fontSize: '12px', color: textSub }}>Last Update: {syncLabel}</span>
						<button
							className="dashboard-refresh-btn"
							onClick={handleRefresh}
							disabled={isRefreshing}
							title="Refresh data"
							style={{ marginLeft: 'auto' }}
						>
							<span
								className={`material-symbols-rounded ${isRefreshing ? 'spinning' : ''}`}
								style={{ fontSize: '16px', display: 'block' }}
							>
								refresh
							</span>
						</button>
					</div>
				</div>

				{/* ── ROW 3 RIGHT: Meter Display List ── */}
				<div className="dash-meter-list-card" style={{ gridArea: 'meter-list' }}>
					<div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '14px' }}>
						<span style={{ fontSize: '14px', fontWeight: 600, color: textMain }}>Telemetry List</span>
						<button style={{ background: 'none', border: 'none', cursor: 'pointer', color: textSub, padding: '2px' }}>
							<span className="material-symbols-rounded" style={{ fontSize: '20px' }}>more_horiz</span>
						</button>
					</div>

					<div style={{ display: 'flex', flexDirection: 'column', gap: '0', overflowY: 'auto', flex: 1 }}>
						{displayMeters.length === 0 ? (
							<p style={{ color: textSub, fontSize: '13px', textAlign: 'center', marginTop: '20px' }}>No meters found.</p>
						) : (
							displayMeters.map((meter, index) => {
								const color = METER_COLORS[index % METER_COLORS.length];
								const name = (meter.name && meter.name !== meter.identifier)
									? meter.name
									: (meter.metric_name || (meter.topic ? meter.topic.split('/').pop() : meter.name || 'Unknown'));
								return (
									<div key={meter.id || index} className="dash-meter-list-item">
										<div style={{ display: 'flex', alignItems: 'center', gap: '10px', flex: 1, minWidth: 0 }}>
											<div style={{
												width: '18px', height: '4px', borderRadius: '2px',
												background: color, flexShrink: 0
											}} />
											<span style={{
												fontSize: '12px', color: textMain, fontWeight: 500,
												overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap'
											}}>
												{name}
											</span>
										</div>
									</div>
								);
							})
						)}
					</div>
				</div>

			</div>
		</main>
	);
}