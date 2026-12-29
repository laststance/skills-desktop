import { mkdirSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { join, resolve } from 'node:path'

import type { ElectronApplication } from '@playwright/test'

import { expect, launchIsolatedElectron, test } from '../fixtures/electron-app'
import {
  dispatchAction,
  refreshSkillsState,
  waitForInitialScan,
} from '../helpers/redux'

const RECORDER = resolve(
  __dirname,
  '..',
  'helpers',
  'record-outbound-requests.cjs',
)
const SKILL_NAME = 'outbound-fixture'
/** The one image host the renderer's Content Security Policy allows. */
const ALLOWED_IMAGE_URL = 'https://images.unsplash.com/outbound-control'

/**
 * Read what `helpers/record-outbound-requests.cjs` saw since launch.
 * @param app - App launched with the recorder.
 * @returns One line per request, e.g. `node 127.0.0.1:4000`.
 * @example await readOutboundRequests(app) // => []
 */
async function readOutboundRequests(
  app: ElectronApplication,
): Promise<string[]> {
  return app.evaluate(
    () =>
      (globalThis as unknown as { outboundRequests: string[] })
        .outboundRequests,
  )
}

/**
 * Stage one skill whose SKILL.md names outside hosts, before the app starts.
 * @param home - Isolated HOME the app scans.
 * @example stageSkillWithRemoteContent('/tmp/home')
 */
function stageSkillWithRemoteContent(home: string): void {
  const skillDir = join(home, '.agents', 'skills', SKILL_NAME)
  mkdirSync(skillDir, { recursive: true })
  writeFileSync(
    join(skillDir, 'SKILL.md'),
    [
      '---',
      `name: ${SKILL_NAME}`,
      'description: Names outside hosts.',
      '---',
      '# Outbound fixture',
      '',
      '![badge](https://example.com/badge.png)',
      '<img src="https://example.com/pixel.png">',
      '',
      '[skills.sh](https://skills.sh)',
      '',
    ].join('\n'),
  )
}

test('managing installed skills makes no outbound request and starts no process', async ({
  isolatedHome,
}) => {
  // Arrange
  stageSkillWithRemoteContent(isolatedHome)
  const app = await launchIsolatedElectron(
    isolatedHome,
    // A headed run would otherwise fetch the DevTools extensions at launch.
    { SKILLS_DESKTOP_DISABLE_DEVTOOLS_EXTENSIONS: '1' },
    ['-r', RECORDER],
  )
  const server = createServer((_request, response) => response.end('ok'))
  try {
    const page = await app.firstWindow()
    await waitForInitialScan(page)

    // Act: open every dashboard page.
    const dashboardPages = page
      .getByRole('tablist', { name: 'Dashboard pages' })
      .getByRole('tab')
    await expect(dashboardPages).toHaveCount(2)
    for (const dashboardPage of await dashboardPages.all()) {
      await dashboardPage.click()
      await expect(dashboardPage).toHaveAttribute('aria-selected', 'true')
    }

    // Act: search, then open the skill that names outside hosts.
    await dispatchAction(page, {
      type: 'ui/setSearchQuery',
      payload: SKILL_NAME,
    })
    const card = page.locator(`[data-skill-name="${SKILL_NAME}"]`)
    await card.click()
    await page.getByRole('radio', { name: 'Show rendered Markdown' }).click()
    await expect(
      page.getByRole('heading', { name: 'Outbound fixture' }),
    ).toBeVisible()

    // Act: bookmark the skill and open the bookmark.
    await page
      .getByRole('button', { name: `Bookmark ${SKILL_NAME}`, exact: true })
      .click()
    await page.keyboard.press('Escape')
    await page
      .getByRole('button', { name: `View details for ${SKILL_NAME}` })
      .click()
    await expect(
      page.getByRole('dialog').getByRole('heading', { name: SKILL_NAME }),
    ).toBeVisible()
    await page.keyboard.press('Escape')

    // Act: delete the skill and rescan.
    await card
      .getByRole('checkbox', { name: `Select ${SKILL_NAME}`, exact: true })
      .click()
    await page
      .getByRole('group', { name: 'List header' })
      .getByRole('button', { name: 'Move selected skill to app trash' })
      .click()
    await page.getByRole('button', { name: 'Delete', exact: true }).click()
    await expect(card).toHaveCount(0)
    await refreshSkillsState(page)

    // Assert
    expect(await readOutboundRequests(app)).toEqual([])

    // Control: one request and one process through each path shows that the
    // recorder was live, so the empty list above is a result and not a broken
    // recorder.
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
    const { port } = server.address() as AddressInfo
    await app.evaluate(async (_electron, url) => {
      await fetch(url)
      const { execFileSync, spawn } =
        process.getBuiltinModule('node:child_process')
      execFileSync('/usr/bin/true')
      spawn('/usr/bin/true')
    }, `http://127.0.0.1:${port}/`)
    await page.evaluate((url) => {
      new Image().src = url
    }, ALLOWED_IMAGE_URL)
    await expect
      .poll(async () => readOutboundRequests(app))
      .toEqual([
        `node 127.0.0.1:${port}`,
        'process /usr/bin/true',
        'process /usr/bin/true',
        `chromium ${ALLOWED_IMAGE_URL}`,
      ])
  } finally {
    server.close()
    await app.close()
  }
})
