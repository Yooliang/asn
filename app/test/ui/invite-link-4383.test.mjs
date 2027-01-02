import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import * as groups from '../../ui/lib/rooms/groups.mjs'
import { rustProd } from '../helpers/rust-source-scan.mjs'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const read = (...p) => fs.readFileSync(path.join(root, ...p), 'utf8').replace(/\r\n/g, '\n')
const V = JSON.parse(read('shared', 'test-vectors', 'invite-link.json'))
const page = await import(pathToFileURL(path.join(root, 'site_official', 'public', 'i', 'invite-code.js')).href)
const PREFIXES = [V.scheme, ...V.hosts.map(h => `https://${h}${V.path}`)]
const CODE = 'AbCdEf0123456789_-xyz'

test('#4383 共用案例本身：網域、前綴、正式連結頭、碼的格式一致，案例三種都有', () => {
  assert.equal(V.link, `https://${V.hosts[0]}${V.path}`)
  assert.equal(V.scheme, 'asn://invite/'); assert.equal(V.path, '/i/')
  const re = new RegExp(V.code)
  for (const k of ['code', 'malformed', 'none']) assert.ok(V.cases.some(c => c.kind === k), k)
  for (const c of V.cases) {
    assert.ok(['code', 'malformed', 'none'].includes(c.kind), c.in)
    if (c.kind === 'code') assert.ok(re.test(c.code), c.in)
    else assert.equal(c.code, undefined, c.in)
  }
})

test('#4383 前端：網域與前綴等於共用案例，逐筆解析和案例一樣；單獨貼碼也收', () => {
  assert.deepEqual(groups.INVITE_HOSTS, V.hosts)
  assert.deepEqual(groups.INVITE_PREFIXES, PREFIXES)
  assert.equal(groups.INVITE_CODE_RE.source, V.code)
  for (const c of V.cases) {
    const bare = new RegExp(V.code).test(c.in.trim()) ? c.in.trim() : ''
    assert.equal(groups.parseInviteInput(c.in), c.kind === 'code' ? c.code : bare, c.in)
  }
  assert.equal(groups.INVITE_INPUT_HINT, `貼上 ${PREFIXES[1]}… 或 ${PREFIXES[0]}…`)
})

test('#4383 前端不自己組連結：只用後台回的 link，解析回來要是同一個碼；沒有就只給邀請碼', () => {
  for (const name of ['inviteLink', 'inviteAsnLink', 'INVITE_BASE']) assert.equal(groups[name], undefined, name)
  const ok = groups.inviteView({ id: 'i1', code: CODE, link: `https://myasn.app/i/${CODE}` })
  assert.deepEqual([ok.link, ok.share, ok.shareWhat], [`https://myasn.app/i/${CODE}`, `https://myasn.app/i/${CODE}`, '連結'])
  for (const link of [undefined, '', CODE, `asn://invite/${CODE}`, 'https://evil.example/i/' + CODE, `https://myasn.app/i/${'Z'.repeat(20)}`, `asn://invite/短`]) {
    const v = groups.inviteView({ id: 'i1', code: CODE, link })
    assert.deepEqual([v.link, v.share, v.shareWhat], ['', CODE, '邀請碼'], String(link))
  }
  const sheet = read('app', 'ui', 'lib', 'rooms', 'group-sheet.mjs')
  assert.match(sheet, /:placeholder="INVITE_INPUT_HINT"/)
  assert.match(sheet, /:value="s\.link\.share"/)
  assert.match(sheet, /<template v-if="s\.link\.link">也可以直接傳邀請碼/)
  assert.match(read('app', 'ui', 'lib', 'rooms', 'group-flow.mjs'), /const text = line \? state\.link\?\.lineLink : state\.link\?\.share\n/)
})

test('#4383 官網 /i/ 頁：解析模組的前綴與碼格式等於共用案例；每筆 https 案例換成網址路徑，結果和案例一樣', () => {
  assert.equal(page.INVITE_SCHEME, V.scheme); assert.equal(page.INVITE_PATH, V.path); assert.equal(page.INVITE_CODE_RE.source, V.code)
  let n = 0
  for (const c of V.cases) {
    const host = V.hosts.find(h => c.in.slice(0, `https://${h}/`.length).toLowerCase() === `https://${h}/`)
    if (!host) continue
    const got = page.inviteCodeFromPage(c.in.slice(`https://${host}`.length))
    assert.deepEqual(got, { kind: c.kind, code: c.kind === 'code' ? c.code : '' }, c.in)
    n++
  }
  assert.ok(n >= 15, `換成路徑的案例只有 ${n} 筆`)
  assert.equal(page.appLink(CODE), V.scheme + CODE)
  const html = read('site_official', 'public', 'i', 'index.html')
  assert.match(html, /<script type="module" src="\/i\/i\.js"><\/script>/, 'i.js 用 import，要當模組載入')
  assert.equal(page.INVITE_HOST, V.hosts[0])
  assert.match(read('site_official', 'public', 'i', 'i.js'), /^import \{ inviteCodeFromPage, noAppHere, openLink, webLink \} from '\.\/invite-code\.js'$/m)
})

test('#4383 Android 與 tauri 設定的 /i/ 網域等於共用案例的網域清單', () => {
  const manifest = read('app', 'src-tauri', 'gen', 'android', 'app', 'src', 'main', 'AndroidManifest.xml')
  const blocks = [...manifest.matchAll(/<intent-filter[^>]*>[\s\S]*?<\/intent-filter>/g)].map(m => m[0]).filter(b => b.includes(`android:pathPrefix="${V.path}"`))
  assert.equal(blocks.length, 2)
  for (const b of blocks) assert.deepEqual([...b.matchAll(/android:host="([^"]+)"/g)].map(m => m[1]).sort(), [...V.hosts].sort())
  const conf = JSON.parse(read('app', 'src-tauri', 'tauri.conf.json')).plugins['deep-link']
  assert.deepEqual(conf.mobile.map(m => m.host), V.hosts)
  assert.ok(conf.mobile.every(m => m.pathPrefix.length === 1 && m.pathPrefix[0] === V.path))
})

test('#4383 後台與電腦版的測試都讀同一份共用案例', () => {
  assert.match(read('supabase', 'functions', '_shared', 'groups_test.ts'), /shared\/test-vectors\/invite-link\.json/)
  assert.match(read('app', 'src-tauri', 'src', 'mailroom', 'invite_link.rs'), /include_str!\("\.\.\/\.\.\/\.\.\/\.\.\/shared\/test-vectors\/invite-link\.json"\)/)
})

const OUTLETS = ['app/ui/lib/rooms/groups.mjs', 'supabase/functions/_shared/groups.ts', 'app/src-tauri/src/mailroom/invite_link.rs', 'site_official/public/i/invite-code.js']
const SCAN = ['app/ui', 'app/src-tauri/src', 'supabase/functions', 'site_official/public', 'site_console', 'site_demo', 'site_download', 'cloudflare']
const LINK_RE = /asn:(?:\\?\/){2}invite|\\?\/i\\?\/(?!i\.(?:js|css)\b)/i
const isTestFile = f => /(_test\.ts|\.test\.m?js|(^|\/)tests?(\.rs|\/))/.test(f)
function inviteLinkHits(file, text) {
  const body = file.endsWith('.rs') ? rustProd(text) : text
  return body.split('\n').map((l, i) => ({ file, line: i + 1, text: l.trim() }))
    .filter(l => !/^(\/\/|\/\*|\*|<!--)/.test(l.text) && LINK_RE.test(l.text))
}
function walk(dir, out = []) {
  for (const e of fs.readdirSync(path.join(root, dir), { withFileTypes: true })) {
    const rel = `${dir}/${e.name}`
    if (e.isDirectory()) { if (!['vendor', 'node_modules', 'gen'].includes(e.name)) walk(rel, out) } else if (/\.(mjs|js|ts|rs|html)$/.test(e.name) && !isTestFile(rel)) out.push(rel)
  }
  return out
}

test('#4383 守門：出口以外的程式不准自己組或解析邀請連結（asn://invite/、/i/）', () => {
  const hits = SCAN.flatMap(d => walk(d)).filter(f => !OUTLETS.includes(f)).flatMap(f => inviteLinkHits(f, read(f)))
  assert.deepEqual(hits, [], '要組或解析邀請連結，改用唯一出口「邀請連結」（docs/唯一出口.md）')
  for (const f of OUTLETS) assert.ok(fs.existsSync(path.join(root, f)), f)
})

test('#4383 守門的掃法本身：程式行會抓，註釋與 Rust 測試區塊不算', () => {
  assert.equal(inviteLinkHits('a.mjs', "const u = 'https://myasn.app/i/' + code").length, 1)
  assert.equal(inviteLinkHits('a.mjs', 'const u = `asn://invite/${code}`').length, 1)
  assert.equal(inviteLinkHits('a.mjs', "const u = `https://${host}/i/${code}`").length, 1)
  assert.equal(inviteLinkHits('a.js', "  return 'ASN://INVITE/' + c").length, 1)
  assert.equal(inviteLinkHits('a.mjs', 'const re = /^https:\\/\\/myasn\\.app\\/i\\/(\\w+)/').length, 1)
  assert.equal(inviteLinkHits('a.mjs', 'const re = /^asn:\\/\\/invite\\/(\\w+)/').length, 1)
  assert.equal(inviteLinkHits('a.mjs', '// asn://invite/ 的說明').length, 0)
  assert.equal(inviteLinkHits('a.html', '<script type="module" src="/i/i.js"></script>').length, 0)
  assert.equal(inviteLinkHits('a.rs', 'fn x() {}\n#[cfg(test)]\nmod tests { const A: &str = "asn://invite/x"; }').length, 0)
  assert.equal(inviteLinkHits('a.rs', 'const A: &str = "asn://invite/";\n#[cfg(test)]\nmod tests {}').length, 1)
})
