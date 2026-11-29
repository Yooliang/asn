// 「夥伴資料暫時同步不上」橫幅（#2559）：位置 C（視窗頂端橫幅），和「需要重新登入」「名單傳不上去」「有新版」同一條橫幅帶。
// 橋（Rust）連續同步失敗滿 30 分鐘才算失敗，成功一次就恢復；畫面只讀橋的狀態（bridgeApi.status 的 partner_sync_fail），不自己判斷時間。
// 按「重試」會要求橋馬上再同步一次。夥伴資料同步只有電腦版的橋在做，手機沒有這條路，所以只有電腦的 list.html 掛這個元件。
// 這個檔在 node 也要能載入（測試）：不取用 Vue；狀態與重試的機制共用 roster-fail-bar.mjs 的 createRosterFailWatch（換欄位名）。
import { AsnButton, AsnNote } from './ui-kit.mjs'
import { createRosterFailWatch } from './roster-fail-bar.mjs'

/** 橫幅文字：講發生什麼、影響什麼、ASN 會做什麼（開發紀律第四節；狀態碼與原文只進 log） */
export const PARTNER_SYNC_TEXT = '這台的夥伴資料暫時同步不上，其他設備看到的夥伴可能不是最新的。ASN 會繼續自動重試，也可以現在按「重試」。'
export const PARTNER_SYNC_ACTION = '重試'
export const PARTNER_SYNC_ACTION_BUSY = '重試中…'

/** 橋狀態裡的兩個欄位名 */
export const PARTNER_SYNC_FAIL_KEY = 'partner_sync_fail'
export const PARTNER_SYNC_RETRYING_KEY = 'partner_sync_retrying'

/** 橫幅的狀態與觸發：機制同名單橫幅（取不到狀態不顯示、重試連按只送一次、做完按鈕恢復） */
export function createPartnerSyncWatch({ status, retry, reactive, delay }) {
  return createRosterFailWatch({ status, retry, reactive, delay, failKey: PARTNER_SYNC_FAIL_KEY, retryingKey: PARTNER_SYNC_RETRYING_KEY })
}

export const PartnerSyncBar = {
  name: 'PartnerSyncBar',
  components: { AsnNote, AsnButton },
  props: {
    show: { type: Boolean, default: false },
    retrying: { type: Boolean, default: false },
  },
  emits: ['retry'],
  setup() {
    return { PARTNER_SYNC_TEXT, PARTNER_SYNC_ACTION, PARTNER_SYNC_ACTION_BUSY }
  },
  template: `<asn-note v-if="show" kind="warn" banner>{{ PARTNER_SYNC_TEXT }}<template #action><asn-button level="text" :disabled="retrying" @click="$emit('retry')">{{ retrying ? PARTNER_SYNC_ACTION_BUSY : PARTNER_SYNC_ACTION }}</asn-button></template></asn-note>`,
}
