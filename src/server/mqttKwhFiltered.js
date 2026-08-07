const mqtt = require('mqtt');
const { getConnection } = require('./db');
const { refreshHourlyReadingViews } = require('./services/refreshHourlyReadingViews');

// Backfill timezone for existing MQTT meters that were created without one.
// Runs once at startup — safe to re-run (only updates NULL rows).
async function migrateNullTimezoneMeters() {
  try {
    const db = getConnection();
    const result = await db.result(
      `UPDATE meters
         SET default_timezone_meter = 'Asia/Kolkata'
       WHERE mqtt_source_id IS NOT NULL
         AND (default_timezone_meter IS NULL OR default_timezone_meter = '')`
    );
    if (result.rowCount > 0) {
      console.log(`MQTT: Backfilled timezone 'Asia/Kolkata' on ${result.rowCount} existing meter(s).`);
    }
  } catch (err) {
    // DB may not be ready yet on first start — mqttClient retries handle that
    console.warn('MQTT: Could not migrate meter timezones (will retry on next start):', err.message);
  }
}


/* =====================================================
   UNIT HANDLING
===================================================== */

async function getOrCreateUnit(unitName = 'unitless') {
  const db = getConnection();
  let row = await db.oneOrNone(
    `SELECT id FROM units WHERE name = $1`,
    [unitName]
  );

  if (row) return row.id;

  row = await db.one(
    `INSERT INTO units
      (name, identifier, unit_represent, type_of_unit, displayable, preferred_display)
     VALUES
      ($1, $2, 'quantity', 'unit', 'all', true)
     RETURNING id`,
    [
      unitName,
      unitName.toLowerCase().replace(/\s+|°|\/|\(|\)/g, '_')
    ]
  );

  // Add identity conversion in CIK table so OED recognises this unit as
  // compatible for graphing (unit → itself, slope 1, intercept 0).
  await db.none(
    `INSERT INTO cik (source_id, destination_id, slope, intercept)
     VALUES ($1, $1, 1, 0)
     ON CONFLICT DO NOTHING`,
    [row.id]
  );

  return row.id;
}

/* =====================================================
   UNIT DETECTION
===================================================== */

function parseIdentifierMetadata(identifier) {
  const text = identifier.toLowerCase();

  if (text.includes('thd') || text.includes('unbalanced')) {
    return {
      unit: '%',
      meterType: 'other',
      displayName: identifier
    };
  }

  const UNIT_TOKENS = [
    // ENERGY (longest wins)
    { token: 'kvarh', unit: 'kVArh' },
    { token: 'kvah', unit: 'kVAh' },
    { token: 'kwh', unit: 'kWh' },

    // POWER
    { token: 'kvar', unit: 'kVAr' },
    { token: 'kva', unit: 'kVA' },
    { token: 'kw', unit: 'kW' },

    // ELECTRICAL
    { token: 'voltage', unit: 'V' },
    { token: 'current', unit: 'A' },
    { token: 'freq', unit: 'Hz' },

    // OTHER
    { token: 'pf', unit: 'PF' },
    { token: 'thd', unit: '%' },
    { token: 'unbalanced', unit: '%' },
    { token: 'temp', unit: '°C' },
    { token: 'flow', unit: 'm³/h' },
    { token: 'pressure', unit: 'Pa' },
    { token: 'level', unit: 'level' },
    { token: 'status', unit: 'status' },
    { token: 'running', unit: 'status' }
  ];

  const matches = UNIT_TOKENS.filter(u => text.includes(u.token));

  if (matches.length === 0) {
    return {
      unit: 'unitless',
      meterType: 'other',
      displayName: identifier
    };
  }

  // Longest token wins → kWh beats kW
  matches.sort((a, b) => b.token.length - a.token.length);

  return {
    unit: matches[0].unit,
    meterType: 'other',
    displayName: identifier
  };
}

/* =====================================================
   METER REGISTRATION
===================================================== */

async function registerMeterIfNeeded(identifier, sourceId, fullPath = null) {
  const db = getConnection();

  // 1. Check if the simplified identifier already exists FOR THIS SOURCE
  let row = await db.oneOrNone(
    `SELECT id, unit_id, meter_type, logical_meter_id FROM meters WHERE identifier = $1 AND mqtt_source_id = $2`,
    [identifier, sourceId]
  );

  // 2. If not found, check if the full path exists for this source (Handle Migration)
  if (!row && fullPath && fullPath !== identifier) {
    row = await db.oneOrNone(
      `SELECT id, unit_id, meter_type, logical_meter_id FROM meters WHERE identifier = $1 AND mqtt_source_id = $2`,
      [fullPath, sourceId]
    );

    if (row) {
      console.log(`MQTT: Migrating meter identifier for ID ${row.id}: ${fullPath} -> ${identifier}`);
      await db.none(
        `UPDATE meters SET identifier = $1 WHERE id = $2`,
        [identifier, row.id]
      );
      // Fall through to return the updated row
    }
  }

  // DO NOT mutate existing unit — but DO re-enable if it was previously filtered out
  if (row) {
    // If the meter is currently hidden (was previously filtered), restore it.
    // This is safe because processPayload only calls us AFTER the message has
    // already passed the active filterList — so the filter for this identifier
    // has been cleared.
    const needsRestore = await db.oneOrNone(
      `SELECT id FROM meters WHERE id = $1 AND (enabled = false OR displayable = false)`,
      [row.id]
    );
    if (needsRestore) {
      await db.none(
        `UPDATE meters SET enabled = true, displayable = true WHERE id = $1`,
        [row.id]
      );
      console.log(`MQTT: Re-enabled previously-filtered meter: ${identifier} (id=${row.id})`);
    }
    return row;
  }

  const metadata = parseIdentifierMetadata(identifier);
  const unitId = await getOrCreateUnit(metadata.unit);

  // Retain connection to the physical meter across topic changes
  const prev = await db.oneOrNone(
    `SELECT logical_meter_id FROM meters WHERE identifier = $1 AND logical_meter_id IS NOT NULL LIMIT 1`,
    [identifier]
  );
  const logicalMeterId = prev ? prev.logical_meter_id : identifier;

  return await db.one(
    `INSERT INTO meters
      (name, identifier, enabled, displayable,
       meter_type, unit_id, default_graphic_unit, reading_frequency,
       mqtt_source_id, logical_meter_id, default_timezone_meter)
     VALUES
      ($1, $2, true, true, $3, $4, $4, '00:15:00', $5, $6, 'Asia/Kolkata')
     RETURNING id, unit_id, meter_type, logical_meter_id`,
    [identifier, identifier, metadata.meterType, unitId, sourceId, logicalMeterId]
  );
}


/* =====================================================
   READINGS
===================================================== */

function parseMsgTimestamp(val) {
  if (val === null || val === undefined) return null;
  
  if (typeof val === 'number') {
    const ms = val < 30000000000 ? val * 1000 : val;
    const d = new Date(ms);
    return isNaN(d.getTime()) ? null : d;
  }
  
  if (typeof val === 'string') {
    const d = new Date(val);
    if (!isNaN(d.getTime())) {
      return d;
    }
    
    const num = Number(val);
    if (!isNaN(num)) {
      const ms = num < 30000000000 ? num * 1000 : num;
      const d2 = new Date(ms);
      return isNaN(d2.getTime()) ? null : d2;
    }
  }
  
  return null;
}

const { sendPfAlertNotification } = require('./services/pfAlertMailer');

async function insertReading(meterId, value, timestamp = null) {
  const db = getConnection();
  try {
    if (timestamp) {
      const startTs = new Date(timestamp);
      const endTs = new Date(startTs.getTime() + 1000);
      await db.none(
        `INSERT INTO readings
          (meter_id, reading, start_timestamp, end_timestamp)
         VALUES
          ($1, $2, $3, $4)
         ON CONFLICT (meter_id, start_timestamp) DO NOTHING`,
        [meterId, value, startTs, endTs]
      );
    } else {
      await db.none(
        `INSERT INTO readings
          (meter_id, reading, start_timestamp, end_timestamp)
         VALUES
          ($1, $2,
           clock_timestamp() - INTERVAL '1 second',
           clock_timestamp())
         ON CONFLICT (meter_id, start_timestamp) DO NOTHING`,
        [meterId, value]
      );
    }

    // Check for Low Power Factor alert trigger (< 0.95)
    if (typeof value === 'number' && value > 0 && value < 0.95) {
      checkAndSendPfAlert(db, meterId, value, timestamp).catch(() => {});
    }

    return true;
  } catch (err) {
    if (err.message && err.message.includes('foreign key constraint "readings_meter_id_fkey"')) {
      console.warn(`MQTT Warning: Failed to insert reading. Meter ID ${meterId} no longer exists in database. Cache invalidated.`);
      return false;
    }
    throw err;
  }
}

async function checkAndSendPfAlert(db, meterId, value, timestamp) {
  try {
    const settingsRow = await db.oneOrNone(`SELECT value FROM global_settings WHERE key = 'dashboard_settings'`);
    if (!settingsRow || !settingsRow.value) return;
    const settings = typeof settingsRow.value === 'string' ? JSON.parse(settingsRow.value) : settingsRow.value;

    // Respect user's enable/disable toggle for PF email alerts
    if (settings.pfAlertEnabled === false) return;

    const threshold = Number(settings.lowPfThreshold) || 0.95;

    const meterRow = await db.oneOrNone(`SELECT id, name, identifier FROM meters WHERE id = $1`, [meterId]);
    if (!meterRow) return;

    const meterName = meterRow.name || meterRow.identifier || '';
    // Strict regex matching Power Factor meter identifiers (e.g. PF1, PF2, PF_Avg, Power_Factor) while excluding kW, kVA, kVAR, Voltage, Current, etc.
    const isPfIdentifier = /(?:^|[^a-z0-9])pf(?:[0-9_]|$)|power_?factor/i.test(meterName);
    const isTargetMeter = (settings.reportPfMeterId && settings.reportPfMeterId === meterId) || isPfIdentifier;

    if (!isTargetMeter) return;

    // Sustained evaluation interval: check average PF over configured interval (default 15 mins)
    const intervalMinutes = Number(settings.pfAlertIntervalMinutes) || 15;
    let evalPf = value;
    let evalDetails = `Instantaneous: ${value.toFixed(3)}`;

    if (intervalMinutes > 1) {
      const windowStart = new Date(Date.now() - intervalMinutes * 60 * 1000);
      const agg = await db.oneOrNone(
        `SELECT AVG(reading) as avg_pf, COUNT(id) as cnt, MIN(reading) as min_pf 
         FROM readings 
         WHERE meter_id = $1 AND start_timestamp >= $2`,
        [meterId, windowStart]
      );

      if (agg && Number(agg.cnt) >= 1) {
        evalPf = Number(agg.avg_pf);
        evalDetails = `${intervalMinutes}-Min Avg: ${evalPf.toFixed(3)} (Min: ${Number(agg.min_pf).toFixed(3)}, ${agg.cnt} samples)`;
      }
    }

    // Only send alert if the evaluated interval average power factor is sustained below threshold
    if (evalPf < threshold) {
      const recipient = settings.pfAlertRecipientEmail || settings.reportRecipientEmail;
      const cooldownMinutes = Number(settings.pfAlertCooldownMinutes) || 30;
      await sendPfAlertNotification(
        meterName, 
        meterId, 
        evalPf, 
        threshold, 
        recipient, 
        timestamp || new Date(), 
        cooldownMinutes, 
        intervalMinutes, 
        evalDetails
      );
    }
  } catch (_) {
    // Ignore alert check failure quietly
  }
}


/* =====================================================
   MQTT SETUP AND LOGIC
===================================================== */

// Keep track of active connections
const activeClients = new Map(); // key: sourceId, value: { client, config }
let refreshTimer = null;
let hasNewReadings = false;
let isRefreshing = false;

async function processPayload(data, currentKey, currentTopic, sourceId, filterList, meterMap, msgTimestamp = null) {
  if (data === null || data === undefined) return;

  if (typeof data === 'number' || (typeof data === 'string' && !isNaN(Number(data)) && data.trim() !== '')) {
    const rawValue = Number(data);
    const fullPath = currentKey ? `${currentTopic}/${currentKey}` : currentTopic;
    const checkPath = currentKey ? currentKey : currentTopic;
    const lowerFullPath = fullPath.toLowerCase();
    const lowerCheck = checkPath.toLowerCase();

    // Check if the current leaf key itself is a timestamp key.
    // E.g., if the key contains 'timestamp' or 'time', or is 'ts' or 'date', we skip it.
    const pathParts = currentKey ? currentKey.split('/') : [];
    const lastPart = pathParts.length > 0 ? pathParts[pathParts.length - 1].toLowerCase() : '';
    if (
      lastPart === 'timestamp' ||
      lastPart === 'ts' ||
      lastPart === 'time' ||
      lastPart === 'date' ||
      lastPart.includes('timestamp') ||
      lastPart.includes('time')
    ) {
      return;
    }

    // Block-list: skip topics matching any exclusion filter
    const pathSegments = lowerFullPath.split('/');
    const checkSegments = lowerCheck.split('/');
    for (const exclude of filterList) {
      if (exclude.endsWith('/')) {
        const cleanExclude = exclude.slice(0, -1);
        if (pathSegments.includes(cleanExclude) || checkSegments.includes(cleanExclude)) {
          return;
        }
      } else {
        if (lowerFullPath.includes(exclude) || lowerCheck.includes(exclude)) {
          return;
        }
      }
    }

    // Simplify the identifier to "meter/tag" (last two path components)
    const parts = fullPath.split('/');
    const identifier = parts.length >= 2 ? parts.slice(-2).join('/') : fullPath;

    const isNewMeter = !meterMap[identifier];
    if (isNewMeter) {
      console.log(`MQTT (Source ID ${sourceId}): Registering new meter: ${identifier}`);
      meterMap[identifier] = await registerMeterIfNeeded(identifier, sourceId, fullPath);
      // Notify frontend that meter list has changed (new or re-enabled meter)
      try {
        const mqttEmitter = require('./services/mqttEmitter');
        mqttEmitter.emit('new_meter');
      } catch (_) {}
    }

    const success = await insertReading(meterMap[identifier].id, rawValue, msgTimestamp);

    if (!success) {
      // Cache is stale — meter was deleted from DB
      delete meterMap[identifier];
    } else {
      hasNewReadings = true;
    }
    return;
  }

  if (Array.isArray(data)) {
    for (let i = 0; i < data.length; i++) {
      await processPayload(data[i], currentKey ? `${currentKey}[${i}]` : `[${i}]`, currentTopic, sourceId, filterList, meterMap, msgTimestamp);
    }
  } else if (typeof data === 'object') {
    // 1. Detect if this object contains a timestamp property at its level
    let foundTsVal = null;
    let foundTsKey = null;
    
    // We search for standard timestamp keys
    const TS_KEYS = ['start_timestamp', 'end_timestamp', 'flexem_timestamp', 'timestamp', 'time', 'epoch'];
    for (const tk of TS_KEYS) {
      const actualKey = Object.keys(data).find(k => k.toLowerCase() === tk);
      if (actualKey !== undefined) {
        const parsed = parseMsgTimestamp(data[actualKey]);
        if (parsed !== null) {
          foundTsVal = parsed;
          foundTsKey = actualKey;
          break;
        }
      }
    }
    
    // Suffix checks if no exact match found
    if (foundTsVal === null) {
      for (const [k, v] of Object.entries(data)) {
        const lowerK = k.toLowerCase();
        if (lowerK.includes('timestamp') || lowerK.includes('time')) {
          const parsed = parseMsgTimestamp(v);
          if (parsed !== null) {
            foundTsVal = parsed;
            foundTsKey = k;
            break;
          }
        }
      }
    }

    const currentMsgTimestamp = foundTsVal !== null ? foundTsVal : msgTimestamp;

    // 2. Process all keys, skipping the detected timestamp key (or any timestamp key)
    for (const [key, val] of Object.entries(data)) {
      if (key === foundTsKey) continue;
      
      const lowerKey = key.toLowerCase();
      if (lowerKey === 'start_timestamp' || lowerKey === 'end_timestamp' || lowerKey === 'flexem_timestamp' || lowerKey === 'timestamp' || lowerKey === 'epoch') {
        continue;
      }

      const newKey = currentKey ? `${currentKey}/${key}` : key;
      await processPayload(val, newKey, currentTopic, sourceId, filterList, meterMap, currentMsgTimestamp);
    }
  }
}

async function startMqttClient() {
  let retryCount = 0;
  const maxRetries = 30;
  let dbSources = [];

  while (retryCount < maxRetries) {
    try {
      const db = getConnection();
      // Fetch all sources that have broker_url configured (non-disabled)
      dbSources = await db.any(
        `SELECT * FROM mqtt_sources WHERE broker_url IS NOT NULL AND broker_url != '' ORDER BY id ASC`
      );
      break;
    } catch (err) {
      const msg = err.message || String(err);
      if (msg.includes('starting up') || msg.includes('not yet accepting connections') || msg.includes('ECONNREFUSED')) {
        console.log(`Database not ready for MQTT config (attempt ${retryCount + 1}/${maxRetries}), waiting...`);
        await new Promise(r => setTimeout(r, 5000));
        retryCount++;
      } else {
        throw err;
      }
    }
  }

  // Backfill timezone on all existing MQTT meters that have NULL timezone
  await migrateNullTimezoneMeters();

  // 1. Stop and remove clients that are no longer in dbSources or whose config has changed
  for (const [sourceId, entry] of activeClients.entries()) {
    const dbSource = dbSources.find(s => s.id === sourceId);
    if (!dbSource) {
      console.log(`MQTT: Stopping client for source ID ${sourceId} (disabled/removed)...`);
      entry.client.end(true);
      activeClients.delete(sourceId);
    } else {
      // Check if config changed
      const configChanged = 
        entry.config.broker_url !== dbSource.broker_url ||
        entry.config.topic !== dbSource.topic ||
        entry.config.client_id !== dbSource.client_id ||
        entry.config.username !== dbSource.username ||
        entry.config.password !== dbSource.password ||
        entry.config.filters !== dbSource.filters;
      
      if (configChanged) {
        console.log(`MQTT: Stopping client for source ID ${sourceId} due to configuration changes...`);
        entry.client.end(true);
        activeClients.delete(sourceId);
      }
    }
  }

  // 2. Start clients for new or config-changed sources
  for (const config of dbSources) {
    if (activeClients.has(config.id)) {
      // Already running with correct config, skip
      continue;
    }

    const sourceId = config.id;
    let brokerUrl = config.broker_url || '';

    // Auto-prefix mqtt:// or mqtts:// if missing
    if (!brokerUrl.includes('://')) {
      brokerUrl = (config.port === 8883 ? 'mqtts://' : 'mqtt://') + brokerUrl;
    }

    if (!brokerUrl) continue;

    let urlObj;
    try {
      urlObj = new URL(brokerUrl);
    } catch (err) {
      console.error(`Invalid MQTT Broker URL for source ${sourceId}:`, brokerUrl);
      continue;
    }

    const options = {
      host: urlObj.hostname,
      port: parseInt(urlObj.port || (urlObj.protocol === 'mqtts:' ? 8883 : 1883)),
      protocol: urlObj.protocol.replace(':', ''),
      username: config.username,
      password: config.password,
      clientId: config.client_id || 'OED_MQTT_Client_' + sourceId + '_' + Math.random().toString(16).substr(2, 8),
      rejectUnauthorized: false
    };

    console.log(`Starting MQTT client for source ID ${sourceId} (${options.host}:${options.port})...`);
    const client = mqtt.connect(options);

    const TOPIC = config.topic || '#';
    const filtersText = config.filters || '';

    // Filters prefixed with '!' are exclusions — strip the '!' and treat as a block-list.
    const filterList = filtersText
      .split(',')
      .map(f => {
        let s = f.trim();
        if (s.startsWith('!')) s = s.substring(1).trim();
        return s.toLowerCase();
      })
      .filter(f => f.length > 0);

    const meterMap = {};
    let lastLogTime = 0;

    client.on('connect', () => {
      console.log(`MQTT CONNECTED (Source ID ${sourceId}) to`, options.host);
      client.subscribe(TOPIC);
    });

    client.on('message', async (topic, message) => {
      const messageStr = message.toString();

      const nowOuter = Date.now();
      if (nowOuter - lastLogTime > 5000) {
        if (process.env.OED_PRODUCTION !== 'yes') {
          console.log(`\n[MQTT DEBUG] [Source ID ${sourceId}] Received data from ${topic}\nPayload Preview: ${messageStr.slice(0, 150)}...\n`);
        }
        lastLogTime = nowOuter;
      }

      let payload;
      try {
        const fixedMessage = messageStr.replace(/:\s*-?nan\b/gi, ': null');
        payload = JSON.parse(fixedMessage);
      } catch {
        const num = Number(messageStr);
        if (!Number.isNaN(num)) {
          payload = num;
        } else {
          console.log(`MQTT (Source ID ${sourceId}): Received invalid payload on topic ${topic}`);
          return;
        }
      }

      await processPayload(payload, null, topic, sourceId, filterList, meterMap);

      if (hasNewReadings) {
        const mqttEmitter = require('./services/mqttEmitter');
        mqttEmitter.emit('new_reading');
      }
    });

    client.on('error', e => console.error(`MQTT client (Source ID ${sourceId}) error:`, e.message));
    client.on('close', () => console.log(`MQTT client (Source ID ${sourceId}) closed`));
    client.on('reconnect', () => console.log(`MQTT client (Source ID ${sourceId}) reconnecting`));

    // Store in activeClients map
    activeClients.set(sourceId, { client, config });
  }

  // 3. Manage the global view refresh timer
  let envInterval = parseInt(process.env.OED_MQTT_REFRESH_INTERVAL, 10);
  if (isNaN(envInterval) || envInterval <= 0) {
    envInterval = 900000; // 15 minutes default
  } else if (envInterval < 1000) {
    envInterval = envInterval * 1000; // Convert seconds to milliseconds
  }
  const REFRESH_INTERVAL = Math.max(300000, envInterval);

  if (activeClients.size > 0 && !refreshTimer) {
    console.log(`Starting global MQTT view refresh timer (Interval: ${REFRESH_INTERVAL}ms)...`);
    refreshTimer = setInterval(async () => {
      if (!hasNewReadings) {
        return;
      }
      if (isRefreshing) {
        console.log('MQTT: Skipping view refresh, previous refresh still in progress.');
        return;
      }
      isRefreshing = true;
      try {
        await refreshHourlyReadingViews();
        hasNewReadings = false;
      } catch (err) {
        console.error('refreshHourlyReadingViews timer error:', err);
      } finally {
        isRefreshing = false;
      }
    }, REFRESH_INTERVAL);
  } else if (activeClients.size === 0 && refreshTimer) {
    console.log('No active MQTT sources. Stopping global view refresh timer.');
    clearInterval(refreshTimer);
    refreshTimer = null;
  }
}

// Automatically start on require
if (process.env.NODE_ENV !== 'test') {
  startMqttClient();
}

module.exports = {
  startMqttClient,
  processPayload,
  insertReading
};
