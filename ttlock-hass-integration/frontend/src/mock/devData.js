
import moment from "moment";

const ADDR_ENTRANCE = "AA:BB:CC:DD:EE:01";
const ADDR_GARAGE = "AA:BB:CC:DD:EE:02";

export const mockLocks = [
  {
    address: ADDR_ENTRANCE,
    name: "Porte d'entrée",
    paired: true,
    locked: 0,
    battery: 87,
    rssi: -62,
    hasAutoLock: true,
    autoLockTime: 10,
    hasAudio: true,
    audio: true,
  },
  {
    address: ADDR_GARAGE,
    name: "Garage",
    paired: true,
    locked: 1,
    battery: 18,
    rssi: -82,
    hasAutoLock: true,
    autoLockTime: 0,
    hasAudio: true,
    audio: false,
  },
  {
    address: "AA:BB:CC:DD:EE:03",
    name: "Serrure détectée",
    paired: false,
    locked: -1,
    battery: -1,
    rssi: -74,
  },
];

function ago(minutesAgo) {
  return moment().subtract(minutesAgo, "minutes").format("YYYYMMDDHHmmss");
}

function buildOperations(startRecord) {
  let n = startRecord;
  return [
    { operateDate: ago(1), recordNumber: n++, recordType: 30, recordTypeCategory: "LOCK", recordTypeName: "Porte fermée" },
    { operateDate: ago(1), recordNumber: n++, recordType: 31, recordTypeCategory: "UNLOCK", recordTypeName: "Porte ouverte" },
    { operateDate: ago(2), recordNumber: n++, recordType: 46, recordTypeCategory: "UNLOCK", recordTypeName: "Déverrouillage par le bouton de la serrure" },
    { operateDate: ago(5), recordNumber: n++, recordType: 1, recordTypeCategory: "UNLOCK", recordTypeName: "Déverrouillage via application" },
    { operateDate: ago(18), recordNumber: n++, recordType: 4, recordTypeCategory: "UNLOCK", recordTypeName: "Déverrouillage par code", passwordName: "Code Ménage", password: "1234" },
    { operateDate: ago(45), recordNumber: n++, recordType: 26, recordTypeCategory: "LOCK", recordTypeName: "Verrouillage via application" },
    { operateDate: ago(90), recordNumber: n++, recordType: 17, recordTypeCategory: "UNLOCK", recordTypeName: "Déverrouillage par badge", passwordName: "Badge Livreur" },
    { operateDate: ago(140), recordNumber: n++, recordType: 7, recordTypeCategory: "FAILED", recordTypeName: "Code incorrect", password: "0000" },
    { operateDate: ago(220), recordNumber: n++, recordType: 45, recordTypeCategory: "LOCK", recordTypeName: "Verrouillage automatique" },
    { operateDate: ago(360), recordNumber: n++, recordType: 44, recordTypeCategory: "ALARM", recordTypeName: "Alarme d'effraction" },
    { operateDate: ago(500), recordNumber: n++, recordType: 14, recordTypeCategory: "SYSTEM", recordTypeName: "Horloge synchronisée" },
    { operateDate: ago(640), recordNumber: n++, recordType: 20, recordTypeCategory: "UNLOCK", recordTypeName: "Déverrouillage par empreinte", passwordName: "Empreinte Papa" },
  ];
}

export const mockOperations = {
  [ADDR_ENTRANCE]: buildOperations(1000),
  [ADDR_GARAGE]: buildOperations(2000),
};

export function installMockData(store) {
  store.commit("setLocks", mockLocks);
  for (const address of Object.keys(mockOperations)) {
    store.commit("setOperations", { address, operations: mockOperations[address] });
  }
}
