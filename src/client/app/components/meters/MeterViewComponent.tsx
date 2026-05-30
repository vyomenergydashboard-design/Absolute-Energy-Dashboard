/* This Source Code Form is subject to the terms of the Mozilla Public
	* License, v. 2.0. If a copy of the MPL was not distributed with this
	* file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import * as React from 'react';
import { useState } from 'react';
import { FormattedMessage } from 'react-intl';
import { Button } from 'reactstrap';
import { MeterData } from 'types/redux/meters';
import { useAppSelector } from '../../redux/reduxHooks';
import { selectGraphicName, selectUnitName } from '../../redux/selectors/adminSelectors';
import '../../styles/card-page.css';
import { useTranslate } from '../../redux/componentHooks';
import EditMeterModalComponent from './EditMeterModalComponent';
import { selectIsAdmin } from '../../redux/slices/currentUserSlice';

interface MeterViewComponentProps {
	meter: MeterData;
	isBulkMode?: boolean;
	isSelected?: boolean;
	onToggleSelect?: (id: number) => void;
}

/**
 * Defines the meter info card
 * @param props component props
 * @returns Meter info card element
 */
export default function MeterViewComponent(props: MeterViewComponentProps) {
	const translate = useTranslate();
	// Edit Modal Show
	const [showEditModal, setShowEditModal] = useState(false);
	// Check for admin status
	const loggedInAsAdmin = useAppSelector(selectIsAdmin);


	// Set up to display the units associated with the meter as the unit identifier.
	// This is the unit associated with the meter.
	const unitName = useAppSelector(state => selectUnitName(state, props.meter.id));
	// This is the default graphic unit  name associated with the meter.
	const graphicName = useAppSelector(state => selectGraphicName(state, props.meter.id));
	const handleShow = () => {
		setShowEditModal(true);
	};
	const handleClose = () => {
		setShowEditModal(false);
	};

	const cardStyle: React.CSSProperties = {
		position: 'relative',
		cursor: props.isBulkMode ? 'pointer' : 'default',
		border: props.isBulkMode && props.isSelected ? '2px solid #6366f1' : '1px solid var(--card-border, #dee2e6)',
		boxShadow: props.isBulkMode && props.isSelected ? '0 0 12px rgba(99, 102, 241, 0.4)' : undefined,
		transform: props.isBulkMode && props.isSelected ? 'translateY(-2px)' : undefined,
		transition: 'all 0.2s ease-in-out'
	};

	// Only display limited data if not an admin.
	return (
		<div
			className="card"
			style={props.isBulkMode ? cardStyle : undefined}
			onClick={props.isBulkMode ? () => props.onToggleSelect?.(props.meter.id) : undefined}
		>
			{props.isBulkMode && (
				<div style={{ position: 'absolute', top: '12px', right: '12px', zIndex: 10 }}>
					<input
						type="checkbox"
						checked={props.isSelected || false}
						onChange={() => props.onToggleSelect?.(props.meter.id)}
						style={{ transform: 'scale(1.3)', cursor: 'pointer' }}
						onClick={e => e.stopPropagation()}
					/>
				</div>
			)}
			<div className="identifier-container" style={{ paddingRight: props.isBulkMode ? '30px' : undefined }}>
				{props.meter.identifier}
			</div>
			{loggedInAsAdmin &&
				<div className="item-container">
					<b><FormattedMessage id="name" /></b> {props.meter.name}
				</div>
			}
			<div className="item-container">
				<b><FormattedMessage id="meter.unitName" /></b> {unitName}
			</div>
			<div className="item-container">
				<b><FormattedMessage id="defaultGraphicUnit" /></b> {graphicName}
			</div>
			{loggedInAsAdmin &&
				<div className="item-container">
					<b><FormattedMessage id="meter.enabled" /></b> {translate(`TrueFalseType.${props.meter.enabled.toString()}`)}
				</div>
			}
			{loggedInAsAdmin &&
				<div className="item-container">
					<b><FormattedMessage id="displayable" /></b>
					<span className={`status-badge ${props.meter.displayable.toString()}`}>
						{translate(`TrueFalseType.${props.meter.displayable.toString()}`)}
					</span>
				</div>
			}
			{loggedInAsAdmin &&
				<div className="item-container">
					{/* Only show first 30 characters so card does not get too big. Should limit to one line. Check in case null. */}
					<b><FormattedMessage id="note" /></b> {props.meter.note?.slice(0, 29)}
				</div>
			}
			{loggedInAsAdmin && !props.isBulkMode &&
				<div className="edit-btn">
					<Button color='secondary' onClick={handleShow}>
						<FormattedMessage id="edit.meter" />
					</Button>
					{/* Creates a child MeterModalEditComponent */}
					<EditMeterModalComponent
						show={showEditModal}
						meter={props.meter}
						handleClose={handleClose}
					/>
				</div>
			}
		</div>
	);
}