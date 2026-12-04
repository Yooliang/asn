// Linux 上跑 WebKit 時要帶的兩個環境變數（關掉合成模式、關掉 DMABUF 渲染）。
// run-tests.mjs 與 shot.mjs 共用（#2479 清債：原本各寫一份）。回傳要併進子行程環境變數的片段；非 Linux 回空物件。
export const webkitEnv = (platform = process.platform) => (platform === 'linux'
  ? { WEBKIT_DISABLE_COMPOSITING_MODE: '1', WEBKIT_DISABLE_DMABUF_RENDERER: '1' }
  : {})
