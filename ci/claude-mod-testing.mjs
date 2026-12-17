import { inspect } from 'node:util'

export const registeredTests = []

export function test(name, optionsOrFn, maybeFn) {
  const fn = typeof optionsOrFn === 'function' ? optionsOrFn : maybeFn
  const options = typeof optionsOrFn === 'function' ? {} : (optionsOrFn?.options ?? {})
  registeredTests.push({ name, options, fn })
}

function deepEqual(a, b) {
  if (Object.is(a, b)) return true
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false
  if (a instanceof Date || b instanceof Date) return a instanceof Date && b instanceof Date && a.getTime() === b.getTime()
  if (a instanceof RegExp || b instanceof RegExp) return String(a) === String(b)
  if (Array.isArray(a) !== Array.isArray(b)) return false
  const keysA = Object.keys(a).filter(k => a[k] !== undefined)
  const keysB = Object.keys(b).filter(k => b[k] !== undefined)
  if (keysA.length !== keysB.length) return false
  return keysA.every(k => Object.hasOwn(b, k) && deepEqual(a[k], b[k]))
}

function matchObject(actual, expected) {
  if (typeof expected !== 'object' || expected === null) return deepEqual(actual, expected)
  if (typeof actual !== 'object' || actual === null) return false
  if (Array.isArray(expected)) {
    return Array.isArray(actual) && actual.length === expected.length && expected.every((v, i) => matchObject(actual[i], v))
  }
  return Object.keys(expected).every(k => matchObject(actual[k], expected[k]))
}

function show(value) {
  return inspect(value, { depth: 6, maxArrayLength: 20, breakLength: 120 })
}

export function expect(actual) {
  const build = negated => {
    const check = (pass, label, expected) => {
      if (pass === negated) {
        throw new Error(`expect${negated ? '.not' : ''}.${label} 失敗\n實際：${show(actual)}\n預期：${show(expected)}`)
      }
    }
    return {
      get not() {
        return build(!negated)
      },
      toBe(expected) {
        check(Object.is(actual, expected), 'toBe', expected)
      },
      toEqual(expected) {
        check(deepEqual(actual, expected), 'toEqual', expected)
      },
      toContain(expected) {
        const pass = typeof actual === 'string'
          ? actual.includes(expected)
          : Array.isArray(actual) && actual.some(item => deepEqual(item, expected))
        check(pass, 'toContain', expected)
      },
      toMatchObject(expected) {
        check(matchObject(actual, expected), 'toMatchObject', expected)
      },
      toMatch(expected) {
        const pass = typeof actual === 'string' && (expected instanceof RegExp ? expected.test(actual) : actual.includes(expected))
        check(pass, 'toMatch', expected)
      },
      toBeUndefined() {
        check(actual === undefined, 'toBeUndefined', undefined)
      },
      toBeDefined() {
        check(actual !== undefined, 'toBeDefined', '有值')
      },
      toBeLessThanOrEqual(expected) {
        check(typeof actual === 'number' && actual <= expected, 'toBeLessThanOrEqual', expected)
      },
      toHaveProperty(key, value) {
        const has = actual !== null && typeof actual === 'object' && key in actual
        check(has && (arguments.length < 2 || deepEqual(actual[key], value)), 'toHaveProperty', key)
      },
    }
  }
  return build(false)
}

const VALUE_EVENTS = new Set([
  'agent.list',
  'clock.every',
  'clock.sleep',
  'env.get',
  'fs.read',
  'fs.stat',
  'fs.write',
  'process.run',
  'session.id',
  'session.model',
  'session.usage',
  'store.get',
  'store.set',
  'tool.register',
  'ui.log',
])

export function createHost(pluginRoot) {
  const handlers = []
  const storeData = {}
  const on = (event, filterOrFn, maybeFn) => {
    const entry = {
      event,
      filter: typeof filterOrFn === 'function' ? undefined : filterOrFn,
      fn: typeof filterOrFn === 'function' ? filterOrFn : maybeFn,
      catchFn: undefined,
    }
    handlers.push(entry)
    return {
      catch(fn) {
        entry.catchFn = fn
        return this
      },
    }
  }
  const terminal = (event, e) => {
    if (event === 'clock.sleep') {
      return new Promise(resolve => setTimeout(() => resolve({ value: undefined }), e.ms))
    }
    if (event === 'clock.every') return { value: { cancel() {} } }
    if (event === 'store.get') return { value: storeData[e.key] }
    if (event === 'store.set') {
      storeData[e.key] = e.value
      return { value: undefined }
    }
    if (VALUE_EVENTS.has(event)) return { value: undefined }
    return {}
  }
  const dispatch = (event, e) => {
    const chain = handlers.filter(h => h.event === event && (!h.filter || Object.entries(h.filter).every(([k, v]) => e?.[k] === v)))
    const run = async (index, eventArg) => {
      if (index >= chain.length) return terminal(event, eventArg)
      const entry = chain[index]
      const next = async nextE => {
        next.called = true
        return run(index + 1, nextE)
      }
      next.called = false
      try {
        return await entry.fn($, eventArg, next)
      } catch (err) {
        if (!entry.catchFn) throw err
        return entry.catchFn($, eventArg, next)
      }
    }
    return run(0, e)
  }
  const value = async (event, e) => {
    const result = await dispatch(event, e)
    return result !== null && typeof result === 'object' && 'value' in result ? result.value : result
  }
  const every = (ms, callback) => {
    const e = { ms, callback }
    const chain = handlers.filter(h => h.event === 'clock.every')
    if (chain.length === 0) return { cancel() {} }
    let index = 0
    const runSync = () => {
      if (index >= chain.length) return { value: { cancel() {} } }
      const entry = chain[index++]
      const next = () => runSync()
      next.called = false
      return entry.fn($, e, next)
    }
    const result = runSync()
    if (result !== null && typeof result === 'object' && typeof result.then === 'function') return { cancel() {} }
    const unwrapped = result !== null && typeof result === 'object' && 'value' in result ? result.value : result
    return unwrapped && typeof unwrapped.cancel === 'function' ? unwrapped : { cancel() {} }
  }
  const $ = {
    plugin: { root: pluginRoot },
    env: { get: name => value('env.get', { name }) },
    fs: {
      read: path => value('fs.read', { path }),
      write: (path, text) => value('fs.write', { path, text }),
      stat: path => value('fs.stat', { path }),
    },
    process: { run: (argv, opts = {}) => value('process.run', { argv, ...opts }) },
    ui: { log: text => value('ui.log', { text }) },
    session: {
      id: () => value('session.id', {}),
      model: () => value('session.model', {}),
      usage: () => value('session.usage', {}),
      start: e => dispatch('session.start', e),
      append: e => dispatch('session.append', e),
      end: e => dispatch('session.end', e),
    },
    turn: {
      start: e => dispatch('turn.start', e),
      complete: e => dispatch('turn.complete', e),
    },
    classic: { Stop: e => dispatch('classic.Stop', e) },
    tool: {
      call: e => dispatch('tool.call', e),
      register: def => value('tool.register', def),
    },
    prompt: {
      submit: e => dispatch('prompt.submit', e),
      compose: e => dispatch('prompt.compose', e),
    },
    command: { run: e => dispatch('command.run', e) },
    agent: { list: () => value('agent.list', {}) },
    store: {
      get: key => value('store.get', { key }),
      set: (key, v) => value('store.set', { key, value: v }),
    },
    clock: {
      sleep: ms => value('clock.sleep', { ms }),
      every,
    },
  }
  return { $, on }
}

export const mock = {
  store(on, initial = {}) {
    const data = initial
    on('store.get', (_, e) => ({ value: data[e.key] }))
    on('store.set', (_, e) => {
      data[e.key] = e.value
      return { value: undefined }
    })
    return data
  },
  clock(on, { now = Date.now() } = {}) {
    let current = now
    const timers = []
    const sleepers = []
    const realNow = Date.now
    Date.now = () => current
    on('clock.every', (_, e) => {
      const timer = { ms: e.ms, callback: e.callback, nextAt: current + e.ms, cancelled: false }
      timers.push(timer)
      return { value: { cancel: () => { timer.cancelled = true } } }
    })
    on('clock.sleep', (_, e) => new Promise(resolve => {
      sleepers.push({ at: current + e.ms, resolve: () => resolve({ value: undefined }) })
    }))
    const flush = async () => {
      for (let i = 0; i < 60; i++) await Promise.resolve()
      await new Promise(resolve => setTimeout(resolve, 0))
      for (let i = 0; i < 60; i++) await Promise.resolve()
    }
    return {
      now: () => current,
      async advance(ms) {
        const target = current + ms
        for (;;) {
          const dueTimer = timers.filter(t => !t.cancelled && t.nextAt <= target).sort((a, b) => a.nextAt - b.nextAt)[0]
          const dueSleeper = sleepers.filter(s => s.at <= target).sort((a, b) => a.at - b.at)[0]
          const dueAt = Math.min(dueTimer?.nextAt ?? Infinity, dueSleeper?.at ?? Infinity)
          if (!Number.isFinite(dueAt)) break
          current = Math.max(current, dueAt)
          for (const sleeper of sleepers.filter(s => s.at <= current)) {
            sleepers.splice(sleepers.indexOf(sleeper), 1)
            sleeper.resolve()
          }
          for (const timer of timers.filter(t => !t.cancelled && t.nextAt <= current)) {
            timer.nextAt += timer.ms
            timer.callback()
          }
          await flush()
        }
        current = target
        await flush()
      },
      restore() {
        Date.now = realNow
      },
    }
  },
}
