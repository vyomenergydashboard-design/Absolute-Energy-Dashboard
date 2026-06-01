import { useState, useEffect } from 'react';
import { Link, useLocation } from 'react-router-dom';

import { authApi } from '../redux/api/authApi';
import { useAppDispatch, useAppSelector } from '../redux/reduxHooks';
import { selectCurrentUserProfile, selectIsAdmin, selectIsLoggedIn } from '../redux/slices/currentUserSlice';
import { appStateSlice } from '../redux/slices/appStateSlice';

import pfp from './assets/pfp.jpg';
import absLogoFallback from './assets/abs-logo.png';
import './dashboard.css';
import { useNavigate } from 'react-router-dom';

interface SidebarProps {
	rolePermissions?: Record<string, Record<string, boolean>>;
	userPermissions?: Record<number, Record<string, boolean>>;
	loadingPermissions?: boolean;
}

export default function Sidebar({ 
	rolePermissions: propRolePermissions, 
	userPermissions: propUserPermissions,
	loadingPermissions: propLoadingPermissions 
}: SidebarProps) {
	const location = useLocation();
	const [logout] = authApi.useLogoutMutation();
	const isAdmin = useAppSelector(selectIsAdmin);
	const isLoggedIn = useAppSelector(selectIsLoggedIn);
	const userProfile = useAppSelector(selectCurrentUserProfile);

	const collapsed = useAppSelector(state => state.appState.sidebarCollapsed);
	const dispatch = useAppDispatch();
	const navigate = useNavigate();

	const [logoSrc, setLogoSrc] = useState<string>(absLogoFallback);

	const [rolePermissions, setRolePermissions] = useState<Record<string, Record<string, boolean>> | undefined>(propRolePermissions);
	const [userPermissions, setUserPermissions] = useState<Record<number, Record<string, boolean>> | undefined>(propUserPermissions);
	const [loadingPermissions, setLoadingPermissions] = useState<boolean>(propLoadingPermissions !== undefined ? propLoadingPermissions : true);

	useEffect(() => {
		if (propRolePermissions !== undefined) {
			setRolePermissions(propRolePermissions);
		}
	}, [propRolePermissions]);

	useEffect(() => {
		if (propUserPermissions !== undefined) {
			setUserPermissions(propUserPermissions);
		}
	}, [propUserPermissions]);

	useEffect(() => {
		if (propLoadingPermissions !== undefined) {
			setLoadingPermissions(propLoadingPermissions);
		}
	}, [propLoadingPermissions]);

	useEffect(() => {
		if (propRolePermissions === undefined && propUserPermissions === undefined && isLoggedIn) {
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
		}
	}, [propRolePermissions, propUserPermissions, isLoggedIn]);

	// Fetch custom logo from database on mount
	useEffect(() => {
		fetch('/api/dashboard/get-logo')
			.then(r => r.json())
			.then(data => {
				if (data.logoUrl) {
					setLogoSrc(data.logoUrl);
				}
			})
			.catch(() => { /* use fallback */ });
	}, []);

	const isActive = (path: string) => location.pathname === path ? 'active-nav' : '';

	const handleLogout = (e: React.MouseEvent) => {
		e.preventDefault();
		logout();
	};

	const hasPageAccess = (pageKey: string) => {
		if (isAdmin) return true;
		if (loadingPermissions || !rolePermissions) return false;
		
		// 1. Check User Override
		const userId = userProfile?.id;
		if (userId && userPermissions && userPermissions[userId] && userPermissions[userId][pageKey] !== undefined) {
			return !!userPermissions[userId][pageKey];
		}
		
		// 2. Fallback to Role Default
		const role = userProfile?.role || 'viewer';
		const rolePerms = rolePermissions[role];
		return rolePerms ? !!rolePerms[pageKey] : false;
	};

	const showMenuSection = hasPageAccess('dashboard') || hasPageAccess('charts') || hasPageAccess('groups') || hasPageAccess('meters');
	const showAdminSection = hasPageAccess('geotag') || hasPageAccess('users') || hasPageAccess('logmsg') || hasPageAccess('reports') || hasPageAccess('report-log') || hasPageAccess('mqtt') || hasPageAccess('access');

	return (
		<div className={`sidebar ${collapsed ? 'collapsed' : ''}`}>
			
			{/* Brand Logo Section */}
			<div style={{ padding: collapsed ? '0px 8px 16px' : '0px 12px 16px', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', borderBottom: 'none', marginBottom: '16px' }}>
				{!collapsed ? (
					<div style={{padding: '2px 12px', borderRadius: '8px', display: 'flex', justifyContent: 'center', width: '100%', marginBottom: '16px' }}>
						<img src={logoSrc} alt="Site Logo" style={{ width: '100%', maxWidth: '180px', height: 'auto', objectFit: 'contain', filter: 'drop-shadow(0 0 12px rgba(6,182,212,0.6)) brightness(1.2)' }} />
					</div>
				) : (
					<div style={{ width: '36px', height: '36px', borderRadius: '4px', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '4px', overflow: 'hidden', marginBottom: '16px' }}>
						<img src={logoSrc} alt="Logo" style={{ width: 'auto', height: '100%', objectFit: 'cover', objectPosition: 'left center', filter: 'drop-shadow(0 0 12px rgba(6,182,212,0.6)) brightness(1.2)' }} />
					</div>
				)}
				<div className="wave-divider"></div>
			</div>
			<div className="profile">
				<div className="profile-main-info">
					<div className="profile-pic">
						<img src={userProfile?.image || pfp} alt="" />
					</div>

					{!collapsed && (
						<div className="profile-info">
							<h3>{userProfile?.username || 'Guest'}</h3>
							<p>{isAdmin ? 'Administrator' : (userProfile?.role ? userProfile.role.toUpperCase() : 'Viewer')}</p>
						</div>
					)}
				</div>

				{/* ✅ Toggle Button now inside profile */}
				<div className="collapse-btn" onClick={() => dispatch(appStateSlice.actions.toggleSidebar())}>
					<span className="material-symbols-rounded">
						{collapsed ? 'chevron_right' : 'chevron_left'}
					</span>
				</div>
			</div>

			<div className="nav-items" style={{ overflowY: 'auto', flex: 1 }}>
				
				{showMenuSection && <div className="nav-section-label">MENU</div>}

				{hasPageAccess('dashboard') && (
					<Link to="/" className={`nav-item ${isActive('/')}`} title="Dashboard">
						<span className="material-symbols-rounded">dashboard</span>
						{!collapsed && <span>Dashboard</span>}
					</Link>
				)}

				{hasPageAccess('charts') && (
					<Link to="/charts" className={`nav-item ${isActive('/charts')}`} title="Graphs">
						<span className="material-symbols-rounded">bar_chart</span>
						{!collapsed && <span>Graphs</span>}
					</Link>
				)}

				{hasPageAccess('groups') && (
					<Link to="/groups" className={`nav-item ${isActive('/groups')}`} title="Groups">
						<span className="material-symbols-rounded">account_tree</span>
						{!collapsed && <span>Groups</span>}
					</Link>
				)}

				{hasPageAccess('meters') && (
					<Link to="/meters" className={`nav-item ${isActive('/meters')}`} title="Telemetry">
						<span className="material-symbols-rounded">electric_meter</span>
						{!collapsed && <span>Telemetry</span>}
					</Link>
				)}

				{showAdminSection && (
					<>
						<div className="nav-section-label" style={{ marginTop: '16px' }}>ADMIN</div>

						{hasPageAccess('geotag') && (
							<Link to="/geotag" className={`nav-item ${isActive('/geotag')}`} title="Geotag">
								<span className="material-symbols-rounded">map</span>
								{!collapsed && <span>Geotag</span>}
							</Link>
						)}

						{hasPageAccess('users') && (
							<Link to="/users" className={`nav-item ${isActive('/users')}`} title="Users">
								<span className="material-symbols-rounded">group</span>
								{!collapsed && <span>Users</span>}
							</Link>
						)}

						{hasPageAccess('logmsg') && (
							<Link to="/logmsg" className={`nav-item ${isActive('/logmsg')}`} title="Logs">
								<span className="material-symbols-rounded">list_alt</span>
								{!collapsed && <span>Logs</span>}
							</Link>
						)}

						{hasPageAccess('reports') && (
							<Link to="/reports" className={`nav-item ${isActive('/reports')}`} title="Reports">
								<span className="material-symbols-rounded">summarize</span>
								{!collapsed && <span>Reports</span>}
							</Link>
						)}

						{hasPageAccess('report-log') && (
							<Link to="/report-log" className={`nav-item ${isActive('/report-log')}`} title="Report Log">
								<span className="material-symbols-rounded">history</span>
								{!collapsed && <span>Report Log</span>}
							</Link>
						)}

						{hasPageAccess('mqtt') && (
							<Link to="/mqtt" className={`nav-item ${isActive('/mqtt')}`} title="MQTT Config">
								<span className="material-symbols-rounded">router</span>
								{!collapsed && <span>MQTT Config</span>}
							</Link>
						)}

						{hasPageAccess('access') && (
							<Link to="/access" className={`nav-item ${isActive('/access')}`} title="Access Control">
								<span className="material-symbols-rounded">admin_panel_settings</span>
								{!collapsed && <span>Access Control</span>}
							</Link>
						)}
					</>
				)}
			</div>

			<div className="sidebar-footer-simple">
				{hasPageAccess('admin') && (
					<Link to="/admin" className="footer-item-simple" title="Settings">
						<span className="material-symbols-rounded">settings</span>
						{!collapsed && <span>Settings</span>}
					</Link>
				)}

				{isLoggedIn ? (
					<div className="footer-item-simple" onClick={handleLogout} style={{ cursor: 'pointer' }} title="Logout">
						<span className="material-symbols-rounded">logout</span>
						{!collapsed && <span>Logout</span>}
					</div>
				) : (
					<div className="footer-item-simple" onClick={() => navigate('/login')} style={{ cursor: 'pointer' }} title="Login">
						<span className="material-symbols-rounded">login</span>
						{!collapsed && <span>Login</span>}
					</div>
				)}
			</div>
		</div>
	);
}