import { Info, Keyboard, Palette, SlidersHorizontal, Users } from 'lucide-react'
import type React from 'react'
import { useState } from 'react'
import { match } from 'ts-pattern'

import { AppToaster } from '@/renderer/src/components/AppToaster'
import { ScrollArea } from '@/renderer/src/components/ui/scroll-area'
import { useBackgroundSnapshot } from '@/renderer/src/hooks/useBackgroundSnapshot'
import { useSettingsSync } from '@/renderer/src/hooks/useSettingsSync'
import { cn } from '@/renderer/src/lib/utils'

import { About } from './sections/About'
import { Agents } from './sections/Agents'
import { Appearance } from './sections/Appearance'
import { General } from './sections/General'
import { Keybindings } from './sections/Keybindings'

/**
 * Static nav definition. Keep order = visual order so the array is also the
 * tab order — no separate ordering layer to maintain. Lucide icons match the
 * sidebar's existing iconography (single-stroke, 16×16 default).
 *
 * `as const satisfies …` keeps `id` literal-typed (so `Section` below can be
 * a strict union) while still validating the shape of every entry. Adding a
 * new section here automatically widens `Section` — no second list to
 * maintain.
 */
const NAV_ITEMS = [
  { id: 'general', label: 'General', icon: SlidersHorizontal },
  { id: 'appearance', label: 'Appearance', icon: Palette },
  { id: 'agents', label: 'Agents', icon: Users },
  { id: 'keybindings', label: 'Keybindings', icon: Keyboard },
  { id: 'about', label: 'About', icon: Info },
] as const satisfies ReadonlyArray<{
  id: string
  label: string
  icon: React.ComponentType<{ className?: string }>
}>

type Section = (typeof NAV_ITEMS)[number]['id']

/**
 * Top-level Settings window component.
 *
 * Layout: 200px left nav rail + scrollable right pane (Inkdrop-style).
 * The active-section state is local — Settings is a single window that
 * doesn't deep-link to specific sections (yet), so persisting selection
 * across opens isn't worth the IPC round-trip.
 *
 * `useSettingsSync()` runs once on mount: pulls a snapshot via
 * `settings:get`, then subscribes to `settings:changed` so a save in
 * the main window propagates here without polling. Same hook the main
 * window uses — single source of truth for sync logic.
 */
export const SettingsApp = function SettingsApp(): React.ReactElement {
  useSettingsSync()
  useBackgroundSnapshot()

  const [activeSection, setActiveSection] = useState<Section>('general')

  return (
    <div className="opaque-surface relative flex h-screen bg-background text-foreground window-glow">
      {/* Hidden titlebar leaves full-size content; this keeps a native drag target without drawing a header. */}
      <div
        aria-hidden="true"
        className="absolute inset-x-0 top-0 h-12 drag-region"
      />

      <nav
        aria-label="Settings sections"
        className="w-50 shrink-0 border-r border-border bg-sidebar/30 pt-14 pb-4"
      >
        <ul className="flex flex-col gap-0.5 px-2">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon
            const isActive = activeSection === item.id
            return (
              <li key={item.id}>
                <button
                  type="button"
                  // isActive is boolean.
                  aria-current={match(isActive)
                    .returnType<
                      | boolean
                      | 'date'
                      | 'true'
                      | 'false'
                      | 'time'
                      | 'page'
                      | 'step'
                      | 'location'
                      | undefined
                    >()
                    .with(true, () => 'page')
                    .with(false, () => undefined)
                    .exhaustive()}
                  onClick={() => setActiveSection(item.id)}
                  className={cn(
                    'flex w-full items-center gap-2 rounded-md px-3 py-2 text-sm font-medium transition-colors',
                    // isActive is boolean.
                    match(isActive)
                      .with(true, () => 'bg-accent text-accent-foreground')
                      .with(
                        false,
                        () =>
                          'text-muted-foreground hover:bg-accent/50 hover:text-foreground',
                      )
                      .exhaustive(),
                  )}
                >
                  <Icon className="h-4 w-4" />
                  <span>{item.label}</span>
                </button>
              </li>
            )
          })}
        </ul>
      </nav>
      <ScrollArea className="flex-1">
        <div className="px-8 pt-14 pb-6">
          {match(activeSection)
            .with('general', () => <General />)
            .with('appearance', () => <Appearance />)
            .with('agents', () => <Agents />)
            .with('keybindings', () => <Keybindings />)
            .with('about', () => <About />)
            .exhaustive()}
        </div>
      </ScrollArea>
      <AppToaster />
    </div>
  )
}
