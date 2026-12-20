import type { RepositoryPropertyType } from './repositorySettingsApi'
import { t, type MessageKey } from '../i18n'

export const propertyTypeChoices: Array<{
  value: RepositoryPropertyType
  labelKey: MessageKey
  detailKey: MessageKey
}> = [
  { value: 'STRING', labelKey: 'propertyType.string', detailKey: 'propertyType.string.detail' },
  { value: 'RICH_TEXT', labelKey: 'propertyType.richText', detailKey: 'propertyType.richText.detail' },
  { value: 'HTML', labelKey: 'propertyType.html', detailKey: 'propertyType.html.detail' },
  { value: 'MARKDOWN', labelKey: 'propertyType.markdown', detailKey: 'propertyType.markdown.detail' },
  { value: 'DECIMAL', labelKey: 'propertyType.decimal', detailKey: 'propertyType.decimal.detail' },
  { value: 'QUANTITY', labelKey: 'propertyType.quantity', detailKey: 'propertyType.quantity.detail' },
  { value: 'FORMULA', labelKey: 'propertyType.formula', detailKey: 'propertyType.formula.detail' },
  { value: 'ROLLUP', labelKey: 'propertyType.rollup', detailKey: 'propertyType.rollup.detail' },
  { value: 'INTEGER', labelKey: 'propertyType.integer', detailKey: 'propertyType.integer.detail' },
  { value: 'BOOLEAN', labelKey: 'propertyType.boolean', detailKey: 'propertyType.boolean.detail' },
  { value: 'DATE', labelKey: 'propertyType.date', detailKey: 'propertyType.date.detail' },
  { value: 'MEMBER', labelKey: 'propertyType.member', detailKey: 'propertyType.member.detail' },
  { value: 'SELECT', labelKey: 'propertyType.select', detailKey: 'propertyType.select.detail' },
  { value: 'MULTI_SELECT', labelKey: 'propertyType.multiSelect', detailKey: 'propertyType.multiSelect.detail' },
  { value: 'RELATION', labelKey: 'propertyType.relation', detailKey: 'propertyType.relation.detail' },
  { value: 'PARENT', labelKey: 'propertyType.parent', detailKey: 'propertyType.parent.detail' },
  { value: 'LOCATION', labelKey: 'propertyType.location', detailKey: 'propertyType.location.detail' },
  { value: 'IMAGE', labelKey: 'propertyType.image', detailKey: 'propertyType.image.detail' },
  { value: 'ID', labelKey: 'propertyType.id', detailKey: 'propertyType.id.detail' },
]

/** Types kept out of the picker for new Properties.
 *
 * They stay selectable on a Property that already uses one, because the
 * type dropdown is the only path off them.
 */
const legacyPropertyTypes = new Set<string>(['MARKDOWN'])

export function isLegacyPropertyType(type: string): boolean {
  return legacyPropertyTypes.has(type)
}

export function availablePropertyTypeChoices(currentType: string | undefined) {
  if (currentType === 'PARENT') return propertyTypeChoices.filter((choice) => choice.value === currentType)
  return propertyTypeChoices.filter(
    (choice) => (!currentType || choice.value !== 'PARENT') &&
      (!isLegacyPropertyType(choice.value) || choice.value === currentType),
  )
}

/**
 * Human label for a Property type in the active language. An unknown type —
 * one the API added but this client does not model yet — falls back to its
 * wire name so the row still identifies itself.
 */
export function propertyTypeLabel(type: string): string {
  const choice = propertyTypeChoices.find((candidate) => candidate.value === type)
  return choice ? t(choice.labelKey) : type
}

export function propertyTypeDetail(type: string): string {
  const choice = propertyTypeChoices.find((candidate) => candidate.value === type)
  return choice ? t(choice.detailKey) : ''
}

export function isEditablePropertyType(
  type: string,
): type is RepositoryPropertyType {
  return propertyTypeChoices.some((choice) => choice.value === type)
}
