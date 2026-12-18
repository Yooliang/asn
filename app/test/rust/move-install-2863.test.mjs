import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { tmpDir } from '../helpers/tmp-dir.mjs'

const SCRIPT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../site_official/public/move-install.sh')
const skip = process.platform !== 'linux' && '只在 Linux 跑（腳本只給 Linux 主機）'

const write = (file, text, mode = 0o644) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text, { mode }) }
const read = file => fs.readFileSync(file, 'utf8')

function world({ argv = 'run', restart = 'on-failure', active = true, oomd = false, oldSystemd = false, dropIn = '', unit = '[Service]\nKillMode=process\n' } = {}) {
  const root = tmpDir('asn-move-')
  const p = n => path.join(root, n)
  write(p('old/asn-bridge'), '#!/bin/sh\necho old\n', 0o755)
  for (const b of ['asn-bridge', 'asn-cli']) write(p(`new/${b}`), `#!/bin/sh\necho "${b} 新版 selfcheck"\n`, 0o755)
  write(p('home/.local/bin/asn-cli'), 'hand placed', 0o755)
  write(p('units/asn-bridge.service'), unit)
  if (dropIn) write(p('units/asn-bridge.service.d/10-own.conf'), dropIn)
  write(p('systemctl'), `#!/bin/sh
echo "$*" >> ${p('calls')}
case "$*" in
  *--property=OOMPolicy*) ${oldSystemd ? ':' : 'echo stop'} ;;
  *--property=FragmentPath*) echo /etc/systemd/system/asn-bridge.service ;;
  *--property=User*) id -un ;;
  *--property=ExecStart*) echo '{ path=${p('old/asn-bridge')} ; argv[]=${p('old/asn-bridge')} ${argv} ; ignore_errors=no ; pid=0 }' ;;
  *--property=Restart*) echo ${restart} ;;
  is-active*systemd-oomd*) exit ${oomd ? 0 : 3} ;;
  is-active*) exit ${active ? 0 : 3} ;;
  cat*) cat ${p('units/asn-bridge.service')} ${p('units/asn-bridge.service.d')}/*.conf 2>/dev/null ;;
esac
`, 0o755)
  const env = { ...process.env, ASN_MOVE_SYSTEMCTL: p('systemctl'), ASN_MOVE_UNIT_DIR: p('units'), ASN_MOVE_LIB_DIR: p('lib'), ASN_MOVE_HOME: p('home'), ASN_MOVE_SETTLE: '0', ASN_MOVE_TEST: '1' }
  const run = (...args) => spawnSync('sh', [SCRIPT, ...args], { env, encoding: 'utf8' })
  const dir = p('home/.local/lib/asn-bridge')
  const drop = p('units/asn-bridge.service.d/50-asn-self-update.conf')
  return { root, p, run, dir, drop }
}

test('搬一次：執行檔放到帳號的位置、覆寫檔帶啟動前後步驟與保留夥伴、重跑沒害處', { skip }, () => {
  const w = world({ argv: 'run --engine-only' })
  for (let i = 0; i < 2; i++) {
    const r = w.run('--from', w.p('new'))
    assert.equal(r.status, 0, r.stderr)
  }
  const guard = w.p('lib/guard.sh')
  assert.deepEqual(read(w.drop).split('\n').filter(l => l && !l.startsWith('#')), [
    '[Service]', 'ExecStart=', `ExecStart=${w.dir}/asn-bridge run --engine-only`,
    `ExecStartPre=-${guard} prestart ${w.dir}`, `ExecStopPost=-${guard} stopped ${w.dir}`, `ExecStopPost=-+${guard} restart ${w.dir} %n`,
    'KillMode=process', `ReadWritePaths=-${w.dir}`,
  ])
  assert.ok(read(guard).startsWith('#!/bin/sh'))
  assert.ok(read(path.join(w.dir, 'asn-bridge')).includes('新版'))
  assert.equal(fs.readlinkSync(w.p('home/.local/bin/asn-cli')), path.join(w.dir, 'asn-cli'))
  assert.equal(read(w.p('home/.local/bin/asn-cli.before-move')), 'hand placed')
  assert.ok(read(w.p('calls')).includes('daemon-reload'))
})

test('原本不會自動重啟的服務：覆寫檔補上', { skip }, () => {
  const w = world({ restart: 'no' })
  assert.equal(w.run('--from', w.p('new')).status, 0)
  assert.ok(read(w.drop).includes('\nRestart=on-failure\n'))
})

test('新的位置起不來：撤掉覆寫檔照原樣啟動，並說沒有完成', { skip }, () => {
  const w = world({ active: false })
  const r = w.run('--from', w.p('new'))
  assert.equal(r.status, 1)
  assert.match(r.stderr, /沒有完成：新的位置起不來/)
  assert.ok(!fs.existsSync(w.drop))
  assert.equal(read(w.p('home/.local/bin/asn-cli')), 'hand placed')
})

test('不能自己更新的舊執行檔：不搬', { skip }, () => {
  const w = world()
  const r = w.run('--from', w.p('old'))
  assert.equal(r.status, 1)
  assert.match(r.stderr, /找不到 asn-cli/)
  write(w.p('old/asn-cli'), '#!/bin/sh\n', 0o755)
  assert.match(w.run('--from', w.p('old')).stderr, /還不能自己更新/)
  assert.ok(!fs.existsSync(w.drop))
})

test('現在裝的那一版就能自己更新：不用指定來源、不上網', { skip }, () => {
  const w = world()
  for (const b of ['asn-bridge', 'asn-cli']) fs.copyFileSync(w.p(`new/${b}`), w.p(`old/${b}`))
  const r = w.run()
  assert.equal(r.status, 0, r.stderr)
  assert.ok(read(path.join(w.dir, 'asn-cli')).includes('新版'))
})

function guardWorld() {
  const root = tmpDir('asn-guard-')
  const guard = path.join(root, 'guard.sh')
  write(guard, spawnSync('sh', [SCRIPT, '--print-guard'], { encoding: 'utf8' }).stdout, 0o755)
  const dir = path.join(root, 'bin')
  for (const b of ['asn-bridge', 'asn-cli']) { write(path.join(dir, b), `new ${b}`, 0o755); write(path.join(dir, `${b}.prev`), `old ${b}`, 0o755) }
  write(path.join(dir, 'update-pending'), 'from=1.0.0\nto=2.0.0\ntries=0\n')
  const step = (name, env = {}) => assert.equal(spawnSync(guard, [name, dir], { env: { ...process.env, ...env } }).status, 0)
  const at = n => path.join(dir, n)
  return { step, at, guard, dir }
}

test('啟動前步驟：新版三次都沒確認，第四次啟動前換回兩個檔並留紀錄', { skip }, () => {
  const g = guardWorld()
  for (let i = 1; i <= 3; i++) {
    g.step('prestart')
    assert.equal(read(g.at('asn-bridge')), 'new asn-bridge')
    assert.match(read(g.at('update-pending')), new RegExp(`tries=${i}\\n`))
  }
  g.step('prestart')
  assert.equal(read(g.at('asn-bridge')), 'old asn-bridge')
  assert.equal(read(g.at('asn-cli')), 'old asn-cli')
  assert.ok(!fs.existsSync(g.at('update-pending')))
  assert.match(read(g.at('update-rolled-back')), /to=2\.0\.0/)
  assert.ok(fs.statSync(g.at('asn-bridge')).mode & 0o100, '換回的檔仍可執行')
})

test('停止後步驟：新版以不重啟的結束碼離開就立刻換回；其他情形不動', { skip }, () => {
  for (const status of ['2', '3']) {
    const g = guardWorld()
    g.step('stopped', { EXIT_STATUS: status })
    assert.equal(read(g.at('asn-bridge')), 'old asn-bridge')
    assert.ok(fs.existsSync(g.at('update-restart')))
  }
  for (const status of ['0', '1', '75', 'TERM']) {
    const g = guardWorld()
    g.step('stopped', { EXIT_STATUS: status })
    assert.equal(read(g.at('asn-bridge')), 'new asn-bridge', status)
  }
  const done = guardWorld()
  fs.rmSync(done.at('update-pending'))
  done.step('stopped', { EXIT_STATUS: '2' })
  done.step('prestart')
  assert.equal(read(done.at('asn-bridge')), 'new asn-bridge', '確認過的版本不動')
})

test('管理者那一步：只放一個空的記號檔不會啟動服務；要服務自己以 2 或 3 結束才會', { skip }, () => {
  const g = guardWorld()
  const marker = g.at('update-restart')
  // 用使用者層的指令對一個不存在的服務；記號檔有沒有被拿掉就是「有沒有走到啟動」
  const run = env => spawnSync(g.guard, ['restart', g.dir, 'asn-no-such-2863.service', '--user'], { env: { PATH: process.env.PATH, ...env }, encoding: 'utf8', timeout: 20000 })
  for (const env of [{}, { SERVICE_RESULT: 'success', EXIT_STATUS: 'TERM' }, { SERVICE_RESULT: 'success', EXIT_STATUS: '2' }, { SERVICE_RESULT: 'exit-code', EXIT_STATUS: '1' }]) {
    fs.writeFileSync(marker, '')
    assert.equal(run(env).status, 0)
    assert.ok(fs.existsSync(marker), `不該啟動：${JSON.stringify(env)}`)
  }
  fs.writeFileSync(marker, '')
  assert.equal(run({ SERVICE_RESULT: 'exit-code', EXIT_STATUS: '2' }).status, 0)
  assert.ok(!fs.existsSync(marker), '服務自己以 2 結束又有記號：走到啟動')
})

test('腳本的 ASN_MOVE_* 沒有 ASN_MOVE_TEST=1 就一律忽略', { skip }, () => {
  const w = world()
  const env = { ...process.env, ASN_MOVE_SYSTEMCTL: w.p('systemctl'), ASN_MOVE_UNIT_DIR: w.p('units'), ASN_MOVE_LIB_DIR: w.p('lib'), ASN_MOVE_HOME: w.p('home') }
  delete env.ASN_MOVE_TEST
  const r = spawnSync('sh', [SCRIPT, '--from', w.p('new')], { env, encoding: 'utf8' })
  assert.notEqual(r.status, 0)
  assert.ok(!fs.existsSync(w.p('lib')) && !fs.existsSync(w.dir), '沒有照測試路徑寫東西')
})

// #3175 換回上一版時複製失敗：不留半套、記號留著、原文留檔。用真的權限做出失敗（沒有讀取權限的上一版）
const root = process.getuid?.() === 0 && '用 root 跑時權限擋不住'

test('#3175 換回上一版複製失敗：兩個檔都不動、等確認記號留著、不留暫存檔、寫下原文', { skip: skip || root }, () => {
  for (const step of ['prestart', 'stopped']) {
    const g = guardWorld()
    fs.writeFileSync(g.at('update-pending'), 'from=1.0.0\nto=2.0.0\ntries=3\n')
    fs.chmodSync(g.at('asn-cli.prev'), 0o000)
    g.step(step, { EXIT_STATUS: '2' })
    assert.equal(read(g.at('asn-bridge')), 'new asn-bridge', `${step}：橋不能先換回去`)
    assert.equal(read(g.at('asn-cli')), 'new asn-cli', step)
    assert.ok(fs.existsSync(g.at('update-pending')), `${step}：記號要留著`)
    assert.ok(!fs.existsSync(g.at('update-rolled-back')) && !fs.existsSync(g.at('update-restart')), step)
    assert.deepEqual(fs.readdirSync(path.dirname(g.at('x'))).filter(f => f.endsWith('.back.tmp')), [], `${step}：暫存檔收乾淨`)
    assert.match(read(g.at('update-rollback-failed')), /^error=.*asn-cli\.prev/, step)
    // 排除原因後再來一次：換回成功，失敗記號清掉
    fs.chmodSync(g.at('asn-cli.prev'), 0o755)
    g.step(step, { EXIT_STATUS: '2' })
    assert.equal(read(g.at('asn-cli')), 'old asn-cli', step)
    assert.ok(!fs.existsSync(g.at('update-pending')) && !fs.existsSync(g.at('update-rollback-failed')), step)
  }
})

test('#3175 換回到一半改名失敗：已換的還原、不留半套與暫存檔、記號留著；排除後換回成功並清掉失敗記號', { skip }, () => {
  const g = guardWorld()
  fs.writeFileSync(g.at('update-pending'), 'from=1.0.0\nto=2.0.0\ntries=3\n')
  fs.mkdirSync(g.at('asn-cli.undo/x'), { recursive: true }) // 留底的位置被非空資料夾佔住，第二個檔必定失敗
  g.step('prestart')
  assert.equal(read(g.at('asn-bridge')), 'new asn-bridge', '第一個已換的要還原')
  assert.equal(read(g.at('asn-cli')), 'new asn-cli')
  assert.ok(fs.existsSync(g.at('update-pending')) && fs.existsSync(g.at('update-rollback-failed')))
  assert.deepEqual(fs.readdirSync(g.dir).filter(f => f.endsWith('.back.tmp') || f === 'asn-bridge.undo'), [])
  fs.rmSync(g.at('asn-cli.undo'), { recursive: true })
  g.step('prestart')
  assert.equal(read(g.at('asn-bridge')), 'old asn-bridge')
  assert.equal(read(g.at('asn-cli')), 'old asn-cli')
  assert.ok(!fs.existsSync(g.at('update-pending')) && !fs.existsSync(g.at('update-rollback-failed')))
  assert.deepEqual(fs.readdirSync(g.dir).filter(f => f.endsWith('.undo') || f.endsWith('.tmp')), [])
})

test('#5087 單元沒寫過 OOMPolicy 才補 40 號檔；本人寫過的不動；重跑不重複補；起不來撤回時一併撤掉', { skip }, () => {
  const bare = world()
  const oom = bare.p('units/asn-bridge.service.d/40-asn-oom.conf')
  const first = bare.run('--from', bare.p('new'))
  assert.equal(first.status, 0, first.stderr)
  assert.match(first.stdout, /已替 asn-bridge\.service 補上「記憶體用完時只停掉那個程序，不停整個服務」的設定/)
  assert.equal(read(oom), '[Service]\nOOMPolicy=continue\n')
  assert.doesNotMatch(bare.run('--from', bare.p('new')).stdout, /已替 asn-bridge\.service 補上/)
  const own = world({ unit: '[Service]\nOOMPolicy=stop\n' })
  const r = own.run('--from', own.p('new'))
  assert.equal(r.status, 0, r.stderr)
  assert.doesNotMatch(r.stdout, /已替 asn-bridge\.service 補上/)
  assert.equal(fs.existsSync(own.p('units/asn-bridge.service.d/40-asn-oom.conf')), false)
  const dead = world({ active: false })
  assert.notEqual(dead.run('--from', dead.p('new')).status, 0)
  assert.equal(fs.existsSync(dead.p('units/asn-bridge.service.d/40-asn-oom.conf')), false)
})

test('#5087 這台開著 systemd-oomd：搬位置講白話，沒開就不講', { skip }, () => {
  const on = world({ oomd: true })
  assert.match(on.run('--from', on.p('new')).stdout, /這台開著 systemd-oomd：記憶體吃緊時它會把整個服務群組一起停掉/)
  const off = world()
  assert.doesNotMatch(off.run('--from', off.p('new')).stdout, /systemd-oomd/)
})

test('#5087 systemd 太舊不認得 OOMPolicy：講白話、不寫 40 號檔；覆寫檔本人寫過的不補；註解掉的不算；寫不進 40 號檔講白話並照常搬', { skip }, () => {
  const old = world({ oldSystemd: true })
  const r = old.run('--from', old.p('new'))
  assert.equal(r.status, 0, r.stderr)
  assert.match(r.stdout, /這台的 systemd 版本太舊/)
  assert.doesNotMatch(r.stdout, /已替 asn-bridge\.service 補上/)
  assert.equal(fs.existsSync(old.p('units/asn-bridge.service.d/40-asn-oom.conf')), false)
  const own = world({ dropIn: '[Service]\nOOMPolicy=kill\n' })
  const o = own.run('--from', own.p('new'))
  assert.equal(o.status, 0, o.stderr)
  assert.doesNotMatch(o.stdout, /已替 asn-bridge\.service 補上/)
  const commented = world({ unit: '[Service]\nKillMode=process\n#OOMPolicy=stop\n' })
  assert.match(commented.run('--from', commented.p('new')).stdout, /已替 asn-bridge\.service 補上/)
  if (process.getuid() !== 0) {
    const blocked = world()
    const dir = blocked.p('units/asn-bridge.service.d')
    write(blocked.drop, '')
    fs.chmodSync(dir, 0o555)
    const b = blocked.run('--from', blocked.p('new'))
    fs.chmodSync(dir, 0o755)
    assert.equal(b.status, 0, b.stderr)
    assert.match(b.stdout, /寫不進 \S+40-asn-oom\.conf/)
    assert.match(read(blocked.drop), /ExecStart=/)
  }
})
