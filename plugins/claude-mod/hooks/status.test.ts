import { expect, test } from 'claude-code/testing'
import { safeToolName, buildStatus, createStatus, cronDetail, finalState, HEARTBEAT_BUSY_MS, HEARTBEAT_MS, MAX_TASKS, questionDetail, statusPath, taskDetail, taskEntries, taskList, agentRun, agentsWithin, AGENT_LIST_MS } from './status'

// 假引擎：env.get 給家目錄、fs.read 給 plugin.json、fs.write 收進 writes（可設成失敗）
type StatusDoc0 = { waitingTool?: string; detail?: string }
const SID = 'sess-1'
const PATH = 'C:/Users/u/.asn/status/sess-1.json'
type Doc = { sessionId: string; state: string; detail: string; at: number; turnId: string; plugin: string; tasks?: { id: string; desc: string; kind?: string; st: string }[] }

const rig = async ($: any, on: any, opts: { failWrite?: boolean } = {}) => {
  const writes: { path: string; doc: Doc }[] = []
  on('env.get', () => ({ value: 'C:/Users/u' }) as never)
  on('session.id', () => ({ value: SID }) as never)
  on('fs.read', () => ({ value: JSON.stringify({ name: 'asn', version: '9.8.7' }) }) as never)
  on('fs.write', (_: unknown, e: { path: string; text: string }) => {
    if (opts.failWrite) throw new Error('EACCES')
    writes.push({ path: e.path, doc: JSON.parse(e.text) })
    return { value: undefined } as never
  })
  on('tool.register', () => ({ value: { tool: 'mcp__asn__asn_send' } }) as never)
  on('session.start', (_: unknown, e: { cwd: string }) => ({ cwd: e.cwd }))
  on('turn.start', (_: unknown, e: { turnId: string }) => ({ turnId: e.turnId }))
  on('turn.complete', () => ({ text: '' }))
  on('session.end', () => ({ sessionId: SID }) as never)
  on('classic.Stop', () => ({}) as never)
  on('ui.log', () => ({ value: undefined }) as never)
  on('tool.call', () => ({ result: 'ok' }))
  // 寫檔在 hook 背後的鏈上跑：讓出幾輪等它落地
  const flush = async () => {
    for (let i = 0; i < 40; i++) await Promise.resolve()
    await new Promise(r => setTimeout(r, 20))
  }
  const last = () => writes[writes.length - 1]?.doc
  return { writes, flush, last }
}
const start = ($: any) => $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })

test('純函式：路徑、內容、詳情字串、最終狀態', () => {
  expect(statusPath('C:\\Users\\u\\', 'a')).toBe('C:\\Users\\u/.asn/status/a.json')
  expect(buildStatus({ sessionId: 'a', state: 'busy', turnId: 't', version: '1.2.3' }, 5)).toEqual({
    sessionId: 'a', state: 'busy', detail: '', at: 5, turnId: 't', plugin: 'asn@1.2.3',
  })
  expect(questionDetail({ questions: [{ question: 'x'.repeat(100) }] })).toBe(`AskUserQuestion：${'x'.repeat(80)}`)
  expect(cronDetail([{ schedule: '20 13 22 10 *', recurring: false }])).toBe('ScheduleWakeup 13:20')
  expect(cronDetail([{ schedule: '*/5 * * * *', recurring: true }, { recurring: true }])).toBe('排程 2 件')
  expect(finalState('answer', undefined)).toEqual({ state: 'idle', detail: '' })
  expect(finalState('aborted', { background_tasks: [{}] }).detail).toBe('中斷')
  expect(finalState('error', undefined).detail).toBe('出錯')
})

test('權限框的工具名：有寫才清，清掉後其他欄位照舊', async ($, on) => {
  const r = await rig($, on)
  await start($)
  await $.turn.start({ text: 'hi', turnId: 't1' })
  await r.flush()
  const st = createStatus()
  const writes: StatusDoc0[] = []
  const io = { home: async () => 'C:/Users/u', read: async () => '{"version":"1"}', write: async (_p: string, d: string) => { writes.push(JSON.parse(d)) }, sid: () => SID, root: 'R', log: () => {} }
  await st.write(io as never, 'busy', '做事中')
  await st.clearWaitingTool(io as never)
  expect(writes.length).toBe(1)
  await st.setWaitingTool(io as never, 'Bash')
  expect(writes.at(-1)?.waitingTool).toBe('Bash')
  await st.setWaitingTool(io as never, 'rm -rf /')
  expect(writes.at(-1)?.waitingTool).toBe('Bash')
  await st.clearWaitingTool(io as never)
  expect(writes.at(-1)?.waitingTool).toBeUndefined()
  expect(writes.at(-1)?.detail).toBe('做事中')
})

test('工具名只收一般字元', () => {
  expect(safeToolName('Bash')).toBe('Bash')
  expect(safeToolName('mcp__asn__asn_send')).toBe('mcp__asn__asn_send')
  for (const bad of ['', 'rm -rf /', 'a\nb', 1, undefined, 'x'.repeat(81)]) expect(safeToolName(bad)).toBeUndefined()
})

test('turn.start→busy（記 turnId、帶版本）、session.start→idle', async ($, on) => {
  const r = await rig($, on)
  await start($)
  await r.flush()
  expect(r.writes[0].path.replace(/\\/g, '/').endsWith(PATH)).toBe(true)
  expect(r.last()?.state).toBe('idle')
  await $.turn.start({ text: 'hi', turnId: 't1' })
  await r.flush()
  expect(r.last()).toMatchObject({ sessionId: SID, state: 'busy', turnId: 't1', plugin: 'asn@9.8.7' })
  expect(typeof r.last()?.at).toBe('number')
})

test('AskUserQuestion：waiting_user（問題前 80 字）→ 回來後 busy，且不改動工具呼叫', async ($, on) => {
  const r = await rig($, on)
  await start($)
  await $.turn.start({ text: 'hi', turnId: 't1' })
  const q = 'Q'.repeat(120)
  const out = await $.tool.call({ tool: 'AskUserQuestion', questions: [{ question: q, header: 'h', options: [], multiSelect: false }] } as never)
  await r.flush()
  expect(out.deny).toBeUndefined()
  expect(typeof (out as { result: unknown }).result).toBe('string')
  const seq = r.writes.map(w => w.doc.state)
  expect(seq.slice(-2)).toEqual(['waiting_user', 'busy'])
  expect(r.writes.find(w => w.doc.state === 'waiting_user')?.doc.detail).toBe(`AskUserQuestion：${'Q'.repeat(80)}`)
  expect((r.writes.find(w => w.doc.state === 'waiting_user')?.doc as { prompt?: unknown }).prompt).toEqual({ question: 'Q'.repeat(120), options: [] })
  expect((r.writes[r.writes.length - 1].doc as { prompt?: unknown }).prompt).toBeUndefined()
})

test('turn.complete 沒有背景／排程→idle', async ($, on) => {
  const r = await rig($, on)
  await start($)
  await $.turn.start({ text: 'hi', turnId: 't1' })
  await $.classic.Stop({ stop_hook_active: false, background_tasks: [], session_crons: [] } as never)
  await $.turn.complete({ answer: 'ok', durationMs: 1, isAborted: false, turnId: 't1', reason: 'answer' })
  await r.flush()
  expect(r.last()).toMatchObject({ state: 'idle', detail: '', turnId: 't1' })
})

test('有 background_tasks→background（Stop 先到）', async ($, on) => {
  const r = await rig($, on)
  await start($)
  await $.turn.start({ text: 'hi', turnId: 't1' })
  await $.classic.Stop({ stop_hook_active: false, background_tasks: [{ id: '1' }, { id: '2' }], session_crons: [] } as never)
  await $.turn.complete({ answer: 'ok', durationMs: 1, isAborted: false, turnId: 't1', reason: 'answer' })
  await r.flush()
  expect(r.last()).toMatchObject({ state: 'background', detail: '背景工作 2 件' })
  expect(r.last()?.tasks).toEqual([{ id: '1', desc: '', st: 'run' }, { id: '2', desc: '', st: 'run' }])
})

// background_tasks 每筆的欄位（Claude Code 型別 BackgroundTaskSummary）：id、type、status、description，shell 才有 command（不存）
test('背景工作列表：只取 id／說明／類型，不存指令，壞格式略過、說明截斷遮金鑰', () => {
  const long = '跑'.repeat(100)
  const out = taskList([
    { id: 'b1', type: 'shell', status: 'running', description: 'npm  test\n  全套', command: 'curl -H "Authorization: Bearer sk-abcdefghijklmnopqrstuvwxyz" x' },
    { id: 'b2', type: 'subagent', status: 'running', description: long, agent_type: 'Explore' },
    { id: 'b3', type: 'monitor', description: 'token=hunter2hunter2 跑看看 ghp_0123456789abcdefABCDEF' },
    null, 'str', 42, [], { id: 7, description: 8, type: { x: 1 } },
    { id: '../../x', description: '路徑符號的代號不收' },
    { type: 'workflow', name: 'w', description: '沒有代號也列' },
  ])
  expect(out[0]).toEqual({ id: 'b1', desc: 'npm test 全套', kind: 'shell', st: 'run' })
  expect(JSON.stringify(out)).not.toContain('curl')
  expect(JSON.stringify(out)).not.toContain('sk-abc')
  expect(out[1].desc).toBe(`${'跑'.repeat(60)}…`)
  expect(out[1].kind).toBe('subagent')
  expect(out[2].desc).not.toContain('hunter2')
  expect(out[2].desc).not.toContain('ghp_0123')
  expect(out[2].desc).toContain('跑看看')
  expect(out.slice(3)).toEqual([{ id: '', desc: '路徑符號的代號不收', st: 'run' }, { id: '', desc: '沒有代號也列', kind: 'workflow', st: 'run' }])
  expect(taskList(Array.from({ length: 50 }, (_, i) => ({ id: `t${i}`, description: 'x' }))).length).toBe(MAX_TASKS)
  expect(taskList(undefined as never)).toEqual([])
  expect(taskList('壞' as never)).toEqual([])
})

// #1368：子代理／teammate 的在跑／閒置看 $.agent.list()；background_tasks 其餘一律算在跑
const BG = [
  { id: 'a1', type: 'subagent', status: 'running', description: '查資料' },
  { id: 'tsk-9', type: 'teammate', status: 'running', description: '隊友' },
  { id: 'b1', type: 'shell', status: 'running', description: '建置' },
  { id: 'm1', type: 'monitor', status: 'running', description: '看日誌' },
]
const AGENTS = [
  { id: 'a1', description: '查資料', type: 'Explore', status: 'running' },
  { id: 'r-7', teammateId: 'tm-7', description: '隊友', type: 'teammate', status: 'idle', name: 'bob' },
  { id: 'a2', description: '等核准', type: 'general-purpose', status: 'waiting' },
  { id: 'a3', description: '排隊中', type: 'general-purpose', status: 'pending' },
  { id: 'a4', description: '做完了', type: 'general-purpose', status: 'completed' },
  { id: 'a5', description: '失敗', type: 'general-purpose', status: 'failed' },
  { id: 'a6', description: '被停掉', type: 'general-purpose', status: 'killed' },
]

test('子代理狀態：running／waiting／pending 在跑、idle 閒置、completed／failed／killed 不列；沒看過的值算在跑並記一筆', () => {
  const seen: string[] = []
  const note = (s: string) => void seen.push(s)
  for (const s of ['running', 'waiting', 'pending']) expect(agentRun(s, note)).toBe('run')
  expect(agentRun('idle', note)).toBe('idle')
  for (const s of ['completed', 'failed', 'killed']) expect(agentRun(s, note)).toBe('gone')
  expect(seen).toEqual([])
  expect(agentRun('sleepy', note)).toBe('run')
  expect(agentRun(undefined, note)).toBe('run')
  expect(seen.length).toBe(2)
  expect(seen[0]).toContain('sleepy')
})

test('agent.list 正常：running／waiting／idle／completed 混合，background_tasks 的子代理與 teammate 改由它涵蓋、不重複計數', () => {
  const f = finalState('answer', { background_tasks: BG, agents: AGENTS })
  // 在跑：a1、a2、a3（agent.list）＋ b1、m1（background_tasks 其餘）＝5；閒置：r-7＝1；a4～a6 不列
  expect(f.state).toBe('background')
  expect(f.detail).toBe('背景工作 5 件・閒置 1 件')
  expect(f.tasks?.map(t => [t.id, t.st])).toEqual([['a1', 'run'], ['a2', 'run'], ['a3', 'run'], ['b1', 'run'], ['m1', 'run'], ['r-7', 'idle']])
  expect(f.tasks?.find(t => t.id === 'a1')?.kind).toBe('Explore')
  expect(JSON.stringify(f.tasks)).not.toContain('tsk-9')
  expect(taskDetail(taskEntries(BG, AGENTS))).toBe('背景工作 5 件・閒置 1 件')
})

test('agent.list 回 idle 的子代理：不會同時又被 background_tasks 算進在跑', () => {
  const f = finalState('answer', { background_tasks: [{ id: 'a1', type: 'subagent', status: 'running', description: '查資料' }], agents: [{ id: 'a1', description: '查資料', type: 'Explore', status: 'idle' }] })
  expect(f).toEqual({ state: 'background', detail: '背景工作 0 件・閒置 1 件', tasks: [{ id: 'a1', desc: '查資料', kind: 'Explore', st: 'idle' }] })
})

test('拿不到 agent.list：background_tasks 全部算在跑（子代理、teammate 也不扣），件數不為 0', () => {
  const f = finalState('answer', { background_tasks: BG })
  expect(f.detail).toBe('背景工作 4 件')
  expect(f.tasks?.every(t => t.st === 'run')).toBe(true)
  expect(f.tasks?.map(t => t.id)).toEqual(['a1', 'tsk-9', 'b1', 'm1'])
  // agent.list 拿到了但兩邊對不上（合起來一件都沒有）：也退回，不顯示 0 件
  expect(finalState('answer', { background_tasks: [{ id: 'a1', type: 'subagent', status: 'running' }], agents: [] }).detail).toBe('背景工作 1 件')
  // background_tasks 是空的：不管 agent.list 說什麼都不是 background（state 判斷不變）
  expect(finalState('answer', { background_tasks: [], agents: [{ id: 'x', status: 'idle' }] }).state).toBe('idle')
})

test('取 agent.list：正常回陣列；丟錯、不存在、逾時、格式不對都退回並記原因', async () => {
  const notes: string[] = []
  const note = (s: string) => void notes.push(s)
  const never = () => new Promise<never>(() => undefined)
  expect(await agentsWithin(async () => AGENTS, never, note)).toEqual(AGENTS)
  expect(await agentsWithin(async () => AGENTS, () => Promise.reject(new Error('沒有計時')), note)).toEqual(AGENTS)
  expect(await agentsWithin(() => Promise.reject(new Error('refused')), never, note)).toBeUndefined()
  expect(await agentsWithin(() => (undefined as unknown as { list: () => unknown }).list(), never, note)).toBeUndefined()
  expect(await agentsWithin(never, async () => undefined, note)).toBeUndefined()
  expect(await agentsWithin(async () => ({ x: 1 }), never, note)).toBeUndefined()
  expect(notes.length).toBe(4)
  expect(notes[0]).toContain('refused')
  expect(notes[2]).toContain('逾時')
  expect(AGENT_LIST_MS).toBe(300)
})

test('Stop 時 agent.list 正常：狀態檔寫出在跑／閒置分開的件數', async ($, on) => {
  const r = await rig($, on)
  on('agent.list', () => ({ value: AGENTS }) as never)
  await start($)
  await $.turn.start({ text: 'hi', turnId: 't1' })
  await $.classic.Stop({ stop_hook_active: false, background_tasks: BG, session_crons: [] } as never)
  await $.turn.complete({ answer: 'ok', durationMs: 1, isAborted: false, turnId: 't1', reason: 'answer' })
  await r.flush()
  expect(r.last()).toMatchObject({ state: 'background', detail: '背景工作 5 件・閒置 1 件' })
  expect(r.last()?.tasks?.filter(t => t.st === 'idle').map(t => t.id)).toEqual(['r-7'])
})

test('Stop 時 agent.list 丟錯：退回 background_tasks 全部算在跑', async ($, on) => {
  const r = await rig($, on)
  on('agent.list', () => {
    throw new Error('壞了')
  })
  await start($)
  await $.turn.start({ text: 'hi', turnId: 't1' })
  await $.classic.Stop({ stop_hook_active: false, background_tasks: BG, session_crons: [] } as never)
  await $.turn.complete({ answer: 'ok', durationMs: 1, isAborted: false, turnId: 't1', reason: 'answer' })
  await r.flush()
  expect(r.last()).toMatchObject({ state: 'background', detail: '背景工作 4 件' })
  expect(r.last()?.tasks?.every(t => t.st === 'run')).toBe(true)
})

test('Stop 時 agent.list 逾時：不卡住，退回 background_tasks 全部算在跑', async ($, on) => {
  const r = await rig($, on)
  on('agent.list', () => new Promise(() => undefined) as never)
  on('clock.sleep', () => ({ value: undefined }) as never)
  await start($)
  await $.turn.start({ text: 'hi', turnId: 't1' })
  await $.classic.Stop({ stop_hook_active: false, background_tasks: BG, session_crons: [] } as never)
  await $.turn.complete({ answer: 'ok', durationMs: 1, isAborted: false, turnId: 't1', reason: 'answer' })
  await r.flush()
  expect(r.last()).toMatchObject({ state: 'background', detail: '背景工作 4 件' })
})

test('取 agent.list：sleep 和 list 都不回時，setTimeout 上限照樣有效', async () => {
  const notes: string[] = []
  const never = () => new Promise<never>(() => undefined)
  const t0 = Date.now()
  expect(await agentsWithin(never, never, s => void notes.push(s))).toBeUndefined()
  const took = Date.now() - t0
  expect(took >= AGENT_LIST_MS - 20).toBe(true)
  expect(took < AGENT_LIST_MS + 1000).toBe(true)
  expect(notes.length).toBe(1)
  expect(notes[0]).toContain('逾時')
})

test('agent.list 涵蓋得比 background_tasks 少：差額補算成在跑，不會被吃掉', () => {
  // background_tasks 有子代理 a1、a9 與 teammate tsk-9（3 筆）；agent.list 只列得出 a1（閒置）與 a8（已結束，不算）→ 差 2 筆
  const bg = [
    { id: 'a1', type: 'subagent', status: 'running', description: '查資料' },
    { id: 'a9', type: 'subagent', status: 'running', description: '漏列的' },
    { id: 'tsk-9', type: 'teammate', status: 'running', description: '隊友' },
    { id: 'b1', type: 'shell', status: 'running', description: '建置' },
  ]
  const agents = [
    { id: 'a1', description: '查資料', type: 'Explore', status: 'idle' },
    { id: 'a8', description: '做完了', type: 'Explore', status: 'completed' },
  ]
  const f = finalState('answer', { background_tasks: bg, agents })
  // 在跑：補的 a9、tsk-9（id 不在 agent.list 裡的優先）＋ shell b1＝3；閒置：a1＝1
  expect(f.detail).toBe('背景工作 3 件・閒置 1 件')
  expect(f.tasks?.map(t => [t.id, t.st])).toEqual([['a9', 'run'], ['tsk-9', 'run'], ['b1', 'run'], ['a1', 'idle']])
  // 差額不夠用 id 對不上的補時，拿其餘的補：background_tasks 2 筆子代理，agent.list 全部已結束
  const g = finalState('answer', { background_tasks: [{ id: 'a1', type: 'subagent' }, { id: 'a2', type: 'subagent' }], agents: [{ id: 'a1', status: 'completed' }, { id: 'a2', status: 'killed' }] })
  expect(g.detail).toBe('背景工作 2 件')
  // agent.list 涵蓋得夠多時不補
  expect(finalState('answer', { background_tasks: [{ id: 'a1', type: 'subagent' }], agents: [{ id: 'x1', status: 'running' }, { id: 'x2', status: 'idle' }] }).detail).toBe('背景工作 1 件・閒置 1 件')
})

test('沒有背景工作時（background_tasks 空）不呼叫 agent.list', async ($, on) => {
  const r = await rig($, on)
  let calls = 0
  on('agent.list', () => {
    calls++
    return { value: [{ id: 'a1', status: 'idle' }] } as never
  })
  await start($)
  await $.turn.start({ text: 'hi', turnId: 't1' })
  await $.classic.Stop({ stop_hook_active: false, background_tasks: [], session_crons: [] } as never)
  await $.turn.complete({ answer: 'ok', durationMs: 1, isAborted: false, turnId: 't1', reason: 'answer' })
  await r.flush()
  expect(calls).toBe(0)
  expect(r.last()?.state).toBe('idle')
  // 對照：有背景工作時才會呼叫
  await $.turn.start({ text: 'again', turnId: 't2' })
  await $.classic.Stop({ stop_hook_active: false, background_tasks: [{ id: 'b1', type: 'shell', status: 'running' }], session_crons: [] } as never)
  await $.turn.complete({ answer: 'ok', durationMs: 1, isAborted: false, turnId: 't2', reason: 'answer' })
  await r.flush()
  expect(calls).toBe(1)
})

test('背景工作列表：寫進狀態檔、心跳與控制結果都保留、下一輪沒有就拿掉', async ($, on) => {
  const r = await rig($, on)
  await start($)
  await $.turn.start({ text: 'hi', turnId: 't1' })
  await $.classic.Stop({ stop_hook_active: false, background_tasks: [{ id: 'b1', type: 'shell', status: 'running', description: '建置', command: 'cargo build' }], session_crons: [] } as never)
  await $.turn.complete({ answer: 'ok', durationMs: 1, isAborted: false, turnId: 't1', reason: 'answer' })
  await r.flush()
  expect(r.last()).toMatchObject({ state: 'background', detail: '背景工作 1 件', tasks: [{ id: 'b1', desc: '建置', kind: 'shell', st: 'run' }] })
  await $.turn.start({ text: 'again', turnId: 't2' })
  await r.flush()
  expect(r.last()?.tasks).toBeUndefined()
  await $.classic.Stop({ stop_hook_active: false, background_tasks: [], session_crons: [] } as never)
  await $.turn.complete({ answer: 'ok', durationMs: 1, isAborted: false, turnId: 't2', reason: 'answer' })
  await r.flush()
  expect(r.last()).toMatchObject({ state: 'idle' })
  expect(r.last()?.tasks).toBeUndefined()
})

test('背景工作列表：控制結果重寫時保留 tasks', async () => {
  const writes: Record<string, unknown>[] = []
  const io = { home: async () => 'C:/Users/u', sid: async () => SID, read: async () => '{}', write: async (_p: string, t: string) => void writes.push(JSON.parse(t)), log: () => undefined, root: '/r' }
  const st = createStatus(() => 1)
  st.turnStart(io, 't1')
  st.stop(io, { background_tasks: [{ id: 'b1', description: '跑測試' }] })
  st.turnComplete(io, 'answer')
  await st.setControl(io, { id: 'c1', ok: true, detail: '好' })
  expect(writes[writes.length - 1]).toMatchObject({ state: 'background', tasks: [{ id: 'b1', desc: '跑測試' }], control: { id: 'c1' } })
})

test('有 session_crons→scheduled（Stop 晚到也會覆蓋 turn.complete 先寫的 idle）', async ($, on) => {
  const r = await rig($, on)
  await start($)
  await $.turn.start({ text: 'hi', turnId: 't1' })
  await $.turn.complete({ answer: 'ok', durationMs: 1, isAborted: false, turnId: 't1', reason: 'answer' })
  await r.flush()
  expect(r.last()?.state).toBe('idle')
  await $.classic.Stop({
    stop_hook_active: false,
    background_tasks: [],
    session_crons: [{ id: 'c', schedule: '20 13 22 10 *', recurring: false, prompt: 'p' }],
  } as never)
  await r.flush()
  expect(r.last()).toMatchObject({ state: 'scheduled', detail: 'ScheduleWakeup 13:20' })
})

test('aborted／error→idle 並註明，不看 Stop 的背景資料', async ($, on) => {
  const r = await rig($, on)
  await start($)
  await $.turn.start({ text: 'hi', turnId: 't1' })
  await $.classic.Stop({ stop_hook_active: false, background_tasks: [{ id: '1' }] } as never)
  await $.turn.complete({ answer: '', durationMs: 1, isAborted: true, turnId: 't1', reason: 'aborted' })
  await r.flush()
  expect(r.last()).toMatchObject({ state: 'idle', detail: '中斷' })
  await $.turn.start({ text: 'again', turnId: 't2' })
  await $.turn.complete({ answer: '', durationMs: 1, isAborted: false, turnId: 't2', reason: 'error' })
  await r.flush()
  expect(r.last()).toMatchObject({ state: 'idle', detail: '出錯', turnId: 't2' })
})

test('子代理輪次不寫檔', async ($, on) => {
  const r = await rig($, on)
  await start($)
  await r.flush()
  const before = r.writes.length
  await $.turn.start({ text: 'sub', turnId: 'ts', agentId: 'agent-1' })
  await $.turn.complete({ answer: 'x', durationMs: 1, isAborted: false, turnId: 'ts', agentId: 'agent-1', reason: 'answer' })
  await $.tool.call({ tool: 'AskUserQuestion', agentId: 'agent-1', questions: [{ question: 'q', header: 'h', options: [], multiSelect: false }] } as never)
  await r.flush()
  expect(r.writes.length).toBe(before)
})

test('session.end→寫 idle／已結束（引擎沒有刪檔）', async ($, on) => {
  const r = await rig($, on)
  await start($)
  await $.turn.start({ text: 'hi', turnId: 't1' })
  await $.session.end({ reason: 'other', sessionId: SID, resume: {} } as never)
  expect(r.last()).toMatchObject({ state: 'idle', detail: '已結束' })
})

test('寫檔失敗不拋錯、事件照常通過', async ($, on) => {
  const r = await rig($, on, { failWrite: true })
  await start($)
  const t = await $.turn.start({ text: 'hi', turnId: 't1' })
  expect(t.turnId).toBe('t1')
  const out = await $.tool.call({ tool: 'AskUserQuestion', questions: [{ question: 'q', header: 'h', options: [], multiSelect: false }] } as never)
  expect(out.deny).toBeUndefined()
  await $.turn.complete({ answer: 'ok', durationMs: 1, isAborted: false, turnId: 't1', reason: 'answer' })
  await $.session.end({ reason: 'other', sessionId: SID, resume: {} } as never)
  await r.flush()
  expect(r.writes.length).toBe(0)
})

// 心跳：不經引擎，直接用假時鐘驅動 createStatus
test('心跳：狀態沒變、超過 5 分鐘才重寫 at，其餘欄位照舊', async () => {
  let now = 1_000_000
  const writes: { path: string; doc: Record<string, unknown> }[] = []
  const io = {
    home: async () => 'C:/Users/u',
    sid: async () => SID,
    read: async () => JSON.stringify({ version: '9.8.7' }),
    write: async (p: string, t: string) => void writes.push({ path: p, doc: JSON.parse(t) }),
    log: () => undefined,
    root: '/root',
    model: async () => 'opus',
  }
  const st = createStatus(() => now)
  await st.write(io, 'waiting_user', '等你回答')
  await st.heartbeat(io)
  expect(writes.length).toBe(1)
  now += HEARTBEAT_MS - 1
  await st.heartbeat(io)
  expect(writes.length).toBe(1)
  now += 1
  await st.heartbeat(io)
  expect(writes.length).toBe(2)
  expect(writes[1].path).toBe(writes[0].path)
  expect(writes[1].doc).toMatchObject({ state: 'waiting_user', detail: '等你回答', model: 'opus', at: now })
  await st.heartbeat(io)
  expect(writes.length).toBe(2)
})

// #2705 A：長回合中途用量從 60% 長到 91%，狀態檔以前一直停在開頭那個數字（心跳只換 at），橋看不到快滿了
const usageOf = (percent: number) => ({ context: { tokens: percent * 10, window: 1000, percent } })
function beatRig(start: number, percent: { v: number }, opt: { usageFails?: () => boolean } = {}) {
  const t = { now: start }
  const writes: { path: string; doc: Record<string, unknown> }[] = []
  const io = {
    home: async () => 'C:/Users/u',
    sid: async () => SID,
    read: async () => JSON.stringify({ version: '9.8.7' }),
    write: async (p: string, text: string) => void writes.push({ path: p, doc: JSON.parse(text) }),
    log: () => undefined,
    root: '/root',
    usage: async () => {
      if (opt.usageFails?.()) throw new Error('usage 讀不到')
      return usageOf(percent.v)
    },
  }
  return { t, writes, io, st: createStatus(() => t.now) }
}

test('#2705 心跳：忙碌時每 30 秒重寫，上下文用量跟著重讀（長回合中途從 60% 漲到 91%）', async () => {
  const percent = { v: 60 }
  const r = beatRig(5_000_000, percent)
  await r.st.write(r.io, 'busy', '')
  expect(r.writes[0].doc).toMatchObject({ state: 'busy', context: { percent: 60 }, ctxAt: 5_000_000 })
  // 忙碌的回合一直沒結束：用量在長
  percent.v = 91
  r.t.now += HEARTBEAT_BUSY_MS - 1
  await r.st.heartbeat(r.io)
  expect(r.writes.length).toBe(1)
  r.t.now += 1
  await r.st.heartbeat(r.io)
  expect(r.writes.length).toBe(2)
  expect(r.writes[1].doc).toMatchObject({ state: 'busy', at: r.t.now, context: { percent: 91 }, ctxAt: r.t.now })
  // 再過 30 秒壓縮了，用量掉下來：狀態檔跟著掉，不會停在 91
  percent.v = 20
  r.t.now += HEARTBEAT_BUSY_MS
  await r.st.heartbeat(r.io)
  expect(r.writes[2].doc).toMatchObject({ context: { percent: 20 }, ctxAt: r.t.now })
})

test('#2705 心跳：不是忙碌時仍是每 5 分鐘，用量也在那時重讀', async () => {
  const percent = { v: 40 }
  const r = beatRig(7_000_000, percent)
  await r.st.write(r.io, 'idle', '')
  percent.v = 45
  r.t.now += HEARTBEAT_BUSY_MS * 3
  await r.st.heartbeat(r.io)
  expect(r.writes.length).toBe(1)
  r.t.now = 7_000_000 + HEARTBEAT_MS
  await r.st.heartbeat(r.io)
  expect(r.writes.length).toBe(2)
  expect(r.writes[1].doc).toMatchObject({ state: 'idle', context: { percent: 45 }, ctxAt: r.t.now })
})

test('#2705 心跳：用量重讀不到就不寫那一欄，不拿上次的數字冒充現在的', async () => {
  const percent = { v: 88 }
  let fail = false
  const r = beatRig(9_000_000, percent, { usageFails: () => fail })
  await r.st.write(r.io, 'busy', '做事中')
  expect(r.writes[0].doc.context).toMatchObject({ percent: 88 })
  fail = true
  r.t.now += HEARTBEAT_BUSY_MS
  await r.st.heartbeat(r.io)
  expect(r.writes.length).toBe(2)
  expect(r.writes[1].doc).toMatchObject({ state: 'busy', detail: '做事中', at: r.t.now })
  expect(r.writes[1].doc.context).toBeUndefined()
  expect(r.writes[1].doc.ctxAt).toBeUndefined()
})

test('#2705 寫檔記的讀取時間是讀用量之前的時刻，不是之後（寧可早、不可晚）', async () => {
  const percent = { v: 70 }
  const r = beatRig(3_000_000, percent)
  const slow = { ...r.io, usage: async () => { r.t.now += 7; return usageOf(70) } }
  await r.st.write(slow, 'idle', '')
  expect(r.writes[0].doc).toMatchObject({ at: 3_000_007, ctxAt: 3_000_000 })
})

test('#2705 沒有用量就沒有讀取時間；buildStatus 給了用量卻沒給時間，讀取時間用寫檔時間', () => {
  expect(buildStatus({ sessionId: 'a', state: 'idle', turnId: 't', version: '1' }, 9)).not.toHaveProperty('ctxAt')
  expect(buildStatus({ sessionId: 'a', state: 'idle', turnId: 't', version: '1' }, 9, { context: { used: 1, limit: 2, percent: 50 } })).toMatchObject({ ctxAt: 9 })
  expect(buildStatus({ sessionId: 'a', state: 'idle', turnId: 't', version: '1' }, 9, { context: { used: 1, limit: 2, percent: 50 }, contextAt: 4 })).toMatchObject({ ctxAt: 4 })
})

test('心跳：還沒寫過狀態就不寫；寫入失敗不拋錯', async () => {
  let now = 0
  const writes: unknown[] = []
  const io = {
    home: async () => 'C:/Users/u',
    sid: async () => SID,
    read: async () => JSON.stringify({ version: '9.8.7' }),
    write: async (_p: string, t: string) => {
      writes.push(JSON.parse(t))
      throw new Error('EACCES')
    },
    log: () => undefined,
    root: '/root',
  }
  const st = createStatus(() => now)
  await st.heartbeat(io)
  expect(writes.length).toBe(0)
  now = 0
  await st.write(io, 'idle', '')
  now = 10 * 60 * 1000
  await st.heartbeat(io)
  expect(writes.length).toBe(1)
})

test('#5233 區段結果寫進狀態檔，之後的寫檔照舊保留，說明截到 200 字', async () => {
  const writes: { segment?: { id?: string; ok: boolean; detail: string; at: number }; state: string }[] = []
  const io = { home: async () => 'C:/Users/u', read: async () => '{"version":"1"}', write: async (_p: string, d: string) => { writes.push(JSON.parse(d)) }, sid: () => SID, root: 'R', log: () => {} }
  const st = createStatus(() => 1234)
  await st.write(io as never, 'busy', '')
  expect(writes.at(-1)?.segment).toBeUndefined()
  await st.setSegment(io as never, { id: '11111111-2222-3333-4444-555555555555', ok: false, detail: `區段沒寄出：${'x'.repeat(300)}` })
  expect(writes.at(-1)?.segment?.ok).toBe(false)
  expect(writes.at(-1)?.segment?.id).toBe('11111111-2222-3333-4444-555555555555')
  expect(writes.at(-1)?.segment?.at).toBe(1234)
  expect([...(writes.at(-1)?.segment?.detail ?? '')].length).toBeLessThanOrEqual(201)
  await st.write(io as never, 'idle', '')
  expect(writes.at(-1)?.segment?.ok).toBe(false)
  await st.setSegment(io as never, { ok: true, detail: '區段已寄出' })
  expect(writes.at(-1)?.segment).toEqual({ ok: true, detail: '區段已寄出', at: 1234 })
})

const effortOf = (doc: unknown) => (doc as { effort?: unknown } | undefined)?.effort
const stopWith = ($: any, extra: Record<string, unknown>) => $.classic.Stop({ stop_hook_active: false, background_tasks: [], session_crons: [], ...extra } as never)
const finish = ($: any, turnId: string) => $.turn.complete({ answer: 'ok', durationMs: 1, isAborted: false, turnId, reason: 'answer' })

test('#6462 思考強度：掛鉤輸入帶 effort.level 就寫進狀態檔，下一輪忙碌時也在，換檔位跟著換', async ($, on) => {
  const r = await rig($, on)
  await start($)
  await $.turn.start({ text: 'hi', turnId: 't1' })
  await r.flush()
  expect(r.last()).not.toHaveProperty('effort')
  await stopWith($, { effort: { level: 'high' } })
  await finish($, 't1')
  await r.flush()
  expect(r.last()).toMatchObject({ state: 'idle', effort: 'high' })
  await $.turn.start({ text: 'again', turnId: 't2' })
  await r.flush()
  expect(r.last()).toMatchObject({ state: 'busy', turnId: 't2', effort: 'high' })
  await stopWith($, { effort: { level: 'xhigh' } })
  await finish($, 't2')
  await r.flush()
  expect(r.last()).toMatchObject({ state: 'idle', effort: 'xhigh' })
})

test('#6462 思考強度：turn.complete 先寫、Stop 晚到也補得上', async ($, on) => {
  const r = await rig($, on)
  await start($)
  await $.turn.start({ text: 'hi', turnId: 't1' })
  await finish($, 't1')
  await r.flush()
  expect(r.last()).not.toHaveProperty('effort')
  await stopWith($, { effort: { level: 'max' } })
  await r.flush()
  expect(r.last()).toMatchObject({ state: 'idle', effort: 'max' })
})

test('#6462 思考強度：舊版 Claude 沒有這個值、不是字串或太長，就沒有這一欄', async ($, on) => {
  const r = await rig($, on)
  await start($)
  for (const [i, extra] of [{}, { effort: undefined }, { effort: null }, { effort: 'high' }, { effort: {} }, { effort: { level: 3 } }, { effort: { level: '' } }, { effort: { level: 'x'.repeat(33) } }].entries()) {
    await $.turn.start({ text: 'hi', turnId: `t${i}` })
    await stopWith($, extra)
    await finish($, `t${i}`)
    await r.flush()
    expect(r.last()).toMatchObject({ state: 'idle', turnId: `t${i}` })
    expect(r.last()).not.toHaveProperty('effort')
  }
})

test('#6462 思考強度：控制結果重寫與心跳都保留，新的工作階段開始才清掉', async () => {
  let now = 1_000_000
  const writes: unknown[] = []
  const io = { home: async () => 'C:/Users/u', sid: async () => SID, read: async () => '{}', write: async (_p: string, t: string) => void writes.push(JSON.parse(t)), log: () => undefined, root: '/r' }
  const st = createStatus(() => now)
  st.turnStart(io, 't1')
  st.stop(io, { effort: { level: 'medium' } })
  st.turnComplete(io, 'answer')
  await st.setControl(io, { id: 'c1', ok: true, detail: '好' })
  expect(effortOf(writes.at(-1))).toBe('medium')
  now += HEARTBEAT_MS
  const before = writes.length
  await st.heartbeat(io)
  expect(writes.length).toBe(before + 1)
  expect(effortOf(writes.at(-1))).toBe('medium')
  st.turnStart(io, 't2')
  st.stop(io, {})
  st.turnComplete(io, 'answer')
  await st.write(io, 'idle', '')
  expect(effortOf(writes.at(-1))).toBe('medium')
  st.sessionStart(io)
  await st.write(io, 'idle', '')
  expect(writes.at(-1)).not.toHaveProperty('effort')
})
