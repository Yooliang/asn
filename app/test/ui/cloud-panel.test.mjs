// 「雲端代理」頁共用元件 AsnCloudPanel（#1763 C6，U8）：電腦（split，CloudInvitePanel）與手機（stack，m.html＋createMobileCloud）用同一個元件，畫面與行為只搬不改。
// 資安行為在兩個殼都守（用假金鑰 TEST-KEY-0000，不碰任何真的憑證）：金鑰只顯示一次（預設遮住、按「顯示」才看得到、按「完成」就丟）、
// 複製呼叫原本的剪貼簿函式（金鑰與「給代理的說明」各一次，說明裡沒有金鑰）、撤銷要二次確認（第一次按不呼叫後端、第二次才送）、取消不呼叫後端。
// 版面：兩個殼真的掛載確認 split／stack；手機 360 寬不溢出要用真瀏覽器量（happy-dom 不排版），在 PR 的計算樣式比對裡做（scrollWidth ≤ clientWidth）。
// 「只改一邊」：手機的 m-cloud-* 樣式留在 mobile.css、電腦的 cloud-* 留在 style.css，這一張沒有動 CSS。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { AsnCloudPanel } from '../../ui/parts/cloud-panel.mjs'
import { CloudInvitePanel, COPY_NOTE, INVITE_NOTE, rowsFromList } from '../../ui/lib/account/cloud-invite.mjs'
import { CLOUD_TEXT, createMobileCloud } from '../../ui/lib/mobile/mobile-cloud.mjs'
import { makeHost, setHost, host as originalHost } from '../../ui/lib/core/host.mjs'
import { ATTRS_ANDROID, ATTRS_DESKTOP } from '../../ui/shells/platform-attrs.mjs'
import { mountComponent, assertNoEl } from '../helpers/render.mjs'; import { jsSource } from '../helpers/js-module.mjs'

const read = p => fs.readFileSync(new URL(p, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const FAKE_KEY = 'TEST-KEY-0000'
const FAKE_INVITE = '假的邀請說明：請連到 ASN，金鑰請自己設到環境變數。'
const NOW = Date.parse('2026-11-30T12:00:00Z')
const NODES = { nodes: [
  { id: 'C1', name: '小真', last_seen_at: '2026-11-30T11:59:00Z', online: true },
  { id: 'C2', name: '日本VM', last_seen_at: '2026-11-30T07:00:00Z', online: false },
] }
const settle = async (n = 12) => { for (let i = 0; i < n; i++) await new Promise(r => setTimeout(r, 0)) }

// 假後台：記下每個指令；revoke 可以掛住或失敗
function fakeBackend({ revoke = 'ok' } = {}) {
  const calls = []
  const invoke = async (cmd, args) => {
    calls.push([cmd, args])
    if (cmd === 'auth_status') return { signed_in: true, email: 'me@example.com' }
    if (cmd === 'cloud_agent_list') return NODES
    if (cmd === 'cloud_agent_create') return { id: 'C9', name: args.name, key: FAKE_KEY, invite: FAKE_INVITE }
    if (cmd === 'cloud_agent_revoke') { if (revoke === 'fail') throw new Error('連線逾時，請稍後再試'); if (revoke === 'hang') return new Promise(() => {}); return {} }
    if (cmd === 'cloud_agent_rename') return args.name
    if (cmd === 'cloud_agent_peek') return { kind: 'host', name: null, age_s: 30 }
    if (cmd === 'cloud_agent_approve') return { id: 'H1', name: args.name }
    return null
  }
  return { calls, invoke, count: cmd => calls.filter(c => c[0] === cmd).length }
}

// ---- 兩個殼的「接線」包成同一組操作，資安行為用同一組斷言守 ----
async function desktopShell(opts) {
  const be = fakeBackend(opts)
  const written = []
  setHost(makeHost({ core: { invoke: be.invoke } }))
  const m = mountComponent(CloudInvitePanel, {}, { globals: { navigator: { clipboard: { writeText: async t => { written.push(t) } } } } })
  await settle()
  return { m, be, written, root: '.cloud-set', layoutClass: 'is-split', other: '.is-stack', done: () => { m.unmount(); setHost(originalHost) } }
}
const TAG = read('../../ui/pages/m/m.html').match(/<asn-cloud-panel\s[^>]*>/)?.[0]
async function phoneShell(opts) {
  const be = fakeBackend(opts)
  const written = []
  const js = jsSource('ui/pages/m/m.js')
  assert.equal(/\bcloudLayout = (\w+)\.layout\b/.exec(js)?.[1], 'ATTRS_ANDROID', 'm.js 的 cloudLayout 要取自 ATTRS_ANDROID')
  let held = () => 'unset'   // 殼的狀態裡還留著的金鑰物件（手機：createMobileCloud 的 state.created）
  const Host = {
    components: { AsnCloudPanel },
    setup() {
      const { reactive } = globalThis.Vue
      const cloud = createMobileCloud({ api: { list: () => be.invoke('cloud_agent_list'), create: name => be.invoke('cloud_agent_create', { name }), revoke: node => be.invoke('cloud_agent_revoke', { node }), rename: (node, name) => be.invoke('cloud_agent_rename', { node, name }), peek: code => be.invoke('cloud_agent_peek', { code }), approve: (code, name, nodeId, bind) => be.invoke('cloud_agent_approve', { code, name, nodeId, bind }) },
        status: () => be.invoke('auth_status'), clip: { write: async t => { written.push(t) } }, reactive })
      void cloud.load()
      held = () => cloud.state.created
      return { cloud, cloudSt: cloud.state, cloudLayout: ATTRS_ANDROID.layout, CLOUD_TEXT, CLOUD_COPY_NOTE: COPY_NOTE, CLOUD_INVITE_NOTE: INVITE_NOTE }
    },
    template: `<div>${TAG}</asn-cloud-panel></div>`,
  }
  const m = mountComponent(Host)
  await settle()
  return { m, be, written, held: () => held(), root: '.m-cloud', layoutClass: 'is-stack', other: '.is-split', done: () => m.unmount() }
}
const SHELLS = [['電腦', desktopShell, { revoke: 'ok' }], ['手機', phoneShell, { revoke: 'ok' }]]
const click = async (m, text, nth = 0) => {
  const bs = m.findAll('button').filter(b => b.textContent.trim() === text)
  assert.ok(bs[nth], `找不到按鈕「${text}」`)
  await m.trigger(bs[nth], 'click'); await settle()
}
const keyInput = m => m.find('input[aria-label="金鑰"]')

// ---- 版面接線：兩個殼真的掛載 ----
for (const [name, mk] of SHELLS) {
  test(`版面接線（${name}）：真的掛載，畫出對的版面（電腦 is-split、手機 is-stack），另一種不會出現`, async () => {
    const s = await mk()
    try {
      const root = s.m.find(s.root)
      assert.ok(root, '有雲端代理的根元素')
      assert.ok(root.classList.contains('asn-cloud-card') && root.classList.contains(s.layoutClass))
      assertNoEl(s.m, s.other)
      assert.equal(s.m.findAll('li').length, 2, '清單兩列')
      assert.ok(s.m.container.textContent.includes('邀請雲端代理') && s.m.container.textContent.includes('還沒有').valueOf() === false)
    } finally { s.done() }
  })
}
for (const [layout, root, other, mark] of [[undefined, '.cloud-set', '.is-stack', 'is-split'], ['split', '.cloud-set', '.is-stack', 'is-split'], ['stack', '.m-cloud', '.is-split', 'is-stack']]) {
  test(`版面接線（設定面板的雲端代理頁，傳 ${layout ?? '不傳'}）：真的掛載 SettingsPanel，雲端代理跟著面板的版面畫（漏傳 :layout 會紅）`, async () => {
    const { SettingsPanel } = await import('../../ui/lib/settings/settings-panel.mjs')
    const be = fakeBackend()
    setHost(makeHost({ core: { invoke: be.invoke } }))
    const m = mountComponent(SettingsPanel, { st: { version: '9.9.9' }, catKey: 'cloud', ...(layout === undefined ? {} : { layout }) })
    try {
      await settle()
      const el = m.find(root)
      assert.ok(el, `雲端代理要畫成 ${root}`)
      assert.ok(el.classList.contains('asn-cloud-card') && el.classList.contains(mark))
      assertNoEl(m, other)
    } finally { m.unmount(); setHost(originalHost) }
  })
}
test('殼的接線字面：電腦取 ATTRS_DESKTOP.layout（split）、手機取 ATTRS_ANDROID.layout（stack）；m.html 傳 :layout，且手機不再有自己的 m-cloud-* 樣板', () => {
  assert.equal(ATTRS_DESKTOP.layout, 'split'); assert.equal(ATTRS_ANDROID.layout, 'stack')
  assert.match(read('../../ui/lib/account/cloud-invite.mjs'), /props: \{ layout: \{ type: String, default: ATTRS_DESKTOP\.layout \}, screen: \{ type: Object, default: null \}, text: \{ type: Object, default: \(\) => \(\{\}\) \} \}/)
  assert.match(read('../../ui/lib/account/cloud-invite.mjs'), /const layout = computed\(\(\) => \(props\.layout === 'stack' \? 'stack' : 'split'\)\)/)
  assert.match(TAG, /\s:layout="cloudLayout"/, '元件預設是 split，手機沒傳 :layout 會靜默畫成電腦版面')
  const html = read('../../ui/pages/m/m.html')
  assert.equal((html.match(/m-cloud/g) || []).length, 0, 'm.html 不再有自己刻的雲端代理樣板（約 68 行）')
  assert.ok(!/cloudSt\./.test(html.slice(html.indexOf("settingCat === 'cloud'"), html.indexOf("settingCat === 'look'"))), '手機只把 cloudSt 整個傳給元件，不在 m.html 裡拆欄位')
  assert.equal((html.match(/<asn-cloud-panel[\s>]/g) || []).length, 1)
})

// ---- 資安行為（兩個殼都守） ----
for (const [name, mk] of SHELLS) {
  test(`資安（${name}）：金鑰只顯示一次——預設遮住、按「顯示」才看得到、按「完成」就丟，畫面與文字裡都找不到`, async () => {
    const s = await mk()
    try {
      await click(s.m, '邀請雲端代理'); await click(s.m, '建立')
      assert.equal(s.be.count('cloud_agent_create'), 1)
      assert.equal(keyInput(s.m).type, 'password', '預設遮住')
      assert.equal(keyInput(s.m).value, FAKE_KEY)
      assert.ok(!s.m.container.textContent.includes(FAKE_KEY), '金鑰不在任何文字裡（只在唯讀欄位的值）')
      assert.ok(keyInput(s.m).hasAttribute('readonly'))
      await click(s.m, '顯示'); assert.equal(keyInput(s.m).type, 'text', '按顯示才看得到')
      await click(s.m, '隱藏'); assert.equal(keyInput(s.m).type, 'password')
      await click(s.m, '完成（關掉後看不到金鑰）')
      assert.ok(!keyInput(s.m), '按完成就丟：欄位消失')
      if (s.held) assert.equal(s.held(), null, '按完成就丟：手機殼的狀態裡也不再留著金鑰（不只是畫面藏起來）')
      assert.ok(!s.m.container.innerHTML.includes(FAKE_KEY), '完成後畫面裡完全找不到金鑰')
      assert.ok(!s.m.container.textContent.includes('已建立'))
      // 沒有任何路徑能再看到同一把金鑰：清單與按鈕都不含它
      await click(s.m, '邀請雲端代理')
      assert.ok(!keyInput(s.m), '金鑰欄位已經消失')
    } finally { s.done() }
  })
  test(`資安（${name}）：複製金鑰與「給代理的說明」各呼叫一次原本的剪貼簿函式；說明裡沒有金鑰；沒按就不複製`, async () => {
    const s = await mk()
    try {
      await click(s.m, '邀請雲端代理'); await click(s.m, '建立')
      assert.deepEqual(s.written, [], '還沒按複製，什麼都沒寫進剪貼簿')
      await click(s.m, '複製金鑰')
      assert.deepEqual(s.written, [FAKE_KEY])
      assert.ok(s.m.findByText('已複製金鑰'))
      await click(s.m, '複製給代理的說明')
      assert.deepEqual(s.written, [FAKE_KEY, FAKE_INVITE])
      assert.ok(!FAKE_INVITE.includes(FAKE_KEY) && !s.written[1].includes(FAKE_KEY), '說明沒有金鑰')
      assert.ok(s.m.findByText('已複製說明'))
      assert.ok(s.m.container.textContent.includes(COPY_NOTE) && s.m.container.textContent.includes(INVITE_NOTE))
    } finally { s.done() }
  })
  test(`資安（${name}）：撤銷要二次確認——第一次按只變成「確認撤銷」、不呼叫後端；換按別列也不送；第二次按同一列才送，只送一次`, async () => {
    const s = await mk()
    try {
      assert.equal(s.m.findAll('button').filter(b => b.textContent.trim() === '撤銷').length, 2)
      await click(s.m, '撤銷', 0)
      assert.equal(s.be.count('cloud_agent_revoke'), 0, '第一次按不呼叫後端')
      assert.equal(s.m.findAll('button').filter(b => b.textContent.trim() === '確認撤銷').length, 1)
      assert.ok(s.m.container.textContent.includes('撤銷後，這個代理的金鑰立刻失效，好友名單上也會消失。'))
      await click(s.m, '撤銷', 0)   // 剩下沒展開的那一列（第一列已是「確認撤銷」），按它只是換成確認那一列
      assert.equal(s.be.count('cloud_agent_revoke'), 0, '換按別列也不送')
      await click(s.m, '確認撤銷')
      assert.equal(s.be.count('cloud_agent_revoke'), 1, '第二次按同一列才送')
      assert.deepEqual(s.be.calls.find(c => c[0] === 'cloud_agent_revoke')[1], { node: 'C2' }, '送的是第二次按的那一列')
      assert.ok(s.m.container.textContent.includes('已撤銷，這個代理的金鑰立刻失效。'))
    } finally { s.done() }
  })
  test(`資安（${name}）：取消不呼叫後端——建立表單取消、改名取消、核准取消都不送出任何指令`, async () => {
    const s = await mk()
    try {
      await click(s.m, '邀請雲端代理'); await click(s.m, '取消')
      await click(s.m, '改名'); await click(s.m, '取消')
      await click(s.m, '輸入設備碼核准主機'); await click(s.m, '取消')
      for (const c of ['cloud_agent_create', 'cloud_agent_rename', 'cloud_agent_approve', 'cloud_agent_revoke']) assert.equal(s.be.count(c), 0, `${c} 沒被呼叫`)
      assert.ok(s.m.findByText('邀請雲端代理'), '取消後回到清單')
    } finally { s.done() }
  })
  test(`資安（${name}）：撤銷失敗時講白話、不丟掉清單；撤銷中按鈕變灰不能再按`, async () => {
    const f = name === '電腦' ? await desktopShell({ revoke: 'fail' }) : await phoneShell({ revoke: 'fail' })
    try {
      await click(f.m, '撤銷', 0); await click(f.m, '確認撤銷')
      assert.ok(f.m.container.textContent.includes('連線逾時，請稍後再試'), '失敗原因顯示在畫面上')
      assert.equal(f.m.findAll('li').length, 2)
    } finally { f.done() }
    const h = name === '電腦' ? await desktopShell({ revoke: 'hang' }) : await phoneShell({ revoke: 'hang' })
    try {
      await click(h.m, '撤銷', 0); await click(h.m, '確認撤銷')
      assert.ok(h.m.findAll('button').every(b => b.disabled || !/撤銷|改名|邀請|核准/.test(b.textContent)), '撤銷中相關按鈕都變灰')
      await click(h.m, '確認撤銷')
      assert.equal(h.be.count('cloud_agent_revoke'), 1, '撤銷中再按也只送一次')
    } finally { h.done() }
  })
}

// ---- 手機專屬的資安行為仍在 createMobileCloud（這一張沒有動）：60 秒清剪貼簿、離開丟金鑰 ----
test('手機專屬：複製金鑰後計時清剪貼簿、離開這一頁丟金鑰並清剪貼簿——仍由 createMobileCloud 負責，畫面只是顯示 clipNote', async () => {
  const written = []
  const timers = []
  const m = createMobileCloud({ api: { list: async () => NODES, create: async () => ({ id: 'C9', name: 'x', key: FAKE_KEY, invite: FAKE_INVITE }) }, status: async () => ({ signed_in: true }), clip: { write: async t => { written.push(t) } }, timer: { set: (fn, ms) => { timers.push([fn, ms]); return timers.length }, clear: () => {} } })
  await m.load(); m.openForm(); await m.create()
  await m.copyKey()
  assert.deepEqual(written, [FAKE_KEY]); assert.equal(timers.at(-1)[1], 60_000)
  await m.leave()
  assert.deepEqual(written, [FAKE_KEY, ''], '離開就清剪貼簿')
  assert.equal(m.state.created, null, '離開就丟金鑰')
  const p = mountComponent(AsnCloudPanel, { st: { ...m.state, stage: 'created', created: { id: 'C9', name: 'x', key: FAKE_KEY, invite: '' }, clipNote: CLOUD_TEXT.clipCleared }, layout: 'stack', text: CLOUD_TEXT })
  try { assert.ok(p.find('p.m-fine[role="status"]') && p.container.textContent.includes(CLOUD_TEXT.clipCleared), '元件把 clipNote 顯示出來') } finally { p.unmount() }
})

// ---- 元件本身：每種狀態 × 兩種版面 × 三套外觀都畫得出來 ----
const ROWS = rowsFromList(NODES, NOW)
const stBase = (o = {}) => ({ signedIn: true, rows: ROWS, busy: false, msg: '', stage: 'list', created: null, reveal: false, copiedKey: false, copiedInvite: false, clipNote: '', name: '雲端代理', approveForm: false, code: '', hostName: '', hostId: '', approved: '', renameId: '', renameName: '', confirmId: '', ...o })
const STATES = {
  沒登入: stBase({ signedIn: false, rows: [] }),
  讀取中: stBase({ signedIn: null, rows: [] }),
  沒有邀請: stBase({ rows: [] }),
  有清單: stBase(),
  建立表單: stBase({ stage: 'form' }),
  金鑰遮罩: stBase({ stage: 'created', created: { id: 'C9', name: '小真', key: FAKE_KEY, invite: FAKE_INVITE } }),
  金鑰顯示: stBase({ stage: 'created', reveal: true, created: { id: 'C9', name: '小真', key: FAKE_KEY, invite: FAKE_INVITE } }),
  複製後: stBase({ stage: 'created', copiedKey: true, copiedInvite: true, clipNote: '已清掉剪貼簿。', created: { id: 'C9', name: '小真', key: FAKE_KEY, invite: FAKE_INVITE } }),
  撤銷確認: stBase({ confirmId: 'C1' }),
  撤銷中: stBase({ confirmId: 'C1', busy: true }),
  撤銷失敗: stBase({ confirmId: 'C1', msg: '連線逾時，請稍後再試' }),
  改名: stBase({ renameId: 'C1', renameName: '小真' }),
  核准: stBase({ approveForm: true }),
}
for (const layout of ['split', 'stack']) {
  for (const skin of ['aero', 'modern', 'line']) {
    for (const [sname, st] of Object.entries(STATES)) {
      test(`AsnCloudPanel 在 ${layout} × ${skin} 畫得出「${sname}」；金鑰預設遮住、整頁沒有舊按鈕 class`, () => {
        const m = mountComponent(AsnCloudPanel, { st: { ...st }, layout, joined: false, copyNote: COPY_NOTE, inviteNote: INVITE_NOTE, text: CLOUD_TEXT })
        try {
          m.document.documentElement.setAttribute('data-skin', skin)
          assert.ok(m.find(layout === 'stack' ? '.m-cloud.is-stack' : '.cloud-set.is-split'))
          assertNoEl(m, layout === 'stack' ? '.is-split' : '.is-stack')
          const k = keyInput(m)
          if (st.stage === 'created') { assert.equal(k.type, st.reveal ? 'text' : 'password'); assert.equal(k.value, FAKE_KEY) } else assert.ok(!k, '這個階段沒有金鑰欄位')
          assert.ok(!m.container.textContent.includes(FAKE_KEY))
          assert.equal(m.findAll('button:not(.asn-btn)').length, 0, '全是共用按鈕')
          assert.equal(m.findAll('button.asn-btn').filter(b => b.disabled).length > 0, st.busy === true && st.stage === 'list', '只有忙碌時按鈕才變灰')
        } finally { m.unmount() }
      })
    }
  }
}
test('AsnCloudPanel：撤銷確認那一列的字變「確認撤銷」並多一句說明；已加入的字照 joined；電腦與手機文字順序照搬家前', () => {
  for (const layout of ['split', 'stack']) {
    const m = mountComponent(AsnCloudPanel, { st: stBase({ confirmId: 'C2' }), layout, text: CLOUD_TEXT })
    try {
      const texts = m.findAll('li button').map(b => b.textContent.trim())
      assert.deepEqual(texts, ['改名', '撤銷', '改名', '確認撤銷'])
      assert.ok(m.container.textContent.includes('撤銷後，這個代理的金鑰立刻失效，好友名單上也會消失。'))
    } finally { m.unmount() }
    const created = stBase({ stage: 'created', created: { id: 'C9', name: '小真', key: FAKE_KEY, invite: '' } })
    for (const [joined, want] of [[false, '等待中…代理照說明做完、連上來後，這裡會顯示已加入。'], [true, '「小真」已加入。']]) {
      const c = mountComponent(AsnCloudPanel, { st: created, layout, joined, copyNote: COPY_NOTE, inviteNote: INVITE_NOTE, text: CLOUD_TEXT })
      try { assert.ok(c.find('[role="status"]:last-of-type, [role="status"]') && c.container.textContent.includes(want)) } finally { c.unmount() }
    }
  }
  const order = layout => {
    const c = mountComponent(AsnCloudPanel, { st: stBase({ stage: 'created', created: { id: 'C9', name: '小真', key: FAKE_KEY, invite: '' } }), layout, copyNote: COPY_NOTE, inviteNote: INVITE_NOTE, text: CLOUD_TEXT })
    try { return c.findAll('button').map(b => b.textContent.trim()) } finally { c.unmount() }
  }
  const want = ['顯示', '複製金鑰', '複製給代理的說明', '完成（關掉後看不到金鑰）']
  assert.deepEqual(order('split').slice(0, 4), want); assert.deepEqual(order('stack'), want)   // 電腦在金鑰那一段後面還有「核准主機」與清單（原本就是），手機的清單在金鑰那一段時不畫
})

test('元件只畫、不存：不碰 Tauri、剪貼簿、儲存；撤銷的第二段確認只由殼的 confirmId 決定（元件自己不呼叫任何後端）', () => {
  const src = read('../../ui/parts/cloud-panel.mjs').split('\n').filter(l => !l.trim().startsWith('//')).join('\n')
  for (const banned of ['invoke', 'cloudApi', 'authApi', 'navigator', 'clipboard', 'localStorage', 'sessionStorage', 'indexedDB', 'console.', 'fetch(', 'store(']) assert.ok(!src.includes(banned), `元件不該出現 ${banned}`)
  assert.ok(!/\.key\b[^"'\n]*(write|send|log|emit)/i.test(src), '金鑰沒有被送去任何地方')
  assert.equal((src.match(/created\.key/g) || []).length, 2, '金鑰只在兩個版面各一個唯讀欄位的值裡出現')
})
