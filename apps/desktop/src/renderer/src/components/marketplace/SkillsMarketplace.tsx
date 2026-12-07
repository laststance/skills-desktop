import { Package, WifiOff } from 'lucide-react'
import type React from 'react'
import { useState } from 'react'

import { useCycleEffect } from '@/renderer/src/hooks/useCycleEffect'
import { useAppDispatch, useAppSelector } from '@/renderer/src/redux/hooks'
import {
  getMarketplaceInstallStatus,
  selectInstalledSkillsByName,
} from '@/renderer/src/redux/selectors'
import { loadLeaderboard } from '@/renderer/src/redux/slices/marketplaceSlice'
import type { RankingFilter } from '@/shared/types'

import { formatSearchResultsHeading } from './formatSearchResultsHeading'
import { LeaderboardSkeleton } from './LeaderboardSkeleton'
import { MarketplaceSearch } from './MarketplaceSearch'
import { RankingTabs } from './RankingTabs'
import { SkillRowMarketplace } from './SkillRowMarketplace'
import { SkillUpdatesControl } from './SkillUpdatesControl'

/** Display labels for each ranking filter tab */
const FILTER_LABELS: Record<RankingFilter, string> = {
  'all-time': 'All Time',
  trending: 'Trending',
  hot: 'Hot',
}

/**
 * Format a timestamp into relative time for the "Updated X min ago" label.
 * @param timestamp - ms since epoch
 * @returns Human-readable relative time string
 * @example
 * formatUpdatedAgo(Date.now() - 60000) // => "1 min ago"
 * formatUpdatedAgo(Date.now() - 900000) // => "15 min ago"
 */
function formatUpdatedAgo(timestamp: number): string {
  if (timestamp === 0) return ''
  const seconds = Math.floor((Date.now() - timestamp) / 1000)
  if (seconds < 60) return 'just now'
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return `${minutes} min ago`
  const hours = Math.floor(minutes / 60)
  return `${hours}h ago`
}

/**
 * Main marketplace container with ranking tabs, search, leaderboard, and results.
 * Shows leaderboard data when no search is active.
 * Auto-loads "all-time" leaderboard on mount.
 */
export const SkillsMarketplace =
  function SkillsMarketplace(): React.ReactElement {
    const dispatch = useAppDispatch()
    const [rankingFilter, setRankingFilter] =
      useState<RankingFilter>('all-time')

    const { searchResults, search, searchQuery, error, leaderboard } =
      useAppSelector((state) => state.marketplace)
    const installedByName = useAppSelector(selectInstalledSkillsByName)

    const hasSearched = searchQuery.length > 0
    const isSearching = search.status === 'pending'

    // Current leaderboard data for active filter
    const currentLeaderboard = leaderboard[rankingFilter]
    const leaderboardSkills = currentLeaderboard?.skills ?? []
    const leaderboardStatus = currentLeaderboard?.status ?? 'idle'
    const leaderboardLastFetched = currentLeaderboard?.lastFetched ?? 0
    const isLeaderboardLoading =
      leaderboardStatus === 'loading' && leaderboardSkills.length === 0
    const isLeaderboardError =
      leaderboardStatus === 'error' && leaderboardSkills.length === 0

    // Auto-load leaderboard on mount and when filter changes
    useCycleEffect(() => {
      dispatch(loadLeaderboard(rankingFilter))
    }, [dispatch, rankingFilter])

    const handleFilterChange = (filter: RankingFilter): void => {
      setRankingFilter(filter)
    }

    return (
      <div className="h-full flex flex-col">
        <div className="p-6 pb-4 space-y-4">
          <div className="flex items-center justify-between gap-3">
            <h1 className="text-lg font-semibold text-foreground">
              Skills Marketplace
            </h1>
            <SkillUpdatesControl />
          </div>

          <RankingTabs
            value={rankingFilter}
            onChange={handleFilterChange}
            disabled={hasSearched}
          />

          <MarketplaceSearch />
        </div>

        {(error || search.status === 'error') && (
          <div
            role="alert"
            className="mx-6 mb-4 px-4 py-2 bg-destructive/10 border border-destructive/20 rounded-md text-sm text-destructive"
          >
            {error && <p>{error}</p>}
            {search.status === 'error' && (
              <p>Marketplace search failed. Try again.</p>
            )}
          </div>
        )}

        <div className="flex-1 overflow-y-auto px-6">
          <div
            className="pb-6 min-w-0"
            aria-busy={isLeaderboardLoading || isSearching}
            aria-live="polite"
          >
            {hasSearched && (
              <>
                {/* First-search spinner only. While re-searching with results
                 already on screen, keep them visible (the search box icon
                 spins instead) so incremental typing never blanks the list —
                 same "keep stale during refresh" intent as the leaderboard. */}
                {isSearching && searchResults.length === 0 && (
                  <div className="flex items-center justify-center py-16">
                    <div className="text-muted-foreground">Searching...</div>
                  </div>
                )}

                {search.status === 'idle' && searchResults.length === 0 && (
                  <div className="flex flex-col items-center justify-center py-16 text-center">
                    <p className="text-muted-foreground">
                      No skills found for &quot;{searchQuery}&quot;
                    </p>
                    <p className="text-sm text-muted-foreground mt-2">
                      Try a different search term
                    </p>
                  </div>
                )}

                {searchResults.length > 0 && (
                  <div className="flex flex-col gap-2">
                    <p className="text-sm text-muted-foreground mb-3">
                      {formatSearchResultsHeading(
                        isSearching,
                        searchQuery,
                        searchResults.length,
                      )}
                    </p>
                    {searchResults.map((skill) => (
                      <SkillRowMarketplace
                        key={`${skill.repo}@${skill.name}`}
                        skill={skill}
                        installStatus={getMarketplaceInstallStatus(
                          skill.repo,
                          installedByName.get(skill.name),
                        )}
                      />
                    ))}
                  </div>
                )}
              </>
            )}

            {!hasSearched && (
              <>
                {isLeaderboardLoading && <LeaderboardSkeleton />}

                {isLeaderboardError && (
                  <div className="flex flex-col items-center justify-center py-16 text-center">
                    <WifiOff className="h-12 w-12 text-muted-foreground mb-4" />
                    <p className="text-lg font-medium mb-2">
                      Leaderboard unavailable
                    </p>
                    <p className="text-sm text-muted-foreground max-w-md">
                      Check your connection and try again
                    </p>
                  </div>
                )}

                {leaderboardSkills.length > 0 && (
                  <div className="flex flex-col gap-2">
                    <div className="flex items-center justify-between mb-3">
                      <p className="text-sm text-muted-foreground">
                        {leaderboardSkills.length} skill
                        {leaderboardSkills.length !== 1
                          ? 's'
                          : ''} &middot; {FILTER_LABELS[rankingFilter]}
                      </p>
                      {leaderboardLastFetched > 0 && (
                        <p className="font-mono text-xs text-muted-foreground">
                          Updated {formatUpdatedAgo(leaderboardLastFetched)}
                        </p>
                      )}
                    </div>
                    {leaderboardSkills.map((skill) => (
                      <SkillRowMarketplace
                        key={`${skill.repo}@${skill.name}`}
                        skill={skill}
                        installStatus={getMarketplaceInstallStatus(
                          skill.repo,
                          installedByName.get(skill.name),
                        )}
                      />
                    ))}
                  </div>
                )}

                {!isLeaderboardLoading &&
                  !isLeaderboardError &&
                  leaderboardSkills.length === 0 &&
                  leaderboardLastFetched > 0 && (
                    <div className="flex flex-col items-center justify-center py-16 text-center">
                      <Package className="h-12 w-12 text-muted-foreground mb-4" />
                      <p className="text-lg font-medium mb-2">
                        No skills found
                      </p>
                      <p className="text-sm text-muted-foreground max-w-md">
                        The leaderboard is temporarily empty. Try again later.
                      </p>
                    </div>
                  )}
              </>
            )}
          </div>
        </div>
      </div>
    )
  }
