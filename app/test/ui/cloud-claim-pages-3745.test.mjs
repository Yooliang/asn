import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { CLAIM_TEXT, createCloudClaim, hasClaimCode } from '../../ui/lib/account/cloud-claim.mjs'
import { CLOUD_SKILL_URL } from '../../ui/lib/account/cloud-invite.mjs'
import { CLOUD_VENDOR_NAME } from '../../ui/lib/account/account-roster.mjs'
import { AsnCloudClaim } from '../../ui/parts/cloud-claim.mjs'
import { mountComponent } from '../helpers/render.mjs'
import { RELAY_URL } from '../../../site_official/public/link/config.mjs'
import { relayUrlSource } from '../../../build/lib/relay-url.mjs'

const BIND = { vendor: 'claude', account: 'me@example.test' }
const LAYOUTS = [['split', '電腦'], ['stack', '手機']]

const fakeApi = ({ peek, claim = () => new Promise(() => {}) } = {}) => ({
  peek: async () => peek ?? { kind: 'cloud', name: '小真', age_s: 30 },
  claim,
})

const open = ({ layout = 'split', bind = BIND, api = fakeApi(), copy, read, onDone } = {}) => {
  const copied = []
  const notes = []
  const clip = { text: '' }
  let flow
  const m = mountComponent(AsnCloudClaim, Vue => {
    flow = createCloudClaim({ api, reactive: Vue.reactive, copy: copy ?? (async text => { copied.push(text) }), read: read ?? (async () => clip.text), notify: (...a) => notes.push(a), onDone })
    flow.show(bind)
    return { flow, layout }
  })
  const flush = async () => { for (let i = 0; i < 6; i++) { await new Promise(r => setTimeout(r, 0)); await m.nextTick() } }
  const one = sel => m.document.querySelector(sel)
  const press = async sel => { assert.ok(one(sel), `找不到 ${sel}`); await m.trigger(one(sel), 'click'); await flush() }
  const boxes = () => [...m.document.querySelectorAll('.cc-box')]
  const paste = async text => {
    const ev = new m.window.Event('paste', { bubbles: true, cancelable: true })
    ev.clipboardData = { getData: () => text }
    boxes()[0].dispatchEvent(ev)
    await flush()
  }
  const buttons = () => [...m.document.querySelectorAll('.cc-btns button')].map(b => [b.textContent.trim(), b.disabled])
  return { m, flow: () => flow, copied, notes, clip, flush, one, press, boxes, paste, buttons }
}
const quiet = async run => {
  const logged = []
  const info = console.info
  console.info = (...args) => { logged.push(args.join(' ')) }
  try { await run(logged) } finally { console.info = info }
}
const using = (options, run) => async () => {
  const d = open(options)
  try {
    await d.flush()
    await run(d)
  } finally { d.m.unmount() }
}

for (const [layout, side] of LAYOUTS) {
  test(`#3745 ${side}：第一頁是說明與要貼的話，底部固定「取消｜複製｜下一步」`, using({ layout }, async d => {
    assert.equal(d.boxes().length, 0, '第一頁沒有輸入格')
    assert.equal(d.one('.cc-lead').textContent.trim(), '把這段話貼給你的雲端 Duet，它會照著做，然後給你一組 8 碼設備碼。')
    assert.equal(d.one('.cc-paste').textContent.trim(), CLAIM_TEXT.paste)
    assert.deepEqual(d.buttons(), [['取消', false], ['複製', false], ['下一步', false]])
    assert.equal(d.one('.cc-body').querySelectorAll('button').length, 3, '框裡沒有別的按鈕')
    await d.press('.cc-cancel')
    assert.equal(d.flow().state.open, false)
  }))

  test(`#3745 ${side}：複製出去的話含技能網址、後端網址與「被擋的主機講給我聽」，鈕改寫「已複製」`, using({ layout }, async d => {
    await d.press('.cc-copy')
    assert.deepEqual(d.copied, [CLAIM_TEXT.paste])
    assert.ok(d.copied[0].includes(CLOUD_SKILL_URL), '技能網址')
    assert.ok(d.copied[0].includes(`ASN 後端網址：${RELAY_URL}`), '後端網址要跟官網設定同一個')
    assert.ok(d.copied[0].includes('連不到時把被擋的主機講給我聽'), '連不到時要講主機')
    assert.equal(d.one('.cc-copy').textContent.trim(), '已複製')
  }))

  test(`#3745 ${side}：按「下一步」到第二頁，焦點在第一格，底部固定「上一步｜貼上｜完成」、查到之前「完成」不能按`, using({ layout }, async d => {
    await d.press('.cc-next')
    assert.deepEqual(d.buttons(), [['上一步', false], ['貼上', false], ['完成', true]])
    assert.equal(d.boxes().length, 8)
    assert.ok(d.m.document.activeElement === d.boxes()[0], '焦點要在第一格')
    assert.ok(!d.one('.cc-paste'))
  }))

  test(`#3745 ${side}：「上一步」回第一頁，再過來已填的碼還在`, using({ layout }, async d => {
    await d.press('.cc-next')
    await d.paste('ABC')
    await d.press('.cc-prev')
    assert.ok(d.one('.cc-paste') && !d.one('.cc-box'))
    await d.press('.cc-next')
    assert.deepEqual(d.boxes().slice(0, 4).map(b => b.value), ['A', 'B', 'C', ''])
  }))

  test(`#3745 ${side}：配對中三顆都不能按，叫了也不會換頁或改碼`, using({ layout }, async d => {
    await d.press('.cc-next')
    await d.paste('ABCD-2345')
    await d.press('.cc-join')
    assert.equal(d.flow().state.stage, 'joining')
    assert.deepEqual(d.buttons(), [['上一步', true], ['貼上', true], ['完成', true]])
    d.clip.text = 'WXYZ-6789'
    d.flow().prev()
    await d.flow().paste()
    assert.equal(d.flow().state.page, 'code')
    assert.equal(d.flow().state.stage, 'joining')
    assert.equal(d.flow().state.boxes.join(''), 'ABCD2345')
  }))

  test(`#3745 ${side}：「貼上」讀剪貼簿，整段話裡抓出設備碼並查詢，查到後「完成」才能按`, using({ layout }, async d => {
    await d.press('.cc-next')
    d.clip.text = '好了，你的設備碼是 abcd-2345，10 分鐘內有效。'
    await d.press('.cc-read')
    assert.equal(d.flow().state.boxes.join(''), 'ABCD2345')
    assert.ok(d.one('.cc-req'), '出現核對資料')
    assert.deepEqual(d.buttons(), [['上一步', false], ['貼上', true], ['完成', false]])
  }))

  test(`#3745 ${side}：查到後按「完成」就配對，框自己關掉並提示「已配對」`, async () => {
    const done = []
    const api = fakeApi({ claim: async () => ({ id: 'n1', name: '小真' }) })
    const d = open({ layout, api, onDone: r => done.push(r) })
    try {
      await d.flush()
      await d.press('.cc-next')
      await d.paste('ABCD-2345')
      await d.press('.cc-join')
      assert.ok(!d.one('.cc-body'), '框自己關掉')
      assert.equal(d.flow().state.open, false)
      assert.deepEqual(d.notes, [['ok', '已配對']])
      assert.equal(done.length, 1)
    } finally { d.m.unmount() }
  })

  test(`#3745 ${side}：配對失敗留在第二頁顯示原因，「完成」不能按，再貼一次可以重試`, async () => {
    const d = open({ layout, api: fakeApi({ claim: async () => { throw new Error('節點已達上限') } }) })
    try {
      await d.flush()
      await d.press('.cc-next')
      d.clip.text = 'ABCD-2345'
      await d.press('.cc-read')
      await d.press('.cc-join')
      assert.equal(d.one('.asn-status.k-fail').textContent.trim(), '節點已達上限')
      assert.deepEqual(d.buttons(), [['上一步', false], ['貼上', false], ['完成', true]])
      assert.deepEqual(d.notes, [])
      await d.press('.cc-read')
      assert.ok(d.one('.cc-req'), '再貼一次重新查詢')
    } finally { d.m.unmount() }
  })
}

test('#3745 剪貼簿裡沒有設備碼（還是剛複製的那段話）要講出來，格子不動、內容不進 log', () => quiet(async logged => {
  for (const text of [CLAIM_TEXT.paste, '', 'ABCD', '密碼 hunter2horse', 'Hello World', '設備碼 ABCD2345', 'ABCD2345 謝謝']) {
    const peeked = []
    const d = open({ read: async () => text, api: { peek: async code => { peeked.push(code) }, claim: async () => {} } })
    try {
      await d.flush()
      await d.press('.cc-next')
      await d.press('.cc-read')
      assert.equal(d.one('.asn-status.k-fail')?.textContent.trim(), CLAIM_TEXT.noCode, `「${text.slice(0, 12)}」`)
      assert.equal(d.flow().state.boxes.join(''), '')
      assert.deepEqual(peeked, [], '不送去查')
    } finally { d.m.unmount() }
  }
  assert.ok(!logged.some(line => line.includes('hunter2horse')))
}))

test('#3745 「貼上」鈕收：有「四碼-四碼」，或整段去掉空白剛好是 8 碼', () => {
  for (const text of ['ABCD-2345', 'abcd - 2345', '設備碼是 ABCD－2345 喔', 'ABCD2345', '  abcd 2345\n']) assert.ok(hasClaimCode(text), JSON.stringify(text))
  for (const text of ['Hello World', 'ABCD23456', 'ABCD234', 'ABCD2345!', 'O0I1ABCD2345', '', null]) assert.ok(!hasClaimCode(text), JSON.stringify(text))
})

test('#3745 配對送出中再叫一次配對，只送一次', async () => {
  let sent = 0
  const flow = createCloudClaim({ api: fakeApi({ claim: () => { sent++; return new Promise(() => {}) } }), notify: () => {} })
  const settle = async () => { for (let i = 0; i < 6; i++) await new Promise(r => setTimeout(r, 0)) }
  flow.show(BIND)
  flow.input(0, 'ABCD2345')
  await settle()
  flow.join()
  await settle()
  assert.equal(sent, 1)
  flow.join()
  await settle()
  assert.equal(sent, 1)
})

test('#3745 只有上面的內容捲，三顆按鈕固定在框底', using({}, async d => {
  for (const page of ['intro', 'code']) {
    assert.equal(d.flow().state.page, page)
    assert.ok(d.one('.cc-body > .cc-main') && d.one('.cc-body > .cc-btns'), page)
    assert.ok(!d.one('.cc-main .cc-btns'), '按鈕不在會捲的那一塊裡')
    assert.ok(d.one('.cc-main .cc-lead'))
    d.flow().next()
    await d.flush()
  }
  assert.ok(d.one('.dlg.cc-modal'))
  const css = fs.readFileSync(new URL('../../ui/parts/style-settings.css', import.meta.url), 'utf8')
  assert.match(css, /\.cc-main\{[^}]*min-height:0;overflow-y:auto/)
  assert.match(css, /\.cc-btns\{display:grid;flex:none/)
  assert.match(css, /\.cc-modal>div\{[^}]*overflow:hidden\}/)
  assert.match(css, /\.m-ops-panel\.cc-sheet\{[^}]*overflow:hidden\}/)
}))

test('#3745 讀不到剪貼簿要講出來並說可以直接貼在格子裡，原文進 log', () => quiet(async logged => {
  const d = open({ read: async () => { throw new Error('Read permission denied') } })
  try {
    await d.flush()
    await d.press('.cc-next')
    await d.press('.cc-read')
    assert.equal(d.one('.asn-status.k-fail').textContent.trim(), CLAIM_TEXT.readFail)
    assert.match(CLAIM_TEXT.readFail, /直接在格子裡貼上/)
    assert.ok(logged.some(line => line.includes('Read permission denied')))
  } finally { d.m.unmount() }
}))

test('#3745 沒指定讀法時走共用的 readClipboard', async () => {
  const had = Object.getOwnPropertyDescriptor(globalThis, 'navigator')
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { clipboard: { readText: async () => 'ABCD-2345' } } })
  try {
    const flow = createCloudClaim({ api: fakeApi(), notify: () => {} })
    flow.show(BIND)
    flow.next()
    await flow.paste()
    assert.equal(flow.state.boxes.join(''), 'ABCD2345')
  } finally {
    if (had) Object.defineProperty(globalThis, 'navigator', had)
    else delete globalThis.navigator
  }
  assert.match(fs.readFileSync(new URL('../../ui/lib/account/cloud-claim.mjs', import.meta.url), 'utf8'), /import \{ copyText, readClipboard \} from '\.\.\/rooms\/groups\.mjs'[\s\S]*read = readClipboard, notify/)
  assert.match(fs.readFileSync(new URL('../../ui/pages/list/list.js', import.meta.url), 'utf8'), /createCloudClaim\(\{ api: cloudApi, reactive \}\)/)
})

test('#3745 底部三顆等寬；面板視窗也掛得出「已配對」提示', () => {
  const css = fs.readFileSync(new URL('../../ui/parts/style-settings.css', import.meta.url), 'utf8')
  assert.match(css, /\.cc-btns\{display:grid;flex:none;grid-template-columns:repeat\(3,minmax\(0,1fr\)\)/)
  assert.match(fs.readFileSync(new URL('../../ui/pages/panel/panel.html', import.meta.url), 'utf8'), /<asn-toast><\/asn-toast>/)
  assert.match(fs.readFileSync(new URL('../../ui/pages/panel/panel.js', import.meta.url), 'utf8'), /app\.component\('AsnToast', AsnToast\)/)
})

test('#3745 官網設定的後端網址是空的就停下來報錯，不產生空網址', () => {
  for (const empty of ['', '   ', undefined, null]) assert.throws(() => relayUrlSource(empty), /RELAY_URL/)
  assert.equal(relayUrlSource(RELAY_URL), `export const RELAY_URL = ${JSON.stringify(RELAY_URL)}\n`)
  assert.match(fs.readFileSync(new URL('../../../release/prep.mjs', import.meta.url), 'utf8'), /writeFileSync\(path\.join\(vendor, 'relay-url\.mjs'\), relayUrlSource\(RELAY_URL\)\)/)
})

test('#3745 核對畫面按「上一步」回到填碼那一步，格子清空、那組碼沒有送出', async () => {
  const sent = []
  const d = open({ api: fakeApi({ claim: async () => { sent.push(1) } }) })
  try {
    await d.flush()
    await d.press('.cc-next')
    await d.paste('ABCD-2345')
    assert.ok(d.one('.cc-req'))
    assert.match(d.one('.cc-body').textContent, /按「完成」[\s\S]*按「上一步」/)
    await d.press('.cc-prev')
    assert.equal(d.flow().state.page, 'code')
    assert.ok(!d.one('.cc-req'))
    assert.equal(d.flow().state.boxes.join(''), '')
    assert.equal(d.one('.cc-join').disabled, true)
    await d.press('.cc-prev')
    assert.ok(d.one('.cc-paste'), '再按一次回第一頁')
    assert.deepEqual(sent, [])
  } finally { d.m.unmount() }
})

test('#3745 關掉再開從第一頁開始，「已複製」也歸零', using({}, async d => {
  await d.press('.cc-copy')
  await d.press('.cc-next')
  d.flow().hide()
  d.flow().show(BIND)
  await d.flush()
  assert.ok(d.one('.cc-paste'))
  assert.equal(d.one('.cc-copy').textContent.trim(), '複製')
  assert.equal(d.boxes().length, 0)
}))

test('#3745 複製失敗要講出來、原文進 log，那段話還在畫面上可以手選', async () => {
  const logged = []
  const info = console.info
  console.info = (...args) => { logged.push(args.join(' ')) }
  const d = open({ copy: async () => { throw new Error('not allowed') } })
  try {
    await d.flush()
    await d.press('.cc-copy')
    assert.equal(d.one('.asn-status.k-fail').textContent.trim(), CLAIM_TEXT.copyFail)
    assert.equal(d.one('.cc-copy').textContent.trim(), '複製')
    assert.equal(d.one('.cc-paste').textContent.trim(), CLAIM_TEXT.paste)
    assert.ok(logged.some(line => line.includes('not allowed')))
  } finally {
    d.m.unmount()
    console.info = info
  }
  const css = fs.readFileSync(new URL('../../ui/parts/style-settings.css', import.meta.url), 'utf8')
  assert.match(css, /\.cc-paste\{[^}]*[;{]user-select:text/, '整頁預設不能選字，這一段要開放')
})

test('#3745 第一頁依帳號的廠家寫產品名；認不得的寫「雲端代理」', async () => {
  assert.deepEqual({ ...CLOUD_VENDOR_NAME }, { claude: 'Duet', codex: 'dots', gemini: 'Spark', grok: 'Grok Bot', minimax: 'MaxClaw', muse: 'Muse' })
  for (const [vendor, want] of [...Object.entries(CLOUD_VENDOR_NAME).map(([v, p]) => [v, `雲端 ${p}`]), ['someday', '雲端代理']]) {
    const d = open({ bind: { vendor, account: 'me@example.test' } })
    try {
      await d.flush()
      assert.ok(d.one('.cc-lead').textContent.includes(`貼給你的${want}，`), `${vendor} 應寫「${want}」，實際 ${d.one('.cc-lead').textContent}`)
    } finally { d.m.unmount() }
  }
})

test('#3745 不知道是哪個帳號時，第一頁就說明原因，「下一步」不能按', using({ bind: null }, async d => {
  assert.equal(d.one('.asn-status.k-fail').textContent.trim(), CLAIM_TEXT.noAccount)
  assert.equal(d.one('.cc-next').disabled, true)
  d.flow().next()
  assert.equal(d.flow().state.page, 'intro')
}))

test('#3745 給代理的網址跟電腦端「複製邀請」用的是同一個', () => {
  const rs = fs.readFileSync(new URL('../../src-tauri/src/mailroom/cloud_invite.rs', import.meta.url), 'utf8')
  assert.equal(/SKILL_URL: &str = "([^"]+)"/.exec(rs)[1], CLOUD_SKILL_URL)
})
