export const LOOK_CUSTOM = Object.freeze({ desktop: true, mobile: false })

// 手機固定的三個值（清單 dpMode、toolbar、bubble 三列的手機欄寫「無（未做）」＋固定值）：對話窗（chat-pane）一律用這三個，沒有選項可改。
// 原本寫死在 m.html 的 chat-pane 標籤上（dp-mode="inline"、toolbar="bottom"、bubble="auto"），現在由這裡取值，值照舊。
export const MOBILE_FIXED_LOOK = Object.freeze({ dpMode: 'inline', bubble: 'auto', toolbar: 'bottom' })
