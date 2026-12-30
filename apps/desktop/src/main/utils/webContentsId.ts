import type { Brand } from '@/shared/types'

/**
 * `webContents.id` of the window that asked. An image draft remembers it, so
 * closing that window discards the draft and no other one.
 * @example 3
 */
export type WebContentsId = Brand<number, 'WebContentsId'>

/** @example toWebContentsId(event.sender.id) */
export const toWebContentsId = (value: number): WebContentsId =>
  value as WebContentsId
