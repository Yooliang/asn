package tw.yooliang.asn

import android.app.Activity
import android.appwidget.AppWidgetManager
import android.content.Intent
import android.os.Bundle
import android.view.LayoutInflater
import android.view.View
import android.view.ViewGroup
import android.widget.BaseAdapter
import android.widget.ImageView
import android.widget.ListView
import android.widget.TextView
import org.json.JSONObject
import kotlin.concurrent.thread

class QuotaPickActivity : Activity() {
  private var id = AppWidgetManager.INVALID_APPWIDGET_ID

  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    setResult(RESULT_CANCELED)
    id = intent.getIntExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, id)
    if (id == AppWidgetManager.INVALID_APPWIDGET_ID) return finish()
    setContentView(R.layout.qw_pick)
    thread(name = "asn-quota-pick") {
      var shown = WidgetCore.shown(this, WidgetCore.ALL_ROWS)
      runOnUiThread { fill(shown) }
      if (shown?.optBoolean("signed_in") == true) {
        WidgetCore.refresh(this, false)
        shown = WidgetCore.shown(this, WidgetCore.ALL_ROWS)
        runOnUiThread { fill(shown) }
      }
    }
  }

  private fun <T : View> part(id: Int): T = requireNotNull(findViewById<T>(id))

  private fun fill(shown: JSONObject?) {
    if (isFinishing || isDestroyed) return
    val say = shown?.getJSONObject("labels") ?: return finish()
    val signedIn = shown.getBoolean("signed_in")
    val rows = QuotaDraw.list(shown.optJSONObject("view")?.optJSONArray("all"))
    title = say.getString("pick")
    part<TextView>(R.id.qw_pick_note).apply {
      text = if (signedIn) shown.getString("note") else say.getString("pick_login")
      visibility = if (text.isEmpty()) View.GONE else View.VISIBLE
    }
    part<TextView>(R.id.qw_pick_close).apply {
      text = say.getString("close")
      setOnClickListener { finish() }
    }
    part<ListView>(R.id.qw_pick_list).apply {
      adapter = Accounts(rows)
      setOnItemClickListener { _, _, at, _ -> choose(rows[at].getString("key")) }
    }
  }

  private fun choose(key: String) {
    QuotaDraw.choose(this, id, key)
    setResult(RESULT_OK, Intent().putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, id))
    QuotaWidgetJob.keepGoing(this)
    QuotaDraw.redrawSoon(this)
    finish()
  }

  private class Accounts(private val rows: List<JSONObject>) : BaseAdapter() {
    override fun getCount() = rows.size
    override fun getItem(at: Int) = rows[at]
    override fun getItemId(at: Int) = at.toLong()
    override fun getView(at: Int, old: View?, parent: ViewGroup): View = (old ?: LayoutInflater.from(parent.context).inflate(R.layout.qw_pick_row, parent, false)).apply {
      requireNotNull(findViewById<ImageView>(R.id.qw_icon)).apply {
        setImageResource(QuotaDraw.icon(rows[at].getString("vendor")))
        contentDescription = rows[at].getString("vendor_name")
      }
      requireNotNull(findViewById<TextView>(R.id.qw_name)).text = rows[at].getString("name")
    }
  }
}
