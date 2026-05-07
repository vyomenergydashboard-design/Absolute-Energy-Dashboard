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

	const fetchData = useCallback(async () => {
		const token = getToken();
		const headers: Record<string, string> = { 'Content-Type': 'application/json' };
		if (token) headers['token'] = token;

		try {
			const [usersRes, sourcesRes, grantsRes] = await Promise.all([
				fetch('/api/users', { headers }),
				fetch('/api/mqtt', { headers }),
				fetch('/api/access/grants', { headers })
			]);

			if (usersRes.ok) {
				const usersData = await usersRes.json();
				setUsers(usersData);
			}
			if (sourcesRes.ok) {
				const mqttData = await sourcesRes.json();
				setSources(mqttData.sources || []);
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
	}, []);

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
							<span style={{ fontWeight: 500 }}>{user.username}</span>
							<span style={{
								fontSize: '0.7rem',
								padding: '2px 8px',
								borderRadius: '99px',
								background: selectedUser === user.id ? 'rgba(255,255,255,0.2)' : 'rgba(100,116,139,0.2)',
								color: selectedUser === user.id ? '#fff' : '#94a3b8'
							}}>
								{user.role}
							</span>
						</div>
					))}
				</div>

				{/* Source Assignment Panel */}
				<div style={{
					background: 'var(--card-bg, #1e293b)',
					borderRadius: '12px',
					padding: '1.25rem',
					border: '1px solid var(--card-border, rgba(255,255,255,0.06))'
				}}>
					{selectedUser === null ? (
						<div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', height: '100%', color: '#64748b' }}>
							<div style={{ textAlign: 'center' }}>
								<span className="material-symbols-rounded" style={{ fontSize: '48px', display: 'block', marginBottom: '8px' }}>person_search</span>
								<p>Select a user from the left to manage their access</p>
							</div>
						</div>
					) : users.find(u => u.id === selectedUser)?.role === 'admin' ? (
						<div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', height: '100%', color: '#64748b' }}>
							<span className="material-symbols-rounded" style={{ fontSize: '48px', color: 'var(--accent-color, #3b82f6)', marginBottom: '16px' }}>admin_panel_settings</span>
							<h3 style={{ fontSize: '1.2rem', color: 'var(--text-primary)', marginBottom: '8px' }}>Full Administrator Access</h3>
							<p style={{ textAlign: 'center', maxWidth: '400px', lineHeight: '1.5' }}>
								The user <strong>{users.find(u => u.id === selectedUser)?.username}</strong> has the admin role and automatically has access to all MQTT data sources. Individual source assignment is disabled.
							</p>
						</div>
					) : (
						<>
							<div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '1rem' }}>
								<h3 style={{ fontSize: '1rem', fontWeight: 600 }}>
									Assigned Sources for <span style={{ color: 'var(--accent-color, #3b82f6)' }}>{users.find(u => u.id === selectedUser)?.username}</span>
								</h3>
								<button
									onClick={() => saveAccess(selectedUser)}
									disabled={saving}
									style={{
										padding: '8px 20px',
										borderRadius: '8px',
										border: 'none',
										background: 'var(--accent-color, #3b82f6)',
										color: '#fff',
										fontWeight: 600,
										cursor: saving ? 'not-allowed' : 'pointer',
										opacity: saving ? 0.6 : 1,
										transition: 'opacity 0.15s'
									}}
								>
									{saving ? 'Saving...' : 'Save Changes'}
								</button>
							</div>

							{sources.length === 0 ? (
								<p style={{ color: '#64748b' }}>No MQTT sources configured.</p>
							) : (
								<div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(300px, 1fr))', gap: '0.75rem' }}>
									{sources.map(src => {
										const isChecked = (userSourceMap[selectedUser] || []).includes(src.id);
										return (
											<div
												key={src.id}
												onClick={() => toggleSourceForUser(selectedUser, src.id)}
												style={{
													padding: '14px 16px',
													borderRadius: '10px',
													border: isChecked ? '2px solid var(--accent-color, #3b82f6)' : '1px solid rgba(100,116,139,0.2)',
													background: isChecked ? 'rgba(59,130,246,0.08)' : 'transparent',
													cursor: 'pointer',
													transition: 'all 0.15s ease',
													display: 'flex',
													alignItems: 'center',
													gap: '12px'
												}}
											>
												<div style={{
													width: '22px', height: '22px',
													borderRadius: '6px',
													border: isChecked ? '2px solid var(--accent-color, #3b82f6)' : '2px solid #475569',
													background: isChecked ? 'var(--accent-color, #3b82f6)' : 'transparent',
													display: 'flex', alignItems: 'center', justifyContent: 'center',
													transition: 'all 0.15s'
												}}>
													{isChecked && <span className="material-symbols-rounded" style={{ fontSize: '16px', color: '#fff' }}>check</span>}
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

							{/* Current grants summary */}
							<div style={{ marginTop: '1.5rem', padding: '12px', borderRadius: '8px', background: 'rgba(100,116,139,0.08)' }}>
								<div style={{ fontSize: '0.8rem', color: '#94a3b8', marginBottom: '4px' }}>
									Currently assigned: {(userSourceMap[selectedUser] || []).length} source(s)
								</div>
								<div style={{ fontSize: '0.8rem', color: '#64748b' }}>
									{(userSourceMap[selectedUser] || []).length === 0
										? 'This user has no data access. They will see an empty dashboard.'
										: `Source IDs: ${(userSourceMap[selectedUser] || []).join(', ')}`
									}
								</div>
							</div>
						</>
					)}
				</div>
			</div>
		</div>
	);
}
