import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { withRepo } from '../helpers/release-line-repo.mjs'
import { createGh, lineGh, openLine, run } from '../helpers/release-line-tag-rig.mjs'
import { writeRelease, SKIPPED_NOTE } from '../../../release/release_pr.mjs'
import { changelogProblems } from '../../../release/release_auto.mjs'

const read = work => fs.readFileSync(path.join(work, 'app/CHANGELOG.md'), 'utf8')

const opened = (work, base, version, published = '0.3.29') => {
  writeRelease(work, { version, date: '2026-12-17', lines: ['修正：新的一條'], base, published })
  return read(work)
}

test('#4661 打標籤：開線補上的「沒有上架」段落，打標籤前的檢查要放行', () => {
  withRepo({}, ({ git, work }) => {
    const base = git(['show', 'HEAD:app/CHANGELOG.md'])
    const tip = opened(work, base, '0.3.32')
    assert.equal(tip.split(SKIPPED_NOTE('0.3.32')).length - 1, 2)
    assert.deepEqual(changelogProblems({ base, tip, version: '0.3.32', published: '0.3.29' }), [])
  })
})

test('#4661 打標籤：底稿已有「已寫進主線但沒上架」的段落，改寫成沒有上架也放行，原樣留著也放行', () => {
  withRepo({}, ({ git, work }) => {
    const plain = git(['show', 'HEAD:app/CHANGELOG.md'])
    const base = plain.replace('## ', '## 0.3.31（2026-12-16）\n- 修正：主線上的一條\n\n## 0.3.30（2026-12-16）\n- 修正：另一條\n\n## ')
    const kept = opened(work, base, '0.3.32')
    assert.deepEqual(changelogProblems({ base, tip: kept, version: '0.3.32', published: '0.3.29' }), [])
    const rewritten = kept.replace('- 修正：主線上的一條', `- ${SKIPPED_NOTE('0.3.32')}`).replace('- 修正：另一條', `- ${SKIPPED_NOTE('0.3.32')}`)
    assert.deepEqual(changelogProblems({ base, tip: rewritten, version: '0.3.32', published: '0.3.29' }), [])
  })
})

test('#4661 打標籤：已上架的舊段落、被放棄版號以外的段落，一個字都不能動', () => {
  withRepo({}, ({ git, work }) => {
    const plain = git(['show', 'HEAD:app/CHANGELOG.md'])
    const base = plain.replace('## ', '## 0.3.31（2026-12-16）\n- 修正：主線上的一條\n\n## ')
    const good = opened(work, base, '0.3.32')
    const published = good.replace('- 改善：舊的一條', '- 改善：被改過的一條')
    assert.notEqual(published, good)
    assert.equal(changelogProblems({ base, tip: published, version: '0.3.32', published: '0.3.29' }).length, 1)
    const noPublished = changelogProblems({ base, tip: good.replace('- 修正：主線上的一條', `- ${SKIPPED_NOTE('0.3.32')}`), version: '0.3.32' })
    assert.equal(noPublished.length, 1)
    const dropped = good.replace(/## 0\.3\.31（[^\n]*\n- [^\n]*\n\n/, '')
    assert.notEqual(dropped, good)
    assert.equal(changelogProblems({ base, tip: dropped, version: '0.3.32', published: '0.3.29' }).length, 0)
    const extra = good.replace('## 0.3.29', '## 0.3.28（2026-12-01）\n- 修正：多出來的\n\n## 0.3.29')
    assert.equal(changelogProblems({ base, tip: extra, version: '0.3.32', published: '0.3.29' }).length, 1)
  })
})

test('#4661 打標籤：最上面不是剛好一段這一版，照舊擋下', () => {
  const base = '# 版本記錄\n\n## 0.3.29（2026-12-15）\n- 改善：舊的一條\n'
  const tip = '# 版本記錄\n\n## 0.3.30（2026-12-17）\n- 修正：甲\n\n## 0.3.29（2026-12-15）\n- 改善：舊的一條\n'
  assert.deepEqual(changelogProblems({ base, tip, version: '0.3.30', published: '0.3.29' }), [])
  assert.equal(changelogProblems({ base, tip, version: '0.3.31', published: '0.3.29' }).length, 1)
})

test('#4661 打標籤：放棄過一版之後開的發版線，帶著「沒有上架」段落打得了標籤', () => {
  withRepo({ packs: 8, tags: ['v0.3.30', 'android-v0.3.30', 'linux-v0.3.30'] }, ({ git }) => {
    git(['push', '--quiet', 'origin', 'HEAD:refs/heads/release-abandoned/0.3.30'])
    const gh = lineGh({ git, body: openLine(git, createGh({ published: ['v0.3.29'], drafts: ['v0.3.30'] })) })
    gh.open = 'release/0.3.31'
    gh.version = '0.3.31'
    const result = run(git, gh)
    assert.equal(result.status, 'tagged', result.text)
    git(['fetch', '--quiet', 'origin', 'release/0.3.31'])
    assert.ok(git(['show', 'FETCH_HEAD:app/CHANGELOG.md']).includes(SKIPPED_NOTE('0.3.31')))
  })
})

test('#4661 打標籤：已上架的段落刪掉或改成「沒有上架」、沒上架的段落寫別的字，都擋', () => {
  const published = '## 0.3.29（2026-12-15）\n- 改善：舊的一條\n\n'
  const oldest = '## 0.3.28（2026-12-01）\n- 修正：更舊的一條\n'
  const base = `# 版本記錄\n\n${published}${oldest}`
  const blocked = below => changelogProblems({ base, tip: `# 版本記錄\n\n## 0.3.32（2026-12-17）\n- 修正：甲\n\n${below}`, version: '0.3.32', published: '0.3.29' }).length
  assert.equal(blocked(`${published}${oldest}`), 0)
  assert.equal(blocked(oldest), 1, '刪掉最近上架那一段')
  assert.equal(blocked(published), 1, '刪掉最舊那一段')
  assert.equal(blocked(`## 0.3.29（2026-12-15）\n- ${SKIPPED_NOTE('0.3.32')}\n\n${oldest}`), 1, '已上架改成沒有上架')
  assert.equal(blocked(`## 0.3.31（2026-12-16）\n- 修正：偷塞的\n\n${published}${oldest}`), 1, '沒上架段落寫別的字')
})
