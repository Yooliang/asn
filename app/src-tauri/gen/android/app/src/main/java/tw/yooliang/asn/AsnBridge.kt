package tw.yooliang.asn

import android.app.DownloadManager
import android.content.ActivityNotFoundException
import android.content.ClipData
import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.util.Base64
import android.os.Build
import android.os.Process
import android.system.Os
import android.system.OsConstants
import android.system.StructStat
import android.os.VibrationEffect
import android.os.Vibrator
import android.os.VibratorManager
import android.provider.MediaStore
import android.provider.Settings
import android.util.Log
import android.view.WindowManager
import android.webkit.JavascriptInterface
import android.webkit.MimeTypeMap
import androidx.core.content.FileProvider
import java.io.File
import java.io.FileDescriptor
import java.io.FileInputStream
import java.util.concurrent.Callable
import java.util.concurrent.FutureTask
import java.util.concurrent.TimeUnit
import org.json.JSONArray

class AsnBridge(private val activity: MainActivity) {
  private companion object {
    const val TAG = "ASN"

    const val OPEN_WAIT_SECONDS = 5L
  }

  private val filesRoot: File = activity.filesDir.canonicalFile
  /**
   * 只有「收到的檔案」可以匯出：Rust 端 relay_attachment_save 存到 `<data_dir>/received`，
   * 安卓的 data_dir 是 `<filesDir>/.irori-asn`（datadir.rs 的 FALLBACK_NAME，守門測試鎖住兩邊一致）。
   * App 私有資料夾裡的其他檔案（金鑰、登入資料、設定）一律不匯出。
   * 這裡存的是字面路徑（不先解開）；每次匯出都用 [ExportPath.resolveChecked] 重新確認這個資料夾的位置正確
   */
  private val exportRoot: File = ExportPath.expectedExportRoot(filesRoot)

  /** 震動（對方傳來「震動」時）：兩下短震。網頁自己的 navigator.vibrate 沒有點擊動作就會被擋，所以走這裡 */
  @JavascriptInterface
  fun vibrate(ms: Long) {
    val v: Vibrator? = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
      (activity.getSystemService(Context.VIBRATOR_MANAGER_SERVICE) as? VibratorManager)?.defaultVibrator
    } else {
      @Suppress("DEPRECATION")
      activity.getSystemService(Context.VIBRATOR_SERVICE) as? Vibrator
    }
    if (v == null || !v.hasVibrator()) return
    val d = ms.coerceIn(20L, 1000L)
    v.vibrate(VibrationEffect.createWaveform(longArrayOf(0, d, 80, d), -1))
  }

  /** 把「收到的檔案」資料夾裡的檔案複製到系統「下載/ASN」。成功回 JSON 字串 {"label":"下載/ASN/實際檔名","uri":"系統下載清單裡那個項目的位址"}，
   *  失敗回 {"error":"原因代碼","detail":"…"}（[ExportedItem.failureJson]；代碼的意思看 [ExportedItem] 的常數，不回空字串）。
   *  label 的檔名是系統實際存下的顯示名稱（同名時系統會改成「檔名 (1)」），查不到才用原檔名；uri 讓畫面之後能問 [exportedStillThere]「這個項目還在不在」。
   *  路徑判斷在 [ExportPath.resolveChecked]：先確認匯出根資料夾本身就是 `<filesDir>/.irori-asn/received`，
   *  再把輸入路徑解開（canonicalFile：消掉 ..、解開符號連結）後比對，只收根資料夾底下的一般檔。
   *  開檔用 O_NOFOLLOW 直接取得 descriptor，之後再驗：比對已開的檔（fstat）和 canonical 路徑上的檔（lstat，不跟隨符號連結）
   *  是不是同一個一般檔（裝置與檔案編號相同），並把輸入路徑重新解開再判斷一次；有任何不一致就放棄
   *  （檢查與開檔是兩個動作，中間路徑可能變動）。
   *  任何失敗路徑都會刪掉已建立的下載項目，不留 IS_PENDING 的半成品 */
  @JavascriptInterface
  fun exportFile(path: String): String {
    var uri: Uri? = null
    var done = false
    var known: File? = null   // 解開後的來源檔：出錯時拿來從原文裡拿掉路徑與檔名
    try {
      if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) return fail(ExportedItem.OLD_ANDROID, "SDK ${Build.VERSION.SDK_INT}")
      val src = ExportPath.resolveChecked(filesRoot, exportRoot, path) ?: return fail(ExportedItem.SOURCE_MISSING)
      known = src
      val ext = src.extension.lowercase()
      val mime = MimeTypeMap.getSingleton().getMimeTypeFromExtension(ext) ?: "application/octet-stream"
      val resolver = activity.contentResolver
      val fd = Os.open(src.path, OsConstants.O_RDONLY or OsConstants.O_NOFOLLOW or OsConstants.O_NONBLOCK, 0)
      // 立刻交給 FileInputStream：use 結束時由它關掉 descriptor，不會重複關
      FileInputStream(fd).use { input ->
        if (!openedIsPathFile(fd, src) || ExportPath.resolveChecked(filesRoot, exportRoot, path) != src) return fail(ExportedItem.SOURCE_CHANGED)
        val values = ContentValues().apply {
          put(MediaStore.Downloads.DISPLAY_NAME, src.name)
          put(MediaStore.Downloads.MIME_TYPE, mime)
          put(MediaStore.Downloads.RELATIVE_PATH, "Download/ASN")
          put(MediaStore.Downloads.IS_PENDING, 1)
        }
        val created = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values) ?: return fail(ExportedItem.NOT_CREATED)
        uri = created
        resolver.openOutputStream(created)?.use { out -> input.copyTo(out) } ?: return fail(ExportedItem.NO_OUTPUT)
        // 複製完、解除 pending 前再驗一次，不一致就走 finally 的清理
        if (!openedIsPathFile(fd, src) || ExportPath.resolveChecked(filesRoot, exportRoot, path) != src) return fail(ExportedItem.SOURCE_CHANGED)
        values.clear()
        values.put(MediaStore.Downloads.IS_PENDING, 0)
        if (resolver.update(created, values, null, null) < 1) return fail(ExportedItem.NOT_PUBLISHED)
      }
      val item = uri ?: return fail(ExportedItem.NOT_CREATED)
      val result = ExportedItem.exportResultJson(ExportedItem.shownLocation(displayNameOf(item), src.name), item.toString())
      done = true
      return result
    } catch (e: Exception) {
      // 任何例外都不空吞：原因代碼與去掉路徑檔名的原文交給前端寫進 ui.log，這裡也留一行 logcat
      return failWith(e, listOfNotNull(path, known?.path, known?.name))
    } finally {
      val u = uri
      if (!done && u != null) {
        try {
          activity.contentResolver.delete(u, null, null)
        } catch (e: Exception) {
          // 清不掉就留下一個 pending 的半成品：已經在失敗的路上、也回不了別的，只能留一行 log 讓人查得到
          warn("匯出失敗後清掉下載項目也失敗，可能留下半成品", e)
        }
      }
    }
  }

  /** 失敗的回報：留一行 logcat（只有原因代碼與去掉路徑檔名的說明），回 [ExportedItem.failureJson] 給前端 */
  private fun fail(code: String, detail: String = ""): String {
    val shown = if (detail.isEmpty()) "" else "（$detail）"
    Log.w(TAG, "匯出到下載失敗：$code$shown")
    return ExportedItem.failureJson(code, detail)
  }

  /** 例外造成的失敗：代碼由 [ExportedItem.codeOf] 判斷、原文由 [ExportedItem.safeDetail] 拿掉路徑檔名（[hide] 是要拿掉的字串）之後交給 [fail] */
  private fun failWith(e: Exception, hide: List<String>): String =
    fail(ExportedItem.codeOf(e), ExportedItem.safeDetail(e, hide))

  /** 只留一行 logcat，不回前端：給「出了錯但不影響結果」的地方（例外原文已去掉路徑檔名） */
  private fun warn(what: String, e: Throwable) {
    Log.w(TAG, "$what：${ExportedItem.safeDetail(e)}")
  }

  private fun fileId(st: StructStat): ExportPath.FileId =
    ExportPath.FileId(st.st_dev, st.st_ino, OsConstants.S_ISREG(st.st_mode))

  /** 已打開的來源檔，和 canonical 路徑上的檔是不是同一個一般檔（取值在這裡，比對在 [ExportPath.sameRegularFile]）。
   *  fstat／lstat 丟例外時不在這裡吞：讓它往外丟，由 [exportFile] 的 catch 一併回報（結果一樣是放棄匯出並清掉項目，但原因看得到） */
  private fun openedIsPathFile(fd: FileDescriptor, src: File): Boolean =
    ExportPath.sameRegularFile(fileId(Os.fstat(fd)), fileId(Os.lstat(src.path)))

  /** 系統實際存下的顯示名稱；查不到回 null（呼叫端退回原檔名）。查名字只影響給人看的字，不能拖垮已經成功的匯出，
   *  所以查詢出錯時退回 null、只留一行 logcat（匯出本身是成功的，沒有失敗可回報） */
  private fun displayNameOf(item: Uri): String? =
    try {
      activity.contentResolver.query(item, arrayOf(MediaStore.Downloads.DISPLAY_NAME), null, null, null)?.use { c ->
        if (c.moveToFirst()) c.getString(0) else null
      }
    } catch (e: Exception) {
      warn("查匯出項目的顯示名稱出錯，改用原檔名", e)
      null
    }

  /** 開啟系統的「下載」清單。成功回 [ExportedItem.OK_JSON]，失敗回 [ExportedItem.failureJson]（找不到能處理的程式＝NO_APP，其餘 FAILED），前端據此講白話。
   *  叫起來的動作要在主執行緒做，這裡等它做完（最多 [OPEN_WAIT_SECONDS] 秒）才回，所以前端拿得到結果 */
  @JavascriptInterface
  fun openDownloads(): String {
    val task = FutureTask(Callable<String> {
      try {
        activity.startActivity(Intent(DownloadManager.ACTION_VIEW_DOWNLOADS).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        ExportedItem.OK_JSON
      } catch (e: ActivityNotFoundException) {
        warn("打開系統「下載」清單：找不到能處理的程式", e)
        ExportedItem.failureJson(ExportedItem.NO_APP, ExportedItem.safeDetail(e))
      } catch (e: Exception) {
        warn("打開系統「下載」清單失敗", e)
        ExportedItem.failureJson(ExportedItem.FAILED, ExportedItem.safeDetail(e))
      }
    })
    activity.runOnUiThread(task)
    return try {
      task.get(OPEN_WAIT_SECONDS, TimeUnit.SECONDS)
    } catch (e: Exception) {
      if (e is InterruptedException) Thread.currentThread().interrupt()
      // 已經要回失敗了：還沒輪到的動作取消掉，免得之後才補開「下載」清單（畫面已經說打不開）
      task.cancel(false)
      warn("等主執行緒打開「下載」清單沒等到結果", e)
      ExportedItem.failureJson(ExportedItem.FAILED, ExportedItem.safeDetail(e))
    }
  }

  /**
   * 這幾個匯出過的項目還在不在（#2746）。輸入是 JSON 字串陣列（[exportFile] 回的 uri），輸出是 JSON 陣列
   * [{"uri":"…","state":"here"|"gone"|"unknown"}]，與輸入同順序。
   * 只查「這個 App 自己匯出到系統下載清單」的項目：位址先過 [ExportedItem.isItemUri]（不合格的不查、回 unknown），一次最多 50 個（超過的回 unknown）。
   * gone 只有一種情況：系統明確回答沒有這個項目（零列）。權限、系統忙、SDK 太舊、查詢丟例外、查詢拿不到結果，一律是 unknown，絕不當成 gone。
   * 項目被搬到別的資料夾仍是同一個項目、仍是 here（不追蹤位置）。這裡只讀、不開任何東西。
   * 輸入不是 JSON 字串陣列時回 [ExportedItem.failureJson]（BAD_INPUT，不是陣列，前端會把這批當作查不準並寫進 ui.log）；
   * 個別項目查詢丟例外照舊算 unknown，但每一個例外都會被數起來、整批結束後留一行 logcat（最多一行，不會一個項目一行）
   */
  @JavascriptInterface
  fun exportedStillThere(uris: String): String {
    val list = try {
      val arr = JSONArray(uris)
      (0 until arr.length()).map { arr.opt(it) as? String ?: "" }
    } catch (e: Exception) {
      // 輸入來自自己的前端、正常不會壞；解析錯誤的訊息會把輸入原文帶出來（可能是位址），所以這裡只留例外類別，不放訊息
      Log.w(TAG, "項目還在不在：輸入不是 JSON 字串陣列（${e.javaClass.simpleName}）")
      return ExportedItem.failureJson(ExportedItem.BAD_INPUT, e.javaClass.simpleName)
    }
    var failed = 0
    var first: Exception? = null
    val json = ExportedItem.stillThereJson(list, { e -> failed += 1; if (first == null) first = e }) { u -> itemState(Uri.parse(u)) }
    val firstError = first
    if (firstError != null) warn("項目還在不在：$failed 個項目查詢出錯，這幾個回 unknown（第一個的原因）", firstError)
    return json
  }

  /** 問系統這個項目在不在：有一列＝在、零列＝不在；拿不到結果（null）、SDK 太舊都是 unknown。丟例外由 [ExportedItem.stillThere] 接成 unknown 並交給 onError 記一行 */
  private fun itemState(item: Uri): String {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) return ExportedItem.UNKNOWN
    val cursor = activity.contentResolver.query(item, arrayOf(MediaStore.Downloads._ID), null, null, null) ?: return ExportedItem.UNKNOWN
    return cursor.use { if (it.moveToFirst()) ExportedItem.HERE else ExportedItem.GONE }
  }

  // ---------- 偽通話（#99）：安卓內建的語音辨識與語音合成，見 CallVoice.kt；事件由它推回網頁 ----------
  @JavascriptInterface fun callAvailable(): Boolean = activity.callVoice.available()
  /** 麥克風權限：granted／ask */
  @JavascriptInterface fun callMicState(): String = activity.callVoice.micState()
  @JavascriptInterface fun callRequestMic() = activity.callVoice.requestMic()
  @JavascriptInterface fun callListen(names: String) = activity.callVoice.listen(names)
  @JavascriptInterface fun callListenSegmented(names: String) = activity.callVoice.listenSegmented(names)
  @JavascriptInterface fun callListenLang(names: String, lang: String) = activity.callVoice.listen(names, lang)
  @JavascriptInterface fun callListenSegmentedLang(names: String, lang: String) = activity.callVoice.listenSegmented(names, lang)
  @JavascriptInterface fun callOpenMicSettings(): Boolean {
    return try {
      val intent = Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.fromParts("package", activity.packageName, null))
      intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
      activity.startActivity(intent)
      true
    } catch (e: Exception) {
      warn("打開系統設定失敗", e)
      false
    }
  }
  @JavascriptInterface fun shareText(text: String): String =
    openShareSheet(Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, text))

  private fun openShareSheet(send: Intent): String {
    val task = FutureTask(Callable<String> {
      try {
        activity.startActivity(Intent.createChooser(send, null))
        ExportedItem.OK_JSON
      } catch (e: Exception) {
        warn("叫出分享面板失敗", e)
        ExportedItem.failureJson(ExportedItem.FAILED, ExportedItem.safeDetail(e))
      }
    })
    activity.runOnUiThread(task)
    return try {
      task.get(OPEN_WAIT_SECONDS, TimeUnit.SECONDS)
    } catch (e: Exception) {
      if (e is InterruptedException) Thread.currentThread().interrupt()
      task.cancel(false)
      warn("等主執行緒叫出分享面板沒等到結果", e)
      ExportedItem.failureJson(ExportedItem.FAILED, ExportedItem.safeDetail(e))
    }
  }
  @JavascriptInterface fun shareFile(name: String, mime: String, base64: String): String {
    val send = try {
      val dir = File(activity.cacheDir, ShareName.DIR)
      dir.listFiles()?.forEach { if (System.currentTimeMillis() - it.lastModified() > ShareName.KEEP_MS) it.deleteRecursively() }
      val slot = File(dir, System.currentTimeMillis().toString()).apply { mkdirs() }
      val file = File(slot, ShareName.safe(name))
      file.writeBytes(Base64.decode(base64, Base64.DEFAULT))
      val uri = FileProvider.getUriForFile(activity, "${activity.packageName}.fileprovider", file)
      Intent(Intent.ACTION_SEND).setType(mime.ifBlank { "application/octet-stream" }).putExtra(Intent.EXTRA_STREAM, uri)
        .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION).apply { clipData = ClipData.newRawUri(null, uri) }
    } catch (e: Exception) {
      warn("準備要分享的檔案失敗", e)
      return ExportedItem.failureJson(ExportedItem.FAILED, ExportedItem.safeDetail(e))
    }
    return openShareSheet(send)
  }
  @JavascriptInterface fun callStopListen() = activity.callVoice.stopListen()
  @JavascriptInterface fun callSpeak(id: String, text: String) = activity.callVoice.speak(id, text)
  @JavascriptInterface fun callStopSpeak() = activity.callVoice.stopSpeak()
  @JavascriptInterface fun callEnd() = activity.callVoice.end()

  // ---------- 念出訊息（#2304）：喇叭鈕與自動念，見 ReadAloud.kt；事件（read-done／read-error／read-voices）由它推回網頁 ----------
  @JavascriptInterface fun readAvailable(): Boolean = activity.readAloud.available()
  @JavascriptInterface fun readSpeak(id: String, text: String, voiceId: String) = activity.readAloud.speak(id, text, voiceId)
  @JavascriptInterface fun readStop() = activity.readAloud.stop()
  /** 聲音與語言清單（JSON 字串 {voices,langs}）；引擎還在啟動時回 "pending"，之後由 read-voices 事件送 */
  @JavascriptInterface fun readVoices(): String = activity.readAloud.voices()

  // ---------- 推播（#797，FCM）：見 AsnPush.kt；事件（perm／token／token-error／refresh）由它推回網頁 ----------
  /** unavailable（沒有 Firebase）／granted／ask（還沒問過通知權限）／denied（問過被拒，不再問） */
  @JavascriptInterface fun pushState(): String = AsnPush.state(activity)
  /** 問通知權限（只問一次） */
  @JavascriptInterface fun pushAskPermission() = AsnPush.askPermission(activity)
  /** 向 Firebase 取權杖，結果用事件交給網頁 */
  @JavascriptInterface fun pushRequestToken() = AsnPush.requestToken(activity)
  /** 登出、換帳號時刪掉 Firebase 的權杖 */
  @JavascriptInterface fun pushDeleteToken() = AsnPush.deleteToken(activity)

  /** 查看電腦終端前的本人確認（生物辨識或螢幕鎖）。結果 ok／cancel／no_lock 經 window.__asnConfirmViewer(callbackId, result) 交回 */
  @JavascriptInterface
  fun confirmViewer(callbackId: String) {
    activity.runOnUiThread { ViewerConfirm.ask(activity, callbackId) }
  }

  /**
   * 「記住這台」「忘記」前的本人確認：challenge 是 Rust 剛發的一次性憑證。這裡只開生物辨識／螢幕鎖，**不寫任何檔**；
   * 憑證檔只有在驗證通過的那一刻由 ViewerConfirm 寫。結果 ok／cancel／no_lock 一樣經 window.__asnConfirmViewer(callbackId, result) 交回
   */
  @JavascriptInterface
  fun confirmWithToken(callbackId: String, challenge: String) {
    activity.runOnUiThread { ViewerConfirm.ask(activity, callbackId, challenge) }
  }

  /**
   * 用相機掃電腦設定頁上的指紋 QR code：challenge 是 Rust 剛發的 scan 憑證。掃到的字**不會**交回網頁：外殼掃到後跳本人確認，
   * 通過才把字存進 App 私有資料夾給 Rust 讀；網頁只收到狀態字 ok／cancel／denied／no_camera／bad_qr／no_lock
   * （同一個 window.__asnConfirmViewer(callbackId, result)）。這裡不寫任何檔
   */
  @JavascriptInterface
  fun scanFingerprint(callbackId: String, challenge: String) {
    activity.runOnUiThread { FingerprintScan.start(activity, callbackId, challenge) }
  }

  /** 通話中讓螢幕保持亮著（不然自己暗掉就會被當成切到背景而結束通話） */
  @JavascriptInterface
  fun keepAwake(on: Boolean) {
    activity.runOnUiThread {
      if (on) activity.window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
      else activity.window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
    }
  }

  /** 重新開啟 ASN（第一次登入建好這支手機的節點後，Rust 端要重新讀身分）。先叫起新的，再結束這個行程 */
  @JavascriptInterface
  fun relaunch() {
    activity.runOnUiThread {
      val intent = activity.packageManager.getLaunchIntentForPackage(activity.packageName) ?: return@runOnUiThread
      intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TASK)
      activity.startActivity(intent)
      activity.finishAffinity()
      Process.killProcess(Process.myPid())
    }
  }
}
