-- Add standalone index on start_timestamp for faster range queries
CREATE INDEX IF NOT EXISTS idx_readings_start_timestamp ON readings(start_timestamp);

-- The primary key already covers (meter_id, start_timestamp), but 
-- an index on just start_timestamp helps queries that filter by time across all meters.
