import { blend, type Color, parse, wcagContrast } from 'culori'

/**
 * Switch the page to one palette and paint it, as the app does. The color
 * tokens live under `.dark` and `.light`: without either, every tint is
 * transparent and any contrast looks fine. Contrast tests call it first.
 * @param mode - Palette to paint.
 * @returns A function that puts the page back.
 * @example
 * onTestFinished(paintPage('light'))
 */
export function paintPage(mode: 'dark' | 'light'): () => void {
  document.documentElement.classList.add(mode)
  document.body.style.backgroundColor = 'var(--background)'
  return (): void => {
    document.documentElement.classList.remove(mode)
    document.body.style.backgroundColor = ''
  }
}

/**
 * Measure the WCAG contrast of an element's color against everything painted
 * behind it. It waits for running color transitions first, because a highlight
 * that is still fading in always looks readable.
 * @param element - Text or icon to measure.
 * @param property - Color to measure, such as the border of an empty checkbox.
 * @example await readContrast(row.getByText('alpha').element()) // => 15.9
 */
export async function readContrast(
  element: Element,
  property: 'color' | 'borderColor' = 'color',
): Promise<number> {
  const backgrounds: Color[] = []
  for (
    let layer: Element | null = element;
    layer !== null;
    layer = layer.parentElement
  ) {
    await Promise.all(
      layer.getAnimations().map(async ({ finished }) => finished),
    )
    const color = parse(getComputedStyle(layer).backgroundColor)
    if (color) backgrounds.unshift(color)
  }
  // The page itself is white under every translucent layer.
  const surface = blend(['white', ...backgrounds])
  return wcagContrast(getComputedStyle(element)[property], surface)
}
