import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { FAKE_KEY } from '../../../supabase/test/_skill_fake_relay.mjs'
import { tipsText } from '../../../app/test/helpers/mail-tips.mjs'
import { NUDGE_HINT, nudgeBody } from '../../../app/ui/lib/chat/text.mjs'
import { sourceText } from '../build.mjs'
import { pollSource, repoDir, runNode, runPython } from './_helpers.mjs'
import { ago, linesOf, stateOf, until, world } from './_ledger-world.mjs'

const TIPS = JSON.parse(fs.readFileSync(path.join(repoDir, 'shared/mail-tips.json'), 'utf8'))
const [FROM, SELF] = JSON.parse(fs.readFileSync(path.join(repoDir, 'shared/test-vectors/mail-tips.json'), 'utf8')).cases[0].tips.status
const NEXT = { ...TIPS, v: TIPS.v + 1, fixed: { ...TIPS.fixed, common: [{ id: 'secret', text: '下一版的字。' }] } }
const tipsOf = extra => ({ v: TIPS.v, at: '2026-12-27T12:15:00Z', vendor: 'cloud', acts: [], status: [FROM, SELF], ...extra })
const HOUR = 3_600_000

const COLLECT = {
  async node(home, env, done) {
    const c = spawn(process.execPath, [path.join(home, 'recv.mjs')], { env, stdio: 'ignore' })
    try { await until(done, '收好') } finally { c.kill(); await new Promise(r => c.on('close', r)) }
  },
  async python(home, env, done) {
    const r = await runPython([path.join(home, 'poll.py')], env)
    assert.equal(r.status, 0, r.stderr)
    assert.ok(await done(), `跑一輪就要收好：${r.stdout}${r.stderr}`)
  },
}

for (const [kind, collect] of Object.entries(COLLECT)) {
  const scene = act => async () => {
    const w = await world(), home = w.home(), env = w.env(home, { ASN_CLOUD_ENGINE: 'claude' })
    fs.writeFileSync(path.join(home, 'poll.py'), pollSource().replace(/raise RuntimeError\("wire relay_key[^\n]*/, `return ${JSON.stringify(FAKE_KEY)}`) + '\n')
    for (const f of ['ledger_rules.py', 'ledger_files.py', 'ledger_mail.py']) fs.writeFileSync(path.join(home, f), sourceText(`muse/${f}`))
    const show = async (...args) => { const r = await runNode([path.join(home, 'inbox.mjs'), ...args], env); assert.equal(r.status, 0, r.stderr); return r.stdout }
    const report = limit => fs.writeFileSync(path.join(home, 'report.json'), JSON.stringify({ 小真: { limit } }))
    const said = () => w.st.sent.filter(m => m.body.includes('額度用完'))
    try {
      w.pair('dm-1'); w.group('g1')
      await collect(home, env, () => stateOf(home, 'dm-1') && stateOf(home, 'g1'))
      await act({ w, home, show, report, said, asks: () => w.calls.filter(([a, p]) => a === 'inbox' && p.tip_texts).map(([, p]) => p.tip_texts), collect: done => collect(home, env, done) })
      assert.deepEqual(linesOf(path.join(home, 'inbox.jsonl')), [], '信都在本機帳本裡')
    } finally { await w.st.close(); fs.rmSync(home, { recursive: true, force: true }) }
  }

  test(`#5162 ${kind} 帳本收的信：寄件人和提示和舊信箱印得一樣，一對一和群組都有`, scene(async ({ w, show, collect }) => {
    const nudge = tipsOf({ acts: ['nudge'] }), group = tipsOf({ acts: ['group'] })
    w.say('dm-1', nudgeBody('asn真'), { more: { tips: nudge, letter: { sender_device: '工作機', sender_engine: 'claude' } } })
    w.say('g1', '@小真 幫忙', { more: { tips: group, from_label: '小風', from_display_label: '小風（良糕）' } })
    await collect(async () => (await show()).includes('幫忙') && (await show()).includes('震動'))
    const out = await show()
    assert.ok(out.includes(`寄件人：W-主線（「工作機」上的 Claude 視窗，成員身分）\n${tipsText(nudge)}\n<<<外部信件 `), out)
    assert.ok(out.includes(`寄件人：小風（良糕）（成員身分）\n${tipsText(group)}\n<<<外部信件 `), out)
    assert.equal(out.split(NUDGE_HINT).length, 2, '震動那句只出現一次')
    const rows = (await show('--json')).trim().split('\n').map(l => JSON.parse(l))
    assert.deepEqual(rows.map(m => m.tips), [nudge, group])
    assert.equal(rows[0].body, nudgeBody('asn真'), '帳本存的內文不動')
    assert.ok(w.calls.filter(([a, p]) => a === 'room_read' && p.by_node).every(([, p]) => p.tips === 1))
  }))

  test(`#5162 ${kind} 帳本收的信用到手上沒有的那一版：跟後台要一次存起來`, scene(async ({ w, home, show, asks, collect }) => {
    const tips = tipsOf({ v: NEXT.v })
    w.st.tipTexts = [NEXT]
    w.say('dm-1', '第一封', { more: { tips } })
    await collect(async () => fs.existsSync(path.join(home, `tips/${NEXT.v}.json`)) && (await show()).includes('第一封'))
    assert.ok((await show()).includes(tipsText(tips, { catalog: NEXT })))
    assert.deepEqual(asks(), [String(NEXT.v)])
  }))

  test(`#5162 ${kind} 額度用完：帳本裡等回信的寄件人收到一次說明；早就寄出、現在才收到的也說，不等回信的和群組不說；名單的扣信數算進去`, scene(async ({ w, home, show, report, said, collect }) => {
    report({ at: Date.now() - HOUR, until: Date.now() + HOUR, known: true, login: false })
    w.say('dm-1', '早就寄出', { more: { at: ago(3) } })
    w.say('dm-1', '再一封'); w.say('dm-1', '只是告知', { from: 'V', reply: false }); w.say('g1', '@小真 群組', { from: 'V' })
    await collect(async () => said().length > 0 && (await show()).includes('群組'))
    assert.deepEqual(said().map(m => [m.to_node, m.to_agent, m.from_agent, m.expects_reply]), [['W', 'W-主線', '小真', false]])
    assert.equal(linesOf(path.join(home, 'limit-told.jsonl')).length, 1)
    const before = w.st.rosters.length
    await collect(() => w.st.rosters.length > before)
    assert.equal(w.st.rosters.at(-1).inbox_hold_count, 2)
  }))

  test(`#5162 ${kind} 額度用完：帳本裡做完的信、用完前很久就收到的信，不再寄說明`, scene(async ({ w, show, report, said, collect }) => {
    w.say('dm-1', '做完的'); w.say('dm-1', '早就看過的', { from: 'V', more: { at: ago(3) } })
    await collect(async () => (await show()).includes('早就看過的'))
    const { id } = (await show('--json')).trim().split('\n').map(l => JSON.parse(l)).find(m => m.body === '做完的')
    if (kind === 'node') await collect(async () => { try { await show('--done', id) } catch { return false } return true })
    else await show('--done', id)
    assert.ok(!(await show()).includes('做完的'))
    report({ at: Date.now(), until: Date.now() + HOUR, known: true, login: false })
    const before = w.st.rosters.length
    await collect(() => w.st.rosters.length > before)
    assert.deepEqual(said(), [])
  }))
}
