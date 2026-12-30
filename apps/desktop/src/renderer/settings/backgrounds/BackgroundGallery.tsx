import { isDefinedError } from '@orpc/client'
import { UNSPLASH_QUERY_MAX_LENGTH } from '@skills-desktop/unsplash-contract'
import { useQuery } from '@tanstack/react-query'
import { Crop, Loader2, RefreshCw, Upload, X } from 'lucide-react'
import { useRef, useState, type ReactElement } from 'react'
import { match, P } from 'ts-pattern'

import { DestructiveConfirmDialog } from '@/renderer/src/components/shared/DestructiveConfirmDialog'
import { Button } from '@/renderer/src/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/renderer/src/components/ui/dialog'
import {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from '@/renderer/src/components/ui/tabs'
import { useOnlineStatus } from '@/renderer/src/hooks/useOnlineStatus'
import { useAppSelector, useAppStore } from '@/renderer/src/redux/hooks'
import {
  selectBackgroundGallery,
  setBackgroundUploadRemoval,
} from '@/renderer/src/redux/slices/uiSlice'
import { backgroundSourceKey } from '@/renderer/src/utils/backgroundSourceKey'
import type { BackgroundSnapshot } from '@/shared/backgrounds'
import type { Settings } from '@/shared/settings'

import { BackgroundCropEditor } from './BackgroundCropEditor'
import { BackgroundPhotoGrid } from './BackgroundPhotoGrid'
import type { useBackgroundGallery } from './useBackgroundGallery'
import { useUnsplashGallery } from './useUnsplashGallery'
import { areBackgroundCropsEqual } from './utils/areBackgroundCropsEqual'
import { backgroundCropQuality } from './utils/backgroundCropQuality'
import { backgroundErrorMessage } from './utils/backgroundErrorMessage'

const SOURCE_TABS = [
  { value: 'builtin', label: 'Built-in' },
  { value: 'unsplash', label: 'Unsplash' },
  { value: 'upload', label: 'Your images' },
] as const
interface GalleryProps {
  gallery: ReturnType<typeof useBackgroundGallery>
  snapshot: BackgroundSnapshot
  settings: Settings
}

/** Presents Gallery A or Crop A in one opaque dialog; only accepted Apply changes the workspace.
 * @returns Fixed header/actions and one bounded central scrolling region.
 * @example <BackgroundGallery gallery={gallery} snapshot={snapshot} settings={settings} />
 */
export function BackgroundGallery(props: GalleryProps): ReactElement {
  const { gallery, snapshot } = props
  const source = gallery.draft?.preview.source
  const sourceUnavailable =
    source?.kind === 'upload' &&
    !props.settings.background.uploads.some(
      (upload) => upload.id === source.uploadId,
    )
  const operation = snapshot.operation
  const matchesDraft = Boolean(
    operation &&
    gallery.draft &&
    backgroundSourceKey(
      // operation.status is 'applying' | 'succeeded' | 'failed' | 'superseded'.
      match(operation)
        .with(
          { status: 'succeeded' },
          (operation) => snapshot.display?.selection.source ?? operation.source,
        )
        .with(
          { status: 'applying' },
          { status: 'failed' },
          { status: 'superseded' },
          (operation) => operation.source,
        )
        .exhaustive(),
    ) === backgroundSourceKey(gallery.draft.preview.source) &&
    operation.aspect === gallery.draft.aspect &&
    areBackgroundCropsEqual(operation.crop, gallery.draft.crop),
  )
  const busy =
    gallery.starting || (matchesDraft && operation?.status === 'applying')
  const accepted =
    gallery.starting || (matchesDraft && operation?.status !== 'superseded')
  const closeView = (): void => {
    // gallery.view is 'gallery' | 'crop', accepted is boolean.
    match([gallery.view, accepted])
      .with(['crop', false], () => {
        gallery.cancelCrop()
      })
      .with(['gallery', P._], ['crop', true], () => {
        gallery.close()
      })
      .exhaustive()
  }
  const failed =
    matchesDraft && operation?.status === 'failed' ? operation : null
  const status = gallery.starting
    ? 'Starting…'
    : operation?.status === 'applying'
      ? 'Applying background… You can close Settings. Applying will continue.'
      : (failed?.error.message ?? gallery.error)

  return (
    <Dialog
      open={gallery.open}
      onOpenChange={(open) => {
        // open is boolean.
        match(open)
          .with(false, () => {
            closeView()
          })
          .with(true, () => undefined)
          .exhaustive()
      }}
    >
      <DialogContent
        hideCloseButton
        // gallery.view is 'gallery' | 'crop'.
        className={`background-gallery-dialog no-drag flex w-[calc(100vw-32px)] max-w-180 flex-col gap-0 overflow-hidden rounded-lg p-0 ${match(
          gallery.view,
        )
          .with('crop', () => 'h-[min(540px,calc(100vh-32px))]')
          .with('gallery', () => 'h-[min(520px,calc(100vh-32px))]')
          .exhaustive()}`}
        onCloseAutoFocus={(event) => {
          event.preventDefault()
          gallery.opener.current?.focus()
        }}
      >
        <DialogHeader className="flex-row items-center justify-between space-y-0 gap-3 border-b px-4 py-3 text-left">
          <div className="min-w-0">
            <DialogTitle tabIndex={-1} className="text-base">
              {
                // gallery.view is 'gallery' | 'crop'.
                match(gallery.view)
                  .with('crop', () => 'Crop background')
                  .with('gallery', () => 'Choose background')
                  .exhaustive()
              }
            </DialogTitle>
            <DialogDescription
              // gallery.view is 'gallery' | 'crop'.
              className={match(gallery.view)
                .with('crop', () => 'mt-1 truncate text-settings-description')
                .with('gallery', () => 'sr-only')
                .exhaustive()}
            >
              {
                // gallery.view is 'gallery' | 'crop'.
                match(gallery.view)
                  .with(
                    'crop',
                    () => gallery.draft?.preview.title ?? 'Loading image…',
                  )
                  .with(
                    'gallery',
                    () =>
                      'Select a draft, crop if needed, then apply it to your workspace.',
                  )
                  .exhaustive()
              }
            </DialogDescription>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            {
              // gallery.view is 'gallery' | 'crop'.
              match(gallery.view)
                .with('gallery', () => (
                  <Button
                    variant="outline"
                    disabled={gallery.checking || gallery.starting}
                    onClick={() => void gallery.importImage()}
                  >
                    <Upload />
                    Upload image
                  </Button>
                ))
                .with('crop', () => null)
                .exhaustive()
            }
            <Button
              variant="ghost"
              size="icon"
              // accepted is boolean.
              aria-label={match(accepted)
                .with(true, () => 'Close')
                .with(false, () => 'Cancel')
                .exhaustive()}
              onClick={closeView}
            >
              <X />
            </Button>
          </div>
        </DialogHeader>
        <div role="status" className="shrink-0">
          {status || gallery.checking ? (
            <p className="border-b px-4 py-2 text-settings-description">
              {
                // gallery.checking is boolean.
                match(gallery.checking)
                  .with(true, () => 'Checking image…' as const)
                  .with(false, () => status)
                  .exhaustive()
              }
            </p>
          ) : null}
        </div>
        <div
          className="min-h-0 flex-1 flex-col"
          style={{
            // gallery.view is 'gallery' | 'crop'.
            display: match(gallery.view)
              .with('gallery', () => 'flex')
              .with('crop', () => 'none')
              .exhaustive(),
          }}
        >
          <BackgroundGalleryBrowser {...props} />
          <BackgroundGalleryFooter
            {...props}
            busy={busy}
            accepted={accepted}
            failed={Boolean(failed)}
            sourceUnavailable={sourceUnavailable}
          />
        </div>
        {
          // gallery.view is 'gallery' | 'crop', gallery.draft is BackgroundDraft | null.
          match(gallery)
            .with({ view: 'crop', draft: P.nonNullable }, (gallery) => (
              <BackgroundCropEditor
                key={gallery.session}
                draft={gallery.draft}
                busy={busy}
                accepted={accepted}
                sourceUnavailable={sourceUnavailable}
                onApply={(draft) => void gallery.apply(draft)}
                // accepted is boolean.
                onCancel={match(accepted)
                  .with(true, () => gallery.close)
                  .with(false, () => gallery.cancelCrop)
                  .exhaustive()}
              />
            ))
            .with(
              { view: 'gallery' },
              { view: 'crop', draft: null },
              () => null,
            )
            .exhaustive()
        }
      </DialogContent>
    </Dialog>
  )
}

/** Retains tab/search/scroll state while Crop is open and reuses native confirmation for owned uploads.
 * @returns Source tabs, remote search and the bounded result grid.
 * @example <BackgroundGalleryBrowser {...galleryProps} />
 */
function BackgroundGalleryBrowser({
  gallery,
  settings,
}: GalleryProps): ReactElement {
  const [tab, setTab] =
    useState<(typeof SOURCE_TABS)[number]['value']>('builtin')
  const { removing } = useAppSelector(selectBackgroundGallery)
  const store = useAppStore()
  const scrollPositions = useRef(new Map<string, number>())
  const catalog = useQuery({
    queryKey: ['background-catalog', settings.background.uploads],
    queryFn: async () => window.electron.backgrounds.list(),
    // Local images remain available while the remote provider is offline.
    networkMode: 'always',
    enabled: gallery.open,
    retry: false,
  })
  const online = useUnsplashGallery(gallery.open && tab === 'unsplash')
  // tab is 'builtin' | 'unsplash' | 'upload'.
  const items = match(tab)
    .with('unsplash', () => online.items)
    .with('builtin', () => catalog.data?.builtins ?? [])
    .with('upload', () => catalog.data?.uploads ?? [])
    .exhaustive()
  const appliedKey = backgroundSourceKey(settings.background.selected?.source)
  // tab is 'builtin' | 'unsplash' | 'upload'.
  const loading = match(tab)
    .with('unsplash', () => online.isPending && Boolean(online.query))
    .with('builtin', 'upload', () => catalog.isPending)
    .exhaustive()
  // tab is 'builtin' | 'unsplash' | 'upload'.
  const error = match(tab)
    .with('unsplash', () => online.error)
    .with('builtin', 'upload', () => catalog.error)
    .exhaustive()
  const retry = (): void => {
    // tab is 'builtin' | 'unsplash' | 'upload'.
    match(tab)
      .with('builtin', 'upload', () => {
        void catalog.refetch()
      })
      .with('unsplash', () => {
        // online.hasNextPage is boolean.
        match(online.hasNextPage)
          .with(true, () => {
            void online.loadMore()
          })
          .with(false, () => {
            void online.refresh()
          })
          .exhaustive()
      })
      .exhaustive()
  }
  const remove = (): void => {
    if (!removing || removing.busy || removing.item.source.kind !== 'upload')
      return
    const uploadId = removing.item.source.uploadId
    store.dispatch(setBackgroundUploadRemoval({ ...removing, busy: true }))
    const pendingRemoval = selectBackgroundGallery(store.getState()).removing
    void gallery
      .saveMutation(async () =>
        window.electron.backgrounds.removeUpload({ uploadId }),
      )
      .then(() => {
        // A closed gallery or newer confirmation owns newer state; this reply only finishes its own dialog.
        if (
          selectBackgroundGallery(store.getState()).removing === pendingRemoval
        )
          store.dispatch(setBackgroundUploadRemoval(null))
        void catalog.refetch()
      })
      .catch(() => {
        if (
          pendingRemoval &&
          selectBackgroundGallery(store.getState()).removing === pendingRemoval
        )
          store.dispatch(
            setBackgroundUploadRemoval({ ...pendingRemoval, busy: false }),
          )
      })
  }

  return (
    <>
      <Tabs
        value={tab}
        onValueChange={(value) => {
          const next = SOURCE_TABS.find((source) => source.value === value)
          if (next) {
            // next.value is 'builtin' | 'unsplash' | 'upload'.
            match(next.value)
              .with('unsplash', () => {
                online.open()
              })
              .with('builtin', 'upload', () => undefined)
              .exhaustive()
            setTab(next.value)
          }
        }}
        className="flex min-h-0 flex-1 flex-col"
      >
        <TabsList className="mx-4 my-3 grid shrink-0 grid-cols-3">
          {SOURCE_TABS.map((source) => (
            <TabsTrigger key={source.value} value={source.value}>
              {source.label}
            </TabsTrigger>
          ))}
        </TabsList>
        {
          // tab is 'builtin' | 'unsplash' | 'upload'.
          match(tab)
            .with('unsplash', () => (
              <div className="mb-3 flex shrink-0 items-center gap-2 px-4">
                <label className="sr-only" htmlFor="background-search">
                  Search Unsplash
                </label>
                <input
                  id="background-search"
                  type="search"
                  value={online.search}
                  maxLength={UNSPLASH_QUERY_MAX_LENGTH}
                  onChange={(event) =>
                    online.changeSearch(event.currentTarget.value)
                  }
                  className="h-8 min-w-0 flex-1 rounded-md border border-input bg-background px-3 text-sm focus-visible:outline focus-visible:outline-ring"
                  placeholder="Search Unsplash"
                />
                <Button
                  variant="outline"
                  size="icon"
                  aria-label="Refresh Unsplash"
                  disabled={online.isFetching || !online.query}
                  onClick={() => {
                    scrollPositions.current.set(`unsplash:${online.search}`, 0)
                    void online.refresh()
                  }}
                >
                  <RefreshCw
                    // online.isFetching is boolean.
                    className={match(online.isFetching)
                      .with(
                        true,
                        () => 'animate-spin motion-reduce:animate-none',
                      )
                      .with(false, () => undefined)
                      .exhaustive()}
                  />
                </Button>
              </div>
            ))
            .with('builtin', 'upload', () => null)
            .exhaustive()
        }
        {SOURCE_TABS.map((source) => (
          <TabsContent
            key={source.value}
            value={source.value}
            forceMount
            hidden={tab !== source.value}
            className="mt-0 flex min-h-0 flex-1 flex-col px-4 pb-2"
          >
            <div role="status" className="shrink-0">
              {tab === source.value && loading ? (
                <div className="flex min-h-20 items-center justify-center gap-2 text-sm text-muted-foreground">
                  <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" />
                  Loading photos…
                </div>
              ) : null}
            </div>
            {tab === source.value ? (
              <>
                {
                  // items is BackgroundCatalogItem[].
                  // loading is boolean, error is Error | null.
                  match(items)
                    .with([P._, ...P.array()], () => (
                      <BackgroundPhotoGrid
                        items={items}
                        selectedKey={backgroundSourceKey(
                          gallery.draft?.preview.source,
                        )}
                        appliedKey={appliedKey}
                        scope={`${tab}:${online.search}`}
                        active={gallery.open && gallery.view === 'gallery'}
                        scrollPositions={scrollPositions.current}
                        onSelect={(item) =>
                          void gallery.loadPreview(item.source)
                        }
                        onRemove={(item) =>
                          store.dispatch(
                            setBackgroundUploadRemoval({ item, busy: false }),
                          )
                        }
                        onEndReached={() => {
                          // tab is 'builtin' | 'unsplash' | 'upload', online.isError is boolean.
                          match([tab, online.isError])
                            .with(['unsplash', false], () => {
                              void online.loadMore()
                            })
                            .with(
                              [P.union('builtin', 'upload'), P._],
                              ['unsplash', true],
                              () => undefined,
                            )
                            .exhaustive()
                        }}
                      />
                    ))
                    .with([], () =>
                      match([loading, error])
                        .with([false, null], () => (
                          <p className="py-8 text-center text-sm text-muted-foreground">
                            {
                              // tab is 'builtin' | 'unsplash' | 'upload'.
                              match(tab)
                                .with(
                                  'upload',
                                  () =>
                                    'No uploaded images yet. Choose Upload image to add one.',
                                )
                                .with(
                                  'builtin',
                                  'unsplash',
                                  () =>
                                    'No photos found. Enter another search.',
                                )
                                .exhaustive()
                            }
                          </p>
                        ))
                        .with([true, P._], [false, P.nonNullable], () => null)
                        .exhaustive(),
                    )
                    .exhaustive()
                }
              </>
            ) : null}
            <BackgroundGalleryResults
              online={online}
              remote={tab === source.value && tab === 'unsplash'}
              error={tab === source.value ? error : null}
              retry={retry}
            />
          </TabsContent>
        ))}
      </Tabs>
      <BackgroundUploadRemoval
        removing={removing}
        appliedKey={appliedKey}
        onClose={() => store.dispatch(setBackgroundUploadRemoval(null))}
        onConfirm={remove}
      />
    </>
  )
}

/** Keeps loaded photos usable during network/quota errors and exposes keyboard pagination.
 * @returns Recoverable status, Retry or end-of-results indicator.
 * @example <BackgroundGalleryResults online={online} remote error={null} retry={retry} />
 */
function BackgroundGalleryResults({
  online,
  remote,
  error,
  retry,
}: {
  online: ReturnType<typeof useUnsplashGallery>
  remote: boolean
  error: Error | null
  retry: () => void
}): ReactElement {
  const connected = useOnlineStatus()
  const quota =
    remote &&
    isDefinedError(online.error) &&
    online.error.code === 'RATE_LIMITED'
      ? online.error.data.retryAfterSeconds
      : null
  return (
    <>
      <div role="status" className="shrink-0">
        {
          // error is Error | null.
          match(error)
            .with(P.nonNullable, (error) => (
              <div className="flex shrink-0 items-center justify-between gap-2 py-2 text-settings-description">
                <span>
                  {
                    // connected is boolean.
                    match(connected)
                      .with(true, () =>
                        backgroundErrorMessage(
                          error,
                          'Photos unavailable. Try again.',
                        ),
                      )
                      .with(
                        false,
                        () =>
                          'You are offline. Loaded photos are still available.',
                      )
                      .exhaustive()
                  }
                  {
                    // quota is number | null.
                    match(quota)
                      .with(
                        P.nonNullable,
                        (quota) => ` Try again in ${quota} seconds.`,
                      )
                      .with(null, () => '')
                      .exhaustive()
                  }
                </span>
                <Button variant="outline" size="sm" onClick={retry}>
                  Retry
                </Button>
              </div>
            ))
            .with(null, () => null)
            .exhaustive()
        }
      </div>
      {
        // remote is boolean, online.items is BackgroundCatalogItem[].
        match([remote, online.items])
          .with([true, [P._, ...P.array()]], () => (
            <div className="flex shrink-0 justify-center pt-2">
              {
                // online.hasNextPage is boolean.
                match(online.hasNextPage)
                  .with(true, () => (
                    <Button
                      variant="ghost"
                      size="sm"
                      disabled={online.isFetching}
                      onClick={() => void online.loadMore()}
                    >
                      {
                        // online.isFetchingNextPage is boolean.
                        match(online.isFetchingNextPage)
                          .with(true, () => 'Loading more…')
                          .with(false, () => 'Load more')
                          .exhaustive()
                      }
                    </Button>
                  ))
                  .with(false, () => (
                    <p className="py-1 text-settings-description text-muted-foreground">
                      You have reached the end.
                    </p>
                  ))
                  .exhaustive()
              }
            </div>
          ))
          .with([false, P._], [true, []], () => null)
          .exhaustive()
      }
    </>
  )
}

/** Separates draft, validity and Apply actions from the scrollable gallery so compact windows keep them reachable.
 * @returns Fixed Preview/Crop/Cancel/Apply footer with explicit invalid-source feedback.
 * @example <BackgroundGalleryFooter {...props} busy={false} accepted={false} failed={false} />
 */
function BackgroundGalleryFooter({
  gallery,
  busy,
  accepted,
  failed,
  sourceUnavailable,
}: GalleryProps & {
  busy: boolean
  accepted: boolean
  failed: boolean
  sourceUnavailable: boolean
}): ReactElement {
  // gallery.draft is BackgroundDraft | null.
  const quality = match(gallery.draft)
    .with(P.nonNullable, (draft) =>
      backgroundCropQuality(
        draft.preview.width,
        draft.preview.height,
        draft.crop,
      ),
    )
    .with(null, () => null)
    .exhaustive()
  // sourceUnavailable is boolean.
  const reason = match(sourceUnavailable)
    .with(true, () => 'This uploaded image was removed. Select another image.')
    .with(false, () => quality?.error)
    .exhaustive()
  return (
    <>
      <footer className="flex shrink-0 items-center justify-between gap-3 border-t px-4 py-3">
        <div className="flex min-w-0 items-center gap-2">
          <span
            className="min-w-0 truncate text-xs"
            title={gallery.draft?.preview.title}
          >
            Preview: {gallery.draft?.preview.title ?? 'Select an image'}
          </span>
          <Button
            variant="outline"
            size="sm"
            disabled={
              !gallery.draft || gallery.checking || busy || sourceUnavailable
            }
            onClick={gallery.editCrop}
          >
            <Crop />
            Crop
          </Button>
        </div>
        <div className="flex shrink-0 gap-2">
          <Button variant="outline" onClick={gallery.close}>
            {
              // accepted is boolean.
              match(accepted)
                .with(true, () => 'Close')
                .with(false, () => 'Cancel')
                .exhaustive()
            }
          </Button>
          <Button
            disabled={
              !gallery.draft || gallery.checking || busy || Boolean(reason)
            }
            // reason is string | null | undefined.
            aria-describedby={match(reason)
              .with(P.nullish, '', () => undefined)
              .with(P.string, () => 'background-draft-error')
              .exhaustive()}
            onClick={() => void gallery.apply()}
          >
            {
              // failed is boolean.
              match(failed)
                .with(true, () => 'Retry Apply')
                .with(false, () => 'Apply background')
                .exhaustive()
            }
          </Button>
        </div>
      </footer>
      <div id="background-draft-error" role="status" className="shrink-0">
        {
          // reason is string | null | undefined.
          match(reason)
            .with(P.nullish, '', () => null)
            .with(P.string, (reason) => (
              <p className="shrink-0 px-4 pb-2 text-settings-description text-destructive">
                {reason}
              </p>
            ))
            .exhaustive()
        }
      </div>
    </>
  )
}

/** Names app-owned deletion scope before the shared destructive confirmation executes.
 * @returns Upload removal confirmation with current-background disclosure.
 * @example <BackgroundUploadRemoval removing={null} appliedKey="" onClose={close} onConfirm={remove} />
 */
function BackgroundUploadRemoval({
  removing,
  appliedKey,
  onClose,
  onConfirm,
}: {
  removing: ReturnType<typeof selectBackgroundGallery>['removing']
  appliedKey: string
  onClose: () => void
  onConfirm: () => void
}): ReactElement {
  return (
    <DestructiveConfirmDialog
      open={Boolean(removing)}
      loading={removing?.busy ?? false}
      title="Remove uploaded image?"
      description={
        <>
          {`Remove the app-owned copy of “${removing?.item.title ?? ''}”. Your external original is untouched.`}
          {removing && backgroundSourceKey(removing.item.source) === appliedKey
            ? ' This also clears the current background.'
            : ''}
        </>
      }
      onClose={() => {
        // removing?.busy is boolean | undefined.
        match(removing?.busy)
          .with(undefined, false, () => {
            onClose()
          })
          .with(true, () => undefined)
          .exhaustive()
      }}
      onConfirm={onConfirm}
    />
  )
}
