import { describe, expect, test } from 'vitest'

import {
  toBackgroundDisplayId,
  toBackgroundImageUrl,
  toBackgroundUploadId,
} from '@/shared/backgrounds'
import {
  DEFAULT_BACKGROUND_CROP,
  type BackgroundDisplay,
} from '@/shared/backgrounds'
import { toPixelWidth, toPixelHeight, toHttpUrl } from '@/shared/types'

import { getVisibleBackgroundCredit } from './getVisibleBackgroundCredit'

const unsplashDisplay: BackgroundDisplay = {
  selection: {
    source: { kind: 'builtin', builtinId: 'alpine-lake' },
    displayId: toBackgroundDisplayId('00000000-0000-4000-8000-000000000001'),
    crop: DEFAULT_BACKGROUND_CROP,
    aspect: 'original',
  },
  image: {
    url: toBackgroundImageUrl('https://images.unsplash.com/photo-1'),
    width: toPixelWidth(3840),
    height: toPixelHeight(2160),
  },
  crop: DEFAULT_BACKGROUND_CROP,
  title: 'Alpine lake',
  credit: {
    photographerName: 'Kellen Riggin',
    photographerUrl: toHttpUrl('https://unsplash.com/@kellenriggin'),
    photoUrl: toHttpUrl('https://unsplash.com/photos/alpine-lake'),
  },
}

describe('main-window background credit visibility', () => {
  test('credits the Unsplash photographer while the applied image is on screen', () => {
    // Arrange
    const failedUrl = null

    // Act
    const credit = getVisibleBackgroundCredit(unsplashDisplay, failedUrl)

    // Assert
    expect(credit).toEqual({
      photographerName: 'Kellen Riggin',
      photographerUrl: 'https://unsplash.com/@kellenriggin',
      photoUrl: 'https://unsplash.com/photos/alpine-lake',
    })
  })

  test('hides the credit while the applied image fails to load, leaving the corner to Retry', () => {
    // Arrange
    const failedUrl = toBackgroundImageUrl(
      'https://images.unsplash.com/photo-1',
    )

    // Act
    const credit = getVisibleBackgroundCredit(unsplashDisplay, failedUrl)

    // Assert
    expect(credit).toBeNull()
  })

  test('keeps crediting the current image when only a previously applied image failed', () => {
    // Arrange
    const failedUrl = toBackgroundImageUrl(
      'https://images.unsplash.com/photo-previous',
    )

    // Act
    const credit = getVisibleBackgroundCredit(unsplashDisplay, failedUrl)

    // Assert
    expect(credit).toEqual({
      photographerName: 'Kellen Riggin',
      photographerUrl: 'https://unsplash.com/@kellenriggin',
      photoUrl: 'https://unsplash.com/photos/alpine-lake',
    })
  })

  test('shows no credit for an uploaded image, which carries no attribution', () => {
    // Arrange
    const uploadDisplay: BackgroundDisplay = {
      ...unsplashDisplay,
      selection: {
        ...unsplashDisplay.selection,
        source: {
          kind: 'upload',
          uploadId: toBackgroundUploadId(
            '00000000-0000-4000-8000-000000000002',
          ),
        },
      },
      image: {
        url: toBackgroundImageUrl('data:image/webp;base64,UklGRg=='),
        width: toPixelWidth(3840),
        height: toPixelHeight(2160),
      },
      title: 'My photo',
      credit: null,
    }

    // Act
    const credit = getVisibleBackgroundCredit(uploadDisplay, null)

    // Assert
    expect(credit).toBeNull()
  })

  test('shows no credit before any background image is applied', () => {
    // Arrange
    const display = null

    // Act
    const credit = getVisibleBackgroundCredit(display, null)

    // Assert
    expect(credit).toBeNull()
  })
})
