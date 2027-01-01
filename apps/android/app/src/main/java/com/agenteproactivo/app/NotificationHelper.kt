package com.agenteproactivo.app

import android.Manifest
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import org.json.JSONObject
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicLong

object NotificationHelper {
    const val PREFS_NAME = "agente_proactivo_prefs"
    const val KEY_URL = "daemon_url"
    const val KEY_TOKEN = "remote_token"
    const val KEY_BUNDLED_SIG = "bundled_pairing_sig"
    const val KEY_LAST_NOTIF_ID = "last_notified_id"

    const val ALERTS_CHANNEL_ID = "agente_proactivo_alerts_v2"
    const val BG_CHANNEL_ID = "agente_proactivo_bg"
    const val FOREGROUND_SERVICE_NOTIF_ID = 42

    private val fallbackNotifSeq = AtomicInteger(1000)
    private val channelsCreated = AtomicBoolean(false)
    private val cachedLastNotifId = AtomicLong(Long.MIN_VALUE)
    @Volatile
    private var cachedPairing: Pair<String, String>? = null
    private val dedupLock = Any()

    fun ensureChannels(context: Context) {
        if (!channelsCreated.compareAndSet(false, true)) return
        val mgr = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager

        val alertsChannel = NotificationChannel(
            ALERTS_CHANNEL_ID,
            "Avisos y recordatorios",
            NotificationManager.IMPORTANCE_HIGH,
        ).apply {
            description = "Recordatorios programados, pendientes, agenda, correos y PRs"
            enableVibration(true)
        }
        mgr.createNotificationChannel(alertsChannel)

        val bgChannel = NotificationChannel(
            BG_CHANNEL_ID,
            "Conexión en segundo plano",
            NotificationManager.IMPORTANCE_MIN,
        ).apply {
            description = "Mantiene la conexión silenciosa con tu PC vía Tailscale"
            setShowBadge(false)
            setSound(null, null)
            enableVibration(false)
        }
        mgr.createNotificationChannel(bgChannel)
    }

    fun loadPairingConfig(context: Context): Pair<String, String> {
        cachedPairing?.let { return it }
        val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        val url = prefs.getString(KEY_URL, "").orEmpty().trim().trimEnd('/')
        val token = prefs.getString(KEY_TOKEN, "").orEmpty().trim()
        val pair = url to token
        cachedPairing = pair
        return pair
    }

    fun updateCachedPairingConfig(url: String, token: String) {
        cachedPairing = url.trim().trimEnd('/') to token.trim()
    }

    fun getLastNotifiedId(context: Context): Long {
        val cached = cachedLastNotifId.get()
        if (cached != Long.MIN_VALUE) return cached
        val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        val stored = prefs.getLong(KEY_LAST_NOTIF_ID, -1L)
        cachedLastNotifId.compareAndSet(Long.MIN_VALUE, stored)
        return cachedLastNotifId.get()
    }

    fun setLastNotifiedId(context: Context, id: Long) {
        synchronized(dedupLock) {
            val current = getLastNotifiedId(context)
            if (id > current) {
                cachedLastNotifId.set(id)
                val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
                prefs.edit().putLong(KEY_LAST_NOTIF_ID, id).apply()
            }
        }
    }

    private fun shouldDeliverAndMark(context: Context, notifId: Long): Boolean {
        if (notifId <= 0L) return true
        synchronized(dedupLock) {
            val current = getLastNotifiedId(context)
            if (notifId <= current) return false
            cachedLastNotifId.set(notifId)
            val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            prefs.edit().putLong(KEY_LAST_NOTIF_ID, notifId).apply()
            return true
        }
    }

    fun buildBackgroundStatusNotification(
        context: Context,
        statusText: String,
    ): Notification {
        ensureChannels(context)
        val openIntent = Intent(context, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
        }
        val pi = PendingIntent.getActivity(
            context,
            0,
            openIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )

        return NotificationCompat.Builder(context, BG_CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_launcher_foreground)
            .setContentTitle("Agente Proactivo")
            .setContentText(statusText)
            .setOngoing(true)
            .setSilent(true)
            .setPriority(NotificationCompat.PRIORITY_MIN)
            .setContentIntent(pi)
            .build()
    }

    fun showAlertNotification(
        context: Context,
        title: String,
        body: String,
        notifId: Long = -1L,
        interaction: JSONObject? = null,
    ) {
        ensureChannels(context)
        if (
            Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
            ContextCompat.checkSelfPermission(
                context,
                Manifest.permission.POST_NOTIFICATIONS,
            ) != PackageManager.PERMISSION_GRANTED
        ) {
            return
        }
        if (!shouldDeliverAndMark(context, notifId)) return

        val openIntent = Intent(context, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
        }
        val pi = PendingIntent.getActivity(
            context,
            if (notifId > 0L) (notifId % Int.MAX_VALUE).toInt() else fallbackNotifSeq.get(),
            openIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )

        val displayId = if (notifId > 0L) {
            10_000 + (notifId % 50_000).toInt()
        } else {
            fallbackNotifSeq.incrementAndGet()
        }

        val key = interaction?.optString("key").orEmpty()
        val interactive = notifId > 0L && key.isNotBlank()
        fun pending(verb: String): PendingIntent {
            val intent = Intent(context, NotificationActionActivity::class.java).apply {
                action = "com.agenteproactivo.app.NOTIFICATION.$key.$verb"
                putExtra("notificationId", notifId)
                putExtra("displayId", displayId)
                putExtra("key", key)
                putExtra("verb", verb)
            }
            return PendingIntent.getActivity(context, displayId, intent, PendingIntent.FLAG_IMMUTABLE)
        }

        val builder = NotificationCompat.Builder(context, ALERTS_CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_launcher_foreground)
            .setContentTitle(title)
            .setContentText(body)
            .setStyle(NotificationCompat.BigTextStyle().bigText(body))
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setDefaults(NotificationCompat.DEFAULT_ALL)
            .setAutoCancel(!interactive)
            .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
            .setContentIntent(if (interactive) pending("details") else pi)
        if (interactive) {
            val actions = interaction?.optJSONArray("actions")
            val buttons = (0 until (actions?.length() ?: 0))
                .mapNotNull { actions?.optString(it) }
                .filter { it in NotificationActionActivity.labels }
                .distinct().take(3).toMutableList()
            if (buttons.size < 3) buttons.add("details")
            for (verb in buttons) {
                val label = NotificationActionActivity.labels[verb] ?: "Detalles"
                builder.addAction(NotificationCompat.Action.Builder(0, label, pending(verb))
                    .setAuthenticationRequired(true).build())
            }
        }
        NotificationManagerCompat.from(context).notify(displayId, builder.build())
    }
}
