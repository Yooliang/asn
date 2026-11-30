// 名字當鍵守門（#2479）的詞表：哪些字指的是夥伴名。R2、R3、R5、R6、R7 與重定義清單的參數判斷共用這一份。
// 要加字只改這裡。

// 整個字相符
const WORDS = Object.freeze(['name', 'agent', 'window', 'partner', 'target', 'nick', 'newName', 'oldName', 'windowName', 'agentName', 'from_window'])
// *_name、*_agent（new_name、window_name、to_agent、exclude_name…）；file_name 是目錄項目名，寫死排除
const SUFFIXED = '(?!file_name(?![\\w$]))[A-Za-z0-9]\\w*_(?:name|agent)'

/** 正規式片段；使用處自己加前後的邊界 */
export const NAME_WORD = `(?:${WORDS.join('|')}|${SUFFIXED})`

/** R7：後台指名字的參數（前面接 p_） */
export const P_PARAMS = Object.freeze(['name', 'agent', 'window_name', 'window', 'to_agent', 'from_agent', 'new_name', 'target', 'partner_agent', 'src_agent'])

/** R3：用名字找東西的函式或表，名稱的結尾 */
export const LOOKUP_ENDINGS = Object.freeze(['by_name', 'find_by_agent'])

const PARAM = new RegExp(`^(?:p_|v_)?${NAME_WORD}$`)
/** 資料庫函式的參數名是不是名字類（前面的 p_、v_ 不算） */
export const isNameParam = param => PARAM.test(String(param).toLowerCase())
