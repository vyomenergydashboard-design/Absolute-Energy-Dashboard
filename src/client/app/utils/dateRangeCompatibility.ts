/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { Value } from '@wojtekmaj/react-daterange-picker/dist/cjs/shared/types';
import { TimeInterval } from '../../../common/TimeInterval';
import moment from 'moment';

/**
 * Converts from OED's TimeInterval into a DateRange for compatibility with @wojtekmaj's DateRangePicker
 * Refer to https://github.com/wojtekmaj/react-calendar/issues/511#issuecomment-835333976 for an explanation behind the logic.
 * @param timeInterval - current redux state
 * @returns the converted DateRange [start, end] as Date() Objects.
 */
export function timeIntervalToDateRange(timeInterval: TimeInterval): Value {
	const startTS = timeInterval.getStartTimestamp();
	const endTS = timeInterval.getEndTimestamp();

	let startDate: Date | null = null;
	let endDate: Date | null = null;

	// Convert UTC moment back to the local date it represents so the calendar
	// displays the correct local day (e.g. May 13 IST, not May 12 UTC).
	if (startTS) {
		startDate = startTS.local().toDate();
	}
	if (endTS) {
		endDate = endTS.clone().subtract(1, 'millisecond').local().toDate();
	}
	return [startDate, endDate];
}

/**
 * Handles Date Object locale stripping. Removes the timeZoneOffset from Date Object's UTC String.
 * Refer to https://github.com/wojtekmaj/react-calendar/issues/511#issuecomment-835333976 for an explanation behind the logic.
 * @param date - Date Object to be converted.
 * @returns modified date to remove locale quirks with Moment.UTC
 * @deprecated No longer used — local moments are passed directly to TimeInterval.
 */
export function toUTC(date: Date) {
	return new Date(date.getTime() - date.getTimezoneOffset() * 60 * 1000);
}

/**
 * Converts from DateRange to OED's TimeInterval for compatibility with @wojtekmaj's DateRangePicker
 * @param dateRange - DateRange to be converted
 * @returns the translated TimeInterval
 */
export function dateRangeToTimeInterval(dateRange: Value): TimeInterval {
	let start: moment.Moment | undefined;
	let end: moment.Moment | undefined;

	if (Array.isArray(dateRange)) {
		const [startDate, endDate] = dateRange as [Date | null, Date | null];
		// Use moment(date) — local midnight — so the query window starts at the
		// user's local midnight, not UTC midnight (which would be 05:30 IST and
		// cut off all readings from 00:00–05:30 local time).
		if (startDate) {
			start = moment(startDate);
		}
		if (endDate) {
			end = moment(endDate).add(1, 'millisecond');
		}
	}

	const toReturn = new TimeInterval(start, end);
	return toReturn;
}


/**
 * Rounds Time interval for a full day's worth of readings for use with 3d Graphics
 * @param timeInterval TimeInterval to be rounded to the full day(s)
 * @returns the a time interval into a dateRange compatible for 3d graphics
 */
export function roundTimeIntervalForFetch(timeInterval: TimeInterval): TimeInterval {
	if (timeInterval.getIsBounded()) {
		// clone() prevents startOf/endOf from mutating the original timeInterval which will cause issues down the nested dispatch chain
		const startTS = timeInterval.getStartTimestamp().clone();
		const endTS = timeInterval.getEndTimestamp().clone();
		startTS.startOf('day');
		//subtract a millisecond in the case that the time is on an hour boundary
		endTS.add(-1, 'millisecond');
		endTS.endOf('day');
		endTS.add(1, 'millisecond');
		return new TimeInterval(startTS, endTS);
	}
	return TimeInterval.unbounded();
}

/**
 * Determines if Time Interval is valid for 3d graphic. Is bounded, and a year or less.
 * @param timeInterval - current redux state
 * @returns the a time interval into a dateRange compatible for a date-picker.
 */
export function isValidThreeDInterval(timeInterval: TimeInterval): boolean {
	return timeInterval.getIsBounded() && timeInterval.duration('days') <= 367;
}
