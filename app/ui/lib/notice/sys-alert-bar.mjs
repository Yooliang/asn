import { createRosterFailWatch } from '../roster/roster-fail-bar.mjs'

export const SYS_ALERT_TEXT = '自動發佈出狀況的通知沒能送到群組，請到群組確認目前的狀況。也可以現在按「重試」，ASN 會再寄一次。'
export const SYS_ALERT_ACTION = '重試'
export const SYS_ALERT_ACTION_BUSY = '重試中…'

export const SYS_ALERT_FAIL_KEY = 'sys_alert_fail'
export const SYS_ALERT_RETRYING_KEY = 'sys_alert_retrying'

export function createSysAlertWatch({ status, retry, reactive, delay }) {
  return createRosterFailWatch({ status, retry, reactive, delay, failKey: SYS_ALERT_FAIL_KEY, retryingKey: SYS_ALERT_RETRYING_KEY })
}
