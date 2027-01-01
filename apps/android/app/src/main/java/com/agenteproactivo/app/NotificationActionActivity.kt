package com.agenteproactivo.app

import android.os.Bundle
import android.view.ViewGroup.LayoutParams
import android.widget.Button
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import androidx.appcompat.app.AppCompatActivity
import androidx.core.app.NotificationManagerCompat
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import kotlin.concurrent.thread

/** Open the exact server-side decision, even if the main WebView has never been started. */
class NotificationActionActivity : AppCompatActivity() {
    companion object {
        val labels = mapOf(
            "approve" to "Aprobar",
            "reject" to "Rechazar",
            "done" to "Hecho",
            "snooze" to "Posponer 1 h",
            "add" to "Al Inbox",
            "ignore" to "Ignorar",
        )
    }

    private val notificationId by lazy { intent.getLongExtra("notificationId", -1L) }
    private val displayId by lazy { intent.getIntExtra("displayId", -1) }
    private val key by lazy { intent.getStringExtra("key").orEmpty() }
    private lateinit var content: LinearLayout
    private var pending = false

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        if (notificationId <= 0 || displayId < 0 || key.isBlank()) {
            finish()
            return
        }
        title = "Agente Proactivo"
        val padding = (20 * resources.displayMetrics.density).toInt()
        content = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(padding, padding, padding, padding)
        }
        setContentView(ScrollView(this).apply { addView(content) })
        window.setLayout((resources.displayMetrics.widthPixels * 0.9).toInt(), LayoutParams.WRAP_CONTENT)
        val verb = intent.getStringExtra("verb").orEmpty()
        // External decisions always show their full current payload before confirmation.
        if (savedInstanceState == null && (verb == "done" || verb == "snooze")) submit(verb)
        else showDetails(verb)
    }

    private fun message(text: String) {
        content.addView(TextView(this).apply {
            this.text = text
            textSize = 16f
            setTextIsSelectable(true)
            setPadding(0, 0, 0, 16)
        })
    }

    private fun button(label: String, click: () -> Unit) {
        content.addView(Button(this).apply {
            text = label
            isAllCaps = false
            setOnClickListener { click() }
        })
    }

    private fun openApp() {
        startActivity(android.content.Intent(this, MainActivity::class.java).apply {
            flags = android.content.Intent.FLAG_ACTIVITY_CLEAR_TOP or android.content.Intent.FLAG_ACTIVITY_SINGLE_TOP
        })
        finish()
    }

    private fun showDetails(selected: String) {
        request("details", null) { data ->
            title = data.optString("title", "Agente Proactivo").substringAfter(" · ")
            message(data.optString("detail"))
            val actions = data.getJSONArray("actions")
            val available = (0 until actions.length()).map { actions.getString(it) }.filter { it in labels }
            if (available.isEmpty()) {
                message("Este aviso ya no tiene acciones pendientes.")
                NotificationManagerCompat.from(this).cancel(displayId)
            }
            val choices = if (selected in available) listOf(selected) else available
            for (verb in choices) {
                val label = when (verb) {
                    "approve" -> "Confirmar aprobación"
                    "reject" -> "Confirmar rechazo"
                    else -> labels.getValue(verb)
                }
                button(label) { submit(verb) }
            }
            button("Abrir el agente") { openApp() }
            button("Cerrar") { finish() }
        }
    }

    private fun submit(verb: String) {
        if (verb !in labels) return
        request("action", verb) {
            NotificationManagerCompat.from(this).cancel(displayId)
            android.widget.Toast.makeText(this, when (verb) {
                "snooze" -> "Pospuesto una hora"
                "done" -> "Completado"
                "approve" -> "Aprobado"
                "reject" -> "Rechazado"
                "add" -> "Agregado al Inbox"
                else -> "Ignorado"
            }, android.widget.Toast.LENGTH_SHORT).show()
            finish()
        }
    }

    private fun request(path: String, verb: String?, onSuccess: (JSONObject) -> Unit) {
        if (pending) return
        pending = true
        content.removeAllViews()
        message(if (verb == null) "Consultando aviso…" else "Aplicando acción…")
        val (base, token) = NotificationHelper.loadPairingConfig(this)
        thread(name = "agente-notification-action") {
            val result = runCatching {
                require(base.isNotBlank() && token.isNotBlank()) { "Vinculá la app con tu PC." }
                val connection = URL("$base/api/notifications/$notificationId/$path")
                    .openConnection() as HttpURLConnection
                try {
                    connection.instanceFollowRedirects = false
                    connection.requestMethod = "POST"
                    connection.doOutput = true
                    connection.connectTimeout = 10_000
                    connection.readTimeout = 120_000
                    connection.setRequestProperty("Authorization", "Bearer $token")
                    connection.setRequestProperty("X-Agente-Surface", "android")
                    connection.setRequestProperty("Content-Type", "application/json")
                    val payload = JSONObject().put("key", key).put("action", verb).toString()
                    connection.outputStream.use { it.write(payload.toByteArray(Charsets.UTF_8)) }
                    val success = connection.responseCode in 200..299
                    val stream = if (success) connection.inputStream else connection.errorStream
                    val body = stream?.bufferedReader(Charsets.UTF_8)?.use { it.readText() }
                    val json = JSONObject(body ?: "{}")
                    if (!success) error(json.optString("error", "No se pudo consultar el aviso."))
                    json
                } finally {
                    connection.disconnect()
                }
            }
            runOnUiThread {
                if (isFinishing || isDestroyed) return@runOnUiThread
                pending = false
                content.removeAllViews()
                result.fold(onSuccess) { error ->
                    message(if (error is java.io.IOException)
                        "No pude verificar el resultado. Revisá la conexión y consultá el estado antes de volver a intentar."
                    else error.message ?: "No se pudo completar la acción.")
                    button("Consultar estado") { showDetails("details") }
                    button("Abrir el agente") { openApp() }
                    button("Cerrar") { finish() }
                }
            }
        }
    }
}
