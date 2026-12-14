// 分檔的頭像風格載不到（打包漏了）：那一格變灰、寫明不能選（#2826）。
// 放自己一支檔：node --test 每支各自一個行程，這裡弄壞的風格不會影響別支。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mountComponent } from '../helpers/render.mjs'
import { loadAvatarStyle } from '../../ui/lib/avatar/avatar-style.mjs'
import { AVATAR_STYLE_TEXT, avatarStyleOf } from '../../ui/lib/avatar/avatar-styles.mjs'

globalThis.__TAURI__ = { core: { invoke: async () => null } }
const { AsnAvatarStylePage } = await import('../../ui/parts/avatar-style-page.mjs')
const DOC = { globals: { Document: class FakeDocument {} } }

test('分檔載不到的那一格：變灰、不能選、寫明原因，原文進 log；其他格照常', async () => {
  const said = []
  const info = console.info
  console.info = (...a) => { said.push(a.join(' ')) }
  try {
    assert.equal(await loadAvatarStyle('thumbs', () => Promise.reject(new Error('缺檔'))), null)
  } finally { console.info = info }
  assert.match(said.join('\n'), /thumbs 載不到.*缺檔/)
  const m = mountComponent(AsnAvatarStylePage, { self: 'H/H-ASN' }, DOC)
  try {
    const card = id => m.find(`.avs-card[data-style="${id}"]`)
    assert.ok(card('thumbs').classList.contains('avs-off'))
    assert.ok(card('thumbs').querySelector('input').disabled)
    assert.equal(card('thumbs').querySelector('.avs-lic').textContent, AVATAR_STYLE_TEXT.broken)
    assert.ok(!card('lorelei').classList.contains('avs-off'))
    assert.ok(!card('lorelei').querySelector('input').disabled)
    assert.equal(card('lorelei').querySelector('.avs-lic').textContent, avatarStyleOf('lorelei').license)
  } finally { m.unmount() }
})
