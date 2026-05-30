/* This Source Code Form is subject to the terms of the Mozilla Public
* License, v. 2.0. If a copy of the MPL was not distributed with this
* file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import * as React from 'react';
import { FormattedMessage } from 'react-intl';
import TooltipHelpComponent from '../TooltipHelpComponent';
import { useAppSelector } from '../../redux/reduxHooks';
import { selectIsAdmin } from '../../redux/slices/currentUserSlice';
import { selectVisibleMeterAndGroupData } from '../../redux/selectors/adminSelectors';
import '../../styles/card-page.css';
import TooltipMarkerComponent from '../TooltipMarkerComponent';
import MeterViewComponent from './MeterViewComponent';
import { authApi, authPollInterval } from '../../redux/api/authApi';
import { titleStyle, tooltipBaseStyle } from '../../styles/modalStyle';
import Select, { MultiValue } from 'react-select';
import { Input, Button, Spinner, Badge, Label } from 'reactstrap';
import { getDeviceFromIdentifier } from '../../utils/meterUtils';
import { selectAllUnits, unitsApi } from '../../redux/api/unitsApi';
import { metersApi } from '../../redux/api/metersApi';
import TimeZoneSelect from '../TimeZoneSelect';
import { showSuccessNotification, showErrorNotification } from '../../utils/notifications';

/**
 * Defines the meters page card view
 * @returns Meters page element
 */
export default function MetersDetailComponent() {

	// Check for admin status
	const isAdmin = useAppSelector(selectIsAdmin);
	// page may contain admin info so verify admin status while admin is authenticated.
	authApi.useTokenPollQuery(undefined, { skip: !isAdmin, pollingInterval: authPollInterval });
	// We only want displayable meters if non-admins because they still have
	// non-displayable in state.
	const { visibleMeters } = useAppSelector(selectVisibleMeterAndGroupData);

	// Fetch units details to populate in the bulk select
	unitsApi.useGetUnitsDetailsQuery();
	const allUnits = useAppSelector(selectAllUnits);
	const allUnitsList = allUnits || [];

	const [editMeter] = metersApi.useEditMeterMutation();

	const [selectedDevices, setSelectedDevices] = React.useState<string[]>([]);
	const [searchTerm, setSearchTerm] = React.useState('');
	const [isBulkMode, setIsBulkMode] = React.useState(false);
	const [selectedMeterIds, setSelectedMeterIds] = React.useState<Set<number>>(new Set());
	const [selectedParameter, setSelectedParameter] = React.useState<string>('unitId');
	const [bulkValue, setBulkValue] = React.useState<any>('');
	const [applying, setApplying] = React.useState(false);

	const allMeters = Object.values(visibleMeters);

	const deviceOptions = React.useMemo(() => {
		const deviceSet = new Set<string>();
		allMeters.forEach(meter => {
			const device = getDeviceFromIdentifier(meter.identifier, meter.name);
			deviceSet.add(device);
		});
		return Array.from(deviceSet)
			.sort((a, b) => a.localeCompare(b))
			.map(device => ({ label: device, value: device }));
	}, [allMeters]);

	const filteredMeters = React.useMemo(() => {
		let result = allMeters;
		if (selectedDevices.length > 0) {
			result = result.filter(meter => {
				const device = getDeviceFromIdentifier(meter.identifier, meter.name);
				return selectedDevices.includes(device);
			});
		}
		if (searchTerm.trim() !== '') {
			const term = searchTerm.toLowerCase();
			result = result.filter(meter =>
				(meter.name || '').toLowerCase().includes(term) ||
				(meter.identifier || '').toLowerCase().includes(term)
			);
		}
		return result;
	}, [allMeters, selectedDevices, searchTerm]);

	const onDeviceChange = (newValue: MultiValue<{label: string; value: string}>) => {
		setSelectedDevices(newValue ? newValue.map(v => v.value) : []);
	};

	const toggleBulkMode = () => {
		setIsBulkMode(!isBulkMode);
		setSelectedMeterIds(new Set());
		setBulkValue('');
	};

	const handleToggleSelect = (id: number) => {
		setSelectedMeterIds(prev => {
			const next = new Set(prev);
			if (next.has(id)) {
				next.delete(id);
			} else {
				next.add(id);
			}
			return next;
		});
	};

	const handleSelectAll = () => {
		setSelectedMeterIds(new Set(filteredMeters.map(m => m.id)));
	};

	const handleDeselectAll = () => {
		setSelectedMeterIds(new Set());
	};

	const handleApplyBulkChanges = async () => {
		if (selectedMeterIds.size === 0) {
			showErrorNotification('Please select at least one meter.');
			return;
		}
		if (bulkValue === undefined || bulkValue === null || bulkValue === '') {
			showErrorNotification('Please select or enter a valid value to apply.');
			return;
		}

		setApplying(true);
		let successCount = 0;
		let failCount = 0;

		try {
			for (const id of selectedMeterIds) {
				const currentMeter = visibleMeters[id];
				if (!currentMeter) continue;

				// Clone and merge the change
				const updatedMeter = {
					...currentMeter,
					[selectedParameter]: selectedParameter === 'unitId' || selectedParameter === 'defaultGraphicUnit'
						? Number(bulkValue)
						: selectedParameter === 'displayable' || selectedParameter === 'enabled'
						? JSON.parse(bulkValue)
						: bulkValue
				};

				// If changing unitId, also align graphic unit to prevent incompatibilities
				if (selectedParameter === 'unitId' && Number(bulkValue) === -99) {
					updatedMeter.defaultGraphicUnit = -99;
				}

				try {
					await editMeter({
						meterData: updatedMeter,
						shouldRefreshViews: selectedParameter === 'unitId' || selectedParameter === 'defaultGraphicUnit'
					}).unwrap();
					successCount++;
				} catch (err) {
					console.error(`Failed to bulk edit meter ID ${id}:`, err);
					failCount++;
				}
			}

			if (successCount > 0) {
				showSuccessNotification(`Successfully updated ${successCount} meter(s).`);
			}
			if (failCount > 0) {
				showErrorNotification(`Failed to update ${failCount} meter(s).`);
			}
		} catch (err) {
			console.error('Bulk edit process error:', err);
			showErrorNotification('An error occurred during bulk edit.');
		} finally {
			setApplying(false);
			setIsBulkMode(false);
			setSelectedMeterIds(new Set());
			setBulkValue('');
		}
	};

	return (
		<div className='flexGrowOne'>
			<TooltipHelpComponent page='meters' />

			<div className='container-fluid'>
				{!isBulkMode && isAdmin && (
					<div style={{ display: 'flex', justifyContent: 'flex-end', marginBottom: '20px' }}>
						<Button
							color="primary"
							outline
							onClick={toggleBulkMode}
							style={{ borderRadius: '6px', fontWeight: 600, fontSize: '13px', display: 'flex', alignItems: 'center', gap: '6px' }}
						>
							🛠️ Bulk Edit Parameters
						</Button>
					</div>
				)}

				{/* Bulk Edit Controls Bar */}
				{isBulkMode && (
					<div
						style={{
							padding: '16px 20px',
							backgroundColor: 'var(--card-bg, #1e293b)',
							border: '1px solid #6366f1',
							borderRadius: '8px',
							marginBottom: '20px',
							boxShadow: '0 4px 15px rgba(99, 102, 241, 0.15)',
							display: 'flex',
							flexDirection: 'column',
							gap: '12px',
							fontFamily: 'Inter, sans-serif'
						}}
					>
						<div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '10px' }}>
							<div>
								<span style={{ fontSize: '15px', fontWeight: 600, color: 'var(--text-value, #fff)' }}>
									🛠️ Batch Edit Mode — Selected: <Badge color="primary" pill style={{ fontSize: '12px', marginLeft: '4px' }}>{selectedMeterIds.size}</Badge> meters
								</span>
								<p style={{ margin: '4px 0 0 0', fontSize: '12px', color: '#9CA3AF' }}>
									Select multiple telemetry cards below, choose a parameter, input a new value, and click Apply.
								</p>
							</div>
							<div style={{ display: 'flex', gap: '8px' }}>
								<Button size="sm" color="outline-primary" onClick={handleSelectAll}>Select All</Button>
								<Button size="sm" color="outline-secondary" onClick={handleDeselectAll}>Deselect All</Button>
							</div>
						</div>
						
						<hr style={{ margin: '8px 0', borderColor: 'rgba(255,255,255,0.1)' }} />
						
						<div style={{ display: 'flex', alignItems: 'center', gap: '12px', flexWrap: 'wrap' }}>
							<div>
								<Label style={{ fontSize: '11px', color: '#9CA3AF', margin: '0 0 4px 0', display: 'block' }}>Parameter to Edit</Label>
								<Input
									type="select"
									value={selectedParameter}
									onChange={e => { setSelectedParameter(e.target.value); setBulkValue(''); }}
									style={{ borderRadius: '6px', fontSize: '13px', width: '200px', height: '36px' }}
								>
									<option value="unitId">Meter Unit</option>
									<option value="defaultGraphicUnit">Default Graphic Unit</option>
									<option value="timeZone">Timezone</option>
									<option value="readingFrequency">Reading Frequency</option>
									<option value="displayable">Displayable</option>
									<option value="enabled">Enabled</option>
								</Input>
							</div>
							
							<div style={{ flex: '1', minWidth: '220px' }}>
								<Label style={{ fontSize: '11px', color: '#9CA3AF', margin: '0 0 4px 0', display: 'block' }}>New Value</Label>
								{(selectedParameter === 'unitId' || selectedParameter === 'defaultGraphicUnit') && (
									<Input
										type="select"
										value={bulkValue}
										onChange={e => setBulkValue(e.target.value)}
										style={{ borderRadius: '6px', fontSize: '13px', height: '36px' }}
									>
										<option value="">Select unit...</option>
										<option value="-99">no unit</option>
										{allUnitsList.map(unit => (
											<option value={unit.id} key={unit.id}>{unit.identifier || unit.name}</option>
										))}
									</Input>
								)}
								{selectedParameter === 'timeZone' && (
									<div style={{ height: '36px', minWidth: '250px' }}>
										<TimeZoneSelect
											current={bulkValue}
											handleClick={val => setBulkValue(val)}
										/>
									</div>
								)}
								{selectedParameter === 'readingFrequency' && (
									<Input
										type="text"
										placeholder="e.g. 00:15:00"
										value={bulkValue}
										onChange={e => setBulkValue(e.target.value)}
										style={{ borderRadius: '6px', fontSize: '13px', height: '36px' }}
									/>
								)}
								{(selectedParameter === 'displayable' || selectedParameter === 'enabled') && (
									<Input
										type="select"
										value={bulkValue}
										onChange={e => setBulkValue(e.target.value)}
										style={{ borderRadius: '6px', fontSize: '13px', height: '36px' }}
									>
										<option value="">Select option...</option>
										<option value="true">Yes</option>
										<option value="false">No</option>
									</Input>
								)}
							</div>
							
							<div style={{ display: 'flex', gap: '10px', alignSelf: 'flex-end', height: '36px', marginTop: '15px' }}>
								<Button
									color="primary"
									size="sm"
									disabled={applying || selectedMeterIds.size === 0 || bulkValue === ''}
									onClick={handleApplyBulkChanges}
									style={{ fontWeight: 600, padding: '0 16px' }}
								>
									{applying ? <Spinner size="sm" /> : 'Apply to Selected'}
								</Button>
								<Button
									color="secondary"
									outline
									size="sm"
									onClick={toggleBulkMode}
									disabled={applying}
									style={{ padding: '0 12px' }}
								>
									Cancel
								</Button>
							</div>
						</div>
					</div>
				)}

				{!isBulkMode && (
					<div style={{ marginBottom: '20px', display: 'flex', gap: '16px', flexWrap: 'wrap', alignItems: 'center' }}>
						<div style={{ minWidth: '300px', flex: '1' }}>
							<Select
								isMulti
								placeholder="Filter by Device(s)..."
								options={deviceOptions}
								value={deviceOptions.filter(opt => selectedDevices.includes(opt.value))}
								onChange={onDeviceChange}
								closeMenuOnSelect={false}
								classNamePrefix="react-select"
								isClearable
								noOptionsMessage={() => 'No devices found'}
							/>
						</div>
						<div style={{ minWidth: '300px', flex: '1' }}>
							<Input
								type="text"
								placeholder="Search telemetry by name or identifier..."
								value={searchTerm}
								onChange={e => setSearchTerm(e.target.value)}
								style={{
									borderRadius: '6px',
									border: '1px solid var(--card-border, #ccc)',
									height: '38px',
									fontSize: '14px',
									padding: '6px 12px',
									backgroundColor: 'var(--card-bg, #fff)',
									color: 'var(--text-value, #333)'
								}}
							/>
						</div>
					</div>
				)}
				{
					<div className="card-container">
						{/* Create a MeterViewComponent for each MeterData in Meters State */}
						{filteredMeters
							.map(MeterData => (
								<MeterViewComponent
									key={`${MeterData.id}:${MeterData.identifier}`}
									meter={MeterData}
									isBulkMode={isBulkMode}
									isSelected={selectedMeterIds.has(MeterData.id)}
									onToggleSelect={handleToggleSelect}
								/>
							))}
					</div>
				}
			</div>
		</div >
	);
}

// Switch help depending if admin or not.
const getToolTipMessage = (isAdmin: boolean) => isAdmin ? 'help.admin.meterview' : 'help.meters.meterview';
