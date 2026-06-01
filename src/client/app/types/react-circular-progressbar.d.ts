/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

declare module 'react-circular-progressbar' {
	import * as React from 'react';

	export interface CircularProgressbarStyles {
		root?: React.CSSProperties;
		trail?: React.CSSProperties;
		path?: React.CSSProperties;
		text?: React.CSSProperties;
		background?: React.CSSProperties;
	}

	export interface CircularProgressbarProps {
		value: number;
		min?: number;
		max?: number;
		text?: string;
		strokeWidth?: number;
		background?: boolean;
		backgroundPadding?: number;
		circleRatio?: number;
		classes?: {
			root?: string;
			trail?: string;
			path?: string;
			text?: string;
			background?: string;
		};
		styles?: CircularProgressbarStyles;
		counterClockwise?: boolean;
		className?: string;
	}

	export const CircularProgressbar: React.FC<CircularProgressbarProps>;

	export interface CircularProgressbarWithChildrenProps extends CircularProgressbarProps {
		children?: React.ReactNode;
	}

	export const CircularProgressbarWithChildren: React.FC<CircularProgressbarWithChildrenProps>;

	export interface buildStylesProps {
		rotation?: number;
		strokeLinecap?: string;
		textColor?: string;
		textSize?: string | number;
		pathColor?: string;
		pathTransition?: string;
		pathTransitionDuration?: number;
		trailColor?: string;
		backgroundColor?: string;
	}

	export function buildStyles(props: buildStylesProps): CircularProgressbarStyles;
}
