import { configureStore } from '@reduxjs/toolkit'
import { Provider } from 'react-redux'
import { toast } from 'sonner'
import { beforeEach, describe, expect, onTestFinished, test, vi } from 'vitest'
import { page, userEvent } from 'vitest/browser'
import { render } from 'vitest-browser-react'

import { AppToaster } from '@/renderer/src/components/AppToaster'
import agentsReducer from '@/renderer/src/redux/slices/agentsSlice'
import rendererPreferencesReducer, {
  setInspectorOpen,
} from '@/renderer/src/redux/slices/rendererPreferencesSlice'
import settingsReducer from '@/renderer/src/redux/slices/settingsSlice'
import skillsReducer, {
  fetchSkills,
  selectIsSkillDetailDialogOpen,
  selectSkill,
} from '@/renderer/src/redux/slices/skillsSlice'
import themeReducer from '@/renderer/src/redux/slices/themeSlice'
import uiReducer from '@/renderer/src/redux/slices/uiSlice'
import { DEFAULT_SETTINGS } from '@/shared/settings'
import {
  toAbsolutePath,
  toSkillName,
  toSymlinkCount,
  type Skill,
} from '@/shared/types'

import { SkillDetailDialog } from './SkillDetailDialog'

import '@/renderer/src/styles/globals.css'

// The file preview loads through IPC; these specs are about the dialog around it.
vi.mock('@/renderer/src/components/skills/CodePreview', () => ({
  CodePreview: () => <p>File preview</p>,
}))

const skill: Skill = {
  name: toSkillName('task'),
  path: toAbsolutePath('/skills/task'),
  description: 'Task management',
  symlinks: [],
  symlinkCount: toSymlinkCount(0),
  isSource: true,
  isOrphan: false,
}

beforeEach(async () => {
  await page.viewport(1200, 800)
})

/** The dialog and the toasts as {@link App} mounts them, over a stand-in for the list or the Tree. */
async function renderDialog(list = <main id="main-content" tabIndex={-1} />) {
  const store = configureStore({
    reducer: {
      agents: agentsReducer,
      rendererPreferences: rendererPreferencesReducer,
      settings: settingsReducer,
      skills: skillsReducer,
      theme: themeReducer,
      ui: uiReducer,
    },
    preloadedState: {
      settings: { ...DEFAULT_SETTINGS, defaultSkillTab: 'files' as const },
    },
  })
  store.dispatch(fetchSkills.fulfilled([skill], 'seed', undefined))
  store.dispatch(setInspectorOpen(false))
  const screen = await render(
    <Provider store={store}>
      {list}
      <AppToaster
        isAboveDialog={selectIsSkillDetailDialogOpen(store.getState())}
      />
      <SkillDetailDialog />
    </Provider>,
  )
  return { screen, store }
}

describe('SkillDetailDialog', () => {
  test('shows the clicked skill with its name once, as the name of the dialog', async () => {
    // Arrange
    const { screen, store } = await renderDialog()
    expect(screen.getByRole('dialog').query()).toBeNull()

    // Act
    store.dispatch(selectSkill(skill))

    // Assert
    const dialog = screen.getByRole('dialog', { name: 'task' })
    await expect.element(dialog).toBeVisible()
    await expect.element(dialog.getByText('File preview')).toBeVisible()
    expect(dialog.getByText('task', { exact: true }).elements()).toHaveLength(1)
  })

  test('stays closed while the Inspector is open, which shows the skill itself', async () => {
    // Arrange
    const { screen, store } = await renderDialog()
    store.dispatch(setInspectorOpen(true))

    // Act
    store.dispatch(selectSkill(skill))

    // Assert
    expect(selectIsSkillDetailDialogOpen(store.getState())).toBe(false)
    expect(screen.getByRole('dialog').query()).toBeNull()
  })

  test('opening the Inspector closes the dialog and keeps the skill selected', async () => {
    // Arrange
    const { screen, store } = await renderDialog()
    store.dispatch(selectSkill(skill))
    await expect.element(screen.getByRole('dialog')).toBeVisible()

    // Act
    store.dispatch(setInspectorOpen(true))

    // Assert
    await expect.poll(() => screen.getByRole('dialog').query()).toBeNull()
    expect(store.getState().skills.selectedSkill?.name).toBe('task')
  })

  test('Esc ends the inspection and gives the keyboard back to the list', async () => {
    // Arrange
    const { screen, store } = await renderDialog()
    store.dispatch(selectSkill(skill))
    await expect.element(screen.getByRole('dialog')).toBeVisible()

    // Act
    await userEvent.keyboard('{Escape}')

    // Assert
    await expect.poll(() => screen.getByRole('dialog').query()).toBeNull()
    expect(store.getState().skills.selectedSkill).toBeNull()
    await expect.poll(() => document.activeElement?.id).toBe('main-content')
  })

  test('closing gives the keyboard back to the Tree when that is what is shown', async () => {
    // Arrange
    const { screen, store } = await renderDialog(
      <main id="main-content" tabIndex={-1}>
        <div role="tree" tabIndex={0} aria-label="Installed skills" />
      </main>,
    )
    store.dispatch(selectSkill(skill))
    await expect.element(screen.getByRole('dialog')).toBeVisible()

    // Act
    await screen.getByRole('button', { name: 'Close' }).click()

    // Assert
    await expect
      .poll(() => document.activeElement?.getAttribute('role'))
      .toBe('tree')
  })

  test('closes when the skill disappears on a refresh', async () => {
    // Arrange
    const { screen, store } = await renderDialog()
    store.dispatch(selectSkill(skill))
    await expect.element(screen.getByRole('dialog')).toBeVisible()

    // Act
    store.dispatch(fetchSkills.fulfilled([], 'refresh', undefined))

    // Assert
    await expect.poll(() => screen.getByRole('dialog').query()).toBeNull()
  })

  test('stays inside an 800x600 window with 32px around it', async () => {
    // Arrange
    await page.viewport(800, 600)
    const { screen, store } = await renderDialog()

    // Act
    store.dispatch(selectSkill(skill))
    const dialog = screen.getByRole('dialog')
    await expect.element(dialog).toBeVisible()

    // Assert — poll past the zoom-in of the entrance
    await expect
      .poll(() => {
        const rect = dialog.element().getBoundingClientRect()
        return [rect.left, rect.top, rect.right, rect.bottom].map(Math.round)
      })
      .toEqual([32, 32, 768, 568])
  })
})

describe('Undo of a delete while the dialog is open', () => {
  test('takes the click and leaves the dialog open', async () => {
    // Arrange
    const { store, screen } = await renderDialog()
    store.dispatch(selectSkill(skill))
    // App re-renders the toaster with the dialog; this harness does it by hand.
    await screen.rerender(
      <Provider store={store}>
        <main id="main-content" tabIndex={-1} />
        <AppToaster isAboveDialog />
        <SkillDetailDialog />
      </Provider>,
    )
    await expect.element(screen.getByRole('dialog')).toBeVisible()
    const undo = vi.fn()
    const id = toast('Deleted 1 skill', {
      duration: Infinity,
      action: { label: 'Undo', onClick: undo },
    })
    onTestFinished(() => {
      toast.dismiss(id)
    })

    // Act — a real pointer click, which an open dialog blocks by default
    await expect.element(screen.getByText('Undo')).toBeVisible()
    await userEvent.click(screen.getByText('Undo').element())

    // Assert
    expect(undo).toHaveBeenCalledTimes(1)
    await expect.element(screen.getByRole('dialog')).toBeVisible()
  })
})
