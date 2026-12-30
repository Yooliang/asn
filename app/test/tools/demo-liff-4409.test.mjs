import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import vm from 'node:vm'
import { pathToFileURL } from 'node:url'
import { buildPreview } from '../../../site_demo/build.mjs'
import { GENERIC_FORBIDDEN } from '../../../build/lib/scan-names.mjs'
import { LIFF_DEMO_ENTRY, LIFF_ROUTE_KEY, memoryPage } from '../../../site_demo/lib/liff-page.mjs'
import { swapEntry } from '../../../site_demo/lib/pages.mjs'
import { scenarioHost } from '../../../site_demo/lib/scenario-host.mjs'
import { injectSource } from '../smoke/smoke-inject.mjs'
import { mountLiff } from '../../ui/lib/liff/liff-boot.mjs'
import { LIFF_COMMANDS } from '../../ui/lib/liff/liff-host.mjs'
import { LIFF_TEXT } from '../../ui/lib/liff/liff-login.mjs'
import { CARD_EMPTY_TEXT } from '../../ui/lib/rooms/groups.mjs'
import { webUnsupported } from '../../ui/lib/web/web-errors.mjs'

const built = async t => {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'asn-web-liff-'))
  t.after(() => fs.rmSync(out, { recursive: true, force: true }))
  const dist = path.join(out, 'dist')
  await buildPreview({ out: dist, prep: false, names: { renames: [], forbidden: GENERIC_FORBIDDEN }, log: () => {} })
  return dist
}

test('#4409 示範入口的網址歷程只在記憶體：路徑、查詢字串、記號照推照換', () => {
  const page = memoryPage('/c/g1?from=push#end')
  assert.deepEqual([page.location.pathname, page.location.search, page.location.hash, page.history.state], ['/c/g1', '?from=push', '#end', null])
  page.history.replaceState({ a: 1 }, '', '/')
  page.history.pushState({ b: 2 }, '', '/c/g2')
  assert.deepEqual(page.entries, [{ path: '/', state: { a: 1 } }, { path: '/c/g2', state: { b: 2 } }])
  assert.deepEqual([page.location.pathname, page.location.search, page.history.state], ['/c/g2', '', { b: 2 }])
  assert.equal(memoryPage(undefined).location.pathname, '/')
})

test('#4409 換入口：只換頁面自己那支模組，找不到就建置失敗', () => {
  const html = '<body>\n<script src="vue.js"></script>\n<script type="module" src="liff.js"></script>\n</body>'
  assert.equal(swapEntry(html, 'liff.js', '../../liff-demo.mjs'), '<body>\n<script src="vue.js"></script>\n<script type="module" src="../../liff-demo.mjs"></script>\n</body>')
  assert.throws(() => swapEntry(html, 'list.js', 'x.mjs'), /頁面沒有 list\.js 這個入口/)
})

const fakeInvoke = shim => {
  const table = JSON.parse(shim.match(/^\s*const T = (.*);$/m)[1])
  const sandbox = { console, setTimeout, setInterval, clearInterval, Date, localStorage: { removeItem() {}, setItem() {}, getItem: () => null } }
  vm.runInNewContext(['globalThis.window = globalThis;', injectSource(table)].join('\n'), sandbox)
  return { invoke: (cmd, args) => sandbox.__TAURI__.core.invoke(cmd, args), missing: sandbox.__smokeMissing }
}

const render = async app => {
  const Vue = globalThis.Vue ?? (globalThis.Vue = await import('vue'))
  const { renderToString } = await import('vue/server-renderer')
  const { LiffApp } = await import('../../ui/lib/liff/liff-app.mjs')
  const { LIFF_PARTS } = await import('../../ui/lib/liff/liff-parts.mjs')
  const ssr = Vue.createSSRApp(LiffApp, { app })
  const warned = []
  ssr.config.warnHandler = msg => warned.push(msg)
  for (const [tag, part] of Object.entries(LIFF_PARTS)) ssr.component(tag, part)
  const ctx = {}
  const html = await renderToString(ssr, ctx)
  assert.deepEqual(warned.filter(w => /Failed to resolve component|missing template/.test(w)), [], '頁面掛的零件要夠畫對話窗格（圖示也要註冊）')
  return html + Object.values(ctx.teleports ?? {}).join('')
}

const WANT = {
  list: { page: 'list', html: [/週末讀書會/, /<button class="room-btn liff-left"[^>]*>[\s\S]*舊專案[\s\S]*已移出/] },
  room: { page: 'room', html: [/<h1 class="liff-title">週末讀書會<\/h1>/, /下週六下午兩點見[\s\S]*助理 · 阿明的 AI[\s\S]*收到，謝謝/, /可用額度/], cards: [['助理 · 阿明的 AI', 0, 2, true, '阿明']] },
  card: { page: 'room', html: [/助理想幫你做這件事[\s\S]*把三段重點整理成一頁[\s\S]*1 張執行卡（送出後剩 1 張）/, /<button(?![^>]*disabled)[^>]*>(?:(?!<\/button>)[\s\S])*送出執行卡/, /可用額度/], cards: [['助理 · 阿明的 AI', 0, 2, true, '阿明']] },
  nocard: { page: 'room', html: [/1 張執行卡（目前沒有）/, new RegExp(CARD_EMPTY_TEXT), /<button[^>]*disabled[^>]*>(?:(?!<\/button>)[\s\S])*送出執行卡/, /可用額度/], cards: [['助理 · 阿明的 AI', 0, 0, true, '阿明']] },
  invite: { page: 'invite', html: [/阿明 邀請你加入群組「週末讀書會」/, /加入群組/] },
  gone: { page: 'unusable', html: [new RegExp(LIFF_TEXT.unusable)] },
}

test('#4409 示範站收了 LINE 入口：清單（含已移出）、對話頁、送出執行卡（有卡、沒卡）、加入群組頁、無法使用頁，固定現代版、換成示範入口', async t => {
  const dist = await built(t)
  const { SCREENS } = await import(`${pathToFileURL(path.join(dist, 'screens.js')).href}?liff`)
  const screen = SCREENS.find(s => s.id === 'liff')
  assert.ok(screen, '示範站少了 LINE 入口')
  assert.equal(screen.title, 'LINE 入口')
  assert.deepEqual(screen.states.map(s => s.id), Object.keys(WANT))
  for (const f of [LIFF_DEMO_ENTRY, 'liff-page.mjs', 'scenario-host.mjs']) assert.ok(fs.existsSync(path.join(dist, 'app', f)), f)
  const entry = fs.readFileSync(path.join(dist, 'app', LIFF_DEMO_ENTRY), 'utf8')
  assert.match(entry, /scenarioHost\(host, LIFF_COMMANDS, webUnsupported\)/, '指令照 LINE 主機的指令表擋')
  assert.match(entry, /page: memoryPage\(window\[LIFF_ROUTE_KEY\]\), parts: LIFF_PARTS/, '零件和正式入口同一份')
  assert.doesNotMatch(entry, /vendor\/liff|liff-login|web-backend/, '示範入口不載 LINE SDK、不打後台')
  for (const state of screen.states) {
    assert.equal(state.skin, 'modern')
    assert.match(state.url, /^app\/pages\/liff\/p-liff-[a-z]+\.html$/)
    const html = fs.readFileSync(path.join(dist, state.url), 'utf8')
    assert.match(html, /<script type="module" src="\.\.\/\.\.\/liff-demo\.mjs"><\/script>/)
    assert.doesNotMatch(html, /src="liff\.js"/)
    assert.match(html, new RegExp(`<script src="\\.\\./\\.\\./fake/liff-${state.id}\\.js"></script>`))
    const shim = fs.readFileSync(path.join(dist, 'app', 'fake', `liff-${state.id}.js`), 'utf8')
    assert.match(shim, /const SKINS = \[\];/, '固定外觀：目錄頁換外觀不動它')
    const route = shim.match(new RegExp(`window\\.${LIFF_ROUTE_KEY} = ("[^"]*");`))?.[1]
    assert.ok(route, `${state.id} 沒有起始網址`)

    const fake = fakeInvoke(shim)
    const demo = scenarioHost({ invoke: fake.invoke }, LIFF_COMMANDS, webUnsupported)
    const Vue = { reactive: x => x, createApp: () => ({ component() {}, mount() {} }) }
    const m = mountLiff({ Vue, login: { boot: async () => ({ ok: true }) }, hostCall: demo.invoke, page: memoryPage(JSON.parse(route)), log: () => {} })
    assert.equal(await m.done, true)
    assert.equal(m.app.state.page, WANT[state.id].page, state.id)
    const out = await render(m.app)
    for (const re of WANT[state.id].html) assert.match(out, re, state.id)
    if (WANT[state.id].cards) {
      const view = m.app.roomView()
      assert.deepEqual(view.cards.map(r => [r.label, r.ask, r.exec, r.out, r.owner]), WANT[state.id].cards, `${state.id} 的可用額度要用成員鍵對上 my_cards，詢問剩 0 標沒額度`)
      assert.deepEqual(view.friend.mentionable.map(t => [t.label, t.cards ?? '', t.off === true]), [['阿明', '', false], ['助理 · 阿明的 AI', '沒額度', true]], `${state.id} 的 @ 名單要列張數、沒額度變灰，自己不在名單裡`)
    }
  }
})
