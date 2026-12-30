import { bundledResourcePath } from './bundledResourcePath'

/** Resolves manifest-owned files for catalog/preview callers in development and packaged extraResources.
 * @param filename - A trusted filename from the bundled background manifest.
 * @returns The absolute path to the bundled file in its runtime resource directory.
 * @example bundledBackgroundPath('quiet-dunes.webp')
 */
export function bundledBackgroundPath(filename: string): string {
  return bundledResourcePath('backgrounds', filename)
}
