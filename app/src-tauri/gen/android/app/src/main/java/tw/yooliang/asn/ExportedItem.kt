package tw.yooliang.asn

/**
 * 匯出到「下載/ASN」之後，那個系統下載清單項目的位址（MediaStore 項目）與「這些項目還在不在」的回報（#2746 手機版）。
 * 純 Kotlin、不依賴 Android，可以直接在 JVM 上跑單元測試；真的去查系統的那一步由 [AsnBridge] 當成 probe 傳進來。
 *
 * 規則：
 * 1. 位址一律先過 [isItemUri] 才准去查，不合格的直接回 [UNKNOWN]，不碰系統。
 * 2. **出錯一律是 [UNKNOWN]，絕不當成 [GONE]**：權限、系統忙、SDK 太舊、查詢丟例外，都不能被誤判成「檔案被搬走」。
 * 3. 一次最多處理 [BATCH_MAX] 個，超過的後面一律 [UNKNOWN]。
 * 4. 橋上的方法失敗一律回 [failureJson]（原因代碼＋去掉路徑檔名的例外原文），不回空字串、不空吞（#2751）。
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

  /** 給人看的檔名：系統實際存下的顯示名稱（同名時系統會改成「檔名 (1)」）；查不到（null 或空白）才退回原檔名 */
  fun shownName(storedName: String?, fallbackName: String): String = storedName?.takeIf { it.isNotBlank() } ?: fallbackName

  /** 匯出成功的回報：{"label":"下載/ASN/檔名","name":"檔名","uri":"content://..."}。純文字拼出來，不靠 Android 的 org.json（單元測試才跑得起來） */
  fun exportResultJson(fileName: String, uri: String): String =
    "{\"label\":" + jsonQuote(SHOWN_DIR + fileName) + ",\"name\":" + jsonQuote(fileName) + ",\"uri\":" + jsonQuote(uri) + "}"

  // ---------- 失敗的回報（#2751）：橋上的方法失敗一律回 {"error":"原因代碼","detail":"…"}，不回空字串、不空吞 ----------
  // 代碼只給 log 與前端分流用（畫面上只出現白話），而且要和前端 `mobile-saved.mjs` 的 BRIDGE_FAIL_CODES 一模一樣（守門測試逐個對照）。
  // 其中 OLD_ANDROID～DENIED 是匯出（exportFile）的原因；NO_APP 是打開「下載」清單（openDownloads）找不到能處理的程式；FAILED 是其他沒分類的例外；
  // BAD_INPUT 是 exportedStillThere 收到的輸入不是 JSON 字串陣列

  /** 系統版本小於安卓 10（Q）：沒有 MediaStore.Downloads，不能匯出到「下載」 */
  const val OLD_ANDROID = "old_android"

  /** 要匯出的檔案不在收到的檔案資料夾裡（不存在、不是一般檔、路徑跳出去、根資料夾位置不對） */
  const val SOURCE_MISSING = "source_missing"

  /** 檢查與開檔、或複製前後，來源檔被換掉了（同一個路徑不再是同一個一般檔） */
  const val SOURCE_CHANGED = "source_changed"

  /** 系統不肯建立下載項目（insert 回 null） */
  const val NOT_CREATED = "not_created"

  /** 系統不肯開寫入口（openOutputStream 回 null） */
  const val NO_OUTPUT = "no_output"

  /** 複製完、解除 pending 時系統沒有更新到任何一列 */
  const val NOT_PUBLISHED = "not_published"

  /** 儲存空間不夠（例外訊息帶 ENOSPC） */
  const val NO_SPACE = "no_space"

  /** 系統拒絕（SecurityException） */
  const val DENIED = "denied"

  /** 找不到能打開「下載」清單的程式 */
  const val NO_APP = "no_app"

  /** 輸入不是 JSON 字串陣列 */
  const val BAD_INPUT = "bad_input"

  /** 其他沒分類的例外 */
  const val FAILED = "failed"

  /** 沒有資料要回、只說「做了」的動作（openDownloads）的成功回報 */
  const val OK_JSON = "{\"ok\":true}"

  /** 給 log 的原文長度上限（含例外類別名稱） */
  const val DETAIL_MAX = 160

  /** 訊息裡的路徑、位址被拿掉之後留的記號 */
  const val HIDDEN = "<路徑>"

  /** 失敗的回報：{"error":"原因代碼","detail":"例外類別與去掉路徑檔名的訊息"}（detail 可為空字串）。純文字拼出來，不靠 org.json */
  fun failureJson(code: String, detail: String = ""): String = "{\"error\":" + jsonQuote(code) + ",\"detail\":" + jsonQuote(detail) + "}"

  /** 例外屬於哪一種原因：訊息帶 ENOSPC＝空間不夠、SecurityException＝系統拒絕，其餘 [FAILED]。訊息與它的起因都看 */
  fun codeOf(e: Throwable): String = when {
    e.message?.contains("ENOSPC") == true || e.cause?.message?.contains("ENOSPC") == true -> NO_SPACE
    e is SecurityException -> DENIED
    else -> FAILED
  }

  /**
   * 例外原文給 log 看：「類別名稱: 訊息」，但訊息裡的檔案路徑、系統項目位址（content://…）、[hide] 列的字串（原路徑、檔名）一律拿掉，
   * 路徑那一段之後只留錯誤代號（例如 ENOENT、EACCES）；空白壓成一格，最多 [DETAIL_MAX] 字。log 與回報裡不能出現檔名或路徑（開發紀律第三節、第七之一節）
   */
  fun safeDetail(e: Throwable, hide: List<String> = emptyList()): String {
    val name = e.javaClass.simpleName.ifEmpty { "Exception" }
    var msg = e.message.orEmpty()
    for (h in hide.sortedByDescending { it.length }) if (h.length >= 3) msg = msg.replace(h, HIDDEN)
    val cut = firstPathStart(msg)
    if (cut >= 0) {
      val codes = ERRNO.findAll(msg.substring(cut)).map { it.value }.distinct().toList()
      val tail = if (codes.isEmpty()) "" else " " + codes.joinToString(",")
      msg = msg.substring(0, cut) + HIDDEN + tail
    }
    msg = msg.replace(SPACES, " ").trim()
    return (if (msg.isEmpty()) name else "$name: $msg").take(DETAIL_MAX)
  }

  private val ERRNO = Regex("\\bE[A-Z0-9]{3,}\\b")
  private val SPACES = Regex("\\s+")
  private const val PATH_PREV = " \t\r\n:(\"'=,["

  /** 訊息裡第一個「路徑的開頭」：前面是空白、冒號、括號、引號、等號、逗號或行首的 `/`，或 `scheme://`（含前面的 scheme）；沒有回 -1 */
  internal fun firstPathStart(s: String): Int {
    for (i in s.indices) {
      if (s[i] == '/' && (i == 0 || s[i - 1] in PATH_PREV)) return i
      if (s[i] == ':' && s.startsWith("://", i)) {
        var j = i
        while (j > 0 && (s[j - 1].isLetterOrDigit() || s[j - 1] in "+-.")) j--
        return j
      }
    }
    return -1
  }

  /**
   * 逐一確認每個位址：回傳與輸入同順序、同長度的答案（[HERE]／[GONE]／[UNKNOWN]）。
   * probe 只對「前 [BATCH_MAX] 個、而且格式合格」的位址呼叫；它回 [HERE]／[GONE] 以外的字、或丟例外，都算 [UNKNOWN]。
   * probe 丟的例外不會往外丟，但每一個都會交給 [onError]（呼叫端寫 log），不是悄悄吞掉
   */
  fun stillThere(uris: List<String>, onError: (Exception) -> Unit = {}, probe: (String) -> String): List<String> =
    uris.mapIndexed { i, u ->
      if (i >= BATCH_MAX || !isItemUri(u)) {
        UNKNOWN
      } else {
        try {
          val answer = probe(u)
          if (answer == HERE || answer == GONE) answer else UNKNOWN
        } catch (e: Exception) {
          onError(e)
          UNKNOWN
        }
      }
    }

  /** [stillThere] 的 JSON 回報：[{"uri":"…","state":"here"|"gone"|"unknown"}]，與輸入同順序 */
  fun stillThereJson(uris: List<String>, onError: (Exception) -> Unit = {}, probe: (String) -> String): String {
    val states = stillThere(uris, onError, probe)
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
