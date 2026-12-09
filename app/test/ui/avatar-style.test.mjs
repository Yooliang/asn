// 自動頭像的風格（#2826）：預設「機器人臉」、可換成清單裡的任何一種、只存這台設備、換了畫面跟著重畫。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as Vue from 'vue'
import { autoAvatarDataUrl, autoAvatarSvg } from '../../ui/lib/avatar/avatar.mjs'
import { currentAvatarStyle, loadAvatarStyle, setAvatarStyle, syncAvatarStyle } from '../../ui/lib/avatar/avatar-style.mjs'
import { AVATAR_STYLES, DEFAULT_AVATAR_STYLE, avatarStyleOf } from '../../ui/lib/avatar/avatar-styles.mjs'
import { botttsNeutral, createAvatar, shapes } from '../../ui/vendor/dicebear.mjs'

const SEED = 'W/W-政策'
const drawn = style => createAvatar(style, { seed: SEED }).toString()

test('清單：九種、代號與名稱都不重複，預設是機器人臉、排第一', () => {
  assert.equal(AVATAR_STYLES.length, 9)
  assert.equal(new Set(AVATAR_STYLES.map(s => s.id)).size, 9)
  assert.equal(new Set(AVATAR_STYLES.map(s => s.name)).size, 9)
  assert.equal(AVATAR_STYLES[0].id, DEFAULT_AVATAR_STYLE)
  assert.equal(avatarStyleOf(DEFAULT_AVATAR_STYLE).name, '機器人臉')
  assert.deepEqual(AVATAR_STYLES.filter(s => s.credit).map(s => s.id), ['big-ears-neutral'], '要署名的只有大耳卡通臉')
})

test('沒選過：畫的是機器人臉，不是原本的幾何圖形', () => {
  assert.equal(currentAvatarStyle(), 'bottts-neutral')
  assert.equal(autoAvatarSvg(SEED), drawn(botttsNeutral))
  assert.notEqual(autoAvatarSvg(SEED), drawn(shapes))
})

test('快取分風格：同一個代號先畫預設、再要別種，拿到的是那一種', () => {
  const a = autoAvatarDataUrl(SEED)
  const b = autoAvatarDataUrl(SEED, 'shapes')
  assert.notEqual(a, b)
  assert.equal(decodeURIComponent(b.slice(b.indexOf(',') + 1)), drawn(shapes))
  assert.equal(autoAvatarDataUrl(SEED), a)
})

test('清單裡每一種都載得到、畫出來各不相同，沒有腳本與外部連結', async () => {
  const seen = new Set()
  for (const { id } of AVATAR_STYLES) {
    assert.ok(await loadAvatarStyle(id), `${id} 載不到（release/prep.mjs 沒打出來？）`)
    const svg = autoAvatarSvg(SEED, id)
    assert.ok(svg.startsWith('<svg ') && svg.endsWith('</svg>'), id)
    const body = svg.replace(/<metadata[\s\S]*?<\/metadata>/, '')
    assert.ok(!/<script|onload=|onclick=|https?:\/\/(?!www\.w3\.org)/i.test(body), `${id} 有腳本或外部連結`)
    seen.add(svg)
  }
  assert.equal(seen.size, AVATAR_STYLES.length)
})

test('換風格：畫面上用到頭像的地方自己重畫；換回來是原本那張', () => {
  globalThis.Vue = Vue
  try {
    const shown = Vue.computed(() => autoAvatarDataUrl(SEED))
    const before = shown.value
    setAvatarStyle('shapes')
    assert.equal(currentAvatarStyle(), 'shapes')
    assert.notEqual(shown.value, before)
    syncAvatarStyle(DEFAULT_AVATAR_STYLE)   // 別的視窗改回來
    assert.equal(shown.value, before)
  } finally { delete globalThis.Vue }
})

test('不認得的值（舊的或壞掉的）當預設', () => {
  setAvatarStyle('shapes')
  setAvatarStyle('沒有這種')
  assert.equal(currentAvatarStyle(), DEFAULT_AVATAR_STYLE)
})
