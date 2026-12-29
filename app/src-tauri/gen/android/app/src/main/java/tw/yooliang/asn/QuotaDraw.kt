package tw.yooliang.asn

import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.res.Configuration
import android.text.SpannableStringBuilder
import android.text.Spanned
import android.text.style.ForegroundColorSpan
import android.view.View
import android.widget.RemoteViews
import org.json.JSONArray
import org.json.JSONObject

object QuotaDraw {
  const val ACTION_REFRESH = "tw.yooliang.asn.QUOTA_REFRESH"
  const val ACTION_NEXT = "tw.yooliang.asn.QUOTA_NEXT"
  const val ACTION_REDRAW = "tw.yooliang.asn.QUOTA_REDRAW"
  private const val PREFS = "quota_widget"
  private const val FIRST_WIDTH = 320
  private const val FIRST_HEIGHT = 200
  private val KINDS = listOf(QuotaBigWidget::class.java, QuotaStripWidget::class.java, QuotaSmallWidget::class.java)
  private val ICONS = mapOf(
    "claude" to R.drawable.qw_claude, "codex" to R.drawable.qw_codex, "gemini" to R.drawable.qw_gemini, "grok" to R.drawable.qw_grok,
    "minimax" to R.drawable.qw_minimax, "muse" to R.drawable.qw_muse, "deepseek" to R.drawable.qw_deepseek
  )

  fun placed(ctx: Context): Boolean = AppWidgetManager.getInstance(ctx).let { m -> KINDS.any { m.getAppWidgetIds(ComponentName(ctx, it)).isNotEmpty() } }

  fun redrawSoon(ctx: Context) {
    if (placed(ctx)) ctx.sendBroadcast(Intent(ctx, QuotaBigWidget::class.java).setAction(ACTION_REDRAW))
  }

  fun all(ctx: Context) {
    val manager = AppWidgetManager.getInstance(ctx)
    for (kind in KINDS) for (id in manager.getAppWidgetIds(ComponentName(ctx, kind))) one(ctx, manager, id, kind)
  }

  fun one(ctx: Context, manager: AppWidgetManager, id: Int, kind: Class<*>) {
    val (width, height) = sizeOf(ctx, manager, id)
    val views = when (kind) {
      QuotaBigWidget::class.java -> big(ctx, width, height)
      QuotaStripWidget::class.java -> strip(ctx, width)
      else -> small(ctx, id, height)
    }
    manager.updateAppWidget(id, views ?: return)
  }

  fun choice(ctx: Context, id: Int): String? = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString(id.toString(), null)

  fun choose(ctx: Context, id: Int, key: String?) = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putString(id.toString(), key).apply()

  fun forget(ctx: Context, ids: IntArray) {
    val edit = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit()
    for (id in ids) edit.remove(id.toString())
    edit.apply()
  }

  fun icon(vendor: String): Int = ICONS[vendor] ?: R.drawable.qw_other

  fun list(rows: JSONArray?): List<JSONObject> = (0 until (rows?.length() ?: 0)).map { rows!!.getJSONObject(it) }

  private fun sizeOf(ctx: Context, manager: AppWidgetManager, id: Int): Pair<Int, Int> {
    val o = manager.getAppWidgetOptions(id)
    val upright = ctx.resources.configuration.orientation != Configuration.ORIENTATION_LANDSCAPE
    val width = o.getInt(if (upright) AppWidgetManager.OPTION_APPWIDGET_MIN_WIDTH else AppWidgetManager.OPTION_APPWIDGET_MAX_WIDTH)
    val height = o.getInt(if (upright) AppWidgetManager.OPTION_APPWIDGET_MAX_HEIGHT else AppWidgetManager.OPTION_APPWIDGET_MIN_HEIGHT)
    return Pair(if (width > 0) width else FIRST_WIDTH, if (height > 0) height else FIRST_HEIGHT)
  }

  private fun layout(ctx: Context, id: Int) = RemoteViews(ctx.packageName, id)

  private fun login(ctx: Context, shown: JSONObject): RemoteViews = layout(ctx, R.layout.qw_login).apply {
    val say = shown.getJSONObject("labels")
    setTextViewText(R.id.qw_login_title, say.getString("login_title"))
    setTextViewText(R.id.qw_login_note, say.getString("login_note"))
    setTextViewText(R.id.qw_login_go, say.getString("login_go"))
    setOnClickPendingIntent(android.R.id.background, openAsn(ctx))
  }

  private fun big(ctx: Context, width: Int, height: Int): RemoteViews? {
    var shown = WidgetCore.shown(ctx, QuotaFit.rows(height, 0)) ?: return null
    if (!shown.getBoolean("signed_in")) return login(ctx, shown)
    val foot = footOf(shown)
    if (foot.isNotEmpty()) shown = WidgetCore.shown(ctx, QuotaFit.rows(height, foot.sumOf { (strong, text) -> QuotaFit.footLines(strong.length + text.length, width) })) ?: return null
    val say = shown.getJSONObject("labels")
    val view = shown.getJSONObject("view")
    val rows = list(view.optJSONArray("rows"))
    return layout(ctx, R.layout.qw_big).apply {
      setTextViewText(R.id.qw_title, say.getString("title"))
      setTextViewText(R.id.qw_when, shown.getString("read_clock"))
      setContentDescription(R.id.qw_refresh, say.getString("refresh"))
      setTextViewText(R.id.qw_col_five, say.getString("five"))
      setTextViewText(R.id.qw_col_week, say.getString("week"))
      setTextViewText(R.id.qw_col_reset, say.getString("reset"))
      setViewVisibility(R.id.qw_cols, if (rows.isEmpty()) View.GONE else View.VISIBLE)
      removeAllViews(R.id.qw_rows)
      for (r in rows) addView(R.id.qw_rows, row(ctx, r))
      words(R.id.qw_more, view.optString("more"))
      words(R.id.qw_foot, footText(ctx, foot))
      setOnClickPendingIntent(android.R.id.background, openAsn(ctx))
      setOnClickPendingIntent(R.id.qw_refresh, tell(ctx, QuotaBigWidget::class.java, ACTION_REFRESH, 0))
    }
  }

  private fun footOf(shown: JSONObject): List<Pair<String, String>> {
    val note = shown.getString("note")
    val foot = list(shown.getJSONObject("view").optJSONArray("foot")).map { Pair(it.getString("strong"), it.getString("text")) }
    return if (note.isEmpty()) foot else listOf(Pair("", note)) + foot.take(1)
  }

  private fun footText(ctx: Context, foot: List<Pair<String, String>>): CharSequence = SpannableStringBuilder().apply {
    for ((strong, text) in foot) {
      if (isNotEmpty()) append("\n")
      if (strong.isNotEmpty()) append(strong, ForegroundColorSpan(ctx.getColor(R.color.qw_low_text)), Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
      if (strong.isNotEmpty() && text.isNotEmpty()) append("，")
      append(text)
    }
  }

  fun refreshing(ctx: Context) {
    val manager = AppWidgetManager.getInstance(ctx)
    val say = WidgetCore.shown(ctx, 1)?.getJSONObject("labels") ?: return
    val views = layout(ctx, R.layout.qw_big).apply { setTextViewText(R.id.qw_when, say.getString("refreshing")) }
    manager.partiallyUpdateAppWidget(manager.getAppWidgetIds(ComponentName(ctx, QuotaBigWidget::class.java)), views)
  }

  private fun RemoteViews.words(id: Int, text: CharSequence) {
    setTextViewText(id, text)
    setViewVisibility(id, if (text.isEmpty()) View.GONE else View.VISIBLE)
  }

  private fun row(ctx: Context, r: JSONObject): RemoteViews = layout(ctx, R.layout.qw_row).apply {
    if (r.getBoolean("first")) setImageViewResource(R.id.qw_icon, icon(r.getString("vendor"))) else setViewVisibility(R.id.qw_icon, View.INVISIBLE)
    setContentDescription(R.id.qw_icon, r.getString("vendor_name"))
    setTextViewText(R.id.qw_name, r.getString("name"))
    val word = r.optJSONObject("word")
    setViewVisibility(R.id.qw_cells, if (word == null) View.VISIBLE else View.GONE)
    setViewVisibility(R.id.qw_word, if (word == null) View.GONE else View.VISIBLE)
    if (word != null) {
      setTextViewText(R.id.qw_word, word.getString("text"))
      setTextColor(R.id.qw_word, inkOf(ctx, word.getString("level")))
      return@apply
    }
    for ((slot, name) in listOf(R.id.qw_five to "five", R.id.qw_week to "week")) {
      removeAllViews(slot)
      r.optJSONObject(name)?.let { addView(slot, cell(ctx, it)) }
    }
    setTextViewText(R.id.qw_reset, r.getString("reset"))
  }

  private fun cell(ctx: Context, c: JSONObject): RemoteViews = layout(ctx, R.layout.qw_cell).apply {
    gauge(c)
    setTextViewText(R.id.qw_pct, c.getString("text"))
    setTextColor(R.id.qw_pct, inkOf(ctx, c.getString("level")))
  }

  private fun RemoteViews.gauge(c: JSONObject) {
    val level = c.getString("level")
    val pct = c.optInt("pct", 0)
    for ((bar, name) in listOf(R.id.qw_bar_ok to "ok", R.id.qw_bar_mid to "mid", R.id.qw_bar_low to "low")) {
      val on = name == level || (name == "ok" && level == "none")
      setViewVisibility(bar, if (on) View.VISIBLE else View.GONE)
      if (on) setProgressBar(bar, 100, if (pct > 0) pct.coerceAtLeast(3) else 0, false)
    }
  }

  private fun inkOf(ctx: Context, level: String): Int = ctx.getColor(when (level) { "low" -> R.color.qw_low_text; "none" -> R.color.qw_muted; else -> R.color.qw_fg })

  private fun strip(ctx: Context, width: Int): RemoteViews? {
    val shown = WidgetCore.shown(ctx, WidgetCore.ALL_ROWS) ?: return null
    if (!shown.getBoolean("signed_in")) return login(ctx, shown)
    val briefs = list(shown.getJSONObject("view").optJSONArray("briefs"))
    val fit = QuotaFit.briefs(width, briefs.size)
    return layout(ctx, R.layout.qw_strip).apply {
      removeAllViews(R.id.qw_briefs)
      for (b in briefs.take(fit)) addView(R.id.qw_briefs, brief(ctx, b))
      val left = briefs.size - fit
      words(R.id.qw_more, if (left > 0) shown.getJSONArray("more_vendors").getString(left - 1) else "")
      words(R.id.qw_foot, if (briefs.isEmpty()) shown.getString("note") else "")
      setOnClickPendingIntent(android.R.id.background, openAsn(ctx))
    }
  }

  private fun brief(ctx: Context, b: JSONObject): RemoteViews = layout(ctx, R.layout.qw_brief).apply {
    val c = b.getJSONObject("cell")
    setImageViewResource(R.id.qw_icon, icon(b.getString("vendor")))
    setContentDescription(R.id.qw_icon, b.getString("vendor_name"))
    gauge(c)
    setTextViewText(R.id.qw_pct, c.getString("text"))
    setTextColor(R.id.qw_pct, inkOf(ctx, c.getString("level")))
    setTextViewText(R.id.qw_name, b.getString("name"))
    setTextViewText(R.id.qw_reset, b.getString("reset_line"))
  }

  private fun small(ctx: Context, id: Int, height: Int): RemoteViews? {
    val shown = WidgetCore.shown(ctx, WidgetCore.ALL_ROWS) ?: return null
    if (!shown.getBoolean("signed_in")) return login(ctx, shown).apply { setViewVisibility(R.id.qw_login_note, View.GONE) }
    val rows = list(shown.getJSONObject("view").optJSONArray("all"))
    return layout(ctx, R.layout.qw_small).apply {
      setOnClickPendingIntent(android.R.id.background, openAsn(ctx))
      setViewVisibility(R.id.qw_one, if (rows.isEmpty()) View.GONE else View.VISIBLE)
      words(R.id.qw_foot, if (rows.isEmpty()) shown.getString("note") else "")
      if (rows.isEmpty()) return@apply
      val keys = rows.map { it.getString("key") }
      val at = QuotaFit.chosen(keys, choice(ctx, id))
      val r = rows[at]
      setImageViewResource(R.id.qw_icon, icon(r.getString("vendor")))
      setTextViewText(R.id.qw_name, r.getString("name"))
      dots(ctx, QuotaFit.siblings(keys, at), at)
      val ring = r.getJSONObject("ring")
      val c = ring.getJSONObject("cell")
      gauge(c)
      setTextViewText(R.id.qw_pct, c.getString("text"))
      setTextColor(R.id.qw_pct, inkOf(ctx, c.getString("level")))
      val lines = ring.getJSONArray("lines")
      val most = if (QuotaFit.secondLine(height)) lines.length() else lines.length().coerceAtMost(1)
      setTextViewText(R.id.qw_lines, (0 until most).joinToString("\n") { lines.getString(it) })
      setContentDescription(R.id.qw_switch, listOf(r.getString("vendor_name"), r.getString("name"), shown.getJSONObject("labels").getString("next")).joinToString(" "))
      setOnClickPendingIntent(R.id.qw_switch, tell(ctx, QuotaSmallWidget::class.java, ACTION_NEXT, id))
    }
  }

  private fun RemoteViews.dots(ctx: Context, same: List<Int>, at: Int) {
    val here = same.indexOf(at)
    val place = QuotaFit.place(here, same.size)
    words(R.id.qw_place, place)
    removeAllViews(R.id.qw_dots)
    val drawn = same.size > 1 && place.isEmpty()
    setViewVisibility(R.id.qw_dots, if (drawn) View.VISIBLE else View.GONE)
    if (drawn) for (i in same.indices) addView(R.id.qw_dots, layout(ctx, if (i == here) R.layout.qw_dot_on else R.layout.qw_dot_off))
  }

  private fun openAsn(ctx: Context): PendingIntent {
    val open = Intent(ctx, MainActivity::class.java).setAction(MainActivity.OPEN_ACCOUNTS).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP)
    return PendingIntent.getActivity(ctx, 0, open, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
  }

  private fun tell(ctx: Context, kind: Class<*>, action: String, id: Int): PendingIntent {
    val intent = Intent(ctx, kind).setAction(action).putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, id)
    return PendingIntent.getBroadcast(ctx, id, intent, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
  }
}
