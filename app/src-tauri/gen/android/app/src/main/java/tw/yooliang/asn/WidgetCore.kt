package tw.yooliang.asn

import android.content.Context
import android.util.Log
import org.json.JSONException
import org.json.JSONObject
import java.util.Locale
import java.util.TimeZone

object WidgetCore {
  private const val TAG = "ASN"
  private const val MINUTE_MS = 60_000L
  const val ALL_ROWS = 1000

  init {
    System.loadLibrary("asn_lib")
  }

  @JvmStatic private external fun read(context: Context, byHand: Boolean)

  @JvmStatic private external fun view(context: Context, lang: String, offsetMin: Long, maxRows: Int): String?

  fun refresh(ctx: Context, byHand: Boolean) = read(ctx.applicationContext, byHand)

  fun shown(ctx: Context, maxRows: Int): JSONObject? {
    val lang = if (Locale.getDefault().language == "en") "en" else "zh-Hant"
    val offset = TimeZone.getDefault().getOffset(System.currentTimeMillis()) / MINUTE_MS
    val text = view(ctx.applicationContext, lang, offset, maxRows) ?: return null
    return try {
      JSONObject(text)
    } catch (e: JSONException) {
      Log.w(TAG, "額度小工具：看不懂要畫的內容", e)
      null
    }
  }
}
