import { EventEmitter } from 'node:events'

import type { BrowserWindow } from 'electron'
import { beforeEach, describe, expect, test, vi } from 'vitest'

const mockOpenExternal = vi.hoisted(() => vi.fn())

vi.mock('electron', () => ({
  shell: {
    openExternal: mockOpenExternal,
  },
}))

import { attachExternalLinkHandler } from './attachExternalLinkHandler'

/**
 * Build a BrowserWindow stub that records the window-open handler so a test can
 * invoke it with arbitrary `details.url` values, mirroring what Electron does
 * when a `target="_blank"` anchor or `window.open()` fires inside the window.
 * @returns The stub window plus the captured handler (null until attached).
 * @example
 * const { window, getHandler } = makeWindowStub()
 * attachExternalLinkHandler(window)
 * getHandler()({ url: 'https://example.com' })
 */
function makeWindowStub() {
  type WindowOpenHandler = (details: { url: string }) => { action: 'deny' }
  let capturedHandler: WindowOpenHandler | null = null
  const window = {
    webContents: {
      setWindowOpenHandler: vi.fn((handler: WindowOpenHandler) => {
        capturedHandler = handler
      }),
      on: vi.fn(),
    },
  } as unknown as BrowserWindow
  // Throwing narrows the return type to the handler so tests skip non-null `!`.
  const getHandler = (): WindowOpenHandler => {
    if (capturedHandler === null) {
      throw new Error('window-open handler was never registered')
    }
    return capturedHandler
  }
  return { window, getHandler }
}

/**
 * Guards the external-link hand-off security contract: http(s) links open in the
 * OS browser, every navigation is denied inside the app window, and hostile
 * schemes / malformed URLs never reach `shell.openExternal`.
 */
describe('attachExternalLinkHandler', () => {
  beforeEach(() => {
    mockOpenExternal.mockReset()
  })

  test('opens an https link in the OS browser instead of navigating the app window', () => {
    // Arrange
    const { window, getHandler } = makeWindowStub()
    attachExternalLinkHandler(window)
    const handler = getHandler()

    // Act
    const result = handler({ url: 'https://example.com/skill' })

    // Assert
    expect(mockOpenExternal).toHaveBeenCalledWith('https://example.com/skill')
    expect(result).toEqual({ action: 'deny' })
  })

  test('opens a plain http link in the OS browser instead of navigating the app window', () => {
    // Arrange
    const { window, getHandler } = makeWindowStub()
    attachExternalLinkHandler(window)
    const handler = getHandler()

    // Act
    const result = handler({ url: 'http://example.com/' })

    // Assert
    expect(mockOpenExternal).toHaveBeenCalledWith('http://example.com/')
    expect(result).toEqual({ action: 'deny' })
  })

  test('refuses to launch a javascript: scheme so skill content cannot pivot through the link hook', () => {
    // Arrange
    const { window, getHandler } = makeWindowStub()
    attachExternalLinkHandler(window)
    const handler = getHandler()

    // Act
    const result = handler({ url: 'javascript:alert(1)' })

    // Assert
    expect(mockOpenExternal).not.toHaveBeenCalled()
    expect(result).toEqual({ action: 'deny' })
  })

  test('refuses to launch a file: scheme so a listing cannot open local files via the OS', () => {
    // Arrange
    const { window, getHandler } = makeWindowStub()
    attachExternalLinkHandler(window)
    const handler = getHandler()

    // Act
    const result = handler({ url: 'file:///etc/passwd' })

    // Assert
    expect(mockOpenExternal).not.toHaveBeenCalled()
    expect(result).toEqual({ action: 'deny' })
  })

  test('swallows a malformed URL and still denies the in-window navigation', () => {
    // Arrange
    const { window, getHandler } = makeWindowStub()
    attachExternalLinkHandler(window)
    const handler = getHandler()

    // Act
    const result = handler({ url: 'not a valid url' })

    // Assert
    expect(mockOpenExternal).not.toHaveBeenCalled()
    expect(result).toEqual({ action: 'deny' })
  })
})

/**
 * Guards the page lock: the preload API must never be in reach of another page.
 */
describe('attachExternalLinkHandler page lock', () => {
  /** Attach the handler to a window on `currentUrl`, then ask to go to `targetUrl`. */
  function navigate(currentUrl: string, targetUrl: string): boolean {
    const emitter = new EventEmitter()
    const webContents = Object.assign(emitter, {
      setWindowOpenHandler: vi.fn(),
      getURL: () => currentUrl,
    })
    attachExternalLinkHandler({ webContents } as unknown as BrowserWindow)
    const preventDefault = vi.fn()
    emitter.emit('will-navigate', { url: targetUrl, preventDefault })
    return preventDefault.mock.calls.length === 0
  }

  test.each([
    {
      target: 'a remote page from the packaged app',
      currentUrl: 'file:///Applications/App.app/renderer/index.html',
      targetUrl: 'https://example.com/',
    },
    {
      target: 'a local file dropped on the window',
      currentUrl: 'file:///Applications/App.app/renderer/index.html',
      targetUrl: 'file:///Users/me/Downloads/page.html',
    },
    {
      target: 'another host with the same path in development',
      currentUrl: 'http://localhost:5173/',
      targetUrl: 'http://example.com/',
    },
    {
      target: 'an address that is not a URL',
      currentUrl: 'file:///Applications/App.app/renderer/index.html',
      targetUrl: 'not a url',
    },
  ])(
    'keeps the window on its page instead of opening $target',
    ({ currentUrl, targetUrl }) => {
      // Act
      const didNavigate = navigate(currentUrl, targetUrl)

      // Assert
      expect(didNavigate).toBe(false)
    },
  )

  test('lets the page reload itself, as Vite does in development', () => {
    // Act
    const didNavigate = navigate(
      'http://localhost:5173/settings/index.html',
      'http://localhost:5173/settings/index.html#about',
    )

    // Assert
    expect(didNavigate).toBe(true)
  })
})
