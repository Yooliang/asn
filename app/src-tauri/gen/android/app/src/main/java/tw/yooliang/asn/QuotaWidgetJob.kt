package tw.yooliang.asn

import android.app.job.JobInfo
import android.app.job.JobParameters
import android.app.job.JobScheduler
import android.app.job.JobService
import android.content.ComponentName
import android.content.Context
import android.os.PersistableBundle
import android.util.Log
import kotlin.concurrent.thread

class QuotaWidgetJob : JobService() {
  companion object {
    private const val TAG = "ASN"
    private const val EVERY_ID = 7301
    private const val NOW_ID = 7302
    private const val EVERY_MS = 15 * 60_000L
    private const val BY_HAND = "by_hand"

    private fun scheduler(ctx: Context) = requireNotNull(ctx.getSystemService(JobScheduler::class.java))

    private fun job(ctx: Context, id: Int, byHand: Boolean) =
      JobInfo.Builder(id, ComponentName(ctx, QuotaWidgetJob::class.java)).setExtras(PersistableBundle().apply { putInt(BY_HAND, if (byHand) 1 else 0) })

    private fun ask(ctx: Context, info: JobInfo) {
      if (scheduler(ctx).schedule(info) != JobScheduler.RESULT_SUCCESS) Log.w(TAG, "額度小工具：系統沒有收下背景更新 ${info.id}")
    }

    fun keepGoing(ctx: Context) {
      if (scheduler(ctx).getPendingJob(EVERY_ID) == null) ask(ctx, job(ctx, EVERY_ID, false).setPeriodic(EVERY_MS).build())
    }

    fun readNow(ctx: Context, byHand: Boolean) = ask(ctx, job(ctx, NOW_ID, byHand).setOverrideDeadline(0).build())

    fun stop(ctx: Context) {
      scheduler(ctx).cancel(EVERY_ID)
      scheduler(ctx).cancel(NOW_ID)
    }
  }

  override fun onStartJob(params: JobParameters): Boolean {
    if (!QuotaDraw.placed(this)) {
      stop(this)
      return false
    }
    thread(name = "asn-quota-read") {
      try {
        WidgetCore.refresh(this, params.extras.getInt(BY_HAND) == 1)
        QuotaDraw.all(this)
      } finally {
        jobFinished(params, false)
      }
    }
    return true
  }

  override fun onStopJob(params: JobParameters): Boolean = false
}
