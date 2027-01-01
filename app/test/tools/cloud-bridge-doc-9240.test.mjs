import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

const read = rel => fs.readFileSync(new URL(`../../../${rel}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const doc = read('site_official/public/skill/asn-bridge-cloud.md')
const lines = [...doc.matchAll(/```bash\n([\s\S]*?)```/g)].flatMap(m => m[1].split('\n')).map(l => l.replace(/\s+#.*$/, '').trim()).filter(Boolean)
const words = (line, program) => line.slice(line.indexOf(program)).replace(/"[^"]*"/g, '…').split(/\s+/)
const calls = program => lines.filter(l => new RegExp(`(^|nohup )${program} `).test(l)).map(l => words(l, program))
const CLI = { inbox: ['inbox_cmd'], send: ['send'], who: ['who'], room: ['room'], attach: ['attach_cmd'], report: ['report_cmd'] }

test('#9240 雲端代理試用說明：每個 asn-cli 指令和參數，程式裡都真的有', () => {
  const used = calls('asn-cli')
  assert.deepEqual([...new Set(used.map(w => w[1]))].sort(), Object.keys(CLI).sort())
  const catalog = read('app/src-tauri/src/cli/mod.rs').match(/SUBCOMMANDS[^=]*= \[(.*?)\];/)[1]
  for (const [, command, ...rest] of used) {
    assert.ok(catalog.includes(`"${command}"`), command)
    const src = CLI[command].map(f => read(`app/src-tauri/src/cli/${f}.rs`)).join('\n')
    for (const flag of rest.filter(w => w.startsWith('--'))) assert.ok(src.includes(`"${flag}"`) || src.includes(`"${flag.slice(2)}"`), `${command} ${flag}`)
  }
})

test('#9240 雲端代理試用說明：每個 asn-bridge 指令和參數，程式裡都真的有', () => {
  const src = read('app/src-tauri/src/headless.rs') + read('app/src-tauri/src/headless/login_args.rs')
  const used = calls('asn-bridge')
  assert.deepEqual([...new Set(used.map(w => w[1]))].sort(), ['login', 'run'])
  for (const flag of used.flat().filter(w => w.startsWith('--'))) assert.ok(src.includes(`"${flag}"`), flag)
  assert.ok(used.some(w => w.includes('--once')) && used.some(w => w[1] === 'run' && !w.includes('--once')), '一直開著和不能一直開著兩種都要教')
})

test('#9240 雲端代理試用說明：安裝只走官網那一支、要的變數都有設', () => {
  assert.ok(lines.includes('curl -fsSL https://www.myasn.app/install.sh | ASN_CLOUD=1 sh'))
  assert.match(read('site_official/public/install.sh'), /case "\$\{ASN_CLOUD:-\}" in\n\s*''\) ;;\n\s*1\) install_for_cloud/)
  assert.doesNotMatch(doc, /latest\.json|github\.com|\d+\.\d+\.\d+/, '不另寫下載步驟、不寫死版號')
  for (const name of ['ASN_HOME', 'ASN_INBOX_NAME', 'ASN_INBOX_ENGINE', 'ASN_CLI_UNATTENDED']) assert.ok(lines.some(l => l.startsWith(`export ${name}=`)), name)
  assert.ok(lines.includes('export ASN_CLI_UNATTENDED=1'))
})

test('#9240 雲端代理試用說明：寄信只教房間編號，一對一都說要不要回；正在用的代理不叫它換', () => {
  const sends = calls('asn-cli').filter(w => w[1] === 'send')
  assert.ok(sends.length >= 3)
  for (const w of sends) {
    assert.ok(w.includes('--room') && !w.includes('--to'), w.join(' '))
    assert.ok(w.includes('<群組編號>') || w.includes('--reply') || w.includes('--no-reply'), w.join(' '))
  }
  assert.match(doc.split('## 1.')[0], /正在用的代理，不要照這份換過去/)
})

test('#9240 雲端代理試用說明：叫代理看的那幾句，和程式真的印的一樣', () => {
  const texts = JSON.parse(read('shared/i18n/zh-Hant.json'))
  const send = read('app/src-tauri/src/cli/send.rs'), mail = read('app/src-tauri/src/bridge/mail.rs')
  for (const [said, source] of [
    ['sent id=', send], ['posted room=', send], ['本人，帳號簽章已驗證', mail], ['trust=owner', mail],
    ['這個帳號目前還不能用房間編號寄信', texts['room.open_not_yet']], ['核准的人把這台掛在', texts['headless.cloud_account']],
  ]) assert.ok(doc.includes(said) && source.includes(said), said)
  const vendors = read('app/src-tauri/src/cli/report_cmd.rs').match(/const VENDORS[^=]*= \[(.*?)\]/)[1].match(/"\w+"/g).map(v => `\`${v.slice(1, -1)}\``)
  assert.ok(doc.includes(`廠牌只收 ${vendors.join('、')}`))
})

test('#9240 雲端代理試用說明：登入都帶 --cloud；停程式用記下的編號，不用名字', () => {
  const logins = calls('asn-bridge').filter(w => w[1] === 'login')
  assert.ok(logins.length && logins.every(w => w.includes('--cloud')))
  assert.match(doc, /叫你「執行 `asn-bridge login`」，\*\*都改跑上面這一行\*\*/)
  assert.ok(lines.includes('echo $! > "$HOME/asn-bridge-run.pid"'))
  assert.doesNotMatch(doc, /pkill|killall/)
})
