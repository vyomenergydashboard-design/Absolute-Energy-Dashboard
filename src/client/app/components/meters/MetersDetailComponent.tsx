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
import { getDeviceFromIdentifier } from '../../utils/meterUtils';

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

	const [selectedDevices, setSelectedDevices] = React.useState<string[]>([]);
	const allMeters = Object.values(visibleMeters);

	const deviceOptions = React.useMemo(() => {
		const deviceSet = new Set<string>();
		allMeters.forEach(meter => {
			const device = getDeviceFromIdentifier(meter.identifier);
			deviceSet.add(device);
		});
		return Array.from(deviceSet)
			.sort((a, b) => a.localeCompare(b))
			.map(device => ({ label: device, value: device }));
	}, [allMeters]);

	const filteredMeters = React.useMemo(() => {
		if (selectedDevices.length === 0) return allMeters;
		return allMeters.filter(meter => {
			const device = getDeviceFromIdentifier(meter.identifier);
			return selectedDevices.includes(device);
		});
	}, [allMeters, selectedDevices]);

	const onDeviceChange = (newValue: MultiValue<{label: string; value: string}>) => {
		setSelectedDevices(newValue ? newValue.map(v => v.value) : []);
	};

	return (
		<div className='flexGrowOne'>
			<TooltipHelpComponent page='meters' />

			<div className='container-fluid'>
				<div style={{ marginBottom: '20px', maxWidth: '400px' }}>
					<Select
						isMulti
						placeholder="Select Device(s)..."
						options={deviceOptions}
						value={deviceOptions.filter(opt => selectedDevices.includes(opt.value))}
						onChange={onDeviceChange}
						closeMenuOnSelect={false}
						classNamePrefix="react-select"
						isClearable
						noOptionsMessage={() => 'No devices found'}
					/>
				</div>
				{
					<div className="card-container">
						{/* Create a MeterViewComponent for each MeterData in Meters State */}
						{filteredMeters
							.map(MeterData => (
								<MeterViewComponent
									key={`${MeterData.id}:${MeterData.identifier}`}
									meter={MeterData}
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
