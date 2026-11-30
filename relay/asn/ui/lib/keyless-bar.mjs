// 「舊的內建通道夥伴要重新建立」橫幅（#2479）：位置 C（視窗頂端橫幅），和「夥伴資料同步不上」同一條橫幅帶。
// 清單由橋讀出（bridgeApi.status 的 keyless）：removable＝記在名冊裡、可以整批移除的；config＝寫在 agents.json、要本人改檔的。
// 這些檔案只有電腦版的橋在讀，所以只有電腦的 list.html 掛這個元件。這個檔在 node 也要能載入（測試）：Vue 只在元件 setup 裡取用。
import { AsnButton, AsnConfirm, AsnNote } from './ui-kit.mjs'

const ACTION = '移除全部舊筆'
const ACTION_BUSY = '移除中…'
const FAIL_TEXT = '有些沒移除成功，請再按一次'

/** 按了移除之後，最多等橋做完幾次（每次間隔一秒；橋幾秒檢查一次）；超過就照橋回的狀態顯示，之後的定時讀取接手 */
const REMOVE_POLLS = 30
const STEP_MS = 1000

/** 橫幅的狀態與觸發。status：() => Promise<橋狀態>；remove：() => Promise<橋狀態>（要求橋整批移除）；delay 測試可換 */
export function createKeylessWatch({ status, remove, reactive = x => x, delay = ms => new Promise(r => setTimeout(r, ms)) }) {
  const st = reactive({ removable: [], config: [], removing: false, failed: false })
  let asking = false   // 這個畫面送出的移除還沒追完：定時讀取先不蓋掉按鈕狀態
  const apply = s => {
    st.removable = s?.keyless?.removable ?? []
    st.config = s?.keyless?.config ?? []
    st.removing = s?.keyless_removing === true
    st.failed = !st.removing && s?.keyless_remove_fail === true
  }
  // 取不到狀態（舊版後端、橋沒在跑）就不顯示，不吵人
  async function refresh() {
    if (asking) return
    try { apply(await status()) } catch { apply(null) }
  }
  async function doRemove() {
    if (st.removing) return false
    asking = true
    st.removing = true
    st.failed = false
    try {
      let s = await remove()
      for (let i = 0; i < REMOVE_POLLS && s?.keyless_removing === true; i++) {
        await delay(STEP_MS)
        s = await status()
      }
      apply(s)
    } catch {
      // 要求沒送到（橋沒在跑等）：清單留著、講沒成功、按鈕恢復；原文由後端出口寫進 log
      st.removing = false
      st.failed = true
    } finally {
      asking = false
    }
    return true
  }
  return { st, refresh, remove: doRemove }
}

export const KeylessBar = {
  name: 'KeylessBar',
  components: { AsnNote, AsnButton, AsnConfirm },
  props: {
    removable: { type: Array, default: () => [] },
    config: { type: Array, default: () => [] },
    removing: { type: Boolean, default: false },
    failed: { type: Boolean, default: false },
  },
  emits: ['remove'],
  setup(props, { emit }) {
    const { computed, ref } = globalThis.Vue
    const asking = ref(false)
    const lines = computed(() => {
      const all = [...new Set([...props.removable, ...props.config])]
      const out = []
      // 一筆能移除的都沒有時不叫人移除：能做的事寫在下一行
      if (all.length) out.push(`有 ${all.length} 個舊的內建通道夥伴要重新建立：${all.join('、')}。${props.removable.length ? '請移除後開新夥伴。' : ''}`)
      if (props.config.length) out.push(`${[...new Set(props.config)].join('、')} 寫在 agents.json，請改 agents.json`)
      if (props.failed) out.push(FAIL_TEXT)
      return out
    })
    const canRemove = computed(() => props.removable.length > 0 || props.failed)
    const confirmText = computed(() => (props.removable.length
      ? `要移除 ${props.removable.length} 筆舊的內建通道夥伴嗎？移除後要另外開新夥伴。`
      : '現在讀得到的舊筆有 0 筆，要再移除一次嗎？'))
    const yes = () => { asking.value = false; emit('remove') }
    return { asking, lines, canRemove, confirmText, yes, ACTION, ACTION_BUSY }
  },
  template: `<asn-confirm v-if="asking && canRemove" danger :text="confirmText" :yes="ACTION" @yes="yes" @no="asking = false"></asn-confirm><asn-note v-else-if="canRemove" kind="warn" banner><template v-for="(line, i) in lines" :key="i"><br v-if="i">{{ line }}</template><template #action><asn-button level="text" :disabled="removing" @click="asking = true">{{ removing ? ACTION_BUSY : ACTION }}</asn-button></template></asn-note><asn-note v-else-if="lines.length" banner><template v-for="(line, i) in lines" :key="i"><br v-if="i">{{ line }}</template></asn-note>`,
}
