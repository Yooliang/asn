import { mergePins, normalizePins } from './chat-pins.mjs'
import { createMergeSync, syncMergedOnce } from '../core/merge-sync.mjs'

const byId = (a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
export const canonPins = s => {
  const n = normalizePins(s)
  return JSON.stringify([[...n.pins].sort(byId).map(p => [p.id, p.at]), [...n.unpinned].sort(byId).map(p => [p.id, p.at])])
}

const PINS = {
  field: 'pins',
  normalize: normalizePins,
  merge: mergePins,
  canon: canonPins,
  isEmpty: n => n.pins.length === 0 && n.unpinned.length === 0,
  toBody: (n, rev) => ({ pins: n.pins, unpinned: n.unpinned, rev }),
}

export const syncPinsOnce = o => syncMergedOnce({ ...o, kind: PINS })
export const createPinsSync = ({ getPins, setPins, ...o }) => createMergeSync({ ...o, kind: PINS, getLocal: getPins, setLocal: setPins })
