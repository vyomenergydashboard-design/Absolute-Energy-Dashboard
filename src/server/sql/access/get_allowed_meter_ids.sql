/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

SELECT m.id FROM meters m
JOIN user_source_access usa ON m.mqtt_source_id = usa.mqtt_source_id
WHERE usa.user_id = ${userId} AND m.enabled = true;
