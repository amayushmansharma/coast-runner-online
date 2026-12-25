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
      await net.quickMatch({ name: getName() });
    } catch (e) { setErr(e.message); }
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

  $('mp_leave').onclick = () => {
    net.leaveRoom();
    location.reload();
  };

  net.onError = msg => setErr(msg);
  net.onRoom = room => {
    renderRoom(room);
    if (room && room.state === 'finished') {
      updateOnlineHud({ state: 'finished', players: room.players.map(p => ({ ...p, done: p.finishTime, rank: p.finishRank, cp: p.checkpoints, rt: p.raceTime })) });
    }
  };

  net.onCountdown = msg => {
    panel.hidden = true;
    const cd = $('mp_cd');
    cd.hidden = false;
    let n = msg.seconds || 3;
    cd.textContent = String(n);
    if (countdownTimer) clearInterval(countdownTimer);
    countdownTimer = setInterval(() => {
      n--;
      if (n > 0) cd.textContent = String(n);
      else { clearInterval(countdownTimer); countdownTimer = null; }
    }, 1000);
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

export function updateOnlineHud(snap) {
  if (!net.active || !snap) return;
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
      : `LEG ${me.leg || 1}`;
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
    meta.textContent = p.done ? `${p.done.toFixed(1)}s` : (p.crash ? 'CRASH' : `CP ${p.cp || 0}/${totalCp}`);
    row.append(pos, nm, meta);
    list.append(row);
  });
}
