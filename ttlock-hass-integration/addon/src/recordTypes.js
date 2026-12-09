/**
 * Corrections de la table des types d'enregistrement (recordType) du SDK.
 *
 * Le SDK (`LogOperate*`) décrit 42–48 comme des alarmes (sabotage, batterie faible, porte
 * non verrouillée, porte ouverte, anomalie du capteur, clavier verrouillé, bouton reset).
 * La table de référence de TTLock (« Description of record type of the original records
 * read by APP SDK from lock ») dit autre chose :
 *   42/43 courrier reçu · 44 sabotage · 45 verrouillage automatique ·
 *   46 déverrouillage par touche · 47 verrouillage par touche · 48 système verrouillé ·
 *   64 alarme porte non fermée.
 * Constaté sur la serrure réelle : un appui sur le bouton produit un type 46, suivi de
 * 31 (porte ouverte) puis 30 (porte fermée, reverrouillage par le capteur), ou d'un 47 quand
 * la porte n'est pas ouverte — jamais d'alarme.
 *
 * Ce module corrige la catégorie et le libellé côté add-on, sans attendre un nouveau SDK.
 * Il ne remplace que les types listés ici ; tout le reste continue de venir du SDK.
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
 * Catégorie d'un recordType : la correction locale si elle existe, sinon `sdkCategory`.
 * @param {number} recordType
 * @param {OperationCategory} sdkCategory catégorie calculée à partir de `LogOperateCategory`
 * @returns {OperationCategory}
 */
export function resolveCategory(recordType, sdkCategory) {
  return CATEGORY_OVERRIDES[recordType] ?? sdkCategory;
}
