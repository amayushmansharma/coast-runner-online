// Coast Runner Online — WebSocket client, 100ms remote interpolation, local prediction & reconciliation
import { place, crown, clamp, mix } from './world.js';

const INTERP_MS = 100;

function matFromPath(path, s, u, lean = 0, slip = 0) {
  const p = path.at(s);
  const P = place(path, s, u, crown(u));
  const h = p.h + slip;
  const sh = Math.sin(h), ch = Math.cos(h);
  const g = p.g;
  const F = [sh, ch, -g];
  const fl = Math.hypot(...F) || 1;
  F[0] /= fl; F[1] /= fl; F[2] /= fl;
  const R0 = [ch, -sh, 0];
  const U0 = [
    R0[1] * F[2] - R0[2] * F[1],
    R0[2] * F[0] - R0[0] * F[2],
    R0[0] * F[1] - R0[1] * F[0]
  ];
  const cl = Math.cos(lean), sl = Math.sin(lean);
  const R = [0, 1, 2].map(i => R0[i] * cl - U0[i] * sl);
  const U = [0, 1, 2].map(i => U0[i] * cl + R0[i] * sl);
  const m = new Float32Array(16);
  m[0] = R[0]; m[1] = R[1]; m[2] = R[2];
  m[4] = F[0]; m[5] = F[1]; m[6] = F[2];
  m[8] = U[0]; m[9] = U[1]; m[10] = U[2];
  m[12] = P[0]; m[13] = P[1]; m[14] = P[2];
  m[15] = 1;
  return { m, P, r: R, f: F, s, u, up: U };
}

export class NetClient {
  constructor() {
    this.ws = null;
    this.connected = false;
    this.playerId = null;
    this.sessionId = (() => {
      try {
        let s = sessionStorage.getItem('cr_sid');
        if (!s) {
          s = (crypto.randomUUID?.() || (Math.random().toString(36).slice(2) + Date.now().toString(36)));
          sessionStorage.setItem('cr_sid', s);
        }
        return s;
      } catch {
        return Math.random().toString(36).slice(2) + Date.now().toString(36);
      }
    })();
    this.room = null;
    this.rtt = 0;
    this.seq = 0;
    this.active = false;
    this.waitingBarrier = false;
    this.roomSalt = null;
    this.countdown = 0;
    this.snaps = [];
    this.pendingRespawn = null;
    this.pendingCrashReject = null;
    this.pendingLeg = null;
    this.localLeg = 1;
    this.crashSent = false;
    this.finishedInfo = null;
    this.manualLeave = false;
    this.reconnectAttempts = 0;
    this.reconnectState = 'idle';
    this.reconnectTimer = null;
    this.simHz = 60;
    this.snapHz = 20;
    this.lastSnapTick = 0;
    this.lastSnapAt = 0;
    this.jitterMs = 0;
    this.interpMs = INTERP_MS;
    this.driftS = 0;
    this.driftU = 0;
    this.activeSlots = 0;
    this.onRoom = null;
    this.onError = null;
    this.onMatchStatus = null;
    this.onReturnedLobby = null;
    this.onPrepare = null;
    this.onLoadingStatus = null;
    this.onStart = null;
    this.onCountdown = null;
    this.onHud = null;
    this.onCheckpoint = null;
    this.onOtherCheckpoint = null;
    this.onOtherCrash = null;
    this.onRoomNotice = null;
    this.onFinished = null;
    this.onOtherFinished = null;
    this.onReconnectState = null;
    this.onSessionLost = null;
    this.pendingResume = null;
    this.pingTimer = null;
    this.lastInputAt = 0;
    this.lastInput = '';
    this._connectPromise = null;
    this._waking = false;
    this._reconcileAfter = 0;
    this.safeUntilLocal = 0;
  }

  wsUrl() {
    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const WS_PROD = 'wss://coast-runner.onrender.com';
    const isLocal = /^(localhost|127\.0\.0\.1)$/.test(location.hostname);
    return new URLSearchParams(location.search).get('ws') || (isLocal ? `${proto}//${location.host}` : WS_PROD);
  }

  wake() {
    if (this._waking || this.connected) return;
    const url = this.wsUrl();
    if (!/^wss:\/\//.test(url)) return;
    this._waking = true;
    const httpUrl = url.replace(/^wss:/, 'https:').replace(/\/?$/, '/package.json');
    fetch(httpUrl, { mode: 'no-cors', cache: 'no-store' })
      .catch(() => {})
      .finally(() => { setTimeout(() => { this._waking = false; }, 10000); });
  }

  connect() {
    if (this.ws && this.ws.readyState === 1) {
      return Promise.resolve();
    }
    if (this._connectPromise) {
      return this._connectPromise;
    }
    const p = new Promise((resolve, reject) => {
      let settled = false;
      const done = (ok, err) => {
        if (settled) return;
        settled = true;
        clearTimeout(to);
        this._connectPromise = null;
        ok ? resolve() : reject(err);
      };
      const url = this.wsUrl();
      const ws = new WebSocket(url);
      this.ws = ws;
      const to = setTimeout(() => {
        try { ws.close(); } catch {}
        done(false, new Error('Multiplayer server unreachable'));
      }, 15000);
      ws.onopen = () => {
        this.connected = true;
        this.manualLeave = false;
        this.reconnectAttempts = 0;
        this.reconnectState = 'connected';
        this.onReconnectState?.(this.reconnectState);
        this.send({ type: 'hello', sessionId: this.sessionId });
        if (this.pingTimer) clearInterval(this.pingTimer);
        this.pingTimer = setInterval(() => {
          if (ws.readyState === 1) ws.send(JSON.stringify({ type: 'ping', t: performance.now() }));
        }, 2000);
        done(true);
      };
      ws.onerror = () => {
        this.connected = false;
        done(false, new Error('Multiplayer server unreachable'));
      };
      ws.onclose = () => {
        this.connected = false;
        if (this.pingTimer) { clearInterval(this.pingTimer); this.pingTimer = null; }
        const wasConnecting = !settled;
        done(false, new Error('Multiplayer server unreachable'));
        if (this.room && !this.manualLeave) {
          this.onMatchStatus?.({ queued: false });
          this.scheduleReconnect();
        } else {
          this.reconnectState = 'disconnected';
          this.onReconnectState?.(this.reconnectState);
          if (!wasConnecting && !this._retryingWake) {
            this.onMatchStatus?.({ queued: false, timeout: 'Disconnected from server.' });
          } else {
            this.onMatchStatus?.({ queued: false });
          }
        }
      };
      ws.onmessage = ev => {
        let msg;
        try { msg = JSON.parse(ev.data); } catch { return; }
        this.handle(msg);
      };
    });
    this._connectPromise = p;
    return p;
  }

  async connectWithWake(onStatus) {
    if (this.ws && this.ws.readyState === 1) return;
    this._retryingWake = true;
    const deadline = Date.now() + 65000;
    let attempt = 0;
    try {
      while (true) {
        if (attempt > 0) {
          this.wake();
          onStatus?.('Waking up multiplayer server... (takes ~30–45s on free tier)');
        }
        try {
          await this.connect();
          return;
        } catch (err) {
          attempt++;
          if (Date.now() >= deadline) throw new Error('Multiplayer server did not respond. Please refresh and try again.');
          await new Promise(r => setTimeout(r, 2500));
        }
      }
    } finally {
      this._retryingWake = false;
    }
  }

  send(obj) {
    if (this.ws && this.ws.readyState === 1) {
      this.ws.send(JSON.stringify(obj));
    }
  }

  handle(msg) {
    switch (msg.type) {
      case 'welcome':
        this.playerId = msg.playerId;
        break;
      case 'pong':
        this.rtt = Math.round(performance.now() - msg.t);
        break;
      case 'error':
        this.onError?.(msg.message || msg.code);
        break;
      case 'room_state':
        this.room = msg;
        this.onMatchStatus?.(null);
        this.onRoom?.(msg);
        break;
      case 'match_queued':
        this.onMatchStatus?.({ queued: true, count: msg.count || 1 });
        break;
      case 'match_cancelled':
        this.onMatchStatus?.({ queued: false });
        break;
      case 'match_timeout':
        this.onMatchStatus?.({ queued: false, timeout: msg.message });
        break;
      case 'left_room':
        this.room = null;
        this.active = false;
        this.waitingBarrier = false;
        this.countdown = 0;
        this.roomSalt = null;
        this.lastSnapTick = 0;
        this.lastSnapAt = 0;
        this.pendingRespawn = null;
        this.pendingCrashReject = null;
        this.pendingLeg = null;
        this.pendingResume = null;
        this.finishedInfo = null;
        this.crashSent = false;
        this.snaps.length = 0;
        this.onRoom?.(null);
        break;
      case 'session_lost':
        if (this.room) {
          const wasActive = this.active || this.waitingBarrier || this.countdown > 0;
          this.room = null;
          this.active = false;
          this.waitingBarrier = false;
          this.countdown = 0;
          this.roomSalt = null;
          this.lastSnapTick = 0;
          this.lastSnapAt = 0;
          this.pendingRespawn = null;
          this.pendingCrashReject = null;
          this.pendingLeg = null;
          this.pendingResume = null;
          this.finishedInfo = null;
          this.crashSent = false;
          this.snaps.length = 0;
          this.onSessionLost?.(wasActive);
          this.onError?.('Session expired or server restarted. Please rejoin.');
          this.onRoom?.(null);
        }
        break;
      case 'prepare_race':
        this.waitingBarrier = true;
        this.countdown = 0;
        this.active = false;
        if (typeof msg.salt === 'number') this.roomSalt = msg.salt;
        this.lastSnapTick = 0;
        this.lastSnapAt = 0;
        this.snaps.length = 0;
        this.pendingRespawn = null;
        this.pendingLeg = null;
        this.localLeg = 1;
        this.crashSent = false;
        this.finishedInfo = null;
        this.onPrepare?.(msg);
        break;
      case 'returned_lobby':
        this.active = false;
        this.waitingBarrier = false;
        this.countdown = 0;
        this.onReturnedLobby?.(msg);
        break;
      case 'loading_status':
        this.onLoadingStatus?.(msg);
        break;
      case 'countdown':
        this.waitingBarrier = false;
        this.countdown = msg.seconds;
        if (typeof msg.salt === 'number') this.roomSalt = msg.salt;
        this.onCountdown?.(msg);
        break;
      case 'race_go':
        this.waitingBarrier = false;
        this.countdown = 0;
        this.active = true;
        if (typeof msg.salt === 'number') this.roomSalt = msg.salt;
        this.lastSnapTick = 0;
        this.lastSnapAt = 0;
        this.snaps.length = 0;
        this.pendingRespawn = null;
        this.pendingLeg = null;
        this.pendingResume = msg.resume || null;
        this.localLeg = msg.resume?.leg || 1;
        this._reconcileAfter = performance.now();
        this.safeUntilLocal = performance.now() + 2500;
        this.crashSent = false;
        this.finishedInfo = null;
        this.onStart?.(msg);
        break;
      case 'room_notice':
        this.onRoomNotice?.(msg.text || '');
        break;
      case 'player_crashed':
        if (msg.playerId !== this.playerId) this.onOtherCrash?.(msg);
        break;
      case 'snapshot': {
        if (typeof msg.tick === 'number' && msg.tick <= this.lastSnapTick) break;
        if (typeof msg.tick === 'number') this.lastSnapTick = msg.tick;
        const now = performance.now();
        if (this.lastSnapAt > 0) {
          const dt = now - this.lastSnapAt;
          const expected = 1000 / (msg.snapHz || 20);
          const j = Math.abs(dt - expected);
          this.jitterMs = this.jitterMs * 0.85 + j * 0.15;
          this.interpMs = clamp(Math.round(90 + this.jitterMs * 1.5), 85, 180);
        }
        this.lastSnapAt = now;
        this.snaps.push({ localAt: now, data: msg });
        if (this.snaps.length > 12) this.snaps.shift();
        if (msg.simHz) this.simHz = msg.simHz;
        if (msg.snapHz) this.snapHz = msg.snapHz;
        if (this.room) {
          this.room.state = msg.state;
        }
        this.onHud?.(msg);
        break;
      }
      case 'checkpoint_passed':
        if (msg.playerId === this.playerId) {
          this.onCheckpoint?.(msg);
        } else {
          this.onOtherCheckpoint?.(msg);
        }
        break;
      case 'player_next_leg':
        if (msg.playerId === this.playerId) {
          this.pendingLeg = msg;
          this.localLeg = msg.leg;
        }
        break;
      case 'player_finished':
        if (msg.playerId === this.playerId) {
          this.finishedInfo = msg;
          this.onFinished?.(msg);
        } else {
          this.onOtherFinished?.(msg);
        }
        break;
      case 'player_respawned':
        if (msg.playerId === this.playerId) {
          this.pendingRespawn = msg;
          this.pendingCrashReject = null;
          this.localLeg = msg.leg || 1;
          this.crashSent = false;
        }
        break;
      case 'crash_rejected':
        if (msg.playerId === this.playerId) {
          this.pendingCrashReject = msg;
          this.crashSent = false;
        }
        break;
    }
  }

  scheduleReconnect() {
    if (this.reconnectTimer || this.manualLeave) return;
    if (this.reconnectAttempts >= 5) {
      this.reconnectState = 'failed';
      this.onReconnectState?.(this.reconnectState);
      this.onError?.('Connection lost. Please rejoin.');
      return;
    }
    const delay = Math.min(8000, 500 * Math.pow(2, this.reconnectAttempts));
    this.reconnectAttempts++;
    this.reconnectState = `reconnecting (${this.reconnectAttempts}/5)`;
    this.onReconnectState?.(this.reconnectState);
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.connect().catch(() => this.scheduleReconnect());
    }, delay);
  }

  async createRoom({ name, mode, course }, onStatus) {
    this.manualLeave = false;
    if (this.reconnectTimer) { clearTimeout(this.reconnectTimer); this.reconnectTimer = null; }
    await this.connectWithWake(onStatus);
    this.send({ type: 'create_room', name, mode, course, sessionId: this.sessionId });
  }

  async joinRoom({ code, name }, onStatus) {
    this.manualLeave = false;
    if (this.reconnectTimer) { clearTimeout(this.reconnectTimer); this.reconnectTimer = null; }
    await this.connectWithWake(onStatus);
    this.send({ type: 'join_room', code, name, sessionId: this.sessionId });
  }

  async quickMatch({ name, mode, course }, onStatus) {
    this.manualLeave = false;
    if (this.reconnectTimer) { clearTimeout(this.reconnectTimer); this.reconnectTimer = null; }
    await this.connectWithWake(onStatus);
    this.send({ type: 'quick_match', name, mode, course, sessionId: this.sessionId });
  }

  cancelMatch() {
    this.send({ type: 'cancel_match' });
  }

  setReady(ready) { this.send({ type: 'set_ready', ready }); }
  setMode(mode, course) { this.send({ type: 'set_mode', mode, course }); }
  startGame() { this.send({ type: 'start_game' }); }
  returnLobby() { this.send({ type: 'return_lobby' }); }
  leaveRoom() {
    this.manualLeave = true;
    if (this.reconnectTimer) { clearTimeout(this.reconnectTimer); this.reconnectTimer = null; }
    this.send({ type: 'leave_room' });
    this.active = false;
    this.waitingBarrier = false;
    this.countdown = 0;
    this.pendingRespawn = null;
    this.pendingCrashReject = null;
    this.pendingLeg = null;
    this.pendingResume = null;
    this.finishedInfo = null;
    this.crashSent = false;
  }

  sendInput(inp, score = 0) {
    if (!this.active) return;
    const now = performance.now();
    const key = `${inp.steer.toFixed(2)}|${inp.slide ? 1 : 0}|${inp.tuck ? 1 : 0}`;
    if (key !== this.lastInput || now - this.lastInputAt > 33) {
      this.lastInput = key;
      this.lastInputAt = now;
      this.seq++;
      this.send({ type: 'input', seq: this.seq, steer: +inp.steer.toFixed(3), slide: !!inp.slide, tuck: !!inp.tuck, score: Math.round(score || 0) });
    }
  }

  notifyCrash() {
    if (!this.active || this.crashSent) return;
    this.crashSent = true;
    this.send({ type: 'crash_notice' });
  }

  notifyReady() {
    if (this.waitingBarrier || this.active || this.countdown > 0) this.send({ type: 'client_ready' });
  }

  consumeRespawn(g) {
    const m = this.pendingRespawn;
    if (!m) return false;
    this.pendingRespawn = null;
    const keepScore = g.score || 0, keepSlides = g.slides || 0, keepPasses = g.passes || 0;
    const keepChain = g.chain || 0, keepChainT = g.chainT ?? -9, keepTop = g.top || 0;
    g.reset(m.s, m.v, m.u, 0, true);
    g.score = keepScore;
    g.slides = keepSlides;
    g.passes = keepPasses;
    g.chain = keepChain;
    g.chainT = keepChainT;
    g.top = keepTop;
    g.hit = 0;
    g.push = 0;
    g.crash = 0;
    g.fall = null;
    g.mine = true;
    g.time = m.raceTime || 0;
    this._reconcileAfter = performance.now();
    this.safeUntilLocal = performance.now() + 2500;
    return true;
  }

  consumeCrashReject(g) {
    const m = this.pendingCrashReject;
    if (!m) return false;
    this.pendingCrashReject = null;
    if (m.leg !== this.localLeg) return false;
    g.crash = 0;
    g.fall = null;
    g.events.length = 0;
    g.s = m.s;
    g.u = clamp(m.u, -3.4, 3.4);
    g.v = Math.max(10, Math.min(m.v, 28));
    g.vu = (m.vu || 0) * 0.25;
    if (typeof m.raceTime === 'number') g.time = m.raceTime;
    this.crashSent = false;
    this._reconcileAfter = performance.now();
    this.safeUntilLocal = performance.now() + 800;
    return true;
  }

  consumeNextLeg(g) {
    const m = this.pendingLeg;
    if (!m) return false;
    this.pendingLeg = null;
    this.pendingCrashReject = null;
    this.crashSent = false;
    const keepScore = g.score || 0, keepSlides = g.slides || 0, keepPasses = g.passes || 0;
    const keepChain = g.chain || 0, keepChainT = g.chainT ?? -9, keepTime = g.time || 0, keepTop = g.top || 0;
    g.reset(m.s, m.v, m.u, 0, true);
    g.score = keepScore;
    g.slides = keepSlides;
    g.passes = keepPasses;
    g.chain = keepChain;
    g.chainT = keepChainT;
    g.time = keepTime;
    g.top = keepTop;
    g.hit = 0;
    g.mine = true;
    this._reconcileAfter = performance.now();
    this.safeUntilLocal = performance.now() + 2500;
    return true;
  }

  consumeResume(g) {
    const m = this.pendingResume;
    if (!m) return false;
    this.pendingResume = null;
    this.pendingCrashReject = null;
    this.crashSent = false;
    g.reset(m.s, m.v, m.u, 0, true);
    if (typeof m.rt === 'number') g.time = m.rt;
    if (typeof m.sc === 'number') g.score = m.sc;
    g.mine = true;
    this._reconcileAfter = performance.now();
    this.safeUntilLocal = performance.now() + 2500;
    return true;
  }

  reconcile(g) {
    const latestSnap = this.snaps.at(-1);
    const latest = latestSnap?.data;
    if (!latest) return;
    // Ignore stale snapshots captured before the latest respawn / leg wrap / resume
    if (this._reconcileAfter && latestSnap.localAt <= this._reconcileAfter) return;
    const me = latest.players.find(p => p.id === this.playerId);
    if (!me) return;
    if (me.crash || g.crash > 0 || me.leg !== this.localLeg) return;
    const ageS = clamp((performance.now() - latestSnap.localAt + this.rtt * 0.5) / 1000, 0, 0.18);
    const predS = me.s + me.v * ageS;
    const predU = me.u + me.vu * ageS;
    const ds = predS - g.s;
    const du = predU - g.u;
    const dv = me.v - g.v;
    this.driftS = +ds.toFixed(2);
    this.driftU = +du.toFixed(2);
    // Smooth reconciliation after latency compensation; avoid dragging local rider backward
    if (Math.abs(ds) > 16 || Math.abs(du) > 4.0) {
      g.s = predS; g.u = predU; g.v = me.v; g.vu = me.vu;
    } else {
      if (Math.abs(ds) > 2.2) g.s += ds * 0.05;
      if (Math.abs(du) > 0.5) g.u += du * 0.08;
      if (Math.abs(dv) > 1.5) g.v += dv * 0.06;
    }
  }

  // Visible 3D checkpoint gate pylons on the road shoulders (using P.cone)
  checkpointGates(localRide, finishS) {
    if (!this.active || this.room?.mode !== 'competitive_race') return (this._emptyGates ||= []);
    const course = this.room?.course || 'coast';
    const midS = course === 'canyon' ? 670 : course === 'forest' ? 720 : 320;
    const gates = course === 'coast' && this.localLeg === 6 ? [finishS] : [midS, finishS];
    if (this.localLeg === 2 && course === 'canyon') gates.splice(1, 0, 1080);
    else if (this.localLeg === 2 && course === 'forest') gates.unshift(440);
    const out = [];
    for (const gs of gates) {
      if (Math.abs(gs - localRide.s) > 180) continue;
      for (const side of [-1, 1]) {
        const P = place(localRide.path, gs, side * 4.15, crown(4.15));
        out.push({
          k: 4,
          P,
          q: [1, 0, 0, 0],
          scale: 2.8,
          r: 0.4,
          c: 0.5,
          up: 1,
          o: (this._gateO ||= {})[`${gs}_${side}`] ||= {}
        });
      }
    }
    return out;
  }

  // Returns interpolated remote players for mini-map & 3D rendering (reuses arrays to avoid per-frame GC)
  remotePlayers() {
    const out = (this._remotes ||= []);
    out.length = 0;
    if (this.snaps.length === 0) return out;
    const target = performance.now() - (this.interpMs || INTERP_MS);
    let a = this.snaps[0], b = this.snaps[this.snaps.length - 1];
    for (let i = 0; i < this.snaps.length - 1; i++) {
      if (this.snaps[i].localAt <= target && this.snaps[i + 1].localAt >= target) {
        a = this.snaps[i];
        b = this.snaps[i + 1];
        break;
      }
    }
    const span = Math.max(1, b.localAt - a.localAt);
    const t = clamp((target - a.localAt) / span, 0, 1);
    const extra = target > b.localAt ? clamp((target - b.localAt) / 1000, 0, 0.12) : 0;
    const mapA = (this._mapA ||= new Map());
    mapA.clear();
    for (const pa of a.data.players) mapA.set(pa.id, pa);
    for (const pb of b.data.players) {
      if (pb.id === this.playerId) continue;
      const pa = mapA.get(pb.id) || pb;
      const cont = (pa.leg || 1) === (pb.leg || 1) && Math.abs(pb.s - pa.s) <= 40;
      const ext = extra > 0 && !pb.crash && !pb.done && pb.v > 2 ? extra : 0;
      const cur = [];
      for (let i = 0; i < pb.cur.length; i++) {
        const c = pb.cur[i];
        cur.push({ clip: c[0], t: c[1], w: c[2] });
      }
      out.push({
        id: pb.id,
        name: pb.name,
        slot: pb.slot,
        leg: pb.leg || 1,
        done: pb.done || 0,
        s: (cont ? mix(pa.s, pb.s, t) : pb.s) + pb.v * ext,
        u: (cont ? mix(pa.u, pb.u, t) : pb.u) + pb.vu * ext,
        v: mix(pa.v, pb.v, t),
        vu: mix(pa.vu, pb.vu, t),
        lean: cont ? mix(pa.lean, pb.lean, t) : pb.lean,
        slideW: mix(pa.slideW, pb.slideW, t),
        tuck: mix(pa.tuck, pb.tuck, t),
        crash: pb.crash,
        cur
      });
    }
    return out;
  }

  // Builds dense list of up to 3 independent view.mate objects for visible remote players on same leg within 240m
  remoteMateViews(localRide) {
    const out = (this._mateViews ||= []);
    out.length = 0;
    const remotes = this.remotePlayers();
    if (!remotes.length) { this.activeSlots = 0; return out; }
    const slotMap = (this._slotMap ||= new Map());
    const activeIds = (this._activeIds ||= new Set());
    activeIds.clear();
    for (const p of remotes) activeIds.add(p.id);
    for (const k of slotMap.keys()) if (!activeIds.has(k)) slotMap.delete(k);
    for (const p of remotes) {
      if (!slotMap.has(p.id)) {
        const used = (this._usedSlots ||= new Set());
        used.clear();
        for (const v of slotMap.values()) used.add(v);
        for (let i = 0; i < 3; i++) if (!used.has(i)) { slotMap.set(p.id, i); break; }
      }
    }
    const vis = (this._visRemotes ||= []);
    vis.length = 0;
    for (const p of remotes) {
      if (p.leg === this.localLeg && Math.abs(p.s - localRide.s) <= 240) vis.push(p);
    }
    if (vis.length > 1) vis.sort((a, b) => Math.abs(a.s - localRide.s) - Math.abs(b.s - localRide.s));
    const lim = Math.min(3, vis.length);
    for (let i = 0; i < lim; i++) {
      const p = vis[i];
      const idx = slotMap.get(p.id);
      if (idx === undefined) continue;
      const slip = Math.atan2(p.vu, Math.max(p.v, 1));
      const r = matFromPath(localRide.path, p.s, p.u, p.lean, slip);
      out.push({
        id: p.id,
        name: p.name,
        slot: idx,
        netSlot: p.slot ?? idx,
        t: localRide.time + 60,
        r,
        cur: p.cur.length ? p.cur : [{ clip: 0, t: 0.5, w: 1 }],
        life: null,
        lean: p.lean,
        v: p.v,
        s: p.s,
        grit: 0,
        depth: p.slideW,
        side: p.slideW > 0.1 ? 1 : -1
      });
    }
    this.activeSlots = out.length;
    return out;
  }

  diagnostics() {
    const snap = this.snaps.at(-1)?.data;
    return {
      simHz: this.simHz,
      snapHz: this.snapHz,
      pingMs: this.rtt,
      seq: this.seq,
      players: snap ? snap.players.length : (this.room?.players.length || 0),
      remotes: this.remotePlayers().length,
      activeSlots: this.activeSlots,
      driftS: this.driftS,
      driftU: this.driftU,
      reconnect: this.reconnectState
    };
  }

  primaryMateView(localRide) {
    return this.remoteMateViews(localRide).find(Boolean) || null;
  }
}

export const net = new NetClient();
window.NET = net;
