// style.css 切成四份後（#2479 清債），讀「整份樣式」的測試用這個：把四份依載入順序串回原文。
// 順序要跟各頁 <link> 一樣：style.css → parts/style-shell.css → parts/style-chat-media.css → parts/style-settings.css。
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const UI = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'ui')

export const STYLE_PARTS = ['themes/base/style.css', 'themes/aero/aero.css', 'parts/style-shell.css', 'parts/style-chat-media.css', 'parts/style-settings.css']

/** 切開前 ui/themes/base/style.css 的完整文字（四份串起來） */
export const styleCss = () => STYLE_PARTS.map(f => fs.readFileSync(path.join(UI, f), 'utf8').replace(/\r\n/g, '\n')).join('\n')
