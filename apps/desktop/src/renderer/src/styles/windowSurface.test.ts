import { readFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { oklch, wcagContrast } from 'culori'
import { chromium, type Browser, type Page } from 'playwright'
import { compile } from 'tailwindcss'
import { afterAll, beforeAll, expect, test } from 'vitest'

import { COLOR_PRESET_CHROMA, THEME_PRESETS } from '@/shared/constants'

import config from '../../../../tailwind.config'

let browser: Browser
let page: Page
const surfaces = ['background', 'card', 'muted', 'secondary']
/** Status hues that keep one meaning in every theme, from DESIGN.md. */
const statusRoles = [
  'success',
  'amber-300',
  'needs-review',
  'warning',
  'local',
  'sky-300',
]
const roles = [
  'foreground',
  'muted-foreground',
  'primary',
  'accent',
  'destructive',
  'gstack',
  ...statusRoles,
]
/** Status text on its own tint, as the badges and the G-Stack link paint it. */
const tintedBadges = [
  { text: 'text-success', tint: 'bg-success/20' },
  { text: 'text-amber-300', tint: 'bg-warning/15' },
  { text: 'text-needs-review', tint: 'bg-warning/20' },
  { text: 'text-sky-300', tint: 'bg-sky-500/25' },
]

beforeAll(async () => {
  // Keep every theme mode covered when the matrix is split into bounded preset cases.
  expect(
    Object.values(THEME_PRESETS).reduce(
      (count, preset) => count + ('mode' in preset ? 1 : 2),
      0,
    ),
  ).toBe(54)
  // Compile the shipped stylesheet, including real Tailwind utility generation.
  const path = resolve('src/renderer/src/styles/globals.css')
  const compiler = await compile(await readFile(path, 'utf8'), {
    base: dirname(path),
    loadModule: async (id, base) => ({
      path: resolve(base, id),
      base,
      module: config,
    }),
    loadStylesheet: async (id, base) => {
      const path =
        id === 'tailwindcss'
          ? fileURLToPath(import.meta.resolve('tailwindcss/index.css'))
          : resolve(base, id)
      return {
        path,
        base: dirname(path),
        content: await readFile(path, 'utf8'),
      }
    },
  })
  const css = compiler.build([
    ...surfaces.map((surface) => `bg-${surface}`),
    ...roles.map((role) => `text-${role}`),
    ...tintedBadges.map(({ tint }) => tint),
    'bg-destructive/13',
    'bg-primary',
    'bg-primary/5',
    'text-primary-foreground',
    'placeholder:text-muted-foreground',
    'disabled:opacity-50',
  ])
  browser = await chromium.launch()
  page = await browser.newPage()
  await page.setContent(
    '<main id="pane"><div id="surface"><span id="text">Readable text</span></div></main>',
  )
  await page.addStyleTag({ content: css })
}, 30_000)

afterAll(async () => {
  await browser?.close()
})

// A preset per case avoids one large browser reply exceeding CI's test deadline.
test.each(Object.entries(THEME_PRESETS))(
  'keeps %s text solid across 101 background opacities, retaining AA at 85–100%',
  async (name, preset) => {
    // Arrange / Act — Chromium resolves the actual CSS; only sRGB backdrop compositing happens below.
    const samples = await page.evaluate(
      ({ presets, colorChroma, surfaces, roles }) => {
        const root = document.documentElement
        const pane = document.getElementById('pane')!
        const surface = document.getElementById('surface')!
        const text = document.getElementById('text')!
        const canvas = document.createElement('canvas')
        canvas.width = canvas.height = 1
        const context = canvas.getContext('2d', { willReadFrequently: true })!
        /** Resolve browser colors to the same sRGB bytes used by screenshots.
         * @returns RGB channels and alpha in the 0–1 range.
         * @example rgba(getComputedStyle(text).color)
         */
        function rgba(color: string) {
          context.clearRect(0, 0, 1, 1)
          context.fillStyle = color
          context.fillRect(0, 0, 1, 1)
          return Array.from(
            context.getImageData(0, 0, 1, 1).data,
            (value) => value / 255,
          )
        }
        const samples: {
          theme: string
          percent: number
          surface: string
          role: string
          fg: number[]
          bg: number[]
        }[] = []
        for (const [name, preset] of Object.entries(presets)) {
          const modes = 'mode' in preset ? [preset.mode] : ['dark', 'light']
          for (const mode of modes) {
            root.className = `${mode}${preset.chroma > 0 && preset.chroma < colorChroma ? ' tone-tinted' : ''}`
            root.style.setProperty('--theme-hue', String(preset.hue))
            root.style.setProperty('--theme-chroma', String(preset.chroma))
            for (let percent = 100; percent >= 0; percent--) {
              pane.style.setProperty(
                '--window-surface-opacity',
                String(percent / 100),
              )
              for (const background of surfaces) {
                surface.className = `bg-${background}`
                const bg = rgba(getComputedStyle(surface).backgroundColor)
                for (const role of roles) {
                  text.className = `text-${role}`
                  samples.push({
                    theme: `${name}/${mode}`,
                    percent,
                    surface: background,
                    role,
                    fg: rgba(getComputedStyle(text).color),
                    bg,
                  })
                }
              }
            }
          }
        }
        return samples
      },
      {
        presets: { [name]: preset },
        colorChroma: COLOR_PRESET_CHROMA,
        surfaces,
        roles,
      },
    )

    // Assert — preserve AA for semantic colors; preserve the baseline when the opaque palette is already below AA.
    expect(new Set(samples.map((sample) => sample.theme)).size).toBe(
      'mode' in preset ? 1 : 2,
    )
    const failures: string[] = []
    const baselines = new Map<string, number>()
    const correctedColors = new Map<string, number[]>()
    for (const sample of samples) {
      const { theme, percent, surface, role, fg, bg } = sample
      expect(fg[3], `${theme}/${percent}/${role} text alpha`).toBe(1)
      expect(
        bg[3],
        `${theme}/${percent}/${surface} background alpha`,
      ).toBeCloseTo(percent / 100, 2)
      // Below 85%, keep the corrected glyph color stable rather than extrapolating past black or white.
      const colorKey = `${theme}/${surface}/${role}`
      if (percent === 85) correctedColors.set(colorKey, fg)
      if (percent < 85) {
        expect(fg, `${colorKey}/${percent} corrected color`).toEqual(
          correctedColors.get(colorKey),
        )
        continue
      }
      // Strong transparency deliberately exposes arbitrary desktop colors; AA applies to the 85–100% band.
      for (const backdrop of [0, 1]) {
        const ratio = wcagContrast(
          { mode: 'rgb', r: fg[0], g: fg[1], b: fg[2] },
          {
            mode: 'rgb',
            r: bg[0] * bg[3] + backdrop * (1 - bg[3]),
            g: bg[1] * bg[3] + backdrop * (1 - bg[3]),
            b: bg[2] * bg[3] + backdrop * (1 - bg[3]),
          },
        )
        const key = `${theme}/${surface}/${role}/${backdrop}`
        if (percent === 100) baselines.set(key, ratio)
        const threshold = [
          'foreground',
          'muted-foreground',
          ...statusRoles,
        ].includes(role)
          ? 4.5
          : Math.min(4.5, baselines.get(key)!)
        if (ratio < threshold)
          failures.push(
            `${key}/${percent}: ${ratio.toFixed(3)} < ${threshold.toFixed(3)}`,
          )
      }
    }
    expect(failures.length, failures.slice(0, 15).join('\n')).toBe(0)
  },
  30_000,
)

test('keeps status badges readable on selected cards in every light theme, with and without a category color', async () => {
  // Arrange — a selected card paints 5% of primary over its surface
  const lightPresets = Object.entries(THEME_PRESETS)
    .filter(([, preset]) => !('mode' in preset) || preset.mode === 'light')
    .map(([name, { hue, chroma }]) => ({ name, hue, chroma }))
  const categoryHues = Object.values(THEME_PRESETS)
    .filter(({ chroma }) => chroma === COLOR_PRESET_CHROMA)
    .map(({ hue }) => hue)

  // Act — Chromium composites every layer the way it paints the card
  const samples = await page.evaluate(
    ({ lightPresets, categoryHues, tintedBadges, colorChroma }) => {
      const root = document.documentElement
      document.body.innerHTML =
        '<article class="bg-card"><i class="bg-primary/5"></i><span>Badge</span></article>'
      const card = document.querySelector('article')!
      const selected = document.querySelector('i')!
      const badge = document.querySelector('span')!
      const canvas = document.createElement('canvas')
      canvas.width = canvas.height = 1
      const context = canvas.getContext('2d', { willReadFrequently: true })!
      /** Paint layers over each other and read the result.
       * @returns RGB channels in the 0–1 range.
       * @example paint(['white', 'rgb(0 0 0 / 50%)'])
       */
      const paint = (layers: string[]): number[] => {
        for (const layer of layers) {
          context.fillStyle = layer
          context.fillRect(0, 0, 1, 1)
        }
        return Array.from(
          context.getImageData(0, 0, 1, 1).data,
          (value) => value / 255,
        )
      }
      const samples: { label: string; fg: number[]; bg: number[] }[] = []
      for (const { name, hue, chroma } of lightPresets) {
        root.className = `light${chroma > 0 && chroma < colorChroma ? ' tone-tinted' : ''}`
        root.style.setProperty('--theme-hue', String(hue))
        root.style.setProperty('--theme-chroma', String(chroma))
        for (const categoryHue of [null, ...categoryHues]) {
          if (categoryHue === null)
            card.removeAttribute('data-bookmark-category')
          else {
            card.setAttribute('data-bookmark-category', 'any')
            card.style.setProperty('--bookmark-hue', String(categoryHue))
          }
          for (const { text, tint } of tintedBadges) {
            badge.className = `${text} ${tint}`
            const { color, backgroundColor } = getComputedStyle(badge)
            samples.push({
              label: `${name}/category ${categoryHue}/${text} on ${tint}`,
              bg: paint([
                'white',
                getComputedStyle(card).backgroundColor,
                getComputedStyle(selected).backgroundColor,
                backgroundColor,
              ]),
              fg: paint([color]),
            })
          }
        }
      }
      return samples
    },
    {
      lightPresets,
      categoryHues,
      tintedBadges,
      colorChroma: COLOR_PRESET_CHROMA,
    },
  )

  // Assert
  expect(lightPresets).toHaveLength(27)
  const failures = samples
    .map(({ label, fg, bg }) => ({
      label,
      ratio: wcagContrast(
        { mode: 'rgb', r: fg[0], g: fg[1], b: fg[2] },
        { mode: 'rgb', r: bg[0], g: bg[1], b: bg[2] },
      ),
    }))
    .filter(({ ratio }) => ratio < 4.5)
    .map(({ label, ratio }) => `${label}: ${ratio.toFixed(2)}`)
  expect(failures.length, failures.slice(0, 15).join('\n')).toBe(0)
})

test('keeps warnings in the light theme a lighter amber than the green and blue status text allows', async () => {
  // Arrange / Act
  const colors = await page.evaluate((statusRoles) => {
    document.documentElement.className = 'light'
    document.body.innerHTML = '<span>Shown</span>'
    const shown = document.querySelector('span')!
    return Object.fromEntries(
      statusRoles.map((role) => {
        shown.className = `text-${role}`
        return [role, getComputedStyle(shown).color]
      }),
    )
  }, statusRoles)
  const lightness = (role: string): number | undefined => oklch(colors[role])?.l

  // Assert — green on its own tint needs 0.38; amber would turn dark brown there
  expect(lightness('amber-300')).toBeCloseTo(0.45, 3)
  expect(lightness('needs-review')).toBeCloseTo(0.45, 3)
  expect(lightness('warning')).toBeCloseTo(0.45, 3)
  expect(lightness('success')).toBeCloseTo(0.38, 3)
  expect(lightness('local')).toBeCloseTo(0.38, 3)
  expect(lightness('sky-300')).toBeCloseTo(0.38, 3)
})

test('leaves status text in the dark theme at its own color', async () => {
  // Arrange — the fill of each role, which no theme changes
  const fills: Record<string, string> = {
    success: '--success',
    'amber-300': '--color-amber-300',
    'needs-review': '--color-amber-400',
    warning: '--color-amber-500',
    local: '--color-emerald-400',
    'sky-300': '--color-sky-300',
  }

  // Act
  const colors = await page.evaluate((fills) => {
    document.documentElement.className = 'dark'
    document.body.innerHTML = '<span>Shown</span><b>Source</b>'
    const shown = document.querySelector('span')!
    const source = document.querySelector('b')!
    return Object.entries(fills).map(([role, fill]) => {
      shown.className = `text-${role}`
      source.style.color = `var(${fill})`
      return {
        role,
        shown: getComputedStyle(shown).color,
        source: getComputedStyle(source).color,
      }
    })
  }, fills)

  // Assert
  expect(colors.map(({ role }) => role)).toEqual(statusRoles)
  for (const { role, shown, source } of colors) expect(shown, role).toBe(source)
})

test('shows readable Security text on light and dark category washes over black and white desktop backgrounds', async () => {
  // Arrange — use CSS from the real category, including the secondary label on dashboard and sidebar rows.
  const samples = await page.evaluate((hue) => {
    const root = document.documentElement
    root.style.setProperty('--theme-chroma', '0')
    document.body.innerHTML =
      '<main><article data-bookmark-category="security"><span class="bookmark-category-label">Security</span></article></main>'
    const pane = document.querySelector('main')!
    const card = document.querySelector('article')!
    const label = document.querySelector('span')!
    card.style.setProperty('--bookmark-hue', String(hue))
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = 1
    const context = canvas.getContext('2d', { willReadFrequently: true })!
    const result: {
      mode: string
      opacity: number
      fg: number[]
      bg: number[]
      backdrop: string
    }[] = []
    // Act — resolve Chromium's painted colors on both backdrops at each opacity in the supported AA band.
    for (const mode of ['light', 'dark']) {
      root.className = mode
      for (let percent = 85; percent <= 100; percent++) {
        pane.style.setProperty(
          '--window-surface-opacity',
          String(percent / 100),
        )
        for (const backdrop of ['black', 'white']) {
          context.fillStyle = backdrop
          context.fillRect(0, 0, 1, 1)
          context.fillStyle = getComputedStyle(card).backgroundColor
          context.fillRect(0, 0, 1, 1)
          const bg = Array.from(context.getImageData(0, 0, 1, 1).data)
          context.fillStyle = getComputedStyle(label).color
          context.fillRect(0, 0, 1, 1)
          result.push({
            mode,
            opacity: percent,
            backdrop,
            bg,
            fg: Array.from(context.getImageData(0, 0, 1, 1).data),
          })
        }
      }
    }
    return result
  }, THEME_PRESETS.violet.hue)

  // Assert
  for (const { mode, opacity, backdrop, bg, fg } of samples) {
    const ratio = wcagContrast(
      { mode: 'rgb', r: fg[0] / 255, g: fg[1] / 255, b: fg[2] / 255 },
      { mode: 'rgb', r: bg[0] / 255, g: bg[1] / 255, b: bg[2] / 255 },
    )
    expect(
      ratio,
      `${mode}/${opacity}% over ${backdrop}`,
    ).toBeGreaterThanOrEqual(4.5)
  }
})

test('resets both colors and alpha at opaque boundaries without changing solid action fills or inverse labels', async () => {
  // Arrange
  await page.evaluate(() => {
    document.body.innerHTML =
      '<main class="dark" style="--window-surface-opacity:.45"><section class="opaque-surface bg-card"><span class="text-muted-foreground">Code</span><input placeholder="Search" class="placeholder:text-muted-foreground" /></section><button class="bg-primary text-primary-foreground">Action</button></main>'
  })
  // Act
  const colors = await page.evaluate(() => {
    const main = document.querySelector('main')!
    const section = document.querySelector('section')!
    const text = document.querySelector('span')!
    const button = document.querySelector('button')!
    const input = document.querySelector('input')!
    const faded = {
      bg: getComputedStyle(section).backgroundColor,
      text: getComputedStyle(text).color,
      fill: getComputedStyle(button).backgroundColor,
      inverse: getComputedStyle(button).color,
      placeholder: getComputedStyle(input, '::placeholder').color,
    }
    main.style.setProperty('--window-surface-opacity', '1')
    const opaque = {
      bg: getComputedStyle(section).backgroundColor,
      text: getComputedStyle(text).color,
      fill: getComputedStyle(button).backgroundColor,
      inverse: getComputedStyle(button).color,
      placeholder: getComputedStyle(input, '::placeholder').color,
    }
    return {
      faded,
      opaque,
      alpha: getComputedStyle(section).getPropertyValue(
        '--window-surface-opacity',
      ),
    }
  })
  // Assert
  expect(colors.faded).toEqual(colors.opaque)
  expect(colors.alpha).toBe('1')
})

test('animates only background alpha for 150ms and honors reduced motion', async () => {
  // Arrange
  await page.evaluate(() => {
    document.body.innerHTML =
      '<main class="dark"><div id="animated" class="window-surface bg-background"><span class="text-muted-foreground">Always solid</span></div></main>'
  })
  // Act
  const frames = await page.evaluate(async () => {
    const pane = document.getElementById('animated')!
    const text = pane.querySelector('span')!
    const duration = getComputedStyle(pane).transitionDuration
    const samples: {
      alpha: number
      paneOpacity: string
      textOpacity: string
    }[] = []
    await new Promise(requestAnimationFrame)
    pane.style.setProperty('--window-surface-opacity', '.45')
    const started = performance.now()
    while (performance.now() - started < 220) {
      await new Promise(requestAnimationFrame)
      samples.push({
        alpha: Number(
          getComputedStyle(pane).getPropertyValue('--window-surface-opacity'),
        ),
        paneOpacity: getComputedStyle(pane).opacity,
        textOpacity: getComputedStyle(text).opacity,
      })
    }
    return { samples, duration }
  })
  // Assert
  expect(frames.duration).toBe('0.15s')
  expect(
    frames.samples.some((sample) => sample.alpha < 1 && sample.alpha > 0.45),
  ).toBe(true)
  expect(
    frames.samples.every(
      (sample) => sample.paneOpacity === '1' && sample.textOpacity === '1',
    ),
  ).toBe(true)
  expect(frames.samples.at(-1)?.alpha).toBe(0.45)
  // Act / Assert
  await page.emulateMedia({ reducedMotion: 'reduce' })
  const reducedDuration = await page
    .locator('#animated')
    .evaluate((element) => getComputedStyle(element).transitionDuration)
  expect(reducedDuration).toBe('1e-05s')
  await page.emulateMedia({ reducedMotion: 'no-preference' })
})

test('corrects placeholders through the same text token while keeping disabled controls disabled', async () => {
  // Arrange
  await page.evaluate(() => {
    document.body.innerHTML =
      '<main class="dark" style="--window-surface-opacity:.45"><input class="placeholder:text-muted-foreground" placeholder="Search" /><span class="text-muted-foreground">Supporting text</span><button disabled class="disabled:opacity-50">Disabled</button></main>'
  })
  // Act
  const colors = await page.evaluate(() => {
    const input = document.querySelector('input')!
    const label = document.querySelector('span')!
    const button = document.querySelector('button')!
    const translucent = {
      placeholder: getComputedStyle(input, '::placeholder').color,
      label: getComputedStyle(label).color,
      disabled: getComputedStyle(button).opacity,
    }
    document
      .querySelector('main')!
      .style.setProperty('--window-surface-opacity', '1')
    return {
      translucent,
      opaquePlaceholder: getComputedStyle(input, '::placeholder').color,
      opaqueDisabled: getComputedStyle(button).opacity,
    }
  })
  // Assert
  expect(colors.translucent.placeholder).toBe(colors.translucent.label)
  expect(colors.translucent.placeholder).not.toBe(colors.opaquePlaceholder)
  expect(colors.translucent.disabled).toBe('0.5')
  expect(colors.opaqueDisabled).toBe('0.5')
})

test('keeps exact paths readable on the red rows of the deleted items list in every theme', async () => {
  // Arrange
  const themes = Object.entries(THEME_PRESETS).flatMap(([name, preset]) =>
    ('mode' in preset ? [preset.mode] : ['dark', 'light']).map((mode) => ({
      name: `${name}/${mode}`,
      mode,
      hue: preset.hue,
      chroma: preset.chroma,
    })),
  )

  // Act: Chromium paints the row over the opaque dialog, as the app does.
  const samples = await page.evaluate(
    ({ themes, colorChroma }) => {
      const root = document.documentElement
      document.body.innerHTML =
        '<section class="bg-background"><p class="bg-destructive/13"><b class="text-muted-foreground"></b><i class="text-foreground"></i><u class="text-destructive"></u></p></section>'
      const [dialog, row, folder, name, icon] = [
        'section',
        'p',
        'b',
        'i',
        'u',
      ].map((selector) => document.querySelector(selector)!)
      const canvas = document.createElement('canvas')
      canvas.width = canvas.height = 1
      const context = canvas.getContext('2d', { willReadFrequently: true })!
      const paint = (layers: string[]): number[] => {
        for (const layer of layers) {
          context.fillStyle = layer
          context.fillRect(0, 0, 1, 1)
        }
        return Array.from(
          context.getImageData(0, 0, 1, 1).data,
          (value) => value / 255,
        )
      }
      return themes.map(({ name: theme, mode, hue, chroma }) => {
        root.className = `${mode}${chroma > 0 && chroma < colorChroma ? ' tone-tinted' : ''}`
        root.style.setProperty('--theme-hue', String(hue))
        root.style.setProperty('--theme-chroma', String(chroma))
        return {
          theme,
          bg: paint([
            getComputedStyle(dialog).backgroundColor,
            getComputedStyle(row).backgroundColor,
          ]),
          folder: paint([getComputedStyle(folder).color]),
          name: paint([getComputedStyle(name).color]),
          icon: paint([getComputedStyle(icon).color]),
        }
      })
    },
    { themes, colorChroma: COLOR_PRESET_CHROMA },
  )

  // Assert: text needs 4.5:1, and the minus icon needs the 3:1 of a graphic.
  const toRgb = ([r, g, b]: number[]) => ({ mode: 'rgb' as const, r, g, b })
  const failures = samples.flatMap(({ theme, bg, ...colors }) =>
    (
      [
        ['folder', 4.5],
        ['name', 4.5],
        ['icon', 3],
      ] as const
    ).flatMap(([part, minimum]) => {
      const ratio = wcagContrast(toRgb(colors[part]), toRgb(bg))
      return ratio < minimum ? [`${theme}/${part}: ${ratio.toFixed(2)}`] : []
    }),
  )
  expect(samples).toHaveLength(54)
  expect(failures).toEqual([])
})
