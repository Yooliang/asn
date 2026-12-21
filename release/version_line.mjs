import fs from 'node:fs'
import { compareVersions } from './auto_publish_core.mjs'

const LINE_FILE = new URL('./version-line.json', import.meta.url)
const FLOOR_RE = /^\d+\.\d+\.0$/

export function loadFloor(file = LINE_FILE) {
  const floor = JSON.parse(fs.readFileSync(file, 'utf8')).floor
  if (typeof floor !== 'string' || !FLOOR_RE.test(floor)) throw new Error(`版本線下限要寫成 x.y.0，讀到 ${JSON.stringify(floor)}`)
  return floor
}

export const LINE_FLOOR = loadFloor()

export const nextPatch = v => {
  const [a, b, c] = v.split('.').map(Number)
  return `${a}.${b}.${c + 1}`
}

export const nextVersion = (v, floor = LINE_FLOOR) => (compareVersions(v, floor) < 0 ? nextPatch(floor) : nextPatch(v))

export const lineMilestone = (version = LINE_FLOOR, floor = LINE_FLOOR) => (compareVersions(version, floor) < 0 ? floor : version).split('.').slice(0, 2).join('.')
