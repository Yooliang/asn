import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { compile, createSSRApp } from 'vue'
import { renderToString } from '@vue/server-renderer'
import { ADS } from '../../ui/lib/roster/tabs.mjs'

const html = fs.readFileSync(new URL('../../ui/pages/list/list.html', import.meta.url), 'utf8')
const slide = html.match(/<div class="hero-tx"[\s\S]*?<\/div>/)[0]
const draw = a => renderToString(createSSRApp({ render: compile(slide), data: () => ({ a }), methods: { pageSrc: () => '', openAd: () => {} } }))

test('開始頁的大幅廣告：沒有按鈕文字的那一則不畫按鈕，有文字的照畫', async () => {
  const drawn = await Promise.all(ADS.map(async a => [a.key, (await draw(a)).includes('<button')]))
  assert.deepEqual(drawn, ADS.map(a => [a.key, a.cta !== '']))
  assert.ok(ADS.some(a => a.cta === '') && ADS.some(a => a.cta !== ''))
})
