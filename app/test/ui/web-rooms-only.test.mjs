import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createFirstLook } from '../../ui/lib/roster/tabs.mjs'

function page({ web = true, wide = true, all = [{ key: 'WEB', total: 0 }], rooms = 0, loaded = false } = {}) {
  const s = { all, rooms, loaded, tab: all[0].key }
  const first = createFirstLook({ web, tabs: () => s.all, rooms: () => s.rooms, wide: () => wide, loaded: () => s.loaded, tab: () => s.tab, open: key => { s.tab = key } })
  return { s, step: next => { Object.assign(s, next); first.look(); return s.tab }, go: key => { first.settle(); s.tab = key } }
}

test('#7567 網頁版寬版：帳號裡沒有夥伴、有群組，名單和群組都讀到就停在「對話」，誰先到都一樣', () => {
  const a = page()
  assert.deepEqual([a.step({}), a.step({ loaded: true }), a.step({ rooms: 1 })], ['WEB', 'WEB', 'chats'])
  const b = page()
  assert.deepEqual([b.step({ rooms: 1 }), b.step({ loaded: true })], ['WEB', 'chats'])
})

test('#7567 只帶一次：自己點回「夥伴」、或先點了別的分頁，就不再換', () => {
  const back = page({ rooms: 1, loaded: true })
  assert.equal(back.step({}), 'chats')
  back.go('WEB')
  assert.equal(back.step({ rooms: 2 }), 'WEB')
  const early = page({ loaded: true })
  early.go('WEB')
  assert.equal(early.step({ rooms: 1 }), 'WEB')
  const away = page()
  away.s.tab = 'settings'
  assert.equal(away.step({ loaded: true, rooms: 1 }), 'settings')
})

test('#7567 有夥伴、沒有群組、窄版、不是網頁版：照舊停在「夥伴」', () => {
  assert.equal(page({ all: [{ key: 'OFFICE', total: 2 }], rooms: 1, loaded: true }).step({}), 'OFFICE')
  assert.equal(page({ loaded: true }).step({}), 'WEB')
  assert.equal(page({ wide: false, rooms: 1, loaded: true }).step({}), 'WEB')
  assert.equal(page({ web: false, rooms: 1, loaded: true }).step({}), 'WEB')
})

test('#7567 名單頁有接上：名單、分頁、群組任何一個變動都會再看一次', () => {
  const src = readFileSync(new URL('../../ui/pages/list/use-tabs-prefs.mjs', import.meta.url), 'utf8')
  assert.match(src, /watch\(\[rosterReady, dev, roomRows\], firstLook\.look, \{ immediate: true \}\)/)
  assert.match(src, /function goTop\(key\) \{\s+firstLook\.settle\(\)/)
})
