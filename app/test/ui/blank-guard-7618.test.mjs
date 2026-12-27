import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { BLANK_WAIT_MS, guardBlankScreen } from '../../ui/lib/core/blank-guard.mjs'
import { mountComponent } from '../helpers/render.mjs'

const read = p => fs.readFileSync(new URL(`../../ui/${p}`, import.meta.url), 'utf8')
const HINT = read('themes/base/style.css').match(/(#app\[v-cloak\]~\.boot-fail)\{[^}]*display:flex/)[1]
const later = ms => new Promise(r => setTimeout(r, ms))

async function withPage(check) {
  const env = mountComponent({ render: () => null })
  env.document.body.innerHTML = '<div id="app"></div><div class="boot-fail" role="alert">畫面載入失敗，請重開 ASN</div>'
  const { createApp, h, reactive } = env.Vue
  const st = reactive({ list: ['a'], page: 1 })
  const app = createApp({ render: () => h('main', { key: st.page }, st.list.map(x => h('p', x))) })
  app.config.errorHandler = () => {}
  const el = env.document.getElementById('app')
  app.mount(el)
  guardBlankScreen(el, { wait: 20 })
  try { await check({ doc: env.document, el, st, told: () => Boolean(env.document.querySelector(HINT)), hint: env.document.querySelector('.boot-fail') }) } finally { app.unmount(); env.unmount() }
}

test('#7618 開好後畫到出錯、整頁變空白：馬上出現「畫面載入失敗，請重開 ASN」，不用再等 15 秒', async () => {
  await withPage(async ({ el, st, told, hint }) => {
    await later(40)
    assert.equal(told(), false, '平常不出現')
    st.list = null
    await later(60)
    assert.equal(el.textContent.trim(), '', '前提：這樣真的會整頁空白')
    assert.equal(told(), true)
    assert.equal(hint.style.animationDelay, '0s')
  })
})

test('#7618 畫面自己恢復：說明跟著收掉', async () => {
  await withPage(async ({ el, st, told, hint }) => {
    el.replaceChildren()
    await later(60)
    assert.equal(told(), true)
    el.append(el.ownerDocument.createElement('main'))
    await later(60)
    assert.equal(told(), false)
    assert.equal(hint.style.animationDelay, '')
    assert.ok(st)
  })
})

test('#7618 換頁時整塊換掉、短暫空白都不算', async () => {
  await withPage(async ({ el, st, told }) => {
    st.page = 2
    await later(60)
    assert.equal(told(), false, '換掉整塊')
    const kids = [...el.children]
    el.replaceChildren()
    await later(8)
    assert.equal(told(), false, '剛空掉時先不說')
    el.append(...kids)
    await later(60)
    assert.equal(told(), false, '馬上補回來')
  })
  assert.ok(BLANK_WAIT_MS >= 500 && BLANK_WAIT_MS <= 1500, '一秒左右')
})

test('#7618 沒有那句說明的頁面不會因此出錯', async () => {
  await withPage(async ({ doc, el, hint }) => {
    hint.remove()
    assert.doesNotThrow(() => guardBlankScreen(el))
    assert.ok(doc)
  })
})

test('#7618 接線：主視窗、獨立對話視窗、獨立設定視窗掛好後都接上', () => {
  for (const p of ['list', 'chat', 'panel']) assert.match(read(`pages/${p}/${p}.js`), /app\.mount\('#app'\)\n(?:.*\n)?guardBlankScreen\(document\.getElementById\('app'\)\)/, p)
})
