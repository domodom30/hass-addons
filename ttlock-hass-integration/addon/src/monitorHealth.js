/**
 * Detects a BLE monitor that is dead but reports itself alive.
 *
 * Scan recovery relies on the scanner's own state (`TTLockClient.isMonitoring()`, the
 * `startMonitor()` guard, the manager's `_ensureMonitoring()`). If a transport dies
 * silently, that state lies consistently: the radio no longer listens, the add-on thinks
 * it does, and the availability watchdog ends up marking every lock `offline`.
 *
 * Only received advertisements cannot lie. A TTLock advertises every few seconds, so a
 * long silence while "monitoring" means the state is stale, whatever the cause.
 *
 * Pure function, no SDK dependency: `manager.js` cannot be imported in tests because of
 * the native noble binding (same split as `oplog.js`).
 */

/**
 * Silence tolerated before deciding the state lies. 90 s rather than 3 min: locks
 * advertise every few seconds, and HA received no state change during those 3 minutes.
 */
export const MONITOR_SILENCE_MS = 90 * 1000;

/**
 * Minimum delay between two forced recoveries: when locks are really out of range the
 * silence is legitimate and lasts forever.
 *
 * 90 s rather than 5 min: the cooldown also applied when a recovery fixed nothing, which
 * froze lock state 5 more minutes (seen in production as 15+ min gaps that only an add-on
 * restart ended). Failed recoveries are now escalated (_verifyMonitorRecovery in
 * manager.js); this delay only spaces attempts.
 */
export const MONITOR_RECOVERY_COOLDOWN_MS = 90 * 1000;

/**
 * @param {object} params
 * @param {boolean} params.monitoring state reported by the SDK (`client.isMonitoring()`)
 * @param {Iterable<number>} params.lastSeen last BLE contact time per lock
 * @param {number} params.now
 * @param {number} [params.lastRecoveryAt] time of the last forced recovery
 * @param {number} [params.silenceMs]
 * @param {number} [params.cooldownMs]
 * @returns {boolean} true if the monitor needs a forced stop/start cycle
 */
export function shouldForceMonitorRecovery({
  monitoring,
  lastSeen,
  now,
  lastRecoveryAt = 0,
  silenceMs = MONITOR_SILENCE_MS,
  cooldownMs = MONITOR_RECOVERY_COOLDOWN_MS
}) {
  if (!monitoring) return false;
  if (lastRecoveryAt && now - lastRecoveryAt < cooldownMs) return false;
  let sawTimestamp = false;
  let mostRecent = 0;
  for (const timestamp of lastSeen) {
    if (typeof timestamp !== 'number') continue;
    sawTimestamp = true;
    if (timestamp > mostRecent) mostRecent = timestamp;
  }
  if (!sawTimestamp) return false;
  return now - mostRecent > silenceMs;
}
