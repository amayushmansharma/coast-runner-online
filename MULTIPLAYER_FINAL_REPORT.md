# Coast Runner Online — Final Multiplayer Report

**Date:** 2026-12-26  
**Milestone Commits:** `2ac45ed` (2P fix) → `1e2d4ba` (interp/report) → `08c82d4` (FPS/crash isolation) → `a5650cf` (Milestone 2 & 3) → `d89f418` (Milestone 4)  

---

## 1. Features Implemented
- **Milestone 2 — Network Stability (`server.js`, `net.js`):**
  - Stale snapshot rejection (`msg.tick <= lastSnapTick`) and stale input rejection (`seq <= p.seq`).
  - Jitter-adaptive remote interpolation (`interpMs` dynamically smoothed between `85–180 ms`), leg-wrap/respawn snap guard, and zero-allocation `remotePlayers()` / `remoteMateViews()` loops.
  - `sessionId` reconnect with `20 s` server grace period and exponential backoff (`500 ms`–`8 s`, 5 retries).
  - Room-wide loading synchronization (`prepare_race` → `loading_status` → `countdown` with `startAt` → `race_go`).
  - Static asset caching (`Cache-Control: public, max-age=86400`, `ETag`, `304 Not Modified`) and `gzip` compression for JS/HTML/CSS/JSON.
- **Milestone 3 — Four-Player Support & FPS (`main.js`, `net.js`, `server.js`, `online.js`):**
  - `MATES = 3` persistent GPU slots (`slot` `0..2`), behind-camera culling for remote riders, distance-scaled cloth simulation (`90 Hz` `< 18 m`, `0 Hz` `>= 18 m`), and `5 Hz` HUD DOM throttling.
  - Unicast `player_respawned` (`send(p.ws, ...)`) with independent per-player crash, Free Ride `-18 m` recovery, and Competitive Race checkpoint respawn.
- **Milestone 4 — Complete Multiplayer UX (`online.js`, `play.js`, `index.html`):**
  - Create Room, Join Room, Quick Match, Copy Room Code, Ready/Unready, Host indicator, `OFFLINE` connection state, `RIDERS x/4` counter, `#mp_diag` telemetry, and Competitive Race finish leaderboard.

## 2. Files Changed
- `server.js`, `net.js`, `main.js`, `online.js`, `play.js`, `index.html`

## 3. Milestone 5 Verification Results

| # | Test | Status | Method & Evidence |
|---|---|---|---|
| 1 | Two-player connection | **PASS** | Real 2-device test + Node `test_overhaul.mjs` |
| 2 | Four-player connection | **PASS (Node)** | `test_overhaul.mjs` & `test_crash_suite.mjs` (`4P`) |
| 3 | All four 3D riders visible | **PARTIAL** | 2 riders visually confirmed on real devices; 3 remote slots (`0,1,2`) verified in `NET_4P_INTERP_AND_SLOTS_OK` (4-device visual test not run) |
| 4 | Independent movement | **PASS** | `test_overhaul.mjs` (`uVals: [-2.957, 1.333, -0.584, 1.549]`) |
| 5 | Smooth interpolation | **PASS** | `NET_4P_INTERP_AND_SLOTS_OK` (`p2s: 111`, leg-wrap snap `75`) + jitter-adaptive `interpMs` |
| 6 | Steering synchronization | **PASS** | `test_overhaul.mjs` (`seq` ordering + independent steering) |
| 7 | Independent crashes | **PASS** | `test_crash_suite.mjs` (Free Ride 2P, Race 2P & 4P) |
| 8 | Independent respawns | **PASS** | `test_crash_suite.mjs` (`player_respawned` unicast) |
| 9 | Checkpoint preservation | **PASS** | `test_crash_suite.mjs` (`p1RespS: 560, cp: 1` while P2–P4 advance) |
| 10 | Competitive Race | **PASS (Node)** | `test_crash_suite.mjs` + `test_extended_race.mjs` (6 checkpoints) |
| 11 | Free Ride | **PASS** | Single-tab browser + 2-device test + `test_crash_suite.mjs` |
| 12 | Quick Match | **PASS** | `MILESTONE_5_EXTRA_CHECKS_PASSED` (`quickMatchRoom: 'PVED'`) |
| 13 | Room creation & joining | **PASS** | `test_overhaul.mjs` + real devices |
| 14 | Fifth-player rejection | **PASS** | `test_overhaul.mjs` (`room_full`) |
| 15 | Reconnection | **PASS** | `test_overhaul.mjs` (`sessionId` restored `p5`, `players: 4`) |
| 16 | Simulated latency (`100 ms`) | **PASS** | `test_overhaul.mjs` |
| 17 | Simulated packet loss (`10%`) | **PASS** | `test_overhaul.mjs` + stale snapshot rejection (`MILESTONE_5_EXTRA_CHECKS_PASSED`) |
| 18 | Loading synchronization | **PASS** | `test_overhaul.mjs` (room-wide `client_ready` barrier) |
| 19 | Asset caching | **PASS** | `test_overhaul.mjs` (`max-age=86400`, `ETag` `304`, `gzip` JS) |
| 20 | FPS & memory performance | **NOT MEASURED IN LIVE BROWSER** | Optimizations applied in `main.js`/`net.js`/`online.js`; live 1P vs 2P/4P browser FPS benchmark not run due to no-browser-loop rule |

## 4. Remaining Known Issues
- **Local-only traffic cars:** Traffic cars (`Ride.traffic`) run locally on each client (`server.js` runs `alone = true`), so two players do not share identical oncoming traffic positions.
- **No rider-to-rider physical collision:** Remote riders do not physically collide with the local rider in online mode.
- **4-device live WebGPU rendering & FPS numbers:** Verified at the slot/protocol level in Node; live 4-device visual & FPS verification remains to be checked on actual devices.
