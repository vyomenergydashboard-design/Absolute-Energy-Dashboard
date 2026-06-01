/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

-- One-time migration: add session limit columns to the users table.
-- Safe to run multiple times due to IF NOT EXISTS.
ALTER TABLE users
  ADD COLUMN IF NOT EXISTS session_expires_at TIMESTAMPTZ DEFAULT NULL,
  ADD COLUMN IF NOT EXISTS session_duration_hours INT DEFAULT NULL;
