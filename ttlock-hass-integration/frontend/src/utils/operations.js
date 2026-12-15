import moment from "moment"

const META = {
  LOCK:   { kind: "lock",   icon: "mdi-lock",                color: "success", tagKey: "operations.typeLock" },
  UNLOCK: { kind: "unlock", icon: "mdi-lock-open-variant",   color: "warning", tagKey: "operations.typeUnlock" },
  ALARM:  { kind: "alarm",  icon: "mdi-bell-alert",          color: "error",   tagKey: "operations.typeAlarm" },
  FAILED: { kind: "failed", icon: "mdi-alert-circle",        color: "error",   tagKey: "operations.typeFailed" },
}
const OTHER = { kind: "other", icon: "mdi-information-outline", color: "secondary", tagKey: "operations.typeOther" }

/**
 * Unlock record types that tell how the door was opened (SDK `LogOperate`, plus 46 from
 * recordTypes.js). Shown in the theme's primary color with one icon per method, so an
 * access stands out from the door-sensor events around it.
 */
const ACCESS_ICONS = {
  1: "mdi-cellphone-key",                  // app / Bluetooth
  28: "mdi-router-wireless",               // gateway
  4: "mdi-dialpad",                        // passcode
  10: "mdi-dialpad",                       // passcode with delete function
  17: "mdi-card-account-details-outline",  // IC card
  19: "mdi-watch-variant",                 // bracelet
  20: "mdi-fingerprint",                   // fingerprint
  27: "mdi-key-variant",                   // mechanical key
  37: "mdi-remote",                        // remote control
  55: "mdi-remote",                        // wireless key fob
  46: "mdi-gesture-tap-button",            // lock button
}

/** Door-sensor and automatic events: the door state, not an access. */
const DOOR_META = {
  31: { kind: "door", icon: "mdi-door-open",   color: "warning", tagKey: "operations.typeUnlock" }, // door opened
  32: { kind: "door", icon: "mdi-exit-run",    color: "warning", tagKey: "operations.typeUnlock" }, // exit recorded
  30: { kind: "door", icon: "mdi-door-closed", color: "success", tagKey: "operations.typeLock" },   // door closed
  45: { kind: "lock", icon: "mdi-timer-lock",  color: "success", tagKey: "operations.typeLock" },   // auto lock
}

/**
 * @param {string} category recordTypeCategory sent by the add-on
 * @param {number} [recordType] refines icon and color for access methods and door events
 * @returns {{kind: string, icon: string, color: string, tagKey: string}}
 */
export function operationMeta(category, recordType) {
  const base = META[category] ?? OTHER
  if (category === "UNLOCK" && ACCESS_ICONS[recordType]) {
    return { ...base, kind: "access", icon: ACCESS_ICONS[recordType], color: "primary" }
  }
  if ((category === "UNLOCK" || category === "LOCK") && DOOR_META[recordType]) {
    return DOOR_META[recordType]
  }
  return base
}

/**
 * Operation date (operateDate as YYYYMMDDHHmmss, lock local time).
 * @param {{operateDate?: string|number}} op
 * @returns {import("moment").Moment}
 */
export function operationMoment(op) {
  return moment(op.operateDate, "YYYYMMDDHHmmss")
}
