import type React from 'react'
import { useImperativeHandle, useState } from 'react'
import { useVirtualizer } from 'react-window'
import { match, P } from 'ts-pattern'

import { useElementSize } from '@/renderer/src/hooks/useElementSize'
import {
  SKILL_COLUMN_END_INSET_PX,
  SKILL_COLUMN_GAP_PX,
} from '@/shared/constants'
import type { Skill } from '@/shared/types'

import {
  findFirstVisibleRow,
  getRowTops,
  getSkillColumnCount,
} from './skillColumns'
import { type FilteredEditHandler, SkillItem } from './SkillItem'
import { useColumnAnchor } from './useColumnAnchor'

/** Base height: border (2) + padding (32) + title (24) + source line (4 + 24) + row gap pb-3 (12). The lines are in `globals.css`. */
const ROW_HEIGHT_BASE_PX = 98
/** Extra height for the description: mt-1 (4) + two lines (40) */
const ROW_HEIGHT_DESCRIPTION_PX = 44
/** Extra height for the status line (4 + 24) */
const ROW_HEIGHT_BADGES_PX = 28

/** Rows rendered past each edge of the view, for 1 to 4 columns: about the same number of cards each time. */
const OVERSCAN_ROWS = [5, 3, 2, 2]

/** What {@link SkillsList} needs to move the focus after an edit removed a card. */
export interface SkillCardGridHandle {
  /** The scrolling element, to look for a card's control in. */
  element: HTMLElement | null
  /** Scrolls until the card of this skill index is in view. */
  scrollToSkill: (index: number) => void
}

interface SkillCardGridProps {
  /** Skills to show, already filtered and sorted. */
  skills: Skill[]
  /** True in the global view, where every card has a status line. */
  hasStatusBadges: boolean
  onFilteredEdit: FilteredEditHandler
  /** Runs when other cards were rendered; {@link SkillsList} then looks for its focus target. */
  onCardsRendered: () => void
  gridRef: React.Ref<SkillCardGridHandle>
}

/**
 * Compute a card's height from its data, so scrolling needs no measurement.
 * @returns Height in px with the gap below the card.
 * @example
 * getCardHeight(skillWithDescription, true) // => 170
 */
function getCardHeight(skill: Skill, hasStatusBadges: boolean): number {
  // hasStatusBadges is boolean.
  return (
    ROW_HEIGHT_BASE_PX +
    (skill.description ? ROW_HEIGHT_DESCRIPTION_PX : 0) +
    match(hasStatusBadges)
      .with(true, () => ROW_HEIGHT_BADGES_PX)
      .with(false, () => 0)
      .exhaustive()
  )
}

/**
 * Compute the height of every row; a row is as tall as its tallest card.
 * @returns One height per row, top to bottom.
 * @example
 * getRowHeights([withDescription, without, without], 2, false) // => [142, 98]
 */
function getRowHeights(
  skills: readonly Skill[],
  columns: number,
  hasStatusBadges: boolean,
): number[] {
  const heights: number[] = []
  for (const [index, skill] of skills.entries()) {
    const row = Math.floor(index / columns)
    heights[row] = Math.max(
      heights[row] ?? 0,
      getCardHeight(skill, hasStatusBadges),
    )
  }
  return heights
}

/** Find the skill of the card around an element; null outside every card. */
function findCardSkillName(target: EventTarget | null): string | null {
  if (!(target instanceof Element)) return null
  const card = target.closest<HTMLElement>('[data-skill-name]')
  return card?.dataset['skillName'] ?? null
}

/**
 * The Installed cards in 1 to 4 columns, left to right, for {@link SkillsList}.
 * Only the rows near the view are rendered. The cards are siblings in one
 * container and keyed by skill, not grouped in row elements: a card that moves
 * to another row or column stays the same element, so its focus, open menu and
 * failure flash survive a refresh, a sort and a new column count.
 * @param props - Skills, what their cards show, and the callbacks of the list.
 * @returns The scrolling card grid.
 * @example
 * <SkillCardGrid skills={skills} hasStatusBadges onFilteredEdit={edit} onCardsRendered={focusCard} gridRef={grid} />
 */
export const SkillCardGrid = function SkillCardGrid({
  skills,
  hasStatusBadges,
  onFilteredEdit,
  onCardsRendered,
  gridRef,
}: SkillCardGridProps): React.ReactElement {
  const { attach, element: scroller, width, height } = useElementSize()
  // The card last pressed or focused stays rendered wherever it is. Unmounting
  // it would drop the keyboard focus or the open menu.
  const [activeName, setActiveName] = useState<string | null>(null)
  const columns = getSkillColumnCount(width)
  const rowHeights = getRowHeights(skills, columns, hasStatusBadges)
  const rowTops = getRowTops(rowHeights)
  const virtualizer = useVirtualizer({
    count: rowHeights.length,
    element: scroller,
    itemSize: (row) => rowHeights[row],
    overscanCount: OVERSCAN_ROWS[columns - 1],
    onItemsRendered: onCardsRendered,
  })

  const scrollToSkill = (
    index: number,
    align: 'auto' | 'start' = 'auto',
  ): void => {
    virtualizer.scrollToIndex({
      index: Math.floor(index / columns),
      align,
      behavior: 'instant',
    })
  }
  useImperativeHandle(gridRef, () => ({ element: scroller, scrollToSkill }))

  const findIndex = (name: string | null): number =>
    skills.findIndex((skill) => skill.name === name)

  const handleScroll = useColumnAnchor({
    scroller,
    columns,
    height,
    items: skills,
    findFirstVisible: (previousColumns, previousScrollTop) => {
      const row = findFirstVisibleRow(
        getRowTops(getRowHeights(skills, previousColumns, hasStatusBadges)),
        previousScrollTop,
      )
      return row === -1 ? null : skills[row * previousColumns].name
    },
    findVisibleFocus: (previousColumns, previousScrollTop, previousHeight) => {
      if (scroller === null || !scroller.contains(document.activeElement))
        return null
      const name = findCardSkillName(document.activeElement)
      const index = findIndex(name)
      if (index === -1) return null
      // Where the card was before the change decides whether it was in view.
      const previousTops = getRowTops(
        getRowHeights(skills, previousColumns, hasStatusBadges),
      )
      const row = Math.floor(index / previousColumns)
      const isVisible =
        previousTops[row + 1] > previousScrollTop &&
        previousTops[row] < previousScrollTop + previousHeight
      // isVisible is boolean.
      return match(isVisible)
        .with(true, () => name)
        .with(false, () => null)
        .exhaustive()
    },
    scrollToItem: (name) => {
      // skills is Skill[].
      return match(skills)
        .with([], () => undefined)
        .with([P._, ...P.array()], () => {
          scrollToSkill(
            // name is string | null.
            match(name)
              .with(null, () => 0)
              .with(P.nonNullable, (name) => findIndex(name))
              .exhaustive(),
            'start',
          )
        })
        .exhaustive()
    },
  })

  /** Notes the card the user works on, before a menu or the focus depends on it. */
  const handleCardActivity = (event: React.SyntheticEvent): void => {
    const name = findCardSkillName(event.target)
    // Focus inside a card's open menu lands outside every card; keep the card.
    // name is string | null.
    match(name)
      .with(P.nonNullable, (name) => {
        setActiveName(name)
      })
      .with(null, () => undefined)
      .exhaustive()
  }

  const renderedRows = new Set(virtualizer.items.map((item) => item.index))
  const activeIndex = findIndex(activeName)
  const columnShare = `(100% - ${(columns - 1) * SKILL_COLUMN_GAP_PX}px) / ${columns}`

  return (
    <div
      ref={attach}
      role="list"
      className="skills-list-scrollbar h-full overflow-y-auto [scrollbar-gutter:stable]"
      onScroll={handleScroll}
      onFocus={handleCardActivity}
      onPointerDown={handleCardActivity}
    >
      <div
        role="presentation"
        className="relative"
        style={{
          height: virtualizer.totalSize,
          marginRight: SKILL_COLUMN_END_INSET_PX,
        }}
      >
        {skills.map((skill, index) => {
          const row = Math.floor(index / columns)
          if (!renderedRows.has(row) && index !== activeIndex) return null
          const column = index % columns
          return (
            <div
              key={skill.name}
              role="listitem"
              aria-posinset={index + 1}
              aria-setsize={skills.length}
              className="absolute pb-3"
              style={{
                top: rowTops[row],
                height: rowHeights[row],
                left: `calc(${column} * (${columnShare} + ${SKILL_COLUMN_GAP_PX}px))`,
                width: `calc(${columnShare})`,
              }}
            >
              <SkillItem skill={skill} onFilteredEdit={onFilteredEdit} />
            </div>
          )
        })}
      </div>
    </div>
  )
}
