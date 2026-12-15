/**
 * Fixes to the SDK record type (recordType) table.
 *
 * The SDK (`LogOperate*`) describes 42-48 as alarms (tamper, low battery, door not
 * locked, door open, sensor fault, keypad locked, reset button). TTLock's reference table
 * ("Description of record type of the original records read by APP SDK from lock") says:
 *   42/43 mail received · 44 tamper · 45 auto lock · 46 unlock by button ·
 *   47 lock by button · 48 system locked · 64 door not closed alarm.
 * Seen on a real lock: pressing the button gives 46, then 31 (door opened) and 30 (door
 * closed, re-locked by the sensor), or 47 when the door is not opened. Never an alarm.
 *
 * Fixes category and label in the add-on without waiting for a new SDK. Only the types
 * listed here are overridden; everything else still comes from the SDK.
 */

/** @typedef {'LOCK'|'UNLOCK'|'FAILED'|'ALARM'|'OTHER'} OperationCategory */

/** @type {Readonly<Record<number, OperationCategory>>} */
export const CATEGORY_OVERRIDES = Object.freeze({
  42: 'OTHER',
  43: 'OTHER',
  44: 'ALARM',
  45: 'LOCK',
  46: 'UNLOCK',
  47: 'LOCK',
  48: 'ALARM',
  64: 'ALARM'
});

/** @type {Readonly<Record<number, string>>} */
export const EN_NAME_OVERRIDES = Object.freeze({
  42: 'Local mail received',
  43: 'Mail from another city received',
  44: 'Tamper alarm',
  45: 'Auto lock',
  46: 'Unlock by lock button',
  47: 'Lock by lock button / automatic',
  48: 'System locked (too many invalid attempts)',
  64: 'Alarm: door left unclosed'
});

/**
 * Category of a recordType: the local fix if any, otherwise `sdkCategory`.
 * @param {number} recordType
 * @param {OperationCategory} sdkCategory category derived from `LogOperateCategory`
 * @returns {OperationCategory}
 */
export function resolveCategory(recordType, sdkCategory) {
  return CATEGORY_OVERRIDES[recordType] ?? sdkCategory;
}
