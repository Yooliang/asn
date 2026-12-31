import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import * as Vue from 'vue'
import { renderToString } from 'vue/server-renderer'
import { NewGuideCard } from '../../ui/lib/device/new-computer-guide-view.mjs'
import { GUIDE_VENDORS } from '../../ui/lib/device/new-computer-guide.mjs'

const read = p => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8')
globalThis.Vue = Vue
const page = read('ui/pages/list/use-devices-voice.mjs')
const html = read('ui/pages/list/list.html')
const rows = GUIDE_VENDORS.map(v => ({ key: v.key, label: v.label, action: 'login' }))
const SAYS = 'ASN 開不了這台電腦的終端機。請自己開一個終端機，輸入「grok login」登入。'

const press = async (key, fail) => {
  const msg = { value: { key: 'codex', kind: 'fail', text: '上一次的說明' } }
  const body = page.match(/^ {4}async function guideAct\(row\) \{[\s\S]*?\n {4}\}/m)[0]
  const act = new Function('GUIDE_VENDORS', 'guideMsg', 'agentInstall', 'cliLoginApi', `${body}\nreturn guideAct`)(
    GUIDE_VENDORS, msg, { openTerminal: async () => (fail ? SAYS : '') }, { login: async () => { if (fail) throw new Error(SAYS) } },
  )
  await act({ key, action: 'login' })
  const out = await renderToString(Vue.createSSRApp({ render: () => Vue.h(NewGuideCard, { rows, hint: msg.value }) }))
  return out.split('<li').filter(li => li.includes('role="alert"')).map(li => [li.match(/data-vendor="(\w+)"/)[1], li.includes(SAYS)])
}

test('#3052 登入的終端機開不起來：說明寫在按的那一家下面；開得起來就不寫', async () => {
  for (const key of ['claude', 'codex', 'grok']) {
    assert.deepEqual(await press(key, true), [[key, true]])
    assert.deepEqual(await press(key, false), [])
  }
})

test('#3052 夥伴和對話兩處引導卡都接上說明，卡片外面不再放一份', () => {
  const cards = html.match(/<new-guide-card [^>]*>/g)
  assert.deepEqual(cards.map(c => c.includes(':hint="guideMsg"')), [true, true])
  assert.equal(html.match(/guideMsg/g).length, 2)
})
