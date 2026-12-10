// 「換大頭貼」的畫面狀態與選檔流程（#2479 清債）：電腦的設定頁（pages/list/use-tabs-prefs.mjs）與手機的「我」（m.js）原本各抄一份。
// 選到圖 → 前端裁成正方形縮成 96×96 → 上傳（avatar.mjs 的 uploadAvatarFile）；移除各邊不一樣（電腦還要清掉同步記錄），所以留在各自那邊，用這裡回的 avApi。
import { uploadAvatarFile } from './avatar.mjs'
import { avatarFromFile } from './avatar-canvas.mjs'

const SAY_MS = 6000   // 提示顯示多久

/**
 * ref：Vue 的 ref（兩邊各自傳進來，這支檔不碰全域的 Vue）；setAvatar：換自己的大頭貼（傳 null 是移除），要在呼叫時才去拿 core，因為手機的 core 要等開機後才有。
 * 回 avBusy（上傳中）、avMsg（給人看的提示，幾秒後自己消失）、say（顯示一則提示）、avApi（上傳與移除共用）、pickAvatar（檔案輸入的 change 事件）。
 */
export function useAvatarPick(ref, setAvatar) {
  const avBusy = ref(false), avMsg = ref('')
  const say = t => { avMsg.value = t; setTimeout(() => { if (avMsg.value === t) avMsg.value = '' }, SAY_MS) }
  const avApi = { toDataUrl: avatarFromFile, setAvatar }
  async function uploadPicked(file) {
    if (!file) return
    avBusy.value = true
    try { say((await uploadAvatarFile(file, avApi)).message) } finally { avBusy.value = false }
  }
  async function pickAvatar(ev) {
    const file = ev.target.files?.[0]; ev.target.value = ''
    await uploadPicked(file)
  }
  return { avBusy, avMsg, say, avApi, pickAvatar, uploadPicked }
}
