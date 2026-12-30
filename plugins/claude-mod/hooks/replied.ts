export type Reply = 'replied' | 'open' | 'gone' | 'old' | 'down'
export type Run = (argv: string[]) => Promise<{ exitCode: number; stdout: string; stderr?: string }>

const CODES = new Set(['replied', 'open', 'unknown'])
const ID_RE = /^[A-Za-z0-9-]{1,64}$/
const OLD_MARK = '不認得的子命令'
export const ASK_TIMEOUT_MS = 15000

export const askArgv = (cli: string, ids: readonly string[]): string[] | undefined => {
  const clean = [...new Set(ids.filter(id => ID_RE.test(id)))]
  return cli.trim() && clean.length > 0 ? [cli.trim(), 'replied', ...clean, '--json'] : undefined
}

export const parseAnswers = (ids: readonly string[], exitCode: number, stdout: string, stderr = ''): Map<string, Reply> => {
  const out = new Map<string, Reply>()
  const fail: Reply = exitCode !== 0 && (stderr + stdout).includes(OLD_MARK) ? 'old' : 'down'
  let body: Record<string, unknown> | undefined
  if (exitCode === 0) {
    try {
      const v = JSON.parse(stdout.trim())
      body = v && typeof v === 'object' && !Array.isArray(v) ? v : undefined
    } catch {}
  }
  for (const id of ids) {
    const code = body?.[id]
    out.set(id, typeof code === 'string' && CODES.has(code) ? (code === 'unknown' ? 'gone' : (code as Reply)) : fail)
  }
  return out
}

export type Asker = (ids: readonly string[]) => Promise<Map<string, Reply>>

export const createAsker = (cli: () => Promise<string | undefined>, run: Run): Asker => async ids => {
  const argv = askArgv((await cli().catch(() => undefined)) ?? '', ids)
  if (!argv) return parseAnswers(ids, 1, '')
  try {
    const r = await run(argv)
    return parseAnswers(ids, r.exitCode, r.stdout, r.stderr)
  } catch {
    return parseAnswers(ids, 1, '')
  }
}

export const isReplied = (answers: ReadonlyMap<string, Reply>, id: string): boolean => answers.get(id) === 'replied'

export const isKnown = (answers: ReadonlyMap<string, Reply>, id: string): boolean => {
  const a = answers.get(id)
  return a === 'replied' || a === 'open'
}

export const WHY_TEXT: Record<'old' | 'down' | 'gone', string> = {
  old: '這台的 asn-cli 太舊，沒有「問信回過沒」的功能，先當作還沒回；更新 ASN 後會恢復',
  down: '問不到這封信回過沒（asn-cli 跑不起來或身分讀不到），先當作還沒回',
  gone: '收發室查無這封信的紀錄，先當作還沒回',
}

export const whyLine = (answers: ReadonlyMap<string, Reply>, ids: readonly string[]): string | undefined => {
  const kinds = [...new Set(ids.map(id => answers.get(id)).filter((a): a is 'old' | 'down' | 'gone' => a === 'old' || a === 'down' || a === 'gone'))]
  return kinds.length > 0 ? kinds.map(k => WHY_TEXT[k]).join('；') : undefined
}

export const whyLog = (answers: ReadonlyMap<string, Reply>, ids: readonly string[]): string[] =>
  ids.flatMap(id => {
    const a = answers.get(id)
    return a === 'old' || a === 'down' || a === 'gone' ? [`asn 問回信狀況 ${id}：${a}`] : []
  })
