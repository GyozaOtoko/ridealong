package dev.ridealong

import android.annotation.SuppressLint
import android.app.Activity
import android.graphics.Color
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.view.WindowInsets
import android.view.WindowInsetsController
import android.view.WindowManager
import android.webkit.RenderProcessGoneDetail
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import android.widget.TextView
import org.json.JSONObject
import java.util.concurrent.Executors

/**
 * The car screen (Android Auto, parked only). Shows this phone's latest preview
 * from the bundled viewer page, which gets new previews pushed over Supabase
 * Realtime. HTML previews can run their own scripts, sealed off from the viewer.
 */
open class MainActivity : Activity() {
    /** The car screen hides the system bars; the phone version keeps them. */
    protected open val fullScreen = true

    private val io = Executors.newSingleThreadExecutor()
    private val main = Handler(Looper.getMainLooper())
    private lateinit var root: FrameLayout
    private lateinit var message: TextView
    private var webView: WebView? = null
    private var server: Server? = null

    /** The last preview froze or crashed the viewer, so show it without scripts. */
    private var still = false
    private var lastAnswer = 0L

    /** A preview's script can loop forever and block new previews. Notice, and restart the viewer. */
    private val watchdog = object : Runnable {
        override fun run() {
            val view = webView ?: return
            if (SystemClock.uptimeMillis() - lastAnswer > FROZEN_MS) {
                view.webViewRenderProcess?.terminate()   // continues in onRenderProcessGone
                return
            }
            view.evaluateJavascript("1") { lastAnswer = SystemClock.uptimeMillis() }
            main.postDelayed(this, CHECK_MS)
        }
    }

    private fun startWatchdog() {
        main.removeCallbacks(watchdog)
        lastAnswer = SystemClock.uptimeMillis()
        main.post(watchdog)
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        root = FrameLayout(this).apply {
            setBackgroundColor(Color.BLACK)
            keepClearOfSystemBars()
        }
        message = TextView(this).apply {
            setTextColor(Color.WHITE)
            textSize = 22f
            gravity = Gravity.CENTER
            setPadding(48, 48, 48, 48)
        }
        root.addView(message, FrameLayout.LayoutParams(-1, -1))
        setContentView(root)
        hideSystemBars()
        start()
    }

    private val retry = Runnable { start() }

    private fun start() {
        main.removeCallbacks(retry)
        message.visibility = View.VISIBLE
        val store = DeviceStore(this)
        val target = store.server()
        server = target
        if (target == null) {
            message.text = getString(R.string.finish_on_phone)
            main.postDelayed(retry, 3_000)
            return
        }
        message.text = getString(R.string.setting_up)
        io.execute {
            val result = runCatching { RidealongApi.ensureDevice(store, target) }
            main.post {
                if (server != target) return@post
                result.onSuccess { show(target, it) }.onFailure {
                    message.text = getString(R.string.cant_reach)
                    main.postDelayed(retry, 10_000)
                }
            }
        }
    }

    @SuppressLint("SetJavaScriptEnabled")
    private fun show(server: Server, device: Device) {
        webView?.let { root.removeView(it); it.destroy() }
        WebView.setWebContentsDebuggingEnabled(false)
        val view = WebView(this).apply {
            setBackgroundColor(Color.BLACK)
            settings.apply {
                javaScriptEnabled = true            // the viewer listens for new previews
                domStorageEnabled = false
                allowFileAccess = false
                allowContentAccess = false
                setGeolocationEnabled(false)
                mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
                safeBrowsingEnabled = true
                setSupportMultipleWindows(false)
                javaScriptCanOpenWindowsAutomatically = false
                mediaPlaybackRequiresUserGesture = true
                cacheMode = WebSettings.LOAD_NO_CACHE
            }
            webChromeClient = object : WebChromeClient() {}   // grants nothing
            webViewClient = object : WebViewClient() {
                // The viewer page never navigates; block any attempt.
                override fun shouldOverrideUrlLoading(v: WebView, r: WebResourceRequest) = true
                override fun onRenderProcessGone(v: WebView, d: RenderProcessGoneDetail): Boolean {
                    root.removeView(v); v.destroy(); webView = null
                    still = true
                    main.removeCallbacks(watchdog)
                    main.postDelayed(retry, 2_000)
                    return true
                }
            }
        }
        webView = view
        root.addView(view, 0, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
        message.visibility = View.GONE
        view.loadDataWithBaseURL(BASE_URL, viewerHtml(server, device), "text/html", "utf-8", null)
        startWatchdog()
    }

    private fun viewerHtml(server: Server, device: Device): String {
        val https = server.url
        val wss = https.replaceFirst("https://", "wss://")
        val config = JSONObject()
            .put("supabaseUrl", https)
            .put("supabaseKey", server.key)
            .put("deviceId", device.id)
            .put("deviceSecret", device.secret)
            .put("channelKey", device.channelKey)
            .put("still", still)
            .toString()
            .also { still = false }
            .replace("<", "\\u003c")                       // keeps "</script>" out of the page
        val html = assets.open("viewer.html").bufferedReader().use { it.readText() }
        val js = assets.open("viewer.js").bufferedReader().use { it.readText() }
        return html
            .replace("__SUPABASE_HTTPS__", https)
            .replace("__SUPABASE_WSS__", wss)
            .replace("/*RIDEALONG_CONFIG*/", "window.RIDEALONG = $config;")
            .replace("/*RIDEALONG_VIEWER*/", js.replace("</script", "<\\/script"))
    }

    private fun hideSystemBars() {
        if (!fullScreen) return
        window.insetsController?.let {
            it.hide(WindowInsets.Type.systemBars())
            it.systemBarsBehavior = WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
        }
    }

    override fun onResume() {
        super.onResume()
        webView?.let { it.onResume(); startWatchdog() }
        hideSystemBars()
        // The address was changed on the phone since this screen was opened.
        if (DeviceStore(this).server() != server) {
            webView?.let { root.removeView(it); it.destroy() }
            webView = null
            start()
        }
    }
    override fun onPause() { main.removeCallbacks(watchdog); webView?.onPause(); super.onPause() }
    override fun onDestroy() {
        main.removeCallbacksAndMessages(null)
        io.shutdownNow()
        webView?.destroy(); webView = null
        super.onDestroy()
    }

    private companion object {
        const val CHECK_MS = 3_000L
        const val FROZEN_MS = 12_000L

        // A name that can never resolve, so the viewer page has no real origin of its own.
        const val BASE_URL = "https://ridealong.invalid/"
    }
}
