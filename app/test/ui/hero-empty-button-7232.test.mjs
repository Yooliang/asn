import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { ADS } from '../../ui/lib/roster/tabs.mjs'
import { assertNoEl, mountComponent } from '../helpers/render.mjs'

const page = readFileSync(new URL('../../ui/pages/list/list.html', import.meta.url), 'utf8')
const hero = page.match(/<div class="hero-tx" v-if="!pageSrc\(a\)">[\s\S]*?<\/div>/)[0]

test('#7232 寬版首頁大圖：沒有按鈕文字的那張不畫按鈕，有的照舊畫、按了開網頁', async () => {
  const opened = []
  const show = a => mountComponent({ template: `<div>${hero}</div>`, setup: () => ({ a, pageSrc: () => '', openAd: x => opened.push(x.url) }) })
  for (const a of ADS) {
    const m = show(a)
    try {
      assert.ok(m.container.textContent.includes(a.title))
      if (!a.cta) { assertNoEl(m, 'button'); continue }
      assert.equal(m.find('button').textContent.trim(), `${a.cta} ›`)
      m.find('button').click()
    } finally { m.unmount() }
  }
  assert.ok(ADS.some(a => !a.cta) && ADS.some(a => a.cta))
  assert.deepEqual(opened, ADS.filter(a => a.cta && a.url).map(a => a.url))
})
