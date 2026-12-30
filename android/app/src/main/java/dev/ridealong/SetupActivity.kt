package dev.ridealong

import android.app.Activity
import android.app.AlertDialog
import android.content.Intent
import android.graphics.Color
import android.graphics.Typeface
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.text.InputType
import android.view.View
import android.view.WindowInsets
import android.widget.Button
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import java.util.concurrent.Executors

/**
 * Asks for the Supabase address and publishable key: on first launch, and again from
 * the phone screen's Change button. Saves them only once they are known to work.
 */
class SetupActivity : Activity() {
    private val io = Executors.newSingleThreadExecutor()
    private val main = Handler(Looper.getMainLooper())
    private lateinit var store: DeviceStore
    private lateinit var urlField: EditText
    private lateinit var keyField: EditText
    private lateinit var problem: TextView
    private lateinit var connect: Button

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        store = DeviceStore(this)
        setContentView(buildLayout())
    }

    override fun onDestroy() {
        main.removeCallbacksAndMessages(null)
        io.shutdownNow()
        super.onDestroy()
    }

    private fun submit() {
        val url = Server.cleanUrl(urlField.text.toString()) ?: return say(R.string.setup_bad_url)
        val key = Server.cleanKey(keyField.text.toString()) ?: return say(R.string.setup_bad_key)
        val current = store.server()
        if (current == null || current.url == url) return tryConnect(Server(url, key))
        AlertDialog.Builder(this)
            .setTitle(R.string.setup_switch_title)
            .setMessage(R.string.setup_switch_message)
            .setNegativeButton(android.R.string.cancel, null)
            .setPositiveButton(R.string.setup_switch) { _, _ -> tryConnect(Server(url, key)) }
            .show()
    }

    private fun tryConnect(server: Server) {
        connect.isEnabled = false
        say(R.string.setup_checking)
        io.execute {
            val result = runCatching { RidealongApi.connect(store, server) }
            main.post {
                result.onSuccess {
                    startActivity(
                        Intent(this, PhoneActivity::class.java)
                            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TASK)
                    )
                }.onFailure { e ->
                    connect.isEnabled = true
                    say(when ((e as? ApiException)?.status) {
                        null -> R.string.setup_no_answer
                        401, 403 -> R.string.setup_key_refused
                        404 -> R.string.setup_no_tables
                        else -> R.string.setup_other
                    })
                }
            }
        }
    }

    private fun say(message: Int) {
        problem.text = getString(message)
        problem.visibility = View.VISIBLE
    }

    private fun buildLayout(): View {
        val current = store.server()
        urlField = field(R.string.setup_url_hint, current?.url, InputType.TYPE_TEXT_VARIATION_URI)
        keyField = field(R.string.setup_key_hint, current?.key, InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS)
        problem = text("", 16f, Color.WHITE).apply {
            visibility = View.GONE
            accessibilityLiveRegion = View.ACCESSIBILITY_LIVE_REGION_POLITE
        }
        connect = Button(this).apply {
            text = getString(R.string.setup_connect)
            setOnClickListener { submit() }
        }
        val column = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(24), dp(32), dp(24), dp(32))
            addView(text(getString(R.string.setup_title), 28f, Color.WHITE, bold = true))
            addView(text(getString(R.string.setup_explainer), 16f, Color.LTGRAY))
            addView(label(R.string.setup_url_label, urlField))
            // Hidden once saved; visible the first time, so mistakes are easy to spot.
            addView(withRevealButton(urlField, getString(R.string.setup_url_label), hidden = current != null))
            addView(label(R.string.setup_key_label, keyField))
            addView(withRevealButton(keyField, getString(R.string.setup_key_label), hidden = current != null))
            addView(problem)
            addView(connect)
        }
        return ScrollView(this).apply {
            setBackgroundColor(Color.BLACK)
            // Also clear of the keyboard, so Connect stays reachable while typing.
            setOnApplyWindowInsetsListener { v, insets ->
                val i = insets.getInsets(
                    WindowInsets.Type.systemBars() or WindowInsets.Type.displayCutout() or WindowInsets.Type.ime()
                )
                v.setPadding(i.left, i.top, i.right, i.bottom)
                WindowInsets.CONSUMED
            }
            addView(column)
        }
    }

    private fun label(name: Int, target: View) = text(getString(name), 16f, Color.WHITE, bold = true).apply {
        labelFor = target.id
        setPadding(0, dp(16), 0, 0)
    }

    private fun field(hintText: Int, value: String?, kind: Int) = EditText(this).apply {
        id = View.generateViewId()
        hint = getString(hintText)
        inputType = InputType.TYPE_CLASS_TEXT or kind
        setSingleLine(true)
        setTextColor(Color.WHITE)
        setHintTextColor(Color.GRAY)
        setText(value.orEmpty())
    }

    private fun text(value: String, size: Float, color: Int, bold: Boolean = false) = TextView(this).apply {
        text = value
        textSize = size
        setTextColor(color)
        if (bold) setTypeface(typeface, Typeface.BOLD)
        setPadding(0, dp(4), 0, dp(4))
    }

    private fun dp(v: Int) = (v * resources.displayMetrics.density).toInt()
}
