import { TRACKS } from './tracks.js';
import { CAR_PRESETS, createCars, stepCarPhysics, resolveCarCollisions, interpolateRemoteCar } from './physics.js';
import { Renderer } from './renderer.js';
import { SoundEngine } from './audio.js';
import { MultiplayerClient } from './net.js';

const canvas = document.getElementById('game-canvas');
const minimapCanvas = document.getElementById('minimap-canvas');
const renderer = new Renderer(canvas, minimapCanvas);
const sound = new SoundEngine();
const net = new MultiplayerClient();

// DOM references
const hud = document.getElementById('hud');
const menuOverlay = document.getElementById('menu-overlay');
const pauseOverlay = document.getElementById('pause-overlay');
const finishOverlay = document.getElementById('finish-overlay');
const mpOverlay = document.getElementById('mp-overlay');
const trackSelector = document.getElementById('track-selector');

const hudPos = document.getElementById('hud-pos');
const hudPosTotal = document.querySelector('.pos-card .sub');
const hudLap = document.getElementById('hud-lap');
const hudTime = document.getElementById('hud-time');
const hudBest = document.getElementById('hud-best');
const hudSpeed = document.getElementById('hud-speed');
const hudNitroFill = document.getElementById('hud-nitro-fill');
const hudNitroPct = document.getElementById('hud-nitro-pct');
const countdownBanner = document.getElementById('countdown-banner');
const lapToast = document.getElementById('lap-toast');

const btnMute = document.getElementById('btn-mute');
const btnPause = document.getElementById('btn-pause');

// Multiplayer DOM
const mpNameInput = document.getElementById('mp-name');
const mpCodeInput = document.getElementById('mp-code-input');
const mpConnectView = document.getElementById('mp-connect-view');
const mpRoomView = document.getElementById('mp-room-view');
const mpRoomCode = document.getElementById('mp-room-code');
const mpPlayerCount = document.getElementById('mp-player-count');
const mpPlayersList = document.getElementById('mp-players-list');
const mpFillAi = document.getElementById('mp-fill-ai');
const mpTrackInfo = document.getElementById('mp-track-info');
const mpStartBtn = document.getElementById('btn-mp-start');
const mpWaitMsg = document.getElementById('mp-wait-msg');
const mpError = document.getElementById('mp-error');
const btnCopyLink = document.getElementById('btn-copy-link');

// Game state
let selectedTrackIdx = 0;
let currentTrack = TRACKS[0];
let cars = [];
let player = null;
let particles = [];
let skidmarks = [];
let state = 'menu'; // 'menu' | 'countdown' | 'racing' | 'paused' | 'finished'
let isMultiplayer = false;
let countdownTimer = 3.2;
let lastCountdownInt = 4;
let raceElapsed = 0;
let currentLapStart = 0;
let bestLapTime = null;
let netSyncTimer = 0;
let lastTime = performance.now();

// Keyboard input state
const keysDown = new Set();
const inputState = {
  up: false,
  down: false,
  left: false,
  right: false,
  drift: false,
  boost: false,
};

const keycapEls = {
  up: document.querySelector('[data-key="up"]'),
  down: document.querySelector('[data-key="down"]'),
  left: document.querySelector('[data-key="left"]'),
  right: document.querySelector('[data-key="right"]'),
  drift: document.querySelector('[data-key="drift"]'),
  boost: document.querySelector('[data-key="boost"]'),
};

function syncInputFromKeys() {
  inputState.up = keysDown.has('ArrowUp') || keysDown.has('KeyW');
  inputState.down = keysDown.has('ArrowDown') || keysDown.has('KeyS');
  inputState.left = keysDown.has('ArrowLeft') || keysDown.has('KeyA');
  inputState.right = keysDown.has('ArrowRight') || keysDown.has('KeyD');
  inputState.drift = keysDown.has('Space');
  inputState.boost = keysDown.has('ShiftLeft') || keysDown.has('ShiftRight');

  for (const [action, el] of Object.entries(keycapEls)) {
    if (el) el.classList.toggle('active', inputState[action]);
  }
}

function formatTime(sec) {
  if (sec == null || !Number.isFinite(sec)) return '--:--.--';
  const mins = Math.floor(sec / 60);
  const secs = Math.floor(sec % 60);
  const cs = Math.floor((sec * 100) % 100);
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}.${String(cs).padStart(2, '0')}`;
}

function loadBestLap(trackId) {
  const raw = localStorage.getItem(`apex_best_${trackId}`);
  return raw ? parseFloat(raw) : null;
}

function saveBestLap(trackId, sec) {
  localStorage.setItem(`apex_best_${trackId}`, sec.toFixed(3));
}

function renderTrackCards() {
  trackSelector.innerHTML = '';
  TRACKS.forEach((track, idx) => {
    const best = loadBestLap(track.id);
    const card = document.createElement('button');
    card.type = 'button';
    card.className = `track-card${idx === selectedTrackIdx ? ' selected' : ''}`;
    card.innerHTML = `
      <div class="track-name">${track.name}</div>
      <div class="track-meta">${track.difficulty}<br>${track.laps} Laps · Best: ${formatTime(best)}</div>
    `;
    card.addEventListener('click', () => {
      selectedTrackIdx = idx;
      renderTrackCards();
      setupPreview();
      if (net.isHost()) {
        net.send({ type: 'update_lobby', trackIdx: selectedTrackIdx });
      }
    });
    trackSelector.appendChild(card);
  });
}

function setupPreview() {
  currentTrack = TRACKS[selectedTrackIdx];
  cars = createCars(currentTrack);
  player = cars[0];
  particles = [];
  skidmarks = [];
  renderer.snapCamera(player);
}

function startSoloRace() {
  isMultiplayer = false;
  sound.init();
  currentTrack = TRACKS[selectedTrackIdx];
  cars = createCars(currentTrack);
  player = cars[0];
  beginRaceUI();
}

function startMultiplayerRace(payload) {
  isMultiplayer = true;
  sound.init();
  selectedTrackIdx = payload.trackIdx;
  currentTrack = TRACKS[selectedTrackIdx];

  const presets = payload.players.map((p) => ({
    name: p.name,
    color: p.color,
    stripe: p.stripe,
    isPlayer: p.id === net.playerId,
    isRemote: p.id !== net.playerId,
    remoteId: p.id,
    skill: 1.0,
  }));

  if (payload.fillAi) {
    const aiPool = CAR_PRESETS.slice(1);
    let aiIdx = 0;
    while (presets.length < 4 && aiIdx < aiPool.length) {
      const ai = aiPool[aiIdx++];
      presets.push({
        name: ai.name,
        color: ai.color,
        stripe: ai.stripe,
        isPlayer: false,
        isRemote: !net.isHost(), // Host simulates AI; guests interpolate AI
        remoteId: `ai_${aiIdx}`,
        skill: ai.skill,
      });
    }
  }

  cars = createCars(currentTrack, presets);
  player = cars.find((c) => c.isPlayer) || cars[0];
  beginRaceUI();
}

function beginRaceUI() {
  particles = [];
  skidmarks = [];
  raceElapsed = 0;
  currentLapStart = 0;
  bestLapTime = loadBestLap(currentTrack.id);

  hudBest.textContent = formatTime(bestLapTime);
  hudTime.textContent = '00:00.00';
  hudLap.textContent = '1';
  hudPos.textContent = '1';
  hudPosTotal.textContent = `/ ${cars.length}`;
  document.querySelector('.lap-card .sub').textContent = `/ ${currentTrack.laps}`;

  renderer.snapCamera(player);

  menuOverlay.classList.add('hidden');
  mpOverlay.classList.add('hidden');
  pauseOverlay.classList.add('hidden');
  finishOverlay.classList.add('hidden');
  hud.classList.remove('hidden');

  state = 'countdown';
  countdownTimer = 3.1;
  lastCountdownInt = 4;
  countdownBanner.classList.remove('hidden', 'go');
}

function togglePause() {
  if (isMultiplayer) return; // Don't freeze world in online multiplayer
  if (state === 'racing') {
    state = 'paused';
    pauseOverlay.classList.remove('hidden');
    sound.updateCarAudio(0, false, false, false);
  } else if (state === 'paused') {
    state = 'racing';
    pauseOverlay.classList.add('hidden');
  }
}

function showMenu() {
  state = 'menu';
  isMultiplayer = false;
  hud.classList.add('hidden');
  pauseOverlay.classList.add('hidden');
  finishOverlay.classList.add('hidden');
  mpOverlay.classList.add('hidden');
  menuOverlay.classList.remove('hidden');
  sound.updateCarAudio(0, false, false, false);
  renderTrackCards();
  setupPreview();
}

function showLapToast(text) {
  lapToast.textContent = text;
  lapToast.classList.remove('hidden');
  setTimeout(() => lapToast.classList.add('hidden'), 1500);
}

function finishRace() {
  state = 'finished';
  sound.updateCarAudio(0, false, false, false);

  const sorted = [...cars].sort((a, b) => b.raceScore - a.raceScore);
  const rank = sorted.indexOf(player) + 1;
  const suffix = ['ST', 'ND', 'RD', 'TH'][rank - 1] || 'TH';

  document.getElementById('finish-title').textContent = `${rank}${suffix} PLACE!`;
  document.getElementById('finish-badge').textContent = rank === 1 ? 'VICTORY' : 'RACE COMPLETE';
  document.getElementById('finish-stats').innerHTML = `
    <div class="stat-box"><div class="label">TOTAL TIME</div><div class="mono">${formatTime(player.finishTime)}</div></div>
    <div class="stat-box"><div class="label">BEST LAP</div><div class="mono">${formatTime(bestLapTime)}</div></div>
  `;

  const list = document.getElementById('standings-list');
  list.innerHTML = sorted
    .map((c, idx) => {
      const timeText = c.finished ? formatTime(c.finishTime) : `Lap ${Math.min(c.lap, currentTrack.laps)}`;
      return `
        <div class="standing-row${c.isPlayer ? ' player' : ''}">
          <div class="standing-left">
            <span class="mono">#${idx + 1}</span>
            <span class="swatch" style="background:${c.color}"></span>
            <span>${c.name}</span>
          </div>
          <span class="mono muted">${timeText}</span>
        </div>
      `;
    })
    .join('');

  finishOverlay.classList.remove('hidden');
}

function updateParticles(dt) {
  for (let i = particles.length - 1; i >= 0; i--) {
    const p = particles[i];
    p.x += p.vx * dt;
    p.y += p.vy * dt;
    p.life -= dt;
    if (p.life <= 0) particles.splice(i, 1);
  }
}

function updateHUD() {
  const sorted = [...cars].sort((a, b) => b.raceScore - a.raceScore);
  const rank = sorted.indexOf(player) + 1;

  hudPos.textContent = String(rank);
  hudLap.textContent = String(Math.min(player.lap, currentTrack.laps));
  hudTime.textContent = formatTime(raceElapsed);
  hudSpeed.textContent = String(Math.round(player.speed * 0.36));

  const nitroPct = Math.round(player.nitro);
  hudNitroPct.textContent = `${nitroPct}%`;
  hudNitroFill.style.width = `${nitroPct}%`;
}

function packCarState(car) {
  return {
    x: Math.round(car.x * 10) / 10,
    y: Math.round(car.y * 10) / 10,
    angle: Math.round(car.angle * 1000) / 1000,
    vx: Math.round(car.vx),
    vy: Math.round(car.vy),
    speed: Math.round(car.speed),
    steerVisual: Math.round(car.steerVisual * 100) / 100,
    isDrifting: car.isDrifting,
    isBoosting: car.isBoosting,
    lap: car.lap,
    raceScore: Math.round(car.raceScore * 1000) / 1000,
    finished: car.finished,
    finishTime: car.finishTime,
  };
}

function frame(now) {
  const dt = Math.min(0.05, (now - lastTime) / 1000);
  lastTime = now;

  if (state === 'countdown') {
    countdownTimer -= dt;
    const countInt = Math.ceil(countdownTimer);
    if (countInt !== lastCountdownInt && countInt >= 1) {
      lastCountdownInt = countInt;
      countdownBanner.textContent = String(countInt);
      sound.playCountdown(false);
    }
    if (countdownTimer <= 0) {
      state = 'racing';
      countdownBanner.textContent = 'GO!';
      countdownBanner.classList.add('go');
      sound.playCountdown(true);
      setTimeout(() => countdownBanner.classList.add('hidden'), 650);
    }
  } else if (state === 'racing') {
    raceElapsed += dt;

    for (const car of cars) {
      if (car.isRemote) {
        interpolateRemoteCar(car, dt, particles, skidmarks);
        continue;
      }

      if (car.finished) {
        car.vx *= Math.exp(-3 * dt);
        car.vy *= Math.exp(-3 * dt);
        car.x += car.vx * dt;
        car.y += car.vy * dt;
        car.speed = Math.hypot(car.vx, car.vy);
        continue;
      }

      const event = stepCarPhysics(car, inputState, cars, currentTrack, dt, particles, skidmarks, sound, raceElapsed);
      if (car.isPlayer && event.crossedLine) {
        const lapDuration = raceElapsed - currentLapStart;
        currentLapStart = raceElapsed;
        if (bestLapTime === null || lapDuration < bestLapTime) {
          bestLapTime = lapDuration;
          saveBestLap(currentTrack.id, bestLapTime);
          hudBest.textContent = formatTime(bestLapTime);
        }
        sound.playLap();
        if (car.finished) {
          finishRace();
        } else {
          showLapToast(car.lap === currentTrack.laps ? 'FINAL LAP!' : `LAP ${car.lap}`);
        }
      }
    }

    resolveCarCollisions(cars, sound);
    updateParticles(dt);
    updateHUD();

    if (isMultiplayer) {
      netSyncTimer += dt;
      if (netSyncTimer >= 0.04) {
        netSyncTimer = 0;
        net.send({ type: 'car_state', state: packCarState(player) });
        if (net.isHost()) {
          const aiCars = cars
            .filter((c) => !c.isPlayer && !c.isRemote)
            .map((c) => ({ remoteId: c.remoteId, state: packCarState(c) }));
          if (aiCars.length > 0) {
            net.send({ type: 'ai_states', cars: aiCars });
          }
        }
      }
    }

    const speedRatio = Math.min(1, player.speed / 780);
    sound.updateCarAudio(speedRatio, player.isDrifting, player.isBoosting, true);
  }

  renderer.renderWorld(currentTrack, cars, particles, skidmarks, player, dt, inputState.down);
  requestAnimationFrame(frame);
}

// --- Multiplayer Lobby Logic ---
function showMpError(msg) {
  mpError.textContent = msg;
  mpError.classList.remove('hidden');
  setTimeout(() => mpError.classList.add('hidden'), 4000);
}

function renderMpLobby(room) {
  if (!room) {
    mpConnectView.classList.remove('hidden');
    mpRoomView.classList.add('hidden');
    return;
  }

  mpConnectView.classList.add('hidden');
  mpRoomView.classList.remove('hidden');
  mpRoomCode.textContent = room.code;
  mpPlayerCount.textContent = String(room.players.length);

  const isHost = net.isHost();
  mpFillAi.checked = room.fillAi;
  mpFillAi.disabled = !isHost;
  mpStartBtn.classList.toggle('hidden', !isHost);
  mpWaitMsg.classList.toggle('hidden', isHost);

  const track = TRACKS[room.trackIdx] || TRACKS[0];
  mpTrackInfo.textContent = `Circuit: ${track.name} (${track.laps} Laps)`;

  mpPlayersList.innerHTML = room.players
    .map(
      (p) => `
      <div class="standing-row${p.id === net.playerId ? ' player' : ''}">
        <div class="standing-left">
          <span class="swatch" style="background:${p.color}"></span>
          <span>${p.name}</span>
        </div>
        <span class="mono muted">${p.isHost ? 'HOST' : 'READY'}</span>
      </div>
    `
    )
    .join('');
}

async function openMultiplayerLobby() {
  menuOverlay.classList.add('hidden');
  mpOverlay.classList.remove('hidden');
  mpError.classList.add('hidden');
  renderMpLobby(net.room);
  try {
    await net.connect();
  } catch {
    showMpError('Could not connect to multiplayer server. Make sure server.js is running.');
  }
}

net.on('room_state', (room) => {
  renderMpLobby(room);
});

net.on('race_started', (payload) => {
  startMultiplayerRace(payload);
});

net.on('remote_car', ({ id, state: remoteState }) => {
  const target = cars.find((c) => c.remoteId === id);
  if (target) target.netTarget = remoteState;
});

net.on('remote_ai', ({ cars: aiList }) => {
  for (const item of aiList) {
    const target = cars.find((c) => c.remoteId === item.remoteId);
    if (target) target.netTarget = item.state;
  }
});

net.on('error', ({ message }) => {
  showMpError(message);
});

document.getElementById('btn-open-mp').addEventListener('click', openMultiplayerLobby);
document.getElementById('btn-mp-back').addEventListener('click', () => {
  net.disconnect();
  mpOverlay.classList.add('hidden');
  menuOverlay.classList.remove('hidden');
});

document.getElementById('btn-create-room').addEventListener('click', async () => {
  try {
    await net.connect();
    net.send({
      type: 'create_room',
      name: mpNameInput.value.trim() || 'HOST',
      trackIdx: selectedTrackIdx,
      fillAi: mpFillAi.checked,
    });
  } catch {
    showMpError('Connection failed. Run "node server.js" to host multiplayer.');
  }
});

document.getElementById('btn-join-room').addEventListener('click', async () => {
  const code = mpCodeInput.value.trim().toUpperCase();
  if (!code) {
    showMpError('Enter a 4-character room code.');
    return;
  }
  try {
    await net.connect();
    net.send({
      type: 'join_room',
      code,
      name: mpNameInput.value.trim() || 'FRIEND',
    });
  } catch {
    showMpError('Connection failed.');
  }
});

mpFillAi.addEventListener('change', () => {
  if (net.isHost()) {
    net.send({ type: 'update_lobby', fillAi: mpFillAi.checked });
  }
});

mpStartBtn.addEventListener('click', () => {
  if (net.isHost()) {
    net.send({ type: 'start_race' });
  }
});

document.getElementById('btn-leave-room').addEventListener('click', () => {
  net.disconnect();
  renderMpLobby(null);
});

btnCopyLink.addEventListener('click', async () => {
  if (!net.room) return;
  const inviteUrl = `${location.origin}${location.pathname}?room=${net.room.code}`;
  try {
    await navigator.clipboard.writeText(inviteUrl);
    btnCopyLink.textContent = 'COPIED!';
    setTimeout(() => (btnCopyLink.textContent = 'COPY INVITE LINK'), 1800);
  } catch {
    prompt('Send this link to your friend:', inviteUrl);
  }
});

// Event listeners
window.addEventListener('keydown', (e) => {
  if (document.activeElement && document.activeElement.tagName === 'INPUT') return;
  if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space'].includes(e.code)) {
    e.preventDefault();
  }
  keysDown.add(e.code);
  syncInputFromKeys();

  if (e.repeat) return;
  if (e.code === 'KeyP' || e.code === 'Escape') {
    if (state === 'racing' || state === 'paused') togglePause();
  } else if (e.code === 'KeyR') {
    if (!isMultiplayer && (state === 'racing' || state === 'paused' || state === 'finished')) {
      startSoloRace();
    }
  } else if (e.code === 'KeyM') {
    btnMute.click();
  } else if (e.code === 'Enter' && state === 'menu') {
    startSoloRace();
  }
});

window.addEventListener('keyup', (e) => {
  keysDown.delete(e.code);
  syncInputFromKeys();
});

window.addEventListener('blur', () => {
  keysDown.clear();
  syncInputFromKeys();
});

window.addEventListener('resize', () => renderer.resize());

btnMute.addEventListener('click', () => {
  sound.init();
  const nextMuted = !sound.muted;
  sound.setMuted(nextMuted);
  btnMute.textContent = nextMuted ? '🔇' : '🔊';
});

btnPause.addEventListener('click', togglePause);
document.getElementById('btn-start').addEventListener('click', startSoloRace);
document.getElementById('btn-resume').addEventListener('click', togglePause);
document.getElementById('btn-restart').addEventListener('click', startSoloRace);
document.getElementById('btn-quit').addEventListener('click', showMenu);
document.getElementById('btn-race-again').addEventListener('click', () => {
  if (isMultiplayer) {
    if (net.isHost()) {
      net.send({ type: 'start_race' });
    } else {
      finishOverlay.classList.add('hidden');
      hud.classList.add('hidden');
      mpOverlay.classList.remove('hidden');
    }
  } else {
    startSoloRace();
  }
});
document.getElementById('btn-change-track').addEventListener('click', () => {
  if (isMultiplayer) {
    finishOverlay.classList.add('hidden');
    hud.classList.add('hidden');
    mpOverlay.classList.remove('hidden');
    if (net.isHost()) net.send({ type: 'back_to_lobby' });
  } else {
    showMenu();
  }
});

// Boot
renderer.resize();
renderTrackCards();
setupPreview();
requestAnimationFrame(frame);

// Auto-join room if ?room=CODE is present in URL
const urlRoom = new URLSearchParams(location.search).get('room');
if (urlRoom) {
  mpNameInput.value = 'FRIEND';
  mpCodeInput.value = urlRoom.toUpperCase();
  openMultiplayerLobby().then(() => {
    net.send({ type: 'join_room', code: urlRoom.toUpperCase(), name: 'FRIEND' });
  });
}
