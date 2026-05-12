const mqtt = require('mqtt');
const { getConnection, pgp } = require('./db');
const { log } = require('./log');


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
   ✅ FIXED UNIT DETECTION (ONLY CHANGE)
===================================================== */

function parseIdentifierMetadata(identifier) {
  const text = identifier.toLowerCase();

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

  // 🔑 Longest token wins → kWh beats kW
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

  // 🔒 DO NOT mutate existing unit
  if (row) {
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

/**
 * Batch Insert Logic
 * Buffers readings to perform multi-row inserts, reducing DB CPU and lock contention.
 */
let readingBuffer = [];
const BATCH_SIZE = 500;
const BATCH_INTERVAL = 10000; // 10 seconds

async function flushReadings() {
  if (readingBuffer.length === 0) return;

  const currentBatch = readingBuffer;
  readingBuffer = [];

  const db = getConnection();
  try {
    // Generate a multi-row insert: INSERT INTO readings (cols) VALUES (r1), (r2)...
    // We use the pg-promise helpers for best performance.
    const cs = new pgp.helpers.ColumnSet(
      ['meter_id', 'reading', 'start_timestamp', 'end_timestamp'],
      { table: 'readings' }
    );

    const query = pgp.helpers.insert(currentBatch, cs) + 
                  ' ON CONFLICT (meter_id, start_timestamp) DO NOTHING';
    
    await db.none(query);
  } catch (err) {
    log.error('MQTT Batch Insert Error:', err.message);
    // If a batch fails, we don't retry to avoid infinite loops, but we log it.
  }
}

// Ensure buffer flushes periodically
setInterval(flushReadings, BATCH_INTERVAL);

async function insertReading(meterId, value) {
  // Instead of direct insert, we push to buffer
  readingBuffer.push({
    meter_id: meterId,
    reading: value,
    // Use the same clock_timestamp logic as before
    start_timestamp: new Date(Date.now() - 1000),
    end_timestamp: new Date()
  });

  if (readingBuffer.length >= BATCH_SIZE) {
    flushReadings();
  }
  return true;
}



/* =====================================================
   MQTT SETUP AND LOGIC — MULTI-SOURCE
   Each enabled MQTT source gets its own client.
   All sources ingest simultaneously; RBAC controls
   who can *see* which data, not who ingests it.
===================================================== */

// Map<sourceId, mqttClientInstance>
const activeClients = new Map();

/**
 * Throttling logic to prevent high-frequency MQTT topics from pegged CPU.
 * Map<fullTopicPath, lastProcessedTimestamp>
 */
const topicThrottleMap = new Map();
const THROTTLE_COOLDOWN_MS = 60000; // 60 seconds — energy meters don't need sub-minute resolution

// Periodically evict stale throttle entries to prevent unbounded Map growth (memory leak)
setInterval(() => {
  const cutoff = Date.now() - THROTTLE_COOLDOWN_MS * 2;
  for (const [key, ts] of topicThrottleMap) {
    if (ts < cutoff) topicThrottleMap.delete(key);
  }
}, 5 * 60 * 1000); // Clean up every 5 minutes

/**
 * Start a single MQTT client for one source config row.
 */
function startClientForSource(config) {
  const sourceId = config.id;

  // Stop existing client for this source if any
  if (activeClients.has(sourceId)) {
    try { activeClients.get(sourceId).end(true); } catch (_) {}
    activeClients.delete(sourceId);
  }

  let brokerUrl = config.broker_url || '';
  if (!brokerUrl) return;

  // Auto-prefix mqtt:// or mqtts:// if missing
  if (!brokerUrl.includes('://')) {
    brokerUrl = (config.port === 8883 ? 'mqtts://' : 'mqtt://') + brokerUrl;
  }

  let urlObj;
  try {
    urlObj = new URL(brokerUrl);
  } catch (err) {
    console.error(`Invalid MQTT Broker URL for source ${sourceId}:`, brokerUrl);
    return;
  }

  const options = {
    host: urlObj.hostname,
    port: parseInt(urlObj.port || (urlObj.protocol === 'mqtts:' ? 8883 : 1883)),
    protocol: urlObj.protocol.replace(':', ''),
    username: config.username,
    password: config.password,
    clientId: config.client_id || `OED_MQTT_${sourceId}_` + Math.random().toString(16).substr(2, 8),
    rejectUnauthorized: false
  };

  console.log(`[Source ${sourceId}] Starting MQTT client for broker: ${options.host}:${options.port}...`);
  const client = mqtt.connect(options);

  const TOPIC = config.topic || '#';
  const filtersText = config.filters || '';
  const filterList = filtersText.split(',')
    .map(f => {
      let excludeStr = f.trim();
      if (excludeStr.startsWith('!')) excludeStr = excludeStr.substring(1).trim();
      return excludeStr.toLowerCase();
    })
    .filter(f => f.length > 0);

  const meterMap = {};

  client.on('connect', () => {
    console.log(`[Source ${sourceId}] MQTT CONNECTED to ${options.host}`);
    client.subscribe(TOPIC);
  });

  async function processPayload(data, currentKey, currentTopic) {
    if (data === null || data === undefined) return;

    if (typeof data === 'number' || (typeof data === 'string' && !isNaN(Number(data)) && data.trim() !== '')) {
      const value = Number(data);
      const fullPath = currentKey ? `${currentTopic}/${currentKey}` : currentTopic;
      const checkPath = currentKey ? currentKey : currentTopic;
      const lowerFullPath = fullPath.toLowerCase();
      const lowerCheck = checkPath.toLowerCase();

      // Check throttling - skip if this specific meter/topic was processed recently
      const now = Date.now();
      const lastTime = topicThrottleMap.get(lowerFullPath) || 0;
      if (now - lastTime < THROTTLE_COOLDOWN_MS) {
        return;
      }
      topicThrottleMap.set(lowerFullPath, now);

      // All filters are treated as exclusions (ignored prefixes) as per the UI description.
      for (const exclude of filterList) {
        if (lowerFullPath.includes(exclude) || lowerCheck.includes(exclude)) {
          return;
        }
      }

      // Simplify the identifier to "meter/tag" (last two components)
      const parts = fullPath.split('/');
      const identifier = parts.length >= 2 ? parts.slice(-2).join('/') : fullPath;

      if (!meterMap[identifier]) {
        console.log(`[Source ${sourceId}] MQTT: Registering new meter: ${identifier}`);
        meterMap[identifier] = await registerMeterIfNeeded(identifier, sourceId, fullPath);
      }
      const success = await insertReading(meterMap[identifier].id, value);
      if (!success) {
        // Cache is stale! The meter was deleted from the database out from under us.
        delete meterMap[identifier];
      }
      return;
    }

    if (Array.isArray(data)) {
      for (let i = 0; i < data.length; i++) {
        await processPayload(data[i], currentKey ? `${currentKey}[${i}]` : `[${i}]`, currentTopic);
      }
    } else if (typeof data === 'object') {
      for (const [key, val] of Object.entries(data)) {
        const newKey = currentKey ? `${currentKey}/${key}` : key;
        await processPayload(val, newKey, currentTopic);
      }
    }
  }

  let lastLogTime = 0;

  client.on('message', async (topic, message) => {
    const messageStr = message.toString();

    const nowOuter = Date.now();
    if (nowOuter - lastLogTime > 5000) {
      console.log(`\n[Source ${sourceId}] Received data from ${topic}\nPayload Preview: ${messageStr.slice(0, 150)}...\n`);
      lastLogTime = nowOuter;
    }
    let payload;

    try {
      // Handle non-standard JSON that might include 'nan' or '-nan' (case-insensitive)
      const fixedMessage = messageStr.replace(/:\s*-?nan\b/gi, ': null');
      payload = JSON.parse(fixedMessage);
    } catch {
      // If not JSON, it might be a raw number
      const num = Number(messageStr);
      if (!Number.isNaN(num)) {
        payload = num;
      } else {
        console.log(`[Source ${sourceId}] MQTT: Invalid payload on topic ${topic}: ${messageStr}`);
        return;
      }
    }

    await processPayload(payload, null, topic);
  });

  client.on('error', e => console.error(`[Source ${sourceId}] MQTT error:`, e.message));
  client.on('close', () => console.log(`[Source ${sourceId}] MQTT closed`));
  client.on('reconnect', () => console.log(`[Source ${sourceId}] MQTT reconnecting`));

  activeClients.set(sourceId, client);
}

/**
 * Connect to ALL enabled MQTT sources simultaneously.
 * Each source gets its own client. Replaces the old single-source model.
 */
async function startAllMqttClients() {
  // Stop all existing clients
  for (const [id, client] of activeClients) {
    try { client.end(true); } catch (_) {}
  }
  activeClients.clear();

  let retryCount = 0;
  const maxRetries = 30;
  let sources = [];

  while (retryCount < maxRetries) {
    try {
      const db = getConnection();
      sources = await db.any(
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

  if (sources.length === 0) {
    console.log('No MQTT sources configured. Idle.');
    return;
  }

  console.log(`Starting MQTT clients for ${sources.length} source(s)...`);
  for (const config of sources) {
    startClientForSource(config);
  }
}

// Backward-compatible alias — routes that call startMqttClient() will now restart all clients
async function startMqttClient() {
  return startAllMqttClients();
}

// Automatically start all sources on require
startAllMqttClients();

module.exports = {
  startMqttClient,
  startAllMqttClients
};
