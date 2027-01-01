package com.agenteproactivo.app

import android.Manifest
import android.annotation.SuppressLint
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.text.InputType
import android.util.TypedValue
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.webkit.JavascriptInterface
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Button
import android.widget.EditText
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import android.widget.Toast
import androidx.activity.OnBackPressedCallback
import androidx.appcompat.app.AppCompatActivity
import androidx.core.app.ActivityCompat
import androidx.core.content.ContextCompat
import androidx.core.view.WindowCompat
import androidx.webkit.WebViewAssetLoader
import org.json.JSONObject

class MainActivity : AppCompatActivity() {

    companion object {
        private const val PREFS_NAME = NotificationHelper.PREFS_NAME
        private const val KEY_URL = NotificationHelper.KEY_URL
        private const val KEY_TOKEN = NotificationHelper.KEY_TOKEN
        private const val KEY_BUNDLED_SIG = NotificationHelper.KEY_BUNDLED_SIG
        private const val APP_ENTRY_URL =
            "http://appassets.androidplatform.net/assets/www/index.html"
    }

    private lateinit var rootContainer: FrameLayout
    private var webView: WebView? = null
    private var pairingView: View? = null
    @Volatile
    private var cachedPairingJson: String? = null

    override fun onResume() {
        super.onResume()
        webView?.let { wv ->
            wv.resumeTimers()
            wv.onResume()
        }
    }

    override fun onPause() {
        webView?.let { wv ->
            wv.onPause()
            wv.pauseTimers()
        }
        super.onPause()
    }

    override fun onDestroy() {
        webView?.let { wv ->
            rootContainer.removeView(wv)
            wv.removeJavascriptInterface("AgenteAndroid")
            wv.stopLoading()
            wv.destroy()
        }
        webView = null
        super.onDestroy()
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        NotificationHelper.ensureChannels(this)
        requestNotificationPermissionIfNeeded()

        rootContainer = FrameLayout(this).apply {
            layoutParams = ViewGroup.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT,
            )
            setBackgroundColor(Color.parseColor("#111113"))
            fitsSystemWindows = true
        }
        setContentView(rootContainer)
        applySystemBarTheme(isDark = true)

        onBackPressedDispatcher.addCallback(
            this,
            object : OnBackPressedCallback(true) {
                override fun handleOnBackPressed() {
                    val wv = webView
                    if (wv != null && wv.visibility == View.VISIBLE && wv.canGoBack()) {
                        wv.goBack()
                    } else {
                        isEnabled = false
                        onBackPressedDispatcher.onBackPressed()
                    }
                }
            },
        )

        syncBundledPairingIfNeeded()
        val pairedFromIntent = handlePairingIntent(intent)
        val saved = loadPairingConfig()
        if (pairedFromIntent || saved.first.isNotBlank()) {
            AgentNotificationService.start(this, reconnect = pairedFromIntent)
            showWebApp(reload = true)
        } else {
            showPairingScreen()
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        if (handlePairingIntent(intent)) {
            showWebApp(reload = true)
        }
    }

    private fun handlePairingIntent(intent: Intent?): Boolean {
        val data: Uri = intent?.data ?: return false
        if (data.scheme != "agenteproactivo" || data.host != "pair") return false

        val rawUrl = data.getQueryParameter("url")?.trim()?.trimEnd('/')
        val rawToken = data.getQueryParameter("token")?.trim().orEmpty()
        if (rawUrl.isNullOrBlank()) return false

        savePairingConfig(rawUrl, rawToken)
        Toast.makeText(this, "Conectado a $rawUrl", Toast.LENGTH_SHORT).show()
        return true
    }

    private fun loadBundledPairingConfig(): Pair<String, String>? {
        return try {
            val raw = assets.open("pairing.json").bufferedReader().use { it.readText() }
            val obj = JSONObject(raw)
            val url = obj.optString("url", "").trim().trimEnd('/')
            val token = obj.optString("token", "").trim()
            if (url.isNotBlank()) url to token else null
        } catch (_: Exception) {
            null
        }
    }

    private fun syncBundledPairingIfNeeded() {
        val bundled = loadBundledPairingConfig() ?: return
        val sig = "${bundled.first}|${bundled.second}"
        val prefs = getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        val currentUrl = prefs.getString(KEY_URL, "").orEmpty().trim()
        val lastBundledSig = prefs.getString(KEY_BUNDLED_SIG, "").orEmpty()
        if (currentUrl.isBlank() || lastBundledSig != sig) {
            prefs.edit()
                .putString(KEY_URL, bundled.first)
                .putString(KEY_TOKEN, bundled.second)
                .putString(KEY_BUNDLED_SIG, sig)
                .apply()
            NotificationHelper.updateCachedPairingConfig(bundled.first, bundled.second)
            cachedPairingJson = null
        }
    }

    private fun loadPairingConfig(): Pair<String, String> =
        NotificationHelper.loadPairingConfig(this)

    private fun savePairingConfig(url: String, token: String) {
        val cleanUrl = url.trim().trimEnd('/')
        val cleanToken = token.trim()
        getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            .edit()
            .putString(KEY_URL, cleanUrl)
            .putString(KEY_TOKEN, cleanToken)
            .apply()
        NotificationHelper.updateCachedPairingConfig(cleanUrl, cleanToken)
        cachedPairingJson = null
        AgentNotificationService.start(this, reconnect = true)
    }

    @SuppressLint("SetJavaScriptEnabled")
    private fun ensureWebView(): WebView {
        webView?.let { return it }

        val assetLoader = WebViewAssetLoader.Builder()
            .setHttpAllowed(true)
            .addPathHandler("/assets/", WebViewAssetLoader.AssetsPathHandler(this))
            .build()

        val wv = WebView(this).apply {
            layoutParams = FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT,
                FrameLayout.LayoutParams.MATCH_PARENT,
            )
            setBackgroundColor(Color.parseColor("#111113"))
            setLayerType(View.LAYER_TYPE_HARDWARE, null)
            overScrollMode = View.OVER_SCROLL_NEVER
            settings.apply {
                javaScriptEnabled = true
                domStorageEnabled = true
                mixedContentMode = WebSettings.MIXED_CONTENT_ALWAYS_ALLOW
                cacheMode = WebSettings.LOAD_DEFAULT
                mediaPlaybackRequiresUserGesture = false
                builtInZoomControls = false
                displayZoomControls = false
                setSupportZoom(false)
            }
            addJavascriptInterface(AndroidBridge(), "AgenteAndroid")
            webChromeClient = WebChromeClient()
            webViewClient = object : WebViewClient() {
                override fun shouldInterceptRequest(
                    view: WebView,
                    request: WebResourceRequest,
                ): WebResourceResponse? {
                    val resp = assetLoader.shouldInterceptRequest(request.url) ?: return null
                    val path = request.url.path.orEmpty()
                    if (path.startsWith("/assets/www/assets/")) {
                        val headers = HashMap(resp.responseHeaders ?: emptyMap())
                        headers["Cache-Control"] = "public, max-age=31536000, immutable"
                        resp.responseHeaders = headers
                    }
                    return resp
                }

                override fun shouldOverrideUrlLoading(
                    view: WebView,
                    request: WebResourceRequest,
                ): Boolean {
                    val uri = request.url
                    if (uri.scheme == "agenteproactivo" && uri.host == "pair") {
                        if (handlePairingIntent(Intent(Intent.ACTION_VIEW, uri))) {
                            showWebApp(reload = true)
                        }
                        return true
                    }
                    if (uri.host == "appassets.androidplatform.net") {
                        return false
                    }
                    // Open external GitHub/web links in system browser
                    try {
                        startActivity(Intent(Intent.ACTION_VIEW, uri))
                    } catch (_: Exception) {
                    }
                    return true
                }
            }
        }

        rootContainer.addView(wv)
        webView = wv
        return wv
    }

    private fun showWebApp(reload: Boolean) {
        pairingView?.visibility = View.GONE
        val wv = ensureWebView()
        wv.visibility = View.VISIBLE
        if (reload || wv.url.isNullOrBlank()) {
            wv.loadUrl(APP_ENTRY_URL)
        }
    }

    private fun showPairingScreen() {
        webView?.visibility = View.GONE
        pairingView?.let { rootContainer.removeView(it) }

        val (savedUrl, savedToken) = loadPairingConfig()

        val scroll = ScrollView(this).apply {
            layoutParams = FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT,
                FrameLayout.LayoutParams.MATCH_PARENT,
            )
            setBackgroundColor(Color.parseColor("#111113"))
            isFillViewport = true
        }

        val outer = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER
            setPadding(dp(20), dp(28), dp(20), dp(28))
        }

        val card = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(22), dp(26), dp(22), dp(26))
            background = GradientDrawable().apply {
                setColor(Color.parseColor("#1C1C21"))
                cornerRadius = dp(18).toFloat()
                setStroke(dp(1), Color.parseColor("#29FFFFFF"))
            }
            layoutParams = LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                LinearLayout.LayoutParams.WRAP_CONTENT,
            )
        }

        val title = TextView(this).apply {
            text = "Vincular Agente Proactivo"
            setTextColor(Color.parseColor("#F4F4F5"))
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 20f)
            typeface = Typeface.DEFAULT_BOLD
        }

        val subtitle = TextView(this).apply {
            text = "Escaneá el QR en Ajustes de tu PC y tocá «Abrir y vincular», o pegá los datos de conexión abajo."
            setTextColor(Color.parseColor("#B4B4C0"))
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 13.5f)
            setPadding(0, dp(6), 0, dp(18))
        }

        val urlInput = EditText(this).apply {
            hint = "http://100.x.x.x:3742"
            setText(savedUrl)
            setTextColor(Color.parseColor("#F4F4F5"))
            setHintTextColor(Color.parseColor("#7E7E8C"))
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 14f)
            typeface = Typeface.MONOSPACE
            inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_URI
            setPadding(dp(12), dp(11), dp(12), dp(11))
            background = inputBg()
        }

        val tokenInput = EditText(this).apply {
            hint = "Token Bearer (ap_ts_...)"
            setText(savedToken)
            setTextColor(Color.parseColor("#F4F4F5"))
            setHintTextColor(Color.parseColor("#7E7E8C"))
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 14f)
            typeface = Typeface.MONOSPACE
            inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_VISIBLE_PASSWORD
            setPadding(dp(12), dp(11), dp(12), dp(11))
            background = inputBg()
            layoutParams = LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                LinearLayout.LayoutParams.WRAP_CONTENT,
            ).apply {
                topMargin = dp(10)
            }
        }

        val pasteBtn = Button(this).apply {
            text = "Pegar enlace QR o JSON"
            isAllCaps = false
            setTextColor(Color.parseColor("#F4F4F5"))
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 13.5f)
            background = GradientDrawable().apply {
                setColor(Color.parseColor("#232329"))
                cornerRadius = dp(10).toFloat()
                setStroke(dp(1), Color.parseColor("#29FFFFFF"))
            }
            layoutParams = LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                LinearLayout.LayoutParams.WRAP_CONTENT,
            ).apply {
                topMargin = dp(14)
            }
            setOnClickListener {
                val cm = getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
                val clip = cm.primaryClip?.getItemAt(0)?.coerceToText(this@MainActivity)?.toString()?.trim()
                if (clip.isNullOrBlank()) {
                    Toast.makeText(this@MainActivity, "Portapapeles vacío", Toast.LENGTH_SHORT).show()
                    return@setOnClickListener
                }
                val parsed = parsePairingString(clip)
                if (parsed == null) {
                    Toast.makeText(
                        this@MainActivity,
                        "No se reconoció el formato de enlace o JSON",
                        Toast.LENGTH_SHORT,
                    ).show()
                    return@setOnClickListener
                }
                urlInput.setText(parsed.first)
                tokenInput.setText(parsed.second)
                Toast.makeText(this@MainActivity, "Datos cargados ✓", Toast.LENGTH_SHORT).show()
            }
        }

        val connectBtn = Button(this).apply {
            text = "Conectar"
            isAllCaps = false
            setTextColor(Color.parseColor("#111113"))
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 14f)
            background = GradientDrawable().apply {
                setColor(Color.parseColor("#F4F4F5"))
                cornerRadius = dp(10).toFloat()
            }
            layoutParams = LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                LinearLayout.LayoutParams.WRAP_CONTENT,
            ).apply {
                topMargin = dp(10)
            }
            setOnClickListener {
                val url = urlInput.text.toString().trim().trimEnd('/')
                val token = tokenInput.text.toString().trim()
                if (!url.startsWith("http://") && !url.startsWith("https://")) {
                    Toast.makeText(
                        this@MainActivity,
                        "Ingresa una URL válida (ej. http://100.x.x.x:3742)",
                        Toast.LENGTH_SHORT,
                    ).show()
                    return@setOnClickListener
                }
                savePairingConfig(url, token)
                showWebApp(reload = true)
            }
        }

        card.addView(title)
        card.addView(subtitle)
        card.addView(urlInput)
        card.addView(tokenInput)
        card.addView(pasteBtn)
        card.addView(connectBtn)

        if (savedUrl.isNotBlank()) {
            val cancelBtn = Button(this).apply {
                text = "Volver"
                isAllCaps = false
                setTextColor(Color.parseColor("#52525B"))
                setTextSize(TypedValue.COMPLEX_UNIT_SP, 13.5f)
                background = null
                layoutParams = LinearLayout.LayoutParams(
                    LinearLayout.LayoutParams.MATCH_PARENT,
                    LinearLayout.LayoutParams.WRAP_CONTENT,
                ).apply {
                    topMargin = dp(6)
                }
                setOnClickListener {
                    showWebApp(reload = false)
                }
            }
            card.addView(cancelBtn)
        }

        outer.addView(card)
        scroll.addView(outer)
        rootContainer.addView(scroll)
        pairingView = scroll
    }

    private fun parsePairingString(raw: String): Pair<String, String>? {
        val text = raw.trim()
        // 1. JSON payload {"url":"...","token":"..."}
        if (text.startsWith("{")) {
            return try {
                val obj = JSONObject(text)
                val url = obj.optString("url", "").trim().trimEnd('/')
                val token = obj.optString("token", "").trim()
                if (url.isNotBlank()) url to token else null
            } catch (_: Exception) {
                null
            }
        }
        // 2. Deep link agenteproactivo://pair?url=...&token=...
        // 3. Mobile install URL http://100.x.x.x:3742/mobile?token=...
        return try {
            val uri = Uri.parse(text)
            if (uri.scheme == "agenteproactivo" && uri.host == "pair") {
                val u = uri.getQueryParameter("url")?.trim()?.trimEnd('/')
                val t = uri.getQueryParameter("token")?.trim().orEmpty()
                if (!u.isNullOrBlank()) u to t else null
            } else if ((uri.scheme == "http" || uri.scheme == "https") && !uri.host.isNullOrBlank()) {
                val portPart = if (uri.port > 0) ":${uri.port}" else ""
                val base = "${uri.scheme}://${uri.host}$portPart"
                val t = uri.getQueryParameter("token")?.trim().orEmpty()
                base to t
            } else {
                null
            }
        } catch (_: Exception) {
            null
        }
    }

    private fun inputBg(): GradientDrawable =
        GradientDrawable().apply {
            setColor(Color.parseColor("#16161A"))
            cornerRadius = dp(10).toFloat()
            setStroke(dp(1), Color.parseColor("#29FFFFFF"))
        }

    private fun applySystemBarTheme(isDark: Boolean) {
        val bg = if (isDark) Color.parseColor("#111113") else Color.WHITE
        window.statusBarColor = bg
        window.navigationBarColor = bg
        val insets = WindowCompat.getInsetsController(window, window.decorView)
        insets.isAppearanceLightStatusBars = !isDark
        insets.isAppearanceLightNavigationBars = !isDark
        rootContainer.setBackgroundColor(bg)
        webView?.setBackgroundColor(bg)
    }

    private fun dp(value: Int): Int =
        TypedValue.applyDimension(
            TypedValue.COMPLEX_UNIT_DIP,
            value.toFloat(),
            resources.displayMetrics,
        ).toInt()

    private fun requestNotificationPermissionIfNeeded() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            if (
                ContextCompat.checkSelfPermission(
                    this,
                    Manifest.permission.POST_NOTIFICATIONS,
                ) != PackageManager.PERMISSION_GRANTED
            ) {
                ActivityCompat.requestPermissions(
                    this,
                    arrayOf(Manifest.permission.POST_NOTIFICATIONS),
                    1001,
                )
            }
        }
    }

    private inner class AndroidBridge {
        @JavascriptInterface
        fun getPlatform(): String = "android"

        @JavascriptInterface
        fun getPairingConfig(): String {
            cachedPairingJson?.let { return it }
            val (url, token) = loadPairingConfig()
            val serialized = JSONObject().apply {
                put("url", url)
                put("token", token)
            }.toString()
            cachedPairingJson = serialized
            return serialized
        }

        @JavascriptInterface
        fun savePairingConfig(url: String, token: String) {
            this@MainActivity.savePairingConfig(url, token)
        }

        @JavascriptInterface
        fun openPairingScreen() {
            runOnUiThread {
                showPairingScreen()
            }
        }

        @JavascriptInterface
        fun notify(title: String, body: String) {
            NotificationHelper.showAlertNotification(this@MainActivity, title, body, -1L)
        }

        @JavascriptInterface
        fun notifyWithId(title: String, body: String, id: Long) {
            NotificationHelper.showAlertNotification(this@MainActivity, title, body, id)
        }

        @JavascriptInterface
        fun notifyInteractive(title: String, body: String, id: Long, interaction: String) {
            val meta = runCatching { JSONObject(interaction) }.getOrNull()
            NotificationHelper.showAlertNotification(this@MainActivity, title, body, id, meta)
        }

        @JavascriptInterface
        fun setTheme(isDark: Boolean) {
            runOnUiThread {
                applySystemBarTheme(isDark)
            }
        }
    }
}
