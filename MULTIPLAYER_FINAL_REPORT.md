# Coast Runner Online — Final Multiplayer Report

**Date:** 2026-12-26  
**Latest Commit Baseline:** `015a4f6` (`Milestone 4 - Complete Multiplayer Experience`) + `server.js` `now` / `matchQueue` fix  
**Separate Physical Devices Tested:** **2** (your MacBook + your friend's laptop, which confirmed 2-player 3D rider visibility on `2ac45ed`). All 4-player and protocol stress tests below were verified via automated Node.js WebSocket clients.

---

## 1. Overall Implementation Summary
- **Network Stability (Milestone 2):** Authoritative `60 Hz` `Ride` server simulation, `20 Hz` snapshots, stale-packet rejection (`tick <= lastSnapTick` and `seq <= p.seq`), jitter-adaptive interpolation (`85–180 ms`) with `120 ms` bounded velocity extrapolation, leg-wrap/respawn snap guard, `sessionId` reconnect with `20 s` grace period & exponential backoff, room-wide `client_ready` loading barrier (`45 s` max), and `max-age=86400` + `ETag` `304` + `gzip` asset caching.
- **Four-Player Support & Isolation (Milestone 3):** `MATES = 3` persistent GPU slots (`slot` `0..2`), behind-camera remote culling, distance-scaled remote cloth (`90 Hz` `< 18 m`, `0 Hz` `>= 18 m`), zero-allocation `net.js` interpolation loops, `5 Hz` HUD throttling, and unicast `player_respawned` (`send(p.ws, ...)`) with independent per-player crash/checkpoint state.
- **Complete Multiplayer UX (Milestone 4):** Create Room, Join Room, Copy Room Code, **real Quick Match queue** (`matchQueue` with deduplication, cancel, `20 s` timeout, and 2–4 player matching), 4-player lobby (`x/4` counter, Ready/Unready, Host transfer), Free Ride, Competitive Race (6 checkpoints + finish leaderboard + host return-to-lobby), and clean HUD status.

## 2. Files Modified
- `server.js`, `net.js`, `main.js`, `online.js`, `play.js`, `index.html`

---

## 3. Verification Results

### PASSED
- **TEST 1 — Two-Player Connection:** Real 2-device connection + Node `test_overhaul.mjs`.
- **TEST 3 — Movement Synchronization:** `test_overhaul.mjs` (`uVals: [-2.83, 1.358, -0.628, 1.553]`, `sVals: [105.564, 103.09, 106.906, 107.091]`), `NET_4P_INTERP_AND_SLOTS_OK` (`p2s: 111`), `EXTRAPOLATION_OK` (`s: 103`).
- **TEST 4 — Crash & Respawn Isolation:** `test_crash_suite.mjs` (`free_ride 2P`: `p1RespS: 96.164`, `p2RespS: 197.825`, `p1AdvancedOnP2Crash: 140.835 -> 192.274`; `competitive_race 2P & 4P`: `p1RespS: 560, cp: 1` while P2–P4 advance uninterrupted).
- **TEST 5 — Reconnection:** `test_overhaul.mjs` (`sessionId` restored `p2`, `players: 4`, no duplicates).
- **TEST 6 — Free Ride (Automated + Single-Tab Browser):** Continuous legs, `-18 m` recovery, late join without resetting existing players.
- **TEST 7 — Competitive Race (Automated):** 6-checkpoint sequential validation (`invalid_checkpoint` rejection on skip), synchronized countdown, independent checkpoint respawn, finish leaderboard.
- **TEST 8 — Quick Match:** `TEST_8_QUICK_MATCH_PASSED` (`match_queued`, `cancel_match` -> `match_cancelled`, duplicate `sessionId` deduplication, 2P match creation, 4P fill to `98R7`).
- **TEST 9 — Network Conditions:** `test_overhaul.mjs` (`100 ms` latency + `10%` packet drop) + `TEST_9_JITTER_INTERP_PASSED` (`interpMs: 112`, `jitterMs: 14.8`).
- **TEST 11 — Asset Delivery:** `test_overhaul.mjs` (`Cache-Control: public, max-age=86400`, `ETag` `304`, `gzip` on `/net.js`).
- **5th-Player Rejection & Loading Barrier:** `test_overhaul.mjs` (`room_full`, 4/4 `client_ready` barrier).

### FAILED
- None in the final run. *(An earlier run caught a `ReferenceError: now is not defined` inside `server.js` heartbeat/60 Hz loops, which was fixed and re-verified.)*

### NOT VERIFIED (Live Multi-Device / Browser)
- **TEST 2 — Four-Player Live Visual Rendering on 4 Separate Devices:** Slot allocation (`[0, 1, 2]`), non-contiguous slot reuse, and 4-client server sync passed in Node, **but 4 physical devices rendering simultaneously in 3D was not tested** (only 2 real devices were tested).
- **TEST 10 — Live Browser FPS & Memory Benchmarks (1P vs 2P vs 4P):** Optimizations were implemented in `main.js`/`net.js`/`online.js`, **but live WebGPU FPS/CPU/GPU/memory numbers across 1, 2, and 4 players were not measured** in this phase to avoid MacBook GPU saturation.

---

## 4. Known Issues & Recommendations
- **Local-only traffic cars:** `Ride.traffic` runs locally per browser (`server.js` uses `alone = true`), so players do not share oncoming traffic positions.
- **No rider-to-rider physical collision** in online mode (players pass through each other).
- **Recommendation:** Run a quick 2–4 device live session with your friend(s) on `http://localhost:8765/` and `https://revenue-indicated-endless-grain.trycloudflare.com/` to visually confirm **TEST 2** and check live `F`-key FPS numbers (`TEST 10`).
