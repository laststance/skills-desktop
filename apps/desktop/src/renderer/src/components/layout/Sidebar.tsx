import type React from 'react'
import { match, P } from 'ts-pattern'

import { AgentDeleteDialog } from '@/renderer/src/components/sidebar/AgentDeleteDialog'
import { AgentsSection } from '@/renderer/src/components/sidebar/AgentsSection'
import { BookmarksSection } from '@/renderer/src/components/sidebar/BookmarksSection'
import { SidebarFooter } from '@/renderer/src/components/sidebar/SidebarFooter'
import { SidebarHeader } from '@/renderer/src/components/sidebar/SidebarHeader'
import { SourceCard } from '@/renderer/src/components/sidebar/SourceCard'
import { ScrollArea } from '@/renderer/src/components/ui/scroll-area'
import { Separator } from '@/renderer/src/components/ui/separator'
import { useAppSelector } from '@/renderer/src/redux/hooks'
import { selectBookmarkItems } from '@/renderer/src/redux/slices/bookmarkSlice'

/**
 * Left sidebar component. It fills its panel in {@link App}, which is 272px wide
 * until the user drags its edge.
 * Contains app header, source card, and agents list
 */
export const Sidebar = function Sidebar(): React.ReactElement {
  const bookmarks = useAppSelector(selectBookmarkItems)

  return (
    <aside
      aria-label="Agent sidebar"
      className="w-full min-w-0 border-r border-border bg-card flex flex-col"
    >
      <SidebarHeader />
      <Separator />
      <ScrollArea className="flex-1">
        <div className="p-4 space-y-4">
          <SourceCard />
          <Separator />
          <AgentsSection />
          {
            // bookmarks is BookmarkedSkill[].
            match(bookmarks)
              .with([P._, ...P.array()], () => (
                <>
                  <Separator />
                  <BookmarksSection />
                </>
              ))
              .with([], () => null)
              .exhaustive()
          }
        </div>
      </ScrollArea>
      <SidebarFooter />
      <AgentDeleteDialog />
    </aside>
  )
}
