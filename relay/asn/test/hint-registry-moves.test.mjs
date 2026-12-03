// #2479 目錄整理：Rust 檔搬進分組資料夾後，hint-registry 的「基準檔只准往下降」（和 PR base 比）要看得懂搬檔。
// base 的基準檔記的是舊路徑（input_consent.rs），這張 PR 的基準檔記新路徑（device/input_consent.rs）；
// 沒有改名對照，同一處呼叫點會被當成「base 0 → 現在 1」的新增而紅。有對照要綠，真的多一處要照樣紅。
// 純函式（compareToBase、renameNativeFiles、renamesFromNameStatus）用假資料驗；真實資料的比對由 hint-registry.test.mjs 的
// 「基準檔只准往下降」那一條跑（本機拿 origin/main、CI 拿 PR 的 base）。
// 注意：下面 import 的是 hint-registry.test.mjs 本身，它頂層的測試在這個檔的行程裡也會再跑一次（沒有副作用，只是多花幾秒）。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { compareToBase, renameNativeFiles, renamesFromNameStatus } from './hint-registry.test.mjs'

const gold = native => ({ kinds: 3, oldClasses: 5, classKinds: {}, native })
const compare = (baseNative, headNative, renames) => compareToBase({ mainGolden: gold(baseNative), golden: gold(headNative), backfilled: 0, baseNativeSites: {}, renames })
const MOVES = { 'input_consent.rs': 'device/input_consent.rs', 'wins.rs': 'shell/wins.rs' }

test('搬檔對照：base 舊路徑 1 處、head 新路徑 1 處，有給改名對照 → 沒有變多、也沒有變少', () => {
  const d = compare({ 'rust-dialog': { 'input_consent.rs': 1 } }, { 'rust-dialog': { 'device/input_consent.rs': 1 } }, MOVES)
  assert.deepEqual(d, { grew: [], shrank: [] })
})

test('搬檔對照：有給改名對照，但搬完那個檔多了一處 → 照樣紅（搬檔蓋不掉真的新增）', () => {
  const d = compare({ 'rust-dialog': { 'input_consent.rs': 1 } }, { 'rust-dialog': { 'device/input_consent.rs': 2 } }, MOVES)
  assert.equal(d.grew.length, 1)
  assert.match(d.grew[0], /rust-dialog 在 device\/input_consent\.rs（基準 1，現在 2）/)
  // 別的檔多一處也照樣紅
  const other = compare({ 'rust-dialog': { 'input_consent.rs': 1 } }, { 'rust-dialog': { 'device/input_consent.rs': 1, 'device/presence.rs': 1 } }, MOVES)
  assert.equal(other.grew.length, 1)
})

test('搬檔對照：沒給改名對照＝現行行為，搬檔會被當成新增（舊程式會紅在這裡）', () => {
  const base = { 'rust-dialog': { 'input_consent.rs': 1 } }
  const head = { 'rust-dialog': { 'device/input_consent.rs': 1 } }
  const none = compare(base, head, undefined)
  assert.equal(none.grew.length, 1, '舊路徑沒人對得上，新路徑被算成 base 0 → 現在 1')
  assert.match(none.grew[0], /rust-dialog 在 device\/input_consent\.rs（基準 0，現在 1）/)
  assert.deepEqual(compare(base, head, {}), none, '給空對照和不給一樣')
  assert.equal(compare(base, head, { 'wins.rs': 'shell/wins.rs' }).grew.length, 1, '對照裡沒有這個檔就不會換')
})

test('搬檔對照：base 沒記的原生類（用 base 的程式掃出來的數字）也照對照換路徑', () => {
  const d = compareToBase({
    mainGolden: gold({}), golden: gold({ 'rust-toast-window': { 'shell/wins.rs': 1 } }), backfilled: 0,
    baseNativeSites: { 'rust-toast-window': { 'wins.rs': 1 } }, renames: MOVES,
  })
  assert.deepEqual(d, { grew: [], shrank: [] })
})

test('搬檔對照：大檔切子模組（fold）與搬檔一起來 → 子模組處數算回搬後的本檔，總數照樣只准降', () => {
  const base = { 'rust-dialog': { 'acct_remote.rs': 3 } }
  const renames = { 'acct_remote.rs': 'accounts/acct_remote.rs' }
  const head = { 'rust-dialog': { 'accounts/acct_remote.rs': 1, 'accounts/acct_remote/build.rs': 2 } }
  assert.deepEqual(compare(base, head, renames), { grew: [], shrank: [] })
  const more = { 'rust-dialog': { 'accounts/acct_remote.rs': 1, 'accounts/acct_remote/build.rs': 3 } }
  assert.equal(compare(base, more, renames).grew.length, 1)
})

test('renameNativeFiles：同一個新路徑的處數相加；不改傳進來的物件；沒在對照裡的檔原樣', () => {
  const nat = { 'rust-dialog': { 'input_consent.rs': 1, 'device/presence.rs': 1 }, 'kotlin-permission': { 'CallVoice.kt': 2 } }
  const copy = structuredClone(nat)
  assert.deepEqual(renameNativeFiles(nat, MOVES), { 'rust-dialog': { 'device/input_consent.rs': 1, 'device/presence.rs': 1 }, 'kotlin-permission': { 'CallVoice.kt': 2 } })
  assert.deepEqual(nat, copy)
  assert.deepEqual(renameNativeFiles({ k: { 'a.rs': 1, 'b.rs': 2 } }, { 'a.rs': 'x.rs', 'b.rs': 'x.rs' }), { k: { 'x.rs': 3 } })
  assert.deepEqual(renameNativeFiles({ k: { 'constructor.rs': 1 } }), { k: { 'constructor.rs': 1 } })
})

test('renamesFromNameStatus：只收 src-tauri/src 底下 .rs 的改名（R 開頭，含有改內容的 R095）；其他狀態、其他資料夾、其他副檔名、複製都不收', () => {
  const S = 'relay/asn/src-tauri/src/'
  const text = [
    'R100', `${S}input_consent.rs`, `${S}device/input_consent.rs`,
    'M', `${S}lib.rs`,
    'R095', `${S}wins.rs`, `${S}shell/wins.rs`,
    'R090', 'relay/asn/ui/a.js', 'relay/asn/ui/lib/a.js',
    'R100', `${S}c.rs`, 'relay/asn/ui/c.rs',
    'R100', 'relay/asn/src-tauri/gen/A.kt', 'relay/asn/src-tauri/gen/B.kt',
    'R100', `${S}d.txt`, `${S}x/d.txt`,
    'C100', `${S}copy_from.rs`, `${S}copy_to.rs`,
    'A', `${S}new.rs`,
    'D', `${S}gone.rs`,
    'R100', `${S}acct_remote/tests.rs`, `${S}accounts/acct_remote/tests.rs`,
    '',
  ].join('\0')
  assert.deepEqual(renamesFromNameStatus(text), {
    'input_consent.rs': 'device/input_consent.rs',
    'wins.rs': 'shell/wins.rs',
    'acct_remote/tests.rs': 'accounts/acct_remote/tests.rs',
  })
  assert.deepEqual(renamesFromNameStatus(''), {})
})
