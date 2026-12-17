export const LOOK_CUSTOM = Object.freeze({ desktop: true, mobile: false })

// 原本寫死在 m.html 的 chat-pane 標籤上（dp-mode="inline"、toolbar="bottom"、bubble="auto"），現在由這裡取值，值照舊。
export const MOBILE_FIXED_LOOK = Object.freeze({ dpMode: 'inline', bubble: 'auto', toolbar: 'bottom' })
