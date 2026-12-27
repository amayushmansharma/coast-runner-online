import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { WebSocketServer } from 'ws';
import { use, Path, FINISH, clamp } from './world.js';
import { begin, Ride, START } from './game.js';
import coast from './run-coast.js';
import canyon from './run-canyon.js';
import forest from './run-forest.js';

const PORT = Number(process.env.PORT || process.env.WS_PORT || 8765);
const MAX_PLAYERS = 4;
const SIM_HZ = 60;
const SNAP_HZ = 20;
const HEARTBEAT_MS = 5000;
const STALE_MS = 60000;
const RESPAWN_DELAY_S = 2.2;
const RESPAWN_SPEED = 15;
const SAFE_RESPAWN_MS = 2500;

// Prebuild immutable course paths on startup
const COURSES = {};
for (const run of [coast, canyon, forest]) {
  use(run);
  begin(run);
  COURSES[run.name] = { run, path: new Path(), start: [...START], finish: FINISH };
}
use(coast);
begin(coast);

// 4-6 minute extended downhill races with 6 sequential checkpoints per course
// Every respawn checkpoint sits on a verified straight section (k = 0) so riders never respawn into a bend loop
const RACE_CONFIG = {
  coast: {
    legs: 6,
    midS: 320,
    checkpoints: [
      { id: 1, leg: 1, s: 320 },
      { id: 2, leg: 2, s: 320 },
      { id: 3, leg: 3, s: 320 },
      { id: 4, leg: 4, s: 320 },
      { id: 5, leg: 5, s: 320 },
      { id: 6, leg: 6, s: COURSES.coast.finish }
    ]
  },
  canyon: {
    legs: 4,
    midS: 670,
    checkpoints: [
      { id: 1, leg: 1, s: 670 },
      { id: 2, leg: 2, s: 670 },
      { id: 3, leg: 2, s: 1080 },
      { id: 4, leg: 3, s: 670 },
      { id: 5, leg: 4, s: 670 },
      { id: 6, leg: 4, s: COURSES.canyon.finish }
    ]
  },
  forest: {
    legs: 4,
    midS: 720,
    checkpoints: [
      { id: 1, leg: 1, s: 720 },
      { id: 2, leg: 2, s: 440 },
      { id: 3, leg: 2, s: 720 },
      { id: 4, leg: 3, s: 720 },
      { id: 5, leg: 4, s: 720 },
      { id: 6, leg: 4, s: COURSES.forest.finish }
    ]
  }
};

const rooms = new Map();
const matchQueue = [];
let nextClientId = 1;

function removeFromQueue(clientId, sessionId = '') {
  for (let i = matchQueue.length - 1; i >= 0; i--) {
    const q = matchQueue[i];
    if (q.client.id === clientId || (sessionId && q.sessionId && q.sessionId === sessionId)) {
      matchQueue.splice(i, 1);
    }
  }
}

function makeCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code = '';
  do {
    code = '';
    for (let i = 0; i < 4; i++) code += chars[(Math.random() * chars.length) | 0];
  } while (rooms.has(code));
  return code;
}

function cleanName(raw, fallback) {
  const s = String(raw || '').replace(/[^\w\s-]/g, '').trim().slice(0, 16);
  return s || fallback;
}

function send(ws, msg) {
  if (ws && ws.readyState === 1) {
    try { ws.send(JSON.stringify(msg)); } catch {}
  }
}

function broadcast(room, msg, exceptId = null) {
  const raw = JSON.stringify(msg);
  for (const p of room.players.values()) {
    if (p.id !== exceptId && p.ws && p.ws.readyState === 1) {
      try { p.ws.send(raw); } catch {}
    }
  }
}

function roomPayload(room) {
  const cfg = RACE_CONFIG[room.course] || RACE_CONFIG.coast;
  return {
    type: 'room_state',
    code: room.code,
    hostId: room.hostId,
    mode: room.mode,
    course: room.course,
    state: room.state,
    maxPlayers: MAX_PLAYERS,
    totalLegs: cfg.legs,
    totalCheckpoints: cfg.checkpoints.length,
    players: [...room.players.values()].map(p => ({
      id: p.id,
      slot: p.slot,
      name: p.name,
      ready: p.ready,
      connected: p.connected,
      isHost: p.id === room.hostId,
      leg: p.leg,
      checkpoints: p.checkpoints,
      crashCount: p.crashCount,
      bestTime: p.bestTime,
      finishTime: p.finishTime,
      finishRank: p.finishRank,
      raceTime: +p.raceTime.toFixed(2)
    }))
  };
}

function assignSlot(room) {
  const used = new Set([...room.players.values()].map(p => p.slot));
  for (let i = 0; i < MAX_PLAYERS; i++) if (!used.has(i)) return i;
  return 0;
}

function initPlayerRide(room, p, atStart = true, sOverride = null, vOverride = null, uOverride = 0) {
  const c = COURSES[room.course] || COURSES.coast;
  use(c.run);
  begin(c.run);
  const r = p.ride && p.ride.path === c.path ? p.ride : new Ride(c.path, true);
  r.path = c.path;
  if (r.traffic) r.traffic.path = c.path;
  const offsets = [-1.4, -0.45, 0.45, 1.4];
  const s = atStart ? c.start[0] : sOverride;
  const v = atStart ? c.start[1] : vOverride;
  const u = atStart ? offsets[p.slot % 4] : uOverride;
  r.reset(s, v, u, 0, true);
  r.mine = true;
  p.ride = r;
  p.input = { steer: 0, slide: false, tuck: false };
  p.seq = 0;
  p.crashTimer = 0;
  p.respawning = false;
  p.safeUntil = Date.now() + SAFE_RESPAWN_MS;
  if (atStart) {
    p.leg = 1;
    p.checkpoints = 0;
    p.raceTime = 0;
    p.finishTime = 0;
    p.finishRank = 0;
  }
}

const LOAD_BARRIER_MS = 45000;
const RECONNECT_GRACE_MS = 20000;

function clearRoomTimers(room) {
  if (room.countdownTimer) { clearTimeout(room.countdownTimer); room.countdownTimer = null; }
  if (room.loadingTimer) { clearTimeout(room.loadingTimer); room.loadingTimer = null; }
}

function evictStaleSession(sid, keepClientId = null) {
  if (!sid) return;
  for (const room of rooms.values()) {
    for (const p of [...room.players.values()]) {
      if (p.sessionId === sid && p.id !== keepClientId && !p.connected) {
        leaveRoom({ id: p.id, roomCode: room.code });
      }
    }
  }
}

function handleDisconnect(client) {
  removeFromQueue(client.id, client.sessionId);
  if (!client.roomCode) return;
  const room = rooms.get(client.roomCode);
  client.roomCode = null;
  if (!room) return;
  const p = room.players.get(client.id);
  if (!p) return;
  // Ignore close events from a superseded socket after reconnect
  if (p.ws && p.ws !== client.ws) return;
  if (room.state === 'lobby' && !(room.rematchGraceUntil && Date.now() < room.rematchGraceUntil)) {
    leaveRoom({ id: client.id, roomCode: room.code });
    return;
  }
  p.connected = false;
  p.ws = null;
  if (p.disconnectTimer) clearTimeout(p.disconnectTimer);
  p.disconnectTimer = setTimeout(() => {
    p.disconnectTimer = null;
    if (!rooms.has(room.code)) return;
    leaveRoom({ id: p.id, roomCode: room.code });
  }, RECONNECT_GRACE_MS);
  broadcast(room, roomPayload(room));
  if (room.state === 'loading') maybeFinishLoadingBarrier(room);
}

function leaveRoom(client) {
  if (!client.roomCode) return;
  const room = rooms.get(client.roomCode);
  client.roomCode = null;
  if (!room) return;
  const p = room.players.get(client.id);
  if (p?.disconnectTimer) clearTimeout(p.disconnectTimer);
  room.players.delete(client.id);
  if (room.players.size === 0) {
    clearRoomTimers(room);
    rooms.delete(room.code);
    return;
  }
  if (room.hostId === client.id) {
    const nextHost = [...room.players.values()].find(x => x.connected) || room.players.values().next().value;
    room.hostId = nextHost.id;
    nextHost.ready = true;
    broadcast(room, { type: 'room_notice', text: `${nextHost.name} is now host` });
  } else if (p?.name) {
    broadcast(room, { type: 'room_notice', text: `${p.name} left` });
  }
  if (room.state === 'playing' && room.mode === 'competitive_race' && room.players.size > 0 && [...room.players.values()].every(x => x.finishTime > 0)) {
    room.state = 'finished';
  }
  broadcast(room, roomPayload(room));
  if (room.state === 'loading') maybeFinishLoadingBarrier(room);
}

function beginMatchAfterBarrier(room) {
  if (!rooms.has(room.code) || room.state !== 'loading') return;
  clearRoomTimers(room);
  const cfg = RACE_CONFIG[room.course] || RACE_CONFIG.coast;
  for (const p of room.players.values()) {
    p.crashCount = 0;
    p.score = 0;
    initPlayerRide(room, p, true);
  }
  if (room.mode === 'competitive_race') {
    const startAt = Date.now() + 3000;
    room.countdownStartAt = startAt;
    room.state = 'countdown';
    broadcast(room, roomPayload(room));
    broadcast(room, { type: 'countdown', seconds: 3, startAt, salt: room.salt, course: room.course, mode: room.mode, totalLegs: cfg.legs, totalCheckpoints: cfg.checkpoints.length });
    room.countdownTimer = setTimeout(() => {
      room.countdownTimer = null;
      if (!rooms.has(room.code)) return;
      for (const p of room.players.values()) initPlayerRide(room, p, true);
      room.state = 'playing';
      room.startedAt = Date.now();
      broadcast(room, { type: 'race_go', salt: room.salt, course: room.course, mode: room.mode, t: room.startedAt, totalLegs: cfg.legs, totalCheckpoints: cfg.checkpoints.length });
      broadcast(room, roomPayload(room));
    }, 3000);
  } else {
    room.state = 'playing';
    room.startedAt = Date.now();
    broadcast(room, roomPayload(room));
    broadcast(room, { type: 'race_go', salt: room.salt, course: room.course, mode: room.mode, t: room.startedAt, totalLegs: cfg.legs, totalCheckpoints: cfg.checkpoints.length });
  }
}

function maybeFinishLoadingBarrier(room) {
  if (room.state !== 'loading') return;
  const connected = [...room.players.values()].filter(p => p.connected);
  if (!connected.length) return;
  const readyCount = connected.filter(p => p.clientReady).length;
  broadcast(room, { type: 'loading_status', ready: readyCount, total: connected.length });
  if (readyCount >= connected.length) {
    beginMatchAfterBarrier(room);
  }
}

function startCountdownOrPlay(room) {
  const cfg = RACE_CONFIG[room.course] || RACE_CONFIG.coast;
  clearRoomTimers(room);
  room.rematchGraceUntil = 0;
  room.tick = 0;
  room.salt = (Math.random() * 1e5) | 0;
  room.finishOrder = [];
  room.state = 'loading';
  const now = Date.now();
  for (const p of room.players.values()) {
    p.crashCount = 0;
    p.score = 0;
    p.clientReady = false;
    p.joinedAt = now;
    initPlayerRide(room, p, true);
  }
  broadcast(room, roomPayload(room));
  broadcast(room, { type: 'prepare_race', salt: room.salt, course: room.course, mode: room.mode, totalLegs: cfg.legs, totalCheckpoints: cfg.checkpoints.length });
  maybeFinishLoadingBarrier(room);
  room.loadingTimer = setTimeout(() => {
    room.loadingTimer = null;
    beginMatchAfterBarrier(room);
  }, LOAD_BARRIER_MS);
}

const HOST = process.env.WS_HOST || '0.0.0.0';
const ROOT = process.cwd();
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.bin': 'application/octet-stream',
  '.woff2': 'font/woff2',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav'
};
const GZIP_EXT = new Set(['.html', '.js', '.css', '.json', '.svg']);
const httpServer = http.createServer((req, res) => {
  const urlPath = (req.url || '/').split('?')[0];
  let rel;
  try { rel = decodeURIComponent(urlPath === '/' ? '/index.html' : urlPath); }
  catch { res.writeHead(400); res.end('Bad request'); return; }
  const filePath = path.resolve(ROOT, '.' + rel);
  if (!filePath.startsWith(ROOT + path.sep) && filePath !== ROOT) {
    res.writeHead(403); res.end('Forbidden'); return;
  }
  if (rel.startsWith('/.')) {
    res.writeHead(403); res.end('Forbidden'); return;
  }
  fs.stat(filePath, (stErr, st) => {
    if (stErr || !st.isFile()) { res.writeHead(404); res.end('Not found'); return; }
    const etag = `W/"${st.size}-${Math.floor(st.mtimeMs)}"`;
    const isAsset = /^\/assets(-canyon|-forest)?\//.test(rel);
    const cacheControl = isAsset ? 'public, max-age=86400' : 'no-cache';
    if (req.headers['if-none-match'] === etag) {
      res.writeHead(304, { ETag: etag, 'Cache-Control': cacheControl });
      res.end();
      return;
    }
    fs.readFile(filePath, (err, data) => {
      if (err) { res.writeHead(404); res.end('Not found'); return; }
      const ext = path.extname(filePath).toLowerCase();
      const headers = {
        'Content-Type': MIME[ext] || 'application/octet-stream',
        'Cache-Control': cacheControl,
        ETag: etag
      };
      const ae = String(req.headers['accept-encoding'] || '');
      if (GZIP_EXT.has(ext) && ae.includes('gzip') && data.length > 512) {
        zlib.gzip(data, (zErr, gz) => {
          if (zErr) { res.writeHead(200, headers); res.end(data); return; }
          headers['Content-Encoding'] = 'gzip';
          headers.Vary = 'Accept-Encoding';
          res.writeHead(200, headers);
          res.end(gz);
        });
      } else {
        res.writeHead(200, headers);
        res.end(data);
      }
    });
  });
});
const wss = new WebSocketServer({ server: httpServer });
httpServer.listen(PORT, HOST, () => {
  console.log(`[Coast Runner Online] HTTP + WebSocket server listening on http://${HOST}:${PORT}`);
});

wss.on('connection', ws => {
  ws._lastPong = Date.now();
  const client = {
    id: `p${nextClientId++}`,
    ws,
    roomCode: null,
    alive: true
  };

  send(ws, { type: 'welcome', playerId: client.id, serverTime: Date.now() });

  ws.on('pong', () => {
    client.alive = true;
    ws._lastPong = Date.now();
  });

  ws.on('message', raw => {
    let msg;
    try {
      msg = JSON.parse(raw.toString());
    } catch {
      return;
    }
    if (!msg || typeof msg !== 'object') return;
    ws._lastPong = Date.now();

    switch (msg.type) {
      case 'ping':
        send(ws, { type: 'pong', t: msg.t, st: Date.now() });
        break;

      case 'hello': {
        const sid = String(msg.sessionId || '').slice(0, 48);
        if (!sid) break;
        client.sessionId = sid;
        for (const room of rooms.values()) {
          for (const p of room.players.values()) {
            if (p.sessionId === sid) {
              if (p.disconnectTimer) { clearTimeout(p.disconnectTimer); p.disconnectTimer = null; }
              const oldWs = p.ws;
              p.ws = ws;
              if (oldWs && oldWs !== ws) { try { oldWs.terminate(); } catch {} }
              p.connected = true;
              client.id = p.id;
              client.roomCode = room.code;
              send(ws, { type: 'welcome', playerId: p.id, serverTime: Date.now(), reconnected: true });
              send(ws, roomPayload(room));
              const cfg = RACE_CONFIG[room.course] || RACE_CONFIG.coast;
              const winner = [...room.players.values()].find(x => x.finishRank === 1 && x.finishTime > 0);
              const sendWin = pl => send(ws, {
                type: 'player_finished',
                playerId: pl.id,
                name: pl.name,
                time: +pl.finishTime.toFixed(2),
                rank: pl.finishRank,
                checkpoints: pl.checkpoints,
                totalCheckpoints: cfg.checkpoints.length,
                crashCount: pl.crashCount,
                bestTime: +(pl.bestTime || pl.finishTime).toFixed(2)
              });
              if (room.state === 'loading') {
                send(ws, { type: 'prepare_race', salt: room.salt, course: room.course, mode: room.mode, totalLegs: cfg.legs, totalCheckpoints: cfg.checkpoints.length });
              } else if (room.state === 'countdown') {
                send(ws, { type: 'countdown', seconds: Math.max(1, Math.ceil(((room.countdownStartAt || Date.now()) - Date.now()) / 1000)), startAt: room.countdownStartAt, salt: room.salt, course: room.course, mode: room.mode, totalLegs: cfg.legs, totalCheckpoints: cfg.checkpoints.length });
              } else if (p.finishTime > 0) {
                if (winner && winner.id !== p.id) sendWin(winner);
                sendWin(p);
              } else if (room.state === 'playing') {
                const startS = COURSES[room.course]?.start[0] ?? 73.5;
                send(ws, { type: 'race_go', salt: room.salt, course: room.course, mode: room.mode, t: room.startedAt, totalLegs: cfg.legs, totalCheckpoints: cfg.checkpoints.length, resume: { leg: p.leg, s: p.ride ? +p.ride.s.toFixed(3) : startS, u: p.ride ? +p.ride.u.toFixed(3) : 0, v: p.ride ? +p.ride.v.toFixed(3) : 18, rt: +p.raceTime.toFixed(2), sc: p.score || 0 } });
                if (winner) sendWin(winner);
              }
              broadcast(room, { type: 'room_notice', text: `${p.name} reconnected` }, p.id);
              broadcast(room, roomPayload(room), p.id);
              return;
            }
          }
        }
        send(ws, { type: 'session_lost' });
        break;
      }

      case 'create_room': {
        const sid = String(msg.sessionId || client.sessionId || '').slice(0, 48);
        removeFromQueue(client.id, sid);
        evictStaleSession(sid, client.id);
        leaveRoom(client);
        const code = makeCode();
        const course = COURSES[msg.course] ? msg.course : 'coast';
        const mode = msg.mode === 'competitive_race' ? 'competitive_race' : 'free_ride';
        const room = {
          code,
          hostId: client.id,
          mode,
          course,
          state: 'lobby',
          salt: (Math.random() * 1e5) | 0,
          tick: 0,
          startedAt: 0,
          countdownTimer: null,
          loadingTimer: null,
          finishOrder: [],
          players: new Map()
        };
        const player = {
          id: client.id,
          sessionId: sid,
          ws,
          slot: 0,
          name: cleanName(msg.name, `Rider-${client.id}`),
          ready: true,
          connected: true,
          ride: null,
          input: { steer: 0, slide: false, tuck: false },
          seq: 0,
          leg: 1,
          checkpoints: 0,
          crashCount: 0,
          bestTime: 0,
          raceTime: 0,
          finishTime: 0,
          finishRank: 0,
          crashTimer: 0,
          respawning: false,
          safeUntil: 0
        };
        room.players.set(client.id, player);
        rooms.set(code, room);
        client.roomCode = code;
        send(ws, roomPayload(room));
        break;
      }

      case 'join_room': {
        const code = String(msg.code || '').toUpperCase().trim();
        const room = rooms.get(code);
        if (!room) {
          send(ws, { type: 'error', code: 'room_not_found', message: `Room "${code}" not found.` });
          break;
        }
        if (room.players.has(client.id)) {
          send(ws, roomPayload(room));
          break;
        }
        if (room.players.size >= MAX_PLAYERS) {
          send(ws, { type: 'error', code: 'room_full', message: `Room ${code} is full (${MAX_PLAYERS}/${MAX_PLAYERS}).` });
          break;
        }
        if (room.state === 'finished') {
          send(ws, { type: 'error', code: 'race_finished', message: 'Race finished. Wait for host to return to lobby.' });
          break;
        }
        if (room.state === 'playing' && room.mode === 'competitive_race') {
          send(ws, { type: 'error', code: 'race_in_progress', message: 'Competitive Race is already in progress.' });
          break;
        }
        const sid = String(msg.sessionId || client.sessionId || '').slice(0, 48);
        removeFromQueue(client.id, sid);
        evictStaleSession(sid, client.id);
        leaveRoom(client);
        const player = {
          id: client.id,
          sessionId: sid,
          ws,
          slot: assignSlot(room),
          name: cleanName(msg.name, `Rider-${client.id}`),
          ready: false,
          connected: true,
          ride: null,
          input: { steer: 0, slide: false, tuck: false },
          seq: 0,
          leg: 1,
          checkpoints: 0,
          crashCount: 0,
          bestTime: 0,
          raceTime: 0,
          finishTime: 0,
          finishRank: 0,
          crashTimer: 0,
          respawning: false,
          safeUntil: 0
        };
        room.players.set(client.id, player);
        client.roomCode = code;
        const cfg = RACE_CONFIG[room.course] || RACE_CONFIG.coast;
        if (room.state === 'playing') {
          player.clientReady = false;
          player.joinedAt = Date.now();
          initPlayerRide(room, player, true);
          send(ws, roomPayload(room));
          send(ws, { type: 'race_go', salt: room.salt, course: room.course, mode: room.mode, t: room.startedAt, totalLegs: cfg.legs, totalCheckpoints: cfg.checkpoints.length });
          broadcast(room, { type: 'room_notice', text: `${player.name} joined` }, client.id);
          broadcast(room, roomPayload(room), client.id);
        } else if (room.state === 'loading') {
          player.clientReady = false;
          broadcast(room, roomPayload(room));
          send(ws, { type: 'prepare_race', salt: room.salt, course: room.course, mode: room.mode, totalLegs: cfg.legs, totalCheckpoints: cfg.checkpoints.length });
          maybeFinishLoadingBarrier(room);
        } else if (room.state === 'countdown') {
          player.clientReady = false;
          initPlayerRide(room, player, true);
          broadcast(room, roomPayload(room));
          send(ws, { type: 'countdown', seconds: Math.max(1, Math.ceil(((room.countdownStartAt || Date.now()) - Date.now()) / 1000)), startAt: room.countdownStartAt, salt: room.salt, course: room.course, mode: room.mode, totalLegs: cfg.legs, totalCheckpoints: cfg.checkpoints.length });
        } else {
          broadcast(room, { type: 'room_notice', text: `${player.name} joined` }, client.id);
          broadcast(room, roomPayload(room));
        }
        break;
      }

      case 'quick_match': {
        const sid = String(msg.sessionId || client.sessionId || '').slice(0, 48);
        removeFromQueue(client.id, sid);
        let target = null;
        for (const r of rooms.values()) {
          if (r.state === 'lobby' && r.players.size < MAX_PLAYERS) {
            target = r;
            break;
          }
        }
        if (target) {
          evictStaleSession(sid, client.id);
          leaveRoom(client);
          const player = {
            id: client.id,
            sessionId: sid,
            ws,
            slot: assignSlot(target),
            name: cleanName(msg.name, `Rider-${client.id}`),
            ready: false,
            connected: true,
            ride: null,
            input: { steer: 0, slide: false, tuck: false },
            seq: 0,
            leg: 1,
            checkpoints: 0,
            crashCount: 0,
            bestTime: 0,
            raceTime: 0,
            finishTime: 0,
            finishRank: 0,
            crashTimer: 0,
            respawning: false,
            safeUntil: 0
          };
          target.players.set(client.id, player);
          client.roomCode = target.code;
          broadcast(target, { type: 'room_notice', text: `${player.name} joined` }, client.id);
          broadcast(target, roomPayload(target));
          break;
        }
        evictStaleSession(sid, client.id);
        leaveRoom(client);
        matchQueue.push({
          client,
          ws,
          sessionId: sid,
          name: cleanName(msg.name, `Rider-${client.id}`),
          mode: msg.mode === 'competitive_race' ? 'competitive_race' : 'free_ride',
          course: COURSES[msg.course] ? msg.course : 'coast',
          enqueuedAt: Date.now()
        });
        send(ws, { type: 'match_queued', count: matchQueue.length });
        if (matchQueue.length >= 2) {
          const batch = matchQueue.splice(0, MAX_PLAYERS);
          const first = batch[0];
          const code = makeCode();
          const room = {
            code,
            hostId: first.client.id,
            mode: first.mode,
            course: first.course,
            state: 'lobby',
          salt: (Math.random() * 1e5) | 0,
            tick: 0,
            startedAt: 0,
            countdownTimer: null,
            loadingTimer: null,
            finishOrder: [],
            players: new Map()
          };
          rooms.set(code, room);
          batch.forEach((item, idx) => {
            const p = {
              id: item.client.id,
              sessionId: item.sessionId,
              ws: item.ws,
              slot: idx,
              name: item.name,
              ready: idx === 0,
              connected: true,
              ride: null,
              input: { steer: 0, slide: false, tuck: false },
              seq: 0,
              leg: 1,
              checkpoints: 0,
              crashCount: 0,
              bestTime: 0,
              raceTime: 0,
              finishTime: 0,
              finishRank: 0,
              crashTimer: 0,
              respawning: false,
              safeUntil: 0
            };
            room.players.set(item.client.id, p);
            item.client.roomCode = code;
          });
          broadcast(room, roomPayload(room));
        }
        break;
      }

      case 'cancel_match': {
        removeFromQueue(client.id, client.sessionId);
        send(ws, { type: 'match_cancelled' });
        break;
      }

      case 'set_ready': {
        const room = rooms.get(client.roomCode);
        const p = room?.players.get(client.id);
        if (!p) break;
        p.ready = !!msg.ready;
        broadcast(room, roomPayload(room));
        break;
      }

      case 'set_mode': {
        const room = rooms.get(client.roomCode);
        if (!room || room.hostId !== client.id || room.state !== 'lobby') break;
        if (msg.mode === 'free_ride' || msg.mode === 'competitive_race') room.mode = msg.mode;
        if (COURSES[msg.course]) room.course = msg.course;
        broadcast(room, roomPayload(room));
        break;
      }

      case 'start_game': {
        const room = rooms.get(client.roomCode);
        if (!room || room.hostId !== client.id || room.state !== 'lobby') break;
        if (room.mode === 'competitive_race') {
          const unready = [...room.players.values()].filter(p => p.id !== room.hostId && !p.ready);
          if (unready.length > 0) {
            send(ws, { type: 'error', code: 'not_ready', message: 'All players must be ready for Competitive Race.' });
            break;
          }
        }
        startCountdownOrPlay(room);
        break;
      }

      case 'return_lobby': {
        const room = rooms.get(client.roomCode);
        if (!room || room.hostId !== client.id) break;
        clearRoomTimers(room);
        room.state = 'lobby';
        room.rematchGraceUntil = Date.now() + RECONNECT_GRACE_MS;
        room.finishOrder = [];
        room.salt = (Math.random() * 1e5) | 0;
        for (const p of room.players.values()) {
          p.ready = p.id === room.hostId;
          p.finishTime = 0;
          p.finishRank = 0;
          p.checkpoints = 0;
          p.raceTime = 0;
          p.crashCount = 0;
          p.score = 0;
          p.leg = 1;
          p.clientReady = false;
          p.respawning = false;
          p.crashTimer = 0;
        }
        broadcast(room, { type: 'returned_lobby', code: room.code });
        broadcast(room, roomPayload(room));
        break;
      }

      case 'client_ready': {
        const room = rooms.get(client.roomCode);
        const p = room?.players.get(client.id);
        if (p && !p.clientReady) {
          p.clientReady = true;
          if (room.state === 'loading') {
            maybeFinishLoadingBarrier(room);
          } else if (room.state === 'playing' && p.ride && p.leg === 1 && p.checkpoints === 0 && p.raceTime === 0) {
            p.crashCount = 0;
            initPlayerRide(room, p, true);
          }
        }
        break;
      }

      case 'input': {
        const room = rooms.get(client.roomCode);
        const p = room?.players.get(client.id);
        if (!p || room.state !== 'playing') break;
        const seq = Number(msg.seq) || 0;
        if (seq > 0 && seq <= p.seq) break;
        const steer = Math.max(-1, Math.min(1, Number(msg.steer) || 0));
        p.input = { steer, slide: !!msg.slide, tuck: !!msg.tuck };
        if (typeof msg.score === 'number' && msg.score >= 0 && msg.score < 1e7) p.score = Math.round(msg.score);
        if (seq > 0) p.seq = seq;
        break;
      }

      case 'crash_notice': {
        const room = rooms.get(client.roomCode);
        const p = room?.players.get(client.id);
        if (!p || room.state !== 'playing' || !p.ride || p.finishTime > 0 || p.respawning || p.ride.crash > 0) break;
        if (Date.now() < p.safeUntil) {
          send(ws, {
            type: 'crash_rejected',
            playerId: p.id,
            leg: p.leg,
            s: +p.ride.s.toFixed(3),
            u: +p.ride.u.toFixed(3),
            v: +p.ride.v.toFixed(3),
            vu: +p.ride.vu.toFixed(3),
            raceTime: +p.raceTime.toFixed(3)
          });
          break;
        }
        const c = COURSES[room.course] || COURSES.coast;
        use(c.run);
        begin(c.run);
        p.ride.tumble();
        break;
      }

      // Client-sent checkpoint triggers are strictly validated against authoritative leg & s
      case 'checkpoint_claim': {
        const room = rooms.get(client.roomCode);
        const p = room?.players.get(client.id);
        if (!p || room.state !== 'playing' || !p.ride || room.mode !== 'competitive_race') break;
        const cfg = RACE_CONFIG[room.course] || RACE_CONFIG.coast;
        const nextCp = cfg.checkpoints[p.checkpoints];
        if (!nextCp || Number(msg.cp) !== nextCp.id || p.leg < nextCp.leg || (p.leg === nextCp.leg && p.ride.s < nextCp.s - 2)) {
          send(ws, { type: 'error', code: 'invalid_checkpoint', message: `Rejected checkpoint ${msg.cp}.` });
        }
        break;
      }

      case 'leave_room':
        removeFromQueue(client.id, client.sessionId);
        leaveRoom(client);
        send(ws, { type: 'left_room' });
        break;
    }
  });

  ws.on('close', () => handleDisconnect(client));
  ws.on('error', () => handleDisconnect(client));
});

// Authoritative 60 Hz simulation step
setInterval(() => {
  const dt = 1 / SIM_HZ;
  for (const room of rooms.values()) {
    if (room.state !== 'playing') continue;
    const c = COURSES[room.course] || COURSES.coast;
    const cfg = RACE_CONFIG[room.course] || RACE_CONFIG.coast;
    use(c.run);
    begin(c.run);
    room.tick++;

    for (const p of room.players.values()) {
      const r = p.ride;
      if (!r) continue;
      if (!p.clientReady && Date.now() - (p.joinedAt || room.startedAt) < 90000) continue;
      if (p.finishTime > 0) continue;

      if (r.crash > 0) {
        if (!p.respawning) {
          p.respawning = true;
          p.crashTimer = 0;
          p.crashCount++;
          broadcast(room, { type: 'player_crashed', playerId: p.id, s: +r.s.toFixed(2), leg: p.leg });
        }
        p.crashTimer += dt;
        if (p.crashTimer >= RESPAWN_DELAY_S) {
          if (room.mode === 'competitive_race') {
            // Competitive Race: respawn ONLY this player at their last passed checkpoint (or Leg 1 START if cp === 0)
            const cp = p.checkpoints > 0 ? cfg.checkpoints[p.checkpoints - 1] : null;
            if (cp) {
              p.leg = cp.leg;
              initPlayerRide(room, p, false, cp.s, RESPAWN_SPEED, 0);
            } else {
              initPlayerRide(room, p, true);
              p.ride.v = RESPAWN_SPEED;
              p.ride.u = 0;
            }
          } else {
            // Free Ride: individual recovery 18m before crash site on current leg
            const respawnS = Math.max(c.start[0], Math.min(r.s - 18, c.finish - 20));
            initPlayerRide(room, p, false, respawnS, 14, 0);
          }
          send(p.ws, {
            type: 'player_respawned',
            playerId: p.id,
            mode: room.mode,
            leg: p.leg,
            s: +p.ride.s.toFixed(3),
            u: +p.ride.u.toFixed(3),
            v: +p.ride.v.toFixed(3),
            checkpoints: p.checkpoints,
            raceTime: +p.raceTime.toFixed(3),
            safeUntil: p.safeUntil
          });
        }
        continue;
      }

      if (!p.finishTime) p.raceTime += dt;
      r.step(dt, p.input);
      if (r.events.length) r.events.length = 0;
      // Enforce post-spawn / post-checkpoint immunity on the authoritative sim too (prevents respawn-crash loops)
      if (Date.now() < p.safeUntil && r.crash > 0) {
        r.crash = 0;
        r.fall = null;
        r.u = clamp(r.u, -3.4, 3.4);
        r.vu *= 0.2;
        r.v = Math.max(10, Math.min(r.v, 22));
      }

      // Authoritative sequential checkpoint validation
      if (room.mode === 'competitive_race' && !p.finishTime) {
        const nextCp = cfg.checkpoints[p.checkpoints];
        if (nextCp && (p.leg > nextCp.leg || (p.leg === nextCp.leg && r.s >= nextCp.s))) {
          p.checkpoints = nextCp.id;
          broadcast(room, {
            type: 'checkpoint_passed',
            playerId: p.id,
            cp: p.checkpoints,
            total: cfg.checkpoints.length,
            time: +p.raceTime.toFixed(2)
          });
        }
      }

      // Multi-leg continuous transition & finish validation
      if (r.s >= c.finish && !p.finishTime) {
        if (room.mode === 'competitive_race') {
          if (p.leg < cfg.legs) {
            p.leg++;
            const keepV = clamp(r.v, 14, 18);
            const keepU = clamp(r.u, -1.5, 1.5);
            initPlayerRide(room, p, false, c.start[0], keepV, keepU);
            broadcast(room, {
              type: 'player_next_leg',
              playerId: p.id,
              leg: p.leg,
              s: +p.ride.s.toFixed(3),
              u: +p.ride.u.toFixed(3),
              v: +p.ride.v.toFixed(3)
            });
          } else if (p.checkpoints >= cfg.checkpoints.length) {
            // Validated finish after all sequential checkpoints
            p.finishTime = p.raceTime;
            if (!p.bestTime || p.finishTime < p.bestTime) p.bestTime = p.finishTime;
            room.finishOrder.push(p.id);
            p.finishRank = room.finishOrder.length;
            broadcast(room, {
              type: 'player_finished',
              playerId: p.id,
              name: p.name,
              time: +p.finishTime.toFixed(2),
              rank: p.finishRank,
              checkpoints: p.checkpoints,
              totalCheckpoints: cfg.checkpoints.length,
              crashCount: p.crashCount,
              bestTime: +p.bestTime.toFixed(2)
            });
            if ([...room.players.values()].every(x => x.finishTime > 0)) {
              room.state = 'finished';
              broadcast(room, roomPayload(room));
            }
          }
        } else {
          // Free Ride: seamlessly loops legs so players can explore continuously
          p.leg++;
          const keepV = clamp(r.v, 14, 18);
          const keepU = clamp(r.u, -1.5, 1.5);
          initPlayerRide(room, p, false, c.start[0], keepV, keepU);
          broadcast(room, {
            type: 'player_next_leg',
            playerId: p.id,
            leg: p.leg,
            s: +p.ride.s.toFixed(3),
            u: +p.ride.u.toFixed(3),
            v: +p.ride.v.toFixed(3)
          });
        }
      }
    }
  }
}, 1000 / SIM_HZ);

// Compact 20 Hz snapshot broadcast
setInterval(() => {
  const now = Date.now();
  for (const room of rooms.values()) {
    if (room.state !== 'playing' && room.state !== 'finished') continue;
    const c = COURSES[room.course] || COURSES.coast;
    const cfg = RACE_CONFIG[room.course] || RACE_CONFIG.coast;
    const legLen = Math.max(1, c.finish - c.start[0]);
    const snap = {
      type: 'snapshot',
      t: now,
      tick: room.tick,
      simHz: SIM_HZ,
      snapHz: SNAP_HZ,
      state: room.state,
      totalLegs: cfg.legs,
      totalCp: cfg.checkpoints.length,
      players: [...room.players.values()].map(p => {
        const r = p.ride;
        if (!r) return null;
        const totalS = (p.leg - 1) * legLen + Math.max(0, r.s - c.start[0]);
        return {
          id: p.id,
          slot: p.slot,
          name: p.name,
          seq: p.seq,
          leg: p.leg,
          ts: +totalS.toFixed(2),
          s: +r.s.toFixed(3),
          u: +r.u.toFixed(3),
          v: +r.v.toFixed(3),
          vu: +r.vu.toFixed(3),
          lean: +r.lean.toFixed(4),
          slideW: +r.slideW.toFixed(3),
          tuck: +r.tuck.toFixed(3),
          steer: +p.input.steer.toFixed(3),
          slide: p.input.slide ? 1 : 0,
          conn: p.connected ? 1 : 0,
          crash: r.crash > 0 ? 1 : 0,
          safe: now < p.safeUntil ? 1 : 0,
          done: p.finishTime ? +p.finishTime.toFixed(3) : 0,
          rt: +p.raceTime.toFixed(2),
          cp: p.checkpoints,
          sc: p.score || 0,
          cc: p.crashCount,
          best: p.bestTime ? +p.bestTime.toFixed(2) : 0,
          rank: p.finishRank,
          cur: r.moves.cursors().map(cu => [cu.clip, +cu.t.toFixed(3), +cu.w.toFixed(3)])
        };
      }).filter(Boolean)
    };
    broadcast(room, snap);
  }
}, 1000 / SNAP_HZ);

// Stale connection & heartbeat check
setInterval(() => {
  const now = Date.now();
  for (let i = matchQueue.length - 1; i >= 0; i--) {
    const q = matchQueue[i];
    if (!q.ws || q.ws.readyState !== 1) {
      matchQueue.splice(i, 1);
    } else if (now - q.enqueuedAt > 20000) {
      matchQueue.splice(i, 1);
      send(q.ws, { type: 'match_timeout', message: 'No other riders found right now. Try creating a room!' });
    }
  }
  for (const ws of wss.clients) {
    if (ws.readyState !== 1) continue;
    ws.ping();
  }
  for (const room of rooms.values()) {
    for (const p of room.players.values()) {
      if (p.ws && now - p.ws._lastPong > STALE_MS) {
        p.ws.terminate();
      }
    }
  }
}, HEARTBEAT_MS);
