/**
 * PeerJS WebRTC P2P multiplayer client for Apex Velocity.
 * Works on static cloud hosting (GitHub Pages, Vercel, Netlify) with no backend server.
 */

const CAR_COLORS = [
  { color: '#ff3b5c', stripe: '#ffffff' },
  { color: '#00e5ff', stripe: '#0b1320' },
  { color: '#ffc857', stripe: '#1a1a1a' },
  { color: '#a855f7', stripe: '#f8fafc' },
];

const PEER_PREFIX = 'apexvel-';

function makeRoomCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code = '';
  for (let i = 0; i < 4; i++) {
    code += chars[Math.floor(Math.random() * chars.length)];
  }
  return code;
}

export class MultiplayerClient {
  constructor() {
    this.peer = null;
    this.connected = false;
    this.playerId = null;
    this.room = null;
    this.handlers = new Map();
    this.hostConns = new Map(); // host only: peerId -> DataConnection
    this.guestConn = null; // guest only: DataConnection to host
  }

  on(type, fn) {
    this.handlers.set(type, fn);
  }

  emitLocal(type, payload) {
    const fn = this.handlers.get(type);
    if (fn) fn(payload);
  }

  connect() {
    if (typeof window.Peer !== 'function') {
      return Promise.reject(new Error('PeerJS library failed to load.'));
    }
    this.connected = true;
    return Promise.resolve();
  }

  isHost() {
    return Boolean(this.room && this.playerId && this.room.hostId === this.playerId);
  }

  broadcastFromHost(msg, excludeId = null) {
    for (const [peerId, conn] of this.hostConns.entries()) {
      if (peerId !== excludeId && conn.open) {
        conn.send(msg);
      }
    }
  }

  syncRoomColors() {
    if (!this.room) return;
    this.room.players.forEach((p, idx) => {
      p.slot = idx;
      p.color = CAR_COLORS[idx % CAR_COLORS.length].color;
      p.stripe = CAR_COLORS[idx % CAR_COLORS.length].stripe;
    });
  }

  createRoom(msg) {
    this.disconnect();
    const code = makeRoomCode();
    const peerId = `${PEER_PREFIX}${code}`;
    const peer = new window.Peer(peerId);
    this.peer = peer;

    peer.on('open', () => {
      this.connected = true;
      this.playerId = peerId;
      this.room = {
        type: 'room_state',
        code,
        hostId: peerId,
        trackIdx: Number(msg.trackIdx || 0),
        fillAi: msg.fillAi !== false,
        inRace: false,
        players: [
          {
            id: peerId,
            name: String(msg.name || 'HOST').slice(0, 14).toUpperCase() || 'HOST',
            slot: 0,
            color: CAR_COLORS[0].color,
            stripe: CAR_COLORS[0].stripe,
            isHost: true,
          },
        ],
      };
      this.emitLocal('welcome', { playerId: peerId });
      this.emitLocal('room_state', this.room);
    });

    peer.on('connection', (conn) => {
      conn.on('data', (data) => {
        if (!data || typeof data !== 'object') return;
        if (data.type === 'join_req') {
          if (!this.room || this.room.players.length >= 4) {
            conn.send({ type: 'error', message: 'Room is full (max 4 players).' });
            setTimeout(() => conn.close(), 200);
            return;
          }
          this.hostConns.set(conn.peer, conn);
          this.room.players.push({
            id: conn.peer,
            name: String(data.name || 'FRIEND').slice(0, 14).toUpperCase() || 'FRIEND',
            isHost: false,
          });
          this.syncRoomColors();
          conn.send({ type: 'welcome', playerId: conn.peer });
          this.broadcastFromHost(this.room);
          this.emitLocal('room_state', this.room);
        } else if (data.type === 'car_state') {
          const relay = { type: 'remote_car', id: conn.peer, state: data.state };
          this.broadcastFromHost(relay, conn.peer);
          this.emitLocal('remote_car', { id: conn.peer, state: data.state });
        }
      });

      conn.on('close', () => {
        this.hostConns.delete(conn.peer);
        if (this.room) {
          this.room.players = this.room.players.filter((p) => p.id !== conn.peer);
          this.syncRoomColors();
          this.broadcastFromHost(this.room);
          this.emitLocal('room_state', this.room);
        }
      });
    });

    peer.on('error', (err) => {
      this.emitLocal('error', { message: `Host connection error: ${err.type || err.message}` });
    });
  }

  joinRoom(msg) {
    this.disconnect();
    const code = String(msg.code || '').trim().toUpperCase();
    if (!code) {
      this.emitLocal('error', { message: 'Enter a 4-character room code.' });
      return;
    }

    const peer = new window.Peer();
    this.peer = peer;

    peer.on('open', (myId) => {
      this.connected = true;
      this.playerId = myId;
      const conn = peer.connect(`${PEER_PREFIX}${code}`, { reliable: false });
      this.guestConn = conn;

      conn.on('open', () => {
        conn.send({
          type: 'join_req',
          name: String(msg.name || 'FRIEND').slice(0, 14).toUpperCase() || 'FRIEND',
        });
      });

      conn.on('data', (data) => {
        if (!data || typeof data !== 'object') return;
        if (data.type === 'welcome') {
          this.playerId = data.playerId;
        } else if (data.type === 'room_state') {
          this.room = data;
        }
        this.emitLocal(data.type, data);
      });

      conn.on('close', () => {
        this.room = null;
        this.emitLocal('room_state', null);
        this.emitLocal('error', { message: 'Disconnected from host.' });
      });
    });

    peer.on('error', (err) => {
      const text =
        err.type === 'peer-unavailable'
          ? `Room "${code}" not found or host is offline.`
          : `Connection error: ${err.type || err.message}`;
      this.emitLocal('error', { message: text });
    });
  }

  send(msg) {
    if (!msg || !msg.type) return;

    if (msg.type === 'create_room') {
      this.createRoom(msg);
      return;
    }
    if (msg.type === 'join_room') {
      this.joinRoom(msg);
      return;
    }

    if (this.isHost()) {
      if (msg.type === 'update_lobby') {
        if (typeof msg.trackIdx === 'number') this.room.trackIdx = msg.trackIdx;
        if (typeof msg.fillAi === 'boolean') this.room.fillAi = msg.fillAi;
        this.broadcastFromHost(this.room);
        this.emitLocal('room_state', this.room);
      } else if (msg.type === 'start_race') {
        this.room.inRace = true;
        const payload = {
          type: 'race_started',
          trackIdx: this.room.trackIdx,
          fillAi: this.room.fillAi,
          players: this.room.players,
        };
        this.broadcastFromHost(payload);
        this.emitLocal('race_started', payload);
      } else if (msg.type === 'back_to_lobby') {
        this.room.inRace = false;
        this.broadcastFromHost(this.room);
        this.emitLocal('room_state', this.room);
      } else if (msg.type === 'car_state') {
        this.broadcastFromHost({ type: 'remote_car', id: this.playerId, state: msg.state });
      } else if (msg.type === 'ai_states') {
        this.broadcastFromHost({ type: 'remote_ai', cars: msg.cars });
      }
    } else if (this.guestConn && this.guestConn.open) {
      if (msg.type === 'car_state') {
        this.guestConn.send(msg);
      }
    }
  }

  disconnect() {
    for (const conn of this.hostConns.values()) {
      try {
        conn.close();
      } catch {
        // Ignore
      }
    }
    this.hostConns.clear();
    if (this.guestConn) {
      try {
        this.guestConn.close();
      } catch {
        // Ignore
      }
      this.guestConn = null;
    }
    if (this.peer) {
      try {
        this.peer.destroy();
      } catch {
        // Ignore
      }
      this.peer = null;
    }
    this.connected = false;
    this.room = null;
  }
}
