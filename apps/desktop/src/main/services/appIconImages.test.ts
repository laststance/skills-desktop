import { readdirSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

import sharp from 'sharp'
import { expect, test } from 'vitest'

import { APP_ICON_IDS } from '@/shared/constants'

const packageRoot = fileURLToPath(new URL('../../..', import.meta.url))
const dockImages = join(packageRoot, 'resources/app-icons')
const thumbnails = join(
  packageRoot,
  'src/renderer/settings/appIcons/thumbnails',
)

/** Alpha of one pixel: 0 is transparent, 255 is opaque. */
async function readAlpha(path: string, x: number, y: number): Promise<number> {
  const { data } = await sharp(path)
    .ensureAlpha()
    .extract({ left: x, top: y, width: 1, height: 1 })
    .raw()
    .toBuffer({ resolveWithObject: true })
  return data[3] ?? -1
}

// protects=no choice without an image, and an icon as large as its neighbours;
// fails_when=a file is missing, or has the wrong size or margin;
// no_claim=how the image looks.
test.each(APP_ICON_IDS)(
  '%s has a Dock image with a margin and a thumbnail',
  async (id) => {
    // Arrange
    const dockImage = join(dockImages, `${id}.png`)
    const thumbnail = join(thumbnails, `${id}.webp`)

    // Act
    const dock = await sharp(dockImage).metadata()
    const small = await sharp(thumbnail).metadata()

    // Assert: the picture is 412px wide in the middle of 512px.
    expect([dock.format, dock.width, dock.height]).toEqual(['png', 512, 512])
    expect(await readAlpha(dockImage, 48, 256)).toBe(0)
    expect(await readAlpha(dockImage, 256, 48)).toBe(0)
    expect(await readAlpha(dockImage, 52, 256)).toBe(255)
    expect(await readAlpha(dockImage, 256, 459)).toBe(255)
    expect(await readAlpha(dockImage, 256, 463)).toBe(0)
    expect([small.format, small.width, small.height]).toEqual([
      'webp',
      160,
      160,
    ])
    expect(await readAlpha(thumbnail, 0, 0)).toBe(0)
  },
)

test('no image is left behind for an icon that was removed', () => {
  // Arrange
  const ids = [...APP_ICON_IDS].sort()

  // Act
  const pngs = readdirSync(dockImages).filter((name) => name.endsWith('.png'))
  const webps = readdirSync(thumbnails)

  // Assert
  expect(pngs.sort()).toEqual(ids.map((id) => `${id}.png`))
  expect(webps.sort()).toEqual(ids.map((id) => `${id}.webp`))
})
