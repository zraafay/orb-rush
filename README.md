# Orb Rush — LAN Party Arena

Orb Rush is a fast, colourful party game for **2–8 players on the same Wi-Fi**.
One Windows PC runs a small local server. Everyone else joins from a browser on a
phone, tablet or another PC. **No app install, no accounts, no internet.**

- Collect blue gems (+1) and golden gems (+5).
- Dash into rivals to make them drop gems, then grab the loot.
- The player with the most gems when the timer ends wins.

Built with only browser standards and Node.js built-ins: **zero npm dependencies,
no CDN, no external fonts, images or sounds.** All graphics are drawn on a canvas
and all sound effects are generated in the browser.

---

## 1. Requirements

| Who | Needs |
| --- | --- |
| Host PC | Windows 10/11, [Node.js LTS](https://nodejs.org) (install once, default options), a web browser, Wi-Fi or a phone hotspot |
| Players | Any modern browser on the same Wi-Fi: Chrome or Edge on Windows, Chrome on Android, Safari on iPhone, Firefox, etc. |

**There is no `requirements.txt` and you do not need to install any packages.**
The game needs only Node.js (18 or newer). Do **not** run `pip` or `npm install`:
the server uses only built-in Node modules, and all graphics and sounds are
created in the browser. Nothing is downloaded when you play.

---

## 2. Quick start (host)

1. Double-click **`StartGame.bat`** in this folder.
   - A black window opens and shows the share address, for example `http://192.168.1.105:3000`.
   - Your browser opens `http://localhost:3000` automatically.
   - Keep the black window open while you play.
   - If Windows shows a firewall prompt for Node.js, tick **Private networks** and click **Allow access**.
2. In the browser click **Host Game**, enter your name, then click **Create Lobby**.
3. Share the address shown on screen (or the "Share this" line in the black window) with the other players.
4. Players connect to the same Wi-Fi, open that address in their browser, click **Join Game**, enter the address (already filled in) and their name, then **Connect**.
5. Players tap **Ready**. The host picks the arena and match length, then clicks **Start Match**.

If a phone cannot connect, see [Troubleshooting](#9-troubleshooting).

### Starting without the .bat file

Open a terminal in this folder and run:

```
node server/server.js            (add --open to launch the browser)
node server/server.js --port 3100
```

---

## 3. Joining a game (players)

1. Connect your phone or PC to the **same Wi-Fi** as the host.
2. Open the browser and type the host address, e.g. `http://192.168.1.105:3000`.
   The game loads from the host PC, so the address is already filled in.
3. Tap **Join Game**, enter your name, tap **Connect**.
4. Wait in the lobby and tap **Ready**.
5. The match starts when the host clicks Start Match.

New players can join while the lobby is open or on the results screen. A match
in progress is closed to new players; dropped players can rejoin (see below).

---

## 4. How to play

| Action | Desktop | Phone / tablet |
| --- | --- | --- |
| Move | `W A S D` or arrow keys | Left half of the screen: put your thumb down and drag (floating joystick) |
| Dash | `Space`, `Shift`, `E`, or left mouse click | Tap the right half of the screen or the round **DASH** button |
| Pause menu | `P` or `Esc` | Pause button (top right) |

Rules:

- **Gems**: blue gems are worth 1 point. A golden gem appears about every 18 seconds, is worth 5 points, and disappears after 9 seconds. Up to 14 blue gems lie on the field at once.
- **Dash**: a short burst in your movement direction (or the last direction you faced). Cooldown: 2 seconds. The ring around your orb shows the cooldown; the DASH button shows it on touch devices.
- **Hits**: if your dash touches another player, they are stunned for 0.65 seconds, pushed away, and drop about 40% of their gems (at least 1, at most 8). Dropped gems stay on the floor for anyone to grab.
- **Dashing into a wall** ends the dash.
- **Win**: most gems when the timer reaches 0:00. Tied players share the same rank.
- **Pause menu** is local only: the match keeps running for everyone else. The host controls the lobby, match start, Play Again and Return to Lobby.

### Arenas and match settings

The host chooses in the lobby:

| Arena | Character |
| --- | --- |
| Neon Square | Open floor with five pillars |
| Crossfire | Four long walls around the centre |
| Labyrinth | Narrow paths and blind corners |
| Rock Garden | Scattered rocks and a tall centre wall |

Match length: 60, 90, 120 (default) or 180 seconds.

---

## 5. Multiplayer features

- 2–8 simultaneous players (9th player is refused with a clear message).
- Server-authoritative logic: clients send only a movement vector and a dash request. Positions, dashes, hits, gems, drops, stun, timer and scores are calculated on the host server at 60 steps per second and sent about 30 times per second. Clients smooth motion by blending two snapshots.
- Shared state: every client receives the same snapshots, scoreboard, timer, results and lobby state.
- Lobby: player list with colours, host crown, ready indicators, connected player count, arena/length selection (host only), Start Match (host only, needs 2+ connected players and everyone ready).
- Match lifecycle: 3-2-1 countdown, live match, results with ranking, **Play Again** (host restarts immediately) and **Return to Lobby** (ready flags reset).
- Notifications: join, leave, disconnect, reconnect and host change messages appear as toasts in the lobby and during the match.
- Disconnects: a dropped player is frozen in the match and kept for 60 s (lobby/results) or 180 s (match). A player who returns within that time continues with the same score and position. Rejoin uses a random 128-bit session token stored in the browser, so a reload of the page rejoins automatically.
- Host disconnect: after 15 s without the host, the host role moves to the next connected player. If nobody is connected, the lobby closes.
- Leaving: a player who uses Leave is removed at once.

---

## 6. Project structure

```
StartGame.bat          Windows launcher (starts the server and opens the browser)
AllowFirewall.bat      Optional helper: adds a firewall rule (run as administrator)
README.md              This file
TESTING.md             Test report and manual device checklist
package.json           npm metadata (no dependencies)
server/
  server.js            HTTP host, /health, /api/info, lobby, protocol, match loop
  ws.js                Minimal RFC 6455 WebSocket server (built-ins only)
  game.js              Authoritative game simulation
  maps.js              Four arena definitions
public/
  index.html           All screens (menu, host, join, settings, how to play, lobby, game, results)
  css/style.css        Responsive dark-neon interface
  js/main.js           Screens, lobby, HUD, results, reconnection
  js/net.js            WebSocket client with readable errors
  js/input.js          Keyboard, mouse and touch controls
  js/renderer.js       Canvas renderer with interpolation, particles and sound hooks
  js/audio.js          Web Audio sound effects (no audio files)
tools/
  test-multiplayer.js  Automated end-to-end multiplayer test (111 checks)
  test-rules.js        Deterministic game-rule test for the simulation (67 checks)
  wsclient.js          Tiny WebSocket client used by the tests
  bots.js              Helper: connect scripted players to a running server for manual tests
```

---

## 7. Networking and security

- HTTP and WebSocket server on **`0.0.0.0`** (all network interfaces), default port 3000.
- If port 3000 is busy, the server tries 3001, 3002 … up to 3020 and shows the actual port.
- Endpoints: `GET /health` (health check), `GET /api/info` (port and LAN addresses for the UI), `GET /…` (static game files), WebSocket `/ws` (game protocol). Nothing else is exposed.
- Static files are served read-only from `public/`; path traversal (`..`, encoded or not, null bytes) is rejected with 403/404; dotfiles are not served.
- Security headers on every response: Content-Security-Policy (`script-src 'self'`, no inline scripts, no external origins), `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`.
- Message validation: only JSON objects with a known `type` are handled; unknown types and junk are ignored. More than 150 messages per second per socket are dropped. WebSocket frames are limited to 8 KB and must be masked (RFC 6455 rules).
- Names: 1–16 letters, numbers, spaces, `. _ -` after trimming control/zero-width characters; duplicates are refused case-insensitively; HTML-looking names cannot pass.
- Identities: player id + secret 128-bit token. A token from a new connection takes over the old socket (code 4001). A forged token is refused.
- Anti-cheat: clients cannot set scores, scores only come from pickup events on the server; settings are host-only and validated against the map list and duration list; inputs are clamped to [-1, 1] and non-finite values are dropped; only the host can start, restart, return to lobby or change settings.
- Hostile input: every message handler is wrapped so a bad message cannot crash the server. A heartbeat ping every 15 s removes dead connections (for example a phone that lost Wi-Fi).
- Limits: single lobby, 8 players, 48 connections.

### Protocol summary

Client → server: `host {name}` · `join {name, token?}` · `ready {ready}` · `config {settings}` · `start` · `restart` · `toLobby` · `input {x, y, dash}` · `ping {t}` · `leave`

Server → client: `welcome` · `lobby` · `game_start` · `state` (tick, phase, countdown, time, players as compact arrays, gems, events) · `game_end {results}` · `notice` · `error {code, message}` · `pong`

---

## 8. Offline use

- No internet access is needed at any point: no CDNs, no remote fonts, images, scripts or audio, no analytics, no external APIs, no accounts.
- The host PC sends every file and every game message itself. Phones and PCs only need a route to the host's LAN IP.
- If your router has no internet, the game still works. (Don't enable "client isolation" / "AP isolation" on the router — see Troubleshooting.)

---

## 9. Troubleshooting

| Problem | Cause and fix |
| --- | --- |
| Phones show "Cannot reach the host" or the page does not load | 1) Both devices must be on the **same** Wi-Fi / hotspot. 2) Allow Node.js through the firewall (Private networks). If the prompt does not appear, right-click **`AllowFirewall.bat`** → *Run as administrator*, or run `Windows Security → Firewall & network protection → Allow an app through firewall → change settings → allow Node.js on Private`. 3) On the host, run the game with **`StartGame.bat`** and use the address shown (the Wi-Fi address is preferred automatically; other addresses are listed under it). |
| Wrong address on the Host screen | A PC can have several IPv4 addresses (Wi-Fi, Ethernet, VMware, VirtualBox…). The server picks the Wi-Fi adapter first. If it is still wrong, use another listed address in the browser address bar. |
| Phone opens only the "Share" address but nothing else | Router "AP isolation" / "client isolation" / "guest network" blocks device-to-device traffic. Use a normal Wi-Fi network, or make the host PC a mobile hotspot and let everyone join it. |
| "Port 3000 is busy" message | The server tries 3001–3020 automatically and prints the port it uses. Use that port in the address, or run `node server/server.js --port 3100` and share that port. |
| "A lobby is already open on this server" | Someone already clicked Host Game on this server. Click **Join Game** instead. |
| "The lobby is full" | Already 8 players. |
| "The name … is already in use" | Names must be unique in one lobby (case-insensitive). Pick another name. |
| "A match is in progress" | New players can join when the match ends; dropped players can rejoin with the same browser tab at any time. |
| "Connection lost — trying to reconnect" | The phone or PC lost Wi-Fi, or the host PC went to sleep. Keep the page open: it reconnects automatically when the network is back. Closing and opening the page also rejoins. |
| Player was removed after a disconnect | A disconnected player keeps the slot for 60 s in the lobby/results and 180 s during a match. Join again after that. |
| Host disconnects | After 15 s the host role moves to the next connected player (toast: "X is now the host"). |
| No sound | Browsers start audio only after the first tap or click. Tap once on the page, and check the sound switch in Settings or in the pause menu. |
| iPhone Safari address bar covers the game | Rotate to landscape or scroll; the layout uses safe-area insets. Full-screen mode works when the page is added to the Home Screen. |
| `StartGame.bat` closes immediately | Node.js is not installed or not found. Install Node.js LTS from nodejs.org and run it again. The window stays open if the server stops with an error. |
| Another program (for example a sandbox or developer tool) sets `NODE_OPTIONS` | `StartGame.bat` clears `NODE_OPTIONS` for the server so it always binds to `0.0.0.0`. If you start the server by hand and phones cannot connect, run `set NODE_OPTIONS=` first. |

---

## 10. Testing

`TESTING.md` contains the full test report: what was tested automatically, what
was checked in a real browser, and what could not be checked here (physical
Android/iPhone devices, a truly internet-free router, the Windows firewall
prompt). The automated suite runs with:

```
node tools/test-multiplayer.js
```

It starts a real server, connects 9 scripted players over real WebSockets, plays
two complete matches and checks 111 conditions (lobby rules, ready, host
controls, sync, dash cooldown, score integrity, disconnects, host transfer,
reconnection, results, Play Again, Return to Lobby, security checks). Last run:
**111 passed, 0 failed**.

`node tools/test-rules.js` checks the game rules directly on the simulation
(67 checks): hit, stun, knockback, gem drop size and cap, dash cooldown and
length, walls and obstacles, gem pickup, golden gem value/expiry, field limit,
timer, ranking with ties, disconnected players, spawn points and gem placement
on all four arenas. Last run: **67 passed, 0 failed**.

Both together: `npm test`.

For a quick manual test with extra players on the same PC:
`node tools/bots.js 3000 Bea,Cy,Dax` connects three autopilot players to a
running server.

---

## 11. Known limits

- One lobby per server (the first Host Game owns it).
- Practice alone is not possible: at least 2 players are needed to start. No bots are simulated by the game itself; `tools/bots.js` is only a test helper and is never loaded by the game.
- The game does not pause the server simulation when one player opens the pause menu.
- Voice chat and text chat are not included.
