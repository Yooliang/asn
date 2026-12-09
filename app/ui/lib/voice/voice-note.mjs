// 輸入框旁的語音提示（麥克風、語音輸入、通話、念出來）：失敗的字留在對話裡（記錄），一般提示（準備中、聆聽中、等回信）不留。
// 是哪一種由寫提示的人給，不從字樣猜（#2771）。

/** 換提示：state.note 是那一句、state.noteFail 是它算不算失敗。清掉提示給空字串 */
export function setNote(state, text, fail = false) {
  state.note = text
  state.noteFail = fail
}
