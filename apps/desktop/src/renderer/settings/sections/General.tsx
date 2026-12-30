import { Files, Info, Terminal, Trash2 } from 'lucide-react'
import type React from 'react'
import { useState } from 'react'
import { match, P } from 'ts-pattern'

import {
  SegmentedControl,
  type SegmentedControlOption,
} from '@/renderer/src/components/shared/segmented-control'
import { Button } from '@/renderer/src/components/ui/button'
import { Input } from '@/renderer/src/components/ui/input'
import { useInitialEffect } from '@/renderer/src/hooks/useInitialEffect'
import { useUpdateSettings } from '@/renderer/src/hooks/useUpdateSettings'
import { useAppSelector } from '@/renderer/src/redux/hooks'
import { TERMINAL_APP_IDS, TERMINAL_APP_UI_LABELS } from '@/shared/constants'
import type { Settings } from '@/shared/settings'
import type { CliCommandStatus } from '@/shared/types'

import { SectionFrame, SectionRow } from './SectionFrame'
import { SettingsSelect } from './SettingsSelect'

/**
 * Default tab values mirror the `Settings['defaultSkillTab']` union.
 * Both this control and `SkillDetail`'s tab buttons write to the same
 * settings field — the most recently chosen tab is the default on next
 * app open.
 */
const DEFAULT_TAB_OPTIONS: ReadonlyArray<
  SegmentedControlOption<Settings['defaultSkillTab']>
> = [
  { value: 'files', label: 'Files', icon: Files },
  { value: 'info', label: 'Info', icon: Info },
]

/**
 * Length cap mirrors `SettingsSchema.customTerminalAppName.max(64)` and the
 * IPC schema in `src/main/ipc/ipc-schemas.ts`. Surfacing the limit on the
 * `<input maxLength>` keeps the user from typing past the boundary instead
 * of getting a silent reject after blur.
 */
const CUSTOM_APP_NAME_MAX_LENGTH = 64

interface CliCommandControlState {
  status: CliCommandStatus | null
  message: string | null
  isBusy: boolean
  install: () => void
  remove: () => void
}

/**
 * Owns the Settings-only state machine for inspecting/installing/removing the app CLI shim.
 * @returns Current status, message, busy flag, and stable command actions.
 * @example const cliCommand = useCliCommandControl()
 */
function useCliCommandControl(): CliCommandControlState {
  const [status, setStatus] = useState<CliCommandStatus | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const [isBusy, setIsBusy] = useState<boolean>(false)

  useInitialEffect(() => {
    let cancelled = false

    window.electron.cliCommand
      .getStatus()
      .then((nextStatus) => {
        // cancelled is boolean.
        return match(cancelled)
          .with(true, () => undefined)
          .with(false, () => {
            setStatus(nextStatus)
            setMessage(null)
          })
          .exhaustive()
      })
      .catch(() => {
        // cancelled is boolean.
        return match(cancelled)
          .with(true, () => undefined)
          .with(false, () => {
            setMessage('Could not read command status.')
          })
          .exhaustive()
      })

    return (): void => {
      cancelled = true
    }
  })

  const install = (): void => {
    setIsBusy(true)
    setMessage(null)
    void window.electron.cliCommand
      .install()
      .then((result) => {
        setStatus(result.status)
        setMessage(result.message)
      })
      .catch(() => {
        setMessage('Could not install command.')
      })
      .finally(() => {
        setIsBusy(false)
      })
  }

  const remove = (): void => {
    setIsBusy(true)
    setMessage(null)
    void window.electron.cliCommand
      .remove()
      .then((result) => {
        setStatus(result.status)
        setMessage(result.message)
      })
      .catch(() => {
        setMessage('Could not remove command.')
      })
      .finally(() => {
        setIsBusy(false)
      })
  }

  return { status, message, isBusy, install, remove }
}

/**
 * General settings pane.
 *
 * Currently ships:
 *  - "Default tab when opening a skill" (existing).
 *  - "Preferred terminal" — which macOS terminal "Open in Terminal" launches.
 *    `'custom'` reveals a free-form input that's persisted as
 *    `customTerminalAppName`.
 *
 * Dispatch flow on change (mirrors `defaultSkillTab`):
 *  1. Local optimistic dispatch via `useUpdateSettings` for instant feedback.
 *  2. IPC `settings:set` — main writes JSON atomically + broadcasts
 *     `settings:changed` to every window.
 *
 * The custom-app-name input intentionally does NOT fire IPC on every
 * keystroke. We commit on `blur` (focus leaves the field) so an atomic
 * disk write doesn't happen on each keypress — that would be a footgun
 * for users typing slowly and would also fan out a `settings:changed`
 * broadcast to every open window per character.
 */
export const General = function General(): React.ReactElement {
  const settings = useAppSelector((state) => state.settings)
  const updateSettings = useUpdateSettings()
  const {
    status: cliCommandStatus,
    message: cliCommandMessage,
    isBusy: isCliCommandBusy,
    install: installCliCommand,
    remove: removeCliCommand,
  } = useCliCommandControl()

  // Local mirror of the custom name field so users can type without
  // committing on every keystroke. Initial value is whatever's in settings
  // (which itself was last committed via blur). Reset implicitly on
  // re-mount; explicit reset on settings change isn't needed because the
  // field is only visible while preferredTerminal === 'custom'.
  const [customNameDraft, setCustomNameDraft] = useState<string>(
    settings.customTerminalAppName ?? '',
  )

  const handleDefaultTabChange = (
    nextTab: Settings['defaultSkillTab'],
  ): void => {
    updateSettings({ defaultSkillTab: nextTab })
  }

  const handlePreferredTerminalChange = (
    e: React.ChangeEvent<HTMLSelectElement>,
  ): void => {
    // `find` infers `TerminalAppId | undefined` from the readonly tuple, so
    // the IPC dispatcher is narrowed without an `as` cast. The IPC schema
    // (`z.enum(TERMINAL_APP_IDS)`) is the real trust boundary — this filter
    // is only here so a tampered DOM can't tunnel a bad string in.
    const next = TERMINAL_APP_IDS.find((id) => id === e.target.value)
    // next is TerminalAppId | undefined.
    return match(next)
      .with(undefined, () => undefined)
      .with(
        'terminal',
        'iterm',
        'warp',
        'ghostty',
        'alacritty',
        'kitty',
        'wezterm',
        'custom',
        () => {
          updateSettings({ preferredTerminal: next })
        },
      )
      .exhaustive()
  }

  /**
   * Commit the trimmed draft on blur. Empty string after trim → skip the
   * IPC call (keeps prior value) so leaving the field blank doesn't wipe
   * what the user previously saved. Same trim/min(1) guard as the Zod
   * schema so the renderer never asks main to write a value that the
   * schema would reject.
   */
  const handleCustomNameChange = (
    e: React.ChangeEvent<HTMLInputElement>,
  ): void => {
    setCustomNameDraft(e.target.value)
  }

  const handleCustomNameBlur = (): void => {
    const trimmed = customNameDraft.trim()
    if (trimmed === '') return
    if (trimmed === settings.customTerminalAppName) return
    updateSettings({ customTerminalAppName: trimmed })
  }

  const isCustom = settings.preferredTerminal === 'custom'
  const isDraftBlank = customNameDraft.trim() === ''

  /**
   * Tracks whether the main window is currently alive — Settings can
   * outlive it on macOS (window-all-closed keeps the app running). When
   * absent, `window:getMainBounds` resolves to `null`, so capturing the
   * "current size" is impossible. Reflected in the button's disabled
   * state + a small explanatory message so the click never silently no-ops.
   *
   * Default `true` is optimistic: the common case (Cmd+, from main window)
   * has the main window present at mount. The probe in the effect below
   * corrects to `false` only when the IPC actually returns null.
   */
  const [isMainWindowAvailable, setIsMainWindowAvailable] =
    useState<boolean>(true)

  useInitialEffect(() => {
    let cancelled = false
    // Attach `.catch` explicitly — `void promise.then(...)` only suppresses
    // TypeScript's "promise not handled" hint, it does NOT silence a real
    // runtime rejection. If the IPC channel disconnects mid-call we want
    // the button to fall back to disabled rather than logging an
    // unhandled-promise warning to the renderer console.
    window.electron.window
      .getMainBounds()
      .then((bounds) => {
        // cancelled is boolean.
        return match(cancelled)
          .with(true, () => undefined)
          .with(false, () => {
            setIsMainWindowAvailable(bounds !== null)
          })
          .exhaustive()
      })
      .catch(() => {
        // cancelled is boolean.
        return match(cancelled)
          .with(true, () => undefined)
          .with(false, () => {
            setIsMainWindowAvailable(false)
          })
          .exhaustive()
      })
    return (): void => {
      cancelled = true
    }
  })

  /**
   * Capture the live main-window bounds via IPC and persist them.
   * `getMainBounds()` resolves to `null` when the main window has been
   * closed (Settings can outlive it on macOS) — flip the availability
   * flag so the button's disabled state + inline message kick in instead
   * of failing silently. Disk write only happens on a real bounds value.
   */
  const handleSaveCurrentSize = async (): Promise<void> => {
    try {
      const bounds = await window.electron.window.getMainBounds()
      if (bounds === null) {
        setIsMainWindowAvailable(false)
        return
      }
      updateSettings({ windowSize: bounds })
    } catch {
      setIsMainWindowAvailable(false)
    }
  }

  const handleSaveCurrentSizeClick = (): void => {
    void handleSaveCurrentSize()
  }

  const handleResetWindowSize = (): void => {
    // `undefined` removes the persisted size; on next launch the main
    // window falls back to the default 1200×800 + maximize() behavior.
    updateSettings({ windowSize: undefined })
  }

  const persistedWindowSize = settings.windowSize
  const hasCustomWindowSize = persistedWindowSize !== undefined
  const isCliCommandInstalled = cliCommandStatus?.status === 'installed'
  const isCliCommandBlocked = cliCommandStatus?.status === 'blocked'
  const isCliCommandUnknown = cliCommandStatus === null
  // isCliCommandInstalled is boolean.
  const CliCommandButtonIcon = match(isCliCommandInstalled)
    .with(true, () => Trash2)
    .with(false, () => Terminal)
    .exhaustive()
  // isCliCommandInstalled is boolean.
  const cliCommandButtonLabel = match(isCliCommandInstalled)
    .with(true, () => 'Remove command')
    .with(false, () => 'Install command')
    .exhaustive()
  const cliCommandStatusMessage =
    cliCommandMessage ?? cliCommandStatus?.message ?? 'Checking command status…'

  const handleCliCommandClick = (): void => {
    // Installed state maps the same row to removal; every other actionable
    // state installs the managed shim.
    // isCliCommandInstalled is boolean.
    return match(isCliCommandInstalled)
      .with(true, () => {
        removeCliCommand()
        return
      })
      .with(false, () => {
        installCliCommand()
      })
      .exhaustive()
  }

  return (
    <SectionFrame title="General" description="Settings for the whole app.">
      <SectionRow
        label="Default tab when opening a skill"
        description="The tab that opens first when you select a skill."
      >
        <SegmentedControl
          aria-label="Default tab when opening a skill"
          size="sm"
          value={settings.defaultSkillTab}
          onValueChange={handleDefaultTabChange}
          options={DEFAULT_TAB_OPTIONS}
        />
      </SectionRow>

      <SectionRow
        label="Preferred terminal"
        description='Which app "Open in Terminal" launches for skill folders.'
      >
        <div className="flex flex-col gap-2">
          {/* Native <select> instead of shadcn — fewer deps, native macOS */}
          {/* popover menu, free type-to-search and arrow-key nav. */}
          <SettingsSelect
            value={settings.preferredTerminal}
            onChange={handlePreferredTerminalChange}
            aria-label="Preferred terminal"
          >
            {TERMINAL_APP_IDS.map((id) => (
              <option key={id} value={id}>
                {TERMINAL_APP_UI_LABELS[id]}
              </option>
            ))}
          </SettingsSelect>

          {isCustom && (
            <div className="flex flex-col gap-1">
              <Input
                type="text"
                value={customNameDraft}
                onChange={handleCustomNameChange}
                onBlur={handleCustomNameBlur}
                placeholder="e.g. Hyper"
                maxLength={CUSTOM_APP_NAME_MAX_LENGTH}
                aria-label="Custom terminal app name"
                className="min-w-56"
              />

              {
                // isDraftBlank is boolean.
                match(isDraftBlank)
                  .with(true, () => (
                    <p className="text-settings-description text-muted-foreground">
                      Enter the macOS app name (e.g. <code>Hyper</code>). The
                      app must be installed in <code>/Applications</code>.
                    </p>
                  ))
                  .with(false, () => (
                    <p className="text-settings-description text-muted-foreground">
                      Saved when you click outside the field.
                    </p>
                  ))
                  .exhaustive()
              }
            </div>
          )}

          {/* Footnote disclosure: some terminals (Warp Stable, Ghostty) */}
          {/* don't honor `cwd` from the macOS `open -a` flag and may */}
          {/* launch at $HOME instead of the requested folder. We can't */}
          {/* fix that from our side — surface it so the user isn't surprised. */}
          <p className="text-settings-description text-muted-foreground">
            Some terminals (Warp, Ghostty) may open your home folder instead of
            the skill folder.
          </p>
        </div>
      </SectionRow>

      <SectionRow
        label="Startup window size"
        description="The size of the main window when the app starts. A saved size that does not fit the display gets smaller."
      >
        <div className="flex flex-col gap-2">
          <p
            className="text-sm tabular-nums"
            aria-label="Current saved startup window size"
          >
            {hasCustomWindowSize
              ? `Set to ${persistedWindowSize.width} × ${persistedWindowSize.height} px`
              : 'Set to maximized (default)'}
          </p>
          <div className="flex items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={handleSaveCurrentSizeClick}
              disabled={!isMainWindowAvailable}
            >
              Use current window size
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={handleResetWindowSize}
              disabled={!hasCustomWindowSize}
            >
              Reset to default
            </Button>
          </div>
          {
            // isMainWindowAvailable is boolean.
            match(isMainWindowAvailable)
              .with(false, () => (
                <p className="text-settings-description text-muted-foreground">
                  The main window is closed. Open it, then reopen Settings to
                  use its size.
                </p>
              ))
              .with(true, () => null)
              .exhaustive()
          }
          <p className="text-settings-description text-muted-foreground">
            Applies the next time the app starts.
          </p>
        </div>
      </SectionRow>

      <SectionRow
        label="Command line command"
        description="Adds a command that opens Skills Desktop from a terminal."
      >
        <div className="flex flex-col gap-2">
          <p className="text-sm">
            Run <code>skills-desktop</code> in a terminal.
          </p>
          <div className="flex items-center gap-2">
            <Button
              type="button"
              // isCliCommandInstalled is boolean.
              variant={match(isCliCommandInstalled)
                .returnType<
                  | 'default'
                  | 'link'
                  | 'destructive'
                  | 'outline'
                  | 'secondary'
                  | 'ghost'
                  | null
                  | undefined
                >()
                .with(true, () => 'destructive')
                .with(false, () => 'outline')
                .exhaustive()}
              size="sm"
              onClick={handleCliCommandClick}
              disabled={
                isCliCommandBusy || isCliCommandUnknown || isCliCommandBlocked
              }
            >
              <CliCommandButtonIcon className="h-3.5 w-3.5" />
              {cliCommandButtonLabel}
            </Button>
            {
              // isCliCommandBusy is boolean.
              match(isCliCommandBusy)
                .with(true, () => (
                  <span className="text-settings-description text-muted-foreground">
                    Working…
                  </span>
                ))
                .with(false, () => null)
                .exhaustive()
            }
          </div>
          <p
            className="text-settings-description text-muted-foreground"
            aria-label="Command line command status"
          >
            {cliCommandStatusMessage}
          </p>
          {
            // cliCommandStatus is CliCommandStatus | null.
            match(cliCommandStatus)
              .with(P.nonNullable, (cliCommandStatus) => (
                <p className="text-settings-description text-muted-foreground">
                  Path: <code>{cliCommandStatus.commandPath}</code>
                </p>
              ))
              .with(null, () => null)
              .exhaustive()
          }
        </div>
      </SectionRow>
    </SectionFrame>
  )
}
