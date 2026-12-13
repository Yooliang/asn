const { FileTest } = require('internal/test_runner/runner')
const v8reporter = require('internal/test_runner/reporter/v8-serializer')
const { createTestTree } = require('internal/test_runner/harness')
const tree = createTestTree({}, { destinations: [process.stdout], reporters: [], isTestRunner: true })
const item = n => ({ type: 'test:diagnostic', data: { nesting: 0, details: {}, message: 'a'.repeat(n), file: 'f', line: 1, column: 1 } })
const frameOf = async n => { async function* src() { yield item(n) } const out = []; for await (const b of v8reporter(src())) out.push(Buffer.from(b)); return Buffer.concat(out) }
;(async () => {
  const lens = []
  for (let n = 1; n < 600; n++) { const f = await frameOf(n); const len = f.readUInt32BE(2); if ((len & 0xff) === 0xff) lens.push([n, f.length, len]) }
  const tryFeed = async (n1, n2, cut) => {
    const a = await frameOf(n1), b = await frameOf(n2), all = Buffer.concat([a, b])
    const t = new FileTest({ name: 'f', file: 'f', parent: tree.root })
    try { t.parseMessage(all.subarray(0, cut)); t.parseMessage(all.subarray(cut)); return 'ok' } catch (e) { return String(e.message).slice(0, 80) }
  }
  const n2 = lens[0][0], a = await frameOf(5), cuts = {}
  for (let d = 0; d <= 8; d++) cuts[d] = await tryFeed(5, n2, a.length + d)
  process.stdout.write(JSON.stringify({ cuts, whole: await tryFeed(5, n2, 0) }))
})()
