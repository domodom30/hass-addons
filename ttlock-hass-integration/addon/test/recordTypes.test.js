import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// SDK factice reproduisant la classification (erronée) du SDK pour 42–48 : tous en ALARM.
// 31/32 sont des « UNLOCK » côté SDK, 30 un « LOCK ».
const sdkStub = `
  import { EventEmitter } from 'node:events';
  export class TTLockClient extends EventEmitter {}
  export const AudioManage = { UNKNOWN: -1, TURN_ON: 1, TURN_OFF: 0 };
  export const LockedStatus = { UNKNOWN: -1, LOCKED: 0, UNLOCKED: 1 };
  export const LogOperateCategory = {
    LOCK: [26, 30],
    UNLOCK: [1, 17, 31, 32],
    FAILED: [7],
    ALARM: [42, 43, 44, 45, 46, 47, 48],
    IC: [17],
    FINGERPRINT: []
  };
  export const LogOperateNames = [];
  LogOperateNames[46] = 'Door sensor anomaly';
  LogOperateNames[47] = 'Keyboard locked (too many wrong attempts)';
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

const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ttlock-rectypes-'));
const { default: store } = await import('../src/store.js');
store.setDataPath(dataDir);
after(async () => {
  await store.saveData();
  await fs.rm(dataDir, { recursive: true, force: true });
});

const { default: manager } = await import('../src/manager.js');
const { resolveCategory } = await import('../src/recordTypes.js');
const { getRecordTypeName } = await import('../src/logOperateNames.js');
const { latestUnlock, buildDoorSensorFaultPayload, buildOperationEventPayload } = await import('../src/mqttTopics.js');

test('resolveCategory : 45/46/47 corrigés, le reste vient du SDK', () => {
  assert.equal(resolveCategory(45, 'ALARM'), 'LOCK');
  assert.equal(resolveCategory(46, 'ALARM'), 'UNLOCK');
  assert.equal(resolveCategory(47, 'ALARM'), 'LOCK');
  assert.equal(resolveCategory(48, 'ALARM'), 'ALARM');
  assert.equal(resolveCategory(17, 'UNLOCK'), 'UNLOCK');
  assert.equal(resolveCategory(30, 'LOCK'), 'LOCK');
  assert.equal(resolveCategory(999, 'OTHER'), 'OTHER');
});

test('libellés : le bouton de la serrure n’est plus une « anomalie du capteur de porte »', () => {
  assert.match(getRecordTypeName(46, 'fr', []), /bouton de la serrure/);
  assert.doesNotMatch(getRecordTypeName(47, 'fr', []), /tentatives incorrectes/);
  assert.equal(getRecordTypeName(46, 'en', ['x']), 'Unlock by lock button');
  assert.equal(getRecordTypeName(1, 'en', ['', 'App unlock']), 'App unlock');
  assert.equal(getRecordTypeName(999, 'fr', []), null);
});

test('séquence réelle bouton → porte ouverte → porte fermée (46, 31, 30)', () => {
  store.setLanguage?.('fr');
  const ops = [
    { recordNumber: 2512, recordType: 46, operateDate: 20261209150518 },
    { recordNumber: 2513, recordType: 31, operateDate: 20261209150521 },
    { recordNumber: 2514, recordType: 30, operateDate: 20261209150524 }
  ].map((op) => manager._enrichOperation(op));

  assert.deepEqual(ops.map((o) => o.recordTypeCategory), ['UNLOCK', 'UNLOCK', 'LOCK']);
  assert.equal(buildOperationEventPayload(ops[0]).event_type, 'unlock');
  assert.equal(buildOperationEventPayload(ops[2]).event_type, 'lock');
});

test('séquence réelle bouton → reverrouillage sans ouverture de porte (46, 47)', () => {
  const [press, relock] = [
    { recordNumber: 2510, recordType: 46, operateDate: 20261209150125 },
    { recordNumber: 2511, recordType: 47, operateDate: 20261209150128 }
  ].map((op) => manager._enrichOperation(op));

  assert.equal(press.recordTypeCategory, 'UNLOCK');
  assert.equal(relock.recordTypeCategory, 'LOCK');
  assert.notEqual(buildOperationEventPayload(relock).event_type, 'alarm');
});

test('un appui bouton (46) devient le dernier accès, la porte ouverte (31) non', () => {
  const ops = [
    { recordNumber: 1, recordType: 17, operateDate: 20261208221423 },
    { recordNumber: 2, recordType: 46, operateDate: 20261209150518 },
    { recordNumber: 3, recordType: 31, operateDate: 20261209150521 }
  ].map((op) => manager._enrichOperation(op));

  assert.equal(latestUnlock(ops).recordNumber, 2);
});

test('door_sensor_fault ne compte plus les appuis bouton (46)', () => {
  const payload = buildDoorSensorFaultPayload([
    { recordType: 46, operateDate: 20261209150518, recordNumber: 2512 },
    { recordType: 46, operateDate: 20261209150125, recordNumber: 2510 }
  ]);
  assert.equal(payload.count, 0);
  assert.equal(payload.window_size, 2);
});
