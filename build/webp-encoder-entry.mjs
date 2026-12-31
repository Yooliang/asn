import factory from '@jsquash/webp/codec/enc/webp_enc.js'
import wasm from '@jsquash/webp/codec/enc/webp_enc.wasm'
import { defaultOptions } from '@jsquash/webp/meta.js'

export async function openWebpEncoder() {
  const codec = await factory({ noInitialRun: true, wasmBinary: wasm })
  return ({ data, width, height }, quality) => codec.encode(data, width, height, { ...defaultOptions, method: 2, quality })
}
