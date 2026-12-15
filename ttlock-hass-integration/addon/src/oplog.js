/**
 * Incremental read of a TTLock operation log.
 *
 * No SDK dependency (it only calls methods of the `lock` it is given): the native BLE
 * binding does not load everywhere, and this logic must be testable with a fake lock.
 *
 * Why not `lock.getOperationLog(true, …)`: its "all" mode backfills, on every call, EVERY
 * sequence missing from the cache between 0 and maxRecordNumber. The persisted log is
 * capped (Store.MAX_OPLOG), so these gaps number in the thousands and never close (the
 * firmware log is circular). The read outran any budget, the lock disconnected, and the
 * SDK backfill loop (not guarded by isConnected()) kept running and collided with the next
 * session ("Command already in progress" -> macro_adminLogin fails -> no adminAuth),
 * locking the add-on in a permanent failure loop.
 *
 * Full backfill of old gaps is still available through the UI manual refresh
 * (manager.getOperationLog, 120 s budget).
 *
 * CIRCULAR log, why the probe anchors on the date and not the index: the firmware caps its
 * log (about 4998 on R6) then rewrites low indexes. A probe starting at
 * `max(recordNumber) + 1` asks for sequences past the end of the ring and never returns to
 * the written area: the add-on goes blind to new operations. The right anchor is the WRITE
 * HEAD (the record with the latest `operateDate`), and newness is judged on the date, the
 * only monotonic value of the log.
 */

import { latestOperation, isNewerOperation } from './mqttTopics.js';

/** Consecutive empty probes before deciding there is nothing left to read. */
export const PROBE_MAX_CONSECUTIVE_EMPTY = 5;

/** Overall probe budget: a TTLock BLE session is short. */
export const PROBE_BUDGET_MS = 20 * 1000;

/**
 * Firmware write head as seen in the cache: the record with the latest `operateDate`
 * (ties broken by recordNumber desc). Probe anchor and newness reference; unlike the
 * highest recordNumber, it stays right after the circular log wraps.
 * Uses the project's single sort order (mqttTopics.latestOperation), shared with
 * store._denseOperationLog and the frontend.
 * @param {any} lock
 * @returns {object|null} null if the cache is empty or missing
 */
export function newestRecord(lock) {
  if (!lock || !Array.isArray(lock.operationLog)) return null;
  return latestOperation(lock.operationLog);
}

/**
 * Probe the records ADDED since the last read, starting after the write head. The
 * firmware's 0xffff "new events" stream does not return them (see SDK TTLock.js): only a
 * sequential probe finds them.
 *
 * Same semantics as the SDK's internal probe, wrap-around included (past the end of the
 * log the firmware echoes an old record, counted as "empty" so the probe can stop), but
 * with bounds suited to the automatic path: 5 consecutive empty probes instead of 20,
 * plus an overall time budget.
 *
 * Two key differences with the SDK probe:
 *  - newness is judged on `operateDate`, not `recordNumber` (circular log);
 *  - the head moves with each find, so the probe follows the firmware's sequential
 *    writes even after they restarted at low indexes.
 *
 * Wrap: when the firmware answers with a sequence pointer that goes BACKWARDS (typically
 * the init record, nextSeq=2), it signals the end of the ring. It is followed once per
 * read, which finds the rewritten area without ever looping.
 *
 * Writes straight into `lock.operationLog` (SDK internal coupling, like `lock.adminAuth` /
 * `lock.newEvents` elsewhere), then emits `dataUpdated` once to trigger persistence via
 * TTLockClient -> manager._onUpdatedLockData.
 * @param {any} lock
 * @param {object|null} head write head known before the probe (see newestRecord)
 * @returns {Promise<number>} number of records added
 */
export async function probeAppendedOperations(lock, head) {
  if (typeof lock.probeOperationLog !== 'function' || !Array.isArray(lock.operationLog)) return 0;
  let cursor = head || { recordNumber: 0, operateDate: 0 };
  const deadline = Date.now() + PROBE_BUDGET_MS;
  let sequence = (cursor.recordNumber || 0) + 1;
  let consecutiveEmpty = 0;
  let wrapped = false;
  let added = 0;
  while (consecutiveEmpty < PROBE_MAX_CONSECUTIVE_EMPTY) {
    if (lock._oplogAbandoned || !lock.isConnected() || Date.now() >= deadline) break;
    let producedNewRecord = false;
    let nextSequence = null;
    try {
      const response = await lock.probeOperationLog(sequence);
      if (response === null) break;
      nextSequence = response.sequence;
      // A page can hold several records, newest first. Each one is compared with the head
      // from BEFORE the page, and the head only moves once the page is done; otherwise the
      // records after the newest would be rejected and lost.
      const pageStart = cursor;
      for (const entry of response.data || []) {
        if (entry && typeof entry.recordNumber === 'number' && isNewerOperation(entry, pageStart)) {
          lock.operationLog[entry.recordNumber] = entry;
          if (isNewerOperation(entry, cursor)) cursor = entry;
          producedNewRecord = true;
          added++;
        }
      }
    } catch (error) {
    }
    consecutiveEmpty = producedNewRecord ? 0 : consecutiveEmpty + 1;
    if (!producedNewRecord && !wrapped && typeof nextSequence === 'number'
      && nextSequence > 0 && nextSequence < sequence) {
      wrapped = true;
      sequence = nextSequence;
    } else {
      sequence++;
    }
  }
  if (added > 0 && typeof lock.emit === 'function') {
    lock.emit('dataUpdated', lock);
  }
  return added;
}

/**
 * Decide which operations of a read are really new, and where to move the dedup
 * thresholds. Pure function: it is the core of the circular-log fix and must be testable
 * without BLE or SDK.
 *
 * Two resyncs are possible, both flagged by `resynced`:
 *  - SEEDING: upgrade from a version that only stored recordNumber (`lastDate === 0` while
 *    a numeric threshold exists): adopt the head's date instead of treating the whole
 *    cache as new;
 *  - REALIGNMENT: the write head went BELOW the numeric threshold, i.e. the firmware log
 *    wrapped (or was reset): the numeric threshold follows the head, the date still decides.
 *
 * `resynced` lets the sensors catch up WITHOUT emitting events: replaying hours of
 * operations would fire HA automations after the fact.
 *
 * @param {Array} operations full cached log after the read
 * @param {object|null} head write head known BEFORE the probe (see newestRecord)
 * @param {{lastRecord?: number, lastDate?: number}} state persisted thresholds
 * @returns {{newOps: Array, lastRecord: number, lastDate: number, resynced: boolean}}
 *   `lastRecord`/`lastDate` are the thresholds to persist, new operations or not.
 */
export function selectNewOperations(operations, head, state = {}) {
  let threshold = state.lastRecord || 0;
  let lastDate = state.lastDate || 0;
  let resynced = false;
  if (head) {
    if (lastDate === 0 && threshold > 0) {
      lastDate = head.operateDate || 0;
      resynced = true;
    }
    if (head.recordNumber < threshold && (head.operateDate || 0) >= lastDate) {
      threshold = head.recordNumber;
      resynced = true;
    }
  }
  const newOps = (operations || []).filter((op) => {
    if (!op) return false;
    const date = op.operateDate || 0;
    if (date !== lastDate) return date > lastDate;
    return (op.recordNumber || 0) > threshold;
  });
  const newHead = latestOperation(newOps);
  return {
    newOps,
    lastRecord: newHead ? newHead.recordNumber : threshold,
    lastDate: newHead ? (newHead.operateDate || 0) : lastDate,
    resynced
  };
}

/**
 * 0xffff stream, then probe for added records.
 * @param {any} lock
 * @returns {Promise<{adminOk: boolean, operations: Array, head: object|null}>}
 *   `head` = write head BEFORE the probe; the manager needs it to tell what was just
 *   found from what it already knew.
 */
export async function readOperationLogIncremental(lock) {
  await lock.getOperationLog(false, false);
  const adminOk = lock.adminAuth === true;
  const head = newestRecord(lock);
  if (adminOk) {
    await probeAppendedOperations(lock, head);
  }
  const operations = Array.isArray(lock.operationLog) ? lock.operationLog.filter(Boolean) : [];
  return { adminOk, operations, head };
}
