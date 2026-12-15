# Changelog


## [3.1.17] — 2026-12-15

### ✨ Improved

- **Operation colors and icons by method**: in Home and Activity, an access
  (IC card, passcode, fingerprint, lock button, app, remote, mechanical key)
  is now shown in the theme's primary color with an icon for the method.
  Door-sensor events use door icons: door opened in orange, door closed in
  green. Auto lock gets its own icon, and "other" events are now grey.
  Alarms and failures stay red.

## [3.1.16] — 2026-12-15

### 🔧 Changed

- **Code comments in English**: the French comments in the add-on sources
  (`addon/`, `frontend/src/`, `start.sh`) are now in shorter English. No
  behaviour change; log messages and UI texts are unchanged.

## [3.1.15] — 2026-12-15

### 🐛 Fixed

- **Operations missing from the log**: when the lock sent several new records
  in a single reply (for example unlock, door opened, door closed done in quick
  succession), only the most recent one was kept and the others were dropped:
  they never appeared in the log nor as `event` entities in Home Assistant.
  Every record of the reply is now kept. Records already lost before this
  version are not republished.

## [3.1.14] — 2026-12-10

### 🔧 Changed

- **"Restart ESP32 gateway" now uses `POST /restart`**: the add-on sends
  `POST` with an `X-Gateway-Action: 1` header instead of `GET`. **Requires
  esp32-ble-gateway firmware 1.5.0 or later**; update the add-on and the
  gateway together. With an older firmware the gateway answers 404 and the
  restart button reports a failure (nothing else in the add-on is affected).

### 🔒 esp32-ble-gateway firmware 1.5.0

- **Cross-site request protection on the gateway web interface**: every route
  that changes state (`/config`, `/led2`, `/update`, `/update/prepare`,
  `/restart`, `/factoryReset`) now only accepts `POST` with the
  `X-Gateway-Action: 1` header, and answers 403 without it. Previously another
  website could restart the gateway, wipe its settings, cut its Bluetooth or
  change its configuration through the browser's saved login. `/restart`,
  `/factoryReset` and `/update/prepare` no longer accept `GET`.
- **Stuck BLE connections fixed**: with two locks, the connection counter could
  wrap to 255 after a reconnect, which stopped scanning and blocked every new
  connection until the gateway was rebooted.
- **Crash fixes**: unknown characteristic UUIDs no longer crash the gateway, and
  BLE values longer than 255 bytes are no longer truncated or frozen in a loop.
- **Lower memory use**: scan results are no longer stored (they piled up during
  continuous scanning), and the NimBLE configuration is now actually applied
  (central/observer roles only, 3 connections).
- **Faster failure feedback**: 3 connection attempts instead of 5 when a lock
  does not answer.
- **Faster web interface**: the page is revalidated with an ETag (304), TLS
  sessions are reused, LED2 state comes with `GET /config` (one request on
  load), and the page is about 8 % smaller.


## [3.1.13] — 2026-12-09

### ⚡ Improved

- **Operation log delivered with the re-lock**: when the lock re-locks (button,
  door sensor or auto lock), the add-on already connects to confirm the state.
  If the lock advertises new events, the operation log is now read on that same
  connection instead of waiting for `oplog_cooldown` (60 s by default). With two
  openings less than a minute apart, who opened and how (card, fingerprint, code,
  button) now reaches Home Assistant a few seconds after the re-lock instead of up
  to about 80 s later. No extra BLE connection is made; the failure and
  empty-read back-offs still apply, and a pending user command takes priority.

## [3.1.12] — 2026-12-09

### 🐛 Fixed

- **Button on the lock misreported as faults and alarms**: record types 42–48
  were labelled with the wrong meaning. On a real lock, pressing the button
  logs type 46 and re-locking logs type 47 (or type 30 when the door sensor
  re-locks after the door closes), which were shown as "Door sensor anomaly" and
  "Keyboard locked" and published as `alarm` events. They are now
  "Unlock by the lock button" (`unlock`) and "Lock by the lock button /
  automatic" (`lock`), following TTLock's record-type table; 45 is "Auto lock",
  44 the tamper alarm and 48 "System locked". Corrections live in the add-on
  (`recordTypes.js`), not in the SDK.
- **"Last access"** now shows an unlock made with the lock's button (type 46).
- **"Door sensor faults" diagnostic sensor** no longer counts button presses: it
  now counts type 64 ("door left unclosed" alarm). The entity and its ID are
  unchanged; the count restarts from the new definition.


## [3.1.11] — 2026-12-08

### 🔧 Changed

- **MQTT 5**: the add-on now connects to the broker with the MQTT 5 protocol,
  which Home Assistant will require from 2027.1. Topics, entities, unique IDs,
  discovery payloads, the Last Will and the configuration options are
  unchanged. A broker that only speaks MQTT 3.1.1 is no longer supported (the
  Mosquitto add-on supports MQTT 5).
- **Comments removed from the add-on and frontend source code** (JSDoc and
  tool directives are kept). No functional change.


## [3.1.10] — 2026-11-30

### 🎨 UI / UX

- **New colour palette**: blue primary colour and red, green, orange, cyan and
  purple status colours, with a darker variant in light mode for readability.
- **Status colours kept inside Home Assistant**: errors, success, warnings,
  info and accent now use the add-on palette even when the Home Assistant
  theme is applied; backgrounds, text, borders, the primary colour and the
  light/dark mode still follow Home Assistant.
- The border of the "danger" settings card follows the error colour.


## [3.1.9] — 2026-11-04

### 🎨 UI / UX

- **The interface follows the Home Assistant theme**: when opened through
  Ingress, the UI now reads the active Home Assistant theme and applies it —
  colours, light/dark mode, page background, glass cards, header and dialogs.
  Changing the theme or the mode in Home Assistant updates the UI live, without
  a reload. The light/dark toggle is hidden in that case (Home Assistant
  decides); outside Home Assistant the built-in light and dark themes are
  unchanged.


## [3.1.8] — 2026-11-04

### 🎨 UI / UX

- **Lock card badges without their label**: battery, signal, auto-lock and
  sound now show only the icon and the value, so the four badges fit on a
  single line. The label is shown on hover ("label : value").


## [3.1.7] — 2026-11-04

### 🎨 UI / UX

- **Compact lock card badges**: battery, signal, auto-lock and sound now show
  icon, label and value on a single line in small pills (0.7rem, 14px icon,
  no round icon chip), laid out side by side and wrapping only when the card
  is too narrow. Hovering a badge shows "label : value".


## [3.1.6] — 2026-10-13

### 🎨 UI / UX

- **Auto-lock and sound coloured by state** on the lock cards: green when
  enabled, orange when disabled (they were always grey).
- **Lock card information shown as badges**: battery, signal, auto-lock and
  sound each sit in a rounded badge tinted with their state colour, with the
  icon in a round chip; smaller value text (0.8rem) and more line spacing.
- **MAC address in a badge** under the lock name, styled like the version
  badge of the top bar, with a Bluetooth icon.


## [3.1.5] — 2026-10-08

### 🎨 UI / UX

- **JSON editor for "Edit configuration"**: syntax highlighting, folding,
  error markers and a tree view instead of a plain text area. Loaded only when
  the dialog is opened, follows the light/dark theme.

### 🐛 Fixed

- **No more `null` in the configuration editor's `operationLog`**: the editor
  received the in-memory journal (indexed by record number, one `null` per
  unread record) instead of the compact one written to `lockData.json`.
  Saving from the editor re-indexes the journal like a restart does.
- **Lock name padded with `\u0000`** (`"R6_b89c5f\u0000\u0000…"`) in
  `lockData.json` (`deviceCache`), `deviceInfoData.json`, the interface and the
  MQTT device name: the name read from the lock is a fixed-size field padded
  with NUL bytes. They are now stripped, and existing files are cleaned on the
  next save.
- **SDK 0.8.8**: the NUL padding is also stripped by the SDK itself when the
  name is read from the lock.
- **Activity log and recent activity frozen until the page was reloaded**: the
  operations read automatically from the lock reached Home Assistant but never
  the interface, which only fetched the log when a view was opened (the
  dashboard only once per lock). The add-on now pushes the updated log to the
  open pages after each automatic read.
- **Only the first lock's log loaded with several locks**: loading the logs of
  all locks at once dropped every request after the first one.


## [3.1.4] — 2026-10-07

### 🎨 UI / UX

- **Activity log is now a dedicated page** instead of a modal dialog: "View
  all" in the recent activity, the top bar menu and a lock's menu open
  `#/activity` (all locks) or `#/activity/<address>` (one lock), with a back
  button to the dashboard.
- **Activity log laid out like the recent activity**: event, lock, credential
  and date columns (stacked on mobile), newest first. The lock column is hidden
  on a single lock's log; the auto-scroll switch is gone.
- **Date filters show the date as DD/MM/YYYY** instead of the raw date object.
- **Compact date pickers**: no large header, normal-weight day numbers (they
  inherited the bold button style), applied to every date picker of the app.
- **Lighter separators** in the recent activity and the activity log, and the
  "When" column header is now "Date".
- **No more hover effect on the lock cards** (lift, coloured border, shadow).


## [3.1.3] — 2026-10-06

### 🐛 Fixed

- **Relative times shown in English** ("3 hours ago") in the recent activity
  even with the interface in French: the French date locale was registered on
  a second copy of the date library bundled by the frontend build, so the
  language switch had no effect. Dates now follow the interface language
  ("il y a 3 heures").


## [3.1.2] — 2026-10-06

### 🐛 Fixed

- **Slow or failed lock / unlock behind the ESP32 gateway (regression in
  3.1.1)**: the gateway confirms a disconnect only once the BLE link is really
  down (up to 6 s), but the next connection was sent after 2 s; the late
  confirmation then cut the new session, so the first attempt after every
  session failed (13–20 s per command, or a complete failure when commands
  followed each other). The next connection now waits for that confirmation
  (7 s at most).
- **Lock / unlock stuck behind a log refresh**: the "Refresh" button of the
  activity log reads the whole log (up to ~2 min) and held the radio until
  the end. A lock / unlock now interrupts it, and its 45 s deadline only
  starts once it has the radio — a queued command used to give up without
  trying.

### ⬆️ Dependencies

- `@domodom30/ttlock-sdk-js` 0.8.6 → 0.8.7 (reconnect waits for the disconnect
  confirmation).


## [3.1.1] — 2026-10-06

### 🐛 Fixed

- **Reconnections behind the ESP32 gateway**: the gateway never acknowledged a
  disconnect, so the add-on kept the lock marked as connected and the next
  connection attempt was never sent — a source of repeated "connect(true)
  failed" streaks until the ESP32 was rebooted. Sessions are now closed after
  2 s without an ack, and reconnects go through.
- **`Peripheral disconnect timed out` error after every session**: now a
  one-line warning, since the case is handled. With esp32-ble-gateway firmware
  1.3.3 or later the gateway acknowledges disconnects and the warning no longer
  appears.

### ⬆️ Dependencies

- `@domodom30/ttlock-sdk-js` 0.8.5 → 0.8.6 (gateway disconnect ack).


## [3.1.0] — 2026-10-06

### 🎨 UI / UX

- **Recent activity moved to a full-width row below the locks**: it was a narrow
  side column with truncated labels, and on mobile it pushed the lock controls
  down. It now shows the last 8 events with event, lock, credential alias (never
  the PIN itself) and relative time + date; the locks always come first.
- **Lock state colours follow security**: locked is green, unlocked is orange.
  The activity log uses the same colours, with failed attempts and alarms in red.
- **Readable lock details**: battery, signal (in dBm), auto-lock and sound are
  shown with explicit labels instead of small chips that only differed by icon.


## [3.0.0] — 2026-10-06

### 🔒 Security

- **Web UI WebSocket reachable from the LAN**: the IP allow-list (Ingress proxy
  and loopback) now also applies to WebSocket connections on `/api`, which
  bypassed it — with host networking, any LAN client could control the locks
  and read lock credentials on port 55099. They are now refused with a 403.
- **PIN codes no longer written to the add-on logs**: adding, updating or
  deleting a PIN logged the code in clear text (logs often shared in bug
  reports). Only the type, validity dates and code length are logged now.
- **Config import could wipe the lock keys**: importing a malformed config (not
  an array, missing or duplicate addresses, a new lock without its keys) could
  erase the stored credentials of every lock. Such imports are now refused with
  an explanatory message and nothing is changed. Removing a lock through the
  import is still possible, and is now logged.
- **Imported config no longer written to the logs**: a JSON syntax error in a
  config import logged an excerpt of the submitted text, which could include
  lock keys. Only a generic message is logged now.

### 🐛 Fixed

- **A stuck PIN / card / fingerprint operation or unpair could freeze every
  lock**: these operations hold the BLE radio and had no overall time limit.
  They now give up after 90 s (150 s for fingerprint enrolment) and close the
  BLE session, so lock/unlock commands are no longer blocked behind them.

### ✨ Added

- **Supervisor watchdog support**: with the add-on's **Watchdog** toggle
  enabled, Home Assistant now also checks that the add-on still answers (every
  2 min, via a new `/health` endpoint) and restarts it when it stops
  responding, not only when its container stops. The toggle is off by default.

### ⬆️ Dependencies

- Home Assistant base image 3.19 → 3.24 (Alpine 3.24, Node.js 20 → 24): Alpine
  3.19 and Node.js 20 are end-of-life and the 3.19 base image no longer gets
  security updates. Supported until 2028.
- Reproducible builds: `addon/package-lock.json` is now versioned and the image
  installs dependencies with `npm ci`, so every build gets exactly the same
  versions (SDK, MQTT, WebSocket, Express…) instead of the latest matching ones.
- Smaller image: native BLE modules are now compiled in a separate build stage,
  so compilers, headers, Python, npm and git are no longer shipped in the
  add-on image.
- `ws` 7.5 → 8.22 (web UI WebSocket server).


## [2.8.6] — 2026-10-05

### ⚡ Faster lock / unlock

- **No admin login before lock/unlock**: the SDK's lock()/unlock() negotiate
  their own challenge, so the extra checkAdmin + checkRandom round trips (up to
  ~25 s when the lock did not answer) are gone, together with the post-connect
  data reads (`connect(true)`). The last attempt still uses the full path as a
  fallback.
- **User commands go first**: background work (operation-log reads, state
  checks, initial connects) now steps aside when a command is waiting, and an
  operation-log read in progress is cut short, instead of making the command
  wait up to a minute behind it.
- **Bounded duration**: a command now gives up after 45 s instead of retrying
  (12 connection attempts) for several minutes.

### 🐛 Fixed

- **Wrong final state after quick LOCK/UNLOCK sequences**: the latest request
  now wins. A command made obsolete by a newer one is not executed, and a retry
  can no longer run after an opposite command (retries keep the radio).
- **Live state read failing after the operation-log read**
  (`lecture live de l'état échouée … Lock is not connected`): the state is now
  read first, while the session is alive.
- **Reconnection storm on an unreachable lock**: the state-check cooldown is
  now set before connecting (a failed connect used to restart a full connection
  on the next advertisement), with exponential back-off on repeated failures.
- **Initial connection retried every 5 s forever**: exponential back-off
  (5 s → 5 min), the BLE monitor is restarted between attempts, and after 3
  consecutive failures in gateway mode the ESP32 is rebooted automatically (at
  most every 15 min). This is what got the gateway out of the stuck state in the
  reported logs. After 8 failures, the lock leaves the queue and is reconnected
  on its next activity.
- **BLE monitor silent for 3 min before recovery**: threshold lowered to 90 s,
  the monitor watchdog also runs with a local BLE adapter, and a lock waiting
  for its connect retry no longer keeps the monitor stopped.
- **Auto-lock not reflected after an unlock from HA**: the state is checked
  right after the auto-lock delay.
- **LOCK published at startup for a lock left open**: the state stays
  unverified until the first live read.
- **Locks rarely marked offline**: our own BLE sessions no longer reset the
  offline countdown of every lock.
- Failed or superseded commands republish the known state to Home Assistant.
- Battery is no longer published as `-1` before the first reading.
- Timed-out connections are now cleaned up (no orphan session, no
  "Connect already in progress" on the next attempt); BLE timers are released.
- Options `oplog_cooldown`, `status_check_cooldown`, `lock_offline_timeout`
  and `max_oplog` reject negative values.

### ⬆️ Dependencies

- `@domodom30/ttlock-sdk-js` 0.8.4 → 0.8.5: timeouts on every BLE/GATT step
  (connections could hang forever), gateway connection state preserved across
  advertisements, no replay of stale commands after a gateway reconnect,
  unknown lock status no longer reported as unlocked, no LOCK → UNLOCK → LOCK
  flicker after a lock command.


## [2.8.5] — 2026-10-05

### 🐛 Fixed

- **Battery level briefly jumping to 100 %**: right after a BLE session, the
  lock advertises a bogus 100 % for 1–2 s, making the battery sensor go
  87 → 100 → 87. Advertised rises of more than 5 points are now only applied
  once seen for 60 s (e.g. after replacing the batteries); drops and small
  fluctuations are still applied immediately.

### ⬆️ Dependencies

- `@domodom30/ttlock-sdk-js` 0.8.3 → 0.8.4 (fix above; also removes the
  temporary battery diagnostic added in 0.8.3).


## [2.8.4] — 2026-10-05

### 🐛 Fixed

- **Addon killed on stop / update (exit code 143) instead of shutting down
  cleanly**: `start.sh` ran `npm start` without `exec`, so the Supervisor's
  SIGTERM reached the shell, which died without forwarding it to Node. Node
  now replaces the shell (`exec node ./index.js`) and handles SIGTERM/SIGINT:
  it publishes `offline` on `ttlock/bridge/availability`, closes the MQTT
  connection and exits with code 0 (forced exit after 5 s if the broker does
  not answer).
- Entities now become unavailable in Home Assistant when the addon stops:
  a clean MQTT disconnect does not trigger the Last Will, so `offline` is now
  published explicitly before disconnecting.


## [2.8.3] — 2026-10-05

### 🐛 Fixed

- **Lock stuck on `unknown` after a Home Assistant restart**: while the lock
  status was unverified, the retained state message was published without
  `state`, overwriting the last confirmed state. The last verified state is
  now republished instead, and the discovery `value_template` defaults to an
  empty value (no more `'dict object' has no attribute 'state'` warnings).
- **Locks missing after an MQTT reconnect**: all paired locks are now
  republished (not only those already configured), and `last_operation` /
  `last_access` are force-republished in case the broker lost its retained
  messages.
- Unhandled rejections from MQTT `LOCK` / `UNLOCK` commands are now caught
  instead of crashing the addon.

### 🔒 Security

- The `by` field of `last_operation` / `last_access` no longer falls back to
  the raw keypad PIN code or card number when no name is set.

### ⬆️ Dependencies

- `@domodom30/ttlock-sdk-js` 0.8.2 → 0.8.3.


## [2.8.2] — 2026-09-27

### 🐛 Fixed

- **Gateway mode: hours of silent `newEvents: échec #N` (operation log never
  read)**: when the ESP32 did not answer a BLE connect within 10 s, noble
  called `cancelConnect()` on the websocket binding, which the SDK (≤ 0.8.1)
  does not implement — the `TypeError` was swallowed and the binding's
  `connecting` flag stayed `true`. Every later `connect()` was then dropped
  without being sent to the gateway, until the ESP32 happened to report a
  connect/disconnect on its own (~6 h streaks observed). The manager now
  resets the stuck binding state and tells the gateway to abort after any
  failed connect (no-op once the SDK provides `cancelConnect`).
- A `connect(true)` that fails without timing out is now logged, instead of
  only surfacing as `newEvents: échec #N`.

### ⬆️ Dependencies

- `@domodom30/ttlock-sdk-js` 0.8.1 → 0.8.2: the websocket binding now
  implements `cancelConnect()`, which fixes the root cause. The manager-side
  reset above stays as a safety net and is skipped when the SDK provides it.


## [2.8.1] — 2026-09-25

### 🐛 Fixed

- **`Error getting lock status: Command already in progress` on every
  door cycle**: `connect(true)` from the `newEvents` path emits `connected`,
  and `ha._onLockConnected` → `updateLockState` called `getLockStatus()`,
  which fires a real BLE command while `statusUnverified` is set. Nobody
  awaited it, so it ran concurrently with `_processOperationLog` on the same
  GATT session (and sometimes left an orphan response behind, surfacing as
  `Unprocessed responses` in the manager's own status read). `updateLockState`
  now only reads the cached `lockedStatus` — like `api/Lock.js` — and omits
  `state` while it is unverified; the manager already confirms the status
  (awaited) before every `lockLock`/`lockUnlock`/`lockStateUpdated`.


## [2.8.0] — 2026-09-25

### 🐛 Fixed

- **Lock entity never returning to "locked" after the door closes**: a
  re-lock clears the advertisement's `isUnlock` bit, which the SDK
  deliberately refuses to read as proof of a real re-lock — it only raises
  `statusUnverified`, *without* emitting `updated`. The confirmation path
  `_handleStatusUnverified` was reached solely from `_onLockUpdated`, i.e.
  only on an `updated` event, so on a plain re-lock it was never called at
  all. The state then had to wait for an unrelated battery/`newEvents`
  change to ride along, i.e. the operation-log cadence (60 s, up to 3 min
  under back-off) — and if BLE advertisements stopped, it never arrived and
  only an addon restart fixed it. The check now runs off every raw BLE
  advertisement, bounded by `status_check_cooldown`.
- **Stale state published instead of the confirmed one**:
  `_handleStatusUnverified` connected with `connect(true)`, which sets
  `skipDataRead` — so `onConnected()` skipped `searchBycicleStatusCommand`
  and left `statusUnverified` true, contrary to the comment there. The live
  query therefore happened later, inside the `lockStateUpdated` handler,
  racing the `finally` block's `disconnect()`: `Command already in
  progress`, then a fallback that published the stale cached `UNLOCK`. The
  confirming read is now explicit and awaited inside the connection.
- **Operation log overridden by an older cached status**:
  `_processOperationLog` resolved the final state with a cache-permitted
  `getLockStatus()` that could predate the session by up to 45 s, letting a
  stale `UNLOCK` overwrite a just-read "door closed" record. It now forces a
  fresh read and falls back to the log only when that read fails.
- **BLE bus touched from the UI broadcast path**: `Lock.fromTTLock` called
  `getLockStatus()`, which issues a real BLE command whenever
  `statusUnverified` is set — violating the contract stated in that same
  function and colliding with the manager's own read. It now uses the cached
  field.
- **Multi-minute blackouts requiring an addon restart**: a forced monitor
  recovery reported success as soon as `isMonitoring()` returned true — the
  very flag `monitorHealth` exists to distrust — and nothing retried before
  the 5-minute cooldown expired. Recovery is now verified 30 s later against
  actual advertisement traffic and escalates to reopening the gateway
  websocket when none arrived; the cooldown drops to 90 s.

### ✨ Added

- **Door sensor fault diagnostic sensor**: operation type 46 ("door sensor
  anomaly") is counted over the persisted log window and exposed as a
  diagnostic entity with the last occurrence as an attribute. The lock's
  door sensor drives the close-triggered re-lock, so its faults explain
  re-locks the lock itself never records — previously invisible, and easily
  misread as an integration bug.
- The UI websocket now listens to `lockStateUpdated`, so the frontend no
  longer lags behind MQTT on the fast state path.

### 🔧 Changed

- `status_check_cooldown` default lowered 15 s → 10 s. It is now the single
  knob governing how fast a re-lock reaches Home Assistant.


## [2.7.7] — 2026-09-22

### 🐛 Fixed

- **Lock entity stuck on "unlocked" after a door-sensor-triggered relock**:
  the status-confirmation path added in 2.7.4 (`_handleStatusUnverified`)
  and the operation-log handler could each fire their own live
  `getLockStatus()` BLE query on the same connection around the same time;
  one of the two then failed with `Command already in progress`, and the
  failure was silently dropped, so the `lock` entity in HA never received
  the corrected state — it stayed on its last known reading. The
  operation-log handler (`_processOperationLog`) now waits for its own
  `getLockStatus()` call to resolve before emitting `lockLock`/`lockUnlock`,
  instead of emitting first and querying afterward, which removes the race
  at its source. `updateLockState` also now falls back to the SDK's cached
  status instead of dropping the MQTT publish entirely when a live query
  still fails (e.g. a genuine disconnect), so battery/rssi keep being
  published even then.


## [2.7.6] — 2026-08-31

### 🔧 Internal

- **Removed duplicate operation-label translations**: the French and English
  labels for TTLock operation codes (e.g. "Passcode unlock") were maintained
  in two places — the addon's `logOperateNames.js` / SDK constants, and the
  frontend's `en.json` / `fr.json` locale files — with a comment asking
  future edits to keep both in sync manually. The addon already computes and
  sends the correctly localized `recordTypeName` for every operation (used
  as-is for MQTT), so the frontend now displays that value directly instead
  of duplicating its own translation table. No visible behavior change.


## [2.7.5] — 2026-08-30

### 🐛 Fixed

- **MQTT operation labels not translated when Home Assistant is in French**:
  the `Last operation` sensor and the `Operation` event entity's attributes
  showed raw English text (e.g. "Door sensor lock") regardless of HA's UI
  language, because these values come from MQTT discovery payloads, which HA
  never auto-translates. The addon now detects HA's configured language at
  startup via the Supervisor Core API and localizes the operation label
  (French translations for all ~40 operation codes) before publishing —
  falling back to English if detection fails or the language isn't
  supported. The `event` entity's underlying `event_type` (`lock`/`unlock`)
  is left untranslated on purpose, so existing automations matching on it
  keep working.


## [2.7.4] — 2026-08-29

### 🐛 Fixed · ✨ Added

- **Slow state update for door-sensor-triggered locks**: the `lock` entity
  could take up to `oplog_cooldown` (60 s by default) to reflect a
  verrouillage détecté par le capteur de porte, because the only path that
  could confirm a re-lock was the full operation-log read, throttled to
  protect the lock's battery. `manager.js` adds a new, decoupled
  `_handleStatusUnverified` path: when the BLE advertisement can no longer
  vouch for the locked/unlocked state (`lock.statusUnverified`), a short BLE
  connection confirms the actual state without reading the operation log,
  on its own shorter cooldown (`status_check_cooldown`, default 15 s). The
  operation detail (who/what triggered it) still arrives on the normal
  `oplog_cooldown` cadence.


## [2.7.3] — 2026-08-25

### 🎨 UI / UX

- **Recent-activity widget: exact time as primary text, relative time moved
  to a tooltip.** The 2.7.2 relative-time display ("2 hours ago") is more
  useful as a hover detail than as the primary text for a security-relevant
  log — the widget's main text is now the exact date/time, with the
  relative time available on hover.
- **Styled tooltips instead of the browser's native title tooltip.** The
  event label and timestamp in the recent-activity widget now use
  Vuetify's `v-tooltip`, matching the tooltip style already used elsewhere
  in the app (e.g. the top bar's status badges) instead of the plain,
  delayed native browser tooltip.


## [2.7.2] — 2026-08-25

### ⬆️ Dependencies

- **`@domodom30/ttlock-sdk-js` 0.8.0 → 0.8.1.** Fewer BLE round-trips per
  connect (`onConnected()`/`readBasicInfo()` now read and cache only what's
  needed instead of every characteristic), the admin/user challenge path is
  learned and persisted instead of guessed on every connection, and internal
  polling loops (adapter-ready wait, connect completion, command responses)
  are now event-driven instead of fixed-interval polls. The add-on also now
  opts into the new `largeMtu` setting (`manager.js`), using the negotiated
  ATT MTU for BLE writes instead of fixed 20-byte chunks in direct-BLE mode,
  with an automatic permanent fallback to 20 bytes on the first failed
  write — no effect under the `noble-websocket` gateway transport.

### 🐛 Fixed

- **Dashboard "Recent activity" widget events not translated.** The 2.7.1
  fix for the full activity-log dialog (`LockLogsDialog.vue`) never reached
  the separate, smaller "Recent activity" widget on the dashboard
  (`Home.vue`), which still rendered the SDK's raw English
  `recordTypeName` directly. It now goes through the same `recordType`-keyed
  translation dictionary, with the same graceful fallback for any future
  unmapped code.

### 🎨 UI / UX

- **Inconsistent colors now follow the live theme.** The lock card's hover
  glow (`Lock.vue`) mixed a theme-aware border color with a hardcoded green
  shadow left over from an old palette; and the tonal backgrounds behind the
  lock-state icon were fixed rgba values that didn't track the light/dark
  theme's actual `success`/`error`/`secondary` colors. Both now reference
  the live Vuetify theme tokens.
- **Recent-activity widget: relative timestamps and a real empty state.**
  Entries now show a friendly relative time ("2 hours ago"/"il y a 2
  heures", localized via `moment.locale()`, which was never being set) with
  the exact timestamp still available on hover; the widget's "no activity"
  state went from a bare "—" to a short icon + message.
- **Top bar adapts to narrow screens.** The version badge, GitHub link and
  the total/connected/low-battery badge group were rendered unconditionally
  on a single row with no wrapping, risking crowding on phone-width screens
  (a common way to open this add-on, via the Home Assistant companion app).
  Below 960px those secondary elements are now hidden from the bar itself,
  with the lock counts relocated into the existing overflow menu so no
  information is lost.
- **Skeleton loaders instead of a misleading empty state on first load.**
  The dashboard showed the "no locks paired yet" card as soon as
  `locks.length === 0`, which also happens to be true for a fraction of a
  second before the backend's first WebSocket snapshot arrives — even for
  an installation with locks already paired. A dedicated `locksLoaded` flag
  now distinguishes "still loading" (shows skeleton placeholders) from
  "genuinely no locks" (shows the existing empty-state card).
- **Subtle transition on lock state icon changes.** The lock/unlock/unknown
  icon in the middle of each lock card used to swap instantly; it now
  fades and scales in over ~180ms.


## [2.7.1] — 2026-08-24

### ✨ Added

- **Top bar title reflects the actual operating mode.** It now reads
  "Gateway mode" when a remote noble/ESP32 gateway is configured, or
  "Bluetooth mode" for a direct local BLE adapter, instead of always
  showing a hardcoded Bluetooth-mode label — reuses the same
  `gatewayStatus` signal already driving the gateway status chip.
- **Activity log event descriptions are now translated (FR/EN).** Entries
  like "Door sensor lock", "IC card unlock" or "Door sensor opened" were
  shown as raw English strings straight from the SDK's `LogOperateNames`
  table. All 50 log-event types are now translated, keyed by their numeric
  `recordType` code (not by matching the English text, so it won't silently
  break if the SDK rewords something) — any future/unmapped code still
  falls back to the raw backend string.

### 🔧 Changed

- **Deployed frontend bundle resynced with source.** `addon/frontend/` (the
  static bundle actually served — the Docker build does not compile the Vue
  source) hadn't been rebuilt since before 2.7.0, so none of that release's
  UI work, nor the version badge itself, was actually live. Rebuilt and
  redeployed.


## [2.7.0] — 2026-08-24

### ⬆️ Dependencies

- **`@domodom30/ttlock-sdk-js` 0.7.4 → 0.8.0.** `NobleDevice.connect()` no
  longer polls `connected` every 100 ms against a fixed cycle budget; it now
  settles directly on noble's native connect callback (success or error),
  with the timeout timer cleared the instant that callback fires and a late
  callback after timeout safely ignored — removing a race that could tear
  down a connection that had actually just succeeded. `AudioManage` is split
  into `AudioManage` (`TURN_ON`/`TURN_OFF`, unchanged values) and a new
  `AudioManageOperation` (`QUERY`/`MODIFY`); the add-on only ever used
  `TURN_ON`/`TURN_OFF` (`manager.js`), so no source change is required.

### 🐛 Fixed

- **Connect wrapper timeout too tight for the new SDK connect budget
  (issue #25).** `_connectAttempt` wrapped `lock.connect()` in a 15s timeout,
  but the SDK's own connect budget — native noble connect (~10s) + GATT
  reads + `TTLock.connect()`'s completion poll (~15s) — can run up to ~25s.
  On a weak link the wrapper could abort a connection the SDK was still
  legitimately completing, producing a contradictory "failed (returned
  false)" right as the handshake actually succeeded. The wrapper timeout is
  now 28s, safely above the SDK's own ceiling.
- **Credential/config dialogs silently closed on failure.** `Card.vue`,
  `Passcode.vue`, `Finger.vue` and `ConfigDlg.vue` all closed themselves as
  soon as the relevant "waiting" flag cleared, whether the save had
  succeeded or the backend had just reported an error — the only visible
  feedback was an easy-to-miss error toast elsewhere on screen. Each dialog
  now remembers the error count right before saving and only auto-closes if
  no new error appeared while waiting. `ConfigDlg.vue` additionally had
  `busy` reset by its own save method rather than by the "waiting" watcher,
  which silently defeated any such check since the fire-and-forget WebSocket
  send resolves long before the real server response; that premature reset
  is now removed.

### ✨ Added

- **Activity log: filter by lock and by date range.** Alongside the existing
  category filter, the global "all locks" view can now be narrowed to a
  single lock, and any view can be restricted to a date range — both
  client-side, no backend change needed.


## [2.6.9] — 2026-08-12

### 🐛 Fixed

- **Transient `operation` events silently lost when MQTT was disconnected.** The `event`
  entity is only published if `this.connected` is true at the moment `_onLockOperation`
  fires. Since `manager._processOperationLog` advances the `lastProcessedRecord` /
  `lastProcessedDate` thresholds independently of MQTT connectivity (other consumers,
  like the WebSocket UI, must keep working without MQTT), an operation processed during
  an outage was never treated as "new" again — the event was gone for good, which
  mattered most for the `ALARM` category. A new persisted threshold
  (`lastPublishedEvent`) now lets `ha.js` replay any missed transient events once per
  (re)connect, reading the persisted log only (no BLE).
- **Retroactive automation triggers after a manual "Refresh" in the UI.** `getOperationLog`
  (the WebSocket UI's full BLE read) didn't advance `lastProcessedRecord` /
  `lastProcessedDate`, so operations newer than the persisted threshold — already seen by
  the user — could be re-discovered as "new" on the next automatic cycle and retroactively
  emit `lockOperation` / `lockLock` / `lockUnlock`. The manual path now advances the same
  thresholds, without emitting events, mirroring the existing `resynced` asymmetry in
  `_processOperationLog`.

### 🎨 UI / UX

- **Activity log** (`LockLogsDialog.vue`): each entry's category tag is now translated
  (FR/EN) instead of showing the raw `UNLOCK` / `LOCK` / `ALARM` / `FAILED` / `OTHER`
  category in English regardless of locale. Added the missing Alarm / Failed / Other
  filter buttons alongside the existing All / Unlock / Lock.


## [2.6.8] — 2026-08-10

### 📝 Changed

- **Changelog only.** The 2.6.7 entry credited the `last_user` sensor to 2.5.0; it was
  actually added in 2.5.3. Behaviour is identical to 2.6.7 — no add-on code changed.


## [2.6.7] — 2026-08-10

### 🐛 Fixed

- **The `event` entity never fired.** Its discovery config carried
  `value_template: '{{ value_json.event_type }}'`, but Home Assistant's MQTT `event`
  platform requires the processed payload to stay a JSON object holding `event_type`.
  Reduced to the bare string `lock`, every message was rejected — the entity sat on
  `unknown` with `event_type: null` (its attributes did update, since
  `json_attributes_topic` is handled separately), no automation could trigger on it, the
  logbook stayed empty, and Home Assistant logged
  `No valid JSON event payload detected` for every single operation. The published
  payload was already in the expected shape, so both `value_template` and the now
  redundant `json_attributes_topic` are gone: HA reads `event_type` from the payload and
  promotes the remaining keys to attributes itself.

### 🗑️ Removed

- **The `last_operation_time`, `last_access_time` and `last_user` sensors.** All three
  were flat projections of fields already exposed as attributes of `last_operation` /
  `last_access`, published from the very same topics — `last_user` even duplicated the
  complete attribute set of `last_access`. Side by side on the device card they mixed two
  distinct timelines (every operation on one side, the last *credential* access on the
  other) with nothing to signal it, so the card read as "Eddy locked the door at 18:01"
  when the 18:01 record was a door-sensor lock with no credential at all.

  The data is unchanged and still available:

  ```jinja
  {{ state_attr('sensor.<lock>_last_operation', 'timestamp') }}
  {{ state_attr('sensor.<lock>_last_access', 'timestamp') }}
  {{ state_attr('sensor.<lock>_last_access', 'by') }}
  ```

  MQTT discovery is retained, so the add-on republishes an empty payload on the three
  config topics at every (re)configuration: existing installations drop the orphaned
  entities on their own, with no manual cleanup. Update any dashboard card or automation
  referencing them before upgrading. This supersedes the `last_user` sensor introduced in
  2.5.3.


## [2.6.6] — 2026-08-10

### 🐛 Fixed

- **New operations stopped being recorded once the lock's journal had gone full circle.**
  The firmware journal is circular: past its ceiling (≈ 4998 records on an R6) the record
  counter starts over on low indices. Both the deduplication threshold
  (`recordNumber > lastProcessedRecord`) and the append probe (starting at
  `max(recordNumber) + 1`) assumed that counter to be forever increasing. After the wrap
  the probe kept polling sequences past the end of the ring, every genuinely new record
  came back with an index *below* the stored threshold and was discarded as "already
  processed" — the operation log froze, `last_operation` / `last_access` / the `event`
  entity stopped updating, while the lock kept advertising `newEvents` and the add-on
  reconnected over BLE every minute for nothing.

  Novelty is now decided on `operateDate` — the only monotonic field in the journal —
  with `recordNumber` kept purely as a tie-breaker within the same second, and persisted
  alongside it (`lastProcessedDate`). The probe anchors on the **write head** (the most
  recent record by date) instead of the highest index, follows the firmware's own
  backwards sequence pointer once when it signals the end of the ring, and treats any
  stale record it meets as an empty slot. A lock whose threshold is stuck past the ring
  end realigns itself on the first read after the update.

- **Thousands of stale operations are no longer replayed as Home Assistant events.**
  Records recovered from the untouched part of the ring carry old dates; they now fail
  the novelty test instead of being emitted one by one on `ttlock/<id>/event`. The
  catch-up batch that follows a resynchronisation updates the sensors but stays silent on
  the event topic, so automations bound to `event.*_operation` are not triggered
  retroactively.

- **The lock no longer wakes up every minute for an empty read.** A lock that keeps
  advertising `newEvents` after its journal has been read now falls under the same
  exponential back-off as connection failures (15 s → 3 min) after five consecutive reads
  without a new operation. The first real operation resets it immediately.

- Lock/unlock state and the event order are derived from the chronological order of the
  new operations rather than from their record numbers, which no longer reflect time once
  the journal has wrapped.


## [2.6.5] — 2026-08-10

### 🐛 Fixed

- **The automatic log reader no longer locks itself into a permanent failure loop.**
  Reading the journal with `all=true` (introduced in 2.6.4) makes the SDK re-walk *every*
  sequence missing from its cache between 0 and the highest known record. Since the
  persisted journal is deliberately capped (`max_oplog`, 300 by default), those gaps
  number in the thousands and never close — the lock's journal is circular. Each cycle
  therefore attempted thousands of BLE reads, blew through the 30 s budget, and — worse —
  the SDK's backfill loop kept running after the forced disconnect, colliding with the
  next session (`Command already in progress` → failed admin login → `adminAuth absent`).
  The result was an endless `newEvents: échec #N` back-off and, eventually, a lock
  reported offline.

  The automatic path now reads incrementally (new `src/oplog.js`): the `0xffff` stream,
  then a bounded probe for records appended past the last known one — never a backfill of
  old gaps. A full catch-up is still available on demand through **Refresh** in the UI.

- **A successful read is no longer reported as a failure.** Success was decided by
  checking `lock.adminAuth` *after* the read; locks routinely self-disconnect right after
  the last command, which resets that flag and triggered an unnecessary back-off. The
  admin handshake is now recorded while the session is still alive.

- **Duplicate `Disconnected from lock` events.** In gateway mode a single disconnect
  travels the BLE stack twice, restarting the monitor and republishing to MQTT twice.
  Duplicates within one second are now ignored.

- **Locks are no longer marked offline when the radio itself is down.** The availability
  watchdog only counts silence when the gateway is connected and the monitor is actually
  running — otherwise *no* lock can be heard and the timeout said nothing about range.

- **The `oplog_cooldown` option had no effect**: `start.sh` never exported it, so the
  cooldown stayed pinned at 60 s whatever the configuration. It is exported now, and the
  two contradictory defaults in the code (10 s / 60 s) are aligned on 60 s.
  `oplog_cooldown`, `lock_offline_timeout` and `max_oplog` also appear in the add-on's
  default options.

- **Misleading log line**: `lecture oplog bloquée (CRC corrompu?)` pointed at a CRC
  problem that cannot occur with the default `ignore_crc: true`. It now reports what
  actually happened — the read exceeded its budget.

- **SDK version drift between development and production.** `package-lock.json` (not
  tracked by git) still pinned 0.7.2 while `package.json` asked for `^0.7.3`, so a local
  checkout and the built image did not run the same SDK code. Both now agree on 0.7.4.

- **A dead BLE monitor could pass for a healthy one.** Everything that restarts the scan
  — `isMonitoring()`, `startMonitor()`'s idempotence guard, `_ensureMonitoring()` — trusts
  the state the scanner reports about itself, and a gateway that dies without announcing
  it leaves that state stuck on "scanning". Nothing could then repair it: the radio was
  deaf, the add-on believed otherwise, and every lock eventually turned up `offline`.
  A heartbeat now compares that claim against the only signal that cannot lie — incoming
  BLE advertisements. Three minutes of silence while the monitor claims to be running
  forces a full stop/start cycle (at most one every five minutes, so genuinely
  out-of-range locks don't cause a loop), well before the 15-minute availability timeout.
  The root cause is fixed on the SDK side in 0.7.4.

### ⬆️ Dependencies

- **`@domodom30/ttlock-sdk-js` 0.7.3 → 0.7.4.** Carries the two matching SDK-side fixes:
  the operation-log backfill is now bounded (it stops when the link drops or its time
  budget runs out, and never re-probes sequences the firmware already reported as
  absent), and a gateway drop occurring before authentication now announces
  `poweredOff` — without it the scanner stayed stuck on "scanning" with nothing
  listening, which is the root cause the monitor heartbeat above only papers over.

---

## [2.6.4] — 2026-08-09

### 🐛 Fixed

- **New operations are captured again automatically**: the background reader
  (`_processOperationLog`) now performs a full log read (`all=true`) instead of
  the "new events" (`0xffff`) read. The lock firmware never returns freshly
  appended records through the `0xffff` stream — only a full read probes beyond
  the last known record number — so newly recorded operations were no longer
  reaching the journal, the MQTT `last_operation` / `last_access` sensors, nor
  the `event` entity until a manual **Refresh**. They now flow in on their own
  (throttled by `oplog_cooldown`). The log line was trimmed to the new records
  only, and the max-record computation made safe for large journals.

---

## [2.6.3] — 2026-08-09

### ✨ Added

- **Offline detection for locks (`lock_offline_timeout` option)**: a reachability
  watchdog now marks a lock's MQTT entities as *unavailable* after N minutes
  without BLE contact (default 15, configurable). The manager emits `lockOffline`
  / `lockOnline` events that drive the per-lock availability topic, so Home
  Assistant reflects a lock that has gone out of range instead of showing a stale
  state.
- **Discovery `origin` block**: every MQTT discovery payload now carries an
  `origin` (name, `sw_version`, support URL), per the HA 2023.8+ convention, so
  the entities are attributed to this integration on the device page.
- **Operation `event` entity**: each lock now exposes an HA `event` entity that
  fires once per new operation (`event_types`: unlock / lock / failed / alarm /
  other), so automations can react per operation and HA keeps a history —
  complementing the retained `last_operation` / `last_access` sensors which only
  hold the latest state.
- **Configurable journal size (`max_oplog` option)**: the number of operation-log
  entries kept in the persisted journal is now configurable (default 300).

### 💄 Changed

- **Instant operation-log dialog**: opening the journal now renders immediately
  from the persisted cache instead of forcing a BLE read. A fresh BLE fetch only
  happens on an explicit **Refresh** — so opening the log no longer holds the BLE
  radio (and no longer blocks lock/unlock commands from HA for up to 120 s) when
  the lock is out of range.
- **Diagnostic sensors**: `battery`, `rssi` and `connectivity` moved to
  `entity_category: diagnostic`; added `state_class: measurement`, a proper
  `signal_strength` device class for RSSI (now in dBm), and `qos: 1` on all
  discovery entities.
- **`last_operation` attribute renamed**: the historical battery level in the
  operation payload is now `battery_at_event` (was `battery`), so it is never
  confused with the live battery sensor.

### 🐛 Fixed

- **Operation-log dedup survives a lock reset**: the deduplication threshold is
  now reset when a lock is reset (via the addon or the official TTLock app) or
  re-paired. Previously, once the firmware record counter restarted from 0, all
  new operations were filtered out and the `last_operation` / `last_access`
  sensors stayed frozen.
- **DST-correct operation timestamps**: the `*_time` sensors now use an offset
  computed from the operation's own date (the addon aligns its clock to Home
  Assistant's timezone), instead of appending the *current* offset — fixing a
  1 h drift for operations recorded on the other side of a DST change.
- **No display shrink on manual refresh**: a partial BLE read is now merged with
  the cache by `recordNumber` instead of replacing it, so refreshing the log
  never drops already-shown entries.
- **No spurious re-publish on restart**: the last published operation/unlock
  record is now persisted, so restarting the addon no longer re-publishes the
  latest event (which could re-trigger HA automations).
- **Robust operation-log persistence**: `lockData.json` is now always written
  dense (no more stray `null` entries from the SDK's sparse array) and
  re-indexed by `recordNumber` on load, so the SDK no longer re-scans the whole
  journal on restart.

---

## [2.6.2] — 2026-07-02

### 💄 Changed

- **Redesigned the operation-log dialog (`LockLogsDialog`)**: the hard-coded
  "terminal" look (fixed dark background and hex colours) was replaced by a
  native Vuetify list driven by the app theme, so the journal now renders
  correctly in both light and dark modes. Each entry uses theme tokens
  (`success`/`error`/`warning`/`info`) for its type chip and icon; the type
  filter gained a leading icon per option and the auto-scroll switch a lighter
  label.

### 🐛 Fixed

- **Bumped `@domodom30/ttlock-sdk-js` to `0.7.3`**.

---

## [2.6.1] — 2026-06-30

### 🐛 Fixed

- **Bumped `@domodom30/ttlock-sdk-js` to `0.7.2`** — SDK audit fixes (P0/P1/P2):
  - IC card deletion of long (8-byte) card numbers no longer sends an empty
    command; the field width is chosen by value so 10-digit numbers no longer
    throw.
  - Operation-log records in a multi-record page get distinct record numbers
    (previously all but the last were dropped from the cache).
  - Passcode add/update/delete validate input before sending instead of
    transmitting an empty frame.
  - noble listener leaks fixed (scanner/characteristic/descriptor) → no more
    `MaxListenersExceeded` over long runs / reconnections.
  - `connect()` no longer wedges on a throw; the auto-lock timer is cancelled on
    manual lock/unlock and on disconnect; assorted robustness fixes.

---

## [2.5.13] — 2026-06-30

### 🔧 Changed

- **Add-on config migrated from `config.json` to `config.yaml`** (the modern HA add-on
  standard, matching the other add-on in the repo). Same content; the CI version
  extractor, the sync-versions trigger/script now read the YAML.
- **App version badge & GitHub link sourced from `config.yaml`**: `vite.config.js` now
  injects `VITE_APP_VERSION` / `VITE_APP_GITHUB` from `config.yaml` (`version` + `url`)
  instead of the stale frontend `package.json`, so the `AppTopBar` badge and GitHub link
  always reflect the real add-on version and repository URL.

---

## [2.5.12] — 2026-06-30

### 🐛 Fixed

- **All lock/unlock buttons spun at the same time**: the `waiting` computed in `Lock.vue`
  relied on global flags (`waiting`, `waitingCredentials`, `scanStatus`). A new `waitingAddress`
  in the store targets the lock actually being operated; `Lock.vue` now shows the spinner only
  for that lock (`waiting && waitingAddress === lock.address`).

---

## [2.5.11] — 2026-06-30

### 🐛 Fixed

- **Lock name reverted to the MAC address after disconnect**: the BLE name (GATT `2a00`) is only
  readable while connected and was never persisted. On disconnect, `Lock.fromStoreEntry` fell back
  to `getLockAlias(address) || address` → the MAC. The BLE name is now cached (`store.setLockName`
  in `deviceInfoData`) as soon as it is known, and both serialization paths resolve the name in the
  order **alias → live BLE name → persisted BLE name → MAC**, so the name stays stable offline.

### ✨ Added

- **Lock renaming**: new "Rename" entry in each card's menu (a pre-filled dialog). The custom name
  is stored locally (`aliasData.json`, via the new `rename` websocket command); clearing the field
  removes the alias and reverts to the BLE name. The alias is also used as the device name in Home
  Assistant MQTT discovery.

---

## [2.5.10] — 2026-06-30

### 🐛 Fixed

- **Regression 2.5.8 — audio & auto-lock time not displayed**: by making
  `Lock._resolveAudio()` / `Lock._resolveAutoLockTime()` strictly *cache-only* (to stop the BLE
  contention with `macro_adminLogin`), the BLE fallback that surfaced these values was removed,
  but **no flow populated `_cachedAudio` / `_cachedAutoLock` on connect** — only
  `setAudio`/`getAudio`/`calibrate` filled them. `fromTTLock` therefore read empty caches
  (`undefined`) and the UI no longer showed audio or auto-lock. A new helper
  `manager._cacheLockSettings(lock)`, called in `_onLockConnected` after `_saveLockFeatures` (and
  before the status broadcast), populates the caches from properties **already read by the SDK**
  (`lock.autoLockTime`, `lock.lockSound`) — **without any new BLE**: the *cache-only* contract of
  `fromTTLock` stays intact, but the values reappear on the first (re)connection of the monitor

---

## [2.5.9] — 2026-06-30

### 🐛 Fixed

- **Disk persistence — race on `saveData()`**: `saveData()` is `async` but called fire-and-forget
  from a dozen mutators (`setLockData`, `setDeviceInfo`, `setLockFeatures`, aliases…). A burst of
  concurrent calls (typically after processing an operation log) competed for the same `.tmp` file:
  the first `rename` consumed it, the following ones failed with `ENOENT`
  (`rename '/data/lockData.json.tmp' -> '/data/lockData.json'`, same for `aliasData.json` /
  `deviceInfoData.json`). Result: nothing was persisted to `/data`, the `lockData.json` cache never
  updated, and the *cache-only* path (2.5.8) had nothing to serve after a restart. `saveData()` now
  serializes writes with burst coalescing (`_doSaveData()` re-reads the current in-memory state at
  execution time → the most recent version is always persisted)
- **Credentials — silent failure**: on BLE connection failure, `getCredentials()` returned the
  *truthy* sentinel `{ passcodes: false, cards: false, fingers: false }`, which `handleCredentials`
  interpreted as success → empty panel with no message. Real failures (lock unreachable,
  connection/reconnection impossible, all reads failed after 3 attempts) now return `false`,
  triggering the "Failed fetching credentials" error and unblocking the spinner. A lock genuinely
  without a capability keeps its legitimate result (`{false,false,false}`)

---

## [2.5.8] — 2026-06-29

### 🐛 Fixed

- **BLE — contention on admin login**: `Lock.fromTTLock()` (status broadcast path, executed on every `WsApi.sendLockStatus` / `getLocks`) emitted an unserialized BLE command `getLockSound()` / `getAutolockTime()` outside the global radio mutex. This command collided with the `macro_adminLogin` loop, causing `No response to checkAdmin` and `No response to get audioManage`. `_resolveAudio()` and `_resolveAutoLockTime()` are now strictly *cache-only* (reading `_cachedAudio` / `_cachedAutoLock`, populated by the mutex-guarded flows `getAudio` / setAudio / calibrate), respecting the "non-BLE" contract already documented in `fromTTLock`
- **Version**: `addon/package.json` (left at `2.5.1`) realigned to the release version — the startup banner showed an incorrect version

---

## [2.5.7] — 2026-06-27

### 🎨 UI / UX

- **AppTopBar — lock icon**: the image logo (`icon.png`) is replaced by the MDI icon `mdi-lock` (primary color); asset import removed
- **AppTopBar — BLE scan button removed**: adding a lock is now done exclusively through the floating action button
- **Lock card — enriched contextual menu**: *Operation log* and *Settings* inline buttons moved into the `⋮` overflow menu alongside *Credentials*, with a visual divider between the two groups
- **"Add a lock" FAB** (`App.vue`): the circular `mdi-plus` button with `elevation="6"` replaced by a flat text button — no shadow, no circular shape
- **Home page — empty state**: the button now opens the `AddLockWizard` (`mdi-lock-plus-outline`) instead of triggering a direct BLE scan
- **Activity log** (`LockLogsDialog.vue`): each terminal line now displays a colored MDI icon; `FAILED` is handled as a distinct category (orange `#fb923c`, `mdi-alert-circle`) instead of being grouped with `OTHER` (blue, `mdi-information-outline`)
- **Recent activity** (`Home.vue`): `opIcon`/`opColor` now cover all 5 categories — `LOCK`, `UNLOCK`, `ALARM`, `FAILED` (deep-orange), `OTHER` (info)

---

## [2.5.3] — 2026-06-21

### ✨ Added

- **`last_user` sensor**: new MQTT discovery entity exposing the `by` field from the `last_unlock` payload (`ttlock/<id>/last_unlock`). Displays the IC card alias, fingerprint alias, or PIN code used to open the lock; shows `—` when access comes from the TTLock app or a BLE admin session
- No backend change required: the `by` field was already published by `buildLastOperationPayload()` — only the MQTT discovery declaration is added in `ha.js`
- Discovery topic is properly cleaned up when a lock is unpaired

---

## [2.5.2] — 2026-06-21

### 🐛 Fixed

- **Global BLE radio mutex** — serialization across locks
  - **`_radioChain` (constructor)**: global promise chain added to serialize BLE radio access across all locks. The previous per-address mutex allowed two locks to attempt a GATT connection simultaneously, causing both `connect()` calls to fail
  - **`_acquireMutex` rewritten**: each caller chains onto `_radioChain` and waits for the previous holder to release. The release function is now idempotent (via a `released` flag) — a double-call no longer advances the chain twice or prematurely unblocks the next waiter
  - The per-address `_bleMutex` is kept for existing guards (`isLockBusy`, `_bleMutex.size > 0`) — their semantics remain correct since global serialization ensures at most one entry at a time

---

## [2.5.1] — 2026-06-21

### 🐛 Fixed

- **Cleaner BLE `macro_adminLogin` error messages**
  - **`Manager.getOperationLog` catch**: stack trace no longer double-logged — single `console.warn` emitted: `getOperationLog [<address>]: BLE admin auth failed — lock out of range or busy`
  - **`_doAdminLogin` catch**: message now includes the MAC address with plain-language description: `[<address>] BLE admin login failed — lock out of range or busy (no response to checkAdmin)`
  - **`_processOperationLog` adminAuth guard**: reformatted with address prefix: `_processOperationLog [<address>]: adminAuth missing — BLE admin auth failed or disconnected during read`

---

## [2.5.0] — 2026-06-19

### ✨ Added

- **ALARM category**: `_enrichOperation()` in `manager.js` now maps `LogOperateCategory.ALARM` (DOOR_SENSOR_ANOMALY, TAMPER_ALARM, LOW_BATTERY_ALARM…) to `recordTypeCategory = 'ALARM'` instead of `'OTHER'`
- **`mdi-shield-lock-open` icon**: ALARM entries display the icon in orange in the activity log

---

## [1.9.22] — 2026-05-20

### 🎨 UI / UX

- **Gateway area redesign** (`AppTopBar`): the chip + 2 separate buttons replaced by a single clickable icon — green (`mdi-lan-connect`) if connected, red (`mdi-lan-disconnect`) if disconnected, orange (`mdi-help-network`) otherwise; spinner while an operation is in progress
- **Dropdown menu**: a click opens a `v-menu` with *Reconnect gateway* and *Restart ESP32 gateway*, disabled while an operation is in progress
- **Hover tooltip**: retains the status text (host if connected, error message otherwise)

---

## [1.9.21] — 2026-05-20

### 🐛 Fixed

- **ESP32 reboot end detection — forced noble WS reconnection**
  - **Root cause**: noble WebSocket TCP stays "stuck" after reboot (no application-level ping/pong). `_setGatewayStatus('disconnected')` never fired → `_esp32RebootPending` stayed `true` → 60s spinner, no notification
  - **Forced reconnection**: `rebootEsp32()` schedules `ws.reconnect()` after 2 s on success (ECONNRESET or HTTP 200), forcing the `close → open` cycle → `_esp32RebootPending = false` → snackbar
  - **Deduplication**: `rebootEsp32()` returns immediately if `_esp32RebootPending` is already `true`
  - **One-shot `settle()`**: replaces duplicate `resolve()/this._esp32RebootPending=true` calls; prevents `req.destroy()` (timeout) from incorrectly setting the flag
  - **Fixed `_connectLock` fail-fast**: the guard now waits for `_esp32RebootPending` to become `false` (instead of `_waitForGatewayReady` which returned `true` immediately when `gatewayStatus === 'connected'`)

---

## [1.9.20] — 2026-05-20

### 🐛 Fixed

- **BLE fail-fast + WS resilience during ESP32 reboot**
  - **`_connectLock` fail-fast during reboot** (`manager.js`): when `_esp32RebootPending = true`, waits for `_waitForGatewayReady(20000)` before attempting BLE — silently waits instead of logging `newEvents: failure #1`
  - **`clearWaitingFlags` no longer touches `waitingEsp32Reboot`** (`store/index.js`): if the frontend↔addon WS drops during reboot, the spinner persists and the notice shows correctly when the gateway comes back. Cleanup handled by `setGatewayStatus('connected')` or the 60s safety timeout

---

## [1.9.19] — 2026-05-20

### ✨ Added

- **ESP32 reboot completion notification**
  - **Backend log**: `_setGatewayStatus('connected')` detects `_esp32RebootPending` and logs `[Gateway] ESP32 rebooted — gateway back online`
  - **Frontend snackbar**: `setGatewayStatus('connected')` mutation automatically pushes `notices.gateway.esp32RebootComplete` — green snackbar *"ESP32 gateway rebooted — connection restored"*
  - **Affected layers**: `manager.js`, `store/index.js`, locales fr/en

---

## [1.9.18] — 2026-05-20

### 🐛 Fixed

- **ESP32 reboot spinner — stay active until fully reconnected**
  - **Extended spinner**: `_onEsp32Reboot` no longer clears `waitingEsp32Reboot` on HTTP success; stays active until `gatewayStatus` becomes `'connected'` (~10-15s). 60s safety timeout if ESP32 does not come back
  - **Reconnect button disabled** during reboot: prevents unintended `restartGateway` calls while rebooting
  - **`setGatewayStatus('connected')` clears `waitingEsp32Reboot`** in the Vuex mutation

---

## [1.9.17] — 2026-05-20

### ✨ Added

- **"Restart ESP32 gateway" button** (`AppTopBar`)
  - New `mdi-restart` button sends `GET https://gateway_host:443/restart` with Basic Auth; ESP32 executes `ESP.restart()` after 2 loop iterations (`POST` since 3.1.14 / gateway firmware 1.5.0)
  - Uses `rejectUnauthorized: false` (self-signed cert on the ESP32 side)
  - Spinner covers only the HTTP phase (1-5s); gateway chip then displays the `disconnected → connecting → connected` cycle automatically
  - Error snackbar if the ESP32 is unreachable or credentials are incorrect
  - **Affected layers**: `manager.rebootEsp32()`, `WsApi.sendEsp32Reboot()`, dispatcher, `api.rebootEsp32()` + `_onEsp32Reboot()`, store (`waitingEsp32Reboot`), `AppTopBar.vue`, locales fr/en

---

## [1.9.16] — 2026-05-20

### ✨ Added

- **"Reconnect gateway" button** (`AppTopBar`)
  - New `mdi-lan-pending` button forces a WebSocket reconnection via `ws.reconnect()` without restarting the addon or the ESP32
  - Spinner during reconnection (up to 15s); error snackbar if the gateway does not respond
  - **Affected layers**: `manager.restartGateway()`, `WsApi.sendGatewayRestart()`, dispatcher, `api.restartGateway()` + `_onGatewayRestart()`, store (`waitingGatewayRestart`), `AppTopBar.vue`, locales fr/en

---

## [1.9.15] — 2026-05-20

### ⚡ Performance

- **ESP32 — reduced post-disconnect BLE delay** (`ble_api.cpp`): `vTaskDelay` after disconnect reduced from 1000 ms → 200 ms. Saves 800 ms per lock/unlock cycle
- **ESP32 — reduced delay between BLE retries** (`ble_api.cpp`): delay between BLE connection attempts reduced from 1000 ms → 500 ms. Saves up to 2 s on initial connections
- **Addon — faster monitor resume** (`manager.js`): `_scheduleGatewayRecovery` delay reduced from 2500 ms → 500 ms. BLE monitor restarts 2 s earlier after a WebSocket reconnect
- **Addon — faster WebSocket reconnection** (`manager.js`): RWS configured with `minReconnectionDelay: 300 ms` and `connectionTimeout: 2000 ms` (defaults were 1000 ms / 4000 ms). Reconnection after a network drop is 700 ms faster

---

## [1.9.10] — 2026-05-15

### ✨ Added · 🐛 Fixed

- **Gateway chip always visible** (`AppTopBar`): permanently displayed — green with `host:port` on hover when connected, `warning`/`error` otherwise. Backend exposes `gatewayHost` in the `status` payload (`manager.getGatewayHost()`, `WsApi.js`)
- **Reliable BLE monitor recovery**: `_recoverMonitor` replaced by `_ensureMonitoring()` + periodic watchdog (20 s). Fixes `monitor BLE redémarré: false` — `TTLockClient.stopMonitor()` did not reset the internal `monitoring` flag so `startMonitor()` always returned `false`. New code detects the blocked state, resets SDK internal flags, and verifies `isMonitoring()` with retries
- **BLE fail-fast when gateway is disconnected**: `_connectLock` waits up to 6 s for reconnection then cleanly aborts instead of chaining 4 doomed attempts; early exit if the link drops mid-operation. Guards scoped to noble mode only

---

## [1.9.9] — 2026-05-15

### 🐛 Fixed · ✨ Added

- **Error robustness** (`index.js`): `uncaughtException` handler rewritten — replaces fragile exact-string matching with targeted detection of recoverable error classes (message fragment OR errno). Added symmetric `unhandledRejection` handler. Throttled warning (max 1/30 s)
- **Configuration validation** (`init.js`): normalises and validates noble options before `setNobleGateway` — `gateway_port` coerced to number, all required fields checked (SDK silently fell back to `admin`/`admin` when missing)
- **Link status in the UI**: `manager.js` observes the SDK's reconnecting-websocket and exposes `gatewayStatus` (`connecting`/`connected`/`disconnected`/`unknown`). Warning chip shown in `AppTopBar` when not connected. 100% defensive — degrades to `unknown` if SDK internals change
- **Monitoring recovery watchdog**: restarts the BLE monitor on gateway reconnection (`stopMonitor` + `startMonitor`, one retry). The SDK did not re-emit the scan command after a silent reconnect

---

## [1.9.0] — 2026-05-12

### 🐛 Fixed

- **Admin connection (`adminLogin`)**: systematic reset of `lock.adminAuth` before each `_doAdminLogin` — the SDK was setting `adminAuth=true` during `connect(false)/onConnected` even on stale sessions, causing `NO_PERMISSION (0x01)` on subsequent reads/writes. Also reset in `catch` to avoid short-circuiting the macro on the next attempt
- **Add PIN**: `addPasscode` now waits 1.5 s then retries `getPassCodes` up to 3 times (with reconnection if needed) — avoids returning an empty list when the firmware index is not yet ready
- **Store persistence**: new `fileDataRename` helper retries `fs.rename` up to 3 times on `EPERM` (antivirus / indexer holding the `.tmp`). Applied to `lockData`, `aliasData`, `deviceInfoData`
- **TTLock SDK**: bump `@domodom30/ttlock-sdk-js` `^0.6.0` → `^0.6.3`
- **Frontend**: `CredentialsAll.vue` and `SettingsAll.vue` use `Array.some()` instead of `Array.find()` for unpaired lock detection
- **Frontend**: refreshed Settings and Credentials interfaces
- **Dev mode**: `api/index.js` honours `process.env.DEV_MODE` for credentials/passcode/card/finger handlers

---

## [1.4.0] — 2026-04-27

### 🐛 Fixed

- **Firmware version not displayed after restart**: `store.js` adds `deviceInfoData` (`setDeviceInfo`/`getDeviceInfo`) persisted in `/data/deviceInfoData.json`; `manager.js` saves `lock.deviceInfo` immediately after pairing; `Lock.js` and `ha.js` fall back to `store.getDeviceInfo()` when absent
- **Audio (sound) chip greyed out**: `Lock.js` — `getLockSound()` was incorrectly conditioned on `!isConnected()`, blocking the value during the `lockConnected` event; now uses an in-memory cache

---

## [1.2.38] — 2026-04-26

### 🐛 Fixed

- **PIN (passcode) crash** `Cannot read properties of undefined (reading 'length')` when adding or editing a PIN
  - `Passcode.vue`: use `||` instead of `??` for empty strings (`passCode`, `newPassCode`, `startDate`); block save if new PIN is empty
  - `api/index.js`: validate required parameters before calling the manager; apply default dates on update if absent
  - `manager.js`: defensive guard in `updatePasscode` before calling the SDK

---

## [1.2.37] — 2026-04-26

### 🐛 Fixed · 🔧 Reliability

- **`_processOperationLog`**: deduplication via lock flag + `finally` — concurrent executions prevented; `_onLockUpdated` no longer attempts to connect if already running
- **`manager`**: emit `lockBatteryUpdated` in addition to `lockUpdated` on battery change
- **`ha.js`**: subscribe to `lockUpdated` (instead of `lockBatteryUpdated` which was never emitted) — battery now correctly published via MQTT; `updateLockState` wrapped in `try/catch`
- **`store.js`**: atomic saves via temp file + `rename()` — protects against JSON corruption on power loss
- **`WsApi.js`**: centralised `_send()` with `try/catch` — protects against sends on a closed socket
- **`api/index.js`**: `getAudio` errors now forwarded to the WebSocket client

---

## [1.2.0] — 2026-04-22

### 🔧 Changed

- Migrate frontend from Vue 2 → Vue 3 + Vuetify 3
- Replace webpack / @vue/cli-service with Vite 5
- Replace `v-jsoneditor` with `json-editor-vue` (Vue 3 compatible)

---

## [0.4.11] — 2021-05-06

- Bump SDK in attempt at fixing connect limbo

## [0.4.0] — 2021-03-27

- Monitor advertisement packets to detect lock/unlock status updates (pin, fingerprint, card)
- More reliable device discovery
- View operation log
- Optimise communication with the lock
- Add lock unpair
- Fixes on settings save

## [0.3.2] — 2021-03-16

- Fix bugs related to aliases when adding a new card or fingerprint

## [0.3.1] — 2021-03-08

- Add aliases (friendly names) to cards and fingerprints

## [0.3.0] — 2021-01-22

- New layout separating settings and credentials
- Manage lock sound

## [0.2.31] — 2021-01-21

- Bump SDK — fix gateway disconnection issues

## [0.2.24] — 2021-01-20

- Bump SDK — fix switch feature and remote unlock error during pairing
- Stop scan after a new unpaired lock is found
- Option to debug gateway messages (`gateway_debug: true`)

## [0.2.21] — 2021-01-17

- Bump SDK — stability fixes

## [0.2.19] — 2021-01-16

- Auto-lock management

## [0.2.16] — 2021-01-16

- Basic config editing UI
- Option for communication debug (`debug_communication: true`)

## [0.2.12] — 2021-01-16

- Persist device state between HA restarts
- Option for MQTT debug (`debug_mqtt: true`)

## [0.2.11] — 2021-01-15

- Filter credentials type availability based on lock features
- Force noble in websocket mode to avoid missing BLE adapter
- Unstable connection fixes from SDK
- Status updates to all clients
- Reduce scan interval
- Option to ignore CRC errors (`ignore_crc: true`)

## [0.2.7] — 2021-01-12

- Add support for BLE Gateway (not TTLock G2 gateway)

## [0.1.1] — 2021-01-08

- Possible fix for discovering unpaired locks
- Debug found locks

## [0.1.0] — 2021-01-05

Initial release
