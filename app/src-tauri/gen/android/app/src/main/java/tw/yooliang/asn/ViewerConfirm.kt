package tw.yooliang.asn

import android.app.Activity
import android.app.KeyguardManager
import android.content.Context
import android.os.Build
import androidx.biometric.BiometricManager.Authenticators.BIOMETRIC_STRONG
import androidx.biometric.BiometricManager.Authenticators.DEVICE_CREDENTIAL
import androidx.biometric.BiometricPrompt
import androidx.core.content.ContextCompat
import org.json.JSONObject
import java.io.File
import java.security.MessageDigest

object ViewerConfirm {
  const val REQ = 4711
  private const val REQ_SPAN = 1000
  private const val STALE_MS = 130_000L
  private var pending: String? = null
  private var pendingSince = 0L
  private var pendingChallenge: String? = null
  private var pendingGen = 0L
  private var genCounter = 0L
  private var pendingPrompt: BiometricPrompt? = null
  private const val CONSENT_DIR = ".irori-asn/consent"
  private const val CHALLENGE_LEN = 64

  /** 外殼重建或結束時清掉還沒回的確認（網頁那邊自己會逾時） */
  fun clear() {
    cancelPrompt()
    pending = null
    pendingChallenge = null
    pendingGen = 0L
  }

  private fun cancelPrompt() {
    val p = pendingPrompt
    pendingPrompt = null
    try { p?.cancelAuthentication() } catch (e: Exception) { }
  }

  fun ask(activity: MainActivity, callbackId: String, challenge: String? = null) {
    if (challenge != null && !validChallenge(challenge)) { reply(activity, callbackId, "cancel"); return }
    val old = pending
    if (old != null) {
      if (android.os.SystemClock.elapsedRealtime() - pendingSince <= STALE_MS) { reply(activity, callbackId, "cancel"); return }
      cancelPrompt()
      pending = null
      pendingChallenge = null
      pendingGen = 0L
      reply(activity, old, "cancel")
    }
    val lines = if (challenge == null) listOf(VIEW_TITLE) else readDescription(activity, challenge)
    val title = lines.firstOrNull()
    val subtitle = lines.getOrElse(1) { VERIFY_SUBTITLE }
    if (title == null) { reply(activity, callbackId, "cancel"); return }
    val km = activity.getSystemService(Context.KEYGUARD_SERVICE) as? KeyguardManager
    if (km == null || !km.isDeviceSecure) { reply(activity, callbackId, "no_lock"); return }
    val gen = ++genCounter
    pending = callbackId
    pendingChallenge = challenge
    pendingGen = gen
    pendingSince = android.os.SystemClock.elapsedRealtime()
    try {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
        val prompt = BiometricPrompt(activity, ContextCompat.getMainExecutor(activity), object : BiometricPrompt.AuthenticationCallback() {
          override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult) = verified(activity, gen)
          override fun onAuthenticationError(errorCode: Int, errString: CharSequence) = finish(activity, "cancel", gen)
        })
        val info = BiometricPrompt.PromptInfo.Builder()
          .setTitle(title)
          .setSubtitle(subtitle)
          .setAllowedAuthenticators(BIOMETRIC_STRONG or DEVICE_CREDENTIAL)
          .build()
        pendingPrompt = prompt
        prompt.authenticate(info)
      } else {
        // API 29 以下的 BiometricPrompt 不能同時允許生物辨識與螢幕鎖密碼，改走系統的螢幕鎖確認畫面
        @Suppress("DEPRECATION")
        val intent = km.createConfirmDeviceCredentialIntent(title, subtitle)
        if (intent == null) {
          finish(activity, "no_lock", gen)
        } else {
          @Suppress("DEPRECATION")
          activity.startActivityForResult(intent, REQ + (gen % REQ_SPAN).toInt())
        }
      }
    } catch (e: Exception) {
      finish(activity, "cancel", gen)
    }
  }

  /** MainActivity.onActivityResult 轉進來（API 29 以下） */
  fun onActivityResult(activity: MainActivity, requestCode: Int, resultCode: Int) {
    if (requestCode < REQ || requestCode >= REQ + REQ_SPAN) return
    // 結果帶的編號要和目前這一筆對得上；舊筆（已被取代）的結果直接忽略
    val gen = pendingGen
    if (gen == 0L || (gen % REQ_SPAN).toInt() != requestCode - REQ) return
    if (resultCode == Activity.RESULT_OK) verified(activity, gen) else finish(activity, "cancel", gen)
  }

  /** 驗證通過（只有 onAuthenticationSucceeded 與 RESULT_OK 會叫到這裡）：有憑證就先寫憑證檔，寫不出來當作沒通過 */
  private fun verified(activity: MainActivity, gen: Long) {
    if (pending == null || gen != pendingGen) return
    val ch = pendingChallenge
    if (ch != null && !writeConsentMarker(activity, ch)) {
      finish(activity, "cancel", gen)
      return
    }
    finish(activity, "ok", gen)
  }

  fun validChallenge(s: String): Boolean = s.length == CHALLENGE_LEN && s.all { it in '0'..'9' || it in 'a'..'f' }

  private const val VIEW_TITLE = "查看電腦終端"
  private const val VERIFY_SUBTITLE = "請驗證是你本人"
  private const val DESC_MAX = 70

  private fun hashOf(challenge: String): String =
    MessageDigest.getInstance("SHA-256").digest(challenge.toByteArray(Charsets.UTF_8)).joinToString("") { "%02x".format(it) }

  /** Rust 發憑證時寫的說明檔（`<consent>/<雜湊>.desc`）：第一行標題、第二行副標，框上只用這兩行。沒有、讀不到、是空的就回空的（不跳框） */
  fun readDescription(activity: MainActivity, challenge: String): List<String> {
    return try {
      val f = File(File(activity.filesDir, CONSENT_DIR), hashOf(challenge) + ".desc")
      if (!f.isFile) return emptyList()
      f.readText(Charsets.UTF_8).lines().map { line -> line.filter { !it.isISOControl() }.take(DESC_MAX).trim() }.takeWhile { it.isNotEmpty() }
    } catch (e: Exception) {
      emptyList()
    }
  }

  /** 憑證檔：檔名＝憑證字串（UTF-8）的 SHA-256 小寫十六進位。只有 verified 能叫；回有沒有寫成功 */
  private fun writeConsentMarker(activity: MainActivity, challenge: String): Boolean {
    return try {
      val name = hashOf(challenge)
      val dir = File(activity.filesDir, CONSENT_DIR)
      if (!dir.isDirectory && !dir.mkdirs()) return false
      File(dir, name).writeText("1")
      true
    } catch (e: Exception) {
      false
    }
  }

  private fun finish(activity: MainActivity, result: String, gen: Long) {
    if (gen != pendingGen) return
    val id = pending ?: return
    pending = null
    pendingChallenge = null
    pendingGen = 0L
    pendingPrompt = null
    reply(activity, id, result)
  }

  fun reply(activity: MainActivity, id: String, result: String) {
    val w = activity.webView ?: return
    w.post { w.evaluateJavascript("window.__asnConfirmViewer && window.__asnConfirmViewer(${JSONObject.quote(id)}, ${JSONObject.quote(result)})", null) }
  }
}
