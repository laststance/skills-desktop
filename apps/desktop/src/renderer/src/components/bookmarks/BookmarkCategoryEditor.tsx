import { Check } from 'lucide-react'
import { useId, useState } from 'react'
import { match, P } from 'ts-pattern'

import { Button } from '@/renderer/src/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/renderer/src/components/ui/dialog'
import { Input } from '@/renderer/src/components/ui/input'
import {
  bookmarkSwatch,
  categoryNameError,
  type BookmarkCategory,
} from '@/renderer/src/redux/bookmarkCategories'
import { useAppDispatch, useAppSelector } from '@/renderer/src/redux/hooks'
import {
  deleteBookmarkCategory,
  saveBookmarkCategory,
  selectBookmarkCategories,
  selectBookmarkItems,
} from '@/renderer/src/redux/slices/bookmarkSlice'
import { setBookmarkCategoryDeleteConfirmation } from '@/renderer/src/redux/slices/uiSlice'
import { COLOR_PRESET_NAMES, THEME_PRESETS } from '@/shared/constants'
import { toBookmarkCategoryId } from '@/shared/types'
import type { SkillName } from '@/shared/types'

interface EditorProps {
  skillName: SkillName
  category?: BookmarkCategory
  confirming: boolean
  onClose: () => void
  apply: (change: () => void) => void
  restoreFocus: (event: Event) => void
}

/** Edit a draft privately until Apply, and confirm deletion only when assignments would be cleared.
 * @example <BookmarkCategoryEditor skillName={name} category={category} confirming={false} onClose={close} apply={apply} restoreFocus={restore} />
 */
export function BookmarkCategoryEditor({
  skillName,
  category,
  confirming,
  onClose,
  apply,
  restoreFocus,
}: EditorProps) {
  const dispatch = useAppDispatch()
  const categories = useAppSelector(selectBookmarkCategories)
  const usage = useAppSelector((state) =>
    // category is BookmarkCategory | undefined.
    match(category)
      .with(
        P.nonNullable,
        (category) =>
          selectBookmarkItems(state).filter(
            (item) => item.categoryId === category.id,
          ).length,
      )
      .with(undefined, () => 0)
      .exhaustive(),
  )
  const [name, setName] = useState(category?.name ?? '')
  const [color, setColor] = useState(category?.color ?? 'blue')
  const selectedSwatch = bookmarkSwatch(color)
  const [error, setError] = useState<string>()
  const field = useId()
  function save(event: React.FormEvent): void {
    event.preventDefault()
    const invalid = categoryNameError(name, categories, category?.id)
    // invalid is string | undefined.
    return match(invalid)
      .with(undefined, '', () => {
        apply(() =>
          dispatch(
            saveBookmarkCategory({
              category: {
                id: category?.id ?? toBookmarkCategoryId(crypto.randomUUID()),
                name,
                color,
              },
              // category is BookmarkCategory | undefined.
              createFor: match(category)
                .with(P.nonNullable, () => undefined)
                .with(undefined, () => skillName)
                .exhaustive(),
            }),
          ),
        )
        onClose()
      })
      .with(P.string, (invalid) => {
        setError(invalid)
        return
      })
      .exhaustive()
  }
  function remove(): void {
    // category is BookmarkCategory | undefined.
    return match(category)
      .with(undefined, () => undefined)
      .with(P.nonNullable, (category) => {
        if (usage && !confirming) {
          dispatch(setBookmarkCategoryDeleteConfirmation(true))
          return
        }
        apply(() => dispatch(deleteBookmarkCategory(category.id)))
        onClose()
      })
      .exhaustive()
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose()
      }}
    >
      <DialogContent
        className="max-w-sm"
        onCloseAutoFocus={restoreFocus}
        // Keep keys pressed in the editor away from the list's shortcuts.
        onKeyDown={(event) => event.stopPropagation()}
        onClick={(event) => event.stopPropagation()}
        onPointerDown={(event) => event.stopPropagation()}
      >
        <DialogHeader>
          <DialogTitle>
            {
              // confirming is boolean.
              // category is BookmarkCategory | undefined.
              match(confirming)
                .with(true, () => 'Delete category?')
                .with(false, () =>
                  match(category)
                    .with(P.nonNullable, () => 'Edit category')
                    .with(undefined, () => 'New category')
                    .exhaustive(),
                )
                .exhaustive()
            }
          </DialogTitle>
          <DialogDescription
            // confirming is boolean.
            className={match(confirming)
              .with(true, () => '')
              .with(false, () => 'sr-only')
              .exhaustive()}
          >
            {
              // confirming is boolean.
              match(confirming)
                .with(
                  true,
                  () =>
                    `Deleting ${category?.name} makes ${usage} ${usage === 1 ? 'bookmark' : 'bookmarks'} uncategorized. Your bookmarks will stay saved.`,
                )
                .with(false, () => 'Choose a category name and color.')
                .exhaustive()
            }
          </DialogDescription>
        </DialogHeader>
        {confirming ? (
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() =>
                dispatch(setBookmarkCategoryDeleteConfirmation(false))
              }
            >
              Cancel
            </Button>
            <Button variant="destructive" onClick={remove}>
              Delete category
            </Button>
          </DialogFooter>
        ) : (
          <form onSubmit={save} className="grid gap-4">
            <div className="grid gap-1">
              <label htmlFor={field} className="text-sm font-medium">
                Name
              </label>
              <Input
                id={field}
                value={name}
                onChange={(event) => {
                  setName(event.target.value)
                  setError(undefined)
                }}
                aria-invalid={Boolean(error)}
                // error is string | undefined.
                aria-describedby={match(error)
                  .with(undefined, '', () => undefined)
                  .with(P.string, () => field + '-error')
                  .exhaustive()}
                autoComplete="off"
              />
              {
                // error is string | undefined.
                match(error)
                  .with(undefined, '', () => null)
                  .with(P.string, (error) => (
                    <p
                      id={field + '-error'}
                      role="alert"
                      className="text-xs text-destructive"
                    >
                      {error}
                    </p>
                  ))
                  .exhaustive()
              }
            </div>
            <fieldset>
              <legend className="mb-2 text-sm font-medium">Color</legend>
              <div className="grid grid-cols-6 gap-1">
                {COLOR_PRESET_NAMES.map((key) => (
                  <label
                    key={key}
                    title={THEME_PRESETS[key].label}
                    className="relative flex h-8 cursor-pointer items-center justify-center rounded-md hover:bg-muted has-focus-visible:ring-2 has-focus-visible:ring-ring"
                  >
                    <input
                      type="radio"
                      name={field + '-color'}
                      value={key}
                      aria-label={THEME_PRESETS[key].label}
                      className="absolute inset-0 z-10 m-0 size-full cursor-pointer opacity-0"
                      checked={selectedSwatch === key}
                      onChange={() => setColor(key)}
                      // A checked radio emits no change when the user explicitly chooses its fallback.
                      onClick={() => {
                        if (key === selectedSwatch && key !== color)
                          setColor(key)
                      }}
                    />
                    <span
                      className="flex size-5 items-center justify-center rounded-full"
                      style={{
                        backgroundColor: `oklch(0.65 0.16 ${THEME_PRESETS[key].hue})`,
                      }}
                    >
                      {selectedSwatch === key && (
                        <Check
                          className="size-3 text-black"
                          aria-hidden="true"
                        />
                      )}
                    </span>
                  </label>
                ))}
              </div>
            </fieldset>
            <DialogFooter>
              {
                // category is BookmarkCategory | undefined.
                match(category)
                  .with(P.nonNullable, () => (
                    <Button
                      type="button"
                      variant="ghost"
                      onClick={remove}
                      className="mr-auto text-destructive"
                    >
                      Delete category
                    </Button>
                  ))
                  .with(undefined, () => null)
                  .exhaustive()
              }
              <Button type="button" variant="outline" onClick={onClose}>
                Cancel
              </Button>
              <Button type="submit">Apply</Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  )
}
