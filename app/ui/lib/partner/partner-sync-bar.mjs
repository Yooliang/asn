import { createRosterFailWatch } from '../roster/roster-fail-bar.mjs'

export const PARTNER_SYNC_TEXT = '這台的夥伴資料暫時同步不上，其他設備看到的夥伴可能不是最新的。ASN 會繼續自動重試，也可以現在按「重試」。'
export const PARTNER_SYNC_ACTION = '重試'
export const PARTNER_SYNC_ACTION_BUSY = '重試中…'
export const PARTNER_DIRECTORY_TEXT = '夥伴資料檔讀不到（或是新版寫的），收信暫停了。請重開 ASN；若是新版寫的檔，請更新 ASN。還是不行請回報。'
export const PARTNER_DIRECTORY_ACTION = '開啟記錄資料夾'

export const PARTNER_SYNC_FAIL_KEY = 'partner_sync_fail'
export const PARTNER_SYNC_RETRYING_KEY = 'partner_sync_retrying'
export const PARTNER_DIRECTORY_FAIL_KEY = 'partner_directory_fail'

/** 橫幅的狀態與觸發：機制同名單橫幅（取不到狀態不顯示、重試連按只送一次、做完按鈕恢復） */
export function createPartnerSyncWatch({ status, retry, reactive, delay }) {
  let watch
  // 同一次讀狀態順便讀「夥伴資料檔讀不成」的旗標（#2479）：不另掛計時器；取不到狀態時一起收掉
  const read = async () => {
    try {
      const s = await status()
      watch.st.directory = s?.[PARTNER_DIRECTORY_FAIL_KEY] === true
      return s
    } catch (e) {
      watch.st.directory = false
      throw e
    }
  }
  watch = createRosterFailWatch({ status: read, retry, reactive, delay, failKey: PARTNER_SYNC_FAIL_KEY, retryingKey: PARTNER_SYNC_RETRYING_KEY })
  watch.st.directory = false
  return watch
}
