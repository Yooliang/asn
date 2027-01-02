import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { branchesOf, modulesOf, read, scan, startupOf } from '../helpers/headless-gaps.mjs'

const golden = JSON.parse(fs.readFileSync(new URL('../golden/headless-gaps.json', import.meta.url), 'utf8'))
const now = scan()
const HOW = '沒畫面的橋（asn-bridge）要有跟電腦版一樣的功能（#8607）。兩版都該有的就拿掉分岔、放進共用的地方；真的只有畫面才需要，才在 app/test/golden/headless-gaps.json 登記一行理由。'

test('#8607 橋和它用到的程式，只給電腦版的分岔都登記了理由，處數一致', () => {
  const want = Object.fromEntries(Object.entries(golden.branches).map(([f, v]) => [f, v.n]))
  assert.deepEqual(now.branches, want, HOW)
})

test('#8607 只編進電腦版的模組都登記了理由', () => {
  assert.deepEqual(now.modules, Object.keys(golden.modules).sort(), HOW)
})

test('#8607 電腦版開機會起的工作，沒畫面的橋也起，或登記了不起的理由', () => {
  assert.deepEqual(now.startup, Object.keys(golden.startup).sort(), HOW)
  for (const [name, v] of Object.entries(golden.startup)) {
    if (!v.headless) continue
    const [file, needle] = v.headless.split('#')
    const call = needle ?? name
    assert.match(read(file), new RegExp(`\\b${call}\\b`), `${name}：${file} 裡找不到 ${call}，沒畫面的橋沒有起這個工作`)
  }
})

test('#8607 理由都是中文寫的一句話，不留空', () => {
  for (const [name, why] of [...Object.entries(golden.branches).map(([k, v]) => [k, v.why]), ...Object.entries(golden.modules), ...Object.entries(golden.startup).filter(([, v]) => !v.headless).map(([k, v]) => [k, v.why])]) {
    assert.match(why ?? '', /[\u4e00-\u9fff]{3,}/, name)
  }
})

test('#8607 清單抓得到：新增分岔、新增只給電腦版的模組、開機多起一個工作', () => {
  assert.equal(branchesOf('#[cfg(feature = "gui")]\nfn a() {}\n    #[cfg(not(all(feature = "gui", not(test))))]\n    {}\nlet x = cfg!(feature = "gui");\n'), 3)
  assert.equal(branchesOf('#[cfg(all(test, feature = "gui"))]\nmod t;\n#[cfg_attr(feature = "gui", tauri::command)]\nfn b() {}\n'), 0)
  assert.deepEqual(modulesOf('#[path = "a/b.rs"] #[cfg(feature = "gui")]\n#[cfg(desktop)]\nmod fresh;\n#[cfg(desktop)]\nmod shared;\n'), ['fresh'])
  assert.deepEqual(startupOf('spawn(new_quota::run_loop(a)); spawn_blocking(x::check_on_start); thing::start(b); start_new_poller(c);'), ['new_quota::run_loop', 'x::check_on_start', 'thing::start', 'start_new_poller'])
})
