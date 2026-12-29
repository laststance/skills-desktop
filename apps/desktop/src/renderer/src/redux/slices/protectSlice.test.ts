import { configureStore } from '@reduxjs/toolkit'
import { expect, test } from 'vitest'

import { toSkillName } from '@/shared/types'

import protectReducer, { forgetSavedProtection } from './protectSlice'

test('forgets the names the upgrade settled and keeps the ones that wait for the next launch', () => {
  // Arrange — as an older version saved them, with and without an identity
  const store = configureStore({
    reducer: { protect: protectReducer },
    preloadedState: {
      protect: {
        items: [
          { name: toSkillName('rex'), identity: { dev: 1, ino: 2 } },
          { name: toSkillName('yomiyasu') },
          { name: toSkillName('on-another-disk') },
        ],
      },
    },
  })

  // Act
  store.dispatch(
    forgetSavedProtection([toSkillName('rex'), toSkillName('yomiyasu')]),
  )

  // Assert
  expect(store.getState().protect.items).toEqual([{ name: 'on-another-disk' }])
})
