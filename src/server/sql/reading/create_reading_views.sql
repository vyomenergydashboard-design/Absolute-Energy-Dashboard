/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

CREATE EXTENSION IF NOT EXISTS btree_gist;

/*
Simplified views that return RAW values without time-based scaling or conversions.
*/

DROP FUNCTION IF EXISTS date_trunc_up(text, timestamp) CASCADE;
DROP FUNCTION IF EXISTS date_trunc_up(text, timestamptz) CASCADE;
DROP FUNCTION IF EXISTS shrink_tsrange_to_real_readings(tsrange, integer[]) CASCADE;
DROP FUNCTION IF EXISTS shrink_tsrange_to_real_readings(tstzrange, integer[]) CASCADE;
DROP FUNCTION IF EXISTS shrink_tsrange_to_meters_by_day(tsrange, integer[]) CASCADE;
DROP FUNCTION IF EXISTS shrink_tsrange_to_meters_by_day(tstzrange, integer[]) CASCADE;
DROP FUNCTION IF EXISTS meter_line_readings_unit(integer[], integer, timestamp, timestamp, reading_line_accuracy, integer, integer) CASCADE;
DROP FUNCTION IF EXISTS meter_line_readings_unit(integer[], integer, timestamptz, timestamptz, reading_line_accuracy, integer, integer) CASCADE;
DROP FUNCTION IF EXISTS group_line_readings_unit(integer[], integer, timestamp, timestamp, reading_line_accuracy, integer) CASCADE;
DROP FUNCTION IF EXISTS group_line_readings_unit(integer[], integer, timestamptz, timestamptz, reading_line_accuracy, integer) CASCADE;
DROP FUNCTION IF EXISTS meter_bar_readings_unit(integer[], integer, integer, timestamp, timestamp) CASCADE;
DROP FUNCTION IF EXISTS meter_bar_readings_unit(integer[], integer, integer, timestamptz, timestamptz) CASCADE;
DROP FUNCTION IF EXISTS group_bar_readings_unit(integer[], integer, integer, timestamp, timestamp) CASCADE;
DROP FUNCTION IF EXISTS group_bar_readings_unit(integer[], integer, integer, timestamptz, timestamptz) CASCADE;

/*
Rounds a timestamp up to the next interval
 */
CREATE OR REPLACE FUNCTION date_trunc_up(interval_precision TEXT, ts TIMESTAMP WITH TIME ZONE)
	RETURNS TIMESTAMP WITH TIME ZONE LANGUAGE SQL
IMMUTABLE
AS $$
SELECT CASE
	 WHEN ts = date_trunc(interval_precision, ts) THEN ts
	 ELSE date_trunc(interval_precision, ts + ('1 ' || interval_precision)::INTERVAL)
	 END
$$;

/*
This takes tsrange_to_shrink which is the requested time range to plot and makes sure it does
not exceed the start/end times for the readings for the supplied meters.
 */
CREATE OR REPLACE FUNCTION shrink_tsrange_to_real_readings(tsrange_to_shrink TSTZRANGE, meter_ids INTEGER[])
	RETURNS TSTZRANGE
AS $$
DECLARE
	readings_max_tsrange TSTZRANGE;
BEGIN
	SELECT tstzrange(min(start_timestamp), max(end_timestamp)) INTO readings_max_tsrange
	FROM (readings r
		INNER JOIN unnest(meter_ids) meters(id) ON r.meter_id = meters.id);
	RETURN tsrange_to_shrink * readings_max_tsrange;
END;
$$ LANGUAGE 'plpgsql';

/*
Simplified Materialized Views that return the AVERAGE raw value for each interval.
NO time-scaling (3600/duration) is applied.
 */

CREATE MATERIALIZED VIEW IF NOT EXISTS
daily_readings_unit
	AS 
	WITH pre_split AS (
		-- 1. Readings that do NOT cross a day boundary (the vast majority)
		SELECT 
			r.meter_id,
			r.reading,
			r.start_timestamp,
			r.end_timestamp,
			date_trunc('day', r.start_timestamp) AS interval_start
		FROM readings r
		WHERE date_trunc('day', r.start_timestamp) = date_trunc('day', r.end_timestamp - INTERVAL '1 microsecond')
		
		UNION ALL
		
		-- 2. Readings that DO cross a day boundary (rare)
		SELECT 
			r.meter_id,
			r.reading,
			r.start_timestamp,
			r.end_timestamp,
			gen.interval_start
		FROM readings r
		CROSS JOIN LATERAL generate_series(
			date_trunc('day', r.start_timestamp),
			date_trunc_up('day', r.end_timestamp) - '1 day'::INTERVAL,
			'1 day'::INTERVAL
		) gen(interval_start)
		WHERE date_trunc('day', r.start_timestamp) != date_trunc('day', r.end_timestamp - INTERVAL '1 microsecond')
	)
	SELECT
		p.meter_id AS meter_id,
		(sum(p.reading * extract(EPOCH FROM (least(p.end_timestamp, p.interval_start + '1 day'::INTERVAL) - greatest(p.start_timestamp, p.interval_start)))) / 
		 sum(extract(EPOCH FROM (least(p.end_timestamp, p.interval_start + '1 day'::INTERVAL) - greatest(p.start_timestamp, p.interval_start))))) AS reading_rate,
		
		max(p.reading) as max_rate,
		min(p.reading) as min_rate,
		
		tstzrange(p.interval_start, p.interval_start + '1 day'::INTERVAL, '()') AS time_interval
	FROM pre_split p
	GROUP BY p.meter_id, p.interval_start
	ORDER BY p.interval_start, p.meter_id;

CREATE MATERIALIZED VIEW IF NOT EXISTS
hourly_readings_unit
	AS 
	WITH pre_split AS (
		-- 1. Readings that do NOT cross an hour boundary (the vast majority)
		SELECT 
			r.meter_id,
			r.reading,
			r.start_timestamp,
			r.end_timestamp,
			date_trunc('hour', r.start_timestamp) AS interval_start
		FROM readings r
		WHERE date_trunc('hour', r.start_timestamp) = date_trunc('hour', r.end_timestamp - INTERVAL '1 microsecond')
		
		UNION ALL
		
		-- 2. Readings that DO cross an hour boundary (rare)
		SELECT 
			r.meter_id,
			r.reading,
			r.start_timestamp,
			r.end_timestamp,
			gen.interval_start
		FROM readings r
		CROSS JOIN LATERAL generate_series(
			date_trunc('hour', r.start_timestamp),
			date_trunc_up('hour', r.end_timestamp) - '1 hour'::INTERVAL,
			'1 hour'::INTERVAL
		) gen(interval_start)
		WHERE date_trunc('hour', r.start_timestamp) != date_trunc('hour', r.end_timestamp - INTERVAL '1 microsecond')
	)
	SELECT
		p.meter_id AS meter_id,
		(sum(p.reading * extract(EPOCH FROM (least(p.end_timestamp, p.interval_start + '1 hour'::INTERVAL) - greatest(p.start_timestamp, p.interval_start)))) / 
		 sum(extract(EPOCH FROM (least(p.end_timestamp, p.interval_start + '1 hour'::INTERVAL) - greatest(p.start_timestamp, p.interval_start))))) AS reading_rate,

		max(p.reading) as max_rate,
		min(p.reading) as min_rate,

		tstzrange(p.interval_start, p.interval_start + '1 hour'::INTERVAL, '()') AS time_interval
	FROM pre_split p
	GROUP BY p.meter_id, p.interval_start
	ORDER BY p.interval_start, p.meter_id;

CREATE UNIQUE INDEX IF NOT EXISTS idx_unique_hourly_readings_unit ON hourly_readings_unit (meter_id, time_interval);
CREATE INDEX IF NOT EXISTS idx_hourly_readings_unit ON hourly_readings_unit USING GIST(time_interval, meter_id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_unique_daily_readings_unit ON daily_readings_unit (meter_id, time_interval);
CREATE INDEX IF NOT EXISTS idx_daily_readings_unit ON daily_readings_unit USING GIST(time_interval, meter_id);

/*
The following function returns data for plotting line graphs.
It applies CIK conversions (slope/intercept) to the raw values fetched from the views.
 */
CREATE OR REPLACE FUNCTION meter_line_readings_unit (
	meter_ids INTEGER[],
	graphic_unit_id INTEGER,
	start_stamp TIMESTAMPTZ,
	end_stamp TIMESTAMPTZ,
	point_accuracy reading_line_accuracy,
	max_raw_points INTEGER,
	max_hour_points INTEGER
)
	RETURNS TABLE(meter_id INTEGER, reading_rate FLOAT, min_rate FLOAT, max_rate FLOAT, start_timestamp TIMESTAMPTZ, end_timestamp TIMESTAMPTZ)
AS $$
DECLARE
	requested_range TSTZRANGE;
	requested_interval INTERVAL;
	requested_interval_seconds INTEGER;
	frequency INTERVAL;
	frequency_seconds INTEGER;
	current_meter_index INTEGER := 1;
	current_meter_id INTEGER;
	current_point_accuracy reading_line_accuracy;
	BEGIN
	WHILE current_meter_index <= cardinality(meter_ids) LOOP
		current_point_accuracy := point_accuracy;
		current_meter_id := meter_ids[current_meter_index];
		requested_range := shrink_tsrange_to_real_readings(tstzrange(start_stamp, end_stamp, '[]'), array_append(ARRAY[]::INTEGER[], current_meter_id));
		
		IF (current_point_accuracy = 'auto'::reading_line_accuracy) THEN
			IF (upper(requested_range) = 'infinity') THEN
				current_point_accuracy := 'daily'::reading_line_accuracy;
			ELSE
				requested_interval := upper(requested_range) - lower(requested_range);
				requested_interval_seconds := (SELECT * FROM EXTRACT(EPOCH FROM requested_interval));
				SELECT reading_frequency INTO frequency FROM meters WHERE id = current_meter_id;
				frequency_seconds := (SELECT * FROM EXTRACT(EPOCH FROM frequency));

				IF ((requested_interval_seconds / frequency_seconds <= max_raw_points) OR (frequency_seconds >= 86400)) THEN
					current_point_accuracy := 'raw'::reading_line_accuracy;
				ELSIF ((requested_interval_seconds / 3600 <= max_hour_points) AND (frequency_seconds <= 3600)) THEN
					current_point_accuracy := 'hourly'::reading_line_accuracy;
				ELSE
					current_point_accuracy := 'daily'::reading_line_accuracy;
				END IF;
			END IF;
		END IF;

		IF (current_point_accuracy = 'raw'::reading_line_accuracy) THEN
			RETURN QUERY
				SELECT r.meter_id as meter_id,
				(r.reading * c.slope + c.intercept) AS reading_rate,
				cast('NaN' AS DOUBLE PRECISION) AS min_rate,
				cast('NaN' AS DOUBLE PRECISION) as max_rate,
				r.start_timestamp,
				r.end_timestamp
				FROM (((readings r
				INNER JOIN meters m ON m.id = current_meter_id)
				INNER JOIN units u ON m.unit_id = u.id)
				INNER JOIN cik c on c.source_id = m.unit_id AND c.destination_id = graphic_unit_id)
				WHERE lower(requested_range) <= r.start_timestamp AND r.end_timestamp <= upper(requested_range) AND r.meter_id = current_meter_id
				ORDER BY r.start_timestamp ASC;
		ELSIF (current_point_accuracy = 'hourly'::reading_line_accuracy) THEN
			RETURN QUERY
				SELECT hourly.meter_id AS meter_id,
					hourly.reading_rate * c.slope + c.intercept as reading_rate,
					hourly.min_rate * c.slope + c.intercept AS min_rate,
					hourly.max_rate * c.slope + c.intercept AS max_rate,
					lower(hourly.time_interval) AS start_timestamp,
					upper(hourly.time_interval) AS end_timestamp
				FROM ((hourly_readings_unit hourly
				INNER JOIN meters m ON m.id = current_meter_id)
				INNER JOIN cik c on c.source_id = m.unit_id AND c.destination_id = graphic_unit_id)
				WHERE requested_range @> time_interval AND hourly.meter_id = current_meter_id
				ORDER BY start_timestamp ASC;
		ELSE
			RETURN QUERY
				SELECT
					daily.meter_id AS meter_id,
					daily.reading_rate * c.slope + c.intercept as reading_rate,
					daily.min_rate * c.slope + c.intercept AS min_rate,
					daily.max_rate * c.slope + c.intercept AS max_rate,
					lower(daily.time_interval) AS start_timestamp,
					upper(daily.time_interval) AS end_timestamp
				FROM ((daily_readings_unit daily
				INNER JOIN meters m ON m.id = current_meter_id)
				INNER JOIN cik c on c.source_id = m.unit_id AND c.destination_id = graphic_unit_id)
				WHERE requested_range @> time_interval AND daily.meter_id = current_meter_id
				ORDER BY start_timestamp ASC;
		END IF;
		current_meter_index := current_meter_index + 1;
	END LOOP;
END;
$$ LANGUAGE 'plpgsql';

CREATE OR REPLACE FUNCTION group_line_readings_unit (
	group_ids INTEGER[],
	graphic_unit_id INTEGER,
	start_stamp TIMESTAMPTZ,
	end_stamp TIMESTAMPTZ,
	point_accuracy reading_line_accuracy,
	max_hour_points INTEGER
)
	RETURNS TABLE(group_id INTEGER, reading_rate FLOAT, start_timestamp TIMESTAMPTZ, end_timestamp TIMESTAMPTZ)
AS $$
DECLARE
	meter_ids INTEGER[];
	requested_range TSTZRANGE;
	requested_interval INTERVAL;
	requested_interval_seconds INTEGER;
	meters_min_frequency INTERVAL;

BEGIN
	SELECT array_agg(DISTINCT gdm.meter_id) INTO meter_ids
	FROM groups_deep_meters gdm
	INNER JOIN unnest(group_ids) gids(id) ON gdm.group_id = gids.id;

	IF (point_accuracy = 'auto'::reading_line_accuracy OR point_accuracy = 'raw'::reading_line_accuracy) THEN
		requested_range := shrink_tsrange_to_real_readings(tstzrange(start_stamp, end_stamp, '[]'), meter_ids);
		IF (upper(requested_range) = 'infinity') THEN
			point_accuracy := 'daily'::reading_line_accuracy;
		ELSE
			requested_interval := upper(requested_range) - lower(requested_range);
			requested_interval_seconds := (SELECT * FROM EXTRACT(EPOCH FROM requested_interval));
			IF (requested_interval_seconds / 3600 <= max_hour_points) THEN
				point_accuracy := 'hourly'::reading_line_accuracy;
			ELSE
				point_accuracy := 'daily'::reading_line_accuracy;
			END IF;

			IF (point_accuracy = 'hourly'::reading_line_accuracy) THEN
				SELECT min(reading_frequency) INTO meters_min_frequency
				FROM (meters m
				INNER JOIN unnest(meter_ids) meters(id) ON m.id = meters.id);
				IF (EXTRACT(EPOCH FROM meters_min_frequency) > 3600) THEN
					point_accuracy = 'daily'::reading_line_accuracy;
				END IF;
			END IF;
		END IF;
	END IF;

	RETURN QUERY
		SELECT
			gdm.group_id AS group_id,
			MAX(readings.reading_rate) AS reading_rate,
			readings.start_timestamp,
			readings.end_timestamp
		FROM meter_line_readings_unit(meter_ids, graphic_unit_id, start_stamp, end_stamp, point_accuracy, -1, -1) readings
		INNER JOIN groups_deep_meters gdm ON readings.meter_id = gdm.meter_id
		INNER JOIN unnest(group_ids) gids(id) ON gdm.group_id = gids.id
		GROUP BY gdm.group_id, readings.start_timestamp, readings.end_timestamp
		ORDER BY readings.start_timestamp ASC;
END;
$$ LANGUAGE 'plpgsql';

CREATE OR REPLACE FUNCTION meter_bar_readings_unit (
	meter_ids INTEGER[],
	graphic_unit_id INTEGER,
	bar_width_minutes INTEGER,
	start_stamp TIMESTAMPTZ,
	end_stamp TIMESTAMPTZ
)
RETURNS TABLE(
	meter_id INTEGER,
	reading FLOAT,
	start_timestamp TIMESTAMP,
	end_timestamp TIMESTAMP
)
AS $$
DECLARE
	bar_width INTERVAL;
	real_tsrange TSTZRANGE;
	real_start_stamp TIMESTAMP;
	real_end_stamp TIMESTAMP;
	num_bars INTEGER;
BEGIN
	bar_width := bar_width_minutes * INTERVAL '1 minute';
	real_tsrange := shrink_tsrange_to_real_readings(tstzrange(start_stamp, end_stamp, '[]'), meter_ids);
	IF isempty(real_tsrange) THEN
		RETURN;
	END IF;

	real_start_stamp := date_trunc('hour', lower(real_tsrange)) + 
		floor((extract(minute from lower(real_tsrange)) / bar_width_minutes)) * bar_width_minutes * INTERVAL '1 minute';
	real_end_stamp := date_trunc('hour', LEAST(upper(real_tsrange), NOW())) + 
		ceil((extract(minute from LEAST(upper(real_tsrange), NOW())) / bar_width_minutes)) * bar_width_minutes * INTERVAL '1 minute';
	num_bars := floor(extract(EPOCH FROM (real_end_stamp - real_start_stamp)) / extract(EPOCH FROM bar_width));
	real_start_stamp := real_end_stamp - (num_bars * bar_width);

	RETURN QUERY
	SELECT
		r.meter_id,
		AVG(r.reading) * c.slope + c.intercept AS reading,
		bars.interval_start AS start_timestamp,
		bars.interval_start + bar_width AS end_timestamp
	FROM readings r
	INNER JOIN generate_series(real_start_stamp, real_end_stamp - bar_width, bar_width) bars(interval_start)
		ON r.start_timestamp >= bars.interval_start AND r.start_timestamp < bars.interval_start + bar_width
	INNER JOIN unnest(meter_ids) mids(id) ON r.meter_id = mids.id
	INNER JOIN meters m ON m.id = r.meter_id
	INNER JOIN cik c ON c.source_id = m.unit_id AND c.destination_id = graphic_unit_id
	GROUP BY r.meter_id, bars.interval_start, c.slope, c.intercept
	ORDER BY bars.interval_start;
END;
$$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION group_bar_readings_unit (
	group_ids INTEGER[],
	graphic_unit_id INTEGER,
	bar_width_minutes INTEGER,
	start_stamp TIMESTAMP,
	end_stamp TIMESTAMP
)
	RETURNS TABLE(group_id INTEGER, reading FLOAT, start_timestamp TIMESTAMPTZ, end_timestamp TIMESTAMPTZ)
AS $$
DECLARE
	meter_ids INTEGER[];
BEGIN
	SELECT array_agg(DISTINCT gdm.meter_id) INTO meter_ids
	FROM groups_deep_meters gdm
	INNER JOIN unnest(group_ids) gids(id) ON gdm.group_id = gids.id;

	RETURN QUERY
		SELECT
			gdm.group_id AS group_id,
			MAX(readings.reading) AS reading,
			readings.start_timestamp,
			readings.end_timestamp
		FROM meter_bar_readings_unit(meter_ids, graphic_unit_id, bar_width_minutes, start_stamp, end_stamp) readings
		INNER JOIN groups_deep_meters gdm ON readings.meter_id = gdm.meter_id
		INNER JOIN unnest(group_ids) gids(id) on gdm.group_id = gids.id
		GROUP BY gdm.group_id, readings.start_timestamp, readings.end_timestamp;
END;
$$ LANGUAGE 'plpgsql';
