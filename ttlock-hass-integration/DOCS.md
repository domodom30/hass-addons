# How to use

- Install addon (it will take a while to build the docker image, be patient)
- (optional) Install an MQTT broker addon (such as Mosquitto)
- (optional) Configure gateway options (see below)
- Open Web UI (from Supervisor -> TTLock or from the sidebar)
- Pair a lock (lock needs to be awake when starting the addon or running a BLE scan manually and during pairing, to keep the lock awake just touch the keyboard)
- If you installed the MQTT broker the device should now be visibile as a `lock`

## Known issues

- Low BLE signal (which seems to be the case in general) can lead to
- sometimes failing to pair the lock (make sure you can reset it to factory defaults)
- failure to read all credentials
- failure to discover paired locks at startup
- Unable to edit fingerprint validity inteval

## Gateway options

If your HA host does not have a Bluetooth adapter, you can use another computer/PI/ESP32 (in the near future) as a gateway. This is not related to the TTLock G2 gateway.  

Use the Configure tab to specify gateway options:

```yaml
gateway: "noble"
gateway_host: "192.168.1.10"
gateway_port: 8080
gateway_key: "00112233445566778899aabbccddeeff"
gateway_user: "admin"
gateway_pass: "admin"
```

Please see [ttlock-sdk-js Gateway option](https://github.com/domodom30/ttlock-sdk-js#gateway-option) for running an example gateway server. I am currently working on porting this server to run on ESP32 devices.  

## Other options

Sometimes the lock just does not want to send the right CRC even tho the packet contains the proper data. `ignore_crc` (enabled by default) makes the addon accept responses with a bad CRC on the first try.  

With `ignore_crc: false`, a command whose response has a bad CRC is retried up to 3 times. The response is still accepted if every attempt returns the same CRC (firmwares that always send a wrong one), and the command fails only when they differ (actual transmission corruption). This filters corrupted frames, but costs up to 3 round trips per command on such firmwares, so lock/unlock gets slower. Lock communication is AES-encrypted either way: this option is about reliability, not authentication.  

```yaml
ignore_crc: true // ignore bad CRC in responses from lock
debug_communication: true // log BLE communication messages to and from the lock
debug_mqtt: true // log MQTT messages sent and received
gateway_debug: true // log websocket messages to and from the gateway
lock_offline_timeout: 15 // minutes without BLE contact before a lock's MQTT entities are marked unavailable (default 15)
max_oplog: 300 // maximum number of operation-log entries kept in the persisted journal (default 300)
oplog_cooldown: 60 // seconds between two automatic operation-log reads (default 60)
status_check_cooldown: 10 // seconds between two quick locked/unlocked state checks when the state is uncertain (default 10)
```

Lowering `oplog_cooldown` makes new operations (who unlocked, what type of event) reach
Home Assistant faster, at the cost of one extra BLE connection per lock per cycle — which
the lock's battery pays for.

`status_check_cooldown` is a separate, lighter check: when the lock's advertisement can no
longer vouch for the locked/unlocked state (e.g. after a door-sensor-triggered auto-lock,
where the advertising bit that reliably signals "unlocked" simply clears without confirming
a real re-lock), the addon opens a short BLE connection to confirm the actual state. This is
what keeps the `lock` entity's locked/unlocked state accurate within a few seconds even when
`oplog_cooldown` is still high. When the lock also advertises new events, the operation log
is read on that same connection, so the operation detail (who/what triggered it) arrives
with the re-lock instead of waiting for `oplog_cooldown` to expire — without an extra BLE
connection.

This check runs off every raw BLE advertisement, so `status_check_cooldown` is the single
knob that sets how fast a re-lock reaches Home Assistant. Lower it for a snappier `locked`
transition, raise it to spare the lock's battery — each check costs one short BLE connection.
