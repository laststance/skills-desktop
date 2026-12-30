import { expect, test } from 'vitest'
import { render } from 'vitest-browser-react'

import '@/renderer/src/styles/globals.css'

import { PathText } from './PathText'

test('a path in a narrow box wraps after a slash and not inside a folder or skill name', async () => {
  // Arrange / Act
  const screen = await render(
    <p style={{ width: 150 }}>
      <PathText path="/Users/me/.agents/skills/agent-desktop" />
    </p>,
  )

  // Assert — one box per part means that no part was broken
  const paragraph = screen.container.querySelector('p')
  if (!paragraph) throw new Error('path did not render')
  for (const part of ['.agents/', 'skills/', 'agent-desktop']) {
    const range = document.createRange()
    range.selectNodeContents(screen.getByText(part, { exact: true }).element())
    expect(range.getClientRects()).toHaveLength(1)
  }
  expect(paragraph.getBoundingClientRect().height).toBeGreaterThan(24)
  expect(paragraph.textContent).toBe('/Users/me/.agents/skills/agent-desktop')
})

test('the first slash stays with the first folder', async () => {
  // Arrange / Act
  const screen = await render(<PathText path="/Users/me" />)

  // Assert
  await expect
    .element(screen.getByText('/Users/', { exact: true }))
    .toBeVisible()
})

test('a name without a folder shows as it is', async () => {
  // Arrange / Act
  const screen = await render(<PathText path="agent-desktop" />)

  // Assert
  await expect
    .element(screen.getByText('agent-desktop', { exact: true }))
    .toBeVisible()
})

test('a part wider than the box breaks instead of running out of it', async () => {
  // Arrange / Act
  const screen = await render(
    <p style={{ width: 80 }}>
      <PathText path="/a/setup-claude-md-with-agents-md-symlink" />
    </p>,
  )

  // Assert
  const paragraph = screen.container.querySelector('p')
  if (!paragraph) throw new Error('path did not render')
  expect(paragraph.scrollWidth).toBe(paragraph.clientWidth)
})
