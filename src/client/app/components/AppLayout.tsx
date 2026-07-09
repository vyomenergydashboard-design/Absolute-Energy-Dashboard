/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import * as React from 'react';
import { Outlet, useNavigate, useLocation } from 'react-router-dom';
import { Slide, ToastContainer, toast } from 'react-toastify';
import { useAppSelector, useAppDispatch } from '../redux/reduxHooks';
import { selectIsLoggedIn, selectIsAdmin, selectCurrentUserRole, selectCurrentUserProfile } from '../redux/slices/currentUserSlice';
import { clearCurrentUser } from '../redux/slices/currentUserSlice';
import { setToken } from '../utils/token';
import 'react-toastify/dist/ReactToastify.css';
// import FooterComponent from './FooterComponent';
// import HeaderComponent from './HeaderComponent';
import Sidebar from './sidebar';
import Nav from './Nav';
import InitializingComponent from './router/InitializingComponent';
import { sseClient } from '../utils/sseClient';
import { baseApi } from '../redux/api/baseApi';

interface LayoutProps {
	children?: React.ReactNode | undefined
}
/**
 * @param props Optional Children prop to render instead of using Outlet
 * @returns The OED Application Layout. The current route as the outlet Wrapped in the header, and footer components
 */
export default function AppLayout(props: LayoutProps) {
	// const location = useLocation();
	// const isDashboard = location.pathname === '/';
	const theme = useAppSelector(state => state.appState.theme);
	const collapsed = useAppSelector(state => state.appState.sidebarCollapsed);
	const isLoggedIn = useAppSelector(selectIsLoggedIn);
	const isAdmin = useAppSelector(selectIsAdmin);
	const userRole = useAppSelector(selectCurrentUserRole);
	const userProfile = useAppSelector(selectCurrentUserProfile);
	const navigate = useNavigate();
	const location = useLocation();
	const dispatch = useAppDispatch();

	// Global SESSION_EXPIRED interceptor — wraps window.fetch once per mount
	React.useEffect(() => {
		const origFetch = window.fetch;
		window.fetch = async (...args) => {
			const res = await origFetch(...args);
			if (res.status === 403) {
				// Clone so caller can still read the body
				const clone = res.clone();
				try {
					const body = await clone.json();
					if (body?.code === 'SESSION_EXPIRED') {
						dispatch(clearCurrentUser());
						setToken(null as unknown as string);
						toast.warning('\u23F1 Your session has expired. Please log in again.', { autoClose: 6000 });
						navigate('/login');
					}
				} catch { /* non-JSON 403, ignore */ }
			}
			return res;
		};
		return () => { window.fetch = origFetch; };
	}, [dispatch, navigate]);

	// Global listener: when the server registers a new/re-enabled meter via SSE,
	// invalidate the frontend meter cache so it appears in all selectors immediately.
	React.useEffect(() => {
		const unsubscribe = sseClient.subscribe((data) => {
			if (data === 'new_meter') {
				dispatch(baseApi.util.invalidateTags(['MeterData']));
				window.dispatchEvent(new CustomEvent('mqtt-source-switched'));
			}
		});
		return () => unsubscribe();
	}, [dispatch]);

	const [rolePermissions, setRolePermissions] = React.useState<Record<string, Record<string, boolean>> | null>(null);
	const [userPermissions, setUserPermissions] = React.useState<Record<number, Record<string, boolean>> | null>(null);
	const [loadingPermissions, setLoadingPermissions] = React.useState(true);

	React.useEffect(() => {
		if (isLoggedIn) {
			Promise.all([
				fetch('/api/access/role-permissions').then(r => {
					if (r.ok) return r.json();
					throw new Error('Failed to fetch role permissions');
				}),
				fetch('/api/access/user-permissions').then(r => {
					if (r.ok) return r.json();
					throw new Error('Failed to fetch user permissions');
				})
			])
			.then(([rpData, upData]) => {
				setRolePermissions(rpData);
				setUserPermissions(upData);
				setLoadingPermissions(false);
			})
			.catch(err => {
				console.error(err);
				setLoadingPermissions(false);
			});
		} else {
			setLoadingPermissions(false);
		}
	}, [isLoggedIn]);

	const getPageKey = (path: string): string => {
		if (path === '/') return 'dashboard';
		const base = path.split('/')[1];
		return base || '';
	};

	React.useEffect(() => {
		if (theme === 'dark') {
			document.body.classList.add('dark-mode');
		} else {
			document.body.classList.remove('dark-mode');
		}
	}, [theme]);

	React.useEffect(() => {
		if (!isLoggedIn) {
			navigate('/login', { state: { from: location } });
			return;
		}

		if (!loadingPermissions && rolePermissions && !isAdmin) {
			const pageKey = getPageKey(location.pathname);
			// List of paths that don't map to dynamic permissions (like '*', or 'graph')
			const skipPaths = ['graph'];
			if (skipPaths.includes(pageKey)) return;

			// 1. Check User Override
			const userId = userProfile?.id;
			let hasAccess = false;

			if (userId && userPermissions && userPermissions[userId] && userPermissions[userId][pageKey] !== undefined) {
				hasAccess = !!userPermissions[userId][pageKey];
			} else {
				// 2. Fallback to Role Default
				const role = userRole || 'viewer';
				const rolePerms = rolePermissions[role];
				hasAccess = rolePerms ? !!rolePerms[pageKey] : false;
			}

			if (!hasAccess) {
				navigate('/');
			}
		}
	}, [isLoggedIn, loadingPermissions, rolePermissions, userPermissions, isAdmin, userRole, userProfile?.id, location.pathname, navigate]);

	const sidebarWidth = collapsed ? '70px' : '200px';
	const contentMargin = collapsed ? '82px' : '220px'; // sidebar width + gaps

	return (
		<>
			<ToastContainer transition={Slide} />
			<div style={{ display: 'flex', width: '100%', height: '100vh', padding: '10px', background: theme === 'dark' ? '#06070f' : '#f0f2f8', transition: 'background 0.3s ease' }}>
				{/* Main Navigation Sidebar */}
				<div style={{ flexShrink: 0 }}>
					<Sidebar 
						rolePermissions={rolePermissions || undefined} 
						userPermissions={userPermissions || undefined}
						loadingPermissions={loadingPermissions} 
					/>
				</div>

				{/* Main Content Area */}
				<div style={{ 
					flexGrow: 1, 
					display: 'flex', 
					flexDirection: 'column', 
					marginLeft: contentMargin, 
					width: `calc(100% - ${collapsed ? '110px' : '260px'})`,
					transition: 'all 0.3s ease'
				}}>
					<div style={{
						display: 'flex',
						flexDirection: 'column',
						flexGrow: 1,
						// justifyContent: 'center',
						marginTop: '8px',
						overflowY: 'auto',
						overflowX: 'hidden',
						height: '100%'
					}}>
						<Nav style={{ marginBottom: '16px' }} />
						{
							loadingPermissions ? (
								<InitializingComponent />
							) : (
								// For the vast majority of cases we utilize react-router's outlet here.
								// However we can use app layout with children.
								// Refer to ErrorComponent.tsx for children usage.
								// Refer to RouteComponent for outlet usage
								props.children ?? <Outlet context={{ rolePermissions, userPermissions, loadingPermissions }} />
							)
						}
					</div>
				</div>
			</div>
		</>
	);
}