import { expect, test } from 'claude-code/testing'
import { CONTROL_MAX_AGE_MS, controlPath, createControl, parseControl, REPLY_LOOKS, SUBMIT_MAX_BYTES, validSessionId, type ControlIo } from './control'
import { trackFromText } from './lib'
import { contextOf, createStatus } from './status'

const SID = 'sess-1'
const NOW = 1_800_000_000_000
type Doc = Record<string, unknown>

const rig = (o: { control?: string | (() => string); sid?: string; runFails?: boolean; runText?: string; model?: string; models?: string[]; usage?: unknown; now?: number; clock?: () => number; submit?: (text: string, mail?: { from: string; id: string }) => Promise<{ drop?: string } | undefined> } = {}) => {
  const writes: Doc[] = []
  const submits: string[] = []
  const submitMails: ({ from: string; id: string } | undefined)[] = []
  const reads: string[] = []
  const runs: { command: string; args: string }[] = []
  const logs: string[] = []
  let modelCalls = 0
  const st = createStatus()
  const ctl = createControl(st)
  const io: ControlIo = {
    home: async () => 'C:/Users/u',
    sid: async () => o.sid ?? SID,
    read: async (p: string) => {
      reads.push(p)
      if (p.endsWith('plugin.json')) return JSON.stringify({ version: '9.8.7' })
      if (o.control === undefined) throw new Error('ENOENT')
      return typeof o.control === 'function' ? o.control() : o.control
    },
    write: async (_p: string, t: string) => void writes.push(JSON.parse(t)),
    log: (t: string) => void logs.push(t),
    root: '/root',
    model: o.models ? async () => o.models[Math.min(modelCalls++, o.models.length - 1)] : o.model === undefined ? undefined : async () => o.model as string,
    usage: o.usage === undefined ? undefined : async () => o.usage,
    run: async (command: string, args: string) => {
      runs.push({ command, args })
      if (o.runFails) throw new Error('boom')
      return { text: o.runText ?? '' }
    },
    submit: async (text: string, mail?: { from: string; id: string }) => {
      submits.push(text)
      submitMails.push(mail)
      return o.submit ? o.submit(text, mail) : undefined
    },
    now: () => (o.clock ? o.clock() : o.now ?? NOW),
  }
  return { st, ctl, io, writes, reads, runs, logs, submits, submitMails, last: () => writes[writes.length - 1] }
}
const req = (extra: Doc = {}) => JSON.stringify({ id: 'r1', op: 'rename', arg: '新名字', at: NOW - 1000, ...extra })

test('純函式：sessionId 格式、路徑、解析', () => {
  expect(validSessionId('abc-DEF_123')).toBe(true)
  for (const bad of ['', '../x', 'a/b', 'a.b', 'a b', 'x'.repeat(129), 5, undefined]) expect(validSessionId(bad)).toBe(false)
  expect(validSessionId('x'.repeat(128))).toBe(true)
  expect(controlPath('C:\\Users\\u\\', 'a')).toBe('C:\\Users\\u/.asn/control/a.json')
  expect(parseControl(req(), NOW)).toEqual({ kind: 'run', id: 'r1', op: 'rename', command: 'rename', args: '新名字' })
  expect(parseControl('{壞掉', NOW)).toEqual({ kind: 'ignore' })
  expect(parseControl('[]', NOW)).toEqual({ kind: 'ignore' })
  expect(contextOf({ context: { tokens: 50, window: 200, percent: 25 } })).toEqual({ used: 50, limit: 200, percent: 25 })
  expect(contextOf({ context: { tokens: 50, window: 200 } })).toEqual({ used: 50, limit: 200, percent: 25 })
  expect(contextOf({ context: { window: 200 } })).toBeUndefined()
  expect(contextOf(undefined)).toBeUndefined()
})

test('合法 rename：執行 /rename、狀態檔加 control，id 原樣回傳', async () => {
  const r = rig({ control: req() })
  await r.ctl.poll(r.io)
  expect(r.runs).toEqual([{ command: 'rename', args: '新名字' }])
  expect(r.reads[0].replace(/\\/g, '/')).toBe('C:/Users/u/.asn/control/sess-1.json')
  expect(r.last()).toMatchObject({ sessionId: SID, control: { id: 'r1', ok: true } })
  expect(String((r.last().control as { detail: string }).detail).length).toBeLessThanOrEqual(200)
})

test('合法 model：執行 /model', async () => {
  const r = rig({ control: req({ id: 'm1', op: 'model', arg: 'opus[1m]' }), models: ['claude-sonnet-5-5', 'claude-opus-5-6[1m]'] })
  await r.ctl.poll(r.io)
  expect(r.runs).toEqual([{ command: 'model', args: 'opus[1m]' }])
  expect(r.last()).toMatchObject({ control: { id: 'm1', ok: true } })
})

test('model 型號照統一規則：含 @、+ 與帶提供者的收，旗標形與路徑段壞的不收', () => {
  for (const arg of ['a@b', 'a+b', 'anthropic/claude-sonnet-5-5', 'a'.repeat(100)]) {
    expect(parseControl(req({ op: 'model', arg }), NOW)).toMatchObject({ kind: 'run', op: 'model', args: arg })
  }
  for (const arg of ['-x', '.x', 'a/../x', 'a//b', 'a/', 'a'.repeat(101)]) {
    expect(parseControl(req({ op: 'model', arg }), NOW)).toMatchObject({ kind: 'reject' })
  }
})

test('切換模型被取消（Claude 回維持原模型）：ok:false，不寫已切換，原文寫進 log', async () => {
  const r = rig({ control: req({ id: 'm2', op: 'model', arg: 'haiku' }), runText: 'Kept model as `Sonnet 5.5`', models: ['claude-sonnet-5-5', 'claude-sonnet-5-5'] })
  await r.ctl.poll(r.io)
  expect(r.last()).toMatchObject({ control: { id: 'm2', ok: false, detail: '沒有切換模型：Kept model as `Sonnet 5.5`' } })
  expect(r.logs.some(l => l.includes('Kept model as `Sonnet 5.5`'))).toBe(true)
})

test('切換模型前後模型有變：ok:true（要求 haiku，前 sonnet、後 haiku）', async () => {
  const r = rig({ control: req({ id: 'm4', op: 'model', arg: 'haiku' }), models: ['claude-sonnet-5-5', 'claude-haiku-5-5'] })
  await r.ctl.poll(r.io)
  expect(r.last()).toMatchObject({ control: { id: 'm4', ok: true, detail: '已切換模型為 haiku' } })
})

test('選的就是目前模型：前後沒變也不誤判失敗', async () => {
  const r = rig({ control: req({ id: 'm5', op: 'model', arg: 'sonnet' }), models: ['claude-sonnet-5-5', 'claude-sonnet-5-5'] })
  await r.ctl.poll(r.io)
  expect(r.last()).toMatchObject({ control: { id: 'm5', ok: true } })
})

test('切換模型沒回維持原模型那句、前後也沒變、要求的家族不同：ok:false', async () => {
  const r = rig({ control: req({ id: 'm6', op: 'model', arg: 'haiku' }), models: ['claude-sonnet-5-5', 'claude-sonnet-5-5'] })
  await r.ctl.poll(r.io)
  expect(r.last()).toMatchObject({ control: { id: 'm6', ok: false, detail: '沒有切換模型（目前還是 claude-sonnet-5-5）' } })
  expect(r.logs.some(l => l.includes('沒有切換模型'))).toBe(true)
})

test('聊天傳 /model 被取消：ok:false；前後有變照舊 ok:true 放輸出', async () => {
  const no = rig({ control: JSON.stringify({ id: 'c9', op: 'command', command: 'model', args: 'haiku', at: NOW - 1000 }), runText: 'Kept model as `Sonnet 5.5`', models: ['claude-sonnet-5-5', 'claude-sonnet-5-5'] })
  await no.ctl.poll(no.io)
  expect(no.last()).toMatchObject({ control: { id: 'c9', ok: false, detail: '沒有切換模型：Kept model as `Sonnet 5.5`' } })
  expect(no.logs.some(l => l.includes('Kept model as `Sonnet 5.5`'))).toBe(true)
  const yes = rig({ control: JSON.stringify({ id: 'c10', op: 'command', command: 'model', args: 'haiku', at: NOW - 1000 }), runText: 'Set model to `Haiku 5.5`', models: ['claude-sonnet-5-5', 'claude-haiku-5-5'] })
  await yes.ctl.poll(yes.io)
  expect(yes.last()).toMatchObject({ control: { id: 'c10', ok: true, detail: 'Set model to `Haiku 5.5`' } })
})

test('過期的 at（超過 2 分鐘）：忽略，不執行、不寫檔', async () => {
  const r = rig({ control: req({ at: NOW - CONTROL_MAX_AGE_MS - 1 }) })
  await r.ctl.poll(r.io)
  expect(r.runs).toEqual([])
  expect(r.writes).toEqual([])
  // 剛好 2 分鐘內仍有效
  const ok = rig({ control: req({ at: NOW - CONTROL_MAX_AGE_MS }) })
  await ok.ctl.poll(ok.io)
  expect(ok.runs.length).toBe(1)
})

test('同一個 id 不重複執行（連續輪詢讀到同一份）', async () => {
  const r = rig({ control: req() })
  await r.ctl.poll(r.io)
  await r.ctl.poll(r.io)
  await r.ctl.poll(r.io)
  expect(r.runs.length).toBe(1)
  expect(r.writes.filter(w => w.control).length).toBe(1)
})

test('新的 id 會再執行', async () => {
  let cur = req()
  const r = rig({ control: () => cur })
  await r.ctl.poll(r.io)
  cur = req({ id: 'r2', arg: '另一個' })
  await r.ctl.poll(r.io)
  expect(r.runs.map(x => x.args)).toEqual(['新名字', '另一個'])
  expect(r.last()).toMatchObject({ control: { id: 'r2', ok: true } })
})

test('壞 JSON、檔案不存在：安靜忽略，不拋錯', async () => {
  for (const control of ['{"id":', '', 'null', undefined] as const) {
    const r = rig({ control })
    await r.ctl.poll(r.io)
    expect(r.runs).toEqual([])
    expect(r.writes).toEqual([])
  }
})

test('非法 sessionId：連控制檔都不讀、不執行', async () => {
  for (const sid of ['../evil', 'a/b', 'x'.repeat(129), '']) {
    const r = rig({ sid, control: req() })
    await r.ctl.poll(r.io)
    expect(r.reads).toEqual([])
    expect(r.runs).toEqual([])
    expect(r.writes).toEqual([])
  }
})

test('未知 op／參數不合法：回 ok:false 與中文 detail，不執行', async () => {
  const cases: Doc[] = [{ op: 'delete' }, { op: undefined }, { arg: '' }, { arg: '   ' }, { arg: 5 }, { arg: 'a\nb' }, { arg: 'x'.repeat(101) }, { op: 'model', arg: 'bad model; rm -rf' }]
  for (const [i, c] of cases.entries()) {
    const r = rig({ control: req({ id: `bad${i}`, ...c }) })
    await r.ctl.poll(r.io)
    expect(r.runs).toEqual([])
    const ctrl = r.last().control as { id: string; ok: boolean; detail: string }
    expect(ctrl.id).toBe(`bad${i}`)
    expect(ctrl.ok).toBe(false)
    expect(ctrl.detail).toMatch(/[\u4e00-\u9fff]/)
    expect(ctrl.detail.length).toBeLessThanOrEqual(200)
  }
})

test('指令執行失敗：ok:false，detail 不超過 200 字', async () => {
  const r = rig({ control: req(), runFails: true })
  await r.ctl.poll(r.io)
  const ctrl = r.last().control as { ok: boolean; detail: string }
  expect(ctrl.ok).toBe(false)
  expect(ctrl.detail).toContain('執行失敗')
})

test('狀態檔保留舊欄位、加上 control；之後的狀態更新仍保留 control', async () => {
  const r = rig({ control: req(), model: 'claude-opus-5', usage: { context: { tokens: 1000, window: 200000, percent: 1 } } })
  await r.st.write(r.io, 'background', '做事中')
  await r.ctl.poll(r.io)
  expect(r.last()).toMatchObject({
    sessionId: SID, state: 'background', detail: '做事中', plugin: 'asn@9.8.7', model: 'claude-opus-5',
    context: { used: 1000, limit: 200000, percent: 1 }, control: { id: 'r1', ok: true },
  })
  expect(typeof r.last().at).toBe('number')
  await r.st.write(r.io, 'idle', '')
  expect(r.last()).toMatchObject({ state: 'idle', control: { id: 'r1', ok: true } })
})

test('model／context 拿不到就不寫這兩欄', async () => {
  const r = rig({ usage: { context: { window: 200000 } } })
  await r.st.write(r.io, 'idle', '')
  expect('model' in r.last()).toBe(false)
  expect('context' in r.last()).toBe(false)
  expect('control' in r.last()).toBe(false)
})

const cmd = (extra: Doc = {}) => JSON.stringify({ id: 'c1', op: 'command', command: 'status', at: NOW - 1000, ...extra })

test('command：執行任意 / 指令，detail 放輸出文字（保留換行、截 1500 字）', async () => {
  const r = rig({ control: cmd({ command: 'model', args: ' opus ' }), runText: '第一行\n第二行', models: ['claude-sonnet-5-5', 'claude-opus-5-6'] })
  await r.ctl.poll(r.io)
  expect(r.runs).toEqual([{ command: 'model', args: 'opus' }])
  expect(r.last()).toMatchObject({ control: { id: 'c1', ok: true, detail: '第一行\n第二行' } })
  const long = rig({ control: cmd(), runText: '字'.repeat(3000) })
  await long.ctl.poll(long.io)
  expect(long.runs).toEqual([{ command: 'status', args: '' }])
  expect([...(long.last().control as { detail: string }).detail].length).toBe(1500)
  const quiet = rig({ control: cmd({ command: 'compact' }) })
  await quiet.ctl.poll(quiet.io)
  expect(quiet.last()).toMatchObject({ control: { ok: true, detail: '已執行 /compact' } })
})

test('command：視窗沒有這個指令，用中文說，不帶英文原文；別的失敗照舊帶原因', async () => {
  const none = rig({ control: cmd({ command: 'nope' }) })
  none.io.run = async () => { throw new Error('asn: $.command.run: no command named /nope in this session') }
  await none.ctl.poll(none.io)
  expect(none.last().control).toEqual({ id: 'c1', ok: false, detail: '這個視窗沒有 /nope 這個指令' })
  const other = rig({ control: cmd({ command: 'nope' }) })
  other.io.run = async () => { throw new Error('連不到') }
  await other.ctl.poll(other.io)
  expect(other.last().control).toEqual({ id: 'c1', ok: false, detail: '執行失敗：連不到' })
})

test('command：/model 換成了但 Claude 沒回文字，寫出換成哪個模型', async () => {
  let now = 'claude-opus-5'
  const r = rig({ control: cmd({ command: 'model', args: 'haiku' }) })
  r.io.model = async () => now
  r.io.run = async () => { now = 'claude-haiku-5'; return {} }
  await r.ctl.poll(r.io)
  expect(r.last().control).toEqual({ id: 'c1', ok: true, detail: '已切換模型為 claude-haiku-5' })
})

const out = (text: string) => `<local-command-stdout>${text}</local-command-stdout>`
const EFFORT = out('Set effort level to high (saved as your default for new sessions): Comprehensive')
const typed = (command: string, args = '') => `<command-name>/${command}</command-name>\n            <command-message>${command}</command-message>\n            <command-args>${args}</command-args>`
const slash = (control: string, reply: string, o: { result?: unknown; late?: boolean; model?: () => string } = {}) => {
  const r = rig({ control })
  let looks = 0
  if (o.model) r.io.model = async () => o.model!()
  r.io.run = async (command, args) => {
    r.ctl.heard(typed(command, args))
    if (!o.late) r.ctl.heard(reply)
    return o.result ?? {}
  }
  r.io.pause = async () => {
    if (++looks === 2 && o.late) r.ctl.heard(reply)
  }
  return { ...r, looks: () => looks }
}

test('#7884 command：回來是空的，拿 Claude 另外寫進對話的回話；晚一點才寫也等得到', async () => {
  for (const late of [false, true]) {
    const r = slash(cmd({ command: 'effort', args: 'high' }), EFFORT, { late })
    await r.ctl.poll(r.io)
    expect(r.last().control).toEqual({ id: 'c1', ok: true, detail: 'Set effort level to high (saved as your default for new sessions): Comprehensive' })
  }
})

test('#7884 command：/context 拿給 AI 看的那份；回來有文字就不等、不換', async () => {
  const ctx = slash(cmd({ command: 'context' }), '<local-command-stdout>\u001b[1mContext usage\u001b[22m ⛀ ⛀</local-command-stdout>', { result: { context: ['## Context Usage', '2.3k / 400k'] } })
  await ctx.ctl.poll(ctx.io)
  expect(ctx.last().control).toEqual({ id: 'c1', ok: true, detail: '## Context Usage\n\n2.3k / 400k' })
  const own = slash(cmd(), '<local-command-stdout>別的</local-command-stdout>', { result: { text: 'Not enough messages to compact.' } })
  await own.ctl.poll(own.io)
  expect(own.last().control).toEqual({ id: 'c1', ok: true, detail: 'Not enough messages to compact.' })
  expect(own.looks()).toBe(0)
})

test('#7884 command：什麼都沒回，等幾次就算了，照舊寫已執行', async () => {
  const r = slash(cmd(), '')
  await r.ctl.poll(r.io)
  expect(r.last().control).toEqual({ id: 'c1', ok: true, detail: '已執行 /status' })
  expect(r.looks()).toBe(REPLY_LOOKS)
})

test('#7884 切換模型沒成，帶上 Claude 說的原因；改名、換成功照舊寫中文', async () => {
  const why = '<local-command-stdout>Unable to validate model: no access</local-command-stdout>'
  for (const control of [req({ op: 'model', arg: 'haiku' }), cmd({ command: 'model', args: 'haiku' })]) {
    const r = slash(control, why, { model: () => 'claude-opus-5' })
    await r.ctl.poll(r.io)
    expect(r.last().control).toMatchObject({ ok: false, detail: '沒有切換模型：Unable to validate model: no access' })
  }
  const named = slash(req(), out('Session renamed to: 新名字'), { result: { context: ['<system-reminder>\nThe user named this session\n</system-reminder>'] } })
  await named.ctl.poll(named.io)
  expect(named.last().control).toEqual({ id: 'r1', ok: true, detail: '已改名為「新名字」' })
  let now = 'claude-opus-5'
  const done = slash(cmd({ command: 'model', args: 'haiku' }), '<local-command-stdout>Set model to Haiku 5</local-command-stdout>', { model: () => now })
  const run = done.io.run
  done.io.run = async (c, a) => { now = 'claude-haiku-5'; return run(c, a) }
  await done.ctl.poll(done.io)
  expect(done.last().control).toEqual({ id: 'c1', ok: true, detail: '已切換模型為 claude-haiku-5' })
})

const verdicts = async (want: string, reply: string, now: string) => {
  const got: { ok: boolean; detail: string }[] = []
  for (const control of [req({ op: 'model', arg: want }), cmd({ command: 'model', args: want })]) {
    const r = slash(control, out(reply), { model: () => now })
    await r.ctl.poll(r.io)
    got.push(r.last().control as { ok: boolean; detail: string })
  }
  return got
}

test('#7884 模型沒換、Claude 說了原因：同一家族、認不出家族、不同家族都說沒有切換，帶上原因', async () => {
  for (const [want, why] of [
    ['claude-opus-9-9', 'Unable to validate model: claude-opus-9-9 was not found'],
    ['gpt-5', 'Unable to validate model: gpt-5 was not found'],
    ['claude-haiku-9-9', 'Unable to validate model: claude-haiku-9-9 was not found'],
    ['opus', "Model 'opus' is not available. Your organization restricts model selection."],
    ['claude-opus-5-5', 'Kept model as Opus 5.6'],
    ['opus[1m]', 'Kept model as Opus 5.6'],
    ['opus', 'Kept model as Opus 5.6'],
    ['gpt-5', 'Kept model as Opus 5.6'],
  ]) {
    for (const c of await verdicts(want, why, 'claude-opus-5-6')) expect(c).toMatchObject({ ok: false, detail: `沒有切換模型：${why}` })
  }
})

test('#7884 選的本來就是現在這個模型：Claude 說維持或說換成同一個，都不說成沒有切換', async () => {
  for (const [want, now, reply] of [
    ['opus', 'claude-opus-5-6', 'Set model to \u001b[1mOpus 5.6\u001b[22m'],
    ['claude-opus-5-6', 'claude-opus-5-6', 'Set model to \u001b[1mOpus 5.6\u001b[22m'],
    ['Claude-Opus-5-6[1M]', 'claude-opus-5-6[1m]', 'Kept model as \u001b[1mOpus 5.6\u001b[22m'],
    ['claude-opus-5-6', 'claude-opus-5-6', 'Kept model as \u001b[1mOpus 5.6\u001b[22m'],
  ]) {
    const [op, slashed] = await verdicts(want, reply, now)
    expect(op).toMatchObject({ ok: true, detail: `已切換模型為 ${want}` })
    expect(slashed).toMatchObject({ ok: true, detail: `已切換模型為 ${now}` })
  }
})

test('#7884 本人在視窗裡自己打的指令，回話不會被當成遠端那一筆的', async () => {
  const r = rig({ control: cmd() })
  r.io.pause = async () => undefined
  r.io.run = async (command) => {
    for (const row of [out('前一個指令的'), typed('effort', 'low'), out('本人自己打的'), typed(command)]) r.ctl.heard(row)
    return {}
  }
  r.ctl.heard(out('更早的'))
  await r.ctl.poll(r.io)
  expect(r.last().control).toEqual({ id: 'c1', ok: true, detail: '已執行 /status' })
})

test('command：指令被拒（未知指令）→ ok:false 帶原因', async () => {
  const r = rig({ control: cmd({ command: 'nope' }), runFails: true })
  await r.ctl.poll(r.io)
  expect(r.last()).toMatchObject({ control: { id: 'c1', ok: false } })
  expect((r.last().control as { detail: string }).detail).toContain('boom')
})

test('command：名稱或參數不合法 → ok:false，不執行', async () => {
  const cases: Doc[] = [{ command: '/model' }, { command: '' }, { command: undefined }, { command: 'a b' }, { command: 'x'.repeat(65) }, { command: 'rm;ls' }, { args: 5 }, { args: 'a\u0007b' }, { args: 'x'.repeat(2001) }]
  for (const [i, c] of cases.entries()) {
    const r = rig({ control: cmd({ id: `cb${i}`, ...c }) })
    await r.ctl.poll(r.io)
    expect(r.runs).toEqual([])
    expect(r.last()).toMatchObject({ control: { id: `cb${i}`, ok: false } })
  }
  const ok = rig({ control: cmd({ command: 'plugin:do-thing_2', args: 'x'.repeat(2000) }) })
  await ok.ctl.poll(ok.io)
  expect(ok.runs.length).toBe(1)
})

test('command：過期與重複 id 規則沿用', async () => {
  const old = rig({ control: cmd({ at: NOW - CONTROL_MAX_AGE_MS - 1 }) })
  await old.ctl.poll(old.io)
  expect(old.runs).toEqual([])
  const r = rig({ control: cmd() })
  await r.ctl.poll(r.io)
  await r.ctl.poll(r.io)
  expect(r.runs.length).toBe(1)
})

const queued = (r: ReturnType<typeof rig>, after: () => void = () => undefined) => {
  const ran: string[] = []
  r.io.run = async (command: string) => {
    ran.push(command)
    after()
    return { text: '輸出' }
  }
  return ran
}
const holding = (first: string, now?: () => number) => {
  let file: string | undefined = first
  const r = rig({ control: () => { if (file === undefined) throw new Error('ENOENT'); return file }, clock: now })
  return { ...r, ran: queued(r), put: (text: string | undefined) => { file = text } }
}

test('#7894 夥伴正忙：先不交給 Claude，忙完、請求還在才執行；等超過 2 分鐘也算數', async () => {
  let now = NOW
  const r = holding(cmd(), () => now)
  for (const state of ['busy', 'waiting_user'] as const) {
    await r.st.write(r.io, state, '')
    await r.ctl.poll(r.io)
    now += CONTROL_MAX_AGE_MS
    await r.ctl.poll(r.io)
    expect(r.ran).toEqual([])
  }
  await r.st.write(r.io, 'idle', '')
  await r.ctl.poll(r.io)
  await r.ctl.poll(r.io)
  expect(r.ran).toEqual(['status'])
  expect(r.last()).toMatchObject({ control: { id: 'c1', ok: true, detail: '輸出' } })
})

test('#7894 等夥伴忙完的時候橋不等了：忙完也不執行、不寫結果；換成新的請求只跑新的', async () => {
  const gone = holding(cmd())
  await gone.st.write(gone.io, 'busy', '')
  await gone.ctl.poll(gone.io)
  gone.put(undefined)
  await gone.st.write(gone.io, 'idle', '')
  await gone.ctl.poll(gone.io)
  expect(gone.ran).toEqual([])
  expect(gone.last().control).toBeUndefined()
  const next = holding(cmd())
  await next.st.write(next.io, 'busy', '')
  await next.ctl.poll(next.io)
  next.put(cmd({ id: 'c2', command: 'context' }))
  await next.st.write(next.io, 'idle', '')
  await next.ctl.poll(next.io)
  expect(next.ran).toEqual(['context'])
})

test('#7894 橋收掉以後又寫回同一份舊請求：照 2 分鐘的規則忽略', async () => {
  let now = NOW
  const r = holding(cmd(), () => now)
  await r.st.write(r.io, 'busy', '')
  await r.ctl.poll(r.io)
  r.put(undefined)
  await r.ctl.poll(r.io)
  r.put(cmd())
  now += CONTROL_MAX_AGE_MS
  await r.st.write(r.io, 'idle', '')
  await r.ctl.poll(r.io)
  expect(r.ran).toEqual([])
})

test('#7894 指令在等的時候，本人的信照樣馬上送進去', async () => {
  const r = holding(cmd())
  await r.st.write(r.io, 'busy', '')
  await r.ctl.poll(r.io)
  r.put(JSON.stringify({ id: 's1', op: 'submit', text: '先看這個', at: NOW }))
  await r.ctl.poll(r.io)
  expect(r.submits).toEqual(['先看這個'])
})

test('執行中橋放棄（跑完控制檔已不在）：照樣寫結果，detail 開頭加註', async () => {
  let file: string | undefined = req()
  const r = rig({ control: () => { if (file === undefined) throw new Error('ENOENT'); return file } })
  const ran = queued(r, () => { file = undefined })
  await r.ctl.poll(r.io)
  expect(ran).toEqual(['rename'])
  const c = r.last().control as { id: string; ok: boolean; detail: string }
  expect(c).toMatchObject({ id: 'r1', ok: true })
  expect(c.detail.startsWith('（橋已放棄等待）')).toBe(true)
})

test('切換模型跑完橋已放棄、模型讀不到：ok:false，無法確認有沒有切換，原文寫進 log', async () => {
  let file: string | undefined = req({ id: 'm3', op: 'model', arg: 'haiku' })
  const r = rig({ control: () => { if (file === undefined) throw new Error('ENOENT'); return file } })
  const ran = queued(r, () => { file = undefined })
  await r.ctl.poll(r.io)
  expect(ran).toEqual(['model'])
  expect(r.last()).toMatchObject({ control: { id: 'm3', ok: false, detail: '（橋已放棄等待）無法確認有沒有切換模型，Claude 說：輸出' } })
  expect(r.logs.some(l => l.includes('無法確認有沒有切換模型') && l.includes('輸出'))).toBe(true)
})

test('切換模型跑完橋已放棄、前後比對得出真結果：照真結果寫，不一律記失敗', async () => {
  let file: string | undefined = req({ id: 'm7', op: 'model', arg: 'haiku' })
  const yes = rig({ control: () => { if (file === undefined) throw new Error('ENOENT'); return file }, models: ['claude-sonnet-5-5', 'claude-haiku-5-5'] })
  queued(yes, () => { file = undefined })
  await yes.ctl.poll(yes.io)
  expect(yes.last()).toMatchObject({ control: { id: 'm7', ok: true } })
  expect((yes.last().control as { detail: string }).detail.startsWith('（橋已放棄等待）已切換模型為 haiku')).toBe(true)
  file = req({ id: 'm8', op: 'model', arg: 'haiku' })
  const no = rig({ control: () => { if (file === undefined) throw new Error('ENOENT'); return file }, models: ['claude-sonnet-5-5', 'claude-sonnet-5-5'] })
  queued(no, () => { file = undefined })
  await no.ctl.poll(no.io)
  expect(no.last()).toMatchObject({ control: { id: 'm8', ok: false, detail: '（橋已放棄等待）沒有切換模型：輸出' } })
})

test('控制檔還在：正常執行，detail 不加註', async () => {
  const r = rig({ control: cmd() })
  const ran = queued(r)
  await r.ctl.poll(r.io)
  expect(ran).toEqual(['status'])
  expect(r.last()).toMatchObject({ control: { id: 'c1', ok: true, detail: '輸出' } })
})

const sub = (extra: Doc = {}) => JSON.stringify({ id: 's1', op: 'submit', text: '嗨', at: NOW - 1000, ...extra })
const later = () => {
  let go: (v?: { drop?: string }) => void = () => undefined
  let fail: (e: Error) => void = () => undefined
  const p = new Promise<{ drop?: string } | undefined>((res, rej) => {
    go = res
    fail = rej
  })
  return { p, go, fail }
}
const flush = async () => {
  for (let i = 0; i < 200; i++) await Promise.resolve()
}
const ctrlOf = (r: ReturnType<typeof rig>, id: string) => r.writes.map(w => w.control as { id: string; ok: boolean; detail: string } | undefined).filter(c => c?.id === id)

test('submit 解析：清理文字、不接受 wait／asUser 欄位', () => {
  expect(parseControl(sub({ text: 'a\r\nb\rc\u0000\u001b\u007fd\te\n\n', wait: true, asUser: false }), NOW)).toEqual({ kind: 'submit', id: 's1', text: 'a\nb\ncd\te', at: NOW - 1000 })
  for (const [i, c] of ([{ text: 5 }, { text: undefined }, { text: '' }, { text: ' \n\t ' }, { text: '\u0007\u001b' }, { text: 'x'.repeat(SUBMIT_MAX_BYTES + 1) }, { text: '字'.repeat(4097) }] as Doc[]).entries()) {
    const q = parseControl(sub({ id: `b${i}`, ...c }), NOW)
    expect(q).toMatchObject({ kind: 'reject', id: `b${i}` })
    expect((q as { detail: string }).detail).toMatch(/[一-鿿]/)
  }
  expect(parseControl(sub({ text: 'x'.repeat(SUBMIT_MAX_BYTES) }), NOW).kind).toBe('submit')
  expect(parseControl(sub({ text: '字'.repeat(2730) }), NOW).kind).toBe('submit')
  expect(parseControl(sub({ at: NOW - CONTROL_MAX_AGE_MS - 1 }), NOW)).toEqual({ kind: 'ignore' })
})

test('submit：送出後回報 ok:true，detail 是固定格式，wait／asUser 固定', async () => {
  let t = NOW
  const r = rig({ control: sub({ wait: true, asUser: false }), clock: () => t, submit: async () => { t += 42; return undefined } })
  await r.ctl.poll(r.io)
  await flush()
  expect(r.submits).toEqual(['嗨'])
  expect(r.runs).toEqual([])
  expect(ctrlOf(r, 's1')).toEqual([{ id: 's1', ok: true, detail: 'submit ms=42 wait=false asUser=true next=resolved' }])
})

test('submit：被引擎丟掉（drop）或拋錯：ok:false，原因進 detail', async () => {
  const d = rig({ control: sub(), submit: async () => ({ drop: '有  別的\n指令' }) })
  await d.ctl.poll(d.io)
  await flush()
  expect(ctrlOf(d, 's1')).toEqual([{ id: 's1', ok: false, detail: 'submit ms=0 wait=false asUser=true next=drop reason=有 別的 指令' }])
  const e = rig({ control: sub(), submit: async () => { throw new Error('boom') } })
  await e.ctl.poll(e.io)
  await flush()
  expect(ctrlOf(e, 's1')).toEqual([{ id: 's1', ok: false, detail: 'submit ms=0 wait=false asUser=true next=error boom' }])
})

test('submit 還沒回來時 poll 照樣處理下一筆控制檔（不 await）', async () => {
  const slow = later()
  let cur = sub()
  const r = rig({ control: () => cur, submit: () => slow.p })
  await r.ctl.poll(r.io)
  expect(r.submits).toEqual(['嗨'])
  expect(r.ctl.inFlight()).toBe(1)
  expect(ctrlOf(r, 's1')).toEqual([])
  cur = req({ id: 'r9', arg: '改名字' })
  await r.ctl.poll(r.io)
  expect(r.runs).toEqual([{ command: 'rename', args: '改名字' }])
  expect(ctrlOf(r, 'r9')[0]).toMatchObject({ ok: true })
  slow.go()
  await flush()
  expect(r.ctl.inFlight()).toBe(0)
  expect(ctrlOf(r, 's1')[0]).toMatchObject({ ok: true })
})

test('同時有多筆 submit 在飛：各自回報自己的 id', async () => {
  const a = later()
  const b = later()
  let cur = sub({ id: 'a', text: '甲' })
  const r = rig({ control: () => cur, submit: text => (text === '甲' ? a.p : b.p) })
  await r.ctl.poll(r.io)
  cur = sub({ id: 'b', text: '乙' })
  await r.ctl.poll(r.io)
  expect(r.submits).toEqual(['甲', '乙'])
  expect(r.ctl.inFlight()).toBe(2)
  b.go({ drop: '先到' })
  await flush()
  expect(ctrlOf(r, 'b')[0]).toMatchObject({ ok: false })
  expect(ctrlOf(r, 'a')).toEqual([])
  a.go()
  await flush()
  expect(ctrlOf(r, 'a')[0]).toMatchObject({ ok: true })
  expect(r.ctl.inFlight()).toBe(0)
})

test('submit：同 id 不重送（在飛中、回報後都一樣）', async () => {
  const slow = later()
  const r = rig({ control: sub(), submit: () => slow.p })
  await r.ctl.poll(r.io)
  await r.ctl.poll(r.io)
  slow.go()
  await flush()
  await r.ctl.poll(r.io)
  await r.ctl.poll(r.io)
  expect(r.submits.length).toBe(1)
  expect(ctrlOf(r, 's1').length).toBe(1)
})

test('submit：送出前橋已放棄（控制檔不在或換了 id）：不送、不寫結果', async () => {
  let file: string | undefined = sub()
  let n = 0
  const r = rig({ control: () => { if (++n > 1) file = undefined; if (file === undefined) throw new Error('ENOENT'); return file } })
  await r.ctl.poll(r.io)
  await flush()
  expect(r.submits).toEqual([])
  expect(r.writes).toEqual([])
  let m = 0
  const o = rig({ control: () => (++m > 1 ? sub({ id: 's2' }) : sub()) })
  await o.ctl.poll(o.io)
  await flush()
  expect(o.submits).toEqual([])
  expect(o.writes).toEqual([])
})

test('submit：送出後橋才放棄：照樣回報，detail 開頭加註', async () => {
  const slow = later()
  let file: string | undefined = sub()
  const r = rig({ control: () => { if (file === undefined) throw new Error('ENOENT'); return file }, submit: () => slow.p })
  await r.ctl.poll(r.io)
  file = undefined
  slow.go()
  await flush()
  const c = ctrlOf(r, 's1')[0]
  expect(c.ok).toBe(true)
  expect(c.detail.startsWith('（橋已放棄等待）submit ms=')).toBe(true)
})

test('外掛重新載入前就寫好的 submit：不重送，回報 ok:false 讓橋當成待確認', async () => {
  const r = rig({ control: sub({ at: NOW - 5000 }) })
  await r.ctl.snapshot(r.io)
  await r.ctl.poll(r.io)
  await flush()
  expect(r.submits).toEqual([])
  const c = ctrlOf(r, 's1')[0]
  expect(c.ok).toBe(false)
  expect(c.detail).toContain('不重送')
  let file: string | undefined
  const fresh = rig({ control: () => { if (file === undefined) throw new Error('ENOENT'); return file } })
  await fresh.ctl.snapshot(fresh.io)
  file = sub({ at: NOW - 500 })
  await fresh.ctl.poll(fresh.io)
  await flush()
  expect(fresh.submits).toEqual(['嗨'])
})

test('#8736 電腦時鐘往回撥後手機傳進來的 submit：不比時間，啟動後新到的照送', async () => {
  let now = NOW
  let file: string | undefined
  const r = rig({ clock: () => now, control: () => { if (file === undefined) throw new Error('ENOENT'); return file } })
  await r.ctl.snapshot(r.io)
  now = NOW - 60 * 60 * 1000
  file = sub({ at: now - 1000 })
  await r.ctl.poll(r.io)
  await flush()
  expect(r.submits).toEqual(['嗨'])
  expect(ctrlOf(r, 's1')[0].ok).toBe(true)
  let now2 = NOW
  let file2: string | undefined = sub({ id: 'old', at: NOW - 5000 })
  const r2 = rig({ clock: () => now2, control: () => { if (file2 === undefined) throw new Error('ENOENT'); return file2 } })
  await r2.ctl.snapshot(r2.io)
  now2 = NOW - 60 * 60 * 1000
  file2 = sub({ id: 'new', at: now2 - 1000 })
  await r2.ctl.poll(r2.io)
  await flush()
  expect(r2.submits).toEqual(['嗨'])
  expect(ctrlOf(r2, 'new')[0].ok).toBe(true)
})

test('#8736 啟動時控制檔讀不到或寫一半：不算記好，下一輪重讀，舊 submit 不重送', async () => {
  let stage = 0
  const r = rig({ control: () => { if (stage === 0) { stage = 1; throw new Error('暫時讀不到') } if (stage === 1) return '{寫一半'; return sub({ at: NOW - 5000 }) } })
  expect(await r.ctl.snapshot(r.io)).toBe(false)
  stage = 2
  expect(await r.ctl.snapshot(r.io)).toBe(true)
  await r.ctl.poll(r.io)
  await flush()
  expect(r.submits).toEqual([])
  expect(ctrlOf(r, 's1')[0].ok).toBe(false)
  const both = rig({ control: sub({ at: NOW - 5000 }) })
  const [a, b] = await Promise.all([both.ctl.snapshot(both.io), both.ctl.snapshot(both.io)])
  expect([a, b]).toEqual([true, true])
  expect(both.reads.filter(p => p.includes('control')).length).toBe(1)
  await both.ctl.poll(both.io)
  await flush()
  expect(both.submits).toEqual([])
  let sidCalls = 0
  const late = rig({ control: sub({ at: NOW - 5000 }) })
  const lateIo = { ...late.io, sid: async () => (++sidCalls <= 4 ? '' : SID) }
  for (let i = 0; i < 4; i++) expect(await late.ctl.snapshot(lateIo)).toBe(false)
  expect(await late.ctl.snapshot(lateIo)).toBe(true)
  await late.ctl.poll(lateIo)
  await flush()
  expect(late.submits).toEqual([])
  const broken = rig({ control: '{一直壞掉' })
  expect(await broken.ctl.snapshot(broken.io)).toBe(false)
  expect(await broken.ctl.snapshot(broken.io)).toBe(false)
  expect(await broken.ctl.snapshot(broken.io)).toBe(true)
  const absent = rig({ control: () => { throw new Error('讀不到') } })
  expect(await absent.ctl.snapshot(absent.io)).toBe(true)
  let file3: string | undefined
  const once = rig({ control: () => { if (file3 === undefined) throw new Error('ENOENT'); return file3 } })
  await once.ctl.snapshot(once.io)
  file3 = sub()
  await Promise.all([once.ctl.poll(once.io), once.ctl.poll(once.io), once.ctl.poll(once.io)])
  await flush()
  expect(once.submits).toEqual(['嗨'])
})

test('submit 的文字清理後仍認得來信標頭：寄件人不同的 reply=yes 照樣記下追蹤', () => {
  const id = '11111111-2222-3333-4444-555555555555'
  const mail = `[RELAY 來信] trust=owner from=u:3cda66252c34 to=T-乙 id=${id} engine=claude reply=yes\r\n寄件人：擁有者（本人，帳號簽章已驗證，從「Oppo 手機」寄出）\r\n【要回信】回信位址=u:3cda66252c34 信件編號=${id}：在視窗裡直接回答，對方看不到；請用 asn_send 寄回。\r\n做事\u0007\r\n`
  const q = parseControl(sub({ text: mail }), NOW)
  expect(q.kind).toBe('submit')
  const text = (q as { text: string }).text
  expect(text.startsWith('[RELAY 來信]')).toBe(true)
  expect(text.includes('\r')).toBe(false)
  expect(text.endsWith('做事')).toBe(true)
  expect(trackFromText(text, 't1')).toEqual({ turnId: 't1', from: 'u:3cda66252c34', id })
  const no = parseControl(sub({ text: mail.replace('reply=yes', 'reply=no') }), NOW) as { text: string }
  expect(trackFromText(no.text, 't1')).toBeUndefined()
})

test('#3908 submit 只送內文、認信資訊另外帶：解析後交給送出那邊，不合法就拒絕不送', async () => {
  const id = '11111111-2222-3333-4444-555555555555'
  const mail = { from: 'u:3cda66252c34', id }
  expect(parseControl(sub({ text: '幫我看一下', mail }), NOW)).toEqual({ kind: 'submit', id: 's1', text: '幫我看一下', at: NOW - 1000, mail })
  for (const bad of [{ from: '', id }, { from: '有 空格', id }, { from: 'u:x', id: '不是編號' }, { from: 'u:x' }, 'u:x', null]) {
    expect(parseControl(sub({ text: '幫我看一下', mail: bad }), NOW).kind).toBe('reject')
  }
  const r = rig({ control: sub({ text: '幫我看一下', mail }) })
  await r.ctl.poll(r.io)
  await flush()
  expect(r.submits).toEqual(['幫我看一下'])
  expect(r.submitMails).toEqual([mail])
})

test('#4828 認信資訊帶要不要回覆：布林照收、不是布林就拒絕、沒帶也行', async () => {
  const id = '11111111-2222-3333-4444-555555555555'
  for (const reply of [true, false]) {
    const mail = { from: 'u:3cda66252c34', id, reply }
    expect(parseControl(sub({ text: '幫我看一下', mail }), NOW)).toEqual({ kind: 'submit', id: 's1', text: '幫我看一下', at: NOW - 1000, mail })
    const r = rig({ control: sub({ text: '幫我看一下', mail }) })
    await r.ctl.poll(r.io)
    await flush()
    expect(r.submitMails).toEqual([mail])
  }
  for (const reply of ['yes', 1, null]) {
    expect(parseControl(sub({ text: '幫我看一下', mail: { from: 'u:3cda66252c34', id, reply } }), NOW).kind).toBe('reject')
  }
})

const blind = async (want: string, reply: string, models: string[] = ['', '']) => {
  const got: { ok: boolean; detail: string }[] = []
  const logs: string[] = []
  for (const control of [req({ op: 'model', arg: want }), cmd({ command: 'model', args: want })]) {
    const looks = [...models]
    const r = slash(control, reply ? out(reply) : '', { model: () => looks.shift() ?? '' })
    await r.ctl.poll(r.io)
    got.push(r.last().control as { ok: boolean; detail: string })
    logs.push(...r.logs)
  }
  return { got, logs }
}

test('切換模型時讀不到目前是哪個模型、Claude 也沒說換成了：說無法確認，不說已切換，原文寫進 log', async () => {
  for (const models of [['', ''], ['claude-sonnet-5-5', ''], ['', 'claude-opus-5-6']]) {
    const { got, logs } = await blind('claude-opus-9-9', '', models)
    expect(got.map(c => [c.ok, c.detail])).toEqual([[false, '無法確認有沒有切換模型'], [false, '無法確認有沒有切換模型']])
    expect(logs.filter(l => l.includes('無法確認有沒有切換模型') && l.includes('（空）')).length).toBe(2)
  }
  const why = 'Unable to validate model: gpt-5 was not found'
  const { got, logs } = await blind('gpt-5', why)
  for (const c of got) expect(c).toMatchObject({ ok: false, detail: `無法確認有沒有切換模型，Claude 說：${why}` })
  expect(logs.filter(l => l.includes(why)).length).toBe(2)
})

test('切換模型讀得到換完的模型、但沒變也沒聽到 Claude 說什麼、又認不出要的是哪一家：說無法確認', async () => {
  const { got } = await blind('gpt-5', '', ['claude-opus-5-6', 'claude-opus-5-6'])
  for (const c of got) expect(c).toMatchObject({ ok: false, detail: '無法確認有沒有切換模型' })
})

test('切換模型前讀不到、但 Claude 說換成了，或換完就是要的那個：照舊說已切換；換完是別家：說沒有切換', async () => {
  for (const c of (await blind('haiku', 'Set model to Haiku 5.5')).got) expect(c).toMatchObject({ ok: true, detail: '已切換模型為 haiku' })
  const [op, slashed] = (await blind('haiku', '', ['', 'claude-haiku-5-5'])).got
  expect(op).toMatchObject({ ok: true, detail: '已切換模型為 haiku' })
  expect(slashed).toMatchObject({ ok: true, detail: '已切換模型為 claude-haiku-5-5' })
  for (const c of (await blind('haiku', '', ['', 'claude-sonnet-5-5'])).got) expect(c).toMatchObject({ ok: false, detail: '沒有切換模型（目前還是 claude-sonnet-5-5）' })
})
