// #1258 ① 發版前守門：驗 pins 的 Linux 自建包（雜湊、大小、建置來源證明、成員）。
// 用真的 tar／xz 格式（測試裡自己打小包），gh 驗證用注入的假函式，不連網。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import {
  EXPECTED_MEMBERS, planFromPins, parseTar, memberProblems, bytesProblems, verifyLinuxPins, attestationArgs,
} from '../../../release/wezterm_linux_pins.mjs'
import { main, realIo, GH_ATTEST_TIMEOUT_MS } from '../../../release/verify_wezterm_linux_pins.mjs'
import { sha256 } from '../../../release/github_release.mjs'

/** 打一個 ustar tar（未壓縮）。members: [{name, type='0', data='', link=''}] */
function makeTar(members) {
  const blocks = []
  for (const m of members) {
    const data = Buffer.from(m.data ?? '')
    const h = Buffer.alloc(512)
    h.write(m.name, 0, 'utf8')
    h.write('0000755\0', 100); h.write('0000000\0', 108); h.write('0000000\0', 116)
    h.write(data.length.toString(8).padStart(11, '0') + '\0', 124)
    h.write('00000000000\0', 136)
    h.write('        ', 148)
    h[156] = (m.type ?? '0').charCodeAt(0)
    if (m.link) h.write(m.link, 157)
    h.write('ustar\0' + '00', 257)
    let sum = 0; for (const b of h) sum += b
    h.write(sum.toString(8).padStart(6, '0') + '\0 ', 148)
    blocks.push(h, data, Buffer.alloc((512 - (data.length % 512)) % 512))
  }
  blocks.push(Buffer.alloc(1024))
  return Buffer.concat(blocks)
}
const good = () => EXPECTED_MEMBERS.map(name => ({ name, data: `內容 ${name}` }))
const xz = tar => {
  const r = spawnSync('xz', ['-zc'], { input: tar, maxBuffer: 64 * 1024 * 1024 })
  assert.equal(r.status, 0, '測試環境要有 xz 指令')
  return r.stdout
}

const TAG = 'wezterm-20240203-110809-5046fc22-asn.3'
const pinsFor = (files, extra = {}) => {
  const linux = {}
  for (const [key, tarball, buf] of files) linux[key] = { tarball, sha256: sha256(buf), size: buf.length }
  return {
    version: '20240203-110809-5046fc22',
    windows_bundle: { repo: 'Yooliang/asn', tag: TAG, signer_workflow: 'Yooliang/asn/.github/workflows/wezterm-build.yml' },
    linux, ...extra,
  }
}
const asnName = d => `wezterm-20240203-110809-5046fc22-asn.3.${d}.tar.xz`
const okAttest = async () => ({ ok: true })

/** 用記憶體裡的檔跑 verifyLinuxPins */
async function run(pins, files, { attest = okAttest } = {}) {
  const plan = planFromPins(pins)
  assert.equal(plan.mode, 'self-built', plan.problems.join(';'))
  const byName = new Map(files.map(([, n, b]) => [n, b]))
  return verifyLinuxPins(plan, {
    getFile: async e => byName.get(e.tarball),
    fileOnDisk: e => e.tarball,
    attest,
    tarMembers: async buf => parseTar(buf),   // 這裡的「buf」直接是 tar（不壓縮），壓縮那段由 realIo 測試覆蓋
  })
}
const one = (tar) => [['ubuntu-22.04', asnName('Ubuntu22.04'), tar]]

test('#1258 全部正確：四個一般檔、雜湊大小對、證明過 → 通過', async () => {
  const f = one(makeTar(good()))
  const r = await run(pinsFor(f), f)
  assert.equal(r.ok, true)
  assert.deepEqual(r.results[0].problems, [])
})

test('#1258 雜湊差一位 → 紅，並點名是雜湊', async () => {
  const f = one(makeTar(good()))
  const pins = pinsFor(f)
  const h = pins.linux['ubuntu-22.04'].sha256
  pins.linux['ubuntu-22.04'].sha256 = h.slice(0, -1) + (h.endsWith('0') ? '1' : '0')
  const r = await run(pins, f)
  assert.equal(r.ok, false)
  assert.match(r.results[0].problems.join('\n'), /雜湊不符/)
})

test('#1258 大小不符 → 紅，並點名是大小', async () => {
  const f = one(makeTar(good()))
  const pins = pinsFor(f)
  pins.linux['ubuntu-22.04'].size += 1
  const r = await run(pins, f)
  assert.equal(r.ok, false)
  assert.match(r.results[0].problems.join('\n'), /大小不符/)
})

test('#1258 成員多一個 → 紅', async () => {
  const f = one(makeTar([...good(), { name: 'extra', data: 'x' }]))
  const r = await run(pinsFor(f), f)
  assert.equal(r.ok, false)
  assert.match(r.results[0].problems.join('\n'), /多出不該有的成員「extra」/)
})

test('#1258 成員少一個 → 紅', async () => {
  const f = one(makeTar(good().filter(m => m.name !== 'SOURCE.txt')))
  const r = await run(pinsFor(f), f)
  assert.equal(r.ok, false)
  assert.match(r.results[0].problems.join('\n'), /缺少成員「SOURCE.txt」/)
})

test('#1258 成員是符號連結（名字對、型別不對）→ 紅', async () => {
  const m = good().map(x => x.name === 'wezterm-mux-server' ? { name: x.name, type: '2', link: '/bin/sh' } : x)
  const f = one(makeTar(m))
  const r = await run(pinsFor(f), f)
  assert.equal(r.ok, false)
  assert.match(r.results[0].problems.join('\n'), /「wezterm-mux-server」不是一般檔（符號連結）/)
})

test('#1258 成員有目錄穿越／絕對路徑／重複 → 紅', () => {
  assert.match(memberProblems(parseTar(makeTar([...good(), { name: '../evil' }])).entries).join('\n'), /跑出解壓資料夾/)
  assert.match(memberProblems(parseTar(makeTar([...good(), { name: '/etc/passwd' }])).entries).join('\n'), /跑出解壓資料夾/)
  assert.match(memberProblems(parseTar(makeTar([...good(), { name: 'wezterm' }])).entries).join('\n'), /重複出現 2 次/)
  assert.match(memberProblems(parseTar(makeTar([...good(), { name: 'usr', type: '5' }])).entries).join('\n'), /資料夾/)
})

test('#1258 建置來源證明驗不過（注入假函式）→ 紅，且訊息帶 gh 的原因', async () => {
  const f = one(makeTar(good()))
  const r = await run(pinsFor(f), f, { attest: async () => ({ ok: false, detail: 'no attestations found' }) })
  assert.equal(r.ok, false)
  assert.match(r.results[0].problems.join('\n'), /建置來源證明：no attestations found/)
})

test('#1258 證明用的規則與 Windows 一致：同 repo、同 workflow、source-ref 是 main', () => {
  const f = one(makeTar(good()))
  const plan = planFromPins(pinsFor(f))
  assert.deepEqual(attestationArgs('x.tar.xz', plan), [
    'attestation', 'verify', 'x.tar.xz', '--repo', 'Yooliang/asn',
    '--signer-workflow', 'Yooliang/asn/.github/workflows/wezterm-build.yml', '--source-ref', 'refs/heads/main',
  ])
})

test('#1258 多包時每一包都驗，只壞一包整體就紅並指出是哪一包', async () => {
  const a = makeTar(good()), b = makeTar([...good(), { name: 'extra' }])
  const f = [['ubuntu-22.04', asnName('Ubuntu22.04'), a], ['debian-12', asnName('Debian12'), b]]
  const r = await run(pinsFor(f), f)
  assert.equal(r.ok, false)
  assert.deepEqual(r.results.map(x => x.problems.length > 0), [false, true])
  assert.equal(r.results[1].key, 'debian-12')
})

test('#1258 空清單 → 失敗，不能當通過', async () => {
  const pins = pinsFor([])
  assert.equal(planFromPins(pins).mode, 'empty')
  assert.equal(planFromPins({ ...pins, linux: undefined }).mode, 'empty')
  const errs = []
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pinsguard-'))
  const p = path.join(tmp, 'pins.json'); fs.writeFileSync(p, JSON.stringify(pins))
  const code = await main(['--pins', p], { log: () => {}, errLog: m => errs.push(m) })
  assert.equal(code, 1)
  assert.match(errs.join('\n'), /空清單/)
  fs.rmSync(tmp, { recursive: true, force: true })
})

test('#1258 pins 欄位不合、混用上游與自建、與 windows_bundle 對不上 → invalid', () => {
  const f = one(makeTar(good()))
  const base = pinsFor(f)
  assert.equal(planFromPins({ ...base, linux: { a: { tarball: 'x', sha256: 'zz', size: 1 } } }).mode, 'invalid')
  const mixed = pinsFor([...f, ['debian-12', 'wezterm-20240203-110809-5046fc22.Debian12.tar.xz', Buffer.from('u')]])
  assert.equal(planFromPins(mixed).mode, 'invalid')
  assert.equal(planFromPins(pinsFor(f, { linux_bundle: { repo: 'Yooliang/asn', tag: 'wezterm-20240203-110809-5046fc22-asn.2', signer_workflow: base.windows_bundle.signer_workflow } })).mode, 'invalid')
  assert.equal(planFromPins(pinsFor(f, { linux_bundle: { repo: 'evil/asn', tag: TAG, signer_workflow: base.windows_bundle.signer_workflow } })).mode, 'invalid')
  assert.equal(planFromPins({ ...base, windows_bundle: undefined }).mode, 'invalid')
})

test('#1258 pins 還是上游版：明確印出略過並以 0 結束；加 --expect-self-built 就失敗', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pinsguard-'))
  const p = path.join(tmp, 'pins.json')
  fs.writeFileSync(p, JSON.stringify(pinsFor([['ubuntu-22.04', 'wezterm-20240203-110809-5046fc22.Ubuntu22.04.tar.xz', Buffer.from('u')]])))
  const out = [], errs = []
  assert.equal(await main(['--pins', p], { log: m => out.push(m), errLog: m => errs.push(m) }), 0)
  assert.match(out.join('\n'), /Linux 仍為上游版，略過自建驗證/)
  assert.equal(await main(['--pins', p, '--expect-self-built'], { log: m => out.push(m), errLog: m => errs.push(m) }), 1)
  assert.match(errs.join('\n'), /必須是自建版/)
  fs.rmSync(tmp, { recursive: true, force: true })
})

test('#1258 真的 tar.xz 走完整流程（xz 解壓＋tar 解析＋大小雜湊＋假 gh）：綠；換成多一個成員的包：紅', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pinsguard-'))
  try {
    const goodXz = xz(makeTar(good()))
    const badXz = xz(makeTar([...good(), { name: 'usr/bin/wezterm' }]))
    const name = asnName('Ubuntu22.04')
    const calls = []
    const fakeGh = (cmd, args) => { calls.push([cmd, ...args]); return { status: 0, stdout: '', stderr: '' } }
    const mk = (xzBuf, pinBuf) => {
      const dl = fs.mkdtempSync(path.join(tmp, 'dl-'))
      fs.writeFileSync(path.join(dl, name), xzBuf)
      const p = path.join(tmp, `pins-${Math.random().toString(36).slice(2)}.json`)
      fs.writeFileSync(p, JSON.stringify(pinsFor([['ubuntu-22.04', name, pinBuf]])))
      return { dl, p }
    }
    const out = [], errs = []
    const io = (plan, dl) => realIo(plan, dl, fakeGh)
    const g = mk(goodXz, goodXz)
    assert.equal(await main(['--pins', g.p, '--dl-dir', g.dl], { log: m => out.push(m), errLog: m => errs.push(m), makeIo: io }), 0, errs.join('\n'))
    assert.match(out.join('\n'), /全部 1 包通過/)
    assert.equal(calls.length, 1)
    assert.equal(calls[0][0], 'gh')
    const b = mk(badXz, badXz)
    assert.equal(await main(['--pins', b.p, '--dl-dir', b.dl], { log: () => {}, errLog: m => errs.push(m), makeIo: io }), 1)
    assert.match(errs.join('\n'), /多出不該有的成員「usr\/bin\/wezterm」/)
  } finally { fs.rmSync(tmp, { recursive: true, force: true }) }
})

test('#1258 壞掉的 tar（檢查碼錯、被截斷）→ 紅，不丟例外', async () => {
  const t = makeTar(good())
  const broken = Buffer.from(t); broken[0] ^= 0xff
  assert.match(parseTar(broken).error, /檢查碼/)
  assert.match(parseTar(t.subarray(0, 700)).error ?? '', /截斷|結尾/)
  const f = one(broken)
  const r = await run(pinsFor(f), f)
  assert.equal(r.ok, false)
})

test('#1258 bytesProblems：先比大小再比雜湊', () => {
  const b = Buffer.from('abc')
  assert.deepEqual(bytesProblems(b, { size: 3, sha256: sha256(b) }), [])
  assert.equal(bytesProblems(b, { size: 4, sha256: sha256(b) }).length, 1)
})

// ---- #2863 2a：linux_aarch64 表（空表合法；有鍵時每個鍵都要驗）
const armName = d => `wezterm-20240203-110809-5046fc22-asn.3.${d}.aarch64.tar.xz`
const withArm = (x64Files, armFiles, extra = {}) => {
  const pins = pinsFor(x64Files, extra)
  pins.linux_aarch64 = {}
  for (const [key, tarball, buf] of armFiles) pins.linux_aarch64[key] = { tarball, sha256: sha256(buf), size: buf.length }
  return pins
}

test('#2863 linux_aarch64 是空表（或沒有這一欄）→ 合法，要驗的清單只有 x64，行為與改前相同', () => {
  const f = one(makeTar(good()))
  const before = planFromPins(pinsFor(f))
  const empty = planFromPins(withArm(f, []))
  assert.equal(empty.mode, 'self-built', empty.problems.join(';'))
  assert.deepEqual(empty.entries, before.entries)
  assert.deepEqual(planFromPins({ ...pinsFor(f), linux_aarch64: undefined }).entries, before.entries)
})

test('#2863 linux_aarch64 有鍵 → 每個鍵都進驗證清單並一起驗（雜湊、大小、證明、成員），只壞 ARM 一包整體紅並指出是 ARM', async () => {
  const a = makeTar(good()), b = makeTar([...good(), { name: 'extra' }])
  const x64 = [['ubuntu-22.04', asnName('Ubuntu22.04'), a]]
  const arm = [['ubuntu-22.04', armName('Ubuntu22.04'), b]]
  const plan = planFromPins(withArm(x64, arm))
  assert.equal(plan.mode, 'self-built', plan.problems.join(';'))
  assert.deepEqual(plan.entries.map(e => e.key), ['ubuntu-22.04', 'aarch64:ubuntu-22.04'])
  const r = await run(withArm(x64, arm), [...x64, ...arm])
  assert.equal(r.ok, false)
  assert.deepEqual(r.results.map(x => x.problems.length > 0), [false, true])
  assert.equal(r.results[1].key, 'aarch64:ubuntu-22.04')
  const okArm = [['ubuntu-22.04', armName('Ubuntu22.04'), a]]
  assert.equal((await run(withArm(x64, okArm), [...x64, ...okArm])).ok, true)
})

test('#2863 linux_aarch64 欄位不合 → invalid：檔名不含 aarch64、與 x64 同名、雜湊不是 64 位十六進位、大小不是正整數', () => {
  const t = makeTar(good())
  const x64 = [['ubuntu-22.04', asnName('Ubuntu22.04'), t]]
  const bad = (mut) => { const p = withArm(x64, [['ubuntu-22.04', armName('Ubuntu22.04'), t]]); mut(p.linux_aarch64['ubuntu-22.04']); return planFromPins(p) }
  const noArch = bad(e => { e.tarball = asnName('Ubuntu22.04x') })
  assert.equal(noArch.mode, 'invalid'); assert.match(noArch.problems.join('\n'), /要含 aarch64/)
  const same = bad(e => { e.tarball = asnName('Ubuntu22.04') })
  assert.equal(same.mode, 'invalid'); assert.match(same.problems.join('\n'), /與 x64 的同名/)
  assert.equal(bad(e => { e.sha256 = 'ZZ' }).mode, 'invalid')
  assert.equal(bad(e => { e.size = 0 }).mode, 'invalid')
  assert.equal(bad(e => { delete e.tarball }).mode, 'invalid')
  assert.equal(planFromPins({ ...withArm(x64, []), linux_aarch64: [] }).mode, 'invalid')
  assert.equal(planFromPins({ ...withArm(x64, []), linux_aarch64: 'x' }).mode, 'invalid')
  // 檔名含 aarch64 但 tag 與 x64 對不上，也不放行
  const wrongTag = bad(e => { e.tarball = 'wezterm-20240203-110809-5046fc22-asn.9.Ubuntu22.04.aarch64.tar.xz' })
  assert.equal(wrongTag.mode, 'invalid')
  assert.match(wrongTag.problems.join('\n'), /不同的 release/)
})

test('#2863 x64 還是上游版、ARM 表卻有鍵 → invalid（ARM 只有自建版）', () => {
  const t = makeTar(good())
  const pins = withArm([['ubuntu-22.04', 'wezterm-20240203-110809-5046fc22.Ubuntu22.04.tar.xz', t]], [['ubuntu-22.04', armName('Ubuntu22.04'), t]])
  assert.equal(planFromPins(pins).mode, 'invalid')
})

test('#2863 真的 pins：linux_aarch64 這一欄存在、是物件、通過 planFromPins，linux 表仍是自建版', () => {
  const real = JSON.parse(fs.readFileSync(new URL('../../../build/wezterm-pins.json', import.meta.url), 'utf8'))
  assert.equal(typeof real.linux_aarch64, 'object')
  const plan = planFromPins(real)
  assert.equal(plan.mode, 'self-built', plan.problems.join(';'))
  assert.equal(plan.entries.filter(e => e.key.startsWith('aarch64:')).length, Object.keys(real.linux_aarch64).length)
})

test('#3918 gh attestation verify 卡住 → 有時限中止並明確失敗（舊程式沒傳 timeout 會紅）', () => {
  const plan = planFromPins(pinsFor(one(makeTar(good()))))
  let seenOpts
  const fakeGh = (cmd, args, opts) => {
    seenOpts = opts
    const e = new Error('spawnSync gh ETIMEDOUT'); e.code = 'ETIMEDOUT'
    return { status: null, stdout: '', stderr: '', error: e }
  }
  const io = realIo(plan, '/tmp', fakeGh, spawnSync, 5000)
  const r = io.attest('/tmp/x.tar.xz')
  assert.equal(seenOpts.timeout, 5000)
  assert.equal(seenOpts.killSignal, 'SIGKILL')
  assert.equal(r.ok, false)
  assert.match(r.detail, /逾時（超過 5 秒，已中止）/)
  assert.ok(GH_ATTEST_TIMEOUT_MS > 0)
})
