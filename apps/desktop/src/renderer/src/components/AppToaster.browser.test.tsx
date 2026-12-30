import { configureStore } from '@reduxjs/toolkit'
import { Provider } from 'react-redux'
import { toast } from 'sonner'
import { afterEach, beforeEach, expect, onTestFinished, test, vi } from 'vitest'
import { page } from 'vitest/browser'
import { render } from 'vitest-browser-react'

import '@/renderer/src/styles/globals.css'
import { AppToaster } from '@/renderer/src/components/AppToaster'
import { UndoToast } from '@/renderer/src/components/skills/UndoToast'
import themeReducer from '@/renderer/src/redux/slices/themeSlice'
import { paintPage } from '@/renderer/src/test-utils/contrast'
import { toIsoTimestamp, tombstoneId, toSkillName } from '@/shared/types'

beforeEach(async () => {
  // At 600px and below, sonner stretches a toast over the whole window width.
  await page.viewport(1280, 800)
})

afterEach(async () => {
  // Sonner keeps its toasts in a module, so one test would see those of another.
  toast.dismiss()
  await expect
    .poll(() => document.querySelectorAll('[data-sonner-toast]').length)
    .toBe(0)
})

/** Mount the shared toast host with the theme state it reads. */
async function renderToaster() {
  // The border of a toast needs the color tokens of a theme.
  onTestFinished(paintPage('dark'))
  const store = configureStore({ reducer: { theme: themeReducer } })
  return render(
    <Provider store={store}>
      <AppToaster />
    </Provider>,
  )
}

/**
 * Wait until the toast stands still, then return its element.
 * @param text - Any text inside the toast.
 */
async function settledToast(text: string): Promise<HTMLElement> {
  await expect.element(page.getByText(text)).toBeVisible()
  const element = page.getByText(text).element().closest('[data-sonner-toast]')
  if (!(element instanceof HTMLElement)) throw new Error(`No toast for ${text}`)
  await Promise.all(
    element
      .getAnimations({ subtree: true })
      .map(async (animation) => animation.finished),
  )
  return element
}

/** The boxes of the icon, the text lines and the buttons beside the close button. */
function readContentRects(toastElement: HTMLElement): DOMRect[] {
  const rects = [
    ...toastElement.querySelectorAll(
      '[data-icon] svg, button:not([data-close-button])',
    ),
  ].map((element) => element.getBoundingClientRect())
  const texts = document.createTreeWalker(toastElement, NodeFilter.SHOW_TEXT)
  while (texts.nextNode()) {
    const range = document.createRange()
    range.selectNodeContents(texts.currentNode)
    const parent = texts.currentNode.parentElement
    if (!parent) continue
    // A cut line ends with its `…` at the padding, but its range goes on.
    const textEnd =
      parent.getBoundingClientRect().right -
      parseFloat(getComputedStyle(parent).paddingRight)
    for (const line of range.getClientRects())
      rects.push(
        new DOMRect(
          line.x,
          line.y,
          Math.min(line.right, textEnd) - line.x,
          line.height,
        ),
      )
  }
  return rects
}

// protects=every toast type can be closed; fails_when=a type has no button, or
// the click removes another toast; no_claim=other call sites, since the test
// raises its own toasts.
test('every type of toast can be closed with its own close button', async () => {
  // Arrange
  await renderToaster()
  const raise = {
    success: () => toast.success('Copied to 3 agents', { duration: Infinity }),
    error: () => toast.error('Copy failed', { duration: Infinity }),
    info: () => toast.info('Nothing to remove', { duration: Infinity }),
    warning: () => toast.warning('2 links failed', { duration: Infinity }),
    plain: () => toast('Updated to v1.0.0', { duration: Infinity }),
  }
  const textOf = {
    success: 'Copied to 3 agents',
    error: 'Copy failed',
    info: 'Nothing to remove',
    warning: '2 links failed',
    plain: 'Updated to v1.0.0',
  }

  for (const type of [
    'success',
    'error',
    'info',
    'warning',
    'plain',
  ] as const) {
    // Act
    raise[type]()
    const toastElement = await settledToast(textOf[type])
    const closeButton = page
      .elementLocator(toastElement)
      .getByRole('button', { name: 'Close toast' })

    // Assert
    await expect.element(closeButton).toBeVisible()

    // Act
    await closeButton.click()

    // Assert
    await expect.poll(() => page.getByText(textOf[type]).query()).toBeNull()
  }
})

test('the close button removes only its own toast', async () => {
  // Arrange
  await renderToaster()
  toast.error('The older toast', { duration: Infinity })
  await settledToast('The older toast')
  toast.success('The newer toast', { duration: Infinity })
  const newer = await settledToast('The newer toast')

  // Act
  await page
    .elementLocator(newer)
    .getByRole('button', { name: 'Close toast' })
    .click()

  // Assert
  await expect.poll(() => page.getByText('The newer toast').query()).toBeNull()
  await expect.element(page.getByText('The older toast')).toBeVisible()
})

// protects=button and content stay apart; fails_when=boxes overlap or the size
// is not 24px; no_claim=text longer than the samples.
test.each([
  {
    layout: 'one line',
    text: 'Added to 3 agent(s)',
    raise: () => toast.success('Added to 3 agent(s)', { duration: Infinity }),
  },
  {
    layout: 'one line with View',
    text: 'Unlinked 3 skills from Cursor.',
    raise: () =>
      toast.success('Unlinked 3 skills from Cursor.', {
        duration: Infinity,
        action: { label: 'View', onClick: vi.fn() },
      }),
  },
  {
    layout: 'title, description and View',
    text: 'Deleted skills folders for 7 hidden agents',
    raise: () =>
      toast.success('Deleted skills folders for 7 hidden agents', {
        description: 'Moved to the Trash. 1 protected skill was kept in place.',
        duration: Infinity,
        action: { label: 'View', onClick: vi.fn() },
      }),
  },
  {
    layout: 'no icon',
    text: 'Updated to v0.42.1',
    raise: () =>
      toast('Updated to v0.42.1', {
        description: 'See what changed in this release.',
        duration: Infinity,
        action: { label: 'View', onClick: vi.fn() },
      }),
  },
  {
    layout: 'UndoToast',
    text: 'Deleted 12 skills. 48 symlinks removed from 9 agents.',
    raise: (): void => raiseUndoToast(vi.fn()),
  },
])(
  'the close button stands clear of the content of a toast: $layout',
  async ({ text, raise }) => {
    // Arrange
    await renderToaster()

    // Act
    raise()
    const toastElement = await settledToast(text)

    // Assert
    const box = toastElement.getBoundingClientRect()
    const button = page
      .elementLocator(toastElement)
      .getByRole('button', { name: 'Close toast' })
      .element()
      .getBoundingClientRect()
    expect(box.width).toBe(312)
    expect([button.width, button.height]).toEqual([24, 24])
    // 8px, inside the 1px border of the toast.
    expect(button.top - box.top).toBeCloseTo(9, 1)
    expect(box.right - button.right).toBeCloseTo(9, 1)
    const touching = readContentRects(toastElement).filter(
      (content) =>
        content.left < button.right &&
        content.right > button.left &&
        content.top < button.bottom &&
        content.bottom > button.top,
    )
    expect(touching).toEqual([])
  },
)

test('the countdown stays on one line while 12 skills are restored', async () => {
  // Arrange
  await renderToaster()
  raiseUndoToast(async () => new Promise<void>(() => {}))
  const toastElement = await settledToast(
    'Deleted 12 skills. 48 symlinks removed from 9 agents.',
  )

  // Act
  await page.getByRole('button', { name: 'Undo delete of 12 skills' }).click()

  // Assert
  await expect.element(page.getByText('Restoring 12 skills...')).toBeVisible()
  const countdown = page.getByText(/^\d+s$/).element()
  expect(countdown.getClientRects()).toHaveLength(1)
  expect(toastElement.scrollWidth).toBeLessThanOrEqual(312)
})

/**
 * Raise the toast of a delete the way `MainContent` does.
 * @param onUndo - Runs on Undo; a promise that never ends keeps the spinner.
 */
function raiseUndoToast(onUndo: () => Promise<void> | void): void {
  toast(
    <UndoToast
      skillNames={Array.from({ length: 12 }, (_, index) =>
        toSkillName(`skill-${index}`),
      )}
      tombstoneIds={[tombstoneId('1729180800000-task-a1b2c3d4')]}
      expiresAt={toIsoTimestamp(new Date(Date.now() + 15_000).toISOString())}
      summary="Deleted 12 skills. 48 symlinks removed from 9 agents."
      onUndo={onUndo}
      onView={vi.fn()}
      toastId={'bulk-delete-1'}
    />,
    {
      id: 'bulk-delete-1',
      duration: Infinity,
      style: { paddingRight: '16px' },
    },
  )
}
