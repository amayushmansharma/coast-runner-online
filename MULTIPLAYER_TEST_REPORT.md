# Coast Runner Online — Multiplayer Test & Verification Report

**Date:** 2026-12-26  
**Commit Baseline:** `2ac45ed` (`two-player-working` tag) + leg-wrap/respawn interpolation guard in `net.js`  
**Servers:** Unified HTTP + WebSocket on port `8765` (`server.js`), Cloudflare Quick Tunnel (`https://revenue-indicated-endless-grain.trycloudflare.com/`)

---

## 1. Focus Areas Verified

| Area | Verification Method | Result |
|---|---|---|
| **1. Smooth remote player movement** | `net.js` `remotePlayers()` `100 ms` interpolation + leg-wrap/respawn snap guard (`cont = (pa.leg === pb.leg && |pb.s - pa.s| <= 40)`) tested in Node (`NET_4P_INTERP_AND_SLOTS_OK`) + confirmed on 2 actual devices | **PASS** |
| **2. Independent controls & physics** | 4-client Node simulation under `100 ms` latency + `10%` packet drop (`test_overhaul.mjs`) | **PASS** (`uVals: [-3.02, 1.358, -0.628, 1.553]`, `sVals: [105.567, 103.09, 106.906, 107.091]`) |
| **3. Independent crash & respawn** | 4-client Competitive Race Node test (`4P_CRASH_RESPAWN_OK`) | **PASS** (P2 respawned at CP1 `s=560, cp=1`; P1/P3/P4 advanced uninterrupted `560.3->594.4`, `564.1->597.2`, `562.9->596.1`) |
| **4. 4-player slots & synchronization** | `remoteMateViews()` 4-player slot assignment (`0,1,2`), disconnect + `p5` slot reuse (`NET_4P_INTERP_AND_SLOTS_OK`) | **PASS** (`p3Slot: 1, p4Slot: 2, p5Slot: 0`) |

---

## 2. Staged Test Matrix (`TEST A` – `TEST L`)

| Test | Description | How Tested | Status | Remaining Limitations |
|---|---|---|---|---|
| **TEST A** | 1 player creates room & starts game | Node (`test_overhaul.mjs`) + Single-tab browser | **PASS** | — |
| **TEST B** | 2 separate browser sessions connect to same room | 2-tab browser test (`SBP8`, `3XL4`) + 2 actual devices | **PASS** | — |
| **TEST C** | Both players see each other's 3D riders simultaneously | Confirmed on 2 actual devices after `U0 = R0 x F` fix (`2ac45ed`) | **PASS** | — |
| **TEST D** | Independent steering, acceleration, sliding & movement | 4-client Node test (`test_overhaul.mjs`) | **PASS** | — |
| **TEST E** | 1 player crashes & respawns without affecting others | 4-client Competitive Race Node test (`4P_CRASH_RESPAWN_OK`) | **PASS** | Not re-captured in live 2-browser video after `2ac45ed` |
| **TEST F** | Players travel different distances/legs without leaving room state | 4-client Node test (`test_overhaul.mjs`) + `remoteMateViews` leg-wrap test | **PASS** | — |
| **TEST G** | 4 separate clients join & all 4 riders render | Node `remoteMateViews` 3-slot + `server.js` 4-client tests | **PARTIAL (Node PASS)** | Live 4-device / 4-browser visual screenshot not run (to avoid single-GPU WebGPU saturation) |
| **TEST H** | 5th player rejected when room is full | Node (`test_overhaul.mjs`) | **PASS** (`room_full`) | — |
| **TEST I** | Disconnect & reconnect without duplicate identity | Node (`test_overhaul.mjs` `sessionId` `hello`) | **PASS** (`p70` restored, `players: 4`) | — |
| **TEST J** | Competitive Race & Free Ride both work | Free Ride in browser + Node; Competitive Race in Node (`4P_CRASH_RESPAWN_OK`) | **PASS** | Competitive Race 6-checkpoint full browser playthrough not run |
| **TEST K** | Simulated network latency (`100 ms`) & packet loss (`10%`) | Node (`test_overhaul.mjs`) | **PASS** | — |
| **TEST L** | Asset caching & reload behavior | HTTP `GET /assets/print.png` (`max-age=86400`, `ETag` -> `304`) & `gzip` on `/net.js` | **PASS** | — |
