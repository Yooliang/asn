import { heifTiff } from './heif-exif.mjs'

export const GPS_IFD_TAG = 0x8825
const TYPE_SIZE = Object.freeze({ 1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 6: 1, 7: 1, 8: 2, 9: 4, 10: 8, 11: 4, 12: 8 })
const MAX_GPS_ENTRIES = 64
const PLACE_TAGS = new Set([0, 1, 2, 3, 4, 5, 6, 18])
const EXIF_HEAD = [0x45, 0x78, 0x69, 0x66, 0, 0]
const VP8X_EXIF = 0x08
const VP8X_ALPHA = 0x10

const ascii = (b, at, n) => String.fromCharCode(...b.subarray(at, at + n))
const startsWith = (b, at, sig) => sig.every((v, i) => b[at + i] === v)

function chunksOf(b, first) {
  const out = []
  let i = first
  while (i + 8 <= b.length) {
    const size = b[i + 4] | (b[i + 5] << 8) | (b[i + 6] << 16) | (b[i + 7] * 0x1000000)
    const end = i + 8 + size
    if (end > b.length) break
    out.push({ id: ascii(b, i, 4), at: i, data: i + 8, size })
    i = end + (size % 2)
  }
  return out
}

const tiffAt = (b, at) => (startsWith(b, at, EXIF_HEAD) ? at + 6 : at)

function tiffOf(b) {
  if (b.length > 4 && b[0] === 0xff && b[1] === 0xd8) {
    let i = 2
    while (i + 4 <= b.length && b[i] === 0xff) {
      const marker = b[i + 1]
      if (marker === 0xda || marker === 0xd9) break
      const len = (b[i + 2] << 8) | b[i + 3]
      if (marker === 0xe1 && startsWith(b, i + 4, EXIF_HEAD)) return b.subarray(i + 10, Math.min(b.length, i + 2 + len))
      i += 2 + len
    }
    return null
  }
  if (b.length > 12 && ascii(b, 0, 4) === 'RIFF' && ascii(b, 8, 4) === 'WEBP') {
    const c = chunksOf(b, 12).find(x => x.id === 'EXIF')
    return c ? b.subarray(tiffAt(b, c.data), c.data + c.size) : null
  }
  if (b.length > 8 && startsWith(b, 0, [0x89, 0x50, 0x4e, 0x47])) {
    let i = 8
    while (i + 12 <= b.length) {
      const size = ((b[i] << 24) >>> 0) + ((b[i + 1] << 16) | (b[i + 2] << 8) | b[i + 3])
      if (ascii(b, i + 4, 4) === 'eXIf') return b.subarray(tiffAt(b, i + 8), Math.min(b.length, i + 8 + size))
      i += 12 + size
    }
  }
  return heifTiff(b)
}

function reader(t) {
  const le = t[0] === 0x49 && t[1] === 0x49
  if (!le && !(t[0] === 0x4d && t[1] === 0x4d)) return null
  const dv = new DataView(t.buffer, t.byteOffset, t.byteLength)
  const u16 = at => (at + 2 <= t.length ? dv.getUint16(at, le) : null)
  const u32 = at => (at + 4 <= t.length ? dv.getUint32(at, le) : null)
  return u16(2) === 42 ? { le, u16, u32 } : null
}

export function gpsExif(bytes) {
  const t = bytes instanceof Uint8Array ? tiffOf(bytes) : null
  if (!t || t.length < 8) return null
  const r = reader(t)
  if (!r) return null
  const ifd0 = r.u32(4)
  const n0 = ifd0 === null ? null : r.u16(ifd0)
  if (n0 === null) return null
  let gps = null
  for (let k = 0; k < n0; k++) {
    const e = ifd0 + 2 + k * 12
    if (r.u16(e) === GPS_IFD_TAG) gps = r.u32(e + 8)
  }
  const n = gps === null ? null : r.u16(gps)
  if (!n || n > MAX_GPS_ENTRIES) return null
  const entries = []
  for (let k = 0; k < n; k++) {
    const e = gps + 2 + k * 12
    const tag = r.u16(e), type = r.u16(e + 2), count = r.u32(e + 4)
    if (tag === null || count === null || !TYPE_SIZE[type]) return null
    if (!PLACE_TAGS.has(tag)) continue
    const size = TYPE_SIZE[type] * count
    const from = size <= 4 ? e + 8 : r.u32(e + 8)
    if (from === null || from + size > t.length) return null
    entries.push({ tag, type, count, value: t.slice(from, from + size) })
  }
  if (!entries.some(e => e.tag === 2) || !entries.some(e => e.tag === 4)) return null
  return buildTiff(r.le, entries.sort((a, b) => a.tag - b.tag))
}

function buildTiff(le, entries) {
  const gpsAt = 8 + 2 + 12 + 4
  const dataAt = gpsAt + 2 + entries.length * 12 + 4
  const extra = entries.reduce((s, e) => s + (e.value.length > 4 ? e.value.length + (e.value.length % 2) : 0), 0)
  const out = new Uint8Array(dataAt + extra)
  const dv = new DataView(out.buffer)
  out.set(le ? [0x49, 0x49] : [0x4d, 0x4d], 0)
  dv.setUint16(2, 42, le)
  dv.setUint32(4, 8, le)
  dv.setUint16(8, 1, le)
  dv.setUint16(10, GPS_IFD_TAG, le)
  dv.setUint16(12, 4, le)
  dv.setUint32(14, 1, le)
  dv.setUint32(18, gpsAt, le)
  dv.setUint32(22, 0, le)
  dv.setUint16(gpsAt, entries.length, le)
  let data = dataAt
  entries.forEach((e, k) => {
    const at = gpsAt + 2 + k * 12
    dv.setUint16(at, e.tag, le)
    dv.setUint16(at + 2, e.type, le)
    dv.setUint32(at + 4, e.count, le)
    if (e.value.length <= 4) { out.set(e.value, at + 8); return }
    dv.setUint32(at + 8, data, le)
    out.set(e.value, data)
    data += e.value.length + (e.value.length % 2)
  })
  dv.setUint32(gpsAt + 2 + entries.length * 12, 0, le)
  return out
}

function vp8lAlpha(b, c) {
  return c.size >= 5 && b[c.data] === 0x2f && ((b[c.data + 4] >> 4) & 1) === 1
}

export function webpWithExif(webp, exif, width, height) {
  if (!(webp instanceof Uint8Array) || ascii(webp, 0, 4) !== 'RIFF' || ascii(webp, 8, 4) !== 'WEBP') return null
  if (!(exif instanceof Uint8Array) || !exif.length || !(width > 0 && height > 0)) return null
  const chunks = chunksOf(webp, 12).filter(c => c.id !== 'EXIF')
  if (!chunks.length) return null
  const parts = []
  const vp8x = chunks[0].id === 'VP8X' ? null : new Uint8Array(18)
  if (vp8x) {
    const dv = new DataView(vp8x.buffer)
    vp8x.set([0x56, 0x50, 0x38, 0x58], 0)
    dv.setUint32(4, 10, true)
    vp8x[8] = VP8X_EXIF | (chunks[0].id === 'VP8L' && vp8lAlpha(webp, chunks[0]) ? VP8X_ALPHA : 0)
    const w = width - 1, h = height - 1
    vp8x.set([w & 0xff, (w >> 8) & 0xff, (w >> 16) & 0xff, h & 0xff, (h >> 8) & 0xff, (h >> 16) & 0xff], 12)
    parts.push(vp8x)
  }
  for (const c of chunks) {
    const piece = webp.slice(c.at, c.data + c.size + (c.size % 2))
    if (c.id === 'VP8X') piece[8] |= VP8X_EXIF
    parts.push(piece)
  }
  const head = new Uint8Array(8)
  head.set([0x45, 0x58, 0x49, 0x46], 0)
  new DataView(head.buffer).setUint32(4, exif.length, true)
  parts.push(head, exif)
  if (exif.length % 2) parts.push(new Uint8Array(1))
  const total = 12 + parts.reduce((s, p) => s + p.length, 0)
  const out = new Uint8Array(total)
  out.set(webp.subarray(0, 12), 0)
  new DataView(out.buffer).setUint32(4, total - 8, true)
  let at = 12
  for (const p of parts) { out.set(p, at); at += p.length }
  return out
}
