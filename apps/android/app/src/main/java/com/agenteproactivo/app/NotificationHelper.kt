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
import java.util.concurrent.atomic.AtomicInteger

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
    private val dedupLock = Any()

    fun ensureChannels(context: Context) {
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
        val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        val url = prefs.getString(KEY_URL, "").orEmpty().trim().trimEnd('/')
        val token = prefs.getString(KEY_TOKEN, "").orEmpty().trim()
        return url to token
    }

    fun getLastNotifiedId(context: Context): Long {
        val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        return prefs.getLong(KEY_LAST_NOTIF_ID, -1L)
    }

    fun setLastNotifiedId(context: Context, id: Long) {
        synchronized(dedupLock) {
            val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            val current = prefs.getLong(KEY_LAST_NOTIF_ID, -1L)
            if (id > current) {
                prefs.edit().putLong(KEY_LAST_NOTIF_ID, id).apply()
            }
        }
    }

    private fun shouldDeliverAndMark(context: Context, notifId: Long): Boolean {
        if (notifId <= 0L) return true
        synchronized(dedupLock) {
            val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            val current = prefs.getLong(KEY_LAST_NOTIF_ID, -1L)
            if (notifId <= current) return false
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
    ) {
        ensureChannels(context)
        if (!shouldDeliverAndMark(context, notifId)) return

        if (
            Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
            ContextCompat.checkSelfPermission(
                context,
                Manifest.permission.POST_NOTIFICATIONS,
            ) != PackageManager.PERMISSION_GRANTED
        ) {
            return
        }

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

        val notif = NotificationCompat.Builder(context, ALERTS_CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_launcher_foreground)
            .setContentTitle(title)
            .setContentText(body)
            .setStyle(NotificationCompat.BigTextStyle().bigText(body))
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setDefaults(NotificationCompat.DEFAULT_ALL)
            .setAutoCancel(true)
            .setContentIntent(pi)
            .build()

        NotificationManagerCompat.from(context).notify(displayId, notif)
    }
}
