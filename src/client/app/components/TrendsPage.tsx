/* eslint-disable jsdoc/require-returns */
import * as React from 'react';
import Plot from 'react-plotly.js';
import 'plotly.js-dist-min';
import { getDashboardSettings } from '../hooks/useDashboardSettings';
import moment from 'moment';
import { useAppSelector } from '../redux/reduxHooks';
import { selectActiveSourceMeters } from '../redux/api/metersApi';
import { selectTheme } from '../redux/slices/appStateSlice';
import { useDashboardSettings } from '../hooks/useDashboardSettings';
import { sseClient } from '../utils/sseClient';
import { debounce } from 'lodash';
import { PlotRelayoutEvent } from 'plotly.js';

// Fallback meters if no dashboard settings are configured
const FALLBACK_METERS = [
	{ id: 126, name: 'Absfloor2/30084_kWh1_(Imp)' },
	{ id: 132, name: 'Absfloor2/30086_kWh2_(Imp)' }
];

const COLORS = ['#5E5CE6', '#3B82F6', '#10B981', '#F59E0B', '#EF4444', '#8B5CF6', '#EC4899', '#06B6D4'];

interface TrendsPageProps {
	selectedDeviceId?: string | null;
}

/**
 *
 */
export default function TrendsPage({ selectedDeviceId }: TrendsPageProps = {}) {
	const [data, setData] = React.useState<Partial<Plotly.PlotData>[]>([]);
	const [error, setError] = React.useState<string | null>(null);
	const [loaded, setLoaded] = React.useState(false);
	const allMeters = useAppSelector(selectActiveSourceMeters);
	const theme = useAppSelector(selectTheme);
	const isDarkMode = theme === 'dark';
	const { settings, isLoaded } = useDashboardSettings();

	const [yMin, setYMin] = React.useState<number | undefined>(undefined);
	const [yMax, setYMax] = React.useState<number | undefined>(undefined);
	const userZoomedY = React.useRef(false);

	const chartColors = React.useMemo(() => [
		'#6C6AF9', // purple
		'#0EA5E9', // blue
		'#51B4AF', // teal
		'#88BD2F', // green
		'#9291f7', // purple light
		'#38bdf8'  // blue light
	], []);
	const [rawData, setRawData] = React.useState<{ meter: any, readings: any[] }[]>([]);
	const [hoveredTraceIndex, setHoveredTraceIndex] = React.useState<number | null>(null);

	// Helper to calculate the current daily billing window: today 6:00 AM IST → next day 6:00 AM IST.
	// Snaps to 6 AM and shifts based on current wall-clock time.
	const getCurrentBillingWindow = React.useCallback(() => {
		const IST = 330; // UTC+05:30 in minutes
		const nowIst = moment().utcOffset(IST);
		// Snap to today's 6 AM IST
		const sixAm = nowIst.clone().startOf('day').add(6, 'hours');
		// If we haven't reached 6 AM yet today, roll back to yesterday's 6 AM
		if (nowIst.isBefore(sixAm)) {
			sixAm.subtract(1, 'day');
		}
		return { windowStart: sixAm, windowEnd: sixAm.clone().add(1, 'day') };
	}, []);

	// Initial data load effect
	React.useEffect(() => {
		if (!isLoaded || !allMeters || allMeters.length === 0) return;

		let meters: { id: number; name: string }[];

		const customDevice = selectedDeviceId ? settings.customDashboardDevices?.find(d => d.id === selectedDeviceId) : null;

		if (customDevice && customDevice.energyConsumptionMeterIds && customDevice.energyConsumptionMeterIds.length > 0) {
			// Prefer custom device meters for the graph
			const customIds = [...customDevice.energyConsumptionMeterIds].filter(id => id != null) as number[];
			const idSet = new Set(customIds);
			meters = allMeters
				.filter(m => idSet.has(m.id))
				.map(m => ({
					id: m.id,
					name: m.name || m.identifier || `Meter #${m.id}`
				}));
		} else if (settings.dashboardMeterIds.length > 0 && allMeters.length > 0) {
			const idSet = new Set(settings.dashboardMeterIds);
			meters = allMeters
				.filter(m => idSet.has(m.id))
				.map(m => ({
					id: m.id,
					name: m.name || m.identifier || `Meter #${m.id}`
				}));
		} else {
			meters = FALLBACK_METERS;
		}

		if (meters.length === 0) meters = FALLBACK_METERS;

		async function load() {
			if (document.hidden) return; // Pause polling when tab is inactive / in background
			try {
				const { windowStart, windowEnd } = getCurrentBillingWindow();
				// Use the pre-computed 6 AM IST window (UTC ISO strings for the API).
				// IMPORTANT: use .clone() before .utc() — moment mutates in place and we
				// need the original IST moment intact for the Plotly x-axis range later.
				const startTime = windowStart.clone().utc().toISOString();
				const endTime = windowEnd.clone().utc().toISOString();
				const timeInterval = `${startTime}_${endTime}`;

				const results = await Promise.allSettled(
					meters.map(m =>
						fetch(`/api/readings/line/raw/meter/${m.id}?timeInterval=${encodeURIComponent(timeInterval)}`).then(r => r.ok ? r.json() : null)
					)
				);

				const processedResults = meters.map((m, i) => {
					const result = results[i];
					return {
						meter: m,
						readings: (result.status === 'fulfilled' && Array.isArray(result.value)) ? result.value : []
					};
				});

				setRawData(processedResults);
				setError(null);
				setLoaded(true);
			} catch (e: any) {
				setError(e.message ?? String(e));
				setLoaded(true);
			}
		}

		load();
		
		// Periodic polling as fallback (every 30 seconds) to handle day rolling and keep data fresh
		const pollInterval = setInterval(() => {
			load();
		}, 30000);
		
		// Real-time updates via Shared SSE Client
		let timeout: NodeJS.Timeout;
		const unsubscribe = sseClient.subscribe((data) => {
			if (data === 'new_reading') {
				clearTimeout(timeout);
				timeout = setTimeout(() => {
					load();
				}, 1000);
			}
		});

		return () => {
			unsubscribe();
			clearTimeout(timeout);
			clearInterval(pollInterval);
		};
	}, [allMeters, settings.dashboardMeterIds, selectedDeviceId, settings.customDashboardDevices, getCurrentBillingWindow]);

	// Trace generation effect - responds immediately to theme changes
	React.useEffect(() => {
		if (rawData.length === 0) return;

		// New data arrived — reset Y zoom lock so the axis autoscales.
		if (userZoomedY.current) {
			userZoomedY.current = false;
			setYMin(undefined);
			setYMax(undefined);
		}

		const { windowStart, windowEnd } = getCurrentBillingWindow();
		// Use wall-clock time represented as UTC milliseconds for client-side filtering
		const wallClockStartStr = windowStart.format('YYYY-MM-DDTHH:mm:ss');
		const wallClockEndStr = windowEnd.format('YYYY-MM-DDTHH:mm:ss');
		const wallClockStartMs = moment.utc(wallClockStartStr).valueOf();
		const wallClockEndMs = moment.utc(wallClockEndStr).valueOf();

		const traces: Partial<Plotly.PlotData>[] = rawData.map(({ meter, readings }, i) => {
			const x: string[] = [];
			const y: number[] = [];

			let prevTsMs: number | null = null;
			readings.forEach((r: any) => {
				const timestamp = r.e ?? r.end_timestamp ?? r.endTimestamp;
				// If a valid 'max' rate is returned (meaning we are downsampled), use that instead of the average 'reading' to ensure peaks are retained.
				const reading = (r.max != null && !isNaN(Number(r.max))) ? r.max : (r.r ?? r.reading);
				if (timestamp != null && reading != null) {
					// Parse timezone-agnostic string as UTC to keep wall-clock time exact
					const tsMs = moment.utc(String(timestamp)).valueOf();
					// Only include readings within the 6 AM IST daily window
					if (!isNaN(tsMs) && tsMs >= wallClockStartMs && tsMs <= wallClockEndMs) {
						if (prevTsMs !== null && (tsMs - prevTsMs) > 15 * 60 * 1000) {
							// Insert null point to break the line in Plotly
							const breakTimeMs = prevTsMs + 1000;
							x.push(moment.utc(breakTimeMs).format('YYYY-MM-DD HH:mm:ss'));
							y.push(null as any);
						}
						// Format exactly as the wall-clock time string (timezone-agnostic)
						x.push(moment.utc(tsMs).format('YYYY-MM-DD HH:mm:ss'));
						y.push(Number(reading));
						prevTsMs = tsMs;
					}
				}
			});

			const color = chartColors[i % chartColors.length];
			const hexToRgba = (hex: string, alpha = 0.12) => {
				const cleanHex = hex.replace('#', '');
				const r = parseInt(cleanHex.substring(0, 2), 16);
				const g = parseInt(cleanHex.substring(2, 4), 16);
				const b = parseInt(cleanHex.substring(4, 6), 16);
				return `rgba(${r}, ${g}, ${b}, ${alpha})`;
			};

			return {
				x, y,
				type: 'scatter',
				mode: 'lines',
				connectgaps: false,
				line: { shape: 'spline', smoothing: 1, width: 2, color: color },
				fill: 'tozeroy',
				fillcolor: hexToRgba(color, 0.12),
				name: meter.name
			} as any;
		}).filter(t => (t.x as any[]).length > 0);

		setData(traces as Partial<Plotly.PlotData>[]);
	}, [rawData, chartColors, getCurrentBillingWindow]);

	// Calculate y-axis range based on data for better comparison (avoids starting at 0)
	const yRange = React.useMemo(() => {
		if (data.length === 0) return undefined;
		let min = Infinity;
		let max = -Infinity;
		data.forEach(t => {
			if (t.y) {
				(t.y as any[]).forEach(val => {
					if (typeof val === 'number' && !isNaN(val)) {
						if (val < min) min = val;
						if (val > max) max = val;
					}
				});
			}
		});
		if (min === Infinity) return undefined;
		const range = max - min;
		const padding = range === 0 ? 1 : range * 0.1;
		return [
			yMin !== undefined ? yMin : min - padding,
			yMax !== undefined ? yMax : max + padding
		];
	}, [data, yMin, yMax]);

	// ── Max / Min dotted lines & Band ──
	const { globalMax, globalMin, bandValue, maxTraceName, minTraceName } = React.useMemo(() => {
		let gMax = -Number.MAX_VALUE;
		let gMin = Number.MAX_VALUE;
		let maxName = '';
		let minName = '';

		data.forEach(trace => {
			if (!trace.y || !trace.name) return;
			const yArr = trace.y as number[];
			yArr.forEach(val => {
				if (typeof val === 'number') {
					if (val > gMax) { gMax = val; maxName = String(trace.name); }
					if (val < gMin) { gMin = val; minName = String(trace.name); }
				}
			});
		});

		const bValue = gMax > -Number.MAX_VALUE ? gMax - gMin : 0;
		return {
			globalMax: gMax > -Number.MAX_VALUE ? gMax : undefined,
			globalMin: gMin < Number.MAX_VALUE ? gMin : undefined,
			bandValue: bValue,
			maxTraceName: maxName,
			minTraceName: minName
		};
	}, [data]);

	const bandShapes: Partial<Plotly.Shape>[] = React.useMemo(() => {
		const shapes: Partial<Plotly.Shape>[] = [];
		if (globalMax !== undefined) {
			shapes.push({
				type: 'line', xref: 'paper', yref: 'y',
				x0: 0, x1: 1, y0: globalMax, y1: globalMax,
				line: { color: '#EF4444', width: 1, dash: 'dot' }
			});
		}
		if (globalMin !== undefined) {
			shapes.push({
				type: 'line', xref: 'paper', yref: 'y',
				x0: 0, x1: 1, y0: globalMin, y1: globalMin,
				line: { color: '#0982D0', width: 1, dash: 'dot' }
			});
		}
		return shapes;
	}, [globalMax, globalMin, isDarkMode]);

	const bandAnnotations: Partial<Plotly.Annotations>[] = React.useMemo(() => {
		const annotations: Partial<Plotly.Annotations>[] = [];
		if (globalMax !== undefined) {
			annotations.push({
				xref: 'paper', yref: 'y', x: 1.0, y: globalMax,
				text: `Max: ${globalMax.toPrecision(5)}`,
				showarrow: false,
				font: { size: 10, color: '#EF4444' },
				xanchor: 'right', yshift: 10
			});
		}
		if (globalMin !== undefined) {
			annotations.push({
				xref: 'paper', yref: 'y', x: 1.0, y: globalMin,
				text: `Min: ${globalMin.toPrecision(5)}`,
				showarrow: false,
				font: { size: 10, color: '#0982D0' },
				xanchor: 'right', yshift: -10
			});
		}
		return annotations;
	}, [globalMax, globalMin, isDarkMode]);

	const handleRelayout = React.useMemo(() => debounce(
		(e: PlotRelayoutEvent) => {
			// Handle Y-Axis changes (Data Range) — only lock if user explicitly dragged Y axis
			if (e['yaxis.range[0]'] !== undefined && e['yaxis.range[1]'] !== undefined) {
				// Only treat as a user zoom if it was accompanied by an X-axis change too,
				// OR the event does NOT have xaxis keys (pure Y interaction like scroll on Y axis).
				// This prevents programmatic redraws from locking the Y range.
				const hasXChange = e['xaxis.range[0]'] !== undefined || e['xaxis.range'] !== undefined || e['xaxis.autorange'] !== undefined;
				if (!hasXChange) {
					// Pure Y-axis interaction (e.g. scroll on y-axis) — lock Y range
					userZoomedY.current = true;
					setYMin(e['yaxis.range[0]']);
					setYMax(e['yaxis.range[1]']);
				}
				// If X also changed (box-zoom, pinch, etc.) we allow both axes to autoscale on next data update
			} else if (e['yaxis.autorange'] === true || (e as any)['autorange'] === true) {
				// User double-clicked to reset — clear manual ranges
				userZoomedY.current = false;
				setYMin(undefined);
				setYMax(undefined);
			}
		}, 500, { leading: false, trailing: true }
	), []);

	if (error) return <div style={{ padding: '20px', color: '#EF4444' }}>Error: {error}</div>;
	if (!isLoaded || !loaded) {
		return (
			<div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', height: '290px', gap: '12px' }}>
				<div className="spinner-border text-primary" role="status" style={{ width: '1.5rem', height: '1.5rem', borderRightColor: 'transparent' }}></div>
				<span style={{ fontSize: '12px', color: '#9CA3AF' }}>Loading energy data...</span>
			</div>
		);
	}
	if (data.length === 0) return <div style={{ padding: '20px', textAlign: 'center', color: '#9CA3AF', fontSize: '14px', height: '290px', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>No data available for the selected meters. Verify settings.</div>;

	return (
		<div style={{ position: 'relative', width: '100%', height: '290px' }}>
			{/* Band info box */}
			{globalMax !== undefined && globalMin !== undefined && (
				<div style={{
					position: 'absolute',
					bottom: '6px',
					left: '44px',
					zIndex: 10,
					display: 'flex',
					gap: '12px',
					alignItems: 'center',
					padding: '4px 10px',
					borderRadius: '8px',
					background: isDarkMode ? 'rgba(22,27,34,0.85)' : 'rgba(255,255,255,0.9)',
					border: isDarkMode ? '1px solid #30363d' : '1px solid #E5E7EB',
					backdropFilter: 'blur(6px)',
					fontFamily: 'Inter, sans-serif',
					fontSize: '10px'
				}}>
					<span style={{ color: '#EF4444', fontWeight: 600 }}>
						▲ Max: {globalMax.toPrecision(5)}
					</span>
					<span style={{ color: '#0982D0', fontWeight: 600 }}>
						▼ Min: {globalMin.toPrecision(5)}
					</span>
					<span style={{
						padding: '2px 6px',
						borderRadius: '4px',
						background: isDarkMode ? 'rgba(57, 50, 130, 0.15)' : 'rgba(57, 50, 130, 0.08)',
						color: isDarkMode ? '#a5a0dc' : '#393282',
						fontWeight: 700
					}}>
						Band: {bandValue.toPrecision(5)}
					</span>
				</div>
			)}
			<Plot
				divId="dashboard-current-day-graph"
				data={data.map((trace, i) => ({
					...trace,
					opacity: hoveredTraceIndex === null || hoveredTraceIndex === i ? 1 : 0.4
				}))}
				layout={{
					font: { family: 'Inter, sans-serif', color: isDarkMode ? '#8b949e' : '#6B7280' },
					autosize: true,
					paper_bgcolor: 'transparent',
					plot_bgcolor: 'transparent',
					margin: { l: 40, r: 20, t: 20, b: 56 },
					shapes: bandShapes as any,
					annotations: bandAnnotations as any,
					xaxis: {
						type: 'date',
						automargin: true,
						showgrid: false,
						showline: false,
						tickfont: { color: isDarkMode ? '#8b949e' : '#9CA3AF', size: 12 }
					},
					yaxis: {
						range: yRange,
						autorange: !yRange,
						automargin: true,
						gridcolor: isDarkMode ? '#21262d' : '#F3F4F6',
						zeroline: false,
						tickfont: { color: isDarkMode ? '#8b949e' : '#9CA3AF', size: 12 }
					},
					hovermode: 'x unified',
					hoverlabel: {
						bgcolor: isDarkMode ? '#161b22' : '#FFFFFF',
						bordercolor: isDarkMode ? '#30363d' : 'transparent',
						font: { family: 'Inter', size: 13, color: isDarkMode ? '#e6edf3' : '#111111' },
						namelength: -1
					},
					legend: {
						orientation: 'h',
						x: 0,
						y: 1.1,
						font: { color: isDarkMode ? '#e6edf3' : '#6B7280' }
					}
				}}
				onHover={(e: any) => {
					if (e.points && e.points.length > 0) {
						setHoveredTraceIndex(e.points[0].curveNumber);
					}
				}}
				onUnhover={() => setHoveredTraceIndex(null)}
				onRelayout={handleRelayout}
				useResizeHandler
				style={{ width: '100%', height: '100%' }}
				config={{ responsive: true, displayModeBar: 'hover', scrollZoom: true, displaylogo: false, modeBarButtonsToRemove: ['toImage', 'zoomIn2d', 'zoomOut2d', 'zoom2d'] }}
			/>
		</div>
	);
}
