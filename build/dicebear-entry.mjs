// 大頭貼自動產生用：DiceBear 核心，加所有視窗一開就要有的兩種風格，由 prep.mjs 用 esbuild 打成 ui/vendor/dicebear.mjs。
// 其餘風格（清單在 app/ui/lib/avatar/avatar-styles.mjs）由 prep.mjs 各自打成 ui/vendor/dicebear-<id>.mjs，用到才載入。
export { createAvatar } from '@dicebear/core'
export * as shapes from '@dicebear/shapes'
export * as botttsNeutral from '@dicebear/bottts-neutral'
