package com.agenteproactivo.app

import android.app.NotificationManager
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.os.Build
import android.os.IBinder
import androidx.core.content.ContextCompat
import org.json.JSONObject
import java.io.BufferedReader
import java.io.InputStreamReader
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicReference

/**
 * Lightweight background foreground service that keeps an SSE stream open to the
 * Windows daemon over Tailscale (`/api/notifications/stream?since=<id>`), delivering
 * scheduled task, reminder, calendar, Gmail, and PR notifications even when the app UI is closed.
 *
 * Battery-optimized:
 * - Pauses reconnect polling while offline and wakes immediately via ConnectivityManager.NetworkCallback
 * - Uses 45s daemon heartbeat / 105s readTimeout to minimize radio wakeups
 * - Deduplicates foreground notification status updates to avoid redundant Binder IPC
 */
class AgentNotificationService : Service() {

    companion object {
        const val ACTION_START = "com.agenteproactivo.app.ACTION_START_NOTIF_SERVICE"
        const val ACTION_RECONNECT = "com.agenteproactivo.app.ACTION_RECONNECT_NOTIF_SERVICE"

        fun start(context: Context, reconnect: Boolean = false) {
            val (url, _) = NotificationHelper.loadPairingConfig(context)
            if (url.isBlank()) return
            val intent = Intent(context, AgentNotificationService::class.java).apply {
                action = if (reconnect) ACTION_RECONNECT else ACTION_START
            }
            try {
                ContextCompat.startForegroundService(context, intent)
            } catch (_: Exception) {
                // Ignore background-start restrictions on locked OEM devices; MainActivity retries on open
            }
        }
    }

    private val running = AtomicBoolean(false)
    private val activeConn = AtomicReference<HttpURLConnection?>(null)
    private val wakeLockMonitor = Object()
    @Volatile
    private var lastStatusText: String? = null
    private var workerThread: Thread? = null
    private var networkCallback: ConnectivityManager.NetworkCallback? = null

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        NotificationHelper.ensureChannels(this)
        registerNetworkCallback()
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        startForegroundCompat(lastStatusText ?: "Conectando con tu PC…")

        val (url, _) = NotificationHelper.loadPairingConfig(this)
        if (url.isBlank()) {
            stopSelf()
            return START_NOT_STICKY
        }

        if (intent?.action == ACTION_RECONNECT) {
            disconnectCurrent()
            wakeWorker()
        }

        ensureWorkerStarted()
        return START_STICKY
    }

    override fun onDestroy() {
        running.set(false)
        unregisterNetworkCallback()
        disconnectCurrent()
        wakeWorker()
        workerThread?.interrupt()
        workerThread = null
        super.onDestroy()
    }

    private fun registerNetworkCallback() {
        try {
            val cm = getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager ?: return
            val cb = object : ConnectivityManager.NetworkCallback() {
                override fun onAvailable(network: Network) {
                    wakeWorker()
                }
            }
            cm.registerDefaultNetworkCallback(cb)
            networkCallback = cb
        } catch (_: Exception) {
            // Best-effort; falls back to timed backoff
        }
    }

    private fun unregisterNetworkCallback() {
        val cb = networkCallback ?: return
        networkCallback = null
        try {
            val cm = getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager
            cm?.unregisterNetworkCallback(cb)
        } catch (_: Exception) {
        }
    }

    private fun hasActiveNetwork(): Boolean {
        return try {
            val cm = getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager ?: return true
            val net = cm.activeNetwork ?: return false
            val caps = cm.getNetworkCapabilities(net) ?: return false
            caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET) ||
                caps.hasTransport(NetworkCapabilities.TRANSPORT_VPN)
        } catch (_: Exception) {
            true
        }
    }

    private fun wakeWorker() {
        synchronized(wakeLockMonitor) {
            wakeLockMonitor.notifyAll()
        }
    }

    private fun startForegroundCompat(statusText: String) {
        lastStatusText = statusText
        val notif = NotificationHelper.buildBackgroundStatusNotification(this, statusText)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            startForeground(
                NotificationHelper.FOREGROUND_SERVICE_NOTIF_ID,
                notif,
                ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC,
            )
        } else {
            startForeground(NotificationHelper.FOREGROUND_SERVICE_NOTIF_ID, notif)
        }
    }

    private fun updateStatus(statusText: String) {
        if (statusText == lastStatusText) return
        lastStatusText = statusText
        try {
            val mgr = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
            mgr.notify(
                NotificationHelper.FOREGROUND_SERVICE_NOTIF_ID,
                NotificationHelper.buildBackgroundStatusNotification(this, statusText),
            )
        } catch (_: Exception) {
        }
    }

    private fun disconnectCurrent() {
        val conn = activeConn.getAndSet(null)
        try {
            conn?.disconnect()
        } catch (_: Exception) {
        }
    }

    private fun ensureWorkerStarted() {
        if (running.compareAndSet(false, true)) {
            workerThread = Thread({ runLoop() }, "agente-sse-notif").apply {
                isDaemon = true
                start()
            }
        }
    }

    private fun runLoop() {
        var backoffMs = 3_000L

        while (running.get() && !Thread.currentThread().isInterrupted) {
            val (baseUrl, token) = NotificationHelper.loadPairingConfig(this)
            if (baseUrl.isBlank()) {
                break
            }

            if (!hasActiveNetwork()) {
                updateStatus("Sin red · esperando conexión…")
                waitQuiet(60_000L)
                backoffMs = 3_000L
                continue
            }

            try {
                // On first launch, seed lastNotifiedId to daemon's current latestId
                // so installing the app does not replay old historical notifications.
                if (NotificationHelper.getLastNotifiedId(this) < 0L) {
                    seedInitialCursor(baseUrl, token)
                }

                val since = maxOf(0L, NotificationHelper.getLastNotifiedId(this))
                val streamUrl = "$baseUrl/api/notifications/stream?since=$since"
                val conn = (URL(streamUrl).openConnection() as HttpURLConnection).apply {
                    requestMethod = "GET"
                    connectTimeout = 10_000
                    readTimeout = 105_000
                    setRequestProperty("Accept", "text/event-stream")
                    setRequestProperty("X-Agente-Surface", "android")
                    if (token.isNotBlank()) {
                        setRequestProperty("Authorization", "Bearer $token")
                    }
                }
                activeConn.set(conn)

                val code = conn.responseCode
                if (code != 200) {
                    conn.disconnect()
                    activeConn.set(null)
                    updateStatus(
                        if (code == 401 || code == 403) "Token inválido · re-vinculá la app"
                        else "Esperando PC (HTTP $code)…",
                    )
                    waitQuiet(backoffMs)
                    backoffMs = minOf(60_000L, backoffMs * 2)
                    continue
                }

                backoffMs = 3_000L
                updateStatus("Escuchando avisos de tu PC")

                BufferedReader(InputStreamReader(conn.inputStream, Charsets.UTF_8), 4096).use { reader ->
                    var currentEvent = ""
                    val dataBuilder = StringBuilder(256)

                    while (running.get() && !Thread.currentThread().isInterrupted) {
                        val line = reader.readLine() ?: break
                        when {
                            line.startsWith(":") -> {
                                // SSE keepalive comment
                            }
                            line.startsWith("event:") -> {
                                currentEvent = line.substring(6).trim()
                            }
                            line.startsWith("data:") -> {
                                if (dataBuilder.isNotEmpty()) dataBuilder.append('\n')
                                dataBuilder.append(line.substring(5).trim())
                            }
                            line.isEmpty() -> {
                                if (dataBuilder.isNotEmpty()) {
                                    handleSseMessage(currentEvent, dataBuilder.toString())
                                    dataBuilder.setLength(0)
                                }
                                currentEvent = ""
                            }
                        }
                    }
                }
            } catch (_: Exception) {
                updateStatus("Reconectando con tu PC…")
            } finally {
                disconnectCurrent()
            }

            if (running.get()) {
                waitQuiet(backoffMs)
                backoffMs = minOf(60_000L, backoffMs * 2)
            }
        }
    }

    private fun seedInitialCursor(baseUrl: String, token: String) {
        var conn: HttpURLConnection? = null
        try {
            conn = (URL("$baseUrl/api/notifications?since=0&limit=1").openConnection() as HttpURLConnection).apply {
                requestMethod = "GET"
                connectTimeout = 8_000
                readTimeout = 8_000
                setRequestProperty("X-Agente-Surface", "android")
                if (token.isNotBlank()) {
                    setRequestProperty("Authorization", "Bearer $token")
                }
            }
            if (conn.responseCode == 200) {
                val body = conn.inputStream.bufferedReader().use { it.readText() }
                val latestId = JSONObject(body).optLong("latestId", 0L)
                NotificationHelper.setLastNotifiedId(this, latestId)
            }
        } catch (_: Exception) {
        } finally {
            conn?.disconnect()
        }
    }

    private fun handleSseMessage(eventName: String, rawJson: String) {
        try {
            val obj = JSONObject(rawJson)
            if (eventName == "ready") {
                if (NotificationHelper.getLastNotifiedId(this) < 0L) {
                    val latest = obj.optLong("latestId", 0L)
                    NotificationHelper.setLastNotifiedId(this, latest)
                }
                return
            }
            val title = obj.optString("title", "").trim()
            val body = obj.optString("body", "").trim()
            val id = obj.optLong("id", -1L)
            if (title.isNotEmpty() || body.isNotEmpty()) {
                NotificationHelper.showAlertNotification(
                    this,
                    title.ifEmpty { "Agente Proactivo" },
                    body,
                    id,
                    obj.optJSONObject("interaction"),
                )
            }
        } catch (_: Exception) {
        }
    }

    private fun waitQuiet(ms: Long) {
        synchronized(wakeLockMonitor) {
            try {
                wakeLockMonitor.wait(ms)
            } catch (_: InterruptedException) {
                Thread.currentThread().interrupt()
            }
        }
    }
}
