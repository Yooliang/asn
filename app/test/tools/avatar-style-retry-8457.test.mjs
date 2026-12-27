import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { BUNDLE_DIR, bundleScripts } from '../../../build/lib/bundle-scripts.mjs'
import { tmpDir } from '../helpers/tmp-dir.mjs'

const UI = fileURLToPath(new URL('../../ui/', import.meta.url))
const REPO = fileURLToPath(new URL('../../../', import.meta.url))
const STYLE = 'thumbs'

for (const bundled of [true, false]) {
  test(`#8457 ${bundled ? '網頁版合起來的程式' : '電腦版、手機版的原本小檔'}：頭像風格第一次沒載到，壞掉的那次被記住了，再載會換網址重新去拿`, async () => {
    const root = tmpDir('asn-avatar-retry-')
    fs.cpSync(path.join(UI, 'lib'), path.join(root, 'lib'), { recursive: true })
    fs.cpSync(path.join(UI, 'vendor'), path.join(root, 'vendor'), { recursive: true })
    if (bundled) await bundleScripts({ repo: REPO, built: root, entries: { avatar: 'lib/avatar/avatar-style.mjs' } })
    const file = path.join(root, 'vendor', `dicebear-${STYLE}.mjs`), away = `${file}.away`
    fs.renameSync(file, away)
    fs.writeFileSync(file, 'throw new Error("這次沒載到")')
    const { loadAvatarStyle, avatarStyleBroken } = await import(pathToFileURL(path.join(root, bundled ? `${BUNDLE_DIR}/avatar.js` : 'lib/avatar/avatar-style.mjs')).href)
    const real = globalThis.console.info
    globalThis.console.info = () => {}
    try {
      assert.equal(await loadAvatarStyle(STYLE), null)
    } finally { globalThis.console.info = real }
    assert.equal(avatarStyleBroken(STYLE), true)
    fs.renameSync(away, file)
    assert.equal(typeof (await loadAvatarStyle(STYLE))?.create, 'function')
    assert.equal(avatarStyleBroken(STYLE), false)
  })
}
