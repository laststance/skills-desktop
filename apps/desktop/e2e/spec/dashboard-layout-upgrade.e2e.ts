import { expect, test } from '../fixtures/electron-app'
import { resizeWindowContent } from '../helpers/layout'
import { waitForInitialScan } from '../helpers/redux'

// In the 800px window the Inspector is 264px, and the widgets do not fit side by side.
for (const windowWidthPx of [1280, 800]) {
  test(`a dashboard saved by v0.40.0 opens without the Welcome card and the Actions tab, and keeps the other tabs in a ${windowWidthPx}px window`, async ({
    electronApp,
    appWindow,
  }) => {
    // Arrange — a version 7 layout with the Actions tab open. The last tab has its
    // own name, so a fresh default dashboard cannot pass for the upgraded one. The
    // init script runs before the app reads storage, so a pending save of the first
    // launch cannot overwrite the layout.
    await waitForInitialScan(appWindow)
    await resizeWindowContent(electronApp, appWindow, windowWidthPx, 800)
    await appWindow.addInitScript(() => {
      const key = 'skills-desktop-state'
      const saved = JSON.parse(localStorage.getItem(key) ?? '{"state":{}}')
      saved.version = 7
      saved.state.dashboard = {
        pages: [
          {
            id: 'p_overview',
            name: 'Overview',
            widgets: [
              { id: 'w_welcome', type: 'welcome', x: 0, y: 0, w: 6, h: 3 },
              { id: 'w_stats', type: 'stats', x: 0, y: 3, w: 3, h: 2 },
              { id: 'w_health', type: 'health', x: 3, y: 3, w: 3, h: 3 },
              { id: 'w_coverage', type: 'coverage', x: 0, y: 6, w: 6, h: 3 },
            ],
          },
          {
            id: 'p_actions',
            name: 'Actions',
            widgets: [
              { id: 'w_quick', type: 'quick-actions', x: 0, y: 0, w: 6, h: 3 },
            ],
          },
          {
            id: 'p_saved',
            name: 'My saved skills',
            widgets: [
              { id: 'w_bookmarks', type: 'bookmarks', x: 0, y: 0, w: 6, h: 4 },
            ],
          },
        ],
        currentPageId: 'p_actions',
        isEditMode: false,
        welcomeDismissed: true,
        lockPruneBannerDismissed: false,
        initialized: true,
      }
      localStorage.setItem(key, JSON.stringify(saved))
    })

    // Act
    await appWindow.reload()
    await waitForInitialScan(appWindow)

    // Assert — two tabs, Overview open.
    const tabs = appWindow
      .getByRole('tablist', { name: 'Dashboard pages' })
      .getByRole('tab')
    await expect(tabs).toHaveText(['Overview', 'My saved skills'])
    await expect(tabs.first()).toHaveAttribute('aria-selected', 'true')
    await expect(
      appWindow.getByText('Skill Stats', { exact: true }),
    ).toBeVisible()
    await expect(appWindow.getByText(/Welcome/)).toHaveCount(0)

    // Assert — the grid closed the gap that Welcome left, and saved it as version 8.
    await expect
      .poll(async () =>
        appWindow.evaluate(() => {
          const saved = JSON.parse(
            localStorage.getItem('skills-desktop-state') ?? '{}',
          )
          const overview = saved.state?.dashboard?.pages?.[0]
          return {
            version: saved.version,
            rows: overview?.widgets.map((widget: { id: string; y: number }) => [
              widget.id,
              widget.y,
            ]),
          }
        }),
      )
      .toEqual({
        version: 8,
        rows: [
          ['w_stats', 0],
          ['w_health', 0],
          ['w_coverage', 3],
        ],
      })
  })
}
