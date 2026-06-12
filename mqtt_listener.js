/**
 * MQTT Raw Listener Utility
 * A basic standalone program to connect to an MQTT broker and print raw messages in the console.
 * 
 * Usage:
 *   1. Automatic (attempts to read from active DB source config):
 *      node mqtt_listener.js
 * 
 *   2. Manual / Standalone (pass arguments directly):
 *      node mqtt_listener.js <broker_url> [topic] [username] [password]
 *      e.g.: node mqtt_listener.js mqtt://localhost:1883 "#"
 */

const mqtt = require('mqtt');
const path = require('path');

// Try loading environment variables
try {
  require('dotenv').config({ path: path.join(__dirname, '.env') });
} catch (e) {
  // dotenv not loaded or file missing
}

// =========================================================================
// MANUAL MQTT CONFIGURATION
// If you set "brokerUrl" below, the script will use this configuration
// directly and skip reading from the database or command-line arguments.
// =========================================================================
const MANUAL_CONFIG = {
  brokerUrl: 'broker.hivemq.com',  // e.g. 'mqtt://localhost:1883' or 'mqtts://broker.hivemq.com'
  topic: 'energy/ampl/rabale/main/telemetry',      // e.g. '#' or 'home/energy/sensor'
  username: '',   // leave empty string if not required
  password: '',   // leave empty string if not required
  clientId: ''    // leave empty string to auto-generate a random client ID
};

async function getBrokerConfigFromDB() {
  try {
    const { getConnection } = require('./src/server/db');
    const db = getConnection();
    
    // Read the active MQTT source ID from global_settings
    const activeRow = await db.oneOrNone(
      `SELECT value FROM global_settings WHERE key = 'active_mqtt_source_id'`
    );
    
    let source;
    if (activeRow && activeRow.value) {
      const activeId = parseInt(activeRow.value, 10);
      source = await db.oneOrNone('SELECT * FROM mqtt_sources WHERE id = $1', [activeId]);
    } else {
      // Fallback: pick the latest source
      source = await db.oneOrNone(
        `SELECT * FROM mqtt_sources WHERE broker_url != '' AND broker_url IS NOT NULL ORDER BY id DESC LIMIT 1`
      );
    }
    
    if (source) {
      return {
        brokerUrl: source.broker_url,
        topic: source.topic || '#',
        username: source.username,
        password: source.password,
        clientId: source.client_id
      };
    }
  } catch (err) {
    console.warn('Database connection failed or not configured. (Error:', err.message || err, ')');
    console.warn('Falling back to command-line arguments or defaults...\n');
  }
  return null;
}

async function main() {
  const args = process.argv.slice(2);
  let config = {};

  // Check if MANUAL_CONFIG is populated
  if (MANUAL_CONFIG.brokerUrl && MANUAL_CONFIG.brokerUrl.trim() !== '') {
    config.brokerUrl = MANUAL_CONFIG.brokerUrl.trim();
    config.topic = MANUAL_CONFIG.topic ? MANUAL_CONFIG.topic.trim() : '#';
    config.username = MANUAL_CONFIG.username ? MANUAL_CONFIG.username.trim() : undefined;
    config.password = MANUAL_CONFIG.password ? MANUAL_CONFIG.password.trim() : undefined;
    config.clientId = MANUAL_CONFIG.clientId ? MANUAL_CONFIG.clientId.trim() : undefined;
    console.log('Using MANUAL_CONFIG specified inside the script.');
  } else if (args.length > 0) {
    // Command line arguments specified: <broker_url> [topic] [username] [password]
    config.brokerUrl = args[0];
    config.topic = args[1] || '#';
    config.username = args[2] || undefined;
    config.password = args[3] || undefined;
    console.log('Using MQTT config from command-line arguments.');
  } else {
    // Try to get from database first
    const dbConfig = await getBrokerConfigFromDB();
    if (dbConfig) {
      config = dbConfig;
      console.log('Using active MQTT configuration from the database.');
    } else {
      // Fallback default
      config.brokerUrl = process.env.MQTT_BROKER_URL || 'mqtt://localhost:1883';
      config.topic = process.env.MQTT_TOPIC || '#';
      config.username = process.env.MQTT_USERNAME || undefined;
      config.password = process.env.MQTT_PASSWORD || undefined;
      console.log('Using fallback default MQTT configuration.');
    }
  }

  let brokerUrl = config.brokerUrl || '';
  if (!brokerUrl) {
    console.error('Error: No MQTT Broker URL provided.');
    console.log('\nUsage:');
    console.log('  node mqtt_listener.js <broker_url> [topic] [username] [password]');
    process.exit(1);
  }

  // Auto-prefix mqtt:// or mqtts:// if missing
  if (!brokerUrl.includes('://')) {
    brokerUrl = 'mqtt://' + brokerUrl;
  }

  let urlObj;
  try {
    urlObj = new URL(brokerUrl);
  } catch (err) {
    console.error('Error: Invalid Broker URL:', brokerUrl);
    process.exit(1);
  }

  const options = {
    host: urlObj.hostname,
    port: parseInt(urlObj.port || (urlObj.protocol === 'mqtts:' ? 8883 : 1883)),
    protocol: urlObj.protocol.replace(':', ''),
    username: config.username,
    password: config.password,
    clientId: config.clientId || 'OED_Test_Listener_' + Math.random().toString(16).substring(2, 10),
    rejectUnauthorized: false
  };

  console.log('--------------------------------------------------');
  console.log(`Connecting to MQTT Broker: ${options.protocol}://${options.host}:${options.port}`);
  console.log(`Client ID:                 ${options.clientId}`);
  console.log(`Topic:                     ${config.topic}`);
  if (options.username) {
    console.log(`Username:                  ${options.username}`);
  }
  console.log('--------------------------------------------------\n');

  const client = mqtt.connect(options);

  client.on('connect', () => {
    console.log('Successfully connected to MQTT Broker!');
    console.log(`Subscribing to topic: "${config.topic}"...\n`);
    client.subscribe(config.topic, (err) => {
      if (err) {
        console.error('Subscription error:', err);
      } else {
        console.log('Listening for messages. Press Ctrl+C to exit.\n');
      }
    });
  });

  client.on('message', (topic, message) => {
    const rawPayload = message.toString();
    console.log(`[${new Date().toISOString()}] Topic: ${topic}`);
    console.log(`Payload: ${rawPayload}`);
    
    // Attempt to parse and pretty print if it's JSON
    try {
      const parsed = JSON.parse(rawPayload);
      console.log('Parsed JSON Structure:');
      console.dir(parsed, { depth: null, colors: true });
    } catch (e) {
      // Not JSON, just display as raw string
    }
    console.log('--------------------------------------------------');
  });

  client.on('error', (err) => {
    console.error('MQTT Client Error:', err);
  });

  client.on('close', () => {
    console.log('MQTT connection closed.');
  });

  client.on('offline', () => {
    console.log('MQTT client offline.');
  });

  client.on('reconnect', () => {
    console.log('Attempting to reconnect...');
  });
}

main().catch(err => {
  console.error('Fatal Error:', err);
});
