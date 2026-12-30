import { expect, test } from 'claude-code/testing'
import { buildCommands, commandRows, commandsPath, contentHash, createCommands, LIST_MS, MAX_BYTES, MAX_COMMANDS, modelNames } from './commands'

const HOME = 'C:/Users/u'
const COMPACT = { name: 'compact', description: '壓縮目前的對話', source: 'builtin' }
const MODEL_ROWS = [{ key: 'theme', options: ['dark'] }, { key: 'model', options: ['default', 'opus', 'sonnet[1m]'] }]
const bytes = (t: string) => new TextEncoder().encode(t).length

const rig = (over: Record<string, unknown> = {}) => {
  const files = new Map<string, string>()
  const writes: string[] = []
  const logs: string[] = []
  const state = { sid: 's1', now: 1000, commands: [COMPACT] as unknown, config: MODEL_ROWS as unknown }
  const io = {
    home: async () => HOME,
    read: async (p: string) => {
      if (p.endsWith('plugin.json')) return '{"version":"9.8.7"}'
      if (!files.has(p)) throw new Error('ENOENT')
      return files.get(p)
    },
    write: async (p: string, t: string) => {
      writes.push(p)
      files.set(p, t)
    },
    sid: async () => state.sid,
    log: (t: string) => void logs.push(t),
    root: 'R',
    commands: async () => state.commands,
    config: async () => state.config,
    sleep: () => new Promise(() => undefined),
    ...over,
  }
  const doc = (sid = 's1') => JSON.parse(files.get(`${HOME}/.asn/commands/${sid}.json`) ?? 'null')
  return { io: io as never, files, writes, logs, state, doc, fresh: () => createCommands(() => state.now) }
}

test('寫出來的內容照規格：版本、編號、時間、外掛版本、指令、模型', async () => {
  const r = rig()
  await r.fresh().refresh(r.io)
  expect(r.doc()).toEqual({
    v: 1, sessionId: 's1', at: 1000, plugin: 'asn@9.8.7', hash: contentHash([COMPACT] as never, ['default', 'opus', 'sonnet[1m]']),
    commands: [COMPACT], models: ['default', 'opus', 'sonnet[1m]'], dropped: 0,
  })
  expect(commandsPath('C:\\Users\\u\\', 'a')).toBe('C:\\Users\\u/.asn/commands/a.json')
})

test('雜湊是 64 位元 FNV-1a、16 個小寫十六進位字元', () => {
  expect(contentHash([], [])).toBe('9d73114e90492e2d')
  expect(/^[0-9a-f]{16}$/.test(contentHash([COMPACT] as never, []))).toBe(true)
})

test('內容沒變不重寫，時間變了也不重寫；說明或順序變了才重寫', async () => {
  const r = rig()
  const c = r.fresh()
  await c.refresh(r.io)
  r.state.now = 2000
  await c.refresh(r.io)
  expect(r.writes.length).toBe(1)
  expect(r.doc().at).toBe(1000)
  const first = r.doc().hash
  r.state.commands = [{ ...COMPACT, description: '換了說明' }]
  await c.refresh(r.io)
  expect(r.writes.length).toBe(2)
  expect(r.doc().hash === first).toBe(false)
  r.state.commands = [{ name: 'model', description: '', source: 'builtin' }, { ...COMPACT, description: '換了說明' }]
  await c.refresh(r.io)
  r.state.commands = [...(r.state.commands as unknown[])].reverse()
  await c.refresh(r.io)
  expect(r.writes.length).toBe(4)
})

test('外掛重新載入後先看既有的檔：一樣就不寫；壞檔、別人的檔就重寫', async () => {
  const r = rig()
  await r.fresh().refresh(r.io)
  await r.fresh().refresh(r.io)
  expect(r.writes.length).toBe(1)
  const path = `${HOME}/.asn/commands/s1.json`
  const good = r.files.get(path) as string
  for (const bad of [good.slice(0, 40), good.replace('"sessionId":"s1"', '"sessionId":"s2"'), good.replace('"v":1', '"v":2')]) {
    r.files.set(path, bad)
    const before = r.writes.length
    await r.fresh().refresh(r.io)
    expect(r.writes.length).toBe(before + 1)
  }
})

test('開著的視窗，檔被清掉或被改壞：下一次看的時候補回來', async () => {
  const r = rig()
  const c = r.fresh()
  await c.refresh(r.io)
  const path = `${HOME}/.asn/commands/s1.json`
  r.files.delete(path)
  await c.refresh(r.io)
  expect(r.doc().commands).toEqual([COMPACT])
  r.files.set(path, '{')
  await c.refresh(r.io)
  expect(r.doc().commands).toEqual([COMPACT])
  await c.refresh(r.io)
  expect(r.writes.length).toBe(3)
})

test('換了對話編號就寫到新的檔，不拿舊編號擋；換回來也不重寫', async () => {
  const r = rig()
  const c = r.fresh()
  await c.refresh(r.io)
  r.state.sid = 's2'
  await c.refresh(r.io)
  expect(r.writes.length).toBe(2)
  expect(r.doc('s2').sessionId).toBe('s2')
  r.state.sid = 's1'
  await c.refresh(r.io)
  expect(r.writes.length).toBe(2)
})

test('讀不到指令（丟錯、空清單、格式不對、全都不能用）：原檔不動，同一個原因只記一行', async () => {
  const cases: [string, () => unknown][] = [
    ['丟錯', async () => { throw new Error('boom') }],
    ['空清單', async () => []],
    ['格式不對', async () => ({})],
    ['都不能用', async () => [{ name: '有 空白' }]],
  ]
  for (const [, commands] of cases) {
    const r = rig()
    await r.fresh().refresh(r.io)
    const kept = r.files.get(`${HOME}/.asn/commands/s1.json`)
    const c = r.fresh()
    const broken = { ...(r.io as object), commands } as never
    await c.refresh(broken)
    await c.refresh(broken)
    expect(r.files.get(`${HOME}/.asn/commands/s1.json`)).toBe(kept)
    expect(r.writes.length).toBe(1)
    expect(r.logs.length).toBe(1)
    r.state.commands = [{ ...COMPACT, description: '恢復了' }]
    await c.refresh(r.io)
    expect(r.doc().commands[0].description).toBe('恢復了')
  }
})

test('讀指令一直沒回來：到時間就放棄，原檔不動，下一次照常', async () => {
  const waits: number[] = []
  const r = rig({ sleep: async (ms: number) => void waits.push(ms) })
  const c = r.fresh()
  await c.refresh({ ...(r.io as object), commands: () => new Promise(() => undefined) } as never)
  expect(waits[0]).toBe(LIST_MS)
  expect(r.writes.length).toBe(0)
  expect(r.logs[0].includes('逾時')).toBe(true)
  await c.refresh({ ...(r.io as object), sleep: () => new Promise(() => undefined) } as never)
  expect(r.writes.length).toBe(1)
})

test('指令讀得到、模型讀不到：照寫，模型是空的', async () => {
  const r = rig({ config: async () => { throw new Error('no config') } })
  await r.fresh().refresh(r.io)
  expect(r.doc().commands.length).toBe(1)
  expect(r.doc().models).toEqual([])
})

test('寫檔失敗只記一行、不往外丟，下一次再寫', async () => {
  const r = rig()
  const c = r.fresh()
  await c.refresh({ ...(r.io as object), write: async () => { throw new Error('EACCES') } } as never)
  expect(r.logs.length).toBe(1)
  await c.refresh(r.io)
  expect(r.writes.length).toBe(1)
})

test('整理：名稱不合、重複、超過筆數的不收並算進 dropped；來源不認得寫 other', () => {
  const list = [COMPACT, { ...COMPACT, description: '第二個' }, { name: 'a b' }, { name: 'x'.repeat(65) }, null, 'compact', { name: 'team:model', source: '新來源' }]
  const { rows, dropped } = commandRows(list)
  expect(rows).toEqual([COMPACT, { name: 'team:model', description: '', source: 'other' }] as never)
  expect(dropped).toBe(5)
  const many = Array.from({ length: MAX_COMMANDS + 7 }, (_, i) => ({ name: `c${i}` }))
  expect(commandRows(many).rows.length).toBe(MAX_COMMANDS)
  expect(commandRows(many).dropped).toBe(7)
})

test('說明壓成一行、遮掉像金鑰的字、最多 80 字；長的指令名原樣留著', () => {
  const name = `plugin:${'n'.repeat(40)}`
  const { doc } = buildCommands({ sessionId: 's', version: '1' }, [{ name, description: '第一行\n第二行\ttoken=abc123 尾', source: 'plugin' }, { name: 'long', description: '字'.repeat(81) }], [], 1)
  expect(doc.commands[0]).toEqual({ name, description: '第一行 第二行 token=*** 尾', source: 'plugin' })
  expect(doc.commands[1].description).toBe(`${'字'.repeat(80)}…`)
})

test('放不下就縮說明，不砍指令：500 筆中文說明不超過上限', () => {
  const list = Array.from({ length: 500 }, (_, i) => ({ name: `command-number-${i}`, description: '說'.repeat(80), source: 'user' }))
  const models = Array.from({ length: 50 }, (_, i) => `m${i}${'x'.repeat(97)}`)
  const { doc, text } = buildCommands({ sessionId: 's'.repeat(128), version: '1.2.3' }, list, models, 1766480000000)
  expect(bytes(text) <= MAX_BYTES).toBe(true)
  expect(doc.commands.length).toBe(500)
  const some = buildCommands({ sessionId: 's', version: '1' }, list.slice(0, 256), [], 1)
  expect(bytes(some.text) <= MAX_BYTES).toBe(true)
  expect(some.doc.commands[0].description).toBe(`${'說'.repeat(40)}…`)
  const widest = list.map((c, i) => ({ ...c, name: `${i}`.padEnd(64, 'z') }))
  const last = buildCommands({ sessionId: 's'.repeat(128), version: '1.2.3' }, widest, models, 1766480000000)
  expect(bytes(last.text) <= MAX_BYTES).toBe(true)
  expect(last.doc.commands.length).toBe(500)
})

test('可選模型：取 model 那一列，選項是字串或帶 value 都收；不合格式、重複的不收', () => {
  expect(modelNames([{ key: 'model', options: ['opus', { value: 'sonnet[1m]', label: 'x' }, 'opus', '../x', '', 3] }])).toEqual(['opus', 'sonnet[1m]'])
  for (const bad of [undefined, {}, [], [{ key: 'model' }], [{ key: 'theme', options: ['opus'] }]]) expect(modelNames(bad)).toEqual([])
})

const wired = (on: any, list: () => unknown) => {
  const seen = { lists: 0, writes: [] as string[] }
  on('env.get', () => ({ value: HOME }) as never)
  on('session.id', () => ({ value: 's1' }) as never)
  on('fs.read', () => ({ value: '{"version":"9.8.7"}' }) as never)
  on('fs.write', (_: unknown, e: { path: string }) => {
    if (e.path.includes('/commands/')) seen.writes.push(e.path)
    return { value: undefined } as never
  })
  on('command.list', () => {
    seen.lists++
    return list() as never
  })
  on('config.list', () => ({ value: MODEL_ROWS }) as never)
  on('tool.register', () => ({ value: { tool: 'mcp__asn__asn_send' } }) as never)
  on('session.start', (_: unknown, e: { cwd: string }) => ({ cwd: e.cwd }))
  on('turn.start', (_: unknown, e: { turnId: string }) => ({ turnId: e.turnId }))
  on('turn.complete', () => ({ text: '' }))
  on('ui.log', () => ({ value: undefined }) as never)
  return seen
}
const settle = async () => {
  for (let i = 0; i < 40; i++) await Promise.resolve()
  await new Promise(r => setTimeout(r, 20))
}

test('開場與主對話每輪結束各讀一次，子代理的一輪不讀', async ($, on) => {
  const seen = wired(on, () => ({ value: [COMPACT] }))
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await settle()
  expect(seen.lists).toBe(1)
  expect(seen.writes.length).toBe(1)
  await $.turn.complete({ answer: 'x', durationMs: 1, isAborted: false, turnId: 't1', reason: 'answer' } as never)
  await settle()
  expect(seen.lists).toBe(2)
  await $.turn.complete({ answer: 'x', durationMs: 1, isAborted: false, turnId: 't2', reason: 'answer', agentId: 'a1' } as never)
  await settle()
  expect(seen.lists).toBe(2)
})

test('讀清單卡住時，開場與一輪結束照樣往下走', async ($, on) => {
  const seen = wired(on, () => new Promise(() => undefined))
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.turn.complete({ answer: 'x', durationMs: 1, isAborted: false, turnId: 't1', reason: 'answer' } as never)
  expect(seen.writes.length).toBe(0)
})
