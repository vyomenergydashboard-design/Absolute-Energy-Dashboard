/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

const express = require('express');
const jwt = require('jsonwebtoken');
const { getConnection } = require('../db');
const { adminAuthMiddleware, optionalAuthMiddleware } = require('./authenticator');
const UserSourceAccess = require('../models/UserSourceAccess');
const User = require('../models/User');
const secretToken = require('../config').secretToken;
const { log } = require('../log');

const router = express.Router();

/* ─────────────────────────────────────────────
   GET /api/access/grants — list ALL grants (admin only)
   ───────────────────────────────────────────── */
router.get('/grants', adminAuthMiddleware('view access grants'), async (req, res) => {
	try {
		const conn = getConnection();
		const grants = await UserSourceAccess.getAllGrants(conn);
		res.json(grants);
	} catch (err) {
		log.error('Error fetching access grants:', err);
		res.status(500).json({ error: 'Internal Server Error' });
	}
});

/* ─────────────────────────────────────────────
   GET /api/access/user/:id — get grants for a user (admin only)
   ───────────────────────────────────────────── */
router.get('/user/:id', adminAuthMiddleware('view user access'), async (req, res) => {
	try {
		const conn = getConnection();
		const userId = parseInt(req.params.id, 10);
		const grants = await UserSourceAccess.getGrantsForUser(userId, conn);
		const sourceIds = grants.map(g => g.mqtt_source_id);
		res.json({ userId, sourceIds, grants });
	} catch (err) {
		log.error('Error fetching user access:', err);
		res.status(500).json({ error: 'Internal Server Error' });
	}
});

/* ─────────────────────────────────────────────
   POST /api/access/set — set a user's source access (admin only)
   Body: { userId: number, sourceIds: number[] }
   ───────────────────────────────────────────── */
router.post('/set', adminAuthMiddleware('set user access'), async (req, res) => {
	try {
		const conn = getConnection();
		const { userId, sourceIds } = req.body;

		if (!userId || !Array.isArray(sourceIds)) {
			return res.status(400).json({ error: 'userId and sourceIds[] are required' });
		}

		// Get the admin's user ID from the token
		const token = req.headers.token || req.body.token || req.query.token;
		let grantedBy = null;
		try {
			const decoded = jwt.verify(token, secretToken);
			grantedBy = decoded.data;
		} catch (_) { /* proceed without grantedBy */ }

		await UserSourceAccess.setAccessForUser(userId, sourceIds, grantedBy, conn);

		res.json({ success: true, userId, sourceIds });
	} catch (err) {
		log.error('Error setting user access:', err);
		res.status(500).json({ error: 'Internal Server Error' });
	}
});

/* ─────────────────────────────────────────────
   POST /api/access/grant — grant access to a single source (admin only)
   Body: { userId: number, sourceId: number }
   ───────────────────────────────────────────── */
router.post('/grant', adminAuthMiddleware('grant source access'), async (req, res) => {
	try {
		const conn = getConnection();
		const { userId, sourceId } = req.body;

		if (!userId || !sourceId) {
			return res.status(400).json({ error: 'userId and sourceId are required' });
		}

		const token = req.headers.token || req.body.token || req.query.token;
		let grantedBy = null;
		try {
			const decoded = jwt.verify(token, secretToken);
			grantedBy = decoded.data;
		} catch (_) { /* proceed without */ }

		await UserSourceAccess.grantAccess(userId, sourceId, grantedBy, conn);
		res.json({ success: true });
	} catch (err) {
		log.error('Error granting access:', err);
		res.status(500).json({ error: 'Internal Server Error' });
	}
});

/* ─────────────────────────────────────────────
   POST /api/access/revoke — revoke access to a single source (admin only)
   Body: { userId: number, sourceId: number }
   ───────────────────────────────────────────── */
router.post('/revoke', adminAuthMiddleware('revoke source access'), async (req, res) => {
	try {
		const conn = getConnection();
		const { userId, sourceId } = req.body;

		if (!userId || !sourceId) {
			return res.status(400).json({ error: 'userId and sourceId are required' });
		}

		await UserSourceAccess.revokeAccess(userId, sourceId, conn);
		res.json({ success: true });
	} catch (err) {
		log.error('Error revoking access:', err);
		res.status(500).json({ error: 'Internal Server Error' });
	}
});

/* ─────────────────────────────────────────────
   GET /api/access/my-meters — get the logged-in user's allowed meter IDs
   Works for any authenticated user (not admin-only)
   ───────────────────────────────────────────── */
router.get('/my-meters', optionalAuthMiddleware, async (req, res) => {
	try {
		const conn = getConnection();
		const token = req.headers.token || req.body.token || req.query.token;

		if (!token || !req.hasValidAuthToken) {
			// Not logged in → return all enabled meters (public access, same as before)
			const rows = await conn.any(`SELECT id FROM meters WHERE enabled = true`);
			return res.json({ meterIds: rows.map(r => r.id), sourceIds: [], isFiltered: false });
		}

		let decoded;
		try {
			decoded = jwt.verify(token, secretToken);
		} catch (_) {
			const rows = await conn.any(`SELECT id FROM meters WHERE enabled = true`);
			return res.json({ meterIds: rows.map(r => r.id), sourceIds: [], isFiltered: false });
		}

		const userId = decoded.data;
		const user = await User.getByID(userId, conn);

		// Admin gets everything
		if (user.role === User.role.ADMIN) {
			const rows = await conn.any(`SELECT id FROM meters WHERE enabled = true`);
			const sourceRows = await conn.any(`SELECT id FROM mqtt_sources WHERE broker_url IS NOT NULL AND broker_url != ''`);
			return res.json({
				meterIds: rows.map(r => r.id),
				sourceIds: sourceRows.map(r => r.id),
				isFiltered: false
			});
		}

		// Regular user — filter by access
		const sourceIds = await UserSourceAccess.getSourceIdsForUser(userId, conn);
		if (sourceIds.length === 0) {
			return res.json({ meterIds: [], sourceIds: [], isFiltered: true });
		}

		const meterIds = await UserSourceAccess.getAllowedMeterIds(userId, conn);
		res.json({ meterIds, sourceIds, isFiltered: true });
	} catch (err) {
		log.error('Error fetching user meters:', err);
		res.status(500).json({ error: 'Internal Server Error' });
	}
});

/* ─────────────────────────────────────────────
   GET /api/access/role-permissions — get configured role permissions
   ───────────────────────────────────────────── */
const DEFAULT_PERMISSIONS = {
    csv: { dashboard: true, charts: true, groups: false, meters: false, geotag: false, users: false, logmsg: false, reports: false, 'report-log': false, mqtt: false, access: false, admin: false },
    export: { dashboard: true, charts: true, groups: true, meters: true, geotag: false, users: false, logmsg: false, reports: false, 'report-log': false, mqtt: false, access: false, admin: false },
    obvius: { dashboard: true, charts: true, groups: true, meters: true, geotag: false, users: false, logmsg: false, reports: false, 'report-log': false, mqtt: false, access: false, admin: false },
    viewer: { dashboard: true, charts: true, groups: true, meters: true, geotag: false, users: false, logmsg: false, reports: false, 'report-log': false, mqtt: false, access: false, admin: false },
    manager: { dashboard: true, charts: true, groups: true, meters: true, geotag: false, users: false, logmsg: false, reports: true, 'report-log': true, mqtt: false, access: false, admin: false }
};

router.get('/role-permissions', async (req, res) => {
    try {
        const db = getConnection();
        const row = await db.oneOrNone("SELECT value FROM global_settings WHERE key = 'role_permissions'");
        if (row && row.value) {
            return res.json(typeof row.value === 'string' ? JSON.parse(row.value) : row.value);
        }
        res.json(DEFAULT_PERMISSIONS);
    } catch (e) {
        log.error('Error getting role permissions:', e);
        res.status(500).json({ error: 'Internal Server Error' });
    }
});

/* ─────────────────────────────────────────────
   POST /api/access/role-permissions — save custom role permissions
   ───────────────────────────────────────────── */
router.post('/role-permissions', adminAuthMiddleware('save role permissions'), async (req, res) => {
    try {
        const db = getConnection();
        const permissions = req.body;
        await db.none(`
            INSERT INTO global_settings (key, value) VALUES ('role_permissions', $1)
            ON CONFLICT (key) DO UPDATE SET value = $1
        `, [JSON.stringify(permissions)]);
        res.json({ success: true });
    } catch (e) {
        log.error('Error saving role permissions:', e);
        res.status(500).json({ error: 'Internal Server Error' });
    }
});

/* ─────────────────────────────────────────────
   GET /api/access/user-permissions — get user-specific permissions overrides
   ───────────────────────────────────────────── */
router.get('/user-permissions', async (req, res) => {
    try {
        const db = getConnection();
        const row = await db.oneOrNone("SELECT value FROM global_settings WHERE key = 'user_permissions'");
        if (row && row.value) {
            return res.json(typeof row.value === 'string' ? JSON.parse(row.value) : row.value);
        }
        res.json({});
    } catch (e) {
        log.error('Error getting user permissions overrides:', e);
        res.status(500).json({ error: 'Internal Server Error' });
    }
});

/* ─────────────────────────────────────────────
   POST /api/access/user-permissions — save user-specific permissions overrides
   ───────────────────────────────────────────── */
router.post('/user-permissions', adminAuthMiddleware('save user permissions overrides'), async (req, res) => {
    try {
        const db = getConnection();
        const permissions = req.body;
        await db.none(`
            INSERT INTO global_settings (key, value) VALUES ('user_permissions', $1)
            ON CONFLICT (key) DO UPDATE SET value = $1
        `, [JSON.stringify(permissions)]);
        res.json({ success: true });
    } catch (e) {
        log.error('Error saving user permissions overrides:', e);
        res.status(500).json({ error: 'Internal Server Error' });
    }
});

module.exports = router;
