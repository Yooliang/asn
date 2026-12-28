const MAX_BOXES = 4096
const BRANDS = new Set(['heic', 'heix', 'heim', 'heis', 'hevc', 'hevx', 'mif1', 'msf1', 'avif', 'avis'])
const HEIC_BRANDS = new Set(['heic', 'heix', 'heim', 'heis', 'hevc', 'hevx'])

const four = (b, at) => String.fromCharCode(b[at], b[at + 1], b[at + 2], b[at + 3])

function uint(b, at, n) {
  if (n === 0) return 0
  if (at < 0 || at + n > b.length) return null
  let v = 0
  for (let i = 0; i < n; i++) v = v * 256 + b[at + i]
  return v
}

function boxes(b, from, to) {
  const out = []
  let i = from
  while (i + 8 <= to && out.length < MAX_BOXES) {
    let size = uint(b, i, 4), head = 8
    if (size === 1) { size = uint(b, i + 8, 8); head = 16 } else if (size === 0) size = to - i
    if (size === null || size < head || i + size > to) break
    out.push({ type: four(b, i + 4), at: i, data: i + head, end: i + size })
    i += size
  }
  return out
}

function exifItems(b, iinf) {
  const v = b[iinf.data]
  const p = iinf.data + 4 + (v === 0 ? 2 : 4)
  if (p > iinf.end) return []
  return boxes(b, p, iinf.end).filter(x => x.type === 'infe' && b[x.data] >= 2).flatMap(x => {
    const wide = b[x.data] >= 3
    const id = uint(b, x.data + 4, wide ? 4 : 2)
    const at = x.data + 4 + (wide ? 4 : 2) + 2
    return id !== null && at + 4 <= x.end && four(b, at) === 'Exif' ? [id] : []
  })
}

function locate(b, iloc, want) {
  const v = b[iloc.data]
  let p = iloc.data + 4
  const sizes = uint(b, p, 1), more = uint(b, p + 1, 1)
  if (sizes === null || more === null || v > 2) return null
  const offSize = sizes >> 4, lenSize = sizes & 15, baseSize = more >> 4, idxSize = v > 0 ? more & 15 : 0
  p += 2
  const count = uint(b, p, v < 2 ? 2 : 4)
  if (count === null) return null
  p += v < 2 ? 2 : 4
  for (let k = 0; k < count && p < iloc.end; k++) {
    const id = uint(b, p, v < 2 ? 2 : 4)
    p += v < 2 ? 2 : 4
    const method = v > 0 ? (uint(b, p, 2) ?? -1) & 15 : 0
    if (v > 0) p += 2
    p += 2
    const base = uint(b, p, baseSize)
    p += baseSize
    const extents = uint(b, p, 2)
    p += 2
    if (id === null || base === null || extents === null) return null
    let first = null
    for (let e = 0; e < extents; e++) {
      p += idxSize
      const off = uint(b, p, offSize), len = uint(b, p + offSize, lenSize)
      p += offSize + lenSize
      if (off === null || len === null) return null
      if (e === 0) first = { off: base + off, len }
    }
    if (id === want && first && extents === 1) return { method, ...first }
  }
  return null
}

function brandsOf(b) {
  if (!(b instanceof Uint8Array) || b.length < 16 || four(b, 4) !== 'ftyp') return null
  const ftyp = boxes(b, 0, b.length)[0]
  if (!ftyp || ftyp.type !== 'ftyp') return null
  const brands = [four(b, ftyp.data)]
  for (let i = ftyp.data + 8; i + 4 <= ftyp.end; i += 4) brands.push(four(b, i))
  return brands
}

export const isHeicBytes = b => { const brands = brandsOf(b) ?? []; return !brands.some(x => x === 'avif' || x === 'avis') && brands.some(x => HEIC_BRANDS.has(x)) }

export function heifTiff(b) {
  const brands = brandsOf(b)
  if (!brands || !brands.some(x => BRANDS.has(x))) return null
  const top = boxes(b, 0, b.length)
  const meta = top.find(x => x.type === 'meta')
  if (!meta) return null
  const inner = boxes(b, meta.data + 4, meta.end)
  const iinf = inner.find(x => x.type === 'iinf'), iloc = inner.find(x => x.type === 'iloc'), idat = inner.find(x => x.type === 'idat')
  if (!iinf || !iloc) return null
  for (const id of exifItems(b, iinf)) {
    const loc = locate(b, iloc, id)
    if (!loc || loc.len < 8) continue
    const start = loc.method === 0 ? loc.off : loc.method === 1 && idat ? idat.data + loc.off : -1
    if (start < 0 || start + loc.len > (loc.method === 1 ? idat.end : b.length)) continue
    const skip = uint(b, start, 4)
    const tiff = start + 4 + skip
    if (skip === null || tiff + 8 > start + loc.len) continue
    return b.subarray(tiff, start + loc.len)
  }
  return null
}
