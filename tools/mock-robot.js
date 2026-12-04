// Fake robot: stands in for ESP8266 + STM32 during web development.
require('dotenv').config();
const mqtt = require('mqtt');

const ns = process.env.ROBOT_NAMESPACE || 'robot01';
const url = `mqtt://${process.env.NETPIE_HOST || 'localhost'}:${process.env.NETPIE_PORT || '1883'}`;
const client = mqtt.connect(url, {
  clientId: process.env.MOCK_CLIENT_ID || 'mock-robot',
  username: process.env.MOCK_TOKEN,
  password: process.env.MOCK_SECRET
});

const startedAt = Date.now();
let direction = 'S';
let obstacle = false;

client.on('connect', () => {
  console.log(`Mock robot connected to ${url}`);
  client.subscribe(`@msg/${ns}/cmd`);
});
client.on('error', err => console.error('MQTT:', err.message));

// Echo movement commands back as the robot state
client.on('message', (_topic, data) => {
  const next = data.toString();
  const sound = /^P(\d{1,4})$/.exec(next);
  if (sound) {
    console.log('Play track:', Number(sound[1]));
    return;
  }
  if (!/^[FBLRS]$/.test(next)) return;
  if (next !== direction) console.log('Command:', next);
  direction = next;
  client.publish(`@msg/${ns}/state`, direction);
});

// Toggle the fake obstacle every 5 seconds
setInterval(() => { obstacle = !obstacle; }, 5000);

// Random value in [-limit, limit], used for fake MPU6050 readings
const wobble = limit => (Math.random() * 2 - 1) * limit;
let distance = 0;

// Publish telemetry once per second, like the ESP8266 does
setInterval(() => {
  if (!client.connected) return;
  if (direction !== 'S') distance += 10;
  client.publish(`@msg/${ns}/telemetry`, JSON.stringify({
    type: 'telemetry',
    obstacle,
    distance,
    angle_x: wobble(5),
    angle_y: wobble(5),
    angle_z: wobble(180),
    stm32Online: true,
    direction,
    rssi: -55 - Math.floor(Math.random() * 10),
    uptime: Math.floor((Date.now() - startedAt) / 1000)
  }));
}, 1000);