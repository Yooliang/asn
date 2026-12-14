import test from 'node:test'
import assert from 'node:assert/strict'
import { isPurePack } from '../../../ci/pr-checklist.mjs'
import { realBaseline, OTHER, CLEAN, real, makeRepo, nearOnly, nearCleaned, farOnly, MERGE_BODY, memberCleaned } from '../helpers/pr-checklist-stale-repo.mjs'

test('#4023 合併包（pack/ 分支、只有合併提交）：成員已清掉附近的註釋，合併包說明沒有第六項也綠；同樣的內容換成一般分支就紅', () => {
  const r = makeRepo()
  try {
    memberCleaned(r)
    assert.equal(r.evalWith(MERGE_BODY).res.pass, false)
    const name = r.makePack()
    const ok = r.evalWith(MERGE_BODY, name)
    assert.equal(ok.pack, true)
    assert.equal(ok.res.pass, true, ok.res.errors.join('\n'))
    assert.ok(ok.res.lines.some(l => l.includes('合併包只有合併提交')), ok.res.lines.join('\n'))
    assert.equal(r.evalWith(MERGE_BODY, 'feat/pack-like').res.pass, false)
  } finally { r.done() }
})

test('#4023 合併包只認「分支名 pack/ 開頭、且首條線上全是合併提交」：名字像、但中間夾了一個直接改程式的提交，照樣要第六項', () => {
  const r = makeRepo()
  try {
    memberCleaned(r)
    const name = r.makePack()
    r.put(CLEAN, `${real(CLEAN)}\nexport const sneaked4023 = 1\n`)
    r.commit()
    const res = r.evalWith(MERGE_BODY, name)
    assert.equal(res.pack, false)
    assert.equal(res.res.pass, false)
    assert.ok(res.res.errors.some(e => e.includes('說明裡沒有這一項')), res.res.errors.join('\n'))
  } finally { r.done() }
})

test('#4023 合併包只免第六項的填寫：附近還有沒清的註釋、基準檔沒同步照樣紅', () => {
  const r = makeRepo()
  try {
    r.put(OTHER, nearOnly())
    r.commit()
    const stale = r.evalWith(MERGE_BODY, r.makePack())
    assert.equal(stale.pack, true)
    assert.equal(stale.res.pass, false)
    assert.ok(stale.res.errors.some(e => e.includes('還有註釋沒清掉') && e.includes(OTHER)), stale.res.errors.join('\n'))
    assert.ok(stale.res.errors.every(e => !e.includes('說明裡沒有這一項')))
  } finally { r.done() }
})


const directCommitOnPack = r => {
  memberCleaned(r)
  const name = r.makePack()
  r.put(CLEAN, `${real(CLEAN)}\nexport const sneaked4023 = 1\n`)
  r.commit()
  return name
}

test('#4023 照 CI 的形狀（檢出 refs/pull/N/merge：HEAD 是合成合併提交，第一父 main、第二父 PR 尖端）：pack/ 分支夾了直接提交，用事件的 PR 尖端查，不當合併包', () => {
  const r = makeRepo()
  try {
    const name = directCommitOnPack(r)
    const { tip, baseSha } = r.synth(name)
    assert.equal(r.g('rev-list', '--parents', '-n', '1', 'HEAD').trim().split(' ').length, 3)
    assert.equal(r.g('rev-list', '--first-parent', '--no-merges', 'origin/main..HEAD').trim(), '')
    assert.equal(isPurePack('origin/main', name, r.dir, tip), false)
    const res = r.evalWith(MERGE_BODY, name, tip)
    assert.equal(res.pack, false)
    assert.equal(res.res.pass, false)
    assert.ok(res.res.errors.some(e => e.includes('說明裡沒有這一項')), res.res.errors.join('\n'))
    const run = r.runEvent(MERGE_BODY, { headRef: name, headSha: tip, baseSha })
    assert.equal(run.status, 1, run.stdout)
    assert.ok(run.stdout.includes('說明裡沒有這一項'), run.stdout)
  } finally { r.done() }
})

test('#4023 照 CI 的形狀：pack/ 分支真的只有合併提交，用事件的 PR 尖端查，是合併包；成員已清掉的註釋不再要第六項', () => {
  const r = makeRepo()
  try {
    memberCleaned(r)
    const name = r.makePack()
    const { tip, baseSha } = r.synth(name)
    assert.equal(isPurePack('origin/main', name, r.dir, tip), true)
    const res = r.evalWith(MERGE_BODY, name, tip)
    assert.equal(res.pack, true)
    assert.equal(res.res.pass, true, res.res.errors.join('\n'))
    const run = r.runEvent(MERGE_BODY, { headRef: name, headSha: tip, baseSha })
    assert.equal(run.status, 0, run.stdout)
    assert.ok(run.stdout.includes('合併包只有合併提交'), run.stdout)
  } finally { r.done() }
})

test('#4023 事件沒有 PR 尖端時退回 HEAD：本機直接檢出 pack/ 分支的既有行為不變', () => {
  const r = makeRepo()
  try {
    memberCleaned(r)
    const name = r.makePack()
    assert.equal(isPurePack('origin/main', name, r.dir), true)
    assert.equal(r.evalWith(MERGE_BODY, name).pack, true)
    const run = r.runEvent(MERGE_BODY, { headRef: name })
    assert.equal(run.status, 0, run.stdout)
    r.put(CLEAN, `${real(CLEAN)}\nexport const sneaked4023 = 1\n`)
    r.commit()
    assert.equal(isPurePack('origin/main', name, r.dir), false)
  } finally { r.done() }
})

test('#4023 PR 尖端在本地找不到：檢查做不了，紅燈並說明不是 PR 的問題', () => {
  const r = makeRepo()
  try {
    memberCleaned(r)
    const name = r.makePack()
    const { baseSha } = r.synth(name)
    const run = r.runEvent(MERGE_BODY, { headRef: name, headSha: '0'.repeat(40), baseSha })
    assert.equal(run.status, 1, run.stdout)
    assert.ok(run.stdout.includes('取不到這張 PR 的提交結構') && run.stdout.includes('不是你的 PR 有問題'), run.stdout)
  } finally { r.done() }
})

test('#4023 合併包仍查「基準檔同步」：附近的註釋清掉了，基準檔還記著舊數字，照樣紅（合成合併提交形狀）', () => {
  const r = makeRepo()
  try {
    r.put(OTHER, nearCleaned())
    r.commit()
    const name = r.makePack()
    const { tip } = r.synth(name)
    const res = r.evalWith(MERGE_BODY, name, tip)
    assert.equal(res.pack, true)
    assert.equal(res.res.pass, false)
    assert.ok(res.res.errors.some(e => e.includes('基準檔沒同步') && e.includes(OTHER)), res.res.errors.join('\n'))
  } finally { r.done() }
})

test('#4023 合併包仍查「基準數字增加」：基準檔的數字比目標分支多，照樣紅（合成合併提交形狀）', () => {
  const r = makeRepo()
  try {
    r.put(OTHER, farOnly())
    r.baselineWith({ [OTHER]: realBaseline[OTHER] + 1 })
    r.commit()
    const name = r.makePack()
    const { tip } = r.synth(name)
    const res = r.evalWith(MERGE_BODY, name, tip)
    assert.equal(res.pack, true)
    assert.equal(res.res.pass, false)
    assert.ok(res.res.errors.some(e => e.includes('只准減少') && e.includes(OTHER)), res.res.errors.join('\n'))
  } finally { r.done() }
})

test('#4023 直接執行腳本吃事件檔：合併包的判斷結果有傳進檢查，合併包說明沒有第六項綠；同樣內容換成一般分支名就紅', () => {
  const r = makeRepo()
  try {
    memberCleaned(r)
    const name = r.makePack()
    const { tip, baseSha } = r.synth(name)
    const pack = r.runEvent(MERGE_BODY, { headRef: name, headSha: tip, baseSha })
    assert.equal(pack.status, 0, pack.stdout)
    const plain = r.runEvent(MERGE_BODY, { headRef: 'feat/pack-like', headSha: tip, baseSha })
    assert.equal(plain.status, 1, plain.stdout)
    assert.ok(plain.stdout.includes('說明裡沒有這一項'), plain.stdout)
  } finally { r.done() }
})
