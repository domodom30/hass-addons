import { test } from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import store, { cleanBleString } from '../src/store.js';

test('_denseOperationLog: retire les null/trous, trie récent→ancien, borne à 300', () => {
  const oplog = [];
  oplog[1] = { recordNumber: 1, operateDate: 20260101120000 };
  oplog[2] = { recordNumber: 2, operateDate: 20260101130000 };
  oplog[50] = { recordNumber: 50, operateDate: 20260102080000 };

  const dense = store._denseOperationLog(oplog);
  assert.equal(dense.length, 3);
  assert.equal(dense.some((op) => op == null), false, 'aucun null dans le résultat');
  assert.deepEqual(dense.map((op) => op.recordNumber), [50, 2, 1]);
});

test('_denseOperationLog: départage les operateDate égaux par recordNumber desc', () => {
  const oplog = [];
  oplog[5] = { recordNumber: 5, operateDate: 20260101120000 };
  oplog[6] = { recordNumber: 6, operateDate: 20260101120000 };
  const dense = store._denseOperationLog(oplog);
  assert.deepEqual(dense.map((op) => op.recordNumber), [6, 5]);
});

test('_denseOperationLog: borne aux 300 opérations les plus récentes', () => {
  const oplog = [];
  for (let i = 1; i <= 500; i++) {
    oplog[i] = { recordNumber: i, operateDate: 20260101000000 + i };
  }
  const dense = store._denseOperationLog(oplog);
  assert.equal(dense.length, 300);
  assert.equal(dense[0].recordNumber, 500);
  assert.equal(dense[299].recordNumber, 201);
});

test('_reindexOperationLog: reconstruit un tableau creux indexé par recordNumber', () => {
  const entry = {
    address: 'AA:BB',
    operationLog: [
      { recordNumber: 50, operateDate: 3 },
      { recordNumber: 2, operateDate: 2 },
      { recordNumber: 1, operateDate: 1 }
    ]
  };
  const out = store._reindexOperationLog(entry);
  assert.equal(out.operationLog[1].recordNumber, 1);
  assert.equal(out.operationLog[2].recordNumber, 2);
  assert.equal(out.operationLog[50].recordNumber, 50);
  assert.equal(out.operationLog[3], undefined);
  assert.equal(out.operationLog.length, 51);
  assert.equal(entry.operationLog.length, 3);
});

test('_reindexOperationLog: ignore les op sans recordNumber numérique', () => {
  const entry = {
    operationLog: [
      { recordNumber: 4, operateDate: 1 },
      { operateDate: 2 },
      { recordNumber: '7', operateDate: 3 },
      null
    ]
  };
  const out = store._reindexOperationLog(entry);
  assert.equal(out.operationLog.filter(Boolean).length, 1);
  assert.equal(out.operationLog[4].operateDate, 1);
});

test('_reindexOperationLog: entrée sans operationLog renvoyée telle quelle', () => {
  const noLog = { address: 'AA:BB' };
  assert.equal(store._reindexOperationLog(noLog), noLog);
  assert.equal(store._reindexOperationLog(null), null);
  const notArray = { operationLog: 'nope' };
  assert.equal(store._reindexOperationLog(notArray), notArray);
});

test('seuils de déduplication: recordNumber et operateDate persistés séparément', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ttlock-store-'));
  const address = 'E4:5B:E2:5F:9C:B8';
  try {
    store.setDataPath(dir);
    await store.loadData();

    assert.equal(store.getLastProcessedRecord(address), 0, 'valeur par défaut');
    assert.equal(store.getLastProcessedDate(address), 0, 'valeur par défaut');

    store.setLastProcessedRecord(address, 4997);
    store.setLastProcessedDate(address, 20260810090716);
    assert.equal(store.getLastProcessedRecord(address), 4997);
    assert.equal(store.getLastProcessedDate(address), 20260810090716);

    store.setLastProcessedRecord(address, 371);
    store.setLastProcessedDate(address, 20260810150408);
    assert.equal(store.getLastProcessedRecord(address), 371);
    assert.equal(store.getLastProcessedDate(address), 20260810150408);

    store.setLastProcessedDate(address, 'nope');
    assert.equal(store.getLastProcessedDate(address), 20260810150408);

    await store.saveData();
    const saved = JSON.parse(await fs.readFile(path.join(dir, 'deviceInfoData.json'), 'utf8'));
    assert.equal(saved[address].lastProcessedRecord, 371);
    assert.equal(saved[address].lastProcessedDate, 20260810150408);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('lastPublishedEvent: seuil du rattrapage des événements transitoires MQTT', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ttlock-store-'));
  const address = 'E4:5B:E2:5F:9C:B8';
  try {
    store.setDataPath(dir);
    await store.loadData();

    assert.equal(store.getLastPublishedEvent(address), null, 'rien publié pour l’instant');

    store.setLastPublishedEvent(address, { recordNumber: 42, operateDate: 20260810090716 });
    assert.deepEqual(store.getLastPublishedEvent(address), { recordNumber: 42, operateDate: 20260810090716 });

    store.setLastPublishedEvent(address, { recordNumber: 'nope', operateDate: 20260810090716 });
    assert.deepEqual(store.getLastPublishedEvent(address), { recordNumber: 42, operateDate: 20260810090716 });

    store.setLastPublishedRecord(address, 'op', 42);
    store.setLastProcessedRecord(address, 42);
    store.clearPublishedRecords(address);
    assert.equal(store.getLastPublishedRecord(address, 'op'), undefined, 'lastPublished.op effacé');
    assert.equal(store.getLastPublishedEvent(address), null, 'lastPublishedEvent aussi effacé au désappairage');
    assert.equal(store.getLastProcessedRecord(address), 42, 'lastProcessedRecord non affecté par clearPublishedRecords');

    await store.saveData();
    const saved = JSON.parse(await fs.readFile(path.join(dir, 'deviceInfoData.json'), 'utf8'));
    assert.equal(saved[address].lastPublishedEvent, undefined);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('intégration disque: round-trip creux-avec-null → dense (save) → creux (load) sans null', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ttlock-store-'));
  try {
    const legacy = [
      {
        address: 'E1:58:1B:3A:60:5E',
        privateData: { aesKey: 'deadbeef', admin: { adminPs: 1, unlockKey: 2 } },
        operationLog: (() => {
          const a = [];
          a[1] = { recordNumber: 1, operateDate: 20260101120000 };
          a[2] = { recordNumber: 2, operateDate: 20260101130000 };
          a[50] = { recordNumber: 50, operateDate: 20260102080000 };
          return a;
        })()
      }
    ];
    await fs.writeFile(path.join(dir, 'lockData.json'), JSON.stringify(legacy));
    const rawLegacy = await fs.readFile(path.join(dir, 'lockData.json'), 'utf8');
    assert.equal(rawLegacy.includes('null'), true, 'le fichier hérité contient bien des null');

    store.setDataPath(dir);
    await store.loadData();

    const mem = store.getLockData()[0].operationLog;
    assert.equal(mem[1].recordNumber, 1);
    assert.equal(mem[2].recordNumber, 2);
    assert.equal(mem[50].recordNumber, 50);

    await store.saveData();

    const rawSaved = await fs.readFile(path.join(dir, 'lockData.json'), 'utf8');
    const saved = JSON.parse(rawSaved);
    const savedOplog = saved[0].operationLog;
    assert.equal(savedOplog.some((op) => op === null), false, 'aucun null persisté');
    assert.equal(savedOplog.length, 3);
    assert.deepEqual(savedOplog.map((op) => op.recordNumber), [50, 2, 1]);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('cleanBleString: retire le padding NUL des chaînes GATT', () => {
  assert.equal(cleanBleString('R6_b89c5f' + '\u0000'.repeat(22)), 'R6_b89c5f');
  assert.equal(cleanBleString('R6_b89c5f'), 'R6_b89c5f');
  assert.equal(cleanBleString('\u0000\u0000'), undefined);
  assert.equal(cleanBleString(undefined), undefined);
  assert.equal(cleanBleString(42), 42);
});

test('getLockDataForExport: operationLog dense sans null, deviceCache sans NUL', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ttlock-store-'));
  try {
    const oplog = [];
    oplog[3] = { recordNumber: 3, operateDate: 20260101120000 };
    oplog[40] = { recordNumber: 40, operateDate: 20260102120000 };
    const padded = 'R6_b89c5f' + '\u0000'.repeat(22);
    const legacy = [{
      address: 'E4:5B:E2:5F:9C:B8',
      privateData: { aesKey: 'deadbeef', admin: { adminPs: 1, unlockKey: 2 } },
      deviceCache: { name: padded, modelNum: 'R6' },
      operationLog: oplog
    }];
    await fs.writeFile(path.join(dir, 'lockData.json'), JSON.stringify(legacy));

    store.setDataPath(dir);
    await store.loadData();
    assert.equal(store.getLockData()[0].deviceCache.name, 'R6_b89c5f');

    const exported = JSON.stringify(store.getLockDataForExport());
    assert.equal(exported.includes('null'), false, 'aucun null dans la vue éditeur');
    assert.equal(exported.includes('\\u0000'), false, 'aucun NUL dans la vue éditeur');
    assert.deepEqual(JSON.parse(exported)[0].operationLog.map((op) => op.recordNumber), [40, 3]);

    store.setLockData([{ ...legacy[0], deviceCache: { name: padded } }]);
    await store.saveData();
    const saved = await fs.readFile(path.join(dir, 'lockData.json'), 'utf8');
    assert.equal(saved.includes('\\u0000'), false);
    assert.equal(JSON.parse(saved)[0].deviceCache.name, 'R6_b89c5f');
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('setLockName/getLockName: nom BLE sans padding NUL', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ttlock-store-'));
  try {
    store.setDataPath(dir);
    const address = 'AA:BB:CC:DD:EE:01';
    store.setLockName(address, 'R6_b89c5f\u0000\u0000\u0000');
    await store.saveData();
    assert.equal(store.getLockName(address), 'R6_b89c5f');
    store.deviceInfoData[address].name = 'R6_b89c5f\u0000';
    assert.equal(store.getLockName(address), 'R6_b89c5f');
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});
