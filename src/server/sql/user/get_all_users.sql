/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

-- This does not expose password_hash to the client
SELECT id, username, role, note, image, mobile_no, email, session_expires_at, session_duration_hours FROM users;
