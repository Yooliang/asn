export const FLAGS = Object.freeze({
  url: { type: 'string', required: true },
  mode: { type: 'string', default: 'app' },
  start: { type: 'number', default: 100 },
  max: { type: 'number', default: 10000 },
  'hold-ms': { type: 'number', default: 300000 },
  rate: { type: 'number', default: 200 },
  sample: { type: 'number', default: 200 },
  'ping-ms': { type: 'number', default: 5000 },
  'stop-fail-rate': { type: 'number', default: 0.05 },
  'stop-p95-ms': { type: 'number', default: 1000 },
  'connect-timeout-ms': { type: 'number', default: 15000 },
})

export const MODES = Object.freeze(['app', 'auto', 'proto'])

export const percentile = (sorted, p) => (sorted.length === 0 ? null : sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)])

export const summarize = values => {
  const sorted = [...values].sort((a, b) => a - b)
  return { count: sorted.length, p50: percentile(sorted, 50), p95: percentile(sorted, 95), max: sorted.length === 0 ? null : sorted[sorted.length - 1] }
}

export const stageTargets = (start, max) => {
  if (!(start >= 1) || !(max >= start)) throw new Error('start 要 >= 1、max 要 >= start')
  const out = []
  for (let n = start; n < max; n *= 2) out.push(n)
  out.push(max)
  return out
}

export const parseArgs = argv => {
  const opts = {}
  for (const [name, spec] of Object.entries(FLAGS)) if ('default' in spec) opts[name] = spec.default
  for (let i = 0; i < argv.length; i += 2) {
    const name = argv[i]?.replace(/^--/, '')
    const spec = FLAGS[name]
    if (!argv[i]?.startsWith('--') || !spec) throw new Error('不認得的參數：' + argv[i])
    const raw = argv[i + 1]
    if (raw === undefined) throw new Error('參數沒有值：' + argv[i])
    opts[name] = spec.type === 'number' ? Number(raw) : raw
    if (spec.type === 'number' && !Number.isFinite(opts[name])) throw new Error('參數要是數字：' + argv[i])
  }
  for (const [name, spec] of Object.entries(FLAGS)) if (spec.required && opts[name] === undefined) throw new Error('缺少參數：--' + name)
  if (!MODES.includes(opts.mode)) throw new Error('mode 只能是 ' + MODES.join('、'))
  return opts
}

export const stopReason = (stage, opts) => {
  const attempted = stage.opened + stage.failed
  if (attempted > 0 && stage.failed / attempted > opts['stop-fail-rate']) return '連線失敗率 ' + (stage.failed / attempted).toFixed(3) + ' 超過 ' + opts['stop-fail-rate']
  if (stage.rtt.p95 !== null && stage.rtt.p95 > opts['stop-p95-ms']) return '往返延遲 p95 ' + stage.rtt.p95 + ' 毫秒超過 ' + opts['stop-p95-ms']
  return null
}
