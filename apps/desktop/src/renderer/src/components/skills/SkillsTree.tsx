import { useFileTree, useFileTreeSelector } from '@pierre/trees/react'
import { ChevronRight, File, Folder, FolderOpen } from 'lucide-react'
import {
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
  type ReactElement,
} from 'react'
import { List, type RowComponentProps } from 'react-window'
import { match, P } from 'ts-pattern'

import { Checkbox } from '@/renderer/src/components/ui/checkbox'
import { useSkillFilesCache } from '@/renderer/src/hooks/SkillFilesProvider'
import { useCycleEffect } from '@/renderer/src/hooks/useCycleEffect'
import { useElementSize } from '@/renderer/src/hooks/useElementSize'
import { cn } from '@/renderer/src/lib/utils'
import { useAppDispatch, useAppSelector } from '@/renderer/src/redux/hooks'
import {
  selectBulkSelectableVisibleSkillNames,
  selectFilteredSkills,
  selectSelectedSkillNamesSet,
} from '@/renderer/src/redux/selectors'
import { selectIsProtected } from '@/renderer/src/redux/slices/protectionSlice'
import {
  fetchSkills,
  inspectSkillFile,
  selectIsBulkOpBusy,
  selectRange,
  selectSkill,
  toggleSelection,
} from '@/renderer/src/redux/slices/skillsSlice'
import { pluralize } from '@/renderer/src/utils/pluralize'
import {
  SKILL_COLUMN_END_INSET_PX,
  SKILL_COLUMN_GAP_PX,
} from '@/shared/constants'
import type { AbsolutePath, Skill } from '@/shared/types'

import {
  selectBookmarkName,
  selectCategoryForSkill,
} from '../../redux/slices/bookmarkSlice'
import { BookmarkCategoryLabel } from '../bookmarks/BookmarkCategoryLabel'
import { categoryAppearance } from '../bookmarks/categoryAppearance'

import { computeRangeSelection } from './bulkDeleteHelpers'
import {
  findFirstVisibleRow,
  findTreeRow,
  getRowTops,
  getSkillColumnCount,
  splitTreeColumns,
} from './skillColumns'
import {
  getBulkIneligibilityReason,
  getSkillItemVisibility,
} from './skillItemHelpers'
import { SkillTreeActions } from './SkillTreeActions'
import {
  buildSkillTree,
  getSkillTreeKey,
  skillTreeFileId,
  type SkillTreeNode,
} from './skillTreeModel'
import { useColumnAnchor } from './useColumnAnchor'

type TreeModel = ReturnType<typeof useFileTree>['model']
type TreeRow = ReturnType<TreeModel['getVisibleRows']>[number]
interface TreeRowProps {
  rows: readonly TreeRow[]
  nodes: ReadonlyMap<string, SkillTreeNode>
  idPrefix: string
  selectedKey: string | undefined
  currentFile: AbsolutePath | undefined
  checked: ReadonlySet<string>
  eligible: ReadonlySet<string>
  ambiguous: ReadonlySet<string>
  busy: boolean
  menu: string | null
  setMenu: (path: string | null) => void
  activate: (
    path: string,
    event?: Pick<MouseEvent, 'shiftKey' | 'metaKey' | 'ctrlKey'>,
  ) => void
  toggle: (path: string) => void
  check: (skill: Skill, shift: boolean) => void
  retry: (skill: Skill) => void
  canRetry: (skill: Skill) => boolean
}

/**
 * Pick the background of a Tree row from its state, for {@link SkillTreeRow}.
 * Only thin tints: `bg-accent` is a mid gray in the neutral themes, where the
 * name and the agent count could not be read on it.
 * @returns
 * - Checked: the strongest tint, because Delete and Unlink take these rows.
 * - Inspected skill or open file: a weaker tint; the skill also gets the accent.
 * - Any other row: a tint on hover only.
 * @example
 * getRowTint({ isInspected: false, isCurrent: false, isChecked: true }) // => 'bg-primary/15'
 */
function getRowTint({
  isInspected,
  isCurrent,
  isChecked,
}: {
  isInspected: boolean
  isCurrent: boolean
  isChecked: boolean | undefined
}): string {
  // isChecked is boolean | undefined.
  return match(isChecked)
    .with(true, () => cn('bg-primary/15', isInspected && 'border-primary'))
    .with(undefined, false, () => {
      // isInspected is boolean.
      return match(isInspected)
        .with(true, () => 'bg-primary/10 border-primary')
        .with(false, () => {
          // isCurrent is boolean.
          return match(isCurrent)
            .with(true, () => 'bg-primary/10 text-foreground')
            .with(false, () => 'hover:bg-primary/5')
            .exhaustive()
        })
        .exhaustive()
    })
    .exhaustive()
}

/** Renders app-owned rows from Pierre's public model, with separate inspection, checkbox and focus states.
 * @example <List rowComponent={SkillTreeRow} rowHeight={(index) => rows[index].level === 0 ? 44 : 36} />
 */
function SkillTreeRow({
  index,
  style,
  rows,
  nodes,
  idPrefix,
  selectedKey,
  currentFile,
  checked,
  eligible,
  ambiguous,
  busy,
  menu,
  setMenu,
  activate,
  toggle,
  check,
  retry,
  canRetry,
}: RowComponentProps<TreeRowProps>): ReactElement {
  const row = rows[index]
  const node = nodes.get(row.path)
  const category = useAppSelector((state) =>
    // node?.kind is 'file' | 'root' | 'directory' | 'notice' | undefined.
    match(node)
      .with({ kind: 'root' }, (node) =>
        selectCategoryForSkill(state, selectBookmarkName(state, node.skill)),
      )
      .with(
        undefined,
        { kind: 'file' },
        { kind: 'directory' },
        { kind: 'notice' },
        () => undefined,
      )
      .exhaustive(),
  )
  if (!node) return <div style={style} />
  const root = node.kind === 'root'
  // root is boolean.
  const isChecked = match(root)
    .with(true, () => checked.has(node.skill.name))
    .with(false, () => undefined)
    .exhaustive()
  // Two skills can share one folder, so the path alone would mark both.
  const isInspectedSkill = selectedKey === getSkillTreeKey(node.skill)
  const inspected = root && isInspectedSkill
  const current =
    node.kind === 'file' && isInspectedSkill && currentFile === node.file.path
  return (
    <div
      style={{ ...style, ...categoryAppearance(category) }}
      data-bookmark-category={category?.id}
      role="treeitem"
      id={`${idPrefix}-${encodeURIComponent(row.path)}`}
      aria-level={row.level + 1}
      aria-posinset={row.posInSet + 1}
      aria-setsize={row.setSize}
      // row.kind is 'file' | 'directory'.
      aria-expanded={match(row.kind)
        .with('directory', () => row.isExpanded)
        .with('file', () => undefined)
        .exhaustive()}
      aria-selected={inspected || current}
      aria-checked={isChecked}
      aria-label={node.label}
      aria-description={category?.name}
      data-tree-kind={node.kind}
      data-focused={row.isFocused || undefined}
      className={cn(
        // Every row keeps the accent's 2px, so inspecting one does not move its content.
        'group flex min-w-0 items-center gap-1 overflow-hidden rounded-sm border-l-2 border-transparent pr-1 text-control',
        getRowTint({ isInspected: inspected, isCurrent: current, isChecked }),
        row.isFocused && 'tree-row-focused',
      )}
      onClick={(event) => activate(row.path, event)}
      onContextMenu={(event) => {
        // root is boolean.
        match(root)
          .with(true, () => {
            event.preventDefault()
            setMenu(row.path)
          })
          .with(false, () => undefined)
          .exhaustive()
      }}
    >
      <span className="flex w-7 shrink-0 items-center justify-center">
        {
          // root is boolean.
          match(root)
            .with(true, () => (
              <TreeSelectionCheckbox
                skill={node.skill}
                checked={checked}
                eligible={eligible}
                ambiguous={ambiguous}
                busy={busy}
                check={check}
              />
            ))
            .with(false, () => null)
            .exhaustive()
        }
      </span>
      <span className="shrink-0" style={{ width: row.level * 12 }} />
      <button
        type="button"
        tabIndex={-1}
        // row.isExpanded is boolean.
        aria-label={`${match(row.isExpanded)
          .with(true, () => 'Collapse')
          .with(false, () => 'Expand')
          .exhaustive()} ${node.label}`}
        className={cn(
          'flex size-6 shrink-0 items-center justify-center rounded-sm hover:bg-foreground/10',
          row.kind !== 'directory' && 'invisible',
        )}
        onClick={(event) => {
          event.stopPropagation()
          toggle(row.path)
        }}
      >
        <ChevronRight
          className={cn('size-3.5', row.isExpanded && 'rotate-90')}
        />
      </button>
      <TreeRowLabel node={node} expanded={row.isExpanded} />
      <BookmarkCategoryLabel category={category} />
      {
        // root is boolean.
        match(root)
          .with(true, () => (
            <SkillTreeActions
              skill={node.skill}
              open={menu === row.path}
              onOpenChange={(open) =>
                setMenu(
                  // open is boolean.
                  match(open)
                    .with(true, () => row.path)
                    .with(false, () => null)
                    .exhaustive(),
                )
              }
              // canRetry(node.skill) is boolean.
              retry={match(canRetry(node.skill))
                .with(true, () => (): void => retry(node.skill))
                .with(false, () => null)
                .exhaustive()}
              ambiguous={ambiguous.has(node.skill.name)}
            />
          ))
          .with(false, () => null)
          .exhaustive()
      }
    </div>
  )
}

/**
 * Virtualized Installed hierarchy. Pierre owns hierarchy/focus; Redux owns domain navigation and bulk selection.
 * One model fills 1 to 4 columns, top to bottom: every column is its own list
 * in one shared scroller, so opening a skill makes only its column longer.
 * @example <SkillsTree collapseToken={0} onExpandedChange={setExpanded} />
 */
export function SkillsTree({
  collapseToken,
  onExpandedChange,
}: {
  collapseToken: number
  onExpandedChange: (expanded: boolean) => void
}): ReactElement {
  const dispatch = useAppDispatch()
  const skills = useAppSelector(selectFilteredSkills)
  const allSkills = useAppSelector((state) => state.skills.items)
  const selected = useAppSelector((state) => state.skills.selectedSkill)
  const intent = useAppSelector((state) => state.skills.inspectedFile)
  const generation = useAppSelector((state) => state.skills.filesGeneration)
  const scanning = useAppSelector((state) => state.skills.loading)
  const anchor = useAppSelector((state) => state.skills.selectionAnchor)
  const eligibleNames = useAppSelector(selectBulkSelectableVisibleSkillNames)
  const checked = useAppSelector(selectSelectedSkillNamesSet)
  const busy = useAppSelector(selectIsBulkOpBusy)
  const { cache, snapshot } = useSkillFilesCache()
  const ids = useRef(new Map<string, string>())
  for (const skill of skills) {
    const key = getSkillTreeKey(skill)
    if (!ids.current.has(key)) ids.current.set(key, `r${ids.current.size}/`)
  }
  // selected is Skill | null.
  const selectedKey = match(selected)
    .with(P.nonNullable, (selected) => getSkillTreeKey(selected))
    .with(null, () => undefined)
    .exhaustive()
  const rootOrder = useRef(new Map<string, number>())
  rootOrder.current = new Map(
    skills.map((skill, index) => [
      ids.current.get(getSkillTreeKey(skill))!.slice(0, -1),
      index,
    ]),
  )
  const input = useMemo(
    () => buildSkillTree(skills, ids.current, snapshot.entries),
    [skills, snapshot],
  )
  const { model } = useFileTree({
    paths: input.paths,
    initialExpansion: 'closed',
    flattenEmptyDirectories: false,
    sort: (a, b) => {
      // Pierre sorts the complete path input, so ancestors must precede descendants.
      const length = Math.min(a.segments.length, b.segments.length)
      for (let index = 0; index < length; index += 1) {
        const left = a.segments[index]
        const right = b.segments[index]
        if (left === right) continue
        if (index === 0)
          return (
            (rootOrder.current.get(left) ?? 0) -
            (rootOrder.current.get(right) ?? 0)
          )
        if (left === 'SKILL.md') return -1
        if (right === 'SKILL.md') return 1
        return decodeURIComponent(left).localeCompare(decodeURIComponent(right))
      }
      return a.segments.length - b.segments.length
    },
  })
  const rows = useFileTreeSelector(model, selectVisibleRows, areRowsEqual)
  const focused = useFileTreeSelector(model, selectFocusedPath)
  const { attach, element: scroller, width, height } = useElementSize()
  const columnCount = getSkillColumnCount(width)
  const columns = splitTreeColumns(rows, columnCount)
  const columnTops = columns.map((columnRows) =>
    getRowTops(columnRows.map(getRowHeight)),
  )
  const container = useRef<HTMLDivElement>(null)
  /**
   * Scrolls a row to the top of the view, or with `auto` only as far as needed.
   * Not with the handle of its list: a column that was just added has no
   * element yet when the kept row must move there, and its handle does nothing.
   */
  const scrollToRow = (path: string, align: 'auto' | 'start'): void => {
    const position = findTreeRow(columns, path)
    // scroller is HTMLElement | null, position is TreeRowPosition | null.
    return match([scroller, position])
      .with([null, P._], [P.nonNullable, null], () => undefined)
      .with([P.nonNullable, P.nonNullable], ([scroller, position]) => {
        const top = columnTops[position.column][position.index]
        const bottom = columnTops[position.column][position.index + 1]
        const nearest = Math.min(
          top,
          Math.max(bottom - scroller.clientHeight, scroller.scrollTop),
        )
        scroller.scrollTo({
          // align is 'auto' | 'start'.
          top: match(align)
            .with('start', () => top)
            .with('auto', () => nearest)
            .exhaustive(),
          behavior: 'instant',
        })
      })
      .exhaustive()
  }
  // A delayed file listing scrolls after later renders, so it needs the newest columns.
  const latestScrollToRow = useRef(scrollToRow)
  latestScrollToRow.current = scrollToRow
  const idPrefix = useId()
  const [menu, setOpenMenu] = useState<string | null>(null)
  const setMenu = (path: string | null): void => {
    // path is string | null.
    match(path)
      .with(null, '', () => undefined)
      .with(P.string, (path) => {
        model.focusPath(path)
      })
      .exhaustive()
    setOpenMenu(path)
  }
  const reveal = useRef(0)
  const firstEntry = useRef(true)
  const currentSelection = useRef({
    root: selectedKey,
    file: intent?.path,
    generation,
  })
  currentSelection.current = {
    root: selectedKey,
    file: intent?.path,
    generation,
  }
  const eligible = new Set<string>(eligibleNames)
  const ambiguous = useMemo(() => {
    const seen = new Set<string>()
    const duplicates = new Set<string>()
    for (const skill of allSkills) {
      if (seen.has(skill.name)) duplicates.add(skill.name)
      seen.add(skill.name)
    }
    return duplicates
  }, [allSkills])

  useCycleEffect(() => {
    const expanded = [...input.nodes.keys()].filter((path) => {
      const item = model.getItem(path)
      return item && 'expand' in item && item.isExpanded()
    })
    model.resetPaths(input.paths, { initialExpandedPaths: expanded })
    model.focusNearestPath(focused)
  }, [model, input])
  useCycleEffect(() => {
    const expanded = new Set<AbsolutePath>()
    for (const skill of skills) {
      const item = model.getItem(ids.current.get(getSkillTreeKey(skill))!)
      if (item && 'expand' in item && item.isExpanded()) {
        expanded.add(skill.path)
        if (!scanning && !snapshot.entries.has(skill.path))
          void cache.ensure(skill.path)
      }
    }
    cache.pin(expanded)
    onExpandedChange(expanded.size > 0)
  }, [
    cache,
    model,
    rows,
    selected?.path,
    skills,
    onExpandedChange,
    snapshot,
    scanning,
  ])
  useCycleEffect(() => {
    if (collapseToken === 0) return
    reveal.current += 1
    for (const skill of skills) {
      const item = model.getItem(ids.current.get(getSkillTreeKey(skill))!)
      if (item && 'expand' in item) item.collapse()
    }
  }, [collapseToken, model])
  useCycleEffect(() => {
    if (
      !firstEntry.current ||
      !selected ||
      !skills.some((skill) => getSkillTreeKey(skill) === selectedKey)
    )
      return
    const token = ++reveal.current
    const captured = currentSelection.current
    const openingRoot = model.getItem(
      ids.current.get(getSkillTreeKey(selected))!,
    )
    if (openingRoot && 'expand' in openingRoot) openingRoot.expand()
    void cache.ensure(selected.path).then((result) => {
      if (
        token !== reveal.current ||
        currentSelection.current.root !== captured.root ||
        currentSelection.current.file !== captured.file ||
        currentSelection.current.generation !== captured.generation
      )
        return
      firstEntry.current = false
      const root = ids.current.get(getSkillTreeKey(selected))!
      // Publish loaded paths before opening ancestors; a late load never restores keyboard focus.
      const next = buildSkillTree(skills, ids.current, cache.entries)
      const expanded = [...next.nodes.keys()].filter((path) => {
        const item = model.getItem(path)
        return item && 'expand' in item && item.isExpanded()
      })
      model.resetPaths(next.paths, { initialExpandedPaths: expanded })
      const file =
        result.files.find((candidate) => candidate.path === captured.file) ??
        (!captured.file ? result.files[0] : undefined)
      const target = file ? skillTreeFileId(root, file) : root
      let parent = ''
      for (const segment of target.split('/').slice(0, -1)) {
        parent += `${segment}/`
        const item = model.getItem(parent)
        if (item && 'expand' in item) item.expand()
      }
      requestAnimationFrame(() => latestScrollToRow.current(target, 'auto'))
    })
    return (): void => {
      reveal.current += 1
    }
  }, [cache, model])
  useCycleEffect(() => {
    // focused is string | null.
    match(focused)
      .with(null, '', () => undefined)
      .with(P.string, (focused) => {
        latestScrollToRow.current(focused, 'auto')
      })
      .exhaustive()
  }, [focused, rows])

  const handleScroll = useColumnAnchor({
    scroller,
    columns: columnCount,
    height,
    items: rows,
    findFirstVisible: (previousColumnCount, previousScrollTop) => {
      // The leftmost column can end above the view while an open skill beside it goes on.
      for (const columnRows of splitTreeColumns(rows, previousColumnCount)) {
        const index = findFirstVisibleRow(
          getRowTops(columnRows.map(getRowHeight)),
          previousScrollTop,
        )
        // Keep the skill, not one of its files: a file means little without its name.
        if (index >= 0) return columnRows[index].path.split('/')[0] + '/'
      }
      return null
    },
    findVisibleFocus: (
      previousColumnCount,
      previousScrollTop,
      previousHeight,
    ) => {
      if (!focused || container.current !== document.activeElement) return null
      const previousColumns = splitTreeColumns(rows, previousColumnCount)
      const position = findTreeRow(previousColumns, focused)
      if (position === null) return null
      const tops = getRowTops(
        previousColumns[position.column].map(getRowHeight),
      )
      const isVisible =
        tops[position.index + 1] > previousScrollTop &&
        tops[position.index] < previousScrollTop + previousHeight
      // isVisible is boolean.
      return match(isVisible)
        .with(true, () => focused)
        .with(false, () => null)
        .exhaustive()
    },
    scrollToItem: (path) => {
      // path is string | null.
      match(path)
        .with(null, () => {
          scroller?.scrollTo({ top: 0, behavior: 'instant' })
        })
        .with(P.nonNullable, (path) => {
          scrollToRow(path, 'start')
        })
        .exhaustive()
    },
  })

  const check = (skill: Skill, shift: boolean): void => {
    if (busy || ambiguous.has(skill.name)) return
    model.focusPath(ids.current.get(getSkillTreeKey(skill))!)
    container.current?.focus()
    if (shift && anchor)
      dispatch(
        selectRange(
          computeRangeSelection(
            anchor,
            skill.name,
            skills.map((item) => item.name),
            new Set(eligibleNames),
          ),
        ),
      )
    else if (eligible.has(skill.name) || checked.has(skill.name))
      dispatch(toggleSelection(skill.name))
  }
  const toggle = (path: string): void => {
    const item = model.getItem(path)
    if (!item || !('expand' in item)) return
    model.focusPath(path)
    container.current?.focus()
    item.toggle()
    const node = input.nodes.get(path)
    if (item.isExpanded() && node?.kind === 'root')
      void cache.ensure(node.skill.path)
  }
  const retry = (skill: Skill): void => {
    const code = cache.entries.get(skill.path)?.result?.code
    // code is SkillFilesCode | undefined.
    match(code)
      .with('missing', () => {
        void dispatch(fetchSkills())
      })
      .with(
        undefined,
        'busy',
        'denied',
        'unavailable',
        'cancelled',
        'timeout',
        'limit',
        () => {
          void cache.ensure(skill.path, true)
        },
      )
      .exhaustive()
  }
  const canRetry = (skill: Skill): boolean => {
    const entry = snapshot.entries.get(skill.path)
    return (
      !entry?.pending &&
      Boolean(
        entry?.result &&
        entry.result.status !== 'complete' &&
        entry.result.code !== 'limit' &&
        entry.result.code !== 'denied' &&
        (entry.result.status === 'error' ||
          entry.result.issues.some((issue) => issue.code !== 'depth')),
      )
    )
  }
  const activate = (
    path: string,
    event?: Pick<MouseEvent, 'shiftKey' | 'metaKey' | 'ctrlKey'>,
  ): void => {
    model.focusPath(path)
    container.current?.focus()
    const node = input.nodes.get(path)
    if (!node) return
    // node.kind is 'file' | 'root' | 'directory' | 'notice'.
    match(node)
      .with({ kind: 'root' }, (node) => {
        if (event?.shiftKey || event?.metaKey || event?.ctrlKey)
          check(node.skill, Boolean(event.shiftKey))
        else dispatch(selectSkill(node.skill))
      })
      .with(
        { kind: 'file' },
        { kind: 'directory' },
        { kind: 'notice' },
        (node) => {
          // node.kind is 'file' | 'directory' | 'notice'.
          match(node)
            .with({ kind: 'directory' }, () => {
              toggle(path)
            })
            .with({ kind: 'file' }, { kind: 'notice' }, (node) => {
              // node.kind is 'file' | 'notice'.
              match(node)
                .with({ kind: 'file' }, (node) => {
                  dispatch(
                    inspectSkillFile({
                      skill: node.skill,
                      path: node.file.path,
                    }),
                  )
                })
                .with({ kind: 'notice' }, (node) => {
                  if (canRetry(node.skill)) retry(node.skill)
                })
                .exhaustive()
            })
            .exhaustive()
        },
      )
      .exhaustive()
  }
  const handleKey = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (!isTreeNavigationEvent(event, container.current)) return
    const path = model.getFocusedPath()
    const node = path ? input.nodes.get(path) : undefined
    switch (event.key) {
      case 'ArrowDown':
        model.focusNextItem()
        break
      case 'ArrowUp':
        model.focusPreviousItem()
        break
      case 'Home':
        model.focusFirstItem()
        break
      case 'End':
        model.focusLastItem()
        break
      case 'ArrowRight':
      case 'ArrowLeft':
        moveTreeHorizontally(model, event.key, toggle)
        break
      case 'F10':
        if (!event.shiftKey || node?.kind !== 'root') return
        setMenu(path)
        break
      case ' ':
        if (node?.kind === 'root') {
          check(node.skill, event.shiftKey)
          break
        }
        if (path) activate(path)
        break
      case 'Enter':
        if (path) activate(path)
        break
      default:
        return
    }
    event.preventDefault()
  }
  useCycleEffect(
    () => (): void => {
      cache.pin(new Set())
      onExpandedChange(false)
    },
    [cache, onExpandedChange],
  )
  const rowState: Omit<TreeRowProps, 'rows'> = {
    nodes: input.nodes,
    idPrefix,
    selectedKey,
    // selected is Skill | null.
    currentFile:
      intent?.path ??
      match(selected)
        .with(
          P.nonNullable,
          (selected) =>
            snapshot.entries.get(selected.path)?.result?.files[0]?.path,
        )
        .with(null, () => undefined)
        .exhaustive(),
    checked,
    eligible,
    ambiguous,
    busy,
    menu,
    setMenu,
    activate,
    toggle,
    check,
    retry,
    canRetry,
  }
  return (
    <div
      ref={container}
      role="tree"
      aria-label="Installed skills"
      aria-multiselectable="true"
      tabIndex={0}
      // focused is string | null.
      aria-activedescendant={match(focused)
        .with(null, '', () => undefined)
        .with(
          P.string,
          (focused) => `${idPrefix}-${encodeURIComponent(focused)}`,
        )
        .exhaustive()}
      className="skills-tree h-full min-h-0 outline-none"
      onKeyDown={handleKey}
      onFocus={() => {
        if (!model.getFocusedPath()) model.focusFirstItem()
      }}
    >
      <div role="status" className="sr-only">
        {[...snapshot.entries.values()].some((entry) => Boolean(entry.pending))
          ? 'Loading skill files…'
          : ''}
      </div>
      <div
        ref={attach}
        role="presentation"
        className="skills-list-scrollbar flex h-full items-start overflow-x-hidden overflow-y-auto [scrollbar-gutter:stable]"
        style={{
          gap: SKILL_COLUMN_GAP_PX,
          paddingRight: SKILL_COLUMN_END_INSET_PX,
        }}
        onScroll={handleScroll}
      >
        {columns.map((columnRows, column) => (
          <List<TreeRowProps>
            key={column}
            rowComponent={SkillTreeRow}
            rowCount={columnRows.length}
            rowHeight={getTreeRowHeight}
            rowKey={getTreeRowKey}
            rowProps={{ ...rowState, rows: columnRows }}
            overscanCount={5}
            role="presentation"
            className="min-w-0 flex-1"
            scrollElement={scroller}
          />
        ))}
      </div>
    </div>
  )
}

/**
 * Reads the rows the Tree can show now. These three live outside the component
 * because a new function on each render makes `useFileTreeSelector` return new
 * rows, and the effect that scrolls to the focused row then runs on every
 * resize step and takes the user back to it.
 * @example selectVisibleRows(model) // [{ path: 'r0/', level: 0 }, …]
 */
function selectVisibleRows(tree: TreeModel): readonly TreeRow[] {
  return tree.getVisibleRows(0, tree.getVisibleCount() - 1)
}

/** Keeps the previous rows while nothing the Tree draws has changed.
 * @example areRowsEqual(rows, sameRowsAgain) // true
 */
function areRowsEqual(
  previous: readonly TreeRow[],
  next: readonly TreeRow[],
): boolean {
  return (
    previous.length === next.length &&
    previous.every((row, index) => {
      const other = next[index]
      return (
        row.path === other.path &&
        row.isFocused === other.isFocused &&
        row.isExpanded === other.isExpanded &&
        row.hasChildren === other.hasChildren &&
        row.level === other.level &&
        row.posInSet === other.posInSet &&
        row.setSize === other.setSize
      )
    })
  )
}

/** Reads the row the keyboard is on.
 * @example selectFocusedPath(model) // 'r0/'
 */
function selectFocusedPath(tree: TreeModel): string | null {
  return tree.getFocusedPath()
}

/** Stable virtualizer callbacks keep layout bookkeeping independent of component renders.
 * @example getTreeRowHeight(0, { rows }) // 44
 */
function getTreeRowHeight(index: number, { rows }: TreeRowProps): number {
  return getRowHeight(rows[index])
}

/** Skills are taller than the files, folders and notices below them.
 * @example getRowHeight({ level: 0 }) // 44
 */
function getRowHeight(row: Pick<TreeRow, 'level'> | undefined): number {
  return row?.level === 0 ? 44 : 36
}
/** Keys virtual rows by the public model identity after filtering or expansion.
 * @example getTreeRowKey(0, { rows }) // 'r0/'
 */
function getTreeRowKey(index: number, { rows }: TreeRowProps): string {
  return rows[index].path
}

/** Keeps root-only checkbox eligibility separate from row navigation and file activation.
 * @example <TreeSelectionCheckbox skill={skill} checked={checked} eligible={eligible} ambiguous={ambiguous} busy={false} check={check} />
 */
function TreeSelectionCheckbox({
  skill,
  checked,
  eligible,
  ambiguous,
  busy,
  check,
}: Pick<
  TreeRowProps,
  'checked' | 'eligible' | 'ambiguous' | 'busy' | 'check'
> & { skill: Skill }): ReactElement {
  const agentId = useAppSelector((state) => state.ui.selectedAgentId)
  const isProtected = useAppSelector((state) =>
    selectIsProtected(state, skill.name),
  )
  const visibility = getSkillItemVisibility(agentId, skill)
  const reason = ambiguous.has(skill.name)
    ? 'Duplicate skill name — review its location before bulk actions'
    : eligible.has(skill.name)
      ? null
      : getBulkIneligibilityReason({
          isProtected,
          isLocalSkill: visibility.isLocalSkill,
          selectedAgentSymlinkStatus:
            visibility.selectedAgentSymlink?.status ?? null,
        })
  return (
    <label
      className="flex size-6 items-center justify-center"
      title={reason ?? undefined}
      onClick={(event) => event.stopPropagation()}
    >
      <Checkbox
        tabIndex={-1}
        aria-label={`Select ${skill.name}`}
        aria-description={reason ?? undefined}
        checked={checked.has(skill.name)}
        disabled={
          busy ||
          ambiguous.has(skill.name) ||
          (!eligible.has(skill.name) && !checked.has(skill.name))
        }
        className="size-4"
        onCheckedChange={() => undefined}
        onClick={(event) => {
          event.stopPropagation()
          check(skill, event.shiftKey)
        }}
      />
    </label>
  )
}

/** Labels root status separately from file identity, retaining ellipsis at narrow panel widths.
 * @example <TreeRowLabel node={node} expanded={false} />
 */
function TreeRowLabel({
  node,
  expanded,
}: {
  node: SkillTreeNode
  expanded: boolean
}): ReactElement {
  const root = node.kind === 'root'
  // expanded is boolean.
  const Icon =
    root || node.kind === 'directory'
      ? match(expanded)
          .with(true, () => FolderOpen)
          .with(false, () => Folder)
          .exhaustive()
      : File
  const linkedAgentCount = node.skill.symlinks.filter(
    (link) => link.status === 'valid',
  ).length
  // node.skill.isOrphan is boolean.
  // node.skill.isUnreadable is boolean | undefined.
  const status = match(node.skill.isOrphan)
    .with(true, () => 'Source missing')
    .with(false, () =>
      match(node.skill.isUnreadable)
        .with(true, () => 'Unreadable')
        .with(
          undefined,
          false,
          () =>
            `${linkedAgentCount} linked ${pluralize(linkedAgentCount, 'agent')}`,
        )
        .exhaustive(),
    )
    .exhaustive()
  return (
    <>
      <Icon
        aria-hidden
        className={cn(
          'size-3.5 shrink-0 text-muted-foreground',
          node.skill.isOrphan && 'text-needs-review',
        )}
      />
      <div className="min-w-0 flex-1 truncate" title={node.label}>
        <span
          className={cn(
            root && 'font-medium',
            node.kind === 'notice' && 'text-xs text-muted-foreground',
          )}
        >
          {node.label}
        </span>
        {root && (
          <span className="block truncate text-xs text-muted-foreground">
            {status}
          </span>
        )}
      </div>
    </>
  )
}

/** Applies tree-standard horizontal navigation through the public model without inspecting a row.
 * @example moveTreeHorizontally(model, 'ArrowLeft', toggle)
 */
function moveTreeHorizontally(
  model: TreeModel,
  key: 'ArrowLeft' | 'ArrowRight',
  toggle: (path: string) => void,
): void {
  const path = model.getFocusedPath()
  const item = path ? model.getItem(path) : null
  if (key === 'ArrowRight') {
    if (!item || !('expand' in item)) return
    if (item.isExpanded()) model.focusNextItem()
    else toggle(path!)
  } else if (item && 'expand' in item && item.isExpanded()) item.collapse()
  else model.focusParentItem()
}

/** Leaves native shortcuts and menu/input events to their owning surface.
 * @example isTreeNavigationEvent(event, container.current)
 */
function isTreeNavigationEvent(
  event: KeyboardEvent<HTMLDivElement>,
  container: HTMLDivElement | null,
): boolean {
  return (
    event.target === container &&
    !event.defaultPrevented &&
    !event.metaKey &&
    !event.ctrlKey &&
    !event.altKey
  )
}
