/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

const database = require('./database');
const sqlFile = database.sqlFile;

class UserSourceAccess {
	/**
	 * Creates the user_source_access table.
	 * @param conn the connection to use
	 * @returns {Promise.<>}
	 */
	static createTable(conn) {
		return conn.none(sqlFile('access/create_user_source_access_table.sql'));
	}

	/**
	 * Returns the MQTT source IDs a user has access to.
	 * @param {number} userId
	 * @param conn the connection to use
	 * @returns {Promise<number[]>}
	 */
	static async getSourceIdsForUser(userId, conn) {
		const rows = await conn.any(sqlFile('access/get_user_source_access.sql'), { userId });
		return rows.map(r => r.mqtt_source_id);
	}

	/**
	 * Returns the meter IDs a user is allowed to see (via source-level access).
	 * @param {number} userId
	 * @param conn the connection to use
	 * @returns {Promise<number[]>}
	 */
	static async getAllowedMeterIds(userId, conn) {
		const rows = await conn.any(sqlFile('access/get_allowed_meter_ids.sql'), { userId });
		return rows.map(r => r.id);
	}

	/**
	 * Grant a user access to an MQTT source.
	 * @param {number} userId
	 * @param {number} mqttSourceId
	 * @param {number|null} grantedBy - the admin user ID who granted access
	 * @param conn the connection to use
	 * @returns {Promise<void>}
	 */
	static async grantAccess(userId, mqttSourceId, grantedBy, conn) {
		await conn.none(
			`INSERT INTO user_source_access (user_id, mqtt_source_id, granted_by)
			 VALUES ($1, $2, $3)
			 ON CONFLICT (user_id, mqtt_source_id) DO NOTHING`,
			[userId, mqttSourceId, grantedBy]
		);
	}

	/**
	 * Revoke a user's access to an MQTT source.
	 * @param {number} userId
	 * @param {number} mqttSourceId
	 * @param conn the connection to use
	 * @returns {Promise<void>}
	 */
	static async revokeAccess(userId, mqttSourceId, conn) {
		await conn.none(
			`DELETE FROM user_source_access WHERE user_id = $1 AND mqtt_source_id = $2`,
			[userId, mqttSourceId]
		);
	}

	/**
	 * Set a user's access to exactly the specified source IDs (replaces all existing grants).
	 * @param {number} userId
	 * @param {number[]} sourceIds
	 * @param {number|null} grantedBy
	 * @param conn the connection to use
	 * @returns {Promise<void>}
	 */
	static async setAccessForUser(userId, sourceIds, grantedBy, conn) {
		await conn.none(`DELETE FROM user_source_access WHERE user_id = $1`, [userId]);
		for (const sourceId of sourceIds) {
			await UserSourceAccess.grantAccess(userId, sourceId, grantedBy, conn);
		}
	}

	/**
	 * Get all access grants (for admin listing).
	 * Returns array of { user_id, username, role, mqtt_source_id, broker_url, topic, granted_at }
	 * @param conn the connection to use
	 * @returns {Promise<Array>}
	 */
	static async getAllGrants(conn) {
		return conn.any(`
			SELECT usa.user_id, u.username, u.role,
			       usa.mqtt_source_id, ms.broker_url, ms.topic,
			       usa.granted_at
			FROM user_source_access usa
			JOIN users u ON usa.user_id = u.id
			JOIN mqtt_sources ms ON usa.mqtt_source_id = ms.id
			ORDER BY u.username, ms.id
		`);
	}

	/**
	 * Get access grants for a specific user.
	 * @param {number} userId
	 * @param conn the connection to use
	 * @returns {Promise<Array>}
	 */
	static async getGrantsForUser(userId, conn) {
		return conn.any(`
			SELECT usa.mqtt_source_id, ms.broker_url, ms.topic, usa.granted_at
			FROM user_source_access usa
			JOIN mqtt_sources ms ON usa.mqtt_source_id = ms.id
			WHERE usa.user_id = $1
			ORDER BY ms.id
		`, [userId]);
	}
}

module.exports = UserSourceAccess;
