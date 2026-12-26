import { peerVerifyPanel } from '../roster/narrow-settings.mjs'

export const TERM_FETCH_READ_MS = 5000

export function watchTermFetch({ watch, onBeforeUnmount, state, open, read, wait = setTimeout, stopWait = clearTimeout }) {
  let timer = 0, alive = true
  const due = () => state.termFetch === 'fetching' || (state.termFetch === 'failed' && open())
  const next = () => {
    stopWait(timer)
    timer = due() ? wait(async () => { await read(); if (alive) next() }, TERM_FETCH_READ_MS) : 0
  }
  watch(due, next, { immediate: true })
  watch(open, on => { if (on) void read() })
  onBeforeUnmount(() => { alive = false; stopWait(timer) })
}

export const shownSettingCat = ({ mode, panelWins, cat, narrowPanel, ...wide }) => {
  if (mode === 'split') return panelWins.includes('setting') ? cat : ''
  return peerVerifyPanel({ ...wide, cat, narrowPanel })?.catKey ?? ''
}
