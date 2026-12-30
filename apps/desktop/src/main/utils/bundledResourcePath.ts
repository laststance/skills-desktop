import { basename, join } from 'node:path'

import { app } from 'electron'
import { match } from 'ts-pattern'

import { toAbsolutePath } from '@/shared/types'
import type { AbsolutePath } from '@/shared/types'

/**
 * Finds a file that ships beside `app.asar` through `extraResources`. The
 * background gallery and the app icon read their images with it.
 * @param folder - Folder name, the same below `resources/` and in the packaged app.
 * @param filename - File in that folder. Pass only names the app itself defines.
 * @returns The absolute path in the packaged app or in the development checkout.
 * @example bundledResourcePath('app-icons', 'default.png')
 */
export function bundledResourcePath(
  folder: string,
  filename: string,
): AbsolutePath {
  // app.isPackaged is boolean.
  return match(app.isPackaged)
    .with(true, () =>
      toAbsolutePath(join(process.resourcesPath, folder, filename)),
    )
    .with(false, () => {
      const appPath = app.getAppPath()
      // `pnpm dev` starts the package folder; E2E starts the built file in out/main.
      const packageRoot =
        basename(appPath) === 'main' ? join(appPath, '../..') : appPath
      return toAbsolutePath(join(packageRoot, 'resources', folder, filename))
    })
    .exhaustive()
}
