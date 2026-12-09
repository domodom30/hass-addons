import { test, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { EventEmitter } from 'node:events';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const sdkStub = `
  import { EventEmitter } from 'node:events';
  export class TTLockClient extends EventEmitter {}
  export const AudioManage = { UNKNOWN: -1, TURN_ON: 1, TURN_OFF: 0 };
  export const LockedStatus = { UNKNOWN: -1, LOCKED: 0, UNLOCKED: 1 };
  export const LogOperateCategory = { LOCK: [], UNLOCK: [], FAILED: [], ALARM: [], IC: [], FINGERPRINT: [] };
  export const LogOperateNames = {};
`;
const loader = `
  export async function resolve(specifier, context, next) {
    if (specifier === '@domodom30/ttlock-sdk-js') {
      return { url: 'data:text/javascript,' + encodeURIComponent(${JSON.stringify(sdkStub)}), shortCircuit: true };
    }
    return next(specifier, context);
  }
`;
register('data:text/javascript,' + encodeURIComponent(loader));

const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ttlock-lockcmd-'));
const { default: store } = await import('../src/store.js');
store.setDataPath(dataDir);
after(async () => {
  await store.saveData();
  await fs.rm(dataDir, { recursive: true, force: true });
});

const { default: manager } = await import('../src/manager.js');

const LOCKED = 0;
const UNLOCKED = 1;

/**
 * Serrure factice : connect() instantané, lock()/unlock() asynchrones qui journalisent
 * l'ordre réel d'exécution — c'est l'ordre physique qui compte pour une porte.
 */
function makeLock(address, { failFirst = 0, actuationMs = 20 } = {}) {
  const lock = new EventEmitter();
  const executed = [];
  let failures = failFirst;
  let connected = false;
  Object.assign(lock, {
    connecting: false,
    lockedStatus: LOCKED,
    statusUnverified: false,
    autoLockTime: 0,
    adminAuth: false,
    connectCalls: [],
    getAddress: () => address,
    isConnected: () => connected,
    async connect(skipDataRead) {
      lock.connectCalls.push(skipDataRead);
      connected = true;
      return true;
    },
    async disconnect() {
      connected = false;
    },
    async macro_adminLogin() {
      lock.adminAuth = true;
      return true;
    },
    async lock() {
      await new Promise((r) => setTimeout(r, actuationMs));
      if (failures-- > 0) return false;
      executed.push('LOCK');
      lock.lockedStatus = LOCKED;
      return true;
    },
    async unlock() {
      await new Promise((r) => setTimeout(r, actuationMs));
      if (failures-- > 0) return false;
      executed.push('UNLOCK');
      lock.lockedStatus = UNLOCKED;
      return true;
    }
  });
  return { lock, executed };
}

beforeEach(() => {
  manager.client = { startMonitor() {}, isMonitoring: () => false };
  manager.gateway = 'none';
  manager.scanning = false;
  manager.pairedLocks.clear();
  manager._desiredState.clear();
  manager.removeAllListeners();
});

test('lock/unlock se connecte sans lecture de données ni login admin', async () => {
  const { lock, executed } = makeLock('AA:00:00:00:00:01');
  manager.pairedLocks.set(lock.getAddress(), lock);

  assert.equal(await manager.unlockLock(lock.getAddress()), true);

  assert.deepEqual(executed, ['UNLOCK']);
  assert.deepEqual(lock.connectCalls, [true]);
  assert.equal(lock.adminAuth, false);
  assert.equal(manager.isLockBusy(lock.getAddress()), false);
});

test('la dernière intention gagne : UNLOCK → LOCK → UNLOCK finit déverrouillé', async () => {
  const { lock, executed } = makeLock('AA:00:00:00:00:02');
  const address = lock.getAddress();
  manager.pairedLocks.set(address, lock);

  const first = manager.unlockLock(address);
  const second = manager.lockLock(address);
  const third = manager.unlockLock(address);
  const results = await Promise.all([first, second, third]);

  assert.equal(executed.at(-1), 'UNLOCK');
  assert.equal(lock.lockedStatus, UNLOCKED);
  assert.deepEqual(executed, ['UNLOCK']);
  assert.deepEqual(results, [true, false, true]);
});

test('une relance ne repasse pas derrière une commande opposée', async () => {
  const { lock, executed } = makeLock('AA:00:00:00:00:03', { failFirst: 1 });
  const address = lock.getAddress();
  manager.pairedLocks.set(address, lock);

  const unlock = manager.unlockLock(address);
  await new Promise((r) => setTimeout(r, 5));
  const relock = manager.lockLock(address);
  await Promise.all([unlock, relock]);

  assert.deepEqual(executed, ['LOCK']);
  assert.equal(lock.lockedStatus, LOCKED);
});

test('les tentatives gardent la radio : une tâche de fond ne s’intercale pas', async () => {
  const { lock, executed } = makeLock('AA:00:00:00:00:04', { failFirst: 1 });
  const address = lock.getAddress();
  manager.pairedLocks.set(address, lock);
  const order = [];

  const unlock = manager.unlockLock(address).then(() => order.push('unlock-done'));
  await new Promise((r) => setTimeout(r, 5));
  const background = manager._acquireMutex(address).then((release) => {
    order.push('background');
    release();
  });
  await Promise.all([unlock, background]);

  assert.deepEqual(executed, ['UNLOCK']);
  assert.deepEqual(order, ['unlock-done', 'background']);
});

test('vérification d’état : un connect raté arme quand même le cooldown (pas de tempête)', async () => {
  const { lock } = makeLock('AA:00:00:00:00:05');
  manager.pairedLocks.set(lock.getAddress(), lock);
  lock.statusUnverified = true;
  lock.connect = async (skipDataRead) => {
    lock.connectCalls.push(skipDataRead);
    return false;
  };

  await manager._handleStatusUnverified(lock);
  await manager._handleStatusUnverified(lock);

  assert.equal(lock.connectCalls.length, 1);
  assert.equal(lock._statusCheckFailCount, 1);
});

/**
 * Serrure en attente de vérification d'état (bit isUnlock retombé) avec un journal factice.
 * `newOps` sont ajoutées au journal à la lecture.
 */
function makeStatusCheckLock(address, { newEvents = true, newOps = [] } = {}) {
  const { lock } = makeLock(address);
  const calls = [];
  lock.statusUnverified = true;
  lock.newEvents = newEvents;
  lock.hasNewEvents = () => lock.newEvents;
  lock.operationLog = [];
  lock.getLockStatus = async () => {
    calls.push('status');
    lock.statusUnverified = false;
    return LOCKED;
  };
  lock.getOperationLog = async () => {
    calls.push('oplog');
    lock.adminAuth = true;
    for (const op of newOps) lock.operationLog[op.recordNumber] = op;
    return lock.operationLog;
  };
  return { lock, calls };
}

test('vérification d’état : le journal est lu sur la même connexion malgré oplog_cooldown', async () => {
  const { lock, calls } = makeStatusCheckLock('AA:00:00:00:00:21', {
    newOps: [{ recordNumber: 9001, recordType: 17, operateDate: 20991231235900 }]
  });
  manager.pairedLocks.set(lock.getAddress(), lock);
  lock._lastOperationLogFetch = Date.now();
  const emitted = [];
  manager.on('lockOperation', (l, op) => emitted.push(`op:${op.recordNumber}`));
  manager.on('lockStateUpdated', () => emitted.push('state'));

  await manager._handleStatusUnverified(lock);

  assert.equal(lock.connectCalls.length, 1);
  assert.deepEqual(calls, ['status', 'oplog']);
  assert.deepEqual(emitted, ['op:9001', 'state']);
  assert.equal(lock.newEvents, false);
  assert.equal(lock.statusUnverified, false);
  assert.equal(lock.isConnected(), false);
});

test('vérification d’état : sans nouvel événement signalé, seul l’état est lu', async () => {
  const { lock, calls } = makeStatusCheckLock('AA:00:00:00:00:22', { newEvents: false });
  manager.pairedLocks.set(lock.getAddress(), lock);

  await manager._handleStatusUnverified(lock);

  assert.deepEqual(calls, ['status']);
});

test('vérification d’état : la fenêtre de back-off newEvents est respectée', async () => {
  const { lock, calls } = makeStatusCheckLock('AA:00:00:00:00:23');
  manager.pairedLocks.set(lock.getAddress(), lock);
  lock._newEventsCooldownUntil = Date.now() + 60 * 1000;

  await manager._handleStatusUnverified(lock);

  assert.deepEqual(calls, ['status']);
  assert.equal(lock.newEvents, true);
});

test('vérification d’état : un journal illisible n’empêche pas la confirmation de l’état', async () => {
  const { lock, calls } = makeStatusCheckLock('AA:00:00:00:00:24');
  manager.pairedLocks.set(lock.getAddress(), lock);
  let statusCalls = 0;
  lock.getLockStatus = async () => {
    calls.push('status');
    if (++statusCalls === 1) throw new Error('Failed search status response');
    lock.statusUnverified = false;
    return LOCKED;
  };
  lock.getOperationLog = async () => {
    calls.push('oplog');
    throw new Error('BLE read failed');
  };
  const states = [];
  manager.on('lockStateUpdated', () => states.push('state'));

  await manager._handleStatusUnverified(lock);

  assert.deepEqual(calls, ['status', 'oplog', 'status']);
  assert.deepEqual(states, ['state']);
  assert.equal(lock.statusUnverified, false);
  assert.equal(lock._newEventsFailCount, 1);
  clearTimeout(lock._newEventsResetTimer);
});

test('lecture du journal : l’état live est lu avant le journal, pendant que la session vit', async () => {
  const { lock } = makeLock('AA:00:00:00:00:06');
  manager.pairedLocks.set(lock.getAddress(), lock);
  await lock.connect(true);
  const calls = [];
  lock.operationLog = [];
  lock.getLockStatus = async () => {
    calls.push('status');
    if (!lock.isConnected()) throw new Error('Lock is not connected');
    return UNLOCKED;
  };
  lock.getOperationLog = async () => {
    calls.push('oplog');
    lock.adminAuth = true;
    await lock.disconnect();
  };
  const emitted = [];
  manager.on('lockUnlock', () => emitted.push('lockUnlock'));
  manager.on('lockLock', () => emitted.push('lockLock'));
  manager.on('operationLogUpdated', () => emitted.push('operationLogUpdated'));

  assert.equal(await manager._processOperationLog(lock), true);

  assert.deepEqual(calls, ['status', 'oplog']);
  assert.deepEqual(emitted, ['lockUnlock']);
});

test('lecture du journal : une nouvelle opération est signalée à l’UI (operationLogUpdated)', async () => {
  const { lock } = makeLock('AA:00:00:00:00:16');
  manager.pairedLocks.set(lock.getAddress(), lock);
  await lock.connect(true);
  lock.operationLog = [];
  lock.getLockStatus = async () => LOCKED;
  lock.getOperationLog = async () => {
    lock.adminAuth = true;
    lock.operationLog[1] = { recordNumber: 1, recordType: 47, operateDate: 20261007194700 };
    return lock.operationLog;
  };
  const updated = [];
  manager.on('operationLogUpdated', (l) => updated.push(l.getAddress()));

  assert.equal(await manager._processOperationLog(lock), true);

  assert.deepEqual(updated, ['AA:00:00:00:00:16']);
});

test('une commande en file derrière une opération longue tente bien sa connexion', async () => {
  const { lock, executed } = makeLock('AA:00:00:00:00:07');
  const address = lock.getAddress();
  manager.pairedLocks.set(address, lock);

  const releaseOther = await manager._acquireMutex('AA:00:00:00:00:FF');
  const realNow = Date.now;
  let offset = 0;
  Date.now = () => realNow() + offset;
  try {
    const unlock = manager.unlockLock(address);
    await new Promise((r) => setTimeout(r, 5));
    offset = 60 * 1000;
    releaseOther();
    assert.equal(await unlock, true);
  } finally {
    Date.now = realNow;
  }

  assert.deepEqual(executed, ['UNLOCK']);
  assert.equal(lock.connectCalls.length, 1);
});

test('un rafraîchissement manuel du journal est interrompu par une commande utilisateur', async () => {
  const { lock, executed } = makeLock('AA:00:00:00:00:08');
  const address = lock.getAddress();
  manager.pairedLocks.set(address, lock);
  let fetchStopped = false;
  lock.getOperationLog = async () => {
    while (lock.isConnected()) await new Promise((r) => setTimeout(r, 10));
    fetchStopped = true;
    return [];
  };

  const refresh = manager.getOperationLog(address, true);
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(lock._manualOplogRunning, true);

  let timer;
  const outcome = await Promise.race([
    manager.unlockLock(address),
    new Promise((r) => (timer = setTimeout(() => r('timeout'), 2000)))
  ]);
  clearTimeout(timer);
  if (outcome === 'timeout') await lock.disconnect();
  assert.equal(outcome, true, 'la commande n’attend pas la fin de la lecture complète');
  assert.equal(fetchStopped, true);
  assert.deepEqual(await refresh, []);
  assert.equal(lock._manualOplogRunning, false);
  assert.deepEqual(executed, ['UNLOCK']);
});
