import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mountComponent } from '../helpers/render.mjs'
import { autoAvatarDataUrl } from '../../ui/lib/avatar/avatar.mjs'
import { avatarStyleBroken, loadAvatarStyle } from '../../ui/lib/avatar/avatar-style.mjs'
import { AVATAR_STYLE_TEXT, AVATAR_STYLES } from '../../ui/lib/avatar/avatar-styles.mjs'

globalThis.__TAURI__ = { core: { invoke: async () => null } }
const { AsnAvatarStylePage } = await import('../../ui/parts/avatar-style-page.mjs')
const DOC = { globals: { Document: class FakeDocument {} } }
const offline = () => Promise.reject(new TypeError('Failed to fetch dynamically imported module'))
const SPLIT = AVATAR_STYLES.filter(s => !s.main).map(s => s.id)

const quiet = async work => {
  const { info } = console
  console.info = () => {}
  try { return await work() } finally { console.info = info }
}
const page = () => {
  const m = mountComponent(AsnAvatarStylePage, { self: 'H/H-ASN' }, DOC)
  return { m, off: () => m.findAll('.avs-card.avs-off').map(c => c.dataset.style), words: id => m.find(`.avs-card[data-style="${id}"] .avs-lic`).textContent }
}

test('#8457 斷線時載不到的風格：畫頭像不會一直重試；網路回來再打開那一頁就重載，載到就能選', async () => {
  let tries = 0
  await quiet(async () => { for (const id of SPLIT) assert.equal(await loadAvatarStyle(id, () => { tries++; return offline() }), null) })
  assert.equal(tries, SPLIT.length)
  const drawn = autoAvatarDataUrl('H/H-ASN', SPLIT[0])
  await new Promise(r => setTimeout(r, 100))
  assert.equal(avatarStyleBroken(SPLIT[0]), true, '畫頭像不自己重試')
  const p = page()
  try {
    assert.deepEqual(p.off(), SPLIT)
    assert.equal(p.words(SPLIT[0]), AVATAR_STYLE_TEXT.broken)
    for (let i = 0; i < 200 && p.off().length; i++) { await new Promise(r => setTimeout(r, 10)); await p.m.nextTick() }
    assert.deepEqual(p.off(), [])
    assert.ok(!p.m.find(`.avs-card[data-style="${SPLIT[0]}"] input`).disabled)
    assert.notEqual(autoAvatarDataUrl('H/H-ASN', SPLIT[0]), drawn, '載到之後畫的是那一種')
  } finally { p.m.unmount() }
})
