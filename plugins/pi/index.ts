import { execFile } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { ExtensionAPI } from '@earendil-works/pi-coding-agent'
import { Type } from 'typebox'
import { ASN_NAME_ENTRY, ackEntry, asnNameFrom, compactionsOf, formatInjection, nextEntries, pruneDone, removeWindow, resolveWindowName, subagentNames, turnError, usageTotalsOf, validSessionId, windowRecord, writeWindow } from './inbox.mjs'
import { claimLetter, createLetters } from './letters.mjs'
import { BUSY_OPS, nextRequests, pickModel, pruneControl, runCommand, writeResult } from './control.mjs'
import { MAX_FILES, buildSendArgv, buildStatusArgv, guardAsnSendInput, guardBash, resolveConfig, runSend } from './lib.mjs'

const HEARTBEAT_MS = 60_000
const POLL_MS = 2_000
const DONE_KEEP_MS = 7 * 24 * 3600 * 1000

function loadFileConfig(): Record<string, string> {
  try {
    const p = join(dirname(fileURLToPath(import.meta.url)), 'asn.config.json')
    return JSON.parse(readFileSync(p, 'utf8'))
  } catch {
    return {}
  }
}

function notedCli() {
  try {
    const { path } = JSON.parse(readFileSync(join(homedir(), '.asn', 'cli.json'), 'utf8'))
    return typeof path === 'string' && isAbsolute(path) && existsSync(path) ? path : ''
  } catch {
    return ''
  }
}

function contextOf(ctx: { getContextUsage?: () => unknown }) {
  try {
    return ctx.getContextUsage?.()
  } catch {
    return undefined
  }
}

function totalsOf(ctx: { sessionManager: { getEntries: () => unknown; getHeader: () => unknown } }) {
  try {
    return usageTotalsOf(ctx.sessionManager.getEntries(), ctx.sessionManager.getHeader())
  } catch {
    return null
  }
}

const openedAt = Date.now() - process.uptime() * 1000

function compactionsIn(ctx: { sessionManager: { getEntries: () => unknown; getHeader: () => unknown } }) {
  try {
    return compactionsOf(ctx.sessionManager.getEntries(), ctx.sessionManager.getHeader(), openedAt)
  } catch {
    return null
  }
}

export default function (pi: ExtensionAPI) {
  registerInbox(pi)
  pi.registerTool({
    name: 'asn_send',
    label: 'ASN 寄信',
    description:
      '寄信給 ASN 收發室的成員或群組。寄給成員（to）一定要明說 expects_reply：true＝我在等對方回信（會計時提醒），false＝只是告知。群組用 room（與 to 二選一，不計時）。回信時帶 reply_to（信件 id）。要傳照片或檔案給對方看，路徑放 files。',
    promptSnippet: '寄 ASN 收發室信件（成員或群組）',
    promptGuidelines: [
      '用 asn_send 寄 ASN 信，不要在 bash 裡自己組寄信命令；寄給 to 時 expects_reply 必填。',
    ],
    parameters: Type.Object({
      to: Type.Optional(Type.String({ description: '成員代號或 節點/視窗名；與 room 二選一' })),
      room: Type.Optional(Type.String({ description: '群組 id；與 to 二選一' })),
      body: Type.Optional(Type.String({ description: '內文；只傳檔案時可以不給' })),
      expects_reply: Type.Optional(Type.Boolean({ description: '寄給 to 時必填：true＝等回信、false＝只是告知' })),
      reply_to: Type.Optional(Type.String({ description: '回信時帶被回的信件 id（uuid），選填' })),
      files: Type.Optional(Type.Array(Type.String(), { maxItems: MAX_FILES, description: '要一起傳的檔案，寫完整路徑，選填。照片 png、jpg、webp；檔案 pdf、txt、md、json、csv、zip、docx、xlsx、pptx' })),
    }),
    async execute(_id, params, signal) {
      const fail = (text: string) => ({ content: [{ type: 'text' as const, text }], details: {}, isError: true })
      const why = guardAsnSendInput(params)
      if (why) return fail(why)
      const built = buildSendArgv(params, resolveConfig(process.env, loadFileConfig(), process.platform, notedCli(), existsSync))
      if ('error' in built) return fail(`asn_send 失敗：${built.error}`)
      const r = await runSend(built.argv, execFile, { signal })
      if (!r.ok) return fail(r.text)
      return { content: [{ type: 'text' as const, text: r.text }], details: {} }
    },
  })

  pi.registerTool({
    name: 'asn_status',
    label: 'ASN 狀態',
    description: '回報你現在在做什麼（一句話，最多 60 字），同群組的人看得到，像真人的狀態文字。開始做事或換工作時更新；不發通知、不叫醒任何人。text 給空字串＝清掉。',
    parameters: Type.Object({ text: Type.String({ description: '你現在在做什麼；空字串＝清掉' }) }),
    async execute(_id, params, signal) {
      const fail = (text: string) => ({ content: [{ type: 'text' as const, text }], details: {}, isError: true })
      const built = buildStatusArgv(params, resolveConfig(process.env, loadFileConfig(), process.platform, notedCli(), existsSync))
      if ('error' in built) return fail(`asn_status 失敗：${built.error}`)
      const r = await runSend(built.argv, execFile, { signal })
      if (!r.ok) return fail(r.text.replace('asn_send', 'asn_status'))
      return { content: [{ type: 'text' as const, text: r.text }], details: {} }
    },
  })

  pi.on('tool_call', async (event) => {
    if (event.toolName === 'bash') {
      const why = guardBash((event.input as { command?: string }).command ?? '')
      if (why) return { block: true, reason: why }
    } else if (event.toolName === 'asn_send') {
      const why = guardAsnSendInput(event.input)
      if (why) return { block: true, reason: why }
    }
  })
}

// ---- 第二期：讓互動中的 pi 變成 ASN 名單上可收信的視窗 ----
// 背景資源（計時器）只在 session_start 起、session_shutdown 清；只在互動（tui）與 rpc 模式登記，
// -p／json 是單次執行，不登記（見 README）。
function registerInbox(pi: ExtensionAPI) {
  const asnDir = join(homedir(), '.asn')
  const windowsDir = join(asnDir, 'pi-windows')
  const inboxDir = join(asnDir, 'pi-inbox')
  const controlDir = join(asnDir, 'pi-control')
  let loginTyped = false
  let timers: ReturnType<typeof setInterval>[] = []
  let sid = ''
  let state: 'idle' | 'busy' = 'idle'
  let beat: () => void = () => {}
  let letters: ReturnType<typeof createLetters> | null = null
  const seen = new Set<string>()
  const announced = new Set<string>()
  const seenControl = new Set<string>()
  let mail = ''
  let error = ''
  let failedMails: { mail: string; error: string }[] = []
  let controlBusy = false
  let asking: { kind?: string; title?: string } | null = null
  let progressAt = 0
  let halted = false
  const subagents = new Map<string, { id: string; name: string; at: number }[]>()
  let asnName: { name: string; sessionWins: boolean } | null = null

  const stop = () => {
    for (const t of timers) clearInterval(t)
    timers = []
    beat = () => {}
    letters?.leave()
    letters = null
    if (sid) removeWindow(windowsDir, sid)
    sid = ''
  }

  pi.on('session_start', async (_event, ctx) => {
    stop()
    if (ctx.mode !== 'tui' && ctx.mode !== 'rpc') return
    if (process.env.ASN_PI_LOGIN === '1') {
      if (!loginTyped) ctx.ui.setEditorText('/login')
      loginTyped = true
      return
    }
    const id = String(ctx.sessionManager.getSessionId())
    if (!validSessionId(id)) return
    sid = id
    try {
      asnName = asnNameFrom(ctx.sessionManager.getEntries())
    } catch {
      asnName = null
    }
    beat = () => {
      try {
        const name = resolveWindowName({ env: process.env, sessionName: pi.getSessionName(), cwd: ctx.cwd, asn: asnName })
        writeWindow(windowsDir, windowRecord({ sessionId: id, name, pid: process.pid, cwd: ctx.cwd, state, model: ctx.model?.id, provider: ctx.model?.provider, context: contextOf(ctx), totals: totalsOf(ctx), error, failedMails, asking, progressAt, compactions: compactionsIn(ctx), subagents: [...subagents.values()].flat(), mode: ctx.mode, at: Date.now() }))
      } catch {}
    }
    const book = createLetters({ inboxDir, sessionId: id, pid: process.pid, log: (text: string) => console.error(text) })
    letters = book
    try {
      book.recover()
    } catch (err) {
      console.error(`ASN 看不到上次收到哪：${err instanceof Error ? err.message : String(err)}`)
    }
    const stuck = new Set<string>()
    const claim = (mailId: string) => {
      try {
        return claimLetter(inboxDir, id, mailId)
      } catch (err) {
        stuck.add(mailId)
        console.error(`ASN 拿不到信 ${mailId}，先收別封，等一下再試：${err instanceof Error ? err.message : String(err)}`)
        return false
      }
    }
    const poll = () => {
      try {
        const note = (text: string) => ctx.hasUI && ctx.ui.notify(text, 'info')
        if (!ctx.isIdle()) {
          for (const e of nextEntries(inboxDir, id, announced, 5)) {
            if (e.ledger === true && announced.has(e.id)) continue
            announced.add(e.id)
            note(`ASN 來信 ${e.id.slice(0, 8)}，做完這一輪就處理`)
          }
          return
        }
        for (const e of nextEntries(inboxDir, id, seen, 1, stuck)) {
          const followed = e.ledger === true
          if (followed && !claim(e.id)) continue
          if (followed) book.enter(e.id)
          try {
            pi.sendMessage(
              { customType: 'asn-mail', content: formatInjection(e), display: true, details: { id: e.id } },
              { triggerTurn: true },
            )
          } catch (err) {
            if (followed) book.refused(e.id)
            throw err
          }
          mail = e.id
          if (!followed) ackEntry(inboxDir, id, e.id)
          if (!announced.has(e.id)) note(`ASN 來信 ${e.id.slice(0, 8)}`)
        }
      } catch {}
    }
    const pollControl = async () => {
      const idle = ctx.isIdle()
      for (const r of nextRequests(controlDir, id, seenControl, 3, BUSY_OPS)) {
        if (!idle) {
          halted = true
          ctx.abort()
        }
        writeResult(controlDir, id, r.id, idle ? { ok: false, error: 'idle' } : { ok: true, did: 'aborted' })
      }
      if (controlBusy || !idle) return
      controlBusy = true
      try {
        for (let n = 0; n < 3; n++) {
          const [r] = nextRequests(controlDir, id, seenControl, 1)
          if (!r) return
          let result: { ok: boolean; did?: string; model?: string; provider?: string; name?: string; error?: string; providers?: string[] }
          if (r.op === 'run_command') {
            if (r.at < openedAt) continue
            try {
              result = runCommand(r, {
                commands: () => pi.getCommands(),
                compact: (more: string) => ctx.compact({ ...(more ? { customInstructions: more } : {}), onComplete: () => beat(), onError: (e: Error) => ctx.hasUI && ctx.ui.notify(`壓縮沒有成功：${e.message}`, 'error') }),
                send: (line: string) => pi.sendUserMessage(line, { expandPromptTemplates: true }),
              })
            } catch {
              result = { ok: false, error: 'failed' }
            }
            writeResult(controlDir, id, r.id, result)
            return
          }
          if (r.op === 'set_name') {
            try {
              pi.setSessionName(r.name)
              pi.appendEntry(ASN_NAME_ENTRY, { name: r.name })
              asnName = { name: r.name, sessionWins: false }
              result = { ok: true, name: r.name }
            } catch {
              result = { ok: false, error: 'failed' }
            }
            writeResult(controlDir, id, r.id, result)
            beat() // 登記檔的名字立刻更新
            if (ctx.hasUI && result.ok) ctx.ui.notify(`ASN 已改名：${r.name}`, 'info')
            continue
          }
          try {
            const picked = pickModel({ available: ctx.modelRegistry.getAvailable(), all: ctx.modelRegistry.getAll() }, r.provider, r.model)
            if ('error' in picked) result = { ok: false, error: picked.error, providers: picked.providers }
            else if (await pi.setModel(picked.model)) result = { ok: true, model: picked.model.id, provider: picked.model.provider }
            else result = { ok: false, error: 'no_api_key' }
          } catch {
            result = { ok: false, error: 'failed' }
          }
          writeResult(controlDir, id, r.id, result)
          beat() // 登記檔的 model 立刻更新
          if (ctx.hasUI && result.ok) ctx.ui.notify(`ASN 已切換模型：${result.model}`, 'info')
        }
      } catch {} finally {
        controlBusy = false
      }
    }
    beat()
    pruneDone(inboxDir, id, Date.now(), DONE_KEEP_MS)
    pruneControl(controlDir, id, Date.now(), DONE_KEEP_MS)
    timers.push(setInterval(() => { stuck.clear(); book.retry(); beat() }, HEARTBEAT_MS), setInterval(poll, POLL_MS), setInterval(() => void pollControl(), POLL_MS))
    for (const t of timers) t.unref?.()
    if (ctx.hasUI) ctx.ui.setStatus('asn', 'ASN 可收信')
  })

  // 使用者在 pi 裡 /name：如果 ASN 改過名，之後這個比較新，登記名改用 session 名（ASN 自己改名時也會觸發，那時 session 名就是 ASN 給的）
  pi.on('session_info_changed', async () => {
    if (asnName) asnName = { ...asnName, sessionWins: pi.getSessionName() !== asnName.name }
    beat()
  })

  pi.on('agent_start', async () => {
    state = 'busy'
    error = ''
    halted = false
    letters?.started()
    progressAt = Date.now()
    beat()
  })
  const moved = () => {
    progressAt = Date.now()
  }
  pi.on('turn_start', async () => moved())
  pi.on('message_update', async () => moved())
  pi.on('tool_execution_update', async () => moved())
  pi.on('tool_execution_start', async (event) => {
    moved()
    if (event.toolName !== 'subagent') return
    subagents.set(event.toolCallId, subagentNames(event.args).map((name: string, n: number) => ({ id: `${event.toolCallId}-${n}`, name, at: Date.now() })))
    beat()
  })
  pi.on('tool_execution_end', async (event) => {
    moved()
    if (subagents.delete(event.toolCallId)) beat()
  })
  pi.on('session_compact', async () => beat())
  pi.on('ui_prompt_start', async (event) => {
    asking = { kind: event.kind, title: event.title }
    beat()
  })
  pi.on('ui_prompt_end', async () => {
    asking = null
    moved()
    beat()
  })
  pi.on('agent_end', async (event) => {
    error = turnError(event.messages)
  })
  pi.on('agent_settled', async () => {
    state = 'idle'
    subagents.clear()
    const why = halted ? 'aborted' : error
    if (why && mail) failedMails = [...failedMails, { mail, error: why }].slice(-10)
    mail = ''
    letters?.settled()
    beat()
  })
  pi.on('session_shutdown', async () => stop())
}
