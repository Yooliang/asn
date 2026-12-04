// 「訂閱者名單」的訂閱函式（#2479 清債）：外殼事件（mobile.mjs）、相片快取（photo.mjs）、提示條（ui-kit.mjs）、語音（voice-ui.mjs）各抄過一份。
// subscribeTo(set) 回一個 subscribe(fn)：把 fn 加進 set，回「取消訂閱」的函式。通知時怎麼走訪名單（要不要先拷貝）由各處自己決定。
export const subscribeTo = set => fn => { set.add(fn); return () => set.delete(fn) }
