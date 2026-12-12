import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { CLAIM_TEXT, CLOUD_SKILL_URL, createCloudClaim } from '../../ui/lib/account/cloud-claim.mjs'
import { CLOUD_VENDOR_NAME } from '../../ui/lib/account/account-roster.mjs'
import { AsnCloudClaim } from '../../ui/parts/cloud-claim.mjs'
import { mountComponent } from '../helpers/render.mjs'
import { RELAY_URL } from '../../../site/public/link/config.mjs'

const BIND = { vendor: 'claude', account: 'me@example.test' }
const LAYOUTS = [['split', '電腦'], ['stack', '手機']]

const fakeApi = ({ peek, claim = () => new Promise(() => {}) } = {}) => ({
  peek: async () => peek ?? { kind: 'cloud', name: '小真', age_s: 30 },
  claim,
})

const open = ({ layout = 'split', bind = BIND, api = fakeApi(), copy } = {}) => {
  const copied = []
  let flow
  const m = mountComponent(AsnCloudClaim, Vue => {
    flow = createCloudClaim({ api, reactive: Vue.reactive, copy: copy ?? (async text => { copied.push(text) }) })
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
  return { m, flow: () => flow, copied, flush, one, press, boxes, paste }
}
const using = (options, run) => async () => {
  const d = open(options)
  try {
    await d.flush()
    await run(d)
  } finally { d.m.unmount() }
}

for (const [layout, side] of LAYOUTS) {
  test(`#3745 ${side}：打開是第一頁，只有說明、要貼的話、「複製」與「我拿到設備碼了」`, using({ layout }, async d => {
    assert.equal(d.boxes().length, 0, '第一頁沒有輸入格')
    assert.equal(d.one('.cc-lead').textContent.trim(), '把這段話貼給你的雲端 Duet，它會照著做，然後給你一組 8 碼設備碼。')
    assert.equal(d.one('.cc-paste').textContent.trim(), CLAIM_TEXT.paste)
    assert.deepEqual([...d.m.document.querySelectorAll('.cc-btns button')].map(b => b.textContent.trim()), ['取消', '我拿到設備碼了'])
    assert.equal(d.one('.cc-copy').textContent.trim(), '複製')
  }))

  test(`#3745 ${side}：複製出去的話含技能網址、後端網址與「被擋的主機講給我聽」，鈕改寫「已複製」`, using({ layout }, async d => {
    await d.press('.cc-copy')
    assert.deepEqual(d.copied, [CLAIM_TEXT.paste])
    assert.ok(d.copied[0].includes(CLOUD_SKILL_URL), '技能網址')
    assert.ok(d.copied[0].includes(`ASN 後端網址：${RELAY_URL}`), '後端網址要跟官網設定同一個')
    assert.ok(d.copied[0].includes('連不到時把被擋的主機講給我聽'), '連不到時要講主機')
    assert.equal(d.one('.cc-copy').textContent.trim(), '已複製')
  }))

  test(`#3745 ${side}：按「我拿到設備碼了」到第二頁，焦點在第一格`, using({ layout }, async d => {
    await d.press('.cc-next')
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

  test(`#3745 ${side}：配對中「上一步」不能按，叫了也不會換頁`, using({ layout }, async d => {
    await d.press('.cc-next')
    await d.paste('ABCD-2345')
    await d.press('.cc-join')
    assert.equal(d.flow().state.stage, 'joining')
    assert.equal(d.one('.cc-prev').disabled, true)
    d.flow().prev()
    assert.equal(d.flow().state.page, 'code')
  }))
}

test('#3745 確認畫面按「上一步」回第一頁，再過來仍是同一筆確認', using({}, async d => {
  await d.press('.cc-next')
  await d.paste('ABCD-2345')
  assert.ok(d.one('.cc-join'))
  await d.press('.cc-prev')
  assert.ok(!d.one('.cc-join') && !d.one('.cc-req'), '第一頁不出現確認內容與「加入」')
  await d.press('.cc-next')
  assert.ok(d.one('.cc-req') && d.one('.cc-join'))
}))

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

test('#3745 不知道是哪個帳號時，第一頁就說明原因，「我拿到設備碼了」不能按', using({ bind: null }, async d => {
  assert.equal(d.one('.asn-status.k-fail').textContent.trim(), CLAIM_TEXT.noAccount)
  assert.equal(d.one('.cc-next').disabled, true)
  d.flow().next()
  assert.equal(d.flow().state.page, 'intro')
}))

test('#3745 給代理的網址跟電腦端「複製邀請」用的是同一個', () => {
  const rs = fs.readFileSync(new URL('../../src-tauri/src/mailroom/cloud_invite.rs', import.meta.url), 'utf8')
  assert.equal(/SKILL_URL: &str = "([^"]+)"/.exec(rs)[1], CLOUD_SKILL_URL)
})
