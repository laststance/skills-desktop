import { useState } from 'react'

/**
 * Keeps the last value that was not null, for a dialog that names what it is
 * about. Its target becomes null the moment it closes, but its text stays on
 * screen for the 200ms of the exit animation and would read "Remove from ?".
 * @param value - What the dialog is about, or null while it closes.
 * @returns The value, or the last one before it became null.
 * @example const shownSkill = useLastValue(skillToUnlink)
 */
export function useLastValue<T>(value: T | null): T | null {
  const [lastValue, setLastValue] = useState(value)
  if (value !== null && value !== lastValue) setLastValue(value)
  return value ?? lastValue
}
