/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { cloneDeep, isEqual } from 'lodash';
import moment from 'moment';
import * as React from 'react';
import { FormattedMessage } from 'react-intl';
import { Button, Input, FormFeedback, FormGroup, Label, Col, Row } from 'reactstrap';
import Select, { MultiValue, StylesConfig } from 'react-select';
import { UnsavedWarningComponent } from '../UnsavedWarningComponent';
import { preferencesApi } from '../../redux/api/preferencesApi';
import {
	MIN_DATE, MIN_DATE_MOMENT, MAX_DATE, MAX_DATE_MOMENT, MAX_ERRORS
} from '../../redux/selectors/adminSelectors';
import { PreferenceRequestItem } from '../../types/items';
import { ChartTypes } from '../../types/redux/graph';
import { LanguageTypes } from '../../types/redux/i18n';
import { AreaUnitType } from '../../utils/getAreaUnitConversion';
import { showErrorNotification, showSuccessNotification } from '../../utils/notifications';
import { useTranslate } from '../../redux/componentHooks';
import TimeZoneSelect from '../TimeZoneSelect';
import { defaultAdminState } from '../../redux/slices/adminSlice';
import { useAppSelector } from '../../redux/reduxHooks';
import { selectAllMeters } from '../../redux/api/metersApi';
import { useDashboardSettings } from '../../hooks/useDashboardSettings';

/**
 * @returns Preferences Component for Administrative use
 */
export default function PreferencesComponent() {
	const translate = useTranslate();
	const { data: adminPreferences = defaultAdminState } = preferencesApi.useGetPreferencesQuery();
	const [localAdminPref, setLocalAdminPref] = React.useState<PreferenceRequestItem>(cloneDeep(adminPreferences));
	const [submitPreferences] = preferencesApi.useSubmitPreferencesMutation();
	const [hasChanges, setHasChanges] = React.useState<boolean>(false);

	// mutation will invalidate preferences tag and will be re-fetched.
	// On query response, reset local changes to response
	React.useEffect(() => { setLocalAdminPref(cloneDeep(adminPreferences)); }, [adminPreferences]);
	// Compare the API response against the localState to determine changes
	React.useEffect(() => { setHasChanges(!isEqual(adminPreferences, localAdminPref)); }, [localAdminPref, adminPreferences]);

	const makeLocalChanges = (key: keyof PreferenceRequestItem, value: PreferenceRequestItem[keyof PreferenceRequestItem]) => {
		setLocalAdminPref({ ...localAdminPref, [key]: value });
	};

	const discardChanges = () => {
		setLocalAdminPref(cloneDeep(adminPreferences));
	};

	// Functions for input validation and warnings. Each returns true if the user inputs invalid data into its field
	// Need to be functions due to static reference. If they were booleans they wouldn't update when localAdminPref updates
	const invalidFuncs = {
		readingFreq: (): boolean => {
			const frequency = moment.duration(localAdminPref.defaultMeterReadingFrequency);
			return !frequency.isValid() || frequency.asSeconds() <= 0;
		},
		minDate: (): boolean => {
			const minMoment = moment(localAdminPref.defaultMeterMinimumDate);
			const maxMoment = moment(localAdminPref.defaultMeterMaximumDate);
			return !minMoment.isValid() || !minMoment.isSameOrAfter(MIN_DATE_MOMENT) || !minMoment.isSameOrBefore(maxMoment);
		},
		maxDate: (): boolean => {
			const minMoment = moment(localAdminPref.defaultMeterMinimumDate);
			const maxMoment = moment(localAdminPref.defaultMeterMaximumDate);
			return !maxMoment.isValid() || !maxMoment.isSameOrBefore(MAX_DATE_MOMENT) || !maxMoment.isSameOrAfter(minMoment);
		},
		readingGap: (): boolean => { return Number(localAdminPref.defaultMeterReadingGap) < 0; },

		meterErrors: (): boolean => {
			return Number(localAdminPref.defaultMeterMaximumErrors) < 0
				|| Number(localAdminPref.defaultMeterMaximumErrors) > MAX_ERRORS;
		},

		warningFileSize: (): boolean => {
			return Number(localAdminPref.defaultWarningFileSize) < 0
				|| Number(localAdminPref.defaultWarningFileSize) > Number(localAdminPref.defaultFileSizeLimit);
		},

		fileSizeLimit: (): boolean => {
			return Number(localAdminPref.defaultFileSizeLimit) < 0
				|| Number(localAdminPref.defaultWarningFileSize) > Number(localAdminPref.defaultFileSizeLimit);
		}
	};

	return (
		<div className='d-flex flex-column' style={{ fontFamily: 'Inter, sans-serif' }}>


			<UnsavedWarningComponent
				hasUnsavedChanges={hasChanges}
				changes={localAdminPref}
				submitChanges={submitPreferences}
				successMessage='updated.preferences'
				failureMessage='failed.to.submit.changes'
			/>

			{/* Main Card */}
			<div style={cardStyle} className="admin-preference-card">
				{/* Graph Settings */}
				<section style={{ marginBottom: '40px' }}>
					<h4 style={sectionHeaderStyle} className="admin-section-header">{translate('graph.settings')}</h4>

					<Row style={rowStyle}>
						<Col sm={12}>
							<Label style={labelStyle}>
								<FormattedMessage id='default.graph.type' />
							</Label>
							<div className="d-flex align-items-center flex-wrap">
								{Object.values(ChartTypes)
									.filter(chartType => ![ChartTypes.compare, ChartTypes.threeD, ChartTypes.compareLine, ChartTypes.map].includes(chartType))
									.map(chartType => (
										<div key={chartType} style={{ marginRight: '20px' }} className="d-flex align-items-center">
											<Input
												type='radio'
												name='chartTypes'
												id={`chartType-${chartType}`}
												value={chartType}
												onChange={e => makeLocalChanges('defaultChartToRender', e.target.value)}
												checked={localAdminPref.defaultChartToRender === chartType}
												style={{ marginRight: '8px', cursor: 'pointer' }}
											/>
											<Label htmlFor={`chartType-${chartType}`} style={{ margin: 0, cursor: 'pointer', fontWeight: 'normal' }}>
												{translate(chartType)}
											</Label>
										</div>
									))}
							</div>
						</Col>
					</Row>

					<Row style={rowStyle}>
						<Col sm={12}>
							<Label style={labelStyle}>
								<FormattedMessage id='default.graph.settings' />
							</Label>
							<div className="d-flex align-items-center flex-wrap">
								<div style={{ marginRight: '20px' }} className="d-flex align-items-center">
									<Input
										type='checkbox'
										id="barStacking"
										onChange={e => makeLocalChanges('defaultBarStacking', e.target.checked)}
										checked={localAdminPref.defaultBarStacking}
										style={{ marginRight: '8px', cursor: 'pointer' }}
									/>
									<Label htmlFor="barStacking" style={{ margin: 0, cursor: 'pointer', fontWeight: 'normal' }}>
										{translate('default.bar.stacking')}
									</Label>
								</div>
								<div className="d-flex align-items-center">
									<Input
										type='checkbox'
										id="areaNormalization"
										onChange={e => makeLocalChanges('defaultAreaNormalization', e.target.checked)}
										checked={localAdminPref.defaultAreaNormalization}
										style={{ marginRight: '8px', cursor: 'pointer' }}
									/>
									<Label htmlFor="areaNormalization" style={{ margin: 0, cursor: 'pointer', fontWeight: 'normal' }}>
										{translate('default.area.normalize')}
									</Label>
								</div>
							</div>
						</Col>
					</Row>

					<Row style={rowStyle}>
						<Col sm={12}>
							<Label style={labelStyle}>
								{translate('default.area.unit')}
							</Label>
							<div className="d-flex align-items-center flex-wrap">
								<div style={{ marginRight: '20px' }} className="d-flex align-items-center">
									<Input
										type='radio'
										name='areaUnitType'
										value={AreaUnitType.feet}
										id="unitFeet"
										onChange={e => makeLocalChanges('defaultAreaUnit', e.target.value)}
										checked={localAdminPref.defaultAreaUnit === AreaUnitType.feet}
										style={{ marginRight: '8px', cursor: 'pointer' }}
									/>
									<Label htmlFor="unitFeet" style={{ margin: 0, cursor: 'pointer', fontWeight: 'normal' }}>
										{translate('AreaUnitType.feet')}
									</Label>
								</div>
								<div className="d-flex align-items-center">
									<Input
										type='radio'
										name='areaUnitType'
										value={AreaUnitType.meters}
										id="unitMeters"
										onChange={e => makeLocalChanges('defaultAreaUnit', e.target.value)}
										checked={localAdminPref.defaultAreaUnit === AreaUnitType.meters}
										style={{ marginRight: '8px', cursor: 'pointer' }}
									/>
									<Label htmlFor="unitMeters" style={{ margin: 0, cursor: 'pointer', fontWeight: 'normal' }}>
										{translate('AreaUnitType.meters')}
									</Label>
								</div>
							</div>
						</Col>
					</Row>
				</section>

				{/* Meter Settings */}
				<section style={{ marginBottom: '40px' }}>
					<h4 style={sectionHeaderStyle} className="admin-section-header">{translate('meter.settings')}</h4>

					<FormGroup style={formGroupStyle}>
						<Label style={labelStyleNew}>
							{translate('default.meter.reading.frequency')}
						</Label>
						<Input
							type='text'
							value={localAdminPref.defaultMeterReadingFrequency}
							onChange={e => makeLocalChanges('defaultMeterReadingFrequency', e.target.value)}
							invalid={invalidFuncs.readingFreq()}
							style={inputStyle}
							placeholder="PT15M"
						/>
						<FormFeedback>
							<FormattedMessage id="invalid.input" ></FormattedMessage>
						</FormFeedback>
					</FormGroup>

					<FormGroup style={formGroupStyle}>
						<Label style={labelStyleNew}>
							{translate('default.meter.minimum.date')}
						</Label>
						<Input
							type='text'
							value={localAdminPref.defaultMeterMinimumDate}
							onChange={e => makeLocalChanges('defaultMeterMinimumDate', e.target.value)}
							placeholder='YYYY-MM-DD HH:MM:SS'
							invalid={invalidFuncs.minDate()}
							style={inputStyle}
						/>
						<FormFeedback>
							<FormattedMessage id="error.bounds" values={{ min: MIN_DATE, max: moment(localAdminPref.defaultMeterMaximumDate).utc().format() }} />
						</FormFeedback>
					</FormGroup>

					<FormGroup style={formGroupStyle}>
						<Label style={labelStyleNew}>
							{translate('default.meter.maximum.date')}
						</Label>
						<Input
							type='text'
							value={localAdminPref.defaultMeterMaximumDate}
							onChange={e => makeLocalChanges('defaultMeterMaximumDate', e.target.value)}
							placeholder='YYYY-MM-DD HH:MM:SS'
							invalid={invalidFuncs.maxDate()}
							style={inputStyle}
						/>
						<FormFeedback>
							<FormattedMessage id="error.bounds" values={{ min: moment(localAdminPref.defaultMeterMinimumDate).utc().format(), max: MAX_DATE }} />
						</FormFeedback>
					</FormGroup>

					<FormGroup style={formGroupStyle}>
						<Label style={labelStyleNew}>
							{translate('default.meter.reading.gap')}
						</Label>
						<Input
							type='number'
							value={localAdminPref.defaultMeterReadingGap}
							onChange={e => makeLocalChanges('defaultMeterReadingGap', e.target.value)}
							min='0'
							maxLength={50}
							invalid={invalidFuncs.readingGap()}
							style={inputStyle}
							placeholder="PT15M"
						/>
						<FormFeedback>
							<FormattedMessage id="error.bounds" values={{ min: 0, max: Infinity }} />
						</FormFeedback>
					</FormGroup>

					<FormGroup style={formGroupStyle}>
						<Label style={labelStyleNew}>
							{translate('default.meter.maximum.errors')}
						</Label>
						<Input
							type='number'
							value={localAdminPref.defaultMeterMaximumErrors}
							onChange={e => makeLocalChanges('defaultMeterMaximumErrors', e.target.value)}
							min='0'
							max={MAX_ERRORS}
							maxLength={50}
							invalid={invalidFuncs.meterErrors()}
							style={inputStyle}
						/>
						<FormFeedback>
							<FormattedMessage id="error.bounds" values={{ min: 0, max: MAX_ERRORS }} />
						</FormFeedback>
					</FormGroup>
				</section>

				{/* Site Settings */}
				<section>
					<h4 style={sectionHeaderStyle} className="admin-section-header">{translate('site.settings')}</h4>

					<FormGroup style={formGroupStyle}>
						<Label style={labelStyleNew}>
							{translate('site.title')}
						</Label>
						<Input
							type='text'
							placeholder={translate('name')}
							value={localAdminPref.displayTitle}
							onChange={e => makeLocalChanges('displayTitle', e.target.value)}
							maxLength={50}
							style={inputStyle}
						/>
					</FormGroup>

					<FormGroup style={formGroupStyle}>
						<Label style={labelStyleNew}>
							{translate('default.language')}
						</Label>
						<div className="d-flex align-items-center flex-wrap">
							<div className="d-flex align-items-center" style={{ marginRight: '20px' }}>
								<Input
									type='radio'
									name='languageTypes'
									id="langEnglish"
									value={LanguageTypes.en}
									onChange={e => makeLocalChanges('defaultLanguage', e.target.value)}
									checked={localAdminPref.defaultLanguage === LanguageTypes.en}
									style={{ marginRight: '8px', cursor: 'pointer' }}
								/>
								<Label htmlFor="langEnglish" style={{ margin: 0, cursor: 'pointer', fontWeight: 'normal' }}>
									English
								</Label>
							</div>
							<div className="d-flex align-items-center" style={{ marginRight: '20px' }}>
								<Input
									type='radio'
									name='languageTypes'
									id="langFrench"
									value={LanguageTypes.fr}
									onChange={e => makeLocalChanges('defaultLanguage', e.target.value)}
									checked={localAdminPref.defaultLanguage === LanguageTypes.fr}
									style={{ marginRight: '8px', cursor: 'pointer' }}
								/>
								<Label htmlFor="langFrench" style={{ margin: 0, cursor: 'pointer', fontWeight: 'normal' }}>
									Français
								</Label>
							</div>
							<div className="d-flex align-items-center">
								<Input
									type='radio'
									name='languageTypes'
									id="langSpan"
									value={LanguageTypes.es}
									onChange={e => makeLocalChanges('defaultLanguage', e.target.value)}
									checked={localAdminPref.defaultLanguage === LanguageTypes.es}
									style={{ marginRight: '8px', cursor: 'pointer' }}
								/>
								<Label htmlFor="langSpan" style={{ margin: 0, cursor: 'pointer', fontWeight: 'normal' }}>
									Español
								</Label>
							</div>
						</div>
					</FormGroup>

					<FormGroup style={formGroupStyle}>
						<Label style={labelStyleNew}>
							{translate('default.time.zone')}
						</Label>
						<div style={{ maxWidth: '400px' }}>
							<TimeZoneSelect
								current={localAdminPref.defaultTimezone}
								handleClick={e => makeLocalChanges('defaultTimezone', e)}
							/>
						</div>
					</FormGroup>

					<FormGroup style={formGroupStyle}>
						<Label style={labelStyleNew}>
							{translate('default.warning.file.size')}
						</Label>
						<Input
							type='number'
							value={localAdminPref.defaultWarningFileSize}
							onChange={e => makeLocalChanges('defaultWarningFileSize', e.target.value)}
							min='0'
							max={Number(localAdminPref.defaultFileSizeLimit)}
							maxLength={50}
							invalid={invalidFuncs.warningFileSize()}
							style={inputStyle}
						/>
						<FormFeedback>
							<FormattedMessage id="error.bounds" values={{ min: 0, max: Number(localAdminPref.defaultFileSizeLimit) }} />
						</FormFeedback>
					</FormGroup>

					<FormGroup style={formGroupStyle}>
						<Label style={labelStyleNew}>
							{translate('default.file.size.limit')}
						</Label>
						<Input
							type='number'
							value={localAdminPref.defaultFileSizeLimit}
							onChange={e => makeLocalChanges('defaultFileSizeLimit', e.target.value)}
							min={Number(localAdminPref.defaultWarningFileSize)}
							maxLength={50}
							invalid={invalidFuncs.fileSizeLimit()}
							style={inputStyle}
						/>
						<FormFeedback>
							<FormattedMessage id="error.bounds" values={{ min: Number(localAdminPref.defaultWarningFileSize), max: Infinity }} />
						</FormFeedback>
					</FormGroup>

					<FormGroup style={formGroupStyle}>
						<Label style={labelStyleNew}>
							<FormattedMessage id='default.help.url' />
						</Label>
						<Input
							type='text'
							value={localAdminPref.defaultHelpUrl}
							onChange={e => makeLocalChanges('defaultHelpUrl', e.target.value)}
							style={inputStyle}
						/>
					</FormGroup>
				</section>

				{/* Dashboard Settings */}
				<DashboardSettingsSection />
			</div>

			<div className='d-flex justify-content-end mt-4 mb-5'>
				<Button
					type='button'
					onClick={discardChanges}
					disabled={!hasChanges}
					style={{ marginRight: '20px' }}
					color='secondary'
				>
					{translate('discard.changes')}
				</Button>
				<Button
					type='submit'
					onClick={() =>
						submitPreferences(localAdminPref)
							.unwrap()
							.then(() => {
								showSuccessNotification(translate('updated.preferences'));
							})
							.catch(() => {
								showErrorNotification(translate('failed.to.submit.changes'));
							})
					}
					disabled={!hasChanges || Object.values(invalidFuncs).some(check => check())}
					color='primary'
				>
					{translate('submit')}
				</Button>
			</div>
		</div >
	);
}

const cardStyle: React.CSSProperties = {
	border: '1px solid var(--card-border, #dee2e6)',
	borderRadius: '8px',
	padding: '30px',
	boxShadow: 'var(--card-shadow, 0 2px 4px rgba(0,0,0,0.02))'
};

const sectionHeaderStyle: React.CSSProperties = {
	fontSize: '20px',
	fontWeight: '500',
	marginBottom: '20px',
	borderBottom: '1px solid var(--divider-color, #eee)',
	paddingBottom: '10px'
};

const labelStyle: React.CSSProperties = {
	fontSize: '14px',
	color: 'var(--text-label, #7f8c8d)',
	fontWeight: 'normal',
	marginBottom: '10px',
	display: 'block'
};

const labelStyleNew: React.CSSProperties = {
	fontSize: '14px',
	color: 'var(--text-value, #333)',
	fontWeight: '400',
	marginBottom: '6px'
};

const inputStyle: React.CSSProperties = {
	maxWidth: '400px',
	borderRadius: '6px',
	border: '1px solid #ced4da',
	padding: '8px 12px'
};

const rowStyle: React.CSSProperties = {
	marginBottom: '20px'
};

const formGroupStyle: React.CSSProperties = {
	marginBottom: '25px'
};

// ────────────────────────────────────────────────
// Dashboard Settings Sub-Component
// ────────────────────────────────────────────────

interface MeterOption {
	label: string;
	value: number;
	identifier: string;
}

const dashboardSelectStyles: StylesConfig<any, any> = {
	control: (base) => ({
		...base,
		maxWidth: '600px',
		borderRadius: '6px',
		border: '1px solid var(--card-border, #ced4da)',
		minHeight: '38px',
		fontSize: '14px',
		backgroundColor: 'var(--card-bg, #fff)'
	}),
	option: (base: any, state: any) => ({
		...base,
		fontSize: '13px',
		backgroundColor: state.isSelected ? 'var(--accent-color, #6366f1)' : state.isFocused ? 'rgba(59, 91, 254, 0.1)' : 'var(--card-bg, #fff)',
		color: state.isSelected ? '#ffffff' : 'var(--text-value, #1e293b)'
	}),
	singleValue: (base) => ({
		...base,
		color: 'var(--text-value, #333)'
	}),
	multiValue: (base) => ({
		...base,
		backgroundColor: 'var(--card-border, #e2e8f0)',
		borderRadius: '4px'
	}),
	multiValueLabel: (base) => ({
		...base,
		color: 'var(--text-value, #333)',
		fontWeight: 500,
		fontSize: '11px',
		whiteSpace: 'nowrap',
		overflow: 'hidden',
		textOverflow: 'ellipsis',
		maxWidth: '180px'
	}),
	multiValueRemove: (base) => ({
		...base,
		color: 'var(--text-value, #333)',
		'&:hover': {
			backgroundColor: 'var(--accent-color, #c7d2fe)',
			color: '#ffffff'
		}
	}),
	valueContainer: (base) => ({
		...base,
		maxHeight: '120px',
		overflowY: 'auto'
	}),
	menu: (base) => ({
		...base,
		backgroundColor: 'var(--card-bg, #fff)',
		border: '1px solid var(--card-border, #E5E7EB)'
	}),
	menuPortal: (base) => ({
		...base,
		zIndex: 9999
	})
};

function DashboardSettingsSection() {
	const allMeters = useAppSelector(selectAllMeters);
	const { settings, updateSettings } = useDashboardSettings();
	const [saved, setSaved] = React.useState(false);
	const [selectedDevices, setSelectedDevices] = React.useState<string[]>([]);

	// Logo upload state
	const [logoPreview, setLogoPreview] = React.useState<string | null>(null);
	const [logoSaving, setLogoSaving] = React.useState(false);
	const fileInputRef = React.useRef<HTMLInputElement>(null);

	// Fetch current logo on mount
	React.useEffect(() => {
		fetch('/api/dashboard/get-logo')
			.then(r => r.json())
			.then(data => {
				if (data.logoUrl) setLogoPreview(data.logoUrl);
			})
			.catch(() => { /* ignore */ });
	}, []);

	const handleLogoUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
		const file = e.target.files?.[0];
		if (!file) return;
		if (file.size > 2 * 1024 * 1024) {
			showErrorNotification('Logo file must be under 2 MB.');
			return;
		}
		const reader = new FileReader();
		reader.onload = () => {
			const dataUrl = reader.result as string;
			setLogoPreview(dataUrl);
		};
		reader.readAsDataURL(file);
	};

	const handleLogoSave = async () => {
		setLogoSaving(true);
		try {
			const res = await fetch('/api/dashboard/set-logo', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ logoUrl: logoPreview })
			});
			if (res.ok) {
				showSuccessNotification('Logo saved successfully. Reload the page to see the change in the sidebar.');
			} else {
				showErrorNotification('Failed to save logo.');
			}
		} catch {
			showErrorNotification('Error saving logo.');
		}
		setLogoSaving(false);
	};

	const handleLogoRemove = async () => {
		setLogoSaving(true);
		try {
			await fetch('/api/dashboard/set-logo', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ logoUrl: null })
			});
			setLogoPreview(null);
			if (fileInputRef.current) fileInputRef.current.value = '';
			showSuccessNotification('Logo removed. Reload the page to see the change.');
		} catch {
			showErrorNotification('Error removing logo.');
		}
		setLogoSaving(false);
	};

	// Extract device name from meter identifier (e.g., "EM1/kWh_Import" → "EM1")
	const getDevice = (identifier: string): string => {
		if (!identifier) return 'Other';
		const idx = identifier.indexOf('/');
		return idx > 0 ? identifier.substring(0, idx) : 'Other';
	};

	// Build meter options from all meters
	const meterOptions = React.useMemo<MeterOption[]>(() => {
		if (!allMeters) return [];
		return allMeters
			.filter(m => m.enabled)
			.map(m => ({
				label: m.name || m.identifier || `Meter #${m.id}`,
				value: m.id,
				identifier: m.identifier
			}))
			.sort((a, b) => a.label.localeCompare(b.label));
	}, [allMeters]);

	// Build device options
	interface DeviceOpt { label: string; value: string }
	const deviceOptions = React.useMemo<DeviceOpt[]>(() => {
		if (!allMeters) return [];
		const deviceSet = new Set<string>();
		allMeters.filter(m => m.enabled).forEach(m => {
			deviceSet.add(getDevice(m.identifier));
		});
		return Array.from(deviceSet)
			.sort((a, b) => a.localeCompare(b))
			.map(d => ({ label: d, value: d }));
	}, [allMeters]);

	// Current  selected values for dropdowns
	const meterStatusValues = React.useMemo(() =>
		meterOptions.filter(o => settings.meterStatusMeterIds.includes(o.value)),
		[meterOptions, settings.meterStatusMeterIds]
	);
	
	const deviceValues = React.useMemo(() =>
		deviceOptions.filter(o => selectedDevices.includes(o.value)),
		[deviceOptions, selectedDevices]
	);

	const reportMeterValue = React.useMemo(() =>
		meterOptions.find(o => o.value === settings.reportMeterId) || null,
		[meterOptions, settings.reportMeterId]
	);

	const onMeterStatusChange = (newValue: MultiValue<MeterOption>) => {
		updateSettings({ meterStatusMeterIds: newValue.map(v => v.value) });
		setSaved(false);
	};

	// When a device is selected, add all meters from that device
	const onDeviceChange = (newValue: MultiValue<DeviceOpt>) => {
		const newDevices = newValue ? newValue.map(v => v.value) : [];
		setSelectedDevices(newDevices);

		if (newDevices.length > 0 && allMeters) {
			// Get all meter IDs for the selected devices
			const deviceMeterIds = allMeters
				.filter(m => m.enabled && newDevices.includes(getDevice(m.identifier)))
				.map(m => m.id);
			// Merge with any existing individually selected meters
			const existingIds = new Set(settings.meterStatusMeterIds);
			deviceMeterIds.forEach(id => existingIds.add(id));
			updateSettings({ meterStatusMeterIds: Array.from(existingIds) });
		}
		setSaved(false);
	};

	const handleSaveDashboard = () => {
		setSaved(true);
		showSuccessNotification('Dashboard settings saved successfully.');
		setTimeout(() => setSaved(false), 2000);
	};

	return (
		<section style={{ marginBottom: '40px' }}>
			<h4 style={sectionHeaderStyle} className="admin-section-header">Dashboard Settings</h4>

			{/* Site Logo Upload */}
			<FormGroup style={formGroupStyle}>
				<Label style={labelStyleNew}>Site Logo (Sidebar)</Label>
				<p style={{ fontSize: '12px', color: '#9CA3AF', marginBottom: '8px', marginTop: 0 }}>
					Upload a logo to display at the top of the sidebar. Accepts PNG, JPG, or SVG (max 2 MB).
				</p>
				<div style={{ display: 'flex', alignItems: 'center', gap: '16px', flexWrap: 'wrap' }}>
					{logoPreview && (
						<div style={{
							width: '120px', height: '60px', borderRadius: '8px',
							backgroundColor: 'rgba(255,255,255,0.95)', padding: '6px 10px',
							display: 'flex', alignItems: 'center', justifyContent: 'center',
							border: '1px solid var(--card-border, #E5E7EB)'
						}}>
							<img src={logoPreview} alt="Logo preview" style={{ maxWidth: '100%', maxHeight: '100%', objectFit: 'contain' }} />
						</div>
					)}
					<div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
						<input
							ref={fileInputRef}
							type="file"
							accept="image/png,image/jpeg,image/svg+xml"
							onChange={handleLogoUpload}
							style={{
								fontSize: '13px',
								color: 'var(--text-value, #333)',
								padding: '6px',
								border: '1px solid var(--card-border, #E5E7EB)',
								borderRadius: '6px',
								backgroundColor: 'var(--card-bg, #fff)',
								cursor: 'pointer'
							}}
						/>
						<div style={{ display: 'flex', gap: '8px' }}>
							<Button
								color="primary"
								size="sm"
								disabled={!logoPreview || logoSaving}
								onClick={handleLogoSave}
							>
								{logoSaving ? 'Saving...' : 'Save Logo'}
							</Button>
							{logoPreview && (
								<Button
									color="danger"
									outline
									size="sm"
									disabled={logoSaving}
									onClick={handleLogoRemove}
								>
									Remove
								</Button>
							)}
						</div>
					</div>
				</div>
			</FormGroup>


			<FormGroup style={formGroupStyle}>
				<Label style={labelStyleNew}>Dashboard Page Default Setting - Graph Days</Label>
				<p style={{ fontSize: '12px', color: '#9CA3AF', marginBottom: '8px', marginTop: 0 }}>
					Set the default date range (in days) to display on the Energy Consumption graph.
				</p>
				<Input
					type='number'
					min={1}
					max={365}
					value={settings.dashboardGraphDays || 1}
					onChange={e => { updateSettings({ dashboardGraphDays: parseInt(e.target.value) || 1 }); setSaved(false); }}
					style={inputStyle}
				/>
			</FormGroup>

			<FormGroup style={formGroupStyle}>
				<Label style={labelStyleNew}>Dashboard Page — Monthly Energy Budget (₹ Limit)</Label>
				<p style={{ fontSize: '12px', color: '#9CA3AF', marginBottom: '8px', marginTop: 0 }}>
					Set the monthly energy budget limit in Rupees (₹). The gauge shows total monetary cost ((reading − start of month) × rate) as a percentage of this limit.
					Set to <strong>0</strong> to disable.
				</p>
				<Input
					type='number'
					min={0}
					step={100}
					value={settings.energyBudgetKwh ?? 0}
					onChange={e => { updateSettings({ energyBudgetKwh: parseFloat(e.target.value) || 0 }); setSaved(false); }}
					style={inputStyle}
					placeholder="e.g. 15000"
				/>
			</FormGroup>

			<FormGroup style={formGroupStyle}>
				<Label style={labelStyleNew}>
					Default Meter Status — Select by Device
				</Label>
				<p style={{ fontSize: '12px', color: '#9CA3AF', marginBottom: '8px', marginTop: 0 }}>
					Select a device to automatically add all its telemetry meters to the Meter Status widget.
				</p>
				<Select<DeviceOpt, true>
					isMulti
					placeholder="Select device(s) to add all their meters..."
					options={deviceOptions}
					value={deviceValues}
					onChange={onDeviceChange}
					closeMenuOnSelect={false}
					styles={dashboardSelectStyles as unknown as StylesConfig<DeviceOpt, true>}
					menuPortalTarget={document.body}
					menuPosition="fixed"
					isClearable
					hideSelectedOptions={true}
					noOptionsMessage={() => 'No devices found'}
				/>
			</FormGroup>

			<FormGroup style={formGroupStyle}>
				<Label style={labelStyleNew}>
					Default Meter Status — Individual Meters
				</Label>
				<p style={{ fontSize: '12px', color: '#9CA3AF', marginBottom: '8px', marginTop: 0 }}>
					Select individual meters for the Meter Status widget, or use the device selector above.
					If none are selected, all enabled meters will be shown.
				</p>
				<Select<MeterOption, true>
					isMulti
					placeholder="Select meters for the status widget..."
					options={meterOptions}
					value={meterStatusValues}
					onChange={onMeterStatusChange}
					closeMenuOnSelect={false}
					styles={dashboardSelectStyles}
					menuPortalTarget={document.body}
					menuPosition="fixed"
					isClearable
					hideSelectedOptions={true}
					noOptionsMessage={() => 'No meters found'}
				/>
			</FormGroup>

			<hr style={{ margin: '32px 0', borderColor: 'var(--divider-color, #e5e7eb)' }} />

			<div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '20px' }}>
				<h4 style={{ ...sectionHeaderStyle, margin: 0 }} className="admin-section-header">Report Settings</h4>
				<button
					onClick={async () => {
						try {
							const res = await fetch('/api/dashboard/test-automated-bill', { method: 'POST' });
							if (res.ok) {
								showSuccessNotification('Automated report triggered. Check your inbox!');
							} else {
								const err = await res.json();
								showErrorNotification(`Failed: ${err.error}`);
							}
						} catch {
							showErrorNotification('Network error triggering report.');
						}
					}}
					className="btn btn-sm btn-outline-primary"
					style={{ borderRadius: '6px', fontSize: '12px', fontWeight: 600, padding: '6px 12px' }}
				>
					📧 Send Test Report Now
				</button>
			</div>

			<FormGroup style={formGroupStyle}>
				<Label style={labelStyleNew}>Report Settings — Default Address</Label>
				<Input
					type='textarea'
					placeholder="Default bill address..."
					value={settings.defaultAddress}
					onChange={e => { updateSettings({ defaultAddress: e.target.value }); setSaved(false); }}
					style={inputStyle}
				/>
			</FormGroup>

			<FormGroup style={formGroupStyle}>
				<Label style={labelStyleNew}>Report Settings — Default Activity</Label>
				<Input
					type='text'
					placeholder="e.g. STONE CRUSHING UNITS"
					value={settings.defaultActivity}
					onChange={e => { updateSettings({ defaultActivity: e.target.value }); setSaved(false); }}
					style={inputStyle}
				/>
			</FormGroup>

			<FormGroup style={formGroupStyle}>
				<Label style={labelStyleNew}>Report Settings — Default Meter</Label>
				<Select<MeterOption, false>
					placeholder="Select default meter..."
					options={meterOptions}
					value={reportMeterValue}
					onChange={v => { updateSettings({ reportMeterId: v ? v.value : null }); setSaved(false); }}
					styles={dashboardSelectStyles as any}
					menuPortalTarget={document.body}
					menuPosition="fixed"
					isClearable
				/>
			</FormGroup>

			<div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(300px, 1fr))', gap: '20px' }}>
				<FormGroup style={formGroupStyle}>
					<Label style={labelStyleNew}>Report Delivery Frequency</Label>
					<p style={{ fontSize: '12px', color: '#9CA3AF', marginBottom: '8px', marginTop: 0 }}>
						When should the automated email be dispatched?
					</p>
					<div style={{ display: 'flex', gap: '8px' }}>
						<Input
							type="select"
							value={settings.reportSchedule || 'monthly_1st'}
							onChange={e => {
								updateSettings({ reportSchedule: e.target.value as any });
								setSaved(false);
							}}
							style={{ ...inputStyle, flex: 2 }}
						>
							<option value="monthly_1st">1st of Every Month</option>
							<option value="monthly_15th">15th of Every Month</option>
							<option value="weekly_mon">Every Monday</option>
							<option value="weekly_sun">Every Sunday</option>
							<option value="daily">Every Day</option>
							<option value="custom_date">Custom Specific Date</option>
						</Input>
						<Input
							type="time"
							value={settings.reportTimeOfDay || '00:00'}
							onChange={e => { updateSettings({ reportTimeOfDay: e.target.value }); setSaved(false); }}
							style={{ ...inputStyle, flex: 1, minWidth: '100px' }}
							title="Time of Day"
						/>
					</div>
					{settings.reportSchedule === 'custom_date' && (
						<Input
							type="date"
							value={settings.reportCustomScheduleDate || ''}
							onChange={e => { updateSettings({ reportCustomScheduleDate: e.target.value }); setSaved(false); }}
							style={{ ...inputStyle, marginTop: '8px' }}
						/>
					)}
				</FormGroup>

				<FormGroup style={formGroupStyle}>
					<Label style={labelStyleNew}>Report Date Range</Label>
					<p style={{ fontSize: '12px', color: '#9CA3AF', marginBottom: '8px', marginTop: 0 }}>
						What period of data should the report cover?
					</p>
					<Input
						type="select"
						value={settings.reportDateRange || 'previous_month'}
						onChange={e => {
							updateSettings({ reportDateRange: e.target.value as any });
							setSaved(false);
						}}
						style={inputStyle}
					>
						<option value="previous_month">Previous Calendar Month</option>
						<option value="last_30_days">Last 30 Days</option>
						<option value="last_7_days">Last 7 Days</option>
						<option value="yesterday">Yesterday (1 Day)</option>
						<option value="custom_range">Custom Specific Range</option>
					</Input>
					{settings.reportDateRange === 'custom_range' && (
						<div style={{ display: 'flex', gap: '8px', marginTop: '8px' }}>
							<Input
								type="date"
								value={settings.reportCustomStartDate || ''}
								onChange={e => { updateSettings({ reportCustomStartDate: e.target.value }); setSaved(false); }}
								style={inputStyle}
							/>
							<Input
								type="date"
								value={settings.reportCustomEndDate || ''}
								onChange={e => { updateSettings({ reportCustomEndDate: e.target.value }); setSaved(false); }}
								style={inputStyle}
							/>
						</div>
					)}
				</FormGroup>
			</div>

			<FormGroup style={formGroupStyle}>
				<Label style={labelStyleNew}>Report Recipients (Email)</Label>
				<p style={{ fontSize: '12px', color: '#9CA3AF', marginBottom: '8px', marginTop: 0 }}>
					Addresses where the automated report will be sent. Multiple emails can be separated by commas.
				</p>
				<Input
					type='text'
					placeholder="e.g. admin@example.com, ops@example.com"
					value={settings.reportRecipientEmail || ''}
					onChange={e => { updateSettings({ reportRecipientEmail: e.target.value }); setSaved(false); }}
					style={inputStyle}
				/>
			</FormGroup>



			<hr style={{ margin: '32px 0', borderColor: 'var(--divider-color, #e5e7eb)' }} />

			<h5 style={{ fontSize: '16px', fontWeight: '600', marginBottom: '16px', color: 'var(--text-value, #111827)' }}>Dashboard Display Config</h5>
			<p style={{ fontSize: '12px', color: 'var(--text-label, #6B7280)', marginBottom: '16px' }}>
				Configure the meters/devices that will be available in the dashboard filters card. If none are added, it will fallback to auto-detecting devices.
			</p>

			<div style={{ marginBottom: '24px', display: 'flex', flexDirection: 'column', gap: '16px' }}>
				{(settings.customDashboardDevices || []).map((device, index) => {
					// Filter meter options to only show telemetries for the selected device
					const deviceMeterOptions = device.name && device.name !== 'New Device'
						? meterOptions.filter(o => {
							const meterDevice = getDevice(o.identifier);
							return meterDevice === device.name;
						})
						: meterOptions;

					return (
					<div key={device.id || index} style={{ padding: '16px', border: '1px solid var(--card-border, #E5E7EB)', borderRadius: '8px', background: 'var(--card-bg, #F9FAFB)' }}>
						<div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '12px' }}>
							<strong style={{ color: 'var(--text-value, #333)' }}>Device: {device.name || 'Unnamed'}</strong>
							<Button size="sm" color="danger" outline onClick={() => {
								const newDevices = [...(settings.customDashboardDevices || [])];
								newDevices.splice(index, 1);
								updateSettings({ customDashboardDevices: newDevices });
								setSaved(false);
							}}>Remove</Button>
						</div>
						<div style={{ display: 'grid', gridTemplateColumns: '1fr', gap: '12px' }}>
							<div>
								<Label style={{ fontSize: '11px', color: 'var(--text-label, #6B7280)', marginBottom: '4px' }}>Select Device (from topic)</Label>
								<Select<DeviceOpt, false>
									placeholder="Select a device..."
									options={deviceOptions}
									value={deviceOptions.find(o => o.value === device.name) || null}
									onChange={v => {
										const newDevices = [...(settings.customDashboardDevices || [])];
										const newName = v ? v.value : '';
										// Auto-detect meters for the newly selected device
										const dm = (allMeters || []).filter(m => m.enabled && getDevice(m.identifier) === newName);
										const findM = (pats: RegExp[]): number | null => { for (const m of dm) { const id = (m.identifier || '').toLowerCase(); if (pats.some(p => p.test(id))) return m.id; } return null; };
										// kVAh first so its identifiers are excluded from kWh matching
										const autoKvah = newName ? findM([/kvah/i, /apparent.*energy/i]) : null;
										// kWh: avoid matching kvah meters - only match if identifier does NOT contain kvah
										const autoKwh = newName ? (dm.find(m => { const id = (m.identifier||'').toLowerCase(); return !id.includes('kvah') && (/kwh_import/i.test(id) || /kwh/i.test(id) || /energy_import/i.test(id)); })?.id ?? null) : null;
										// Demand: kW standalone (not kWh), or explicit demand/active_power
										const autoDemand = newName ? (dm.find(m => { const id = (m.identifier||'').toLowerCase(); return !id.includes('kwh') && !id.includes('kvah') && (/(?:[/_])kw(?:[/_]|$)/i.test(id) || /demand/i.test(id) || /active.*power/i.test(id)); })?.id ?? null) : null;
										const autoPf = newName ? findM([/(?:[/_])pf(?:[/_]|$)/i, /power.?factor/i]) : null;
										newDevices[index] = {
											...newDevices[index],
											name: newName,
											totalKwhMeterId: autoKwh,
											peakDemandMeterId: autoDemand,
											powerFactorMeterId: autoPf,
											energyMeterId: autoKwh,
											totalKvahMeterId: autoKvah,
											energyBudgetKwh: null,
											energyRate: null,
											energyConsumptionMeterIds: []
										};
										updateSettings({ customDashboardDevices: newDevices });
										setSaved(false);
									}}
									styles={dashboardSelectStyles as unknown as StylesConfig<DeviceOpt, false>}
									menuPortalTarget={document.body}
									menuPosition="fixed"
									isClearable
									noOptionsMessage={() => 'No devices found'}
								/>
							</div>
							<div>
								<Label style={{ fontSize: '11px', color: 'var(--text-label, #6B7280)', marginBottom: '4px' }}>Display Label (shown on dashboard)</Label>
								<Input type="text" bsSize="sm" placeholder="e.g. Main Panel, Floor 2 Meter" value={device.label || ''} onChange={e => {
									const newDevices = [...(settings.customDashboardDevices || [])];
									newDevices[index] = { ...newDevices[index], label: e.target.value };
									updateSettings({ customDashboardDevices: newDevices });
									setSaved(false);
								}} />
							</div>
							{/* Re-detect banner */}
							{device.name && (
								<div style={{ padding: '10px 12px', background: 'rgba(99,102,241,0.07)', borderRadius: '8px', border: '1px dashed #6366f1', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '12px', flexWrap: 'wrap' }}>
									<div>
										<p style={{ margin: 0, fontSize: '12px', fontWeight: 600, color: '#6366f1' }}>⚡ Meters auto-detected from identifier patterns</p>
										<p style={{ margin: '2px 0 0', fontSize: '11px', color: 'var(--text-label, #6B7280)' }}>kWh, kVAh, Demand, PF &amp; Energy meters are matched automatically. You can still override any below. Only <strong>Energy Consumption (graph)</strong>, <strong>Budget</strong> and <strong>Rate</strong> need manual input.</p>
									</div>
									<Button size="sm" color="primary" outline onClick={() => {
										const dm2 = (allMeters || []).filter(m => m.enabled && getDevice(m.identifier) === device.name);
										const findM2 = (pats: RegExp[]): number | null => { for (const m of dm2) { const id = (m.identifier || '').toLowerCase(); if (pats.some(p => p.test(id))) return m.id; } return null; };
										const nd = [...(settings.customDashboardDevices || [])];
										const aKvah = findM2([/kvah/i, /apparent.*energy/i]);
										const aKwh = dm2.find(m => { const id=(m.identifier||'').toLowerCase(); return !id.includes('kvah') && (/kwh_import/i.test(id)||/kwh/i.test(id)||/energy_import/i.test(id)); })?.id ?? null;
										const aDemand = dm2.find(m => { const id=(m.identifier||'').toLowerCase(); return !id.includes('kwh')&&!id.includes('kvah')&&(/(?:[/_])kw(?:[/_]|$)/i.test(id)||/demand/i.test(id)||/active.*power/i.test(id)); })?.id ?? null;
										const aPf = findM2([/(?:[/_])pf(?:[/_]|$)/i, /power.?factor/i]);
										nd[index] = { ...nd[index], totalKwhMeterId: aKwh ?? nd[index].totalKwhMeterId, totalKvahMeterId: aKvah ?? nd[index].totalKvahMeterId, peakDemandMeterId: aDemand ?? nd[index].peakDemandMeterId, powerFactorMeterId: aPf ?? nd[index].powerFactorMeterId, energyMeterId: aKwh ?? nd[index].energyMeterId };
										updateSettings({ customDashboardDevices: nd }); setSaved(false);
									}}>Re-detect</Button>
								</div>
							)}
							<div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(250px, 1fr))', gap: '12px' }}>
								<div>
									<Label style={{ fontSize: '11px', color: 'var(--text-label, #6B7280)', marginBottom: '4px' }}>Total kWh Usage Meter <span style={{ fontStyle: 'italic', color: '#9CA3AF' }}>(auto-detected)</span></Label>
									<Select<MeterOption, false>
										placeholder="Select meter..."
										options={deviceMeterOptions}
										value={meterOptions.find(o => o.value === device.totalKwhMeterId) || null}
										onChange={v => {
											const newDevices = [...(settings.customDashboardDevices || [])];
											newDevices[index] = { ...newDevices[index], totalKwhMeterId: v ? v.value : null };
											updateSettings({ customDashboardDevices: newDevices });
											setSaved(false);
										}}
										styles={dashboardSelectStyles as any}
										menuPortalTarget={document.body}
										menuPosition="fixed"
										isClearable
										noOptionsMessage={() => device.name ? `No meters for ${device.name}` : 'Select a device first'}
									/>
								</div>
								<div>
									<Label style={{ fontSize: '11px', color: 'var(--text-label, #6B7280)', marginBottom: '4px' }}>Peak Demand Meter <span style={{ fontStyle: 'italic', color: '#9CA3AF' }}>(auto-detected)</span></Label>
									<Select<MeterOption, false>
										placeholder="Select meter..."
										options={deviceMeterOptions}
										value={meterOptions.find(o => o.value === device.peakDemandMeterId) || null}
										onChange={v => {
											const newDevices = [...(settings.customDashboardDevices || [])];
											newDevices[index] = { ...newDevices[index], peakDemandMeterId: v ? v.value : null };
											updateSettings({ customDashboardDevices: newDevices });
											setSaved(false);
										}}
										styles={dashboardSelectStyles as any}
										menuPortalTarget={document.body}
										menuPosition="fixed"
										isClearable
										noOptionsMessage={() => device.name ? `No meters for ${device.name}` : 'Select a device first'}
									/>
								</div>
								<div>
									<Label style={{ fontSize: '11px', color: 'var(--text-label, #6B7280)', marginBottom: '4px' }}>Power Factor Meter <span style={{ fontStyle: 'italic', color: '#9CA3AF' }}>(auto-detected)</span></Label>
									<Select<MeterOption, false>
										placeholder="Select meter..."
										options={deviceMeterOptions}
										value={meterOptions.find(o => o.value === device.powerFactorMeterId) || null}
										onChange={v => {
											const newDevices = [...(settings.customDashboardDevices || [])];
											newDevices[index] = { ...newDevices[index], powerFactorMeterId: v ? v.value : null };
											updateSettings({ customDashboardDevices: newDevices });
											setSaved(false);
										}}
										styles={dashboardSelectStyles as any}
										menuPortalTarget={document.body}
										menuPosition="fixed"
										isClearable
										noOptionsMessage={() => device.name ? `No meters for ${device.name}` : 'Select a device first'}
									/>
								</div>
								<div>
									<Label style={{ fontSize: '11px', color: 'var(--text-label, #6B7280)', marginBottom: '4px' }}>Energy Meter <span style={{ fontStyle: 'italic', color: '#9CA3AF' }}>(auto-detected)</span></Label>
									<Select<MeterOption, false>
										placeholder="Select meter..."
										options={deviceMeterOptions}
										value={meterOptions.find(o => o.value === device.energyMeterId) || null}
										onChange={v => {
											const newDevices = [...(settings.customDashboardDevices || [])];
											newDevices[index] = { ...newDevices[index], energyMeterId: v ? v.value : null };
											updateSettings({ customDashboardDevices: newDevices });
											setSaved(false);
										}}
										styles={dashboardSelectStyles as any}
										menuPortalTarget={document.body}
										menuPosition="fixed"
										isClearable
										noOptionsMessage={() => device.name ? `No meters for ${device.name}` : 'Select a device first'}
									/>
								</div>
								<div>
									<Label style={{ fontSize: '11px', color: 'var(--text-label, #6B7280)', marginBottom: '4px' }}>Total Apparent Energy (kVAh) Meter <span style={{ fontStyle: 'italic', color: '#9CA3AF' }}>(auto-detected)</span></Label>
									<Select<MeterOption, false>
										placeholder="Select meter..."
										options={deviceMeterOptions}
										value={meterOptions.find(o => o.value === device.totalKvahMeterId) || null}
										onChange={v => {
											const newDevices = [...(settings.customDashboardDevices || [])];
											newDevices[index] = { ...newDevices[index], totalKvahMeterId: v ? v.value : null };
											updateSettings({ customDashboardDevices: newDevices });
											setSaved(false);
										}}
										styles={dashboardSelectStyles as any}
										menuPortalTarget={document.body}
										menuPosition="fixed"
										isClearable
										noOptionsMessage={() => device.name ? `No meters for ${device.name}` : 'Select a device first'}
									/>
								</div>
								<div>
									<Label style={{ fontSize: '11px', color: '#6366f1', fontWeight: 600, marginBottom: '4px' }}>Energy Consumption Meter (graph) <span style={{ fontStyle: 'italic', fontWeight: 400, color: '#9CA3AF' }}>— manual, fixed unit</span></Label>
									<Select<MeterOption, true>
										isMulti
										placeholder="Select meters..."
										options={deviceMeterOptions}
										value={meterOptions.filter(o => (device.energyConsumptionMeterIds || []).includes(o.value))}
										onChange={v => {
											const newDevices = [...(settings.customDashboardDevices || [])];
											newDevices[index] = { ...newDevices[index], energyConsumptionMeterIds: v ? v.map(opt => opt.value) : [] };
											updateSettings({ customDashboardDevices: newDevices });
											setSaved(false);
										}}
										styles={dashboardSelectStyles as any}
										menuPortalTarget={document.body}
										menuPosition="fixed"
										isClearable
										noOptionsMessage={() => device.name ? `No meters for ${device.name}` : 'Select a device first'}
									/>
								</div>
								<div>
									<Label style={{ fontSize: '11px', color: '#6366f1', fontWeight: 600, marginBottom: '4px' }}>Energy Budget Limit (₹) <span style={{ fontStyle: 'italic', fontWeight: 400, color: '#9CA3AF' }}>— manual</span></Label>
									<Input type="number" bsSize="sm" placeholder="e.g. 15000" value={device.energyBudgetKwh || ''} onChange={e => {
										const newDevices = [...(settings.customDashboardDevices || [])];
										newDevices[index] = { ...newDevices[index], energyBudgetKwh: parseFloat(e.target.value) || null };
										updateSettings({ customDashboardDevices: newDevices });
										setSaved(false);
									}} />
								</div>
								<div>
									<Label style={{ fontSize: '11px', color: '#6366f1', fontWeight: 600, marginBottom: '4px' }}>Energy Rate (₹/unit) <span style={{ fontStyle: 'italic', fontWeight: 400, color: '#9CA3AF' }}>— manual</span></Label>
									<Input type="number" step="0.01" bsSize="sm" placeholder="e.g. 7.76" value={device.energyRate || ''} onChange={e => {
										const newDevices = [...(settings.customDashboardDevices || [])];
										newDevices[index] = { ...newDevices[index], energyRate: parseFloat(e.target.value) || null };
										updateSettings({ customDashboardDevices: newDevices });
										setSaved(false);
									}} />
								</div>
							</div>
						</div>
					</div>
					);
				})}

				<Button color="secondary" outline size="sm" style={{ alignSelf: 'flex-start' }} onClick={() => {
					updateSettings({
						customDashboardDevices: [...(settings.customDashboardDevices || []), {
							id: Date.now().toString(),
							name: '',
							totalKwhMeterId: null,
							peakDemandMeterId: null,
							powerFactorMeterId: null,
							energyMeterId: null,
							totalKvahMeterId: null,
							energyBudgetKwh: null,
							energyRate: null,
							energyConsumptionMeterIds: []
						}]
					});
					setSaved(false);
				}}>
					+ Add Custom Meter/Device
				</Button>
			</div>

			<hr style={{ margin: '32px 0', borderColor: 'var(--divider-color, #e5e7eb)' }} />
			
			<h5 style={{ fontSize: '16px', fontWeight: '600', marginBottom: '16px', color: 'var(--text-value, #111827)' }}>Tariff Rate Configuration History</h5>
			<p style={{ fontSize: '12px', color: 'var(--text-label, #6B7280)', marginBottom: '16px' }}>
				Configure the tariff rates used for billing calculations. Add a new configuration with an effective date for it to apply to reports generated from that date onwards. By default, older configurations apply to dates before the new effective date.
			</p>

			<div style={{ marginBottom: '24px', display: 'flex', flexDirection: 'column', gap: '16px' }}>
				{(settings.rateHistory || []).map((rate, index) => (
					<div key={index} style={{ padding: '16px', border: '1px solid var(--card-border, #E5E7EB)', borderRadius: '8px', background: 'var(--card-bg, #F9FAFB)' }}>
						<div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '12px' }}>
							<strong style={{ color: 'var(--text-value, #333)' }}>Effective from: {rate.effectiveDate}</strong>
							<Button size="sm" color="danger" outline onClick={() => {
								const newHistory = [...(settings.rateHistory || [])];
								newHistory.splice(index, 1);
								updateSettings({ rateHistory: newHistory });
								setSaved(false);
							}}>Remove</Button>
						</div>
						<div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(180px, 1fr))', gap: '12px' }}>
							<div>
								<Label style={{ fontSize: '11px', color: 'var(--text-label, #6B7280)', marginBottom: '4px' }}>Tariff Category</Label>
								<Input type="text" bsSize="sm" value={rate.tariffCategory} onChange={e => {
									const newHistory = [...(settings.rateHistory || [])];
									newHistory[index] = { ...newHistory[index], tariffCategory: e.target.value };
									updateSettings({ rateHistory: newHistory });
									setSaved(false);
								}} />
							</div>
							<div>
								<Label style={{ fontSize: '11px', color: 'var(--text-label, #6B7280)', marginBottom: '4px' }}>Energy Rate (₹/unit)</Label>
								<Input type="number" step="0.01" bsSize="sm" value={rate.energyRate} onChange={e => {
									const newHistory = [...(settings.rateHistory || [])];
									newHistory[index] = { ...newHistory[index], energyRate: parseFloat(e.target.value) || 0 };
									updateSettings({ rateHistory: newHistory });
									setSaved(false);
								}} />
							</div>
							<div>
								<Label style={{ fontSize: '11px', color: 'var(--text-label, #6B7280)', marginBottom: '4px' }}>Demand Charge (₹/kVA)</Label>
								<Input type="number" step="0.01" bsSize="sm" value={rate.demandChargeRate} onChange={e => {
									const newHistory = [...(settings.rateHistory || [])];
									newHistory[index] = { ...newHistory[index], demandChargeRate: parseFloat(e.target.value) || 0 };
									updateSettings({ rateHistory: newHistory });
									setSaved(false);
								}} />
							</div>
							<div>
								<Label style={{ fontSize: '11px', color: 'var(--text-label, #6B7280)', marginBottom: '4px' }}>Wheeling Rate (₹/unit)</Label>
								<Input type="number" step="0.01" bsSize="sm" value={rate.wheelingRate} onChange={e => {
									const newHistory = [...(settings.rateHistory || [])];
									newHistory[index] = { ...newHistory[index], wheelingRate: parseFloat(e.target.value) || 0 };
									updateSettings({ rateHistory: newHistory });
									setSaved(false);
								}} />
							</div>
							<div>
								<Label style={{ fontSize: '11px', color: 'var(--text-label, #6B7280)', marginBottom: '4px' }}>FAC Rate (₹/unit)</Label>
								<Input type="number" step="0.01" bsSize="sm" value={rate.facRate} onChange={e => {
									const newHistory = [...(settings.rateHistory || [])];
									newHistory[index] = { ...newHistory[index], facRate: parseFloat(e.target.value) || 0 };
									updateSettings({ rateHistory: newHistory });
									setSaved(false);
								}} />
							</div>
							<div>
								<Label style={{ fontSize: '11px', color: 'var(--text-label, #6B7280)', marginBottom: '4px' }}>Electricity Duty (%)</Label>
								<Input type="number" step="0.01" bsSize="sm" value={rate.electricityDuty} onChange={e => {
									const newHistory = [...(settings.rateHistory || [])];
									newHistory[index] = { ...newHistory[index], electricityDuty: parseFloat(e.target.value) || 0 };
									updateSettings({ rateHistory: newHistory });
									setSaved(false);
								}} />
							</div>
							<div>
								<Label style={{ fontSize: '11px', color: 'var(--text-label, #6B7280)', marginBottom: '4px' }}>Tax on Sale (₹/unit)</Label>
								<Input type="number" step="0.01" bsSize="sm" value={rate.taxOnSale} onChange={e => {
									const newHistory = [...(settings.rateHistory || [])];
									newHistory[index] = { ...newHistory[index], taxOnSale: parseFloat(e.target.value) || 0 };
									updateSettings({ rateHistory: newHistory });
									setSaved(false);
								}} />
							</div>
							<div>
								<Label style={{ fontSize: '11px', color: 'var(--text-label, #6B7280)', marginBottom: '4px' }}>Contract Demand (kVA)</Label>
								<Input type="number" step="0.01" bsSize="sm" value={rate.contractDemand} onChange={e => {
									const newHistory = [...(settings.rateHistory || [])];
									newHistory[index] = { ...newHistory[index], contractDemand: parseFloat(e.target.value) || 0 };
									updateSettings({ rateHistory: newHistory });
									setSaved(false);
								}} />
							</div>
							<div>
								<Label style={{ fontSize: '11px', color: 'var(--text-label, #6B7280)', marginBottom: '4px' }}>Billed Demand (kVA)</Label>
								<Input type="number" step="0.01" bsSize="sm" value={rate.billedDemand ?? 8} onChange={e => {
									const newHistory = [...(settings.rateHistory || [])];
									newHistory[index] = { ...newHistory[index], billedDemand: parseFloat(e.target.value) || 0 };
									updateSettings({ rateHistory: newHistory });
									setSaved(false);
								}} />
							</div>
							<div>
								<Label style={{ fontSize: '11px', color: 'var(--text-label, #6B7280)', marginBottom: '4px' }}>Effective Date</Label>
								<Input type="date" bsSize="sm" value={rate.effectiveDate} onChange={e => {
									const newHistory = [...(settings.rateHistory || [])];
									newHistory[index] = { ...newHistory[index], effectiveDate: e.target.value };
									updateSettings({ rateHistory: newHistory });
									setSaved(false);
								}} />
							</div>
						</div>
						<div style={{ marginTop: '16px', borderTop: '1px solid #E5E7EB', paddingTop: '12px' }}>
							<Label style={{ fontSize: '12px', fontWeight: 600, color: 'var(--text-value, #111827)', marginBottom: '8px', display: 'block' }}>TOD Slot Rates (Offset ₹/kWh)</Label>
							<div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(150px, 1fr))', gap: '8px' }}>
								{([
									{ key: 'slot_2206', label: '22:00–06:00 (Night)' },
									{ key: 'slot_0609', label: '06:00–09:00 (Morning)' },
									{ key: 'slot_0912', label: '09:00–12:00 (Morning Peak)' },
									{ key: 'slot_1218', label: '12:00–18:00 (Afternoon)' },
									{ key: 'slot_1822', label: '18:00–22:00 (Evening Peak)' },
								] as { key: keyof import('../../hooks/useDashboardSettings').TodRates; label: string }[]).map(slot => (
									<div key={slot.key}>
										<Label style={{ fontSize: '10px', color: 'var(--text-label, #6B7280)', marginBottom: '2px' }}>{slot.label}</Label>
										<div style={{ display: 'flex', alignItems: 'center', gap: '4px' }}>
											<span style={{ fontSize: '11px', color: 'var(--text-label, #6B7280)' }}>₹</span>
											<Input
												type="number" step="0.01" bsSize="sm"
												value={(rate.todRates ?? {})[slot.key] ?? 0.00}
												onChange={e => {
													const newHistory = [...(settings.rateHistory || [])];
													newHistory[index] = { 
														...newHistory[index], 
														todRates: { ...(newHistory[index].todRates || { slot_2206: 0, slot_0609: 0, slot_0912: 0, slot_1218: 0, slot_1822: 0 }), [slot.key]: parseFloat(e.target.value) || 0 } 
													};
													updateSettings({ rateHistory: newHistory });
													setSaved(false);
												}}
											/>
										</div>
									</div>
								))}
							</div>
						</div>
					</div>
				))}

				<Button color="secondary" outline size="sm" style={{ alignSelf: 'flex-start' }} onClick={() => {
					const prev = (settings.rateHistory && settings.rateHistory.length > 0) ? settings.rateHistory[settings.rateHistory.length - 1] : {
						effectiveDate: new Date().toISOString().split('T')[0],
						energyRate: 7.76, demandChargeRate: 400, wheelingRate: 1.39, facRate: 0.30, electricityDuty: 7.5, taxOnSale: 0.29, contractDemand: 100, tariffCategory: 'Industrial (LT-V B II)', billedDemand: 8,
						todRates: { slot_2206: 0, slot_0609: 0, slot_0912: -1.94, slot_1218: 0, slot_1822: -1.94 }
					};
					updateSettings({
						rateHistory: [...(settings.rateHistory || []), {
							...prev,
							effectiveDate: new Date().toISOString().split('T')[0]
						}]
					});
					setSaved(false);
				}}>
					+ Add Rate Configuration
				</Button>
			</div>

			<hr style={{ margin: '32px 0', borderColor: 'var(--divider-color, #e5e7eb)' }} />
			
			<h5 style={{ fontSize: '16px', fontWeight: '600', marginBottom: '16px', color: 'var(--text-value, #111827)' }}>Geotag Map Markers</h5>
			<p style={{ fontSize: '12px', color: 'var(--text-label, #6B7280)', marginBottom: '16px' }}>
				Configure the static locations and labels for the devices on the Geotag map.
			</p>
			<div style={{ marginBottom: '24px', display: 'flex', flexDirection: 'column', gap: '16px' }}>
				{(settings.geotags || []).map((geotag, index) => (
					<div key={index} style={{ padding: '16px', border: '1px solid var(--card-border, #E5E7EB)', borderRadius: '8px', background: 'var(--card-bg, #F9FAFB)' }}>
						<div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '12px' }}>
							<strong style={{ color: 'var(--text-value, #333)' }}>Marker #{index + 1}</strong>
							<Button size="sm" color="danger" outline onClick={() => {
								const newTags = [...(settings.geotags || [])];
								newTags.splice(index, 1);
								updateSettings({ geotags: newTags });
								setSaved(false);
							}}>Remove</Button>
						</div>
						<div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(180px, 1fr))', gap: '12px' }}>
							<div>
								<Label style={{ fontSize: '11px', color: 'var(--text-label, #6B7280)', marginBottom: '4px' }}>Device / Label</Label>
								<Input type="text" bsSize="sm" value={geotag.label} onChange={e => {
									const newTags = [...(settings.geotags || [])];
									newTags[index] = { ...newTags[index], label: e.target.value };
									updateSettings({ geotags: newTags });
									setSaved(false);
								}} />
							</div>
							<div>
								<Label style={{ fontSize: '11px', color: 'var(--text-label, #6B7280)', marginBottom: '4px' }}>Latitude</Label>
								<Input type="number" step="0.000001" bsSize="sm" value={geotag.lat} onChange={e => {
									const newTags = [...(settings.geotags || [])];
									newTags[index] = { ...newTags[index], lat: parseFloat(e.target.value) || 0 };
									updateSettings({ geotags: newTags });
									setSaved(false);
								}} />
							</div>
							<div>
								<Label style={{ fontSize: '11px', color: 'var(--text-label, #6B7280)', marginBottom: '4px' }}>Longitude</Label>
								<Input type="number" step="0.000001" bsSize="sm" value={geotag.lng} onChange={e => {
									const newTags = [...(settings.geotags || [])];
									newTags[index] = { ...newTags[index], lng: parseFloat(e.target.value) || 0 };
									updateSettings({ geotags: newTags });
									setSaved(false);
								}} />
							</div>
						</div>
					</div>
				))}

				<Button color="secondary" outline size="sm" style={{ alignSelf: 'flex-start' }} onClick={() => {
					updateSettings({
						geotags: [...(settings.geotags || []), {
							id: Date.now().toString(),
							label: 'New Device',
							lat: 19.0760,
							lng: 72.8777
						}]
					});
					setSaved(false);
				}}>
					+ Add Geotag Marker
				</Button>
			</div>

			<Button
				color={saved ? 'success' : 'primary'}
				onClick={handleSaveDashboard}
				style={{ marginTop: '8px' }}
			>
				{saved ? '✓ Saved' : 'Save Dashboard Settings'}
			</Button>
		</section>
	);
}

