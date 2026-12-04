const $ = id => document.getElementById(id);
const NAMES = { F: 'FORWARD', B: 'BACKWARD', L: 'LEFT', R: 'RIGHT', S: 'STOP' };
// Telemetry fields shown on the page: element id -> decimal places
const METRICS = { distance: 2, angle_x: 1, angle_y: 1, angle_z: 1, rssi: 0, uptime: 0 };

let socket = null;
let authenticated = false;
let broker = false;
let robot = false;
let holding = null;     // arrow button currently held down
let pointer = null;     // pointer id that is holding it
let holdTimer = null;   // repeats the move command while held
let holdKey = null;     // keyboard key that is holding it

// Keyboard code -> direction
const KEYS = {
  ArrowUp: 'F', KeyW: 'F', ArrowDown: 'B', KeyS: 'B',
  ArrowLeft: 'L', KeyA: 'L', ArrowRight: 'R', KeyD: 'R'
};

// ---------- Status ----------
function canDrive() {
  return !!socket && socket.readyState === WebSocket.OPEN && authenticated && broker && robot;
}

function setBadge(id, ok, okText, badText) {
  $(id).textContent = ok ? okText : badText;
  $(id).className = 'tag ' + (ok ? 'ok' : 'bad');
}

function updateStatus() {
  setBadge('webStatus', authenticated, 'Gateway', 'Gateway offline');
  setBadge('netpieStatus', broker, 'NETPIE', 'NETPIE offline');
  setBadge('robotStatus', robot, 'Robot', 'Robot offline');
  $('loginPanel').hidden = authenticated;
  $('controlView').hidden = !authenticated;
  const enabled = canDrive();
  document.querySelectorAll('.arrow, .sound').forEach(button => { button.disabled = !enabled; });
}

// ---------- Telemetry ----------
function showTelemetry(message) {
  showObstacle(message.obstacle);
  for (const [key, digits] of Object.entries(METRICS)) {
    const value = message[key];
    $(key).textContent = Number.isFinite(value) ? value.toFixed(digits) : '--';
  }
}

// true = something detected, false = clear, anything else = no data
function showObstacle(value) {
  const known = typeof value === 'boolean';
  $('obstacle').textContent = known ? (value ? 'OBSTACLE DETECTED' : 'NO OBSTACLE') : 'OBSTACLE --';
  $('obstacle').className = 'obstacle' + (known ? (value ? ' bad' : ' ok') : '');
}

function clearReadings() {
  showObstacle();
  for (const key of Object.keys(METRICS)) $(key).textContent = '--';
  $('robotDirection').textContent = '--';
  $('soundSent').textContent = '--';
}

// Briefly lights a sound button once the gateway confirms the command
function flash(button) {
  if (!button) return;
  clearTimeout(button.flashTimer);
  button.classList.add('flash');
  button.flashTimer = setTimeout(() => button.classList.remove('flash'), 200);
}

// ---------- Movement ----------
function send(message) {
  if (socket?.readyState === WebSocket.OPEN && authenticated) socket.send(JSON.stringify(message));
}

function stop() {
  clearInterval(holdTimer);
  holdTimer = null;
  if (holding) holding.classList.remove('active');
  holding = null;
  pointer = null;
  holdKey = null;
  send({ type: 'stop' });
  $('direction').textContent = 'STOP';
}

// Keeps sending the move command until stop() is called
function beginHold(button) {
  holding = button;
  button.classList.add('active');

  const direction = button.dataset.dir;
  send({ type: 'move', direction });
  $('direction').textContent = NAMES[direction];

  // The server stops the robot if these repeats stop arriving
  holdTimer = setInterval(() => {
    if (canDrive() && holding === button) send({ type: 'move', direction });
    else stop();
  }, 120);
}

function startMove(button, event) {
  if (!canDrive() || holding) return;
  if (event.pointerType === 'mouse' && event.button !== 0) return;
  event.preventDefault();

  pointer = event.pointerId;
  button.setPointerCapture(event.pointerId);
  beginHold(button);
}

// ---------- Keyboard ----------
function keyDown(event) {
  if (!authenticated) return;
  // macOS may swallow keyup while Command is held, so stop right away
  if (event.metaKey || event.ctrlKey || event.altKey) {
    if (holdKey) stop();
    return;
  }
  if (event.code === 'Space') {
    event.preventDefault();
    stop();
    return;
  }
  const direction = KEYS[event.code];
  if (!direction) return;
  event.preventDefault();
  // Ignore auto-repeat so a held key cannot restart after STOP
  if (event.repeat || !canDrive() || holding) return;
  beginHold(document.querySelector(`[data-dir="${direction}"]`));
  holdKey = event.code;
}

function keyUp(event) {
  if (authenticated && event.code === 'Space') event.preventDefault();
  if (event.code === holdKey) stop();
}

// ---------- Connection ----------
function handleMessage(message) {
  switch (message.type) {
    case 'authorized':
      authenticated = true;
      broker = !!message.broker;
      break;
    case 'broker':
      broker = !!message.connected;
      break;
    case 'health':
      broker = !!message.broker;
      robot = !!message.robotOnline;
      if (!broker || !robot) {
        stop();
        clearReadings(); // never leave stale values on screen
      }
      break;
    case 'telemetry':
      showTelemetry(message);
      break;
    case 'sound':
      // The gateway only confirms publishing; the robot does not report playback
      $('soundSent').textContent = 'Sound ' + message.track;
      flash(document.querySelector(`[data-track="${message.track}"]`));
      break;
    case 'robot-state':
      $('robotDirection').textContent = NAMES[message.direction] || '--';
      break;
  }
  updateStatus();
}

function connect() {
  stop();
  if (socket) socket.close();
  authenticated = broker = robot = false;
  updateStatus();

  const password = $('password').value;
  if (!password) return;
  $('loginError').textContent = '';

  const protocol = location.protocol === 'https:' ? 'wss://' : 'ws://';
  const ws = new WebSocket(protocol + location.host + '/control');
  socket = ws;

  // Events from an old socket are ignored after reconnecting
  ws.addEventListener('open', () => {
    ws.send(JSON.stringify({ type: 'auth', password }));
    $('password').value = '';
  });
  ws.addEventListener('message', event => {
    if (socket !== ws) return;
    try {
      handleMessage(JSON.parse(event.data));
    } catch (error) {
      console.warn('Bad message from gateway', error);
    }
  });
  ws.addEventListener('close', event => {
    if (socket !== ws) return;
    // 1008 is what the gateway sends for a wrong password
    $('loginError').textContent = event.code === 1008 ? 'Wrong password' : 'Disconnected from gateway';
    stop();
    authenticated = broker = robot = false;
    updateStatus();
    clearReadings();
  });
  ws.addEventListener('error', () => console.warn('Gateway WebSocket error'));
}

// ---------- Event wiring ----------
$('connect').addEventListener('click', connect);
$('password').addEventListener('keydown', event => { if (event.key === 'Enter') connect(); });

for (const button of document.querySelectorAll('[data-dir]')) {
  button.addEventListener('pointerdown', event => startMove(button, event));
  for (const name of ['pointerup', 'pointercancel', 'lostpointercapture']) {
    button.addEventListener(name, event => {
      if (holding === button && pointer === event.pointerId) stop();
    });
  }
  button.addEventListener('contextmenu', event => event.preventDefault());
}

window.addEventListener('keydown', keyDown);
window.addEventListener('keyup', keyUp);

$('stop').addEventListener('pointerdown', event => { event.preventDefault(); stop(); });

for (const button of document.querySelectorAll('[data-track]')) {
  button.addEventListener('click', () => {
    if (canDrive()) send({ type: 'sound', track: Number(button.dataset.track) });
  });
}

// Safety: stop whenever the page loses focus or is hidden
window.addEventListener('blur', stop);
window.addEventListener('pagehide', stop);
document.addEventListener('visibilitychange', () => { if (document.hidden) stop(); });

updateStatus();
