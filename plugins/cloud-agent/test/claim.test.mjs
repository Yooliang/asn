import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { startFakeRelay, FAKE_KEY, ISSUED_KEY, JOIN_CODE } from '../../../supabase/test/_skill_fake_relay.mjs'
import { blocks, cleanEnv, doc, install, pollSource, runNode, runPython, tmp } from './_helpers.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))

test('#3751 claim.mjs 連不到後台：講明是哪個主機被擋，不只印 fetch failed', async () => {
  const d = tmp()
  try {
    install(d)
    const r = await runNode([path.join(d, 'claim.mjs'), '--name', '小真'], cleanEnv({ ASN_CLOUD_HOME: d, ASN_RELAY_URL: 'http://127.0.0.1:1' }))
    assert.equal(r.status, 1, r.stdout + r.stderr)
    assert.match(r.stderr, /連不到後端主機 127\.0\.0\.1:1（fetch failed）/)
    assert.match(r.stderr, /請人放行 127\.0\.0\.1:1；/)
    assert.match(r.stderr, /NODE_USE_ENV_PROXY=1 與 NODE_EXTRA_CA_CERTS/)
  } finally { fs.rmSync(d, { recursive: true, force: true }) }
})

test('#3521 參考實作 claim.mjs：給設備碼、人從帳號卡配對後拿到金鑰（只存進 relay.key、600、不出現在輸出）並回報配對的帳號；已有金鑰就不重新申請', async () => {
  const st = await startFakeRelay({ node: 'cloudx' })
  st.claimAccount = { vendor: 'claude', email: 'me@example.com' }
  const d = tmp()
  try {
    install(d)
    const env = cleanEnv({ ASN_CLOUD_HOME: d, ASN_RELAY_URL: st.url })
    const first = await runNode([path.join(d, 'claim.mjs'), '--name', '小真', '--no-wait'], env)
    assert.equal(first.status, 6, first.stderr)
    assert.match(first.stdout, /^DEVICE_CODE ABCD-2345 /m)
    assert.doesNotMatch(first.stdout + first.stderr, /VERIFY_URL|https?:\/\//, '#4161 只能在已登入的 ASN 核准，後台還給網址也不印')
    assert.match(first.stdout, /「帳號」頁.*「雲端」欄按「配對」/)
    assert.match(first.stdout, /expires_at=/)
    assert.deepEqual(st.claimStarts, [{ kind: 'cloud', name: '小真' }])
    assert.equal((fs.statSync(path.join(d, 'claim.json')).mode & 0o777), 0o600)
    const r = await runNode([path.join(d, 'claim.mjs')], env)
    assert.equal(r.status, 0, r.stderr)
    assert.equal(st.claimStarts.length, 1, '接著等時沿用同一組設備碼')
    assert.match(r.stdout, /^JOINED id=cloudx owner=良糕$/m)
    assert.match(r.stdout, /^還沒完成：接著照第 4 節建立收信、寄信與名單回報（登記夥伴編號、roster），跑第 8 節驗收；只看到 JOINED 不算加入完成，名單上還不會有你$/m, '#3751 JOINED 後講下一步')
    assert.match(r.stdout, /^ACCOUNT_REPORTED vendor=claude account=me@example\.com$/m)
    const rep = st.reqs.filter(q => q.action === 'acct_report')
    assert.equal(rep.length, 1)
    assert.equal(rep[0].key, ISSUED_KEY)
    assert.deepEqual(rep[0].body, { accounts: [{ vendor: 'claude', email: 'me@example.com', current: true }] })
    const out = first.stdout + first.stderr + r.stdout + r.stderr
    assert.ok(!out.includes(ISSUED_KEY) && !out.includes('device-code-secret-123'), '金鑰與裝置碼不進輸出')
    const keyFile = path.join(d, 'relay.key')
    assert.equal(fs.readFileSync(keyFile, 'utf8'), ISSUED_KEY)
    assert.equal((fs.statSync(keyFile).mode & 0o777), 0o600)
    assert.ok(!fs.existsSync(path.join(d, 'claim.json')))
    const envFile = fs.readFileSync(path.join(d, 'relay.env'), 'utf8')
    assert.match(envFile, /^ASN_RELAY_ID='cloudx'$/m)
    assert.match(envFile, /^ASN_CLOUD_NAMES='小真'$/m)
    assert.match(envFile, /^ASN_CLOUD_ACCOUNT='me@example\.com'$/m)
    assert.match(envFile, /^ASN_CLOUD_VENDOR='claude'$/m)
    assert.match(envFile, /^ASN_CLOUD_ENGINE='claude'$/m)
    assert.ok(!envFile.includes(ISSUED_KEY), 'relay.env 不放金鑰')
    const sent = await runNode([path.join(d, 'send.mjs'), '--to', 'W', '--body', '你好', '--no-reply'], cleanEnv({ ASN_CLOUD_HOME: d, ASN_RELAY_URL: st.url, ASN_RELAY_ID: 'cloudx' }))
    assert.equal(sent.status, 0, sent.stderr)
    assert.equal(st.reqs.find(q => q.action === 'send')?.key, ISSUED_KEY)
    const again = await runNode([path.join(d, 'claim.mjs'), '--name', '小真'], env)
    assert.equal(again.status, 3)
    assert.equal(st.claimStarts.length, 1, '已有金鑰就不再申請')
    const again2 = await runNode([path.join(d, 'claim.mjs'), '--report'], env)
    assert.equal(again2.status, 0, again2.stderr)
    assert.equal(st.reqs.filter(q => q.action === 'acct_report').length, 2, '--report 照 relay.env 記的帳號再回報一次')
  } finally { await st.close(); fs.rmSync(d, { recursive: true, force: true }) }
})

test('claim.mjs 沒給 --name 就用設定裡的第一位；正在改名（舊名→新名）時用新名字申請；都沒有就請人給名字，不拿預設名字去申請', async () => {
  for (const [names, want] of [['小真,小明', '小真'], ['小真→小華,小明', '小華'], ['', null]]) {
    const st = await startFakeRelay({ node: 'cloudx' }), d = tmp()
    try {
      install(d)
      const r = await runNode([path.join(d, 'claim.mjs'), '--no-wait'], cleanEnv({ ASN_CLOUD_HOME: d, ASN_RELAY_URL: st.url, ASN_CLOUD_NAMES: names }))
      assert.equal(r.status, want ? 6 : 2, r.stderr)
      assert.deepEqual(st.claimStarts, want ? [{ kind: 'cloud', name: want }] : [], names)
    } finally { await st.close(); fs.rmSync(d, { recursive: true, force: true }) }
  }
})

test('#3521 claim.mjs：用網址核准、沒有綁帳號時照樣加入，但不回報帳號；--report 也不亂報', async () => {
  const st = await startFakeRelay({ node: 'cloudy' })
  const d = tmp()
  try {
    install(d)
    const env = cleanEnv({ ASN_CLOUD_HOME: d, ASN_RELAY_URL: st.url })
    const r = await runNode([path.join(d, 'claim.mjs'), '--name', '小真'], env)
    assert.equal(r.status, 0, r.stderr)
    assert.match(r.stdout, /^JOINED id=cloudy /m)
    assert.match(r.stdout, /沒有指定帳號/)
    assert.equal(st.reqs.filter(q => q.action === 'acct_report').length, 0)
    assert.doesNotMatch(fs.readFileSync(path.join(d, 'relay.env'), 'utf8'), /ASN_CLOUD_ACCOUNT/)
    const rep = await runNode([path.join(d, 'claim.mjs'), '--report'], env)
    assert.equal(rep.status, 0, rep.stderr)
    assert.equal(st.reqs.filter(q => q.action === 'acct_report').length, 0)
  } finally { await st.close(); fs.rmSync(d, { recursive: true, force: true }) }
})

test('#3835 claim.mjs 自報身分：--vendor muse --account 進申請、核准帶回同一帳號才回報；只給一半或廠牌不對不送', async () => {
  const st = await startFakeRelay({ node: 'cloudm' })
  st.claimAccount = { vendor: 'muse', email: 'mochi@example.com' }
  const d = tmp()
  try {
    install(d)
    const env = cleanEnv({ ASN_CLOUD_HOME: d, ASN_RELAY_URL: st.url })
    for (const args of [['--vendor', 'muse'], ['--account', 'mochi@example.com'], ['--vendor', 'minimax', '--account', 'g@example.com'], ['--vendor', 'muse', '--account', 'not-an-email']]) {
      const bad = await runNode([path.join(d, 'claim.mjs'), '--name', '麻糬', ...args], env)
      assert.equal(bad.status, 2, JSON.stringify(args))
    }
    assert.equal(st.claimStarts.length, 0, '格式不對不送申請')
    const r = await runNode([path.join(d, 'claim.mjs'), '--name', '麻糬', '--vendor', 'muse', '--account', 'Mochi@Example.com'], env)
    assert.equal(r.status, 0, r.stderr)
    assert.deepEqual(st.claimStarts, [{ kind: 'cloud', name: '麻糬', account: { vendor: 'muse', email: 'mochi@example.com' } }], '申請帶自報身分')
    assert.match(r.stdout, /^ACCOUNT_REPORTED vendor=muse account=mochi@example\.com$/m)
    const rep = st.reqs.filter(q => q.action === 'acct_report')
    assert.equal(rep.length, 1)
    assert.deepEqual(rep[0].body, { accounts: [{ vendor: 'muse', email: 'mochi@example.com', current: true }] }, '核准帶回的帳號與自報同一信箱才回報')
  } finally { await st.close(); fs.rmSync(d, { recursive: true, force: true }) }
})

test('#1918 claim.mjs 自報 gemini：申請帶得出去，核准後照同一個帳號回報', async () => {
  const st = await startFakeRelay({ node: 'cloudg' })
  st.claimAccount = { vendor: 'gemini', email: 'me@example.com' }
  const d = tmp()
  try {
    install(d)
    const r = await runNode([path.join(d, 'claim.mjs'), '--name', '小雙', '--vendor', 'gemini', '--account', 'me@example.com'], cleanEnv({ ASN_CLOUD_HOME: d, ASN_RELAY_URL: st.url }))
    assert.equal(r.status, 0, r.stderr)
    assert.deepEqual(st.claimStarts, [{ kind: 'cloud', name: '小雙', account: { vendor: 'gemini', email: 'me@example.com' } }])
    assert.match(r.stdout, /^ACCOUNT_REPORTED vendor=gemini account=me@example\.com$/m)
  } finally { await st.close(); fs.rmSync(d, { recursive: true, force: true }) }
})

test('#3835 claim.mjs 核准沒帶帳號就不回報：有自報也不退回用自報做 acct_report／記 relay.env；relay.env 舊帳號值一併清掉', async () => {
  const st = await startFakeRelay({ node: 'cloudn' })
  const d = tmp()
  try {
    install(d)
    fs.writeFileSync(path.join(d, 'relay.env'), "ASN_CLOUD_VENDOR='claude'\nASN_CLOUD_ACCOUNT='old@example.com'\n")
    const env = cleanEnv({ ASN_CLOUD_HOME: d, ASN_RELAY_URL: st.url })
    const r = await runNode([path.join(d, 'claim.mjs'), '--name', '麻糬', '--vendor', 'muse', '--account', 'mochi@example.com'], env)
    assert.equal(r.status, 0, r.stderr)
    assert.match(r.stdout, /^JOINED id=cloudn /m)
    assert.match(r.stdout, /核准沒有帶帳號，不照自報身分回報/)
    assert.doesNotMatch(r.stdout, /ACCOUNT_REPORTED/)
    assert.equal(st.reqs.filter(q => q.action === 'acct_report').length, 0, '核准沒帶帳號不回報')
    assert.doesNotMatch(fs.readFileSync(path.join(d, 'relay.env'), 'utf8'), /ASN_CLOUD_ACCOUNT|ASN_CLOUD_VENDOR/, '自報不記進 relay.env，舊帳號值也清掉')
    const rep = await runNode([path.join(d, 'claim.mjs'), '--report'], env)
    assert.equal(rep.status, 0, rep.stderr)
    assert.equal(st.reqs.filter(q => q.action === 'acct_report').length, 0, '清掉舊值後 --report 不拿舊帳號亂報')
  } finally { await st.close(); fs.rmSync(d, { recursive: true, force: true }) }
})

test('#3835 claim.mjs 接著等：已有未過期申請時自報不一致／紀錄無自報要明講警告，不默默丟', async () => {
  const st = await startFakeRelay({ node: 'cloudw' })
  const d = tmp(), d2 = tmp()
  try {
    install(d); install(d2)
    const env = cleanEnv({ ASN_CLOUD_HOME: d, ASN_RELAY_URL: st.url })
    const first = await runNode([path.join(d, 'claim.mjs'), '--name', '麻糬', '--vendor', 'muse', '--account', 'mochi@example.com', '--no-wait'], env)
    assert.equal(first.status, 6, first.stderr)
    const again = await runNode([path.join(d, 'claim.mjs'), '--vendor', 'muse', '--account', 'other@example.com', '--no-wait'], env)
    assert.equal(again.status, 6, again.stderr)
    assert.match(again.stderr, /警告：已有未過期的申請（自報 muse mochi@example\.com）.*不會套用/)
    assert.equal(st.claimStarts.length, 1, '接著等沿用原申請，不換設備碼')
    const env2 = cleanEnv({ ASN_CLOUD_HOME: d2, ASN_RELAY_URL: st.url })
    const bare = await runNode([path.join(d2, 'claim.mjs'), '--name', '麻糬', '--no-wait'], env2)
    assert.equal(bare.status, 6, bare.stderr)
    const late = await runNode([path.join(d2, 'claim.mjs'), '--vendor', 'muse', '--account', 'mochi@example.com', '--no-wait'], env2)
    assert.equal(late.status, 6, late.stderr)
    assert.match(late.stderr, /警告：已有未過期的申請（沒有自報身分）.*不會套用/)
    assert.equal(st.claimStarts.length, 2, '無自報的舊申請也不默默換掉')
  } finally { await st.close(); fs.rmSync(d, { recursive: true, force: true }); fs.rmSync(d2, { recursive: true, force: true }) }
})

test('#3534 claim.mjs --channels：配對好的代理回報頻道清單（用自己的金鑰）；格式不對不送；被帶入的頻道不回報', async () => {
  const st = await startFakeRelay({ node: 'cloudz' })
  const d = tmp()
  try {
    install(d)
    const env = cleanEnv({ ASN_CLOUD_HOME: d, ASN_RELAY_URL: st.url })
    const file = path.join(d, 'channels.json')
    fs.writeFileSync(file, JSON.stringify([{ key: 'main', name: ' Claude ', self: false }, { key: 'asn-dev', name: 'asn開發', self: true }]))
    const none = await runNode([path.join(d, 'claim.mjs'), '--channels', file], env)
    assert.equal(none.status, 2, '還沒加入不能回報')
    assert.equal(st.channelReports.length, 0)
    fs.writeFileSync(path.join(d, 'relay.key'), FAKE_KEY)
    const r = await runNode([path.join(d, 'claim.mjs'), '--channels', file], env)
    assert.equal(r.status, 0, r.stderr)
    assert.match(r.stdout, /^CHANNELS_REPORTED count=2$/m)
    assert.deepEqual(st.channelReports, [{ channels: [{ key: 'main', name: 'Claude', self: false }, { key: 'asn-dev', name: 'asn開發', self: true }] }])
    assert.equal(st.reqs.find(q => q.action === 'cloud_channels_report').key, FAKE_KEY)
    for (const bad of [{ key: 'a' }, [{ key: 'a b', name: 'x' }], [{ key: 'a', name: 'x', self: true }, { key: 'b', name: 'y', self: true }]]) {
      fs.writeFileSync(file, JSON.stringify(bad))
      assert.equal((await runNode([path.join(d, 'claim.mjs'), '--channels', file], env)).status, 2, JSON.stringify(bad))
    }
    assert.equal(st.channelReports.length, 1)
    fs.appendFileSync(path.join(d, 'relay.env'), "ASN_CLOUD_JOINED='1'\n")
    fs.writeFileSync(file, '[]')
    assert.equal((await runNode([path.join(d, 'claim.mjs'), '--channels', file], env)).status, 2, '被帶入的頻道不回報')
    assert.equal(st.channelReports.length, 1)
  } finally { await st.close(); fs.rmSync(d, { recursive: true, force: true }) }
})

test('#3534 claim.mjs --join：用加入碼一次拿到金鑰（只存 relay.key、600、不進輸出），名字寫進 relay.env；碼只能用一次；已有金鑰不覆蓋', async () => {
  const st = await startFakeRelay({ node: 'cloudj' })
  const d = tmp()
  try {
    install(d)
    fs.writeFileSync(path.join(d, 'relay.env'), "ASN_CLOUD_VENDOR='claude'\nASN_CLOUD_ACCOUNT='old@example.com'\n")
    const env = cleanEnv({ ASN_CLOUD_HOME: d, ASN_RELAY_URL: st.url })
    const bad = await runNode([path.join(d, 'claim.mjs'), '--join', JOIN_CODE], env)
    assert.equal(bad.status, 2, '沒給名字')
    const r = await runNode([path.join(d, 'claim.mjs'), '--join', JOIN_CODE, '--name', "小明's"], env)
    assert.equal(r.status, 0, r.stderr)
    assert.match(r.stdout, /^JOINED id=cloudj-ch owner=良糕$/m)
    assert.match(r.stdout, /^還沒完成：接著照第 4 節/m, '#3751 加入碼路 JOINED 後也講下一步')
    assert.deepEqual(st.claimPolls, [{ device_code: JOIN_CODE }])
    assert.equal(st.claimStarts.length, 0, '帶入不另外申請設備碼')
    assert.equal(st.reqs.filter(q => q.action === 'acct_report').length, 0, '帶入的頻道不回報帳號')
    const out = r.stdout + r.stderr
    assert.ok(!out.includes(ISSUED_KEY) && !out.includes(JOIN_CODE), '金鑰與加入碼不進輸出')
    const keyFile = path.join(d, 'relay.key')
    assert.equal(fs.readFileSync(keyFile, 'utf8'), ISSUED_KEY)
    assert.equal((fs.statSync(keyFile).mode & 0o777), 0o600)
    const envFile = fs.readFileSync(path.join(d, 'relay.env'), 'utf8')
    assert.match(envFile, /^ASN_RELAY_ID='cloudj-ch'$/m)
    assert.match(envFile, /^ASN_CLOUD_NAMES='小明'\\''s'$/m)
    assert.match(envFile, /^ASN_CLOUD_JOINED='1'$/m)
    assert.doesNotMatch(envFile, /ASN_CLOUD_ACCOUNT|ASN_CLOUD_VENDOR/, '加入碼核准沒帶帳號，舊帳號值清掉')
    assert.doesNotMatch(envFile, /ASN_CLOUD_ENGINE/, '說明沒帶廠牌就不猜')
    assert.ok(!envFile.includes(JOIN_CODE) && !envFile.includes(ISSUED_KEY), 'relay.env 不放加入碼與金鑰')
    const again = await runNode([path.join(d, 'claim.mjs'), '--join', JOIN_CODE, '--name', '小明'], env)
    assert.equal(again.status, 3, '已有金鑰就不覆蓋')
    const d2 = tmp()
    try {
      install(d2)
      const used = await runNode([path.join(d2, 'claim.mjs'), '--join', JOIN_CODE, '--name', '小明'], cleanEnv({ ASN_CLOUD_HOME: d2, ASN_RELAY_URL: st.url }))
      assert.equal(used.status, 4, '加入碼只能用一次')
      const wrong = await runNode([path.join(d2, 'claim.mjs'), '--join', 'not-the-right-code', '--name', '小明'], cleanEnv({ ASN_CLOUD_HOME: d2, ASN_RELAY_URL: st.url }))
      assert.notEqual(wrong.status, 0)
      assert.ok(!fs.existsSync(path.join(d2, 'relay.key')))
    } finally { fs.rmSync(d2, { recursive: true, force: true }) }
  } finally { await st.close(); fs.rmSync(d, { recursive: true, force: true }) }
})

test('#4528 存的舊預設後台網址遷移到 relay.myasn.app：lib／claim／poll 只遷舊預設值，自訂不動，claim 寫回 relay.env 失敗不靜默', async () => {
  const legacy = 'https://etccgmkrosbzpltudlgt.supabase.co/functions/v1/relay'
  const st = await startFakeRelay({ node: 'cloudm' })
  const d = tmp()
  try {
    install(d)
    fs.writeFileSync(path.join(d, 'probe.mjs'), "import { cfg, migrateRelayUrl, need } from './lib.mjs'\nneed()\nconsole.log(JSON.stringify({ baseUrl: cfg.baseUrl, migrated: cfg.legacyRelayUrlMigrated, customs: ['https://other.supabase.co/functions/v1/relay', 'https://relay.myasn.app/v1/relay', 'http://127.0.0.1:5555/relay', 'HTTPS://ETCCGMKROSBZPLTUDLGT.SUPABASE.CO/functions/v1/relay?x=1', 'https://etccgmkrosbzpltudlgt.supabase.co:443/functions/v1/relay#top', 'https://user@etccgmkrosbzpltudlgt.supabase.co/functions/v1/relay'].map(migrateRelayUrl) }))\n")
    const probe = await runNode([path.join(d, 'probe.mjs')], cleanEnv({ ASN_CLOUD_HOME: d, ASN_RELAY_URL: legacy + '/', ASN_RELAY_ID: 'cloudm', ASN_RELAY_KEY: FAKE_KEY }))
    assert.equal(probe.status, 0, probe.stderr)
    assert.deepEqual(JSON.parse(probe.stdout), { baseUrl: 'https://relay.myasn.app', migrated: true, customs: ['https://other.supabase.co/functions/v1/relay', 'https://relay.myasn.app/v1/relay', 'http://127.0.0.1:5555/relay', 'https://relay.myasn.app', 'https://relay.myasn.app', 'https://user@etccgmkrosbzpltudlgt.supabase.co/functions/v1/relay'] })
    assert.match(probe.stderr, /舊預設值.*改用 https:\/\/relay\.myasn\.app/)
    fs.writeFileSync(path.join(d, 'relay.key'), FAKE_KEY)
    fs.writeFileSync(path.join(d, 'relay.env'), `ASN_RELAY_URL='HTTPS://ETCCGMKROSBZPLTUDLGT.SUPABASE.CO/functions/v1/relay?x=1'\nASN_CLOUD_NAMES='小明'\n`)
    const file = path.join(d, 'channels.json')
    fs.writeFileSync(file, '[]')
    const r = await runNode([path.join(d, 'claim.mjs'), '--channels', file], cleanEnv({ ASN_CLOUD_HOME: d, ASN_RELAY_URL: st.url }))
    assert.equal(r.status, 0, r.stderr)
    assert.match(r.stderr, /relay\.env 存的是舊預設後台網址.*已改寫成 https:\/\/relay\.myasn\.app/)
    const envFile = fs.readFileSync(path.join(d, 'relay.env'), 'utf8')
    assert.match(envFile, /^ASN_RELAY_URL='https:\/\/relay\.myasn\.app'$/m)
    assert.match(envFile, /^ASN_CLOUD_NAMES='小明'$/m, '改寫只動網址那一行')
    assert.equal(st.channelReports.length, 1, '環境變數的自訂網址照用，沒有被遷移蓋掉')
    fs.writeFileSync(path.join(d, 'relay.env'), `ASN_RELAY_URL='${legacy}/'\n`)
    for (const n of fs.readdirSync(d)) fs.chmodSync(path.join(d, n), 0o644)
    fs.chmodSync(d, 0o555)
    try {
      const asNobody = process.getuid?.() === 0 ? { uid: 65534, gid: 65534 } : {}
      const bad = spawnSync(process.execPath, [path.join(d, 'claim.mjs'), '--channels', file], { env: cleanEnv({ ASN_CLOUD_HOME: d, ASN_RELAY_URL: st.url }), encoding: 'utf8', ...asNobody })
      assert.notEqual(bad.status, 0, 'relay.env 寫不進去不能靜默成功')
      assert.match(bad.stderr, /申請失敗/)
      assert.equal(st.channelReports.length, 1, '寫回失敗就停，不先送出')
    } finally { fs.chmodSync(d, 0o700) }
    fs.writeFileSync(path.join(d, 'poll.py'), pollSource() + '\n')
    fs.writeFileSync(path.join(d, 'probe.py'), 'import poll\nprint(poll.BASE)\n')
    const py = await runPython([path.join(d, 'probe.py')], cleanEnv({ ASN_CLOUD_HOME: d, ASN_RELAY_URL: ' HTTPS://ETCCGMKROSBZPLTUDLGT.SUPABASE.CO/functions/v1/relay/?x=1 ', ASN_RELAY_ID: 'cloudm' }))
    assert.equal(py.status, 0, py.stderr)
    assert.equal(py.stdout.trim(), 'https://relay.myasn.app')
    assert.match(py.stderr, /舊預設值.*改用 https:\/\/relay\.myasn\.app/)
    const pyCustom = await runPython([path.join(d, 'probe.py')], cleanEnv({ ASN_CLOUD_HOME: d, ASN_RELAY_URL: st.url, ASN_RELAY_ID: 'cloudm' }))
    assert.equal(pyCustom.stdout.trim(), st.url, 'poll.py 自訂網址不動')
    assert.equal(pyCustom.stderr, '')
    const wired = pollSource().replace(/raise RuntimeError\("wire relay_key\(\)[^"]*"\)/, `return '${FAKE_KEY}'`)
    assert.notEqual(wired, pollSource(), '範本的 relay_key() 接點不見了')
    fs.writeFileSync(path.join(d, 'poll.py'), wired + '\n')
    fs.writeFileSync(path.join(d, 'probe.py'), 'import poll\nprint(poll.api("whoami")[0])\n')
    const before = st.reqs.length
    const pyApi = await runPython([path.join(d, 'probe.py')], cleanEnv({ ASN_CLOUD_HOME: d, ASN_RELAY_URL: st.url, ASN_RELAY_ID: 'cloudm' }))
    assert.equal(pyApi.status, 0, pyApi.stderr)
    assert.ok(st.reqs.length > before, 'poll.py api() 要真的打到假後端')
    assert.equal(st.reqs.at(-1).ua, 'asn-client/1', 'poll.py 每個請求自帶 User-Agent，新網域的 Cloudflare 才不擋')
  } finally { await st.close(); fs.rmSync(d, { recursive: true, force: true }) }
})

test('#3521 claim.mjs 讀官網公開設定的寫法要對得上原始檔 shared/backend-config.mjs（官網部署時照抄成 link/config.mjs）', () => {
  const src = blocks()['claim.mjs']
  const m = /\/export const RELAY_URL = "\((.*)\)"\//.exec(src)
  assert.ok(m, 'claim.mjs 裡找不到讀 RELAY_URL 的規則')
  const re = new RegExp('export const RELAY_URL = "(' + m[1].replace(/\\\//g, '/') + ')"')
  const config = fs.readFileSync(path.join(here, '../../../shared/backend-config.mjs'), 'utf8')
  assert.ok(re.test(config), '官網的 config.mjs 改了寫法，claim.mjs 會讀不到後端網址')
  assert.match(doc, /設備碼/)
  assert.doesNotMatch(doc.slice(doc.indexOf('### 1.1'), doc.indexOf('### 1.2')), /短碼|配對碼|驗證碼/)
})

test('claim.mjs：廠牌存成名單上的圖示；人自己設過的不改，不認得的不寫', async () => {
  const cases = [
    { claimAccount: { vendor: 'codex', email: 'me@example.com' }, args: ['--name', '小真', '--vendor', 'claude', '--account', 'me@example.com'], want: 'codex' },
    { claimAccount: null, args: ['--name', '小真', '--vendor', 'claude', '--account', 'me@example.com'], want: 'claude' },
    { claimAccount: null, args: ['--name', '小真'], want: null },
    { args: ['--join', JOIN_CODE, '--name', '小明', '--vendor', 'grok'], want: 'grok' },
    { args: ['--join', JOIN_CODE, '--name', '小明', '--vendor', 'other'], want: null },
    { args: ['--join', JOIN_CODE, '--name', '小明', '--vendor', 'grok'], before: "ASN_CLOUD_ENGINE='pi'\n", want: 'pi' },
  ]
  for (const c of cases) {
    const st = await startFakeRelay({ node: 'cloude' })
    if (c.claimAccount) st.claimAccount = c.claimAccount
    const d = tmp()
    try {
      install(d)
      if (c.before) fs.writeFileSync(path.join(d, 'relay.env'), c.before)
      const r = await runNode([path.join(d, 'claim.mjs'), ...c.args], cleanEnv({ ASN_CLOUD_HOME: d, ASN_RELAY_URL: st.url }))
      assert.equal(r.status, 0, r.stdout + r.stderr)
      const got = /^ASN_CLOUD_ENGINE='(.*)'$/m.exec(fs.readFileSync(path.join(d, 'relay.env'), 'utf8'))?.[1] ?? null
      assert.equal(got, c.want, c.args.join(' '))
    } finally { await st.close(); fs.rmSync(d, { recursive: true, force: true }) }
  }
})

test('名單的廠牌：先看 ASN_CLOUD_ENGINE，沒有就用配對帳號的廠牌，Node 與 Python 一樣', async () => {
  const d = tmp()
  try {
    install(d)
    fs.writeFileSync(path.join(d, 'poll.py'), pollSource())
    const base = { ASN_CLOUD_HOME: d, ASN_RELAY_URL: 'http://127.0.0.1:1', ASN_RELAY_ID: 'cloude', ASN_CLOUD_NAMES: '小真' }
    for (const [extra, want] of [[{}, 'agent'], [{ ASN_CLOUD_VENDOR: 'claude' }, 'claude'], [{ ASN_CLOUD_VENDOR: 'claude', ASN_CLOUD_ENGINE: 'pi' }, 'pi']]) {
      const env = cleanEnv({ ...base, ...extra })
      const node = await runNode(['--input-type=module', '-e', `import { cfg } from ${JSON.stringify(path.join(d, 'lib.mjs'))}; process.stdout.write(cfg.engine)`], env)
      assert.equal(node.stdout, want, node.stderr)
      const py = await runPython(['-c', `import sys; sys.path.insert(0, ${JSON.stringify(d)}); import poll; sys.stdout.write(poll.ENGINE)`], env)
      assert.equal(py.stdout, want, py.stderr)
    }
  } finally { fs.rmSync(d, { recursive: true, force: true }) }
})

test('#6401 已加入但沒綁帳號：--report 帶廠牌與信箱就補上並記住，之後照記下的報；格式不對、還沒加入、後台沒收下都不記', async () => {
  const st = await startFakeRelay({ node: 'cloudr' })
  const d = tmp()
  try {
    install(d)
    const env = cleanEnv({ ASN_CLOUD_HOME: d, ASN_RELAY_URL: st.url })
    const report = (...args) => runNode([path.join(d, 'claim.mjs'), '--report', ...args], env)
    const relayEnv = () => fs.readFileSync(path.join(d, 'relay.env'), 'utf8')
    const reports = () => st.reqs.filter(q => q.action === 'acct_report')
    const early = await report('--vendor', 'claude', '--account', 'me@example.com')
    assert.equal(early.status, 2, '還沒加入')
    assert.equal((await runNode([path.join(d, 'claim.mjs'), '--name', '小真'], env)).status, 0)
    for (const args of [['--vendor', 'claude'], ['--account', 'me@example.com'], ['--vendor', 'minimax', '--account', 'me@example.com'], ['--vendor', 'claude', '--account', 'me']]) {
      const bad = await report(...args)
      assert.equal(bad.status, 2, JSON.stringify(args))
      assert.match(bad.stderr, /自報身分不對/)
    }
    assert.equal(reports().length, 0)
    st.acctReportStatus = 500
    assert.equal((await report('--vendor', 'claude', '--account', 'me@example.com')).status, 1)
    assert.doesNotMatch(relayEnv(), /ASN_CLOUD_ACCOUNT/, '後台沒收下就不記')
    st.acctReportStatus = 200
    const ok = await report('--vendor', 'Claude', '--account', 'Me@Example.com')
    assert.equal(ok.status, 0, ok.stderr)
    assert.match(ok.stdout, /^ACCOUNT_REPORTED vendor=claude account=me@example\.com$/m)
    assert.match(relayEnv(), /^ASN_CLOUD_ACCOUNT='me@example\.com'$/m)
    assert.equal((await report()).status, 0)
    assert.deepEqual(reports().at(-1).body, { accounts: [{ vendor: 'claude', email: 'me@example.com', current: true }] })
    assert.equal(reports().at(-1).key, ISSUED_KEY)
    const before = reports().length
    const other = await report('--vendor', 'claude', '--account', 'else@example.com')
    assert.equal(other.status, 3)
    assert.match(other.stderr, /已經綁在 claude me@example\.com/)
    assert.equal(reports().length, before, '已經綁了別的帳號就不送')
    assert.match(relayEnv(), /^ASN_CLOUD_ACCOUNT='me@example\.com'$/m)
    assert.equal((await report('--vendor', 'claude', '--account', 'me@example.com')).status, 0, '同一個帳號再報一次照常')
  } finally { await st.close(); fs.rmSync(d, { recursive: true, force: true }) }
})

test('#6401 被帶入的頻道不能自己補帳號', async () => {
  const st = await startFakeRelay({ node: 'cloudj' })
  const d = tmp()
  try {
    install(d)
    const env = cleanEnv({ ASN_CLOUD_HOME: d, ASN_RELAY_URL: st.url })
    assert.equal((await runNode([path.join(d, 'claim.mjs'), '--join', JOIN_CODE, '--name', '小真'], env)).status, 0)
    const r = await runNode([path.join(d, 'claim.mjs'), '--report', '--vendor', 'claude', '--account', 'me@example.com'], env)
    assert.equal(r.status, 2)
    assert.match(r.stderr, /被帶入的夥伴，不用回報帳號/)
    assert.equal(st.reqs.filter(q => q.action === 'acct_report').length, 0)
  } finally { await st.close(); fs.rmSync(d, { recursive: true, force: true }) }
})
