import type React from 'react'

/**
 * Tone variants for a `StatRow` value.
 * - `default`: neutral foreground; used when the count is informational.
 * - `primary`: brand accent; used when the count represents actionable work
 *   (e.g. "Symlinks to create" when there is something to do).
 * - `amber`: warning hue; used for conflict or skipped counts.
 */
type StatRowTone = 'default' | 'primary' | 'warning'

/**
 * Map of tone → utility classes applied to the value `<span>`. Centralised
 * here so the cleanup dialogs cannot drift on accent colour or weight.
 */
const VALUE_CLASS_BY_TONE: Record<StatRowTone, string> = {
  default: 'font-medium',
  primary: 'font-medium text-primary',
  warning: 'font-medium text-warning',
}

interface StatRowProps {
  /** Left-aligned label rendered in muted foreground. */
  label: React.ReactNode
  /** Right-aligned value rendered in `font-medium` plus the tone colour. */
  value: React.ReactNode
  /** Visual emphasis for `value`. Defaults to `'default'`. */
  tone?: StatRowTone
}

/**
 * One row of the "skills considered / symlinks to create / conflicts skipped"
 * count list rendered by {@link CleanupAgentDialog}. Keeps numeric emphasis
 * consistent across its recovery states.
 *
 * @example
 * <StatRow label="Skills in ~/.agents/skills" value={preview.totalSkills} />
 * @example
 * <StatRow label="Symlinks to create" value={missingCount} tone="primary" />
 * @example
 * <StatRow label="Conflicts (skipped)" value={conflictCount} tone="warning" />
 */
export const StatRow = function StatRow({
  label,
  value,
  tone = 'default',
}: StatRowProps): React.ReactElement {
  return (
    <div className="flex justify-between">
      <span className="text-muted-foreground">{label}</span>
      <span className={VALUE_CLASS_BY_TONE[tone]}>{value}</span>
    </div>
  )
}
