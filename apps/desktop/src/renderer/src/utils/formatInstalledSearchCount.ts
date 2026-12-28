import { pluralize } from '@/renderer/src/utils/pluralize'

/**
 * Formats the visible-skill count {@link InstalledListHeader} shows at rest.
 * @param count - Current `selectFilteredSkills.length` after all Installed filters.
 * @returns Short count label with singular/plural skill copy.
 * @example
 * formatInstalledSearchCount(1) // => "1 skill"
 * formatInstalledSearchCount(24) // => "24 skills"
 */
export function formatInstalledSearchCount(count: number): string {
  return `${count} ${pluralize(count, 'skill')}`
}
