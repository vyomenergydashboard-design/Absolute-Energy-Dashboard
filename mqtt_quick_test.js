const mqtt = require('mqtt');

const brokerUrl = 'mqtt://broker.hivemq.com:1883';
const topics = ['energy/Site1', 'energy/Site1/#'];

// We will try connecting with username: 'testing' (interpreting 'user testing' as label: value)
// and fallback/try 'user testing' as the username if 'testing' fails or we want to log both.
const credentials = [
  { username: 'testing', password: 'Test@123', label: "Username: 'testing'" },
  { username: 'user testing', password: 'Test@123', label: "Username: 'user testing'" },
  { username: undefined, password: undefined, label: "Anonymous (No Auth)" }
];

let attemptIndex = 0;

function tryConnect() {
  if (attemptIndex >= credentials.length) {
    console.log('All connection attempts completed or failed.');
    process.exit(1);
  }

  const cred = credentials[attemptIndex];
  console.log(`\n==================================================`);
  console.log(`Attempting connection using: ${cred.label}`);
  console.log(`Broker: ${brokerUrl}`);
  console.log(`Topics: ${topics.join(', ')}`);
  console.log(`==================================================`);

  const client = mqtt.connect(brokerUrl, {
    username: cred.username,
    password: cred.password,
    clientId: 'OED_Quick_Test_' + Math.random().toString(16).substring(2, 10),
    connectTimeout: 10000,
    reconnectPeriod: 0 // Do not auto-reconnect if it fails to authorize
  });

  let connected = false;

  client.on('connect', () => {
    connected = true;
    console.log('Successfully connected!');
    
    topics.forEach(topic => {
      console.log(`Subscribing to topic: "${topic}"...`);
      client.subscribe(topic, (err) => {
        if (err) {
          console.error(`Failed to subscribe to ${topic}:`, err);
        } else {
          console.log(`Successfully subscribed to ${topic}`);
        }
      });
    });

    console.log('Waiting for messages... (Press Ctrl+C to exit)\n');
  });

  client.on('message', (topic, message) => {
    console.log(`\n[${new Date().toISOString()}] Received Message:`);
    console.log(`Topic:   ${topic}`);
    console.log(`Payload: ${message.toString()}`);
    try {
      const parsed = JSON.parse(message.toString());
      console.log('Parsed JSON:');
      console.dir(parsed, { depth: null, colors: true });
    } catch (e) {
      // Not JSON
    }
    console.log('--------------------------------------------------');
  });

  client.on('error', (err) => {
    console.error('Connection Error:', err.message || err);
    client.end();
  });

  client.on('close', () => {
    console.log('Connection closed.');
    if (!connected) {
      console.log('Connection failed. Trying next credentials option...');
      attemptIndex++;
      setTimeout(tryConnect, 1000);
    }
  });
}

tryConnect();
