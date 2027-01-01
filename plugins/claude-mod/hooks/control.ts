// 外掛控制檔（PARTNER-OPS 第八節）：橋寫 ~/.asn/control/<sessionId>.json，外掛執行後把結果寫進狀態檔的 control 欄位。
// 只有純邏輯與 poll；I/O 由 register.ts 在現場用 $.noun.event(...) 包成 ControlIo 交進來。
// 不刪控制檔（橋會刪）；讀不到、JSON 壞掉一律安靜忽略，poll 永不 reject。
import type { ControlResult, Io } from './status'

export const CONTROL_MAX_AGE_MS = 2 * 60 * 1000
export const POLL_MS = 1500
const SID_RE = /^[A-Za-z0-9_-]{1,128}$/
const MODEL_RE = /^[A-Za-z0-9][A-Za-z0-9._:/@+\[\]-]{0,99}$/
const validModelId = (a: string) => MODEL_RE.test(a) && a.split('/').every(seg => seg !== '' && seg !== '.' && seg !== '..')
const MAX_NAME = 100
const COMMAND_RE = /^[A-Za-z0-9:_-]{1,64}$/
const MAX_ARGS = 2000
const MAX_OUTPUT = 1500
const SEEN_MAX = 200

export type SubmitMail = { from: string; id: string; reply?: boolean; track?: boolean }

export type ControlRequest =
  | { kind: 'ignore' }
  | { kind: 'reject'; id: string; detail: string }
  | { kind: 'run'; id: string; op: 'rename' | 'model' | 'command'; command: string; args: string }
  | { kind: 'submit'; id: string; text: string; at: number; mail?: SubmitMail }

export const SUBMIT_MAX_BYTES = 12 * 1024
export const SUBMIT_WAIT = false
export const SUBMIT_AS_USER = true
export const RELOADED_NOTE = '外掛在這封信寫入之後重新載入過，無法確認有沒有已經送出，不重送'

export function cleanSubmitText(raw: string): string {
  const unified = raw.replace(/\r\n/g, '\n').replace(/\r/g, '\n')
  const cleaned = unified.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/g, '')
  return cleaned.replace(/\n+$/, '')
}

export type SubmitOutcome = { drop?: string }

export function submitDetail(ms: number, r: SubmitOutcome | undefined): string {
  const head = `submit ms=${ms} wait=${SUBMIT_WAIT} asUser=${SUBMIT_AS_USER}`
  return typeof r?.drop === 'string' ? `${head} next=drop reason=${clip(r.drop.replace(/\s+/g, ' '), 100)}` : `${head} next=resolved`
}

export function submitErrorDetail(ms: number, why: string): string {
  return clip(`submit ms=${ms} wait=${SUBMIT_WAIT} asUser=${SUBMIT_AS_USER} next=error ${why.replace(/\s+/g, ' ')}`)
}

export function validSessionId(sid: unknown): sid is string {
  return typeof sid === 'string' && SID_RE.test(sid)
}

export function controlPath(home: string, sessionId: string): string {
  return `${home.replace(/[\\/]+$/, '')}/.asn/control/${sessionId}.json`
}

export function clip(text: string, max = 200): string {
  return [...text].slice(0, max).join('')
}

export function parseControl(text: string, now: number): ControlRequest {
  let o: unknown
  try {
    o = JSON.parse(text)
  } catch {
    return { kind: 'ignore' }
  }
  if (!o || typeof o !== 'object' || Array.isArray(o)) return { kind: 'ignore' }
  const { id, op, arg, at, command, args, text: body, mail } = o as Record<string, unknown>
  if (typeof id !== 'string' || id === '' || [...id].length > 200) return { kind: 'ignore' }
  if (typeof at !== 'number' || !Number.isFinite(at) || now - at > CONTROL_MAX_AGE_MS) return { kind: 'ignore' }
  if (op === 'submit') {
    if (typeof body !== 'string') return { kind: 'reject', id, detail: '要送的文字必須是文字' }
    const t = cleanSubmitText(body)
    if (t.trim() === '') return { kind: 'reject', id, detail: '要送的文字清理後是空的' }
    if (new TextEncoder().encode(t).length > SUBMIT_MAX_BYTES) return { kind: 'reject', id, detail: `要送的文字太長（上限 ${SUBMIT_MAX_BYTES} 位元組）` }
    if (mail === undefined) return { kind: 'submit', id, text: t, at }
    const m = mail as Record<string, unknown> | null
    const from = m && typeof m === 'object' && !Array.isArray(m) ? m.from : undefined
    const mailId = m && typeof m === 'object' && !Array.isArray(m) ? m.id : undefined
    const reply = m && typeof m === 'object' && !Array.isArray(m) ? m.reply : undefined
    const track = m && typeof m === 'object' && !Array.isArray(m) && m.track === true
    if (typeof from !== 'string' || from === '' || [...from].length > 200 || /[\s\u0000-\u001f\u007f]/.test(from)) return { kind: 'reject', id, detail: '認信資訊的回信位址不合法' }
    if (typeof mailId !== 'string' || !/^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/.test(mailId)) return { kind: 'reject', id, detail: '認信資訊的信件編號不合法' }
    if (reply !== undefined && typeof reply !== 'boolean') return { kind: 'reject', id, detail: '認信資訊的要不要回覆必須是是或否' }
    return { kind: 'submit', id, text: t, at, mail: { from, id: mailId.toLowerCase(), ...(reply === undefined ? {} : { reply }), ...(track ? { track } : {}) } }
  }
  if (op === 'command') {
    if (typeof command !== 'string' || !COMMAND_RE.test(command)) return { kind: 'reject', id, detail: '指令名稱不合法（只收英數與 : _ -，上限 64 字，不含開頭斜線）' }
    if (args !== undefined && typeof args !== 'string') return { kind: 'reject', id, detail: '指令參數必須是文字' }
    const g = (args ?? '').trim()
    if ([...g].length > MAX_ARGS) return { kind: 'reject', id, detail: `指令參數太長（上限 ${MAX_ARGS} 字）` }
    if (/[\u0000-\u001f\u007f]/.test(g)) return { kind: 'reject', id, detail: '參數含有控制字元，不執行' }
    return { kind: 'run', id, op, command, args: g }
  }
  if (op !== 'rename' && op !== 'model') return { kind: 'reject', id, detail: clip(`不認得的操作：${typeof op === 'string' ? clip(op, 30) : '（空）'}`) }
  if (typeof arg !== 'string' || arg.trim() === '') return { kind: 'reject', id, detail: op === 'rename' ? '新名字不能是空的' : '模型名稱不能是空的' }
  const a = arg.trim()
  if (/[\u0000-\u001f\u007f]/.test(a)) return { kind: 'reject', id, detail: '參數含有控制字元，不執行' }
  if (op === 'rename' && [...a].length > MAX_NAME) return { kind: 'reject', id, detail: `新名字太長（上限 ${MAX_NAME} 字）` }
  if (op === 'model' && !validModelId(a)) return { kind: 'reject', id, detail: '模型名稱格式不合法（只收英數與 . _ : / @ + [ ] -，上限 100 字）' }
  return { kind: 'run', id, op, command: op, args: a }
}

export type ControlIo = Io & {
  run: (command: string, args: string) => Promise<unknown>
  submit: (text: string, mail?: SubmitMail) => Promise<SubmitOutcome | undefined>
  now: () => number
  pause?: (ms: number) => Promise<unknown>
}

type Writer = { setControl: (io: Io, r: ControlResult) => Promise<unknown>; inTurn: () => boolean }

export const REPLY_LOOKS = 5
export const REPLY_LOOK_MS = 100

export function commandReply(text: string): string {
  const out = [...text.matchAll(/<local-command-(stdout|stderr)>([\s\S]*?)<\/local-command-\1>/g)].map(m => m[2])
  return out.join('\n').replace(/\u001b\[[0-9;]*[A-Za-z]/g, '').trim()
}

function resultText(r: unknown): string {
  const { text, context } = (r ?? {}) as { text?: unknown; context?: unknown }
  if (typeof text === 'string' && text.trim()) return text.trim()
  return Array.isArray(context) ? context.filter(c => typeof c === 'string' && !c.startsWith('<system-reminder>')).join('\n\n').trim() : ''
}

export const ABANDONED_NOTE = '橋已放棄等待'

const MODEL_FAMILIES = ['haiku', 'sonnet', 'opus', 'fable'] as const

function modelFamily(name: string): string | undefined {
  const s = name.toLowerCase()
  if (s.includes('opusplan')) return undefined
  return MODEL_FAMILIES.find(f => s.includes(f))
}

async function readModel(io: ControlIo): Promise<string> {
  try {
    const m = await io.model?.()
    return typeof m === 'string' ? m.trim() : ''
  } catch (err) {
    io.log(`asn 目前模型讀不到：${err instanceof Error ? err.message : String(err)}`)
    return ''
  }
}

type ModelVerdict = 'switched' | 'kept' | 'unsure'

const saidSwitched = (said: string): boolean => /set model to/i.test(said)

function sameFamily(want: string, now: string): boolean | undefined {
  const wanted = modelFamily(want)
  const current = modelFamily(now)
  return wanted && current ? wanted === current : undefined
}

function modelVerdict(want: string, before: string, after: string, said: string): ModelVerdict {
  if (before && after && before !== after) return 'switched'
  if (before && after) {
    if (/kept model as/i.test(said) && want.toLowerCase() === after.toLowerCase()) return 'switched'
    if (said && !saidSwitched(said)) return 'kept'
    const same = sameFamily(want, after)
    if (same === undefined) return said ? 'switched' : 'unsure'
    return same ? 'switched' : 'kept'
  }
  if (/kept model as|model (?:is )?unchanged|switch.*cancel/i.test(said)) return 'kept'
  if (said) return saidSwitched(said) ? 'switched' : 'unsure'
  if (after && after.toLowerCase().includes(want.toLowerCase())) return 'switched'
  return after && sameFamily(want, after) === false ? 'kept' : 'unsure'
}

const MODEL_TROUBLE = { kept: '沒有切換模型', unsure: '無法確認有沒有切換模型' } as const

function modelTrouble(verdict: ModelVerdict, after: string, said: string): string {
  if (verdict === 'switched') return ''
  if (verdict === 'unsure') return said ? `${MODEL_TROUBLE.unsure}，Claude 說：${said}` : MODEL_TROUBLE.unsure
  return said ? `${MODEL_TROUBLE.kept}：${said}` : `${MODEL_TROUBLE.kept}（目前還是 ${after}）`
}

export function createControl(st: Writer) {
  const seen: string[] = []
  let atStart: string | undefined
  let baseline: Promise<boolean> | undefined
  let baselineFails = 0
  const flying = new Set<string>()
  let held: { text: string; at: number } | undefined
  let busy = false
  let pending: { id: string; command: string; args: string; running?: boolean; heard?: string } | undefined
  const remember = (id: string): void => {
    seen.push(id)
    if (seen.length > SEEN_MAX) seen.shift()
  }

  // 控制檔還在、而且 id 相同（＝橋還在等這一筆）。讀不到、壞掉一律當不在。永不 reject
  const stillWanted = async (io: Io, id: string): Promise<boolean> => {
    try {
      const home = await io.home()
      if (!home) return false
      const sid = await io.sid()
      if (!validSessionId(sid)) return false
      const o = JSON.parse(await io.read(controlPath(home, sid))) as unknown
      return !!o && typeof o === 'object' && (o as { id?: unknown }).id === id
    } catch {
      return false
    }
  }

  const heard = (row: string): void => {
    if (!pending) return
    const typed = /<command-name>\/?([^<]*)<\/command-name>/.exec(row)?.[1].trim()
    const args = /<command-args>([\s\S]*?)<\/command-args>/.exec(row)?.[1].trim() ?? ''
    if (typed !== undefined) pending.running = typed === pending.command && args === pending.args
    const reply = commandReply(row)
    if (pending.running && reply) pending.heard = reply
  }

  const finishSubmit = async (io: ControlIo, id: string, text: string, mail?: SubmitMail): Promise<void> => {
    const t0 = io.now()
    const ms = () => Math.max(0, io.now() - t0)
    let result: ControlResult
    try {
      const r = await io.submit(text, mail)
      result = { id, ok: typeof r?.drop !== 'string', detail: submitDetail(ms(), r) }
    } catch (err) {
      result = { id, ok: false, detail: submitErrorDetail(ms(), err instanceof Error ? err.message : String(err)) }
    }
    try {
      if (!(await stillWanted(io, id))) result = { ...result, detail: clip(`（${ABANDONED_NOTE}）${result.detail}`) }
      await st.setControl(io, result)
    } catch (err) {
      try {
        io.log(`asn 控制檔 ${id} 的送出結果寫不回去：${err instanceof Error ? err.message : String(err)}`)
      } catch {
      }
    } finally {
      flying.delete(id)
    }
  }

  const startSubmit = async (io: ControlIo, req: { id: string; text: string; at: number; mail?: SubmitMail }): Promise<void> => {
    if (req.id === atStart) {
      io.log(`asn 控制檔 ${req.id}：${RELOADED_NOTE}`)
      await st.setControl(io, { id: req.id, ok: false, detail: submitErrorDetail(0, RELOADED_NOTE) })
      return
    }
    if (!(await stillWanted(io, req.id))) {
      io.log(`asn 控制檔 ${req.id}：${ABANDONED_NOTE}，未送出`)
      return
    }
    flying.add(req.id)
    void finishSubmit(io, req.id, req.text, req.mail)
  }

  const poll = async (io: ControlIo): Promise<void> => {
    if (busy) return
    busy = true
    try {
      const home = await io.home()
      if (!home) return
      const sid = await io.sid()
      if (!validSessionId(sid)) return
      const text = await io.read(controlPath(home, sid)).catch(() => undefined)
      const before = held
      held = undefined
      if (typeof text !== 'string') return
      const at = before?.text === text ? before.at : io.now()
      const req = parseControl(text, at)
      if (req.kind === 'ignore' || seen.includes(req.id)) return
      if (req.kind === 'run' && st.inTurn()) {
        held = { text, at }
        return
      }
      remember(req.id)
      if (req.kind === 'reject') {
        await st.setControl(io, { id: req.id, ok: false, detail: req.detail })
        return
      }
      if (req.kind === 'submit') {
        await startSubmit(io, req)
        return
      }
      let result: ControlResult
      const isModel = req.op === 'model' || (req.op === 'command' && req.command === 'model' && req.args !== '')
      const from = isModel ? await readModel(io) : ''
      const p: NonNullable<typeof pending> = { id: req.id, command: req.command, args: req.args }
      pending = p
      try {
        let after = ''
        let trouble = ''
        const r = await io.run(req.command, req.args)
        const raw = resultText(r)
        for (let i = 0; !raw && !p.heard && io.pause && i < REPLY_LOOKS; i++) await io.pause(REPLY_LOOK_MS)
        const reply = raw || p.heard || ''
        const said = reply.replace(/\s+/g, ' ')
        if (isModel) {
          after = await readModel(io)
          const verdict = modelVerdict(req.args, from, after, said)
          trouble = modelTrouble(verdict, after, said)
          if (verdict !== 'switched') io.log(`asn 控制檔 ${req.id}：${MODEL_TROUBLE[verdict]}，Claude 回覆原文：${said || '（空）'}，切換前模型：${from || '（讀不到）'}，切換後模型：${after || '（讀不到）'}`)
        }
        if (trouble) {
          result = { id: req.id, ok: false, detail: clip(trouble) }
        } else if (req.op === 'command') {
          result = { id: req.id, ok: true, detail: raw ? clip(raw, MAX_OUTPUT) : isModel ? `已切換模型為 ${after || req.args}` : reply ? clip(reply, MAX_OUTPUT) : `已執行 /${req.command}` }
        } else {
          const base = req.op === 'rename' ? `已改名為「${clip(req.args, 60)}」` : `已切換模型為 ${req.args}`
          result = { id: req.id, ok: true, detail: clip(raw ? `${base}：${said}` : base) }
        }
      } catch (err) {
        const why = err instanceof Error ? err.message : String(err)
        result = { id: req.id, ok: false, detail: req.op === 'command' && /no command named/i.test(why) ? `這個視窗沒有 /${req.command} 這個指令` : clip(`執行失敗：${why}`) }
      } finally {
        pending = undefined
      }
      if (!(await stillWanted(io, req.id))) {
        result = { ...result, detail: clip(`（${ABANDONED_NOTE}）${result.detail}`, req.op === 'command' && result.ok ? MAX_OUTPUT : 200) }
      }
      await st.setControl(io, result)
    } catch (err) {
      try {
        io.log(`asn 控制檔處理失敗：${err instanceof Error ? err.message : String(err)}`)
      } catch {
        /* 吞掉 */
      }
    } finally {
      busy = false
    }
  }

  const snapshot = (io: Io): Promise<boolean> => {
    baseline ??= (async (): Promise<boolean> => {
      const home = await io.home().catch(() => undefined)
      const sid = home ? await io.sid().catch(() => undefined) : undefined
      if (!home || !validSessionId(sid)) {
        baseline = undefined
        return false
      }
      let text: string | undefined
      try {
        text = await io.read(controlPath(home, sid))
      } catch {
        text = await io.read(controlPath(home, sid)).catch(() => undefined)
      }
      try {
        const o = typeof text === 'string' ? (JSON.parse(text) as Record<string, unknown>) : undefined
        if (o?.op === 'submit' && typeof o.id === 'string') atStart = o.id
        return true
      } catch (err) {
        io.log(`asn 控制檔啟動時 JSON 壞掉：${err instanceof Error ? err.message : String(err)}`)
        baselineFails++
        if (baselineFails >= 3) {
          io.log('asn 控制檔啟動時連續三次 JSON 壞掉，先照沒有舊請求處理')
          return true
        }
        baseline = undefined
        return false
      }
    })()
    return baseline
  }

  return { poll, heard, snapshot, inFlight: () => flying.size }
}
