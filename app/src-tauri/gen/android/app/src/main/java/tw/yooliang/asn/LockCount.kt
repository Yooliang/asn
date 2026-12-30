package tw.yooliang.asn

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.provider.Settings
import android.util.Log
import java.io.File
import java.util.UUID

class LockCount(private val dir: File, boot: Int, private val warn: (String, Exception) -> Unit) {
  private val file = File(dir, "locks")
  private val bootNo = boot
  private var run = UUID.randomUUID().toString()
  private var count = 0L

  init {
    val old = read()
    if (boot > 0 && old != null && old.first == boot) {
      run = old.second
      count = old.third
    }
    save()
  }

  fun locked() {
    count += 1
    save()
  }

  private fun read(): Triple<Int, String, Long>? = try {
    val p = file.readText().split(" ")
    if (p.size == 3 && p[1].isNotEmpty() && p[2].toLong() >= 0) Triple(p[0].toInt(), p[1], p[2].toLong()) else null
  } catch (e: Exception) {
    if (file.exists()) warn("the saved count is unreadable, starting over", e)
    null
  }

  private fun save() {
    try {
      if (!dir.isDirectory) dir.mkdirs()
      val next = File(dir, "locks.scan")
      next.writeText("$bootNo $run $count")
      if (!next.renameTo(file)) file.delete()
    } catch (e: Exception) {
      file.delete()
      warn("the count did not save, the next look asks again", e)
    }
  }

  companion object {
    private const val TAG = "ASN"
    private var watching: LockCount? = null

    fun watch(context: Context) {
      if (watching != null) return
      val app = context.applicationContext
      val dir = File(app.filesDir, ".irori-asn/consent")
      try {
        val boot = Settings.Global.getInt(app.contentResolver, Settings.Global.BOOT_COUNT, 0)
        val counter = LockCount(dir, boot) { what, e -> Log.w(TAG, "screen locks: $what", e) }
        app.registerReceiver(object : BroadcastReceiver() {
          override fun onReceive(c: Context, i: Intent) = counter.locked()
        }, IntentFilter(Intent.ACTION_SCREEN_OFF))
        watching = counter
      } catch (e: Exception) {
        File(dir, "locks").delete()
        Log.w(TAG, "screen locks: not counting, every look asks", e)
      }
    }
  }
}
