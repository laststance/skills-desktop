import { configure } from 'vitest-browser-react/pure'

/**
 * Renders every browser test in `StrictMode`, as both windows of the app do
 * (`main.tsx`). The second render of `StrictMode` runs with the same values, so it
 * also takes the path on which the React Compiler reuses earlier results.
 */
configure({ reactStrictMode: true })
