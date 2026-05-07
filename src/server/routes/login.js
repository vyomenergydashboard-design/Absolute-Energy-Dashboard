/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

const express = require('express');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const User = require('../models/User');
const secretToken = require('../config').secretToken;
const validate = require('jsonschema').validate;
const { log } = require('../log');
const { getConnection } = require('../db');
const { credentialsRequestValidationMiddleware } = require('./authenticator');
const { sendLoginNotification } = require('../services/loginMailer');
const UserSourceAccess = require('../models/UserSourceAccess');

const router = express.Router();

/**
 * Authenticate users and return a JSON Web Token with their user ID.
 * @param {String} username
 * @param {String} Password
 */
router.post('/', credentialsRequestValidationMiddleware, async (req, res) => {
	const validParams = {
		type: 'object',
		maxProperties: 2,
		required: ['username', 'password'],
		properties: {
			username: {
				type: 'string',
				minLength: 3,
				maxLength: 254
			},
			password: {
				type: 'string',
				minLength: 8,
				maxLength: 128
			}
		}
	};

	if (!validate(req.body, validParams).valid) {
		res.sendStatus(400);
	} else {
		const conn = getConnection();
		try {
			log.info(`Attempting login for user: ${req.body.username}`);
			const user = await User.getByUsername(req.body.username, conn);
			let isValid;
			if (user === null) {
				// User did not exist so return false.
				isValid = false;
			} else {
				isValid = await bcrypt.compare(req.body.password, user.passwordHash);
			}
			if (isValid) {
				const token = jwt.sign({ data: user.id }, secretToken, { expiresIn: 86400 });

				// RBAC: fetch user's allowed MQTT source IDs
				let allowedSourceIds = [];
				if (user.role === 'admin') {
					// Admin sees all sources
					const allSources = await conn.any(`SELECT id FROM mqtt_sources WHERE broker_url IS NOT NULL AND broker_url != ''`);
					allowedSourceIds = allSources.map(r => r.id);
				} else {
					allowedSourceIds = await UserSourceAccess.getSourceIdsForUser(user.id, conn);
				}

				res.json({ token: token, username: user.username, role: user.role, note: user.note || '', image: user.image || '', email: user.email || '', allowedSourceIds: allowedSourceIds });
				// Send login notification email (non-blocking)
				const clientIp = req.headers['x-forwarded-for'] || req.socket.remoteAddress || 'unknown';
				sendLoginNotification(user.username, user.role, clientIp, new Date()).catch(() => {});
			} else {
				throw new Error('Unauthorized password');
			}
		} catch (err) {
			if (err.message === 'Unauthorized password' || err.message === 'No data returned from the query.') {
				res.status(401).send({ text: 'Not authorized' });
			} else {
				log.error(`Unable to check user password for ${req.body.username}`, err);
				res.status(500).send({ text: 'Internal Server Error' });
			}
		}
	}
});

module.exports = router;
