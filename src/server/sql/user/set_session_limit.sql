/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

UPDATE users
SET session_expires_at = CASE
    WHEN ${durationHours}::int IS NULL THEN NULL
    ELSE NOW() + (${durationHours}::int * INTERVAL '1 hour')
END,
session_duration_hours = ${durationHours}
WHERE id = ${userId};
