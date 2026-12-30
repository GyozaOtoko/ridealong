package dev.ridealong

import android.app.Activity
import android.app.AlertDialog
import android.content.Intent
import android.graphics.Color
import android.graphics.Typeface
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.view.Gravity
import android.view.View
import android.widget.Button
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import java.time.Duration
import java.time.Instant
import java.time.OffsetDateTime
import java.util.concurrent.Executors

/**
 * The phone screen: link an AI agent with a pairing code, and see or unlink the
 * agents already linked. Never shown on the car screen.
 */
class PhoneActivity : Activity() {
    private val io = Executors.newSingleThreadExecutor()
    private val main = Handler(Looper.getMainLooper())
    private lateinit var store: DeviceStore
    private lateinit var server: Server
    private var device: Device? = null

    private lateinit var status: TextView
    private lateinit var codeBox: LinearLayout
    private lateinit var codeText: TextView
    private lateinit var codeHint: TextView
    private lateinit var linkButton: Button
    private lateinit var agentsList: LinearLayout
    private var codeExpires: Instant? = null
    /** The agents linked when the code was made. Using the code always adds a new one. */
    private var linkedBeforeCode = emptySet<String>()
    private var shownAgents: List<LinkedAgent>? = null
    private var visible = false
    private var checking = false
    private val countdown = object : Runnable {
        override fun run() {
            val left = codeExpires?.let { Duration.between(Instant.now(), it).seconds } ?: return
            if (left <= 0) {
                hideCode()
                return
            }
            codeHint.text = getString(R.string.code_hint, left / 60, left % 60)
            if (visible && left % CHECK_SECONDS == 0L) device?.let { refreshAgents(it) }
            main.postDelayed(this, 1000)
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        store = DeviceStore(this)
        server = store.server() ?: run {
            startActivity(Intent(this, SetupActivity::class.java))
            finish()
            return
        }
        setContentView(buildLayout())
        loadDevice()
    }

    override fun onResume() {
        super.onResume()
        visible = true
        device?.let { refreshAgents(it) }
    }

    override fun onPause() {
        visible = false
        super.onPause()
    }

    override fun onDestroy() {
        main.removeCallbacksAndMessages(null)
        io.shutdownNow()
        super.onDestroy()
    }

    private fun loadDevice() {
        status.text = getString(R.string.setting_up)
        linkButton.isEnabled = false
        io.execute {
            val result = runCatching { RidealongApi.ensureDevice(store, server) }
            main.post {
                result.onSuccess {
                    device = it
                    status.text = getString(R.string.ready)
                    linkButton.isEnabled = true
                    refreshAgents(it)
                }.onFailure {
                    status.text = getString(R.string.cant_reach)
                    main.postDelayed({ loadDevice() }, 10_000)
                }
            }
        }
    }

    private fun makeCode() {
        val d = device ?: return
        linkButton.isEnabled = false
        io.execute {
            // Making a code cancels the older one, so an agent added after this list used this code.
            val result = runCatching {
                RidealongApi.createPairingCode(server, d) to RidealongApi.listLinkedAgents(server, d)
            }
            main.post {
                result.onSuccess { (code, agents) ->
                    linkedBeforeCode = agents.map { it.id }.toSet()
                    showAgents(d, agents)
                    codeText.text = code.code.chunked(4).joinToString(" ")
                    codeExpires = OffsetDateTime.parse(code.expiresAt).toInstant()
                    codeBox.visibility = View.VISIBLE
                    main.removeCallbacks(countdown)
                    main.post(countdown)
                }.onFailure { e ->
                    linkButton.isEnabled = true
                    if (e is ApiException && e.unknownDevice) resetDevice()
                    else status.text = getString(R.string.cant_reach)
                }
            }
        }
    }

    /** The code was used or has expired: put it away and offer a new one. */
    private fun hideCode() {
        main.removeCallbacks(countdown)
        codeBox.visibility = View.GONE
        codeExpires = null
        linkButton.isEnabled = true
    }

    /** The server no longer knows this phone (for example, the project was reset). */
    private fun resetDevice() {
        store.clearDevice()
        device = null
        hideCode()
        loadDevice()
    }

    private fun refreshAgents(d: Device) {
        if (checking) return
        checking = true
        io.execute {
            val result = runCatching { RidealongApi.listLinkedAgents(server, d) }
            main.post {
                checking = false
                result.onSuccess { agents ->
                    showAgents(d, agents)
                    if (codeExpires != null && agents.any { it.id !in linkedBeforeCode }) hideCode()
                }
                    .onFailure { e -> if (e is ApiException && e.unknownDevice) resetDevice() }
            }
        }
    }

    private fun showAgents(d: Device, agents: List<LinkedAgent>) {
        if (agents == shownAgents) return   // don't rebuild buttons someone may be tapping
        shownAgents = agents
        agentsList.removeAllViews()
        if (agents.isEmpty()) {
            agentsList.addView(text(getString(R.string.no_agents), 16f, Color.GRAY))
            return
        }
        for (agent in agents) {
            val row = LinearLayout(this).apply {
                orientation = LinearLayout.HORIZONTAL
                gravity = Gravity.CENTER_VERTICAL
                setPadding(0, dp(8), 0, dp(8))
            }
            row.addView(text(agent.name, 18f, Color.WHITE), LinearLayout.LayoutParams(0, -2, 1f))
            row.addView(Button(this).apply {
                text = getString(R.string.unlink)
                setOnClickListener { confirmUnlink(d, agent) }
            })
            agentsList.addView(row)
        }
    }

    private fun confirmUnlink(d: Device, agent: LinkedAgent) {
        AlertDialog.Builder(this)
            .setTitle(getString(R.string.unlink_title, agent.name))
            .setMessage(R.string.unlink_message)
            .setNegativeButton(android.R.string.cancel, null)
            .setPositiveButton(R.string.unlink) { _, _ ->
                io.execute {
                    runCatching { RidealongApi.unlink(server, d, agent.id) }
                    main.post { refreshAgents(d) }
                }
            }
            .show()
    }

    private fun buildLayout(): View {
        val column = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(24), dp(32), dp(24), dp(32))
        }
        column.addView(text(getString(R.string.app_name), 28f, Color.WHITE, bold = true))
        status = text("", 16f, Color.LTGRAY).also { column.addView(it) }

        column.addView(Button(this).apply {
            text = getString(R.string.preview_button)
            setOnClickListener { startActivity(Intent(this@PhoneActivity, PhonePreviewActivity::class.java)) }
        })

        column.addView(space(24))
        column.addView(text(getString(R.string.link_heading), 20f, Color.WHITE, bold = true))
        column.addView(text(getString(R.string.link_explainer), 16f, Color.LTGRAY))
        linkButton = Button(this).apply {
            text = getString(R.string.link_button)
            setOnClickListener { makeCode() }
        }
        column.addView(linkButton)

        codeBox = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            visibility = View.GONE
            setPadding(0, dp(16), 0, dp(8))
        }
        codeText = text("", 40f, Color.WHITE, bold = true).apply {
            typeface = Typeface.MONOSPACE
            setTextIsSelectable(true)
            letterSpacing = 0.1f
        }
        codeHint = text("", 15f, Color.LTGRAY)
        codeBox.addView(codeText)
        codeBox.addView(codeHint)
        column.addView(codeBox)

        column.addView(space(24))
        column.addView(text(getString(R.string.agents_heading), 20f, Color.WHITE, bold = true))
        agentsList = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        column.addView(agentsList)

        column.addView(space(24))
        column.addView(text(getString(R.string.server_heading), 20f, Color.WHITE, bold = true))
        column.addView(withRevealButton(text(server.url, 16f, Color.LTGRAY), getString(R.string.setup_url_label), hidden = true))
        column.addView(Button(this).apply {
            text = getString(R.string.server_change)
            setOnClickListener { startActivity(Intent(this@PhoneActivity, SetupActivity::class.java)) }
        })

        return ScrollView(this).apply {
            setBackgroundColor(Color.BLACK)
            keepClearOfSystemBars()
            addView(column)
        }
    }

    private fun text(value: String, size: Float, color: Int, bold: Boolean = false) = TextView(this).apply {
        text = value
        textSize = size
        setTextColor(color)
        if (bold) setTypeface(typeface, Typeface.BOLD)
        setPadding(0, dp(4), 0, dp(4))
    }

    private fun space(heightDp: Int) = View(this).apply {
        layoutParams = LinearLayout.LayoutParams(1, dp(heightDp))
    }

    private fun dp(v: Int) = (v * resources.displayMetrics.density).toInt()

    private companion object {
        /** How often to check whether the code on screen has been used. */
        const val CHECK_SECONDS = 3L
    }
}
