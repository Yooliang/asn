package tw.yooliang.asn

import android.Manifest
import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.provider.DocumentsContract
import android.provider.MediaStore
import android.provider.Settings
import android.util.Log
import android.webkit.MimeTypeMap
import android.webkit.ValueCallback
import android.webkit.WebChromeClient.FileChooserParams
import android.webkit.WebView
import androidx.annotation.RequiresApi
import androidx.core.app.ActivityCompat
import androidx.core.content.ContextCompat

object PhotoPick {
  const val REQ_LOCATION = 7020
  private const val TAG = "ASN"
  private const val PREFS = "asn_photo"
  private const val KEEP = "keep_location"
  private const val DENIED = "location_denied"
  private const val PERMISSION = Manifest.permission.ACCESS_MEDIA_LOCATION

  private fun prefs(ctx: Context) = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

  private fun needsPermission() = Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q

  private fun granted(ctx: Context) = ContextCompat.checkSelfPermission(ctx, PERMISSION) == PackageManager.PERMISSION_GRANTED

  fun state(ctx: Context): String = when {
    !needsPermission() -> "none"
    granted(ctx) -> "granted"
    prefs(ctx).getBoolean(DENIED, false) -> "denied"
    else -> "ask"
  }

  fun keep(activity: MainActivity, on: Boolean, ask: Boolean): String {
    prefs(activity).edit().putBoolean(KEEP, on).apply()
    val now = state(activity)
    if (on && ask && now == "ask") activity.runOnUiThread { ActivityCompat.requestPermissions(activity, arrayOf(PERMISSION), REQ_LOCATION) }
    return now
  }

  fun onPermissionResult(activity: MainActivity, ok: Boolean) {
    val stop = !ok && !ActivityCompat.shouldShowRequestPermissionRationale(activity, PERMISSION)
    prefs(activity).edit().putBoolean(DENIED, stop).apply()
    activity.photoEvent("{\"t\":\"perm\",\"state\":\"${state(activity)}\"}")
  }

  fun openSettings(activity: Activity): Boolean = try {
    activity.startActivity(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.fromParts("package", activity.packageName, null)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
    true
  } catch (e: Exception) {
    Log.w(TAG, "photo location: app settings did not open", e)
    false
  }

  fun install(activity: MainActivity, webView: WebView) {
    webView.post {
      val inner = webView.webChromeClient
      if (inner == null || inner is PhotoChromeClient) {
        Log.w(TAG, "photo location: no chrome client to wrap, picking stays as is")
        return@post
      }
      webView.webChromeClient = PhotoChromeClient(inner, activity)
    }
  }

  fun takesOver(ctx: Context, params: FileChooserParams): Boolean =
    needsPermission() && prefs(ctx).getBoolean(KEEP, false) && granted(ctx) && PickTypes.wantsImages(params.acceptTypes, params.isCaptureEnabled)

  fun open(activity: MainActivity, callback: ValueCallback<Array<Uri?>?>, params: FileChooserParams): Boolean {
    val types = PickTypes.mimeTypes(params.acceptTypes) { MimeTypeMap.getSingleton().getMimeTypeFromExtension(it) }
    val intent = Intent(Intent.ACTION_OPEN_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE)
    if (types.size == 1) intent.type = types[0] else intent.setType("*/*").putExtra(Intent.EXTRA_MIME_TYPES, types)
    if (params.mode == FileChooserParams.MODE_OPEN_MULTIPLE) intent.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true)
    try {
      activity.launchActivityForResult(intent) { result ->
        val picked = if (result?.resultCode == Activity.RESULT_OK) urisOf(result?.data) else emptyList()
        if (picked.isEmpty()) {
          callback.onReceiveValue(null)
          return@launchActivityForResult
        }
        Thread {
          val out = picked.map { original(activity, it) }.toTypedArray<Uri?>()
          activity.runOnUiThread { callback.onReceiveValue(out) }
        }.start()
      }
    } catch (e: ActivityNotFoundException) {
      Log.w(TAG, "photo location: no document picker, using the usual one", e)
      return false
    }
    return true
  }

  private fun urisOf(data: Intent?): List<Uri> {
    if (data == null) return emptyList()
    val clip = data.clipData
    if (clip != null) return (0 until clip.itemCount).mapNotNull { clip.getItemAt(it).uri }
    return listOfNotNull(data.data)
  }

  @RequiresApi(Build.VERSION_CODES.Q)
  private fun mediaUriOf(ctx: Context, uri: Uri): Uri? = when {
    uri.authority == MediaStore.AUTHORITY -> if (uri.pathSegments.firstOrNull() == "picker") null else uri
    DocumentsContract.isDocumentUri(ctx, uri) -> try { MediaStore.getMediaUri(ctx, uri) } catch (e: Exception) { Log.w(TAG, "photo location: no media uri for this pick", e); null }
    else -> null
  }

  private fun original(ctx: Context, uri: Uri): Uri {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) return uri
    val media = mediaUriOf(ctx, uri) ?: return uri
    return try {
      val whole = MediaStore.setRequireOriginal(media)
      ctx.contentResolver.openInputStream(whole)?.use { it.read() } ?: return uri
      whole
    } catch (e: Exception) {
      Log.w(TAG, "photo location: original not readable, sending this photo without its location", e)
      uri
    }
  }
}
