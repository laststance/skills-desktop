import { QueryClientProvider } from '@tanstack/react-query'
import { Crop, Image, Trash2 } from 'lucide-react'
import { useState, type ReactElement } from 'react'
import { match, P } from 'ts-pattern'

import { BackgroundCredit } from '@/renderer/src/components/background/BackgroundCredit'
import { BackgroundImage } from '@/renderer/src/components/background/BackgroundImage'
import { BackgroundImageRetry } from '@/renderer/src/components/background/BackgroundImageRetry'
import { SegmentedControl } from '@/renderer/src/components/shared/segmented-control'
import { Button } from '@/renderer/src/components/ui/button'
import { useBackgroundSnapshot } from '@/renderer/src/hooks/useBackgroundSnapshot'
import { useAppSelector } from '@/renderer/src/redux/hooks'
import { isBackgroundUnavailable } from '@/renderer/src/utils/isBackgroundUnavailable'
import type { BackgroundLayout } from '@/shared/backgrounds'
import { WINDOW_OPACITY_MAX_PERCENT } from '@/shared/constants'

import { SectionRow } from '../sections/SectionFrame'

import { BackgroundGallery } from './BackgroundGallery'
import { WINDOW_OPACITY_LABELS } from './constants'
import { backgroundQueryClient } from './query'
import { useBackgroundGallery } from './useBackgroundGallery'

const LAYOUT_OPTIONS: { value: BackgroundLayout; label: string }[] = [
  { value: 'fill', label: 'Fill' },
  { value: 'fit', label: 'Fit' },
  { value: 'tile', label: 'Tile' },
]

/** Adds the reviewed background controls to Appearance with one session-long remote query cache.
 * @returns Current background, library entry point and gallery dialog.
 * @example <BackgroundSettings />
 */
export function BackgroundSettings(): ReactElement {
  return (
    <QueryClientProvider client={backgroundQueryClient}>
      <BackgroundSettingsContent />
    </QueryClientProvider>
  )
}

/** Reads canonical background/opacity values; local operations merge only through Main's settings queue.
 * @returns Appearance controls and the independently opaque gallery.
 * @example <BackgroundSettingsContent />
 */
function BackgroundSettingsContent(): ReactElement {
  const settings = useAppSelector((state) => state.settings)
  const snapshot = useBackgroundSnapshot()
  const gallery = useBackgroundGallery(snapshot)
  const [previewState, setPreviewState] = useState({
    failedUrl: '',
    saving: false,
  })
  const display = snapshot.display
  // settings.windowOpacityMode is 'entire' | 'section'.
  const hidden = match(settings.windowOpacityMode)
    .with(
      'entire',
      () =>
        settings.windowBackgroundOpacityPercent === WINDOW_OPACITY_MAX_PERCENT,
    )
    .with('section', () =>
      [
        settings.leftSectionOpacityPercent,
        settings.centerSectionOpacityPercent,
        settings.rightSectionOpacityPercent,
      ].every((value) => value === WINDOW_OPACITY_MAX_PERCENT),
    )
    .exhaustive()
  const unavailable = isBackgroundUnavailable(
    snapshot,
    settings.background.selected,
    previewState.failedUrl,
  )
  const changeLayout = (layout: BackgroundLayout): void => {
    void gallery
      .saveMutation(async () => window.electron.backgrounds.setLayout(layout))
      .catch(() => undefined)
  }

  return (
    <SectionRow
      label="Background"
      description="Choose an image behind the main window's panes."
    >
      <div className="flex items-center gap-3">
        <div className="flex h-20 w-32 shrink-0 items-center justify-center overflow-hidden rounded-md border bg-muted">
          {
            // display is BackgroundDisplay | null.
            match(display)
              .with(P.nonNullable, (display) => (
                <BackgroundImage
                  display={display}
                  layout={settings.background.layout}
                  retryRevision={snapshot.displayRetryRevision}
                  onError={() =>
                    setPreviewState((current) => ({
                      ...current,
                      failedUrl: display.image.url,
                    }))
                  }
                  onLoad={() =>
                    setPreviewState((current) => ({
                      ...current,
                      failedUrl: '',
                    }))
                  }
                />
              ))
              .with(null, () => (
                <Image aria-hidden className="h-5 w-5 text-muted-foreground" />
              ))
              .exhaustive()
          }
        </div>
        <div className="min-w-0">
          <p className="truncate text-sm" title={display?.title}>
            {
              // settings.background.selected can be null.
              // unavailable is boolean.
              display?.title ??
                match(settings.background.selected)
                  .with(P.nonNullable, () =>
                    match(unavailable)
                      .with(true, () => 'Background unavailable')
                      .with(false, () => 'Loading background…')
                      .exhaustive(),
                  )
                  .with(null, () => 'No background image')
                  .exhaustive()
            }
          </p>
          <BackgroundCredit credit={display?.credit ?? null} />
          {/* -ml: the icon of the first ghost button lines up with the title. */}
          <div className="mt-2 -ml-2.5 flex gap-2">
            <Button
              variant="ghost"
              size="sm"
              disabled={!settings.background.selected}
              onClick={() => gallery.openGallery('crop')}
            >
              <Crop />
              Crop
            </Button>
            <Button
              variant="ghost"
              size="sm"
              disabled={
                previewState.saving ||
                (!settings.background.selected &&
                  snapshot.operation?.status !== 'applying')
              }
              onClick={() => {
                setPreviewState((current) => ({ ...current, saving: true }))
                void gallery
                  .saveMutation(async () => window.electron.backgrounds.clear())
                  .catch(() => undefined)
                  .finally(() =>
                    setPreviewState((current) => ({
                      ...current,
                      saving: false,
                    })),
                  )
              }}
            >
              <Trash2 />
              Clear
            </Button>
          </div>
        </div>
      </div>
      <Button
        className="mt-3"
        variant="outline"
        onClick={() => gallery.openGallery()}
      >
        Choose background
      </Button>
      <div role="status">
        {
          // unavailable is boolean.
          match(unavailable)
            .with(true, () => (
              <p className="mt-2 text-settings-description">
                Background unavailable. <BackgroundImageRetry />
              </p>
            ))
            .with(false, () => null)
            .exhaustive()
        }
      </div>
      {
        // settings.background.selected can be null, hidden is boolean.
        match([settings.background.selected, hidden])
          .with([P.nonNullable, true], () => (
            <p className="mt-2 text-settings-description text-muted-foreground">
              Hidden at 100% opacity.{' '}
              <Button
                variant="link"
                size="xs"
                // Inline in prose: match the sentence size, not the 13px button base.
                className="text-[length:inherit]"
                onClick={() =>
                  document
                    .querySelector<HTMLInputElement>(
                      // settings.windowOpacityMode is 'entire' | 'section'.
                      `input[aria-label="${
                        WINDOW_OPACITY_LABELS[
                          match(settings.windowOpacityMode)
                            .with(
                              'entire',
                              () => 'windowBackgroundOpacityPercent' as const,
                            )
                            .with(
                              'section',
                              () => 'leftSectionOpacityPercent' as const,
                            )
                            .exhaustive()
                        ]
                      }"]`,
                    )
                    ?.focus()
                }
              >
                Adjust opacity
              </Button>
            </p>
          ))
          .with([null, P._], [P.nonNullable, false], () => null)
          .exhaustive()
      }
      <div className="mt-4">
        <div className="mb-2 text-settings-description font-medium text-muted-foreground">
          Image layout
        </div>
        <SegmentedControl
          aria-label="Background image layout"
          size="sm"
          value={settings.background.layout}
          onValueChange={changeLayout}
          options={LAYOUT_OPTIONS}
        />
      </div>
      <BackgroundGallery
        gallery={gallery}
        snapshot={snapshot}
        settings={settings}
      />
    </SectionRow>
  )
}
