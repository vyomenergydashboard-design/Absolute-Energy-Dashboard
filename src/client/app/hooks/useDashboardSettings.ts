/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { useState, useEffect, useCallback } from 'react';

const STORAGE_KEY = 'oed_dashboard_settings';

export interface DashboardMeterConfig {
	id: number;
	name: string;
}

export interface TariffRateConfig {
	effectiveDate: string;
	energyRate: number;
	demandChargeRate: number;
	wheelingRate: number;
	facRate: number;
	electricityDuty: number;
	taxOnSale: number;
	contractDemand: number;
	tariffCategory: string;
	billedDemand: number;
	todRates?: TodRates;
}

export interface CustomDashboardDevice {
	id: string;
	name: string; // Device name from topic (e.g. "EM1")
	label?: string; // Display label shown on the dashboard filter card
	totalKwhMeterId?: number | null;
	peakDemandMeterId?: number | null;
	presentDemandMeterId?: number | null;
	powerFactorMeterId?: number | null;
	energyMeterId?: number | null;
	totalKvahMeterId?: number | null;
	energyBudgetKwh?: number | null;
	energyRate?: number | null;
	energyConsumptionMeterIds?: number[];
	mqttSourceId?: number | null;
}

export interface GeotagMarker {
	id: string;
	label: string;
	lat: number;
	lng: number;
	mqttSourceId?: number | null;
}

/** Time-of-Day rate slots (Offset from base rate in ₹/kWh, can be negative) */
export interface TodRates {
	/** 22:00 – 06:00 (off-peak / night) */
	slot_2206: number;
	/** 06:00 – 09:00 (morning shoulder) */
	slot_0609: number;
	/** 09:00 – 12:00 (morning peak) */
	slot_0912: number;
	/** 12:00 – 18:00 (afternoon peak) */
	slot_1218: number;
	/** 18:00 – 22:00 (evening peak) */
	slot_1822: number;
}

export interface DashboardSettings {
	dashboardMeterIds: number[];
	meterStatusMeterIds: number[];
	totalKwhMeterIds: number[];
	currentDemandMeterIds: number[];
	presentDemandMeterIds: number[];
	powerFactorMeterIds: number[];
	defaultAddress?: string;
	defaultActivity?: string;
	reportMeterId?: number | null;
	reportKvahMeterId?: number | null;
	reportKwMeterId?: number | null;
	reportKvaMeterId?: number | null;
	reportPfMeterId?: number | null;
	lowPfThreshold?: number;
	pfAlertEnabled?: boolean;
	pfAlertRecipientEmail?: string;
	pfAlertCooldownMinutes?: number;
	pfAlertIntervalMinutes?: number;
	dashboardGraphDays?: number;
	rateHistory?: TariffRateConfig[];
	energyBudgetKwh?: number;
	customDashboardDevices?: CustomDashboardDevice[];
	reportRecipientEmail?: string;
	reportSchedule?: 'monthly_1st' | 'monthly_15th' | 'weekly_mon' | 'weekly_sun' | 'daily' | 'custom_date';
	reportDateRange?: 'previous_month' | 'last_30_days' | 'last_7_days' | 'yesterday' | 'custom_range';
	reportTimeOfDay?: string;
	reportCustomScheduleDate?: string;
	reportCustomStartDate?: string;
	reportCustomEndDate?: string;
	geotags?: GeotagMarker[];
	mqttOfflineAlertIntervalMinutes?: number;
}

const defaultSettings: DashboardSettings = {
	dashboardMeterIds: [],
	meterStatusMeterIds: [],
	totalKwhMeterIds: [],
	currentDemandMeterIds: [],
	presentDemandMeterIds: [],
	powerFactorMeterIds: [],
	defaultAddress: '',
	defaultActivity: '',
	reportMeterId: null,
	reportKvahMeterId: null,
	reportKwMeterId: null,
	reportKvaMeterId: null,
	reportPfMeterId: null,
	lowPfThreshold: 0.95,
	pfAlertEnabled: false,
	pfAlertRecipientEmail: '',
	pfAlertCooldownMinutes: 30,
	pfAlertIntervalMinutes: 15,
	dashboardGraphDays: 1,
	energyBudgetKwh: 0,
	rateHistory: [{
		effectiveDate: '2000-01-01',
		energyRate: 7.76,
		demandChargeRate: 400,
		wheelingRate: 1.39,
		facRate: 0.30,
		electricityDuty: 7.5,
		taxOnSale: 0.29,
		contractDemand: 100,
		tariffCategory: 'Industrial (LT-V B II)',
		billedDemand: 8,
		todRates: {
			slot_2206: -1.50,
			slot_0609: 0.00,
			slot_0912: 0.80,
			slot_1218: 0.00,
			slot_1822: 1.10
		}
	}],
	customDashboardDevices: [],
	reportRecipientEmail: '',
	reportSchedule: 'monthly_1st',
	reportDateRange: 'previous_month',
	geotags: [],
	mqttOfflineAlertIntervalMinutes: 15
};

let globalSettings: DashboardSettings | null = null;
let globalIsLoaded = false;
let globalFetchPromise: Promise<DashboardSettings> | null = null;

if (typeof window !== 'undefined') {
	window.addEventListener('mqtt-source-switched', async () => {
		globalSettings = null;
		globalIsLoaded = false;
		globalFetchPromise = null;
		try {
			const res = await fetch('/api/dashboard/settings');
			if (res.ok) {
				const data = await res.json();
				const merged = { ...defaultSettings, ...data };
				globalSettings = merged;
				globalIsLoaded = true;
				window.dispatchEvent(new CustomEvent('dashboard-settings-update', { detail: merged }));
			}
		} catch (err) {
			console.error('Error reloading settings on source switch', err);
		}
	});
}

/**
 * Hook to read and write dashboard settings from the backend database.
 * Settings include which meters appear on the main dashboard chart,
 * tariff rates, energy budget, and custom device mappings.
 */
export function useDashboardSettings() {
	const [settings, setSettings] = useState<DashboardSettings>(globalSettings || defaultSettings);
	const [isLoaded, setIsLoaded] = useState(globalIsLoaded);

	const fetchSettings = useCallback(async () => {
		if (globalFetchPromise) return globalFetchPromise;
		
		globalFetchPromise = (async () => {
			try {
				const res = await fetch('/api/dashboard/settings');
				if (res.ok) {
					const data = await res.json();
					const merged = (data && Object.keys(data).length > 0)
						? { ...defaultSettings, ...data }
						: ((): DashboardSettings => {
							const local = localStorage.getItem(STORAGE_KEY);
							if (local) {
								try {
									const parsed = JSON.parse(local);
									return { ...defaultSettings, ...parsed };
								} catch (e) {}
							}
							return defaultSettings;
						})();
					
					globalSettings = merged;
					globalIsLoaded = true;
					return merged;
				}
			} catch (err) {
				console.error('Error fetching dashboard settings', err);
			}
			return defaultSettings;
		})();

		return globalFetchPromise;
	}, []);

	useEffect(() => {
		const sync = (e: any) => {
			if (e.detail) {
				setSettings(e.detail);
				setIsLoaded(true);
			}
		};
		const onSourceSwitched = () => {
			setIsLoaded(false);
		};
		window.addEventListener('dashboard-settings-update', sync);
		window.addEventListener('mqtt-source-switched', onSourceSwitched);

		if (!globalIsLoaded) {
			setIsLoaded(false);
			fetchSettings().then(data => {
				setSettings(data);
				setIsLoaded(true);
				window.dispatchEvent(new CustomEvent('dashboard-settings-update', { detail: data }));
			});
		} else {
			setIsLoaded(true);
		}

		return () => {
			window.removeEventListener('dashboard-settings-update', sync);
			window.removeEventListener('mqtt-source-switched', onSourceSwitched);
		};
	}, [fetchSettings]);

	const updateSettings = useCallback((partial: Partial<DashboardSettings>) => {
		setSettings(prev => {
			const next = { ...prev, ...partial };
			globalSettings = next;

			// Perform side-effects outside of the immediate state update cycle
			// specifically to avoid "Cannot update a component while rendering another"
			setTimeout(() => {
				// Save to backend
				fetch('/api/dashboard/settings', {
					method: 'POST',
					headers: { 'Content-Type': 'application/json' },
					body: JSON.stringify(next)
				}).catch(err => console.error('Error saving settings', err));
				
				// Broadcast to other components
				window.dispatchEvent(new CustomEvent('dashboard-settings-update', { detail: next }));

				// Also sync to localStorage as secondary backup
				try {
					localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
				} catch {}
			}, 0);

			return next;
		});
	}, []);

	return { settings, updateSettings, isLoaded };
}

/**
 * Standalone getter - Note: This is now less useful as it doesn't wait for the server.
 * Use useDashboardSettings hook wherever possible.
 */
export function getDashboardSettings(): DashboardSettings {
	const local = localStorage.getItem(STORAGE_KEY);
	if (local) {
		try {
			return { ...defaultSettings, ...JSON.parse(local) };
		} catch (e) {}
	}
	return defaultSettings;
}
