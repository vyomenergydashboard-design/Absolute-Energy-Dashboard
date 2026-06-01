/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

declare module 'redux-thunk' {
	export type ThunkDispatch<State, ExtraThunkArg, BasicAction> = any;
	export type ThunkAction<ReturnType, State, ExtraThunkArg, BasicAction> = any;
	const thunk: any;
	export default thunk;
}
