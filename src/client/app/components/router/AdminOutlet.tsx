import * as React from 'react';
import { Navigate, Outlet, useLocation, useOutletContext } from 'react-router-dom';
import { useWaitForInit } from '../../redux/componentHooks';
import { useAppSelector } from '../../redux/reduxHooks';
import { selectCurrentUserProfile } from '../../redux/slices/currentUserSlice';
import InitializingComponent from './InitializingComponent';
import { authApi, authPollInterval } from '../../redux/api/authApi';

interface OutletContextType {
	rolePermissions: Record<string, Record<string, boolean>> | null;
	userPermissions: Record<number, Record<string, boolean>> | null;
	loadingPermissions: boolean;
}

/**
 * @returns An outlet that is responsible for Admin Routes. Routes non-admin users away from certain routes.
 */
export default function AdminOutlet() {
	const { isAdmin, userRole, initComplete } = useWaitForInit();
	const userProfile = useAppSelector(selectCurrentUserProfile);
	const location = useLocation();
	const { rolePermissions, userPermissions, loadingPermissions } = useOutletContext<OutletContextType>();

	authApi.useTokenPollQuery(undefined, { pollingInterval: authPollInterval });

	if (!initComplete || loadingPermissions) {
		// Return a spinner until all init queries return and populate cache with data
		return <InitializingComponent />;
	}

	// Admins have access to everything
	if (isAdmin) {
		return <Outlet context={{ rolePermissions, userPermissions, loadingPermissions }} />;
	}

	// For non-admins, check if their role has permission for this path
	if (userRole) {
		const base = location.pathname.split('/')[1]; // e.g. 'reports'
		
		// 1. Check User Override
		const userId = userProfile?.id;
		if (userId && userPermissions && userPermissions[userId] && userPermissions[userId][base] !== undefined) {
			if (userPermissions[userId][base]) {
				return <Outlet context={{ rolePermissions, userPermissions, loadingPermissions }} />;
			}
		} else if (rolePermissions) {
			// 2. Fallback to Role Default
			const hasPerm = !!rolePermissions[userRole]?.[base];
			if (hasPerm) {
				return <Outlet context={{ rolePermissions, userPermissions, loadingPermissions }} />;
			}
		}
	}

	// if user is not an admin and doesn't have permission, redirect to root
	return <Navigate to='/' />;
}
