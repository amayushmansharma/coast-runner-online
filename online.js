import { net } from './net.js';
import { ROADS } from './roads.js';

const $ = id => document.getElementById(id);

let startCallback = null;
let countdownTimer = null;

function setErr(msg) {
  const el = $('ol_err');
  if (!el) return;
  el.textContent = msg || '';
  el.hidden = !msg;
}

function renderRoom(room) {
  const menu = $('ol_menu');
  const lobby = $('ol_lobby');
  if (!room) {
    menu.hidden = false;
    lobby.hidden = true;
    return;
  }
  menu.hidden = true;
  lobby.hidden = false;
  $('ol_code').textContent = room.code;
  const cnt = $('ol_count');
  if (cnt) cnt.textContent = `${room.players.length}/${room.maxPlayers || 4}`;
  $('ol_mode_sel').value = room.mode;
  $('ol_course_sel').value = room.course;

  const isHost = room.hostId === net.playerId;
  $('ol_mode_sel').disabled = !isHost;
  $('ol_course_sel').disabled = !isHost;
  $('ol_start').hidden = !isHost;

  const me = room.players.find(p => p.id === net.playerId);
  const readyBtn = $('ol_ready');
  readyBtn.hidden = isHost;
  if (me) {
    readyBtn.textContent = me.ready ? 'Unready' : 'Ready';
    readyBtn.classList.toggle('is-ready', !!me.ready);
  }

  const list = $('ol_slots');
  list.replaceChildren();
  for (let i = 0; i < 4; i++) {
    const p = room.players.find(x => x.slot === i) || room.players[i];
    const row = document.createElement('div');
    row.className = 'ol-slot' + (p ? ' filled' : ' empty');
    if (p) {
      const left = document.createElement('div');
      left.className = 'ol-slot-l';
      const dot = document.createElement('span');
      dot.className = 'ol-dot ' + (p.connected ? 'on' : 'off');
      const name = document.createElement('span');
      name.className = 'ol-pname';
      name.textContent = p.name + (p.id === net.playerId ? ' (You)' : '');
      left.append(dot, name);
      if (p.isHost) {
        const hb = document.createElement('span');
        hb.className = 'ol-badge host';
        hb.textContent = 'HOST';
        left.append(hb);
      }
      const st = document.createElement('span');
      st.className = 'ol-badge ' + (p.ready ? 'ready' : 'wait');
      st.textContent = p.ready ? 'READY' : 'NOT READY';
      row.append(left, st);
    } else {
      const empty = document.createElement('span');
      empty.className = 'ol-empty';
      empty.textContent = `Slot ${i + 1} — Open`;
      row.append(empty);
    }
    list.append(row);
  }
}

export function initOnline(onRaceStart) {
  startCallback = onRaceStart;
  const openBtn = $('s_online');
  const panel = $('online');
  if (!openBtn || !panel) return;

  openBtn.onclick = () => {
    setErr('');
    panel.hidden = false;
  };
  $('ol_back').onclick = () => {
    setErr('');
    panel.hidden = true;
  };
  addEventListener('keydown', e => {
    if (e.code === 'Escape' && !panel.hidden && $('ol_lobby')?.hidden) {
      setErr('');
      panel.hidden = true;
    }
  });

  const getName = () => ($('ol_name').value || '').trim() || 'Rider';

  $('ol_create').onclick = async () => {
    setErr('');
    try {
      await net.createRoom({
        name: getName(),
        mode: $('ol_create_mode').value,
        course: $('ol_create_course').value
      });
    } catch (e) { setErr(e.message); }
  };

  $('ol_join').onclick = async () => {
    setErr('');
    const code = ($('ol_join_code').value || '').trim().toUpperCase();
    if (!code) { setErr('Enter a 4-character room code.'); return; }
    try {
      await net.joinRoom({ code, name: getName() });
    } catch (e) { setErr(e.message); }
  };

  $('ol_quick').onclick = async () => {
    setErr('');
    try {
      await net.quickMatch({
        name: getName(),
        mode: $('ol_create_mode').value,
        course: $('ol_create_course').value
      });
    } catch (e) { setErr(e.message); }
  };

  $('ol_cancel_match')?.addEventListener('click', () => {
    net.cancelMatch();
  });

  net.onMatchStatus = st => {
    const box = $('ol_match_box');
    if (!box) return;
    if (!st || !st.queued) {
      box.hidden = true;
      if (st?.timeout) setErr(st.timeout);
      return;
    }
    box.hidden = false;
    $('ol_match_txt').textContent = `Searching for riders (${st.count} in queue)...`;
  };

  $('ol_ready').onclick = () => {
    const me = net.room?.players.find(p => p.id === net.playerId);
    if (me) net.setReady(!me.ready);
  };

  $('ol_mode_sel').onchange = () => {
    net.setMode($('ol_mode_sel').value, $('ol_course_sel').value);
  };
  $('ol_course_sel').onchange = () => {
    net.setMode($('ol_mode_sel').value, $('ol_course_sel').value);
  };

  $('ol_start').onclick = () => {
    setErr('');
    net.startGame();
  };

  $('ol_leave').onclick = () => {
    setErr('');
    net.leaveRoom();
  };

  $('ol_copy')?.addEventListener('click', () => {
    const code = ($('ol_code')?.textContent || '').trim();
    if (!code || code === '----') return;
    navigator.clipboard?.writeText(code).catch(() => {});
    const btn = $('ol_copy');
    btn.textContent = 'Copied';
    setTimeout(() => { btn.textContent = 'Copy'; }, 1200);
  });

  $('mp_leave').onclick = () => {
    net.leaveRoom();
    location.reload();
  };

  net.onError = msg => setErr(msg);
  net.onReturnedLobby = () => location.reload();
  net.onRoom = room => {
    renderRoom(room);
    if (room && room.state === 'finished') {
      updateOnlineHud({ state: 'finished', players: room.players.map(p => ({ ...p, done: p.finishTime, rank: p.finishRank, cp: p.checkpoints, rt: p.raceTime })) });
    }
  };

  net.onPrepare = msg => {
    panel.hidden = true;
    const cd = $('mp_cd');
    cd.textContent = 'LOADING...';
    cd.hidden = false;
    startCallback?.(msg.course);
  };

  net.onLoadingStatus = msg => {
    if (!net.waitingBarrier) return;
    const cd = $('mp_cd');
    cd.textContent = `READY ${msg.ready}/${msg.total}`;
    cd.hidden = false;
  };

  net.onCountdown = msg => {
    panel.hidden = true;
    const cd = $('mp_cd');
    cd.hidden = false;
    const endAt = msg.startAt || (Date.now() + (msg.seconds || 3) * 1000);
    const tickCd = () => {
      const rem = Math.max(1, Math.ceil((endAt - Date.now()) / 1000));
      cd.textContent = String(rem);
    };
    tickCd();
    if (countdownTimer) clearInterval(countdownTimer);
    countdownTimer = setInterval(() => {
      if (Date.now() >= endAt) { clearInterval(countdownTimer); countdownTimer = null; return; }
      tickCd();
    }, 100);
    startCallback?.(msg.course);
  };

  net.onStart = msg => {
    panel.hidden = true;
    if (countdownTimer) { clearInterval(countdownTimer); countdownTimer = null; }
    const cd = $('mp_cd');
    cd.textContent = msg.mode === 'competitive_race' ? 'GO!' : 'FREE RIDE';
    cd.hidden = false;
    setTimeout(() => { cd.hidden = true; }, 1100);
    $('mp_hud').hidden = false;
    $('mp_code').textContent = net.room?.code || '';
    $('mp_mode').textContent = msg.mode === 'competitive_race' ? 'RACE' : 'FREE RIDE';
    startCallback?.(msg.course);
  };

  net.onHud = snap => updateOnlineHud(snap);
}

let lastHudAt = 0;
export function updateOnlineHud(snap) {
  if (!net.active || !snap) return;
  const now = performance.now();
  if (snap.state !== 'finished' && now - lastHudAt < 200) return;
  lastHudAt = now;
  $('mp_hud').hidden = false;
  $('mp_ping').textContent = `${net.rtt} ms`;
  const sorted = [...snap.players].sort((a, b) => {
    if (a.rank && b.rank) return a.rank - b.rank;
    if (a.rank) return -1;
    if (b.rank) return 1;
    return (b.ts ?? b.s ?? 0) - (a.ts ?? a.s ?? 0);
  });
  const meIdx = sorted.findIndex(p => p.id === net.playerId);
  const me = sorted[meIdx];
  const totalCp = snap.totalCp || net.room?.totalCheckpoints || 6;
  const totalLegs = snap.totalLegs || net.room?.totalLegs || 6;
  const cpEl = $('mp_cp');
  if (cpEl && me) {
    const isRace = net.room?.mode === 'competitive_race';
    cpEl.textContent = isRace
      ? `CHECKPOINT ${me.cp || 0}/${totalCp} · POS ${meIdx + 1}/${sorted.length}`
      : `LEG ${me.leg || 1} · RIDERS ${sorted.length}/4`;
  }
  const list = $('mp_list');
  list.replaceChildren();
  sorted.forEach((p, idx) => {
    const row = document.createElement('div');
    row.className = 'mp-row' + (p.id === net.playerId ? ' me' : '') + (p.crash ? ' crash' : '');
    const pos = document.createElement('span');
    pos.className = 'mp-pos';
    pos.textContent = p.rank ? `#${p.rank}` : `${idx + 1}.`;
    const nm = document.createElement('span');
    nm.className = 'mp-name';
    nm.textContent = p.name;
    const meta = document.createElement('span');
    meta.className = 'mp-meta';
    const isRace = net.room?.mode === 'competitive_race';
    meta.textContent = p.conn === 0 ? 'OFFLINE' : p.done ? `${p.done.toFixed(1)}s` : (p.crash ? 'CRASH' : isRace ? `CP ${p.cp || 0}/${totalCp}` : `${p.sc || 0} pts`);
    row.append(pos, nm, meta);
    list.append(row);
  });
  const diagEl = $('mp_diag');
  if (diagEl) {
    const d = net.diagnostics();
    diagEl.textContent = d.reconnect.startsWith('reconnecting') ? d.reconnect : `${d.simHz}Hz · ${d.players}/4 riders`;
  }
}
