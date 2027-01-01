package tw.yooliang.asn

import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.Context
import android.content.Intent
import android.os.Bundle
import kotlin.concurrent.thread

internal const val OPEN_ACCOUNTS = "tw.yooliang.asn.OPEN_ACCOUNTS"

abstract class QuotaWidget : AppWidgetProvider() {
  private fun away(work: () -> Unit) {
    val done: PendingResult? = goAsync()
    thread(name = "asn-quota-widget") {
      try {
        work()
      } finally {
        done?.finish()
      }
    }
  }

  override fun onUpdate(context: Context, manager: AppWidgetManager, ids: IntArray) {
    val ctx = context.applicationContext
    QuotaWidgetJob.keepGoing(ctx)
    QuotaWidgetJob.readNow(ctx, false)
    away { for (id in ids) QuotaDraw.one(ctx, manager, id, javaClass) }
  }

  override fun onAppWidgetOptionsChanged(context: Context, manager: AppWidgetManager, id: Int, options: Bundle?) {
    away { QuotaDraw.one(context.applicationContext, manager, id, javaClass) }
  }

  override fun onDeleted(context: Context, ids: IntArray) = QuotaDraw.forget(context, ids)

  override fun onDisabled(context: Context) {
    if (!QuotaDraw.placed(context)) QuotaWidgetJob.stop(context)
  }

  override fun onReceive(context: Context, intent: Intent) {
    val ctx = context.applicationContext
    when (intent.action) {
      QuotaDraw.ACTION_REFRESH -> away {
        QuotaDraw.refreshing(ctx)
        QuotaWidgetJob.readNow(ctx, true)
      }
      QuotaDraw.ACTION_REDRAW -> away { QuotaDraw.all(ctx) }
      QuotaDraw.ACTION_NEXT -> away { next(ctx, intent.getIntExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, AppWidgetManager.INVALID_APPWIDGET_ID)) }
      else -> super.onReceive(context, intent)
    }
  }

  private fun next(ctx: Context, id: Int) {
    if (id == AppWidgetManager.INVALID_APPWIDGET_ID) return
    val rows = QuotaDraw.list(WidgetCore.shown(ctx, WidgetCore.ALL_ROWS)?.optJSONObject("view")?.optJSONArray("all"))
    QuotaDraw.choose(ctx, id, QuotaFit.next(rows.map { it.getString("key") }, QuotaDraw.choice(ctx, id)) ?: return)
    QuotaDraw.one(ctx, AppWidgetManager.getInstance(ctx), id, javaClass)
  }
}

class QuotaBigWidget : QuotaWidget()

class QuotaStripWidget : QuotaWidget()

class QuotaSmallWidget : QuotaWidget()
