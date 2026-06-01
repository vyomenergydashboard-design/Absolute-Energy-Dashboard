/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import React, { useEffect, useState, useCallback } from 'react';
import { useAppSelector } from '../../../redux/reduxHooks';
import { selectIsAdmin } from '../../../redux/slices/currentUserSlice';
import { getToken } from '../../../utils/token';
import { showSuccessNotification, showErrorNotification } from '../../../utils/notifications';

interface UserRow {
	id: number;
	username: string;
	role: string;
}

interface MqttSource {
	id: number;
	broker_url: string;
	topic: string;
}

interface AccessGrant {
	user_id: number;
	username: string;
	role: string;
	mqtt_source_id: number;
	broker_url: string;
	topic: string;
	granted_at: string;
}

export default function AccessManagement() {
	const isAdmin = useAppSelector(selectIsAdmin);
	const [users, setUsers] = useState<UserRow[]>([]);
	const [sources, setSources] = useState<MqttSource[]>([]);
	const [grants, setGrants] = useState<AccessGrant[]>([]);
	const [selectedUser, setSelectedUser] = useState<number | null>(null);
	const [userSourceMap, setUserSourceMap] = useState<Record<number, number[]>>({});
	const [saving, setSaving] = useState(false);
	const [activeTab, setActiveTab] = useState<'sources' | 'roles' | 'users'>('sources');
	const [rolePermissions, setRolePermissions] = useState<Record<string, Record<string, boolean>>>({});
	const [userPermissions, setUserPermissions] = useState<Record<number, Record<string, boolean>>>({});
	const [selectedPermissionUser, setSelectedPermissionUser] = useState<number | null>(null);
	const [savingRoles, setSavingRoles] = useState(false);
	const [savingUserPerms, setSavingUserPerms] = useState(false);

	const rolesToManage = ['csv', 'export', 'obvius', 'viewer', 'manager'];
	const pageOptions = [
		{ key: 'dashboard', label: 'Dashboard' },
		{ key: 'charts', label: 'Graphs' },
		{ key: 'groups', label: 'Groups' },
		{ key: 'meters', label: 'Telemetry' },
		{ key: 'geotag', label: 'Geotag' },
		{ key: 'users', label: 'Users' },
		{ key: 'logmsg', label: 'Logs' },
		{ key: 'reports', label: 'Reports' },
		{ key: 'report-log', label: 'Report Log' },
		{ key: 'mqtt', label: 'MQTT Config' },
		{ key: 'access', label: 'Access Control' },
		{ key: 'admin', label: 'Settings' }
	];

	const fetchData = useCallback(async () => {
		const token = getToken();
		const headers: Record<string, string> = { 'Content-Type': 'application/json' };
		if (token) headers['token'] = token;

		try {
			const [usersRes, sourcesRes, grantsRes, rolePermsRes, userPermsRes] = await Promise.all([
				fetch('/api/users', { headers }),
				fetch('/api/mqtt', { headers }),
				fetch('/api/access/grants', { headers }),
				fetch('/api/access/role-permissions', { headers }),
				fetch('/api/access/user-permissions', { headers })
			]);

			if (usersRes.ok) {
				const usersData = await usersRes.json();
				setUsers(usersData);
				// Automatically select the first user for permission overrides if none is selected
				if (usersData.length > 0 && selectedPermissionUser === null) {
					// Don't select admins by default since admins have full access
					const nonAdmin = usersData.find((u: any) => u.role !== 'admin');
					if (nonAdmin) {
						setSelectedPermissionUser(nonAdmin.id);
					} else {
						setSelectedPermissionUser(usersData[0].id);
					}
				}
			}
			if (sourcesRes.ok) {
				const mqttData = await sourcesRes.json();
				setSources(mqttData.sources || []);
			}
			if (rolePermsRes.ok) {
				const rpData = await rolePermsRes.json();
				setRolePermissions(rpData);
			}
			if (userPermsRes.ok) {
				const upData = await userPermsRes.json();
				setUserPermissions(upData);
			}
			if (grantsRes.ok) {
				const grantsData: AccessGrant[] = await grantsRes.json();
				setGrants(grantsData);

				// Build map: userId → [sourceId, ...]
				const map: Record<number, number[]> = {};
				grantsData.forEach(g => {
					if (!map[g.user_id]) map[g.user_id] = [];
					map[g.user_id].push(g.mqtt_source_id);
				});
				setUserSourceMap(map);
			}
		} catch (err) {
			console.error('Error fetching access data:', err);
		}
	}, [selectedPermissionUser]);

	const saveRolePermissions = async () => {
		setSavingRoles(true);
		const token = getToken();
		try {
			const res = await fetch('/api/access/role-permissions', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json', 'token': token || '' },
				body: JSON.stringify(rolePermissions)
			});
			if (res.ok) {
				showSuccessNotification('Role permissions updated successfully');
				fetchData();
			} else {
				showErrorNotification('Failed to update role permissions');
			}
		} catch (err) {
			showErrorNotification('Network error');
		} finally {
			setSavingRoles(false);
		}
	};

	const saveUserPermissions = async () => {
		setSavingUserPerms(true);
		const token = getToken();
		try {
			const res = await fetch('/api/access/user-permissions', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json', 'token': token || '' },
				body: JSON.stringify(userPermissions)
			});
			if (res.ok) {
				showSuccessNotification('User permissions updated successfully');
				fetchData();
			} else {
				showErrorNotification('Failed to update user permissions');
			}
		} catch (err) {
			showErrorNotification('Network error');
		} finally {
			setSavingUserPerms(false);
		}
	};

	const togglePermission = (role: string, pageKey: string) => {
		setRolePermissions(prev => {
			const rolePerms = prev[role] || {};
			return {
				...prev,
				[role]: {
					...rolePerms,
					[pageKey]: !rolePerms[pageKey]
				}
			};
		});
	};

	const changeUserOverride = (userId: number, pageKey: string, value: 'allow' | 'deny' | 'inherit') => {
		setUserPermissions(prev => {
			const userOverrides = { ...(prev[userId] || {}) };
			if (value === 'inherit') {
				delete userOverrides[pageKey];
			} else {
				userOverrides[pageKey] = value === 'allow';
			}
			return {
				...prev,
				[userId]: userOverrides
			};
		});
	};

	useEffect(() => {
		if (isAdmin) fetchData();
	}, [isAdmin, fetchData]);

	const toggleSourceForUser = (userId: number, sourceId: number) => {
		setUserSourceMap(prev => {
			const current = prev[userId] || [];
			const has = current.includes(sourceId);
			return {
				...prev,
				[userId]: has ? current.filter(id => id !== sourceId) : [...current, sourceId]
			};
		});
	};

	const saveAccess = async (userId: number) => {
		setSaving(true);
		const token = getToken();
		try {
			const res = await fetch('/api/access/set', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json', 'token': token || '' },
				body: JSON.stringify({ userId, sourceIds: userSourceMap[userId] || [] })
			});
			if (res.ok) {
				showSuccessNotification('Access updated successfully');
				fetchData();
			} else {
				showErrorNotification('Failed to update access');
			}
		} catch (err) {
			showErrorNotification('Network error');
		} finally {
			setSaving(false);
		}
	};

	if (!isAdmin) {
		return <div style={{ padding: '2rem', color: '#ef4444' }}>Access denied. Admin only.</div>;
	}

	return (
		<div style={{ padding: '1rem' }}>
			<h2 style={{ marginBottom: '0.5rem', fontWeight: 600, fontSize: '1.5rem' }}>
				<span className="material-symbols-rounded" style={{ verticalAlign: 'middle', marginRight: 8 }}>admin_panel_settings</span>
				Access Management
			</h2>
			<p style={{ color: 'var(--text-secondary)', marginBottom: '1.5rem', fontSize: '0.9rem' }}>
				Assign MQTT data sources to users. Admins always have access to everything.
			</p>
			{/* Tab Selector */}
			<div style={{ display: 'flex', gap: '8px', marginBottom: '1.5rem', borderBottom: '1px solid var(--card-border, rgba(255,255,255,0.1))', paddingBottom: '0px' }}>
				<div 
					onClick={() => setActiveTab('sources')}
					style={{
						padding: '10px 16px',
						cursor: 'pointer',
						fontWeight: 600,
						fontSize: '0.9rem',
						color: activeTab === 'sources' ? 'var(--accent-color, #3b82f6)' : 'var(--text-secondary)',
						borderBottom: activeTab === 'sources' ? '2px solid var(--accent-color, #3b82f6)' : '2px solid transparent',
						transition: 'all 0.15s ease'
					}}
				>
					Source Assignments
				</div>
				<div 
					onClick={() => setActiveTab('roles')}
					style={{
						padding: '10px 16px',
						cursor: 'pointer',
						fontWeight: 600,
						fontSize: '0.9rem',
						color: activeTab === 'roles' ? 'var(--accent-color, #3b82f6)' : 'var(--text-secondary)',
						borderBottom: activeTab === 'roles' ? '2px solid var(--accent-color, #3b82f6)' : '2px solid transparent',
						transition: 'all 0.15s ease'
					}}
				>
					Role Permissions Matrix
				</div>
				<div 
					onClick={() => setActiveTab('users')}
					style={{
						padding: '10px 16px',
						cursor: 'pointer',
						fontWeight: 600,
						fontSize: '0.9rem',
						color: activeTab === 'users' ? 'var(--accent-color, #3b82f6)' : 'var(--text-secondary)',
						borderBottom: activeTab === 'users' ? '2px solid var(--accent-color, #3b82f6)' : '2px solid transparent',
						transition: 'all 0.15s ease'
					}}
				>
					User Permissions Overrides
				</div>
			</div>

			{activeTab === 'sources' && (
				<div style={{ display: 'grid', gridTemplateColumns: '260px 1fr', gap: '1.5rem', minHeight: '400px' }}>
					{/* User List */}
					<div style={{
						background: 'var(--card-bg, #1e293b)',
						borderRadius: '12px',
						padding: '1rem',
						border: '1px solid var(--card-border, rgba(255,255,255,0.06))'
					}}>
						<h3 style={{ fontSize: '0.85rem', textTransform: 'uppercase', letterSpacing: '0.05em', color: 'var(--text-secondary)', marginBottom: '0.75rem' }}>
							Users
						</h3>
						{users.length === 0 && <p style={{ color: '#64748b', fontSize: '0.85rem' }}>No users found.</p>}
						{users.map(user => (
							<div
								key={user.id}
								onClick={() => setSelectedUser(user.id)}
								style={{
									padding: '10px 12px',
									marginBottom: '4px',
									borderRadius: '8px',
									cursor: 'pointer',
									background: selectedUser === user.id ? 'var(--accent-color, #3b82f6)' : 'transparent',
									color: selectedUser === user.id ? '#fff' : 'var(--text-primary)',
									transition: 'all 0.15s ease',
									display: 'flex',
									justifyContent: 'space-between',
									alignItems: 'center'
								}}
							>
								<div>
									<div style={{ fontWeight: 500, fontSize: '0.9rem' }}>{user.username}</div>
									<div style={{ fontSize: '0.75rem', opacity: 0.8, textTransform: 'uppercase' }}>{user.role}</div>
								</div>
								<span className="material-symbols-rounded" style={{ fontSize: '18px' }}>chevron_right</span>
							</div>
						))}
					</div>

					{/* Source Toggles */}
					<div style={{
						background: 'var(--card-bg, #1e293b)',
						borderRadius: '12px',
						padding: '1.5rem',
						border: '1px solid var(--card-border, rgba(255,255,255,0.06))'
					}}>
						{selectedUser === null ? (
							<div style={{ display: 'flex', height: '100%', alignItems: 'center', justifyContent: 'center', color: 'var(--text-secondary)' }}>
								Select a user from the list to manage their source access.
							</div>
						) : (
							<>
								<div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '1.5rem' }}>
									<div>
										<h3 style={{ fontSize: '1.1rem', fontWeight: 600, color: 'var(--text-primary)' }}>
											Manage Access for {users.find(u => u.id === selectedUser)?.username}
										</h3>
										<p style={{ fontSize: '0.8rem', color: 'var(--text-secondary)', marginTop: '4px' }}>
											Check the MQTT sources this user is allowed to view. Admins always see all sources.
										</p>
									</div>
									<button
										onClick={() => saveAccess(selectedUser)}
										disabled={saving}
										style={{
											padding: '10px 24px',
											borderRadius: '8px',
											border: 'none',
											background: 'var(--accent-color, #3b82f6)',
											color: '#fff',
											fontWeight: 600,
											cursor: saving ? 'not-allowed' : 'pointer',
											opacity: saving ? 0.6 : 1,
											transition: 'all 0.15s ease',
											boxShadow: '0 4px 12px rgba(59, 130, 246, 0.3)'
										}}
									>
										{saving ? 'Saving...' : 'Save Access'}
									</button>
								</div>

								{sources.length === 0 ? (
									<p style={{ color: '#64748b', fontSize: '0.9rem' }}>No MQTT sources configured.</p>
								) : (
									<div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(280px, 1fr))', gap: '1rem' }}>
										{sources.map(src => {
											const isChecked = (userSourceMap[selectedUser] || []).includes(src.id);
											return (
												<div
													key={src.id}
													onClick={() => toggleSourceForUser(selectedUser, src.id)}
													style={{
														padding: '1rem',
														borderRadius: '10px',
														border: isChecked ? '1px solid var(--accent-color, #3b82f6)' : '1px solid var(--card-border, rgba(255,255,255,0.06))',
														background: isChecked ? 'rgba(59, 130, 246, 0.05)' : 'rgba(255, 255, 255, 0.01)',
														cursor: 'pointer',
														transition: 'all 0.15s ease',
														display: 'flex',
														alignItems: 'center',
														gap: '12px'
													}}
												>
													<div style={{
														width: '20px',
														height: '20px',
														borderRadius: '5px',
														border: isChecked ? '2px solid var(--accent-color, #3b82f6)' : '2px solid #475569',
														background: isChecked ? 'var(--accent-color, #3b82f6)' : 'transparent',
														display: 'flex',
														alignItems: 'center',
														justifyContent: 'center',
														transition: 'all 0.15s ease'
													}}>
														{isChecked && <span className="material-symbols-rounded" style={{ fontSize: '14px', color: '#fff' }}>check</span>}
													</div>
													<div>
														<div style={{ fontWeight: 500, fontSize: '0.9rem' }}>
															<span className="material-symbols-rounded" style={{ fontSize: '16px', verticalAlign: 'middle', marginRight: '4px' }}>router</span>
															Source #{src.id}
														</div>
														<div style={{ fontSize: '0.8rem', color: '#94a3b8', marginTop: '2px' }}>
															{src.broker_url} — {src.topic || '#'}
														</div>
													</div>
												</div>
											);
										})}
									</div>
								)}
							</>
						)}
					</div>
				</div>
			)}

			{activeTab === 'roles' && (
				<div style={{
					background: 'var(--card-bg, #1e293b)',
					borderRadius: '12px',
					padding: '1.5rem',
					border: '1px solid var(--card-border, rgba(255,255,255,0.06))'
				}}>
					<div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '1.5rem' }}>
						<div>
							<h3 style={{ fontSize: '1.1rem', fontWeight: 600, color: 'var(--text-primary)' }}>Role Permissions Configuration Matrix</h3>
							<p style={{ fontSize: '0.8rem', color: 'var(--text-secondary)', marginTop: '4px' }}>
								Toggle page and sidebar link visibility for each non-administrator user role.
							</p>
						</div>
						<button
							onClick={saveRolePermissions}
							disabled={savingRoles}
							style={{
								padding: '10px 24px',
								borderRadius: '8px',
								border: 'none',
								background: 'var(--accent-color, #3b82f6)',
								color: '#fff',
								fontWeight: 600,
								cursor: savingRoles ? 'not-allowed' : 'pointer',
								opacity: savingRoles ? 0.6 : 1,
								transition: 'all 0.15s ease',
								boxShadow: '0 4px 12px rgba(59, 130, 246, 0.3)'
							}}
						>
							{savingRoles ? 'Saving...' : 'Save Permissions'}
						</button>
					</div>

					<div style={{ overflowX: 'auto' }}>
						<table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.9rem', textAlign: 'left' }}>
							<thead>
								<tr style={{ borderBottom: '2px solid rgba(255,255,255,0.1)' }}>
									<th style={{ padding: '12px 16px', fontWeight: 600, color: 'var(--text-primary)' }}>Menu / Page Feature</th>
									{rolesToManage.map(r => (
										<th key={r} style={{ padding: '12px 16px', fontWeight: 600, color: 'var(--text-primary)', textTransform: 'uppercase', fontSize: '0.8rem', textAlign: 'center' }}>
											{r}
										</th>
									))}
								</tr>
							</thead>
							<tbody>
								{pageOptions.map((page, idx) => (
									<tr 
										key={page.key} 
										style={{ 
											borderBottom: '1px solid rgba(255,255,255,0.06)',
											background: idx % 2 === 0 ? 'rgba(255,255,255,0.01)' : 'transparent'
										}}
									>
										<td style={{ padding: '14px 16px', fontWeight: 500, color: 'var(--text-primary)' }}>
											{page.label}
										</td>
										{rolesToManage.map(role => {
											const isChecked = Boolean(rolePermissions[role]?.[page.key]);
											return (
												<td key={role} style={{ padding: '14px 16px', textAlign: 'center' }}>
													<div 
														onClick={() => togglePermission(role, page.key)}
														style={{
															display: 'inline-flex',
															alignItems: 'center',
															justifyContent: 'center',
															width: '24px',
															height: '24px',
															borderRadius: '6px',
															border: isChecked ? '2px solid var(--accent-color, #3b82f6)' : '2px solid #475569',
															background: isChecked ? 'var(--accent-color, #3b82f6)' : 'transparent',
															cursor: 'pointer',
															transition: 'all 0.15s ease'
														}}
													>
														{isChecked && <span className="material-symbols-rounded" style={{ fontSize: '16px', color: '#fff' }}>check</span>}
													</div>
												</td>
											);
										})}
									</tr>
								))}
							</tbody>
						</table>
					</div>
				</div>
			)}

			{activeTab === 'users' && (
				<div style={{
					background: 'var(--card-bg, #1e293b)',
					borderRadius: '12px',
					padding: '1.5rem',
					border: '1px solid var(--card-border, rgba(255,255,255,0.06))'
				}}>
					<div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '1.5rem', flexWrap: 'wrap', gap: '1rem' }}>
						<div>
							<h3 style={{ fontSize: '1.1rem', fontWeight: 600, color: 'var(--text-primary)' }}>User Permissions Overrides Matrix</h3>
							<p style={{ fontSize: '0.8rem', color: 'var(--text-secondary)', marginTop: '4px' }}>
								Enforce user-specific overrides. Explicitly allow or deny page access, or let them inherit role defaults.
							</p>
						</div>
						<div style={{ display: 'flex', gap: '12px', alignItems: 'center' }}>
							<label style={{ fontSize: '0.9rem', color: 'var(--text-secondary)', fontWeight: 500 }}>Select User:</label>
							<select
								value={selectedPermissionUser || ''}
								onChange={(e) => setSelectedPermissionUser(Number(e.target.value))}
								style={{
									padding: '8px 12px',
									borderRadius: '8px',
									background: '#0f172a',
									color: '#fff',
									border: '1px solid var(--card-border, rgba(255,255,255,0.1))',
									fontSize: '0.9rem',
									cursor: 'pointer'
								}}
							>
								{users.map(u => (
									<option key={u.id} value={u.id}>
										{u.username} ({u.role.toUpperCase()})
									</option>
								))}
							</select>
							<button
								onClick={saveUserPermissions}
								disabled={savingUserPerms}
								style={{
									padding: '10px 24px',
									borderRadius: '8px',
									border: 'none',
									background: 'var(--accent-color, #3b82f6)',
									color: '#fff',
									fontWeight: 600,
									cursor: savingUserPerms ? 'not-allowed' : 'pointer',
									opacity: savingUserPerms ? 0.6 : 1,
									transition: 'all 0.15s ease',
									boxShadow: '0 4px 12px rgba(59, 130, 246, 0.3)'
								}}
							>
								{savingUserPerms ? 'Saving...' : 'Save Overrides'}
							</button>
						</div>
					</div>

					{selectedPermissionUser && (
						<div style={{ overflowX: 'auto' }}>
							<table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.9rem', textAlign: 'left' }}>
								<thead>
									<tr style={{ borderBottom: '2px solid rgba(255,255,255,0.1)' }}>
										<th style={{ padding: '12px 16px', fontWeight: 600, color: 'var(--text-primary)' }}>Menu / Page Feature</th>
										<th style={{ padding: '12px 16px', fontWeight: 600, color: 'var(--text-primary)', textAlign: 'center' }}>Inherited Role default</th>
										<th style={{ padding: '12px 16px', fontWeight: 600, color: 'var(--text-primary)', textAlign: 'center' }}>Effective status</th>
										<th style={{ padding: '12px 16px', fontWeight: 600, color: 'var(--text-primary)', textAlign: 'center' }}>Permission Setting</th>
									</tr>
								</thead>
								<tbody>
									{(() => {
										const targetUser = users.find(u => u.id === selectedPermissionUser);
										if (!targetUser) return null;
										const role = targetUser.role;

										return pageOptions.map((page, idx) => {
											// Inherited Role setting
											const roleDefault = role === 'admin' ? true : Boolean(rolePermissions[role]?.[page.key]);
											// Overridden setting: true = explicit allow, false = explicit deny, undefined = inherit
											const userOverride = userPermissions[selectedPermissionUser]?.[page.key];
											
											let settingVal: 'allow' | 'deny' | 'inherit' = 'inherit';
											if (userOverride === true) settingVal = 'allow';
											else if (userOverride === false) settingVal = 'deny';

											// Resolved permission
											const resolvedAccess = targetUser.role === 'admin' 
												? true 
												: (userOverride !== undefined ? userOverride : roleDefault);

											return (
												<tr 
													key={page.key} 
													style={{ 
														borderBottom: '1px solid rgba(255,255,255,0.06)',
														background: idx % 2 === 0 ? 'rgba(255,255,255,0.01)' : 'transparent'
													}}
												>
													<td style={{ padding: '14px 16px', fontWeight: 500, color: 'var(--text-primary)' }}>
														{page.label}
													</td>
													<td style={{ padding: '14px 16px', textAlign: 'center' }}>
														<span style={{
															padding: '3px 8px',
															borderRadius: '4px',
															fontSize: '0.75rem',
															fontWeight: 600,
															background: roleDefault ? 'rgba(34, 197, 94, 0.1)' : 'rgba(239, 68, 68, 0.1)',
															color: roleDefault ? '#22c55e' : '#ef4444'
														}}>
															{roleDefault ? 'ALLOWED' : 'DENIED'}
														</span>
													</td>
													<td style={{ padding: '14px 16px', textAlign: 'center' }}>
														<span style={{
															padding: '4px 10px',
															borderRadius: '12px',
															fontSize: '0.8rem',
															fontWeight: 700,
															background: resolvedAccess ? 'rgba(34, 197, 94, 0.2)' : 'rgba(239, 68, 68, 0.2)',
															color: resolvedAccess ? '#4ade80' : '#f87171',
															boxShadow: resolvedAccess ? '0 0 8px rgba(34, 197, 94, 0.2)' : '0 0 8px rgba(239, 68, 68, 0.2)'
														}}>
															{resolvedAccess ? 'ACTIVE ALLOW' : 'ACTIVE DENIED'}
														</span>
													</td>
													<td style={{ padding: '14px 16px', textAlign: 'center' }}>
														{targetUser.role === 'admin' ? (
															<span style={{ color: '#64748b', fontSize: '0.85rem' }}>Admin has full access (Locked)</span>
														) : (
															<select
																value={settingVal}
																onChange={(e) => changeUserOverride(selectedPermissionUser, page.key, e.target.value as any)}
																style={{
																	padding: '6px 12px',
																	borderRadius: '6px',
																	background: '#1e293b',
																	color: '#fff',
																	border: '1px solid rgba(255,255,255,0.1)',
																	fontSize: '0.85rem',
																	cursor: 'pointer'
																}}
															>
																<option value="inherit">Inherit (Default)</option>
																<option value="allow">Explicit Allow</option>
																<option value="deny">Explicit Deny</option>
															</select>
														)}
													</td>
												</tr>
											);
										});
									})()}
								</tbody>
							</table>
						</div>
					)}
				</div>
			)}
		</div>
	);
}
