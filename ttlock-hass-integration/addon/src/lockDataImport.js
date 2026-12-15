/**
 * Validation of the lockData import from the web UI.
 *
 * The import replaces ALL of lockData.json, which holds the lock keys (aesKey, adminPs,
 * unlockKey). Unchecked, a valid but unexpected JSON (`{}`, an entry without address, a
 * duplicate) could wipe or corrupt them, and they cannot be recovered without re-pairing.
 *
 * Removing a lock through the import stays allowed (it is the only way to forget an
 * unreachable lock that "Unpair" cannot reset over BLE); removed locks are returned so
 * they can be logged.
 *
 * Dependency-free so it can be tested without node_modules. Error messages never quote
 * entry contents: they reach the UI and the logs.
 */

const MAC_RE = /^[0-9A-F]{2}(?::[0-9A-F]{2}){5}$/i;

/**
 * Entry with complete credentials (paired, usable lock). Also used by store.setLockData.
 * @param {any} entry
 * @returns {boolean}
 */
export function isPairedEntry(entry) {
  const pd = entry && entry.privateData;
  return !!(pd && pd.aesKey && pd.admin && pd.admin.adminPs && pd.admin.unlockKey);
}

/**
 * @param {any} data parsed JSON of the import
 * @param {any[]} [current] current lockData (store.getLockData())
 * @returns {{ok: true, removed: string[]} | {ok: false, error: string}}
 *   removed: addresses of paired locks missing from the import
 */
export function validateLockDataImport(data, current = []) {
  if (!Array.isArray(data)) {
    return { ok: false, error: 'expected a JSON array of locks' };
  }
  const known = new Map();
  for (const entry of current) {
    if (entry && typeof entry.address === 'string') known.set(entry.address, entry);
  }
  const seen = new Set();
  for (const [index, entry] of data.entries()) {
    const label = `entry ${index + 1}`;
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      return { ok: false, error: `${label} is not an object` };
    }
    if (typeof entry.address !== 'string' || !MAC_RE.test(entry.address)) {
      return { ok: false, error: `${label} has an invalid or missing address` };
    }
    const key = entry.address.toUpperCase();
    if (seen.has(key)) {
      return { ok: false, error: `duplicate address ${entry.address}` };
    }
    seen.add(key);
    if (!known.has(entry.address) && !isPairedEntry(entry)) {
      return {
        ok: false,
        error: `${entry.address}: missing lock credentials (privateData.aesKey, privateData.admin.adminPs, privateData.admin.unlockKey)`
      };
    }
  }
  const removed = [];
  for (const [address, entry] of known) {
    if (!seen.has(address.toUpperCase()) && isPairedEntry(entry)) removed.push(address);
  }
  return { ok: true, removed };
}
