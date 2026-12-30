import {
  useEffect,
  useRef,
  type DependencyList,
  type EffectCallback,
} from 'react'
import { match } from 'ts-pattern'

/**
 * Dependency list variant that rejects an empty array at compile time.
 */
type NonEmptyDependencyList = readonly [unknown, ...unknown[]]

/**
 * Run a React effect after re-renders while skipping the initial mount.
 *
 * Use this when local state is already initialized from props or Redux during
 * render, but still needs to respond to later broadcasts or dependency changes.
 *
 * @param effect - Work to run after a dependency changes post-mount.
 * @param deps - Dependency list that gates update-only re-runs.
 * @returns Nothing; React owns the optional cleanup returned by `effect`.
 * @example
 * useUpdateEffect(() => {
 *   setDraft(serverValue)
 * }, [serverValue])
 */
export function useUpdateEffect(effect: EffectCallback, deps?: undefined): void
export function useUpdateEffect(
  effect: EffectCallback,
  deps: NonEmptyDependencyList,
): void
export function useUpdateEffect(
  effect: EffectCallback,
  deps?: DependencyList,
): void {
  const hasMountedRef = useRef(false)

  useEffect(() => {
    // hasMountedRef.current is boolean.
    return match(hasMountedRef.current)
      .with(false, () => {
        hasMountedRef.current = true
        return undefined
      })
      .with(true, () => {
        // Once mounted, mirror standard useEffect cleanup semantics.
        return effect()
        // react-doctor-disable-next-line react-doctor/exhaustive-deps -- intentional useEffect wrapper (repo's no-direct-use-effect layer); `effect`/`deps` are parameters react-doctor cannot statically verify.
      })
      .exhaustive()
  }, deps)
}
