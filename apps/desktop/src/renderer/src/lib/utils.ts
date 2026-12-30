import { type ClassValue, clsx } from 'clsx'
import { extendTailwindMerge } from 'tailwind-merge'

/**
 * tailwind-merge only knows Tailwind's built-in font sizes, so it would treat
 * a custom `text-*` size as a text color: `text-settings-description` would
 * drop `text-muted-foreground`, or the reverse. This list hand-mirrors
 * `fontSize` in tailwind.config.ts (utils.test.ts fails when they drift) and
 * keeps size and color in their own conflict groups.
 */
const twMerge = extendTailwindMerge({
  extend: {
    classGroups: {
      'font-size': [
        { text: ['settings-description', 'control', 'dense', 'micro'] },
      ],
    },
  },
})

/**
 * Merge Tailwind classes with clsx
 * @param inputs - Class values to merge
 * @returns Merged class string
 * @example
 * cn('text-sm text-muted-foreground', 'text-settings-description')
 * // => 'text-muted-foreground text-settings-description'
 */
export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs))
}

/**
 * Primitive types comparable by `===`. Constrains `toggleArrayMember`
 * so an object literal can never silently slip through the reference-
 * equality check (e.g. `toggleArrayMember([{id:'a'}], {id:'a'})` would
 * always append, never remove — caught at compile time now).
 */
type Primitive = string | number | boolean | bigint | symbol | null | undefined

/**
 * Toggle membership of `value` in `arr`. Returns a new array with the
 * value appended if absent, or removed if present. Always returns a
 * fresh reference so callers can pass the result straight into a Redux
 * setter / IPC payload without aliasing the previous state.
 *
 * Used by hide-from-sidebar flows where the next state is the inverse
 * of current membership (right-click toggle in `AgentItem`, checkbox
 * flip in Settings → Agents pane). Equality is `===`, so the generic
 * is constrained to `Primitive` — passing an object literal is a
 * compile-time error rather than a silent reference-equality bug.
 * @param arr - The current array (treated as immutable)
 * @param value - The value to toggle
 * @returns A new array with `value` appended or removed
 * @example
 * toggleArrayMember(['a', 'b'], 'c') // => ['a', 'b', 'c']
 * toggleArrayMember(['a', 'b'], 'a') // => ['b']
 */
export function toggleArrayMember<T extends Primitive>(
  arr: readonly T[],
  value: T,
): T[] {
  return arr.includes(value)
    ? arr.filter((item) => item !== value)
    : [...arr, value]
}
