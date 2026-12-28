import { FILE_MAX_BYTES } from './photo.mjs'

export const TRANSFER_BASE_MS = 120_000
export const TRANSFER_BYTES_PER_SEC = 50 * 1024
export const STEPS_AROUND_MS = 300_000

export const transferMs = bytes => TRANSFER_BASE_MS + Math.floor(Math.min(Math.max(Number(bytes) || 0, 0), FILE_MAX_BYTES) * 1000 / TRANSFER_BYTES_PER_SEC)

const bytesOf = data => Math.ceil(String(data ?? '').length * 3 / 4)
export const attachWaitMs = photo => transferMs(bytesOf(photo?.data)) + STEPS_AROUND_MS
