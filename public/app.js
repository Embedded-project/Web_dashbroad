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

// ---------- Status ----------
function canDrive() {
  return !!socket && socket.readyState === WebSocket.OPEN && authenticated && broker && robot;
}

function setBadge(id, ok, okText, badText) {
  $(id).textContent = ok ? okText : badText;
  $(id).className = 'tag ' + (ok ? 'ok' : 'bad');
}

function updateStatus() {
  setBadge('webStatus', authenticated, 'Gateway connected', 'Gateway offline');
  setBadge('netpieStatus', broker, 'NETPIE connected', 'NETPIE offline');
  setBadge('robotStatus', robot, 'Robot online', 'Robot offline');
  // Top-right button + connect dialog reflect the session state
  const button = $('connectButton');
  button.textContent = authenticated ? 'Connected' : 'Connect';
  button.className = 'connect-button ' + (authenticated ? 'ok' : 'disconnected');
  $('dialogTitle').textContent = authenticated ? 'Session' : 'Connect';
  $('loginForm').hidden = authenticated;
  $('connectedPanel').hidden = !authenticated;
  const enabled = canDrive();
  document.querySelectorAll('.arrow, .sound').forEach(button => { button.disabled = !enabled; });
}

// ---------- Connect dialog ----------
function openDialog() {
  const dialog = $('loginDialog');
  if (!dialog.open) dialog.showModal();
}

function closeDialog() {
  const dialog = $('loginDialog');
  if (dialog.open) dialog.close();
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
  $('obstacle').textContent = 'Obstacle: ' + (known ? (value ? 'DETECTED' : 'CLEAR') : '--');
  $('obstacle').className = 'obstacle' + (known ? (value ? ' bad' : ' ok') : '');
}

function clearReadings() {
  showObstacle();
  for (const key of Object.keys(METRICS)) $(key).textContent = '--';
  $('robotDirection').textContent = '--';
  $('soundSent').textContent = '--';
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
  send({ type: 'stop' });
  $('direction').textContent = 'STOP';
}

function startMove(button, event) {
  if (!canDrive() || holding) return;
  if (event.pointerType === 'mouse' && event.button !== 0) return;
  event.preventDefault();

  holding = button;
  pointer = event.pointerId;
  button.setPointerCapture(event.pointerId);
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

// ---------- Connection ----------
function handleMessage(message) {
  switch (message.type) {
    case 'authorized':
      authenticated = true;
      broker = !!message.broker;
      $('password').value = ''; // only clear once the password is accepted
      closeDialog();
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
      break;
    case 'robot-state':
      $('robotDirection').textContent = NAMES[message.direction] || '--';
      break;
  }
  updateStatus();
}

function connect() {
  const password = $('password').value;
  if (!password) { $('password').focus(); return; }

  stop();
  if (socket) socket.close();
  authenticated = broker = robot = false;
  updateStatus();

  const protocol = location.protocol === 'https:' ? 'wss://' : 'ws://';
  const ws = new WebSocket(protocol + location.host + '/control');
  socket = ws;

  // Events from an old socket are ignored after reconnecting
  ws.addEventListener('open', () => {
    ws.send(JSON.stringify({ type: 'auth', password }));
  });
  ws.addEventListener('message', event => {
    if (socket !== ws) return;
    try {
      handleMessage(JSON.parse(event.data));
    } catch (error) {
      console.warn('Bad message from gateway', error);
    }
  });
  ws.addEventListener('close', () => {
    if (socket !== ws) return;
    stop();
    authenticated = broker = robot = false;
    updateStatus();
    clearReadings();
    openDialog(); // ready to sign in again
  });
  ws.addEventListener('error', () => console.warn('Gateway WebSocket error'));
}

// ---------- Event wiring ----------
$('connectButton').addEventListener('click', openDialog);
$('dialogClose').addEventListener('click', closeDialog);
$('loginForm').addEventListener('submit', event => { event.preventDefault(); connect(); });
$('disconnect').addEventListener('click', () => {
  stop();
  if (socket) {
    socket.close(); // the close handler resets state and reopens the dialog
  } else {
    authenticated = broker = robot = false;
    updateStatus();
  }
});

for (const button of document.querySelectorAll('[data-dir]')) {
  button.addEventListener('pointerdown', event => startMove(button, event));
  for (const name of ['pointerup', 'pointercancel', 'lostpointercapture']) {
    button.addEventListener(name, event => {
      if (holding === button && pointer === event.pointerId) stop();
    });
  }
  button.addEventListener('contextmenu', event => event.preventDefault());
}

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
if (!authenticated) openDialog(); // ask for the password on first load
