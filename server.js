const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = Number(process.env.PORT || 8765);
const HOST = process.env.HOST || '0.0.0.0';
const ROOT_DIR = __dirname;

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
};

const CAR_COLORS = [
  { color: '#ff3b5c', stripe: '#ffffff' },
  { color: '#00e5ff', stripe: '#0b1320' },
  { color: '#ffc857', stripe: '#1a1a1a' },
  { color: '#a855f7', stripe: '#f8fafc' },
];

// --- Minimal RFC 6455 WebSocket helpers ---
function encodeFrame(text, opcode = 0x1) {
  const payload = Buffer.from(text, 'utf8');
  const len = payload.length;
  let header;
  if (len < 126) {
    header = Buffer.alloc(2);
    header[0] = 0x80 | opcode;
    header[1] = len;
  } else if (len < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x80 | opcode;
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x80 | opcode;
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  return Buffer.concat([header, payload]);
}

function sendWS(client, obj) {
  if (!client || client.closed || client.socket.destroyed) return;
  try {
    client.socket.write(encodeFrame(JSON.stringify(obj)));
  } catch {
    // Ignore broken pipe; close handler will clean up
  }
}

function attachWebSocket(socket, onMessage, onClose) {
  let buffer = Buffer.alloc(0);
  const client = { socket, closed: false };

  socket.on('data', (chunk) => {
    buffer = Buffer.concat([buffer, chunk]);
    while (buffer.length >= 2) {
      const byte0 = buffer[0];
      const byte1 = buffer[1];
      const opcode = byte0 & 0x0f;
      const masked = (byte1 & 0x80) !== 0;
      let payloadLen = byte1 & 0x7f;
      let offset = 2;

      if (payloadLen === 126) {
        if (buffer.length < 4) return;
        payloadLen = buffer.readUInt16BE(2);
        offset = 4;
      } else if (payloadLen === 127) {
        if (buffer.length < 10) return;
        payloadLen = Number(buffer.readBigUInt64BE(2));
        offset = 10;
      }

      const maskSize = masked ? 4 : 0;
      if (buffer.length < offset + maskSize + payloadLen) return;

      let payload = buffer.subarray(offset + maskSize, offset + maskSize + payloadLen);
      if (masked) {
        const mask = buffer.subarray(offset, offset + 4);
        const unmasked = Buffer.allocUnsafe(payloadLen);
        for (let i = 0; i < payloadLen; i++) {
          unmasked[i] = payload[i] ^ mask[i & 3];
        }
        payload = unmasked;
      }

      buffer = buffer.subarray(offset + maskSize + payloadLen);

      if (opcode === 0x8) {
        client.closed = true;
        socket.end();
        onClose();
        return;
      }
      if (opcode === 0x9) {
        // Ping -> Pong
        socket.write(encodeFrame(payload.toString('utf8'), 0xA));
        continue;
      }
      if (opcode === 0x1 || opcode === 0x2) {
        try {
          const msg = JSON.parse(payload.toString('utf8'));
          onMessage(msg);
        } catch {
          // Ignore malformed JSON
        }
      }
    }
  });

  socket.on('close', () => {
    if (!client.closed) {
      client.closed = true;
      onClose();
    }
  });
  socket.on('error', () => {
    if (!client.closed) {
      client.closed = true;
      onClose();
    }
  });

  return client;
}

// --- Room State ---
const rooms = new Map();
let nextPlayerId = 1;

function makeRoomCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code = '';
  for (let i = 0; i < 4; i++) {
    code += chars[Math.floor(Math.random() * chars.length)];
  }
  return rooms.has(code) ? makeRoomCode() : code;
}

function serializeRoom(room) {
  return {
    type: 'room_state',
    code: room.code,
    hostId: room.hostId,
    trackIdx: room.trackIdx,
    fillAi: room.fillAi,
    inRace: room.inRace,
    players: room.players.map((p, idx) => ({
      id: p.id,
      name: p.name,
      slot: idx,
      color: CAR_COLORS[idx % CAR_COLORS.length].color,
      stripe: CAR_COLORS[idx % CAR_COLORS.length].stripe,
      isHost: p.id === room.hostId,
    })),
  };
}

function broadcastRoom(room, msg, excludeId = null) {
  for (const p of room.players) {
    if (p.id !== excludeId) sendWS(p.client, msg);
  }
}

function leaveCurrentRoom(player) {
  if (!player.roomCode) return;
  const room = rooms.get(player.roomCode);
  player.roomCode = null;
  if (!room) return;

  room.players = room.players.filter((p) => p.id !== player.id);
  if (room.players.length === 0) {
    rooms.delete(room.code);
    return;
  }
  if (room.hostId === player.id) {
    room.hostId = room.players[0].id;
  }
  broadcastRoom(room, serializeRoom(room));
}

// --- HTTP Static Server ---
const server = http.createServer((req, res) => {
  const reqUrl = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  if (reqUrl.pathname === '/health') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true, rooms: rooms.size }));
    return;
  }

  let relPath = decodeURIComponent(reqUrl.pathname);
  if (relPath === '/') relPath = '/index.html';
  const filePath = path.normalize(path.join(ROOT_DIR, relPath));

  if (!filePath.startsWith(ROOT_DIR)) {
    res.writeHead(403);
    res.end('Forbidden');
    return;
  }

  fs.readFile(filePath, (err, data) => {
    if (err) {
      res.writeHead(404);
      res.end('Not found');
      return;
    }
    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
      'Cache-Control': 'no-cache',
    });
    res.end(data);
  });
});

// --- WebSocket Upgrade ---
server.on('upgrade', (req, socket) => {
  const key = req.headers['sec-websocket-key'];
  if (!key) {
    socket.destroy();
    return;
  }
  const accept = crypto
    .createHash('sha1')
    .update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11')
    .digest('base64');

  socket.write(
    'HTTP/1.1 101 Switching Protocols\r\n' +
      'Upgrade: websocket\r\n' +
      'Connection: Upgrade\r\n' +
      `Sec-WebSocket-Accept: ${accept}\r\n\r\n`
  );

  const player = {
    id: `p${nextPlayerId++}`,
    name: 'RACER',
    roomCode: null,
    client: null,
  };

  player.client = attachWebSocket(
    socket,
    (msg) => {
      if (msg.type === 'create_room') {
        leaveCurrentRoom(player);
        player.name = String(msg.name || 'HOST').slice(0, 14).toUpperCase() || 'HOST';
        const code = makeRoomCode();
        const room = {
          code,
          hostId: player.id,
          trackIdx: Number(msg.trackIdx || 0),
          fillAi: msg.fillAi !== false,
          inRace: false,
          players: [player],
        };
        rooms.set(code, room);
        player.roomCode = code;
        sendWS(player.client, { type: 'welcome', playerId: player.id });
        broadcastRoom(room, serializeRoom(room));
      } else if (msg.type === 'join_room') {
        const code = String(msg.code || '').trim().toUpperCase();
        const room = rooms.get(code);
        if (!room) {
          sendWS(player.client, { type: 'error', message: `Room "${code}" not found.` });
          return;
        }
        if (room.players.length >= 4) {
          sendWS(player.client, { type: 'error', message: `Room "${code}" is full (max 4 players).` });
          return;
        }
        leaveCurrentRoom(player);
        player.name = String(msg.name || 'FRIEND').slice(0, 14).toUpperCase() || 'FRIEND';
        player.roomCode = code;
        room.players.push(player);
        sendWS(player.client, { type: 'welcome', playerId: player.id });
        broadcastRoom(room, serializeRoom(room));
      } else if (msg.type === 'update_lobby') {
        const room = rooms.get(player.roomCode);
        if (!room || room.hostId !== player.id) return;
        if (typeof msg.trackIdx === 'number') room.trackIdx = msg.trackIdx;
        if (typeof msg.fillAi === 'boolean') room.fillAi = msg.fillAi;
        broadcastRoom(room, serializeRoom(room));
      } else if (msg.type === 'start_race') {
        const room = rooms.get(player.roomCode);
        if (!room || room.hostId !== player.id) return;
        room.inRace = true;
        broadcastRoom(room, {
          type: 'race_started',
          trackIdx: room.trackIdx,
          fillAi: room.fillAi,
          players: serializeRoom(room).players,
        });
      } else if (msg.type === 'back_to_lobby') {
        const room = rooms.get(player.roomCode);
        if (!room || room.hostId !== player.id) return;
        room.inRace = false;
        broadcastRoom(room, serializeRoom(room));
      } else if (msg.type === 'car_state') {
        const room = rooms.get(player.roomCode);
        if (!room) return;
        broadcastRoom(room, { type: 'remote_car', id: player.id, state: msg.state }, player.id);
      } else if (msg.type === 'ai_states') {
        const room = rooms.get(player.roomCode);
        if (!room || room.hostId !== player.id) return;
        broadcastRoom(room, { type: 'remote_ai', cars: msg.cars }, player.id);
      }
    },
    () => {
      leaveCurrentRoom(player);
    }
  );
});

server.listen(PORT, HOST, () => {
  console.log(`Apex Velocity multiplayer server listening on http://${HOST}:${PORT}`);
});
