import type React from 'react'
import { match, P } from 'ts-pattern'

import { Checkbox } from '@/renderer/src/components/ui/checkbox'
import { cn } from '@/renderer/src/lib/utils'
import type { AgentId } from '@/shared/types'

type CheckboxCheckedState = boolean | 'indeterminate'

interface AgentSelectionOptionProps {
  agentId: AgentId
  checkboxId: string
  name: string
  checked: boolean
  disabled: boolean
  secondaryLabel?: string
  onToggle: (agentId: AgentId) => void
}

/**
 * Shared selectable agent row for the Create symlink and Copy dialogs.
 *
 * Both flows need the same click handling: row click toggles, checkbox click
 * does not bubble back into the row, and disabled rows remain visibly inert.
 * Keeping that behavior in one component prevents the dialogs from drifting.
 *
 * @param props - Agent row state and toggle callback
 * @returns A checkbox row suitable for modal destination selection
 * @example
 * <AgentSelectionOption agentId="codex" checkboxId="copy-codex" name="Codex" checked={false} disabled={false} onToggle={toggle} />
 */
export const AgentSelectionOption = function AgentSelectionOption({
  agentId,
  checkboxId,
  name,
  checked,
  disabled,
  secondaryLabel,
  onToggle,
}: AgentSelectionOptionProps): React.ReactElement {
  const handleToggle = (_checked?: CheckboxCheckedState): void => {
    // disabled is boolean.
    match(disabled)
      .with(false, () => {
        onToggle(agentId)
      })
      .with(true, () => undefined)
      .exhaustive()
  }

  // Native row clicks use a named handler wrapper instead of passing
  // handleToggle directly to the intrinsic <div>.
  const handleRowClick = (): void => {
    handleToggle()
  }

  const handleCheckboxClick = (event: React.MouseEvent): void => {
    event.stopPropagation()
  }

  return (
    // react-doctor-disable-next-line react-doctor/click-events-have-key-events, react-doctor/no-static-element-interactions -- the row onClick is a mouse-only convenience that delegates to the keyboard-accessible <Checkbox> inside (it owns onCheckedChange); the real control is focusable and operable, so no separate row keyboard handler/role is needed.
    <div
      className={cn(
        'flex items-center gap-3 p-2 rounded-md',
        // disabled is boolean.
        match(disabled)
          .with(true, () => 'cursor-not-allowed text-muted-foreground')
          .with(false, () => 'cursor-pointer transition-colors hover:bg-muted')
          .exhaustive(),
      )}
      onClick={handleRowClick}
    >
      <Checkbox
        id={checkboxId}
        aria-label={name}
        aria-describedby={secondaryLabel ? `${checkboxId}-reason` : undefined}
        checked={checked}
        onClick={handleCheckboxClick}
        onCheckedChange={handleToggle}
        disabled={disabled}
      />

      <div
        className={cn(
          'text-sm',
          // disabled is boolean.
          match(disabled)
            .with(true, () => 'cursor-not-allowed')
            .with(false, () => 'cursor-pointer')
            .exhaustive(),
        )}
      >
        {name}
        {
          // secondaryLabel is string | undefined.
          match(secondaryLabel)
            .with(P.nonNullable, (secondaryLabel) => (
              <span
                id={`${checkboxId}-reason`}
                className="text-xs text-muted-foreground ml-2"
              >
                {secondaryLabel}
              </span>
            ))
            .with(undefined, () => null)
            .exhaustive()
        }
      </div>
    </div>
  )
}
