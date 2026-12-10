// list.js 最前面要先跑的幾句與 Vue 全域的解構（#2479 清債，只搬不改）：平台屬性、主視窗記錄、Vue 全域函式
// 其他段落與主檔從這裡 import Vue 的函式；這幾句原本都在 list.js 的 import 區，載入順序不變。
import { applyPlatformAttrs } from '../../shells/platform-attrs.mjs'
import { attrs } from '../../shells/current-shell.mjs'
import { invoke } from '../../lib/core/tauri.mjs'
import { installUiLog } from '../../lib/core/ui-log.mjs'

applyPlatformAttrs(document.documentElement, attrs)   // data-input／data-layout（#1763 F2）；目前沒有樣式用到
// 主視窗的 [ASN] 記錄另外寫進機器資料夾的 ui.log（#339），越早裝越好，啟動過程的失敗也記得到
installUiLog({ invoke })
export const { createApp, reactive, ref, computed, watch, nextTick, onBeforeUnmount } = Vue
