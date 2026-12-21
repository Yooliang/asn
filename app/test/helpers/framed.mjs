import vm from 'node:vm'

export const PREVIEW_ORIGIN = 'http://preview.local'

export const framed = (code, { width = 900, extra = {} } = {}) => {
  const parent = {}
  const handlers = []
  const window = { innerWidth: width, parent, ...extra.window }
  vm.runInNewContext(code, {
    window, location: { origin: PREVIEW_ORIGIN, search: extra.search ?? '' }, URLSearchParams, setTimeout, console,
    addEventListener: (type, run) => (type === 'message' ? handlers.push(run) : run()),
    ...extra.globals,
  })
  const post = (data, { source = parent, origin = PREVIEW_ORIGIN } = {}) => handlers.forEach(run => run({ data, source, origin }))
  return { window, post }
}

export const aroundHost = (base, extra = {}) => {
  const around = []
  return { __TAURI__: { core: { invoke: (cmd, args) => around.reduce((next, run) => (c, a) => run(c, a, next), base)(cmd, args) } }, __smokeAround: around, ...extra }
}
