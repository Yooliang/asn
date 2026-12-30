package tw.yooliang.asn

import android.content.Context
import android.provider.Settings
import android.util.Log
import java.io.File
import java.util.UUID

object BootMark {
  private const val TAG = "ASN"

  fun write(context: Context) {
    val app = context.applicationContext
    val boot = try {
      Settings.Global.getInt(app.contentResolver, Settings.Global.BOOT_COUNT, 0)
    } catch (e: Exception) {
      Log.w(TAG, "boot mark: the boot number is unreadable", e)
      0
    }
    save(File(app.filesDir, ".irori-asn/consent"), boot) { Log.w(TAG, "boot mark: not saved, every look asks", it) }
  }

  fun save(dir: File, boot: Int, warn: (Exception) -> Unit) {
    val file = File(dir, "boot")
    try {
      dir.mkdirs()
      file.writeText(if (boot > 0) boot.toString() else UUID.randomUUID().toString())
    } catch (e: Exception) {
      file.delete()
      warn(e)
    }
  }
}
