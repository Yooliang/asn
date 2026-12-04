// 「自動發佈的告警沒能送到群組」橫幅（#2440）：位置 C（視窗頂端橫幅），和「需要重新登入」「名單傳不上去」「有新版」同一條橫幅帶。
// 橋（Rust）在「後台不接受」或「試了 24 小時都沒寄成」時才算失敗（只有設了群組的那台會出現），恢復就收掉；
// 畫面只讀橋的狀態（bridgeApi.status 的 sys_alert_fail），不自己判斷。按「重試」會要求橋馬上把寄不出去的告警再寄一次。
// 自動發佈的告警代寄只有電腦版的橋在做，手機沒有這條路，所以只有電腦的 list.html 掛這個元件。
// 這個檔在 node 也要能載入（測試）：不取用 Vue；狀態與重試的機制共用 roster-fail-bar.mjs 的 createRosterFailWatch（換欄位名）。
import { AsnButton, AsnNote } from '../core/ui-kit.mjs'
import { createRosterFailWatch } from '../roster/roster-fail-bar.mjs'

/** 橫幅文字：講發生什麼、怎麼辦（開發紀律第四節；狀態碼與原文只進 log） */
export const SYS_ALERT_TEXT = '自動發佈出狀況的通知沒能送到群組，請到群組確認目前的狀況。也可以現在按「重試」，ASN 會再寄一次。'
export const SYS_ALERT_ACTION = '重試'
export const SYS_ALERT_ACTION_BUSY = '重試中…'

/** 橋狀態裡的兩個欄位名 */
export const SYS_ALERT_FAIL_KEY = 'sys_alert_fail'
export const SYS_ALERT_RETRYING_KEY = 'sys_alert_retrying'

/** 橫幅的狀態與觸發：機制同名單橫幅（取不到狀態不顯示、重試連按只送一次、做完按鈕恢復） */
export function createSysAlertWatch({ status, retry, reactive, delay }) {
  return createRosterFailWatch({ status, retry, reactive, delay, failKey: SYS_ALERT_FAIL_KEY, retryingKey: SYS_ALERT_RETRYING_KEY })
}

export const SysAlertBar = {
  name: 'SysAlertBar',
  components: { AsnNote, AsnButton },
  props: {
    show: { type: Boolean, default: false },
    retrying: { type: Boolean, default: false },
  },
  emits: ['retry'],
  setup() {
    return { SYS_ALERT_TEXT, SYS_ALERT_ACTION, SYS_ALERT_ACTION_BUSY }
  },
  template: `<asn-note v-if="show" kind="warn" banner>{{ SYS_ALERT_TEXT }}<template #action><asn-button level="text" :disabled="retrying" @click="$emit('retry')">{{ retrying ? SYS_ALERT_ACTION_BUSY : SYS_ALERT_ACTION }}</asn-button></template></asn-note>`,
}
