export const CONNECTION_ERROR_CODES = Object.freeze([
  'ERR_NO_BUFFER_SPACE',
  'ERR_INSUFFICIENT_RESOURCES',
  'ERR_CONNECTION_RESET',
  'ERR_CONNECTION_REFUSED',
  'ERR_CONNECTION_CLOSED',
  'ERR_CONNECTION_ABORTED',
  'ERR_EMPTY_RESPONSE',
  'ERR_SOCKET_NOT_CONNECTED',
])

export const BROWSER_ERROR_PREFIX = '瀏覽器錯誤：'

const CONNECTION_PATTERN = new RegExp(`net::(?:${CONNECTION_ERROR_CODES.join('|')})(?![A-Z_])`)

export const isConnectionError = problem => typeof problem === 'string' && problem.startsWith(BROWSER_ERROR_PREFIX) && CONNECTION_PATTERN.test(problem)

export const isConnectionOnly = problems => Array.isArray(problems) && problems.length > 0 && problems.every(isConnectionError)

export async function runWithRetry(run, name, { log = console.info } = {}) {
  const first = await run()
  if (!isConnectionOnly(first.problems)) return first
  log(`[冒煙] ${name} 碰到連線層錯誤，重跑一次：${first.problems.join('；')}`)
  return run()
}

export async function warmUp(open, { log = console.info } = {}) {
  try {
    const check = await open()
    if (check?.ok === false) log(`[冒煙] 暖機沒載完，這一次不算結果：${check.why ?? ''}`)
  } catch (e) {
    log(`[冒煙] 暖機沒成功，這一次不算結果：${e?.message ?? e}`)
  }
}
