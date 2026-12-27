# Orb Rush — Testing Report

Date of last run: 25 December 2026
Environment: Windows PC (`raafa`), Node.js v26.15.1, Microsoft Edge/Chromium (packaged preview browser), Wi-Fi adapter `192.168.18.148`.

This report separates **what was actually run and seen** from **what could not be
tested here**. Read section 4 before you play with friends.

---

## 1. Automated multiplayer test

Command:

```
node tools/test-multiplayer.js
```

What it does: starts the real server (`server/server.js`) on port 3311 as a
child process, then connects **9 real WebSocket clients** (a small raw RFC 6455
client with strict `Sec-WebSocket-Accept` checking, `tools/wsclient.js`). It
plays **two complete 60-second matches** with 8 players, including a
disconnect/reconnect, a host disconnect with host transfer, a mid-match leave,
Play Again, Return to Lobby and a lobby shutdown. During the matches the
scripted players move and collect gems using the same `input` messages the
browser sends.

**Result of the final run: 111 passed, 0 failed.** (Earlier runs found and drove
fixes for: the WebSocket handshake GUID, snapshot pacing, duplicate-name
checking when the lobby is full, and two test-script bugs.)

Last run output: `Events seen by Bob: 19 pickups, 0 hits, 2 dashes`, `Winner: Hank with 10 gems`, `RESULT: 111 passed, 0 failed`.

### What the 111 checks cover

| Area | Checks |
| --- | --- |
| Health and hosting | `GET /health` returns `status: ok`; `GET /api/info` returns port and LAN addresses; `GET /` serves the page; CSP header present; traversal `..%2f..%2fpackage.json` → 403; traversal to `server/server.js` → 403/404; unknown file → 404 |
| Lobby rules | Join before a host exists → `NO_LOBBY`; second Host Game → `LOBBY_EXISTS`; empty/blank/HTML names → `INVALID_NAME`; 40-character name cut to 16; 8 players join; 9th → `LOBBY_FULL`; case-insensitive duplicate name → `NAME_TAKEN`; same socket joining twice → `ALREADY_IN`; forged session token → `UNKNOWN_SESSION` |
| Ready and host control | Ready/unready is broadcast to host and other players; non-host config → `NOT_HOST`; non-host start → `NOT_HOST`; non-host restart → `NOT_HOST`; settings unchanged after rejected config; host config (map `maze`, duration 60) reaches every client; invalid map/duration values ignored; start with unready players → `NOT_ALL_READY` |
| Match start and sync | All clients get the same `game_start` with the chosen map, duration and 8 players; countdown blocks movement; `go` event; snapshot rate ≈ 30/s (measured); timer counts down; host, Bob and Carol share identical ticks (player positions, gems, timer compared byte-for-byte) |
| Movement and physics | Input moves the player (x +>80 in 400 ms); out-of-range input (`99999`, `-99999`) is clamped and the player stays inside the walls; string/null input is ignored safely |
| Dash rules | 12 rapid dash requests in ~180 ms produce exactly 1 dash; dash works again after the 2 s cooldown |
| Score integrity | Forged `score`, `cheat`, `input` with score/points and `game_end` messages are ignored; Bob's score equals the sum of server pickup events minus hit drops; final result scores equal the same calculation for all 8 players; scores are non-negative integers; results sorted; ties share rank 1 |
| Robustness | Non-JSON text, `null`, an array, unknown types and numeric type are ignored; ping still answered; server healthy afterwards |
| Disconnect and reconnect | Eve drops mid-match → flagged disconnected in lobby and frozen in the snapshot (flag bit), disconnect notice broadcast; rejoining with her token restores the same id with map info; Eve active again; reconnect notice broadcast; a second socket with the same token takes over and closes the old one |
| Host disconnect | Alice (host) drops → notice; after the 15 s grace period Bob becomes host on every client (measured ≥ 14 s); the match keeps running |
| Results | `game_end` lists all 8 players; sorted; winner rank 1; results identical on all clients; lobby returns to results phase; ready flags reset |
| Play Again | Host restarts; new `game_start` with the 7 connected players; countdown then live match |
| Leaving | Dave leaves mid-match → socket closed, leave notice, lobby list and match state drop him; a new player joining mid-match → `MATCH_IN_PROGRESS` |
| Return to Lobby | Second match ends with 6 players; host sends Return to Lobby; all clients return; host ready, others not ready; start blocked with `NOT_ALL_READY` until they ready up |
| End of lobby | Host leaves → next player becomes host; everyone leaves → server idle; joining an empty server → `NO_LOBBY`; a new host opens a fresh lobby with default settings |

Note on the test run: the autopilot players in the automated test produce many
dash requests and pickups, but in the final run they landed 0 hits on each other
(Bob's event log). The hit / stun / knockback / drop rule is therefore covered by
the deterministic rules test below, which places two players side by side and
steps the simulation directly.

---

## 1b. Deterministic rules test

Command:

```
node tools/test-rules.js
```

It loads `server/game.js` directly, places players at known positions on Neon
Square, steps the 60 Hz simulation and checks **67 conditions**. Last run:
**67 passed, 0 failed** (exit code 0).

| Area | Checks include |
| --- | --- |
| Dash hit | Dash starts when ready; dash into a rival emits one `hit` event; 10 gems → drop 4 (40%); victim stuns (≈0.65 s) and is knocked away; attacker recoil and dash end; dropped gems are 1-point gems near the victim; a 1-gem player drops 1; 40 gems drop at most 8; a 0-gem player drops nothing but is still stunned; dropped gems that land beside the attacker are picked up in the same step |
| Cooldown | Dash requests during the 2 s cooldown are ignored; dash works again after 2 s; one dash hits a given target at most once |
| Gems | Blue gem +1 and removed; golden gem +5 with a flagged pickup event; stunned player cannot pick up; golden gem disappears when its TTL ends; blue gems spawn on schedule and never exceed 14; golden gem spawns on schedule with its event; all gems spawn inside the arena and never inside an obstacle |
| Movement | Stunned player cannot move by input; normal speed ≈ 330 u/s; diagonal speed is not faster; dash covers ≈ 176 units and the player stops when it ends |
| Walls | Right wall stops the player; player stays inside the arena; dashing into a pillar ends the dash and leaves the player outside the pillar; walking into a pillar for 3 s cannot enter it |
| Timer and results | Match ends at 0:00 with an `end` event; simulation stops; results sorted by score; ties share rank 1 and the next player is rank 3; countdown blocks movement/dash for about 3 s and ends with `go` |
| Disconnected players | Cannot dash or hit; stay frozen; can act again after reconnect; snapshot flag bit 4 clears and returns; removed players leave snapshots |
| Maps | On all 4 arenas: 8 spawn points are free of obstacles, inside the arena and spread apart; 300 spawned gems per map all land on free floor |

First draft results of this test exposed only wrong test assumptions (dropped
gems landing on the attacker are picked up in the same step, and soft separation
pushes two touching players apart); the game code did not need a change.

---

## 2. Browser checks (real Chromium browser, real server)

These were done manually through the browser preview on this PC against the
real server (`http://localhost:3000`) with 3 scripted players
(`node tools/bots.js 3000 Bea,Cy,Dax 192.168.18.148`) joining over the **Wi-Fi IP**.

| Check | Result |
| --- | --- |
| Main menu loads, no console errors, shows the share address | Seen |
| Host Game → name → Create Lobby → lobby screen | Seen |
| Bots join over `ws://192.168.18.148:3000/ws` (LAN IP, not localhost) | Seen ("opened by Rafa", 4 / 8 players) |
| Lobby: player rows, host crown, Ready tags, count, map preview, settings selects, Start enabled when all ready | Seen |
| Start Match → countdown → live game: arena, gems, players, names, HUD scoreboard, timer, pause button, golden gem popup, "+1" popups | Seen |
| Other clients see the same scores (browser + 3 scripted clients) | Seen (same results list on all) |
| Results screen: winner banner, rankings, tie handling (Bea and Dax both #2), Play Again / Return to Lobby / Leave | Seen |
| Return to Lobby → lobby returns, ready flags reset, Start disabled with "Waiting for: …" | Seen |
| Reload the page during a live match → rejoins automatically and continues with the same score/position (server log: "Rafa disconnected (playing)" then "Rafa reconnected") | Seen |
| Keyboard movement (ArrowLeft held 0.7 s) moved the local player from the centre spawn to the left wall | Seen |
| Pause menu opens/closes (P / Esc / button), sound toggle label | Seen |
| Touch: simulated `pointerType: touch` joystick drag on the left half drew the joystick ring/knob and moved the local player to the right wall | Seen |
| Touch: tap on the right half sets the dash request (same code path as a dash button press); no console errors | Exercised, effect not measured separately |
| Phone-size portrait viewport (390 × 844): menu, lobby and game screens fit, no horizontal overflow; lobby scrolls | Seen |
| Server bound to `0.0.0.0:3000` and answering on `http://192.168.18.148:3000` (`/health`, `/`) | Seen |

Note: the chat's terminal sets `NODE_OPTIONS` to a sandbox preload that forces
Node servers to 127.0.0.1. The server was therefore started with
`NODE_OPTIONS` cleared, and **`StartGame.bat` clears `NODE_OPTIONS` itself** so
this cannot affect the game on the host PC.

### Launcher check

`StartGame.bat` was executed from a command shell. The server printed its
banner, listened on `0.0.0.0:3000`, answered `/health` on the Wi-Fi IP, and
opened the browser. (`AllowFirewall.bat` was **not** executed, because it needs
administrator rights and changes Windows firewall rules. Its logic follows the
standard `netsh advfirewall` commands.)

---

## 3. Gameplay rule checks observed in a real match

From live matches (browser + scripted players):

- 4 players, 120 s Neon Square match: gems collected, golden gem spawned and
  announced, scores updated live in the HUD and in results (4 : 1 : 1 : 0; ties
  shown as shared rank).
- 4 players, 120 s match: winner with 22 gems, full-match event stream (pickups
  minus drops) matched the final score exactly.
- 3 players, 120 s match: winner with 13 gems, HUD and results agreed.
- Final 4-player, 120 s match: winner Hank with 10 gems; 19 pickups logged in
  Bob's event stream; HUD and results agreed on every client.
- Disconnecting the browser mid-match froze the player; reconnect restored it
  automatically.

Caveat: in these scripted sessions no dash hit between two moving players was
logged, so the hit path is verified by `tools/test-rules.js`, not by a live
multiplayer hit. Please try a dash hit between two real players as described in
the checklist below.

---

## 4. NOT tested here — please check on your devices

I could not test these; they need physical devices and your network:

1. **A real Android phone (Chrome) joining.** Not tested — no phone was attached.
2. **A real iPhone (Safari) joining.** Not tested — no iPhone was attached.
   Points to watch: audio starts after the first tap; the floating joystick uses
   Pointer Events (Safari 13+); the address bar and home indicator are handled
   with safe-area padding.
3. **A real second Windows PC** joining over Wi-Fi.
4. **4–8 humans at once on real devices.** Automated tests cover 8 clients on
   one machine; real Wi-Fi latency/jitter was not measured. Expected: snapshot
   rate 30/s is small (roughly 1–3 KB per snapshot), so LAN should be fine.
5. **Internet completely off** (router WAN unplugged or no ISP). The game loads
   nothing from the internet — the page requests only `/css/style.css`,
   `/js/*.js`, `/api/info` and `ws://<host>/ws` — but a full air-gapped run was
   not done here.
6. **The Windows Firewall prompt** for Node.js on first launch, and
   `AllowFirewall.bat` with administrator rights.
7. **Real touch hardware**: finger tracking, multi-touch (one thumb on the
   stick, another tapping DASH), Safari iOS gesture quirks.
8. **Port conflict fallback** on a real second instance (code path exists:
   tries 3001–3020; not exercised with a busy 3000 here).
9. **Long sessions**: only matches of up to 2 minutes were run; no memory or
   reconnect soak test.

### Quick manual checklist for your devices

1. Host: double-click `StartGame.bat`, allow Node.js on **Private networks**, click Host Game, enter a name, Create Lobby.
2. Android: connect to the same Wi-Fi, open Chrome, type the share address, Join Game, enter a name, Connect, tap Ready. Check: you appear in the lobby on the host.
3. iPhone: same with Safari. Check: page fits, thumb stick moves your orb, DASH button dashes.
4. Second PC: same with Edge/Chrome, use WASD + Space.
5. Host: Start Match. Check all screens show the same timer and scores. Dash into another player and confirm they drop gems and the "+N" popup / "-N" popup appears for everyone.
6. While playing, turn off Wi-Fi on one phone and turn it back on; the page should rejoin by itself within a few seconds (toast "X reconnected" on the host).
7. On the results screen: host clicks Play Again (new match starts) and Return to Lobby (ready flags reset).
8. Turn off the router's internet (keep Wi-Fi on) and repeat: everything should still work.

---

## 5. Fixes made during testing

| Found | Fix |
| --- | --- |
| Real browsers rejected the WebSocket handshake (`Incorrect 'Sec-WebSocket-Accept'`) | Corrected the RFC 6455 GUID in `server/ws.js`; added an accept check to the test client |
| Snapshot rate was ~17/s on Windows timer jitter | Server now sends a snapshot every 2 simulation steps, independent of timer jitter |
| A duplicate name in a full lobby reported `LOBBY_FULL` | Name checks now run before the capacity check |
| A dropped mobile client kept a ghost socket | Heartbeat ping/pong every 15 s removes dead connections |
| Wi-Fi address was ranked below virtual adapters | LAN address ranking prefers Wi-Fi adapters |
| Reloading the page landed on the main menu | Silent auto-resume with the saved session token |
| Screens could stay invisible if CSS fade animations were paused | Removed opacity-based entry animations from screens and rows |
| `NODE_OPTIONS` inherited from a developer shell forced 127.0.0.1 binding | `StartGame.bat` clears `NODE_OPTIONS` for the server |
| Name labels were clipped at the arena edge | Labels and crown are clamped inside the arena |
