package tw.yooliang.asn

/**
 * 匯出到「下載/ASN」之後，那個系統下載清單項目的位址（MediaStore 項目）與「這些項目還在不在」的回報（#2746 手機版）。
 * 純 Kotlin、不依賴 Android，可以直接在 JVM 上跑單元測試；真的去查系統的那一步由 [AsnBridge] 當成 probe 傳進來。
 *
 * 規則：
 * 1. 位址一律先過 [isItemUri] 才准去查，不合格的直接回 [UNKNOWN]，不碰系統。
 * 2. **出錯一律是 [UNKNOWN]，絕不當成 [GONE]**：權限、系統忙、SDK 太舊、查詢丟例外，都不能被誤判成「檔案被搬走」。
 * 3. 一次最多處理 [BATCH_MAX] 個，超過的後面一律 [UNKNOWN]。
 */
object ExportedItem {
  /**
   * 下載清單項目位址的開頭（後面接項目編號）。要和 Rust 端 `saved_loc.rs` 的 `DOWNLOAD_URI_PREFIX` 一模一樣。
   * 格式檢查在外殼與 Rust 各一份、各自只此一份，兩邊寫的是同一條：`^content://media/external/downloads/[0-9]{1,20}$`
   */
  const val PREFIX = "content://media/external/downloads/"

  /** 項目編號的位數上限，和 Rust 端一樣 */
  const val MAX_DIGITS = 20

  /** 項目還在 */
  const val HERE = "here"

  /** 系統回答沒有這個項目（被使用者在「檔案」App 刪掉） */
  const val GONE = "gone"

  /** 查不準（格式不對、沒有權限、系統忙、超過上限、任何例外） */
  const val UNKNOWN = "unknown"

  /** 一次最多處理幾個位址，和畫面端、Rust 端每批 50 個一致 */
  const val BATCH_MAX = 50

  /** 給人看的位置的開頭 */
  const val SHOWN_DIR = "下載/ASN/"

  /**
   * 是不是下載清單的項目位址：開頭固定、後面只有 1 到 [MAX_DIGITS] 個阿拉伯數字。
   * 刻意不用正則：Java 的 `$` 會放過結尾的換行，手寫比對才不會漏。Rust 端 `is_download_uri` 是同一條規則的另一份
   */
  fun isItemUri(s: String): Boolean {
    if (!s.startsWith(PREFIX)) return false
    val rest = s.substring(PREFIX.length)
    return rest.length in 1..MAX_DIGITS && rest.all { it in '0'..'9' }
  }

  /** 給人看的位置：系統實際存下的顯示名稱（同名時系統會改成「檔名 (1)」）；查不到（null 或空白）才退回原檔名 */
  fun shownLocation(storedName: String?, fallbackName: String): String =
    SHOWN_DIR + (storedName?.takeIf { it.isNotBlank() } ?: fallbackName)

  /** 匯出成功的回報：{"label":"下載/ASN/檔名","uri":"content://..."}。純文字拼出來，不靠 Android 的 org.json（單元測試才跑得起來） */
  fun exportResultJson(label: String, uri: String): String = "{\"label\":" + jsonQuote(label) + ",\"uri\":" + jsonQuote(uri) + "}"

  /**
   * 逐一確認每個位址：回傳與輸入同順序、同長度的答案（[HERE]／[GONE]／[UNKNOWN]）。
   * probe 只對「前 [BATCH_MAX] 個、而且格式合格」的位址呼叫；它回 [HERE]／[GONE] 以外的字、或丟例外，都算 [UNKNOWN]
   */
  fun stillThere(uris: List<String>, probe: (String) -> String): List<String> =
    uris.mapIndexed { i, u ->
      if (i >= BATCH_MAX || !isItemUri(u)) {
        UNKNOWN
      } else {
        try {
          val answer = probe(u)
          if (answer == HERE || answer == GONE) answer else UNKNOWN
        } catch (e: Exception) {
          UNKNOWN
        }
      }
    }

  /** [stillThere] 的 JSON 回報：[{"uri":"…","state":"here"|"gone"|"unknown"}]，與輸入同順序 */
  fun stillThereJson(uris: List<String>, probe: (String) -> String): String {
    val states = stillThere(uris, probe)
    return uris.indices.joinToString(prefix = "[", postfix = "]", separator = ",") { i ->
      "{\"uri\":" + jsonQuote(uris[i]) + ",\"state\":" + jsonQuote(states[i]) + "}"
    }
  }

  /** 字串轉成 JSON 字串（含前後引號）：引號、反斜線、控制字元與行分隔字元（0x2028、0x2029）都跳脫 */
  fun jsonQuote(s: String): String {
    val out = StringBuilder("\"")
    for (c in s) {
      when {
        c == '"' -> out.append("\\\"")
        c == '\\' -> out.append("\\\\")
        c == '\n' -> out.append("\\n")
        c == '\r' -> out.append("\\r")
        c == '\t' -> out.append("\\t")
        c < ' ' || c.code == 0x2028 || c.code == 0x2029 -> out.append("\\u").append(c.code.toString(16).padStart(4, '0'))
        else -> out.append(c)
      }
    }
    return out.append('"').toString()
  }
}
