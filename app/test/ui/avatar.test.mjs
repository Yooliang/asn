// 大頭貼：自動產生（DiceBear，離線、決定性、不同人不同圖）、顯示規則、上傳前的格式與大小檢查、
// AsnCore 對假 relay 的大頭貼同步與上傳。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { AVATAR_MAX_BYTES, AVATAR_MAX_CHARS, autoAvatarDataUrl, autoAvatarSvg, avatarFor, avatarSrc, checkAvatarDataUrl, friendlyAvatarError, selfAvatarFor, selfAvatarSrc, removeAvatarUpload, squareCrop, uploadAvatarFile } from '../../ui/lib/avatar/avatar.mjs'
import { useAvatarPick } from '../../ui/lib/avatar/avatar-pick.mjs'
import { AVATAR_STYLES } from '../../ui/lib/avatar/avatar-styles.mjs'
import { AsnCore } from '../../ui/lib/core/core.mjs'
import { buildFriends, mergeFriends } from '../../ui/lib/roster/roster.mjs'
import { startFakeRelay, fid, PID, withCodes } from '../fake-relay.mjs'
import { httpTransport, memStore } from '../helpers.mjs'
import { demoUploadUrl, pngDataUrl } from '../png.mjs'; import { jsSource } from '../helpers/js-module.mjs'

const UI = path.join(path.dirname(fileURLToPath(import.meta.url)), '../..', 'ui')

// ---------- 自動產生（DiceBear，離線；各風格的測試在 avatar-style.test.mjs） ----------
const PFX = 'data:image/svg+xml;charset=utf-8,'
const svgOf = u => decodeURIComponent(u.slice(PFX.length))

test('自動產生：同一個種子永遠同一張（決定性）', () => {
  assert.equal(autoAvatarSvg('W/W-政策'), autoAvatarSvg('W/W-政策'))
  assert.equal(autoAvatarDataUrl('H/H-Irori'), autoAvatarDataUrl('H/H-Irori'))
})

test('自動產生：不同 id 不同圖（預設風格組合較少：20 個全不同、300 個至少九成不同；幾何圖形 300 個沒有撞圖）', () => {
  const kinds = (n, style) => new Set(Array.from({ length: n }, (_, i) => autoAvatarSvg(`N${i % 7}/視窗-${i}`, style))).size
  assert.equal(kinds(20), 20)
  assert.ok(kinds(300) >= 270, `300 個代號只有 ${kinds(300)} 種`)
  assert.equal(kinds(300, 'shapes'), 300)
  assert.notEqual(autoAvatarSvg('W/W-政策'), autoAvatarSvg('W/W-政第'))
})

test('自動產生：輸出是合法的 data:image/svg+xml，內容是 SVG 且沒有腳本、外部連結', () => {
  for (const seed of ['W/W-政策', '', 'W/<script>alert(1)</script>']) {
    const u = autoAvatarDataUrl(seed)
    assert.ok(u.startsWith(PFX))
    const svg = svgOf(u)
    assert.ok(svg.startsWith('<svg ') && svg.endsWith('</svg>'), svg.slice(0, 40))
    assert.ok(/viewBox="0 0 /.test(svg))
    assert.ok(!/<script|onload|onclick|href=/i.test(svg), '不該有腳本或外部連結')
    assert.ok(!/https?:\/\/(?!www\.w3\.org)/.test(svg.replace(/<metadata[\s\S]*?<\/metadata>/, '')), '圖本體不該引用外部網址（授權中繼資料只是文字）')
  }
})

test('自動產生：離線，不呼叫 fetch／XMLHttpRequest', () => {
  const f = globalThis.fetch
  let calls = 0
  globalThis.fetch = () => { calls++; return Promise.reject(new Error('不該連網')) }
  try {
    for (let i = 0; i < 20; i++) autoAvatarDataUrl(`離線測試-${i}`)
  } finally { globalThis.fetch = f }
  assert.equal(calls, 0)
})

test('守門：自動產生用打包好的 DiceBear（ui/vendor/），清單裡每種風格的套件都固定版本，不連 api.dicebear.com', () => {
  const src = fs.readFileSync(path.join(UI, 'lib', 'avatar/avatar-style.mjs'), 'utf8')
  assert.ok(src.includes("from '../../vendor/dicebear.mjs'") && !src.includes('api.dicebear.com'))
  const prep = fs.readFileSync(path.join(UI, '..', '../release', 'prep.mjs'), 'utf8')
  assert.ok(prep.includes('esbuild') && prep.includes('dicebear.mjs') && prep.includes('AVATAR_STYLES'))
  const pkg = JSON.parse(fs.readFileSync(path.join(UI, '..', 'package.json'), 'utf8'))
  for (const n of ['core', ...AVATAR_STYLES.map(s => s.id)]) assert.match(pkg.dependencies[`@dicebear/${n}`] ?? '', /^9\.\d+\.\d+$/, `@dicebear/${n} 要固定 9.x 版本`)
  assert.match(pkg.devDependencies.esbuild, /^\d+\.\d+\.\d+$/)
})

// ---------- 上傳前處理 ----------
test('置中裁成正方形', () => {
  assert.deepEqual(squareCrop(400, 200), { sx: 100, sy: 0, s: 200 })
  assert.deepEqual(squareCrop(200, 400), { sx: 0, sy: 100, s: 200 })
  assert.deepEqual(squareCrop(96, 96), { sx: 0, sy: 0, s: 96 })
  assert.deepEqual(squareCrop(101, 50), { sx: 25, sy: 0, s: 50 })
})

test('格式與大小檢查：合法的 png 通過；webp 檔頭通過', () => {
  const png = demoUploadUrl()
  const r = checkAvatarDataUrl(png)
  assert.equal(r.ok, true, r.error)
  assert.equal(r.mime, 'png')
  assert.ok(r.bytes < AVATAR_MAX_BYTES, `示範圖 ${r.bytes} 位元組`)
  assert.equal(checkAvatarDataUrl('data:image/webp;base64,UklGRiIAAABXRUJQVlA4IBYAAAAw').ok, true)
})

test('格式與大小檢查：svg／gif／jpeg／網址／腳本／空值／壞 base64／檔頭冒充都拒絕，且回中文原因', () => {
  const bad = [
    null, undefined, 5, '', 'data:image/png;base64,', 'javascript:alert(1)', 'https://x/a.png',
    'data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=', 'data:image/gif;base64,R0lGODlhAQABAAAAACw=', 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQEASABIAAD/',
    'data:image/png;base64,!!!!', 'data:image/png;base64,iVBORw0K=GgoAAAA',
    'data:image/png;base64,/9j/4AAQSkZJRgABAQEASABIAAD/',   // jpeg 檔頭冒充 png
    'data:image/webp;base64,iVBORw0KGgoAAAANSUhEUg==',      // png 檔頭冒充 webp
  ]
  for (const b of bad) { const r = checkAvatarDataUrl(b); assert.equal(r.ok, false, String(b)); assert.match(r.error, /[一-鿿]/) }
})

test('格式與大小檢查：圖檔超過 32 KB、全長超過 48000 字都拒絕；剛好在上限內通過', () => {
  const head = 'iVBORw0KGgoAAAANSUhEUg'
  const mk = bytes => { const chars = Math.ceil(bytes / 3) * 4; return 'data:image/png;base64,' + head + 'A'.repeat(chars - head.length) }
  assert.equal(checkAvatarDataUrl(mk(AVATAR_MAX_BYTES - 2)).ok, true)
  const over = checkAvatarDataUrl(mk(AVATAR_MAX_BYTES + 1))
  assert.equal(over.ok, false)
  assert.match(over.error, /32 KB/)
  assert.equal(checkAvatarDataUrl('data:image/png;base64,' + head + 'A'.repeat(AVATAR_MAX_CHARS)).ok, false)
})

test('上傳失敗訊息轉成白話中文', () => {
  assert.match(friendlyAvatarError('set_avatar HTTP 400 avatar_too_large'), /太大/)
  assert.match(friendlyAvatarError('set_avatar HTTP 400 bad_avatar_format'), /格式/)
  assert.match(friendlyAvatarError('set_avatar HTTP 404'), /還不支援/)
  assert.match(friendlyAvatarError('set_avatar 連線失敗：x'), /連不上/)
  assert.equal(friendlyAvatarError('磁碟滿了'), '上傳沒有成功：磁碟滿了')
  assert.equal(friendlyAvatarError('set_avatar HTTP 503 upstream_timeout'), '上傳沒有成功：請稍後再試。', '英文代碼不上畫面')
})

const UP_W = demoUploadUrl()
const UP_H = pngDataUrl(96, 96, (x, y) => [200, y * 2, x * 2])

test('顯示規則：名單上的 AI 視窗一律自動產生（就算它那台設備有上傳）', () => {
  const f = { id: 'W/W-政策', node: 'W', onRoster: true }
  const a = avatarFor(f, { avatars: { W: UP_W } })
  assert.deepEqual(a, { kind: 'auto', seed: 'W/W-政策' })
  assert.equal(avatarSrc(f, { avatars: { W: UP_W } }), autoAvatarDataUrl('W/W-政策'))
})

test('顯示規則：不在名單上的寄件人用他那台設備上傳的圖；沒有就自動產生', () => {
  const f = { id: 'K/K-ASN', node: 'K', onRoster: false }
  assert.deepEqual(avatarFor(f, { avatars: { K: UP_W } }), { kind: 'upload', src: UP_W })
  assert.deepEqual(avatarFor(f, { avatars: {} }), { kind: 'auto', seed: 'K/K-ASN' })
  assert.deepEqual(avatarFor(f, { avatars: new Map([['K', { data: UP_W, at: 'x' }]]) }), { kind: 'upload', src: UP_W }, 'Map 形式的快取也行')
  assert.deepEqual(avatarFor(f), { kind: 'auto', seed: 'K/K-ASN' })
  assert.deepEqual(avatarFor({ id: 'K/K-ASN', node: 'K' }, { avatars: { K: UP_W } }), { kind: 'upload', src: UP_W }, '沒標 onRoster 的舊存檔當成名單外')
})

test('顯示規則：別人的設備傳來不合格的圖（svg、腳本）不採用，退回自動產生', () => {
  const f = { id: 'K/K-ASN', node: 'K', onRoster: false }
  for (const evil of ['data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=', 'javascript:alert(1)', 'https://evil/x.png', 'data:image/png;base64,/9j/4AAQ']) {
    assert.deepEqual(avatarFor(f, { avatars: { K: evil } }), { kind: 'auto', seed: 'K/K-ASN' }, evil)
  }
})

test('顯示規則：自己＝本機節點有上傳就用上傳的，沒有就自動產生（種子＝節點/視窗名）', () => {
  assert.deepEqual(selfAvatarFor({ selfNode: 'H', windowName: 'H-ASN', avatars: { H: UP_H, W: UP_W } }), { kind: 'upload', src: UP_H })
  assert.deepEqual(selfAvatarFor({ selfNode: 'H', windowName: 'H-ASN', avatars: { W: UP_W } }), { kind: 'auto', seed: 'H/H-ASN' })
  assert.equal(selfAvatarSrc({ selfNode: 'H', windowName: 'H-ASN', avatars: {} }), autoAvatarDataUrl('H/H-ASN'))
})

test('名單：AI 視窗標 onRoster、來信對不到名單的標非名單；離線的好友記得它原本在不在名單上', () => {
  const live = buildFriends([withCodes({ id: 'W', agents: [{ name: 'W-政策', status: 'idle' }] })], { selfNode: 'H', selfName: 'H-ASN' })   // 視窗列要有夥伴代號才列成好友
  assert.equal(live[0].onRoster, true)
  assert.equal(live[0].id, fid('W', 'W-政策'))
  const saved = (node, name, onRoster) => ({ id: fid(node, name), partnerId: PID(node, name), node, agent: name, nick: name, onRoster })
  const merged = mergeFriends([saved('W', 'W-政策', true), saved('K', 'K-ASN', false)], [])
  assert.deepEqual(merged.map(f => [f.id, f.status, f.onRoster]), [[fid('K', 'K-ASN'), 'offline', false], [fid('W', 'W-政策'), 'offline', true]])
})

// ---------- AsnCore ＋ 假 relay ----------
const NAME = 'T-ASN'
const members = (extra = []) => [
  { id: 'T', agents: [{ name: NAME, status: 'idle' }] },
  { id: 'W', agents: [{ name: 'W-政策', status: 'idle' }] },
  ...extra,
]
async function setup(opts = {}) {
  const relay = await startFakeRelay({ node: 'T', members: members(opts.extra), avatars: opts.avatars })
  const core = new AsnCore({ transport: httpTransport(relay.url, NAME), store: memStore(), selfNode: 'T', windowName: NAME, pollMs: 60_000, rosterMs: 60_000 })
  return { relay, core }
}

test('同步：名單帶更新時間，只在更新時間變了才取圖；不再上傳就清掉', async () => {
  const { relay, core } = await setup({ avatars: { W: UP_W } })
  let changes = 0
  core.on('avatars', () => changes++)
  await core.refreshRoster()
  assert.deepEqual(core.avatarMap(), { W: UP_W })
  assert.equal(relay.reqs.filter(r => r.action === 'avatar').length, 1)
  await core.refreshRoster()
  assert.equal(relay.reqs.filter(r => r.action === 'avatar').length, 1, '更新時間沒變就不重抓')
  relay.avatars.W = { data: UP_H, at: '2026-10-21T00:00:00Z' }
  await core.refreshRoster()
  assert.deepEqual(core.avatarMap(), { W: UP_H })
  delete relay.avatars.W
  await core.refreshRoster()
  assert.deepEqual(core.avatarMap(), {})
  assert.equal(changes, 3)
  await core.stop(); await relay.close()
})

test('同步：別台設備送來不合格的圖不採用、不影響名單', async () => {
  const { relay, core } = await setup({ avatars: { W: 'data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=' } })
  await core.refreshRoster()
  assert.deepEqual(core.avatarMap(), {})
  assert.equal(core.snapshot().friends.length, 1)
  await core.stop(); await relay.close()
})

test('上傳：成功後本機立刻換圖、其他人從名單取得；移除後改回自動產生', async () => {
  const { relay, core } = await setup()
  await core.refreshRoster()
  const r = await core.setSelfAvatar(UP_H)
  assert.equal(r.ok, true)
  assert.deepEqual(core.avatarMap(), { T: UP_H })
  assert.equal(relay.avatars.T.data, UP_H)
  const req = relay.reqs.find(q => q.action === 'set_avatar')
  assert.equal(req.method, 'POST')
  assert.deepEqual(Object.keys(req.body), ['avatar'])
  assert.equal((await core.setSelfAvatar(null)).ok, true)
  assert.deepEqual(core.avatarMap(), {})
  assert.equal(relay.avatars.T, undefined)
  await core.stop(); await relay.close()
})

test('上傳：格式不對的在本機就擋下，根本不送出；後端拒絕時回錯誤、本機不變', async () => {
  const { relay, core } = await setup()
  const bad = await core.setSelfAvatar('data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=')
  assert.equal(bad.ok, false)
  assert.ok(!relay.reqs.some(q => q.action === 'set_avatar'), '不合格的圖不該送出')
  // 後端自己也擋（假後端的規則同真後端）：繞過本機檢查直接送超長的圖，回白話代碼
  const huge = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUg' + 'A'.repeat(48000)
  await assert.rejects(() => core.transport.setAvatar(huge), /avatar_too_large/)
  await assert.rejects(() => core.transport.setAvatar('data:image/svg+xml;base64,PHN2Zz4='), /bad_avatar_format/)
  assert.equal((await core.setSelfAvatar(huge)).ok, false)
  assert.deepEqual(core.avatarMap(), {})
  await core.stop(); await relay.close()
})

test('存檔：好友在不在名單上的旗標會存下來，重開後離線的好友還記得', async () => {
  const relay = await startFakeRelay({ node: 'T', members: members() })
  const store = memStore()
  const core = new AsnCore({ transport: httpTransport(relay.url, NAME), store, selfNode: 'T', windowName: NAME, pollMs: 60_000, rosterMs: 60_000 })
  relay.mail(1, { from_node: 'W', from_agent: 'W-政策', to_agent: NAME })
  relay.mail(2, { from_node: 'K', from_agent: 'K-ASN', to_agent: NAME })
  await core.start(); await core.flush()
  assert.deepEqual(store.data.friends.map(f => [f.id, f.onRoster]).sort(), [[fid('K', 'K-ASN'), false], [fid('W', 'W-政策'), true]])
  await core.stop(); await relay.close()
})

test('#2591 整合版設定頁選的圖片檔走與分離視窗同一個裁切出口，裁成 96×96 才上傳；分離視窗送來的 data URL 照舊上傳', async () => {
  const list = fs.readFileSync(path.join(UI, 'pages/list/list.js'), 'utf8')
  const hubBranch = /case 'avatar-upload': (.*?) break\b/.exec(list)[1]
  const pickerExpr = /const pickAvatarFile = (.*)$/m.exec(list)[1]
  const { relay, core } = await setup()
  await core.refreshRoster()
  const picked = useAvatarPick(v => ({ value: v }), v => core.setSelfAvatar(v))
  const applySetting = new Function('avBusy', 'say', 'uploadAvatarFile', 'core', `return async value => { ${hubBranch} }`)(picked.avBusy, picked.say, uploadAvatarFile, core)
  const pickAvatarFile = new Function('applySetting', 'uploadPicked', `return ${pickerExpr}`)((op, value) => applySetting(value), picked.uploadPicked)
  const drawn = []
  const saved = { createImageBitmap: globalThis.createImageBitmap, document: globalThis.document }
  globalThis.createImageBitmap = async () => ({ width: 400, height: 200, close() {} })
  globalThis.document = { createElement: () => ({ getContext: () => ({ drawImage: (_, ...a) => drawn.push(a) }), toDataURL: () => UP_H }) }
  try {
    await pickAvatarFile({ type: 'image/jpeg', size: 1000 })
  } finally { Object.assign(globalThis, saved) }
  assert.equal(picked.avMsg.value, '大頭貼已更新。')
  assert.deepEqual(drawn, [[100, 0, 200, 200, 0, 0, 96, 96]])
  assert.equal(relay.avatars.T.data, UP_H)
  await applySetting(UP_W)
  assert.equal(relay.avatars.T.data, UP_W)
  await core.stop(); await relay.close()
})

// 守門：介面真的用了這些規則（拿掉就紅）
test('守門：名單、對話區、提示、設定頁都接上大頭貼；上傳走 Rust 指令、不在前端直連', () => {
  const read = f => fs.readFileSync(path.join(UI, f), 'utf8')
  assert.ok(read('pages/list/list.html').includes('avOf(c)') && read('pages/list/list.html').includes('meAv') && read('pages/list/list.html').includes('removeAvatar'))
  assert.ok(jsSource('ui/lib/chat/chatpane.mjs').includes('friendAv') && jsSource('ui/lib/chat/chatpane.mjs').includes('meAv'))
  assert.ok(!/\{\{\s*(friend\.dp|initial\(me\.nick\))\s*\}\}/.test(jsSource('ui/lib/chat/chatpane.mjs')), '對話區不該再用單字色塊')
  assert.ok(read('pages/toast/toast.js').includes('toastView(new URLSearchParams(location.search), { isAvatarDataUrl, autoAvatarDataUrl })') && !/from\s*(?:\/\*[\s\S]*?\*\/\s*)?['"][^'"]*avatar[^'"]*['"]/.test(read('lib/notice/toast-notify.mjs')) && read('pages/toast/toast.html').includes('t.src'))
  assert.ok(read('lib/core/tauri.mjs').includes("call('relay_set_avatar'") && read('lib/core/tauri.mjs').includes("call('relay_avatar'"))
  assert.ok(jsSource('ui/pages/list/list.js').includes('avatarFor(n.friend'), '提示帶的圖要照顯示規則')
  assert.ok(read('lib/avatar/avatar-canvas.mjs').includes('squareCrop') && read('lib/avatar/avatar-canvas.mjs').includes('checkAvatarDataUrl'))
})

test('改回自動產生失敗：寫移除沒有成功，不寫成上傳', async () => {
  const r = await removeAvatarUpload({ setAvatar: async () => ({ ok: false, error: 'set_avatar HTTP 500 db_error' }) })
  assert.deepEqual(r, { ok: false, message: '移除沒有成功：請稍後再試。' })
})

test('改回自動產生失敗時，登入頁記著的大頭貼不清掉', () => {
  const src = fs.readFileSync(new URL('../../ui/pages/list/use-tabs-prefs.mjs', import.meta.url), 'utf8')
  assert.match(src, /if \(r\.ok\) \{ setLastSyncedAvatar\(''\); void authApi\.setLastAvatar\(null\)/)
})
