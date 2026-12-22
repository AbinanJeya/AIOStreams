package io.github.viren070.aiostreams.exoplayer.pc

import android.content.Context
import java.net.DatagramPacket
import java.net.DatagramSocket
import java.net.HttpURLConnection
import java.net.InetAddress
import java.net.NetworkInterface
import java.net.SocketTimeoutException
import java.net.URL
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.doubleOrNull
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put

/**
 * Fork only. The computer on the home network that upscales for this TV, as the desktop app's
 * `tv_upscaling.rs` answers. Calls block, so none may come from the main thread but for [name].
 */
class PcLink(context: Context) {
    class Found(val name: String, val address: String)

    /** What the computer has ready, null while it still starts or builds its AI engine. */
    internal class Ready(val fromMs: Double, val toMs: Double)
    internal class Report(val ready: Ready?, val building: Boolean, val failed: String?)
    internal class Session(val url: String, val pieceMs: Double)

    /** The computer said no, for the reason in the message. */
    internal class Refused(message: String) : Exception(message)

    private val saved = context.getSharedPreferences("pc-upscaling", Context.MODE_PRIVATE)

    val name: String? get() = saved.getString("name", null)
    private val base get() = saved.getString("address", null)?.let { "http://$it" }
    private val token get() = saved.getString("token", null)

    /** The computers that answer within a moment. */
    fun find(): List<Found> = DatagramSocket().use { socket ->
        socket.broadcast = true
        socket.soTimeout = ANSWER_MS
        val everyone = NetworkInterface.getNetworkInterfaces().toList()
            .filter { it.isUp && !it.isLoopback }
            .flatMap { it.interfaceAddresses }
            .mapNotNull { it.broadcast } + InetAddress.getByName("255.255.255.255")
        val found = linkedMapOf<String, Found>()
        repeat(TRIES) {
            for (address in everyone) {
                runCatching { socket.send(DatagramPacket(HELLO, HELLO.size, address, PORT)) }
            }
            while (true) {
                val packet = DatagramPacket(ByteArray(1024), 1024)
                try {
                    socket.receive(packet)
                } catch (_: SocketTimeoutException) {
                    break
                }
                val answer = runCatching { parse(String(packet.data, 0, packet.length)) }.getOrNull() ?: continue
                val address = "${packet.address.hostAddress}:${answer["port"]?.jsonPrimitive?.intOrNull ?: PORT}"
                found[address] = Found(answer.text("name") ?: address, address)
            }
        }
        found.values.toList()
    }

    /** False for a wrong or used code; throws where the computer can't be reached. */
    fun pair(address: String, code: String, tv: String): Boolean {
        val typed = address.trim().removePrefix("http://").trimEnd('/')
        val full = if (':' in typed) typed else "$typed:$PORT"
        val (status, answer) = call("POST", "http://$full/pair", buildJsonObject {
            put("code", code)
            put("name", tv)
        })
        val token = answer?.text("token")
        if (status != 200 || token == null) return false
        saved.edit().putString("address", full).putString("token", token)
            .putString("name", answer.text("name") ?: full).apply()
        return true
    }

    fun forget() = saved.edit().clear().apply()

    internal fun start(
        url: String,
        headers: Map<String, String>,
        positionMs: Long,
        durationMs: Long,
        frameRate: Float,
        width: Int,
        height: Int,
    ): Session {
        val base = base ?: throw Refused("no computer paired")
        val (status, answer) = call("POST", "$base/start", buildJsonObject {
            put("url", url)
            put("headers", JsonObject(headers.mapValues { kotlinx.serialization.json.JsonPrimitive(it.value) }))
            put("positionMs", positionMs)
            put("durationMs", durationMs)
            put("frameRate", frameRate)
            put("width", width)
            put("height", height)
        }, token)
        if (status == 403) throw Refused("pair this TV with the computer again")
        answer?.text("error")?.let { throw Refused(it) }
        val session = answer?.text("session")
        val piece = answer?.get("pieceMs")?.jsonPrimitive?.doubleOrNull
        if (session == null || piece == null) throw Refused("the computer answered $status")
        return Session("$base/s/$session", piece)
    }

    /** Null once the computer has let go of the session. */
    internal fun report(session: Session): Report? {
        val (status, answer) = call("GET", "${session.url}/state")
        if (status != 200 || answer == null) return null
        val from = answer["fromMs"]?.jsonPrimitive?.doubleOrNull
        val to = answer["toMs"]?.jsonPrimitive?.doubleOrNull
        return Report(
            ready = if (from != null && to != null) Ready(from, to) else null,
            building = answer.text("building") == "true",
            failed = answer.text("failed"),
        )
    }

    internal fun seek(session: Session, positionMs: Long) {
        call("POST", "${session.url}/seek", buildJsonObject { put("positionMs", positionMs) })
    }

    internal fun stop(session: Session) {
        call("POST", "${session.url}/stop", JsonObject(emptyMap()))
    }

    private fun call(method: String, url: String, body: JsonObject? = null, token: String? = null): Pair<Int, JsonObject?> {
        val connection = URL(url).openConnection() as HttpURLConnection
        try {
            connection.requestMethod = method
            connection.connectTimeout = TIMEOUT_MS
            connection.readTimeout = TIMEOUT_MS
            token?.let { connection.setRequestProperty("Authorization", "Bearer $it") }
            if (body != null) {
                connection.doOutput = true
                connection.outputStream.use { it.write(body.toString().toByteArray()) }
            }
            val status = connection.responseCode
            val text = if (status == 200) connection.inputStream.use { String(it.readBytes()) } else null
            return status to text?.let { runCatching { parse(it) }.getOrNull() }
        } finally {
            connection.disconnect()
        }
    }

    private fun parse(text: String) = Json.parseToJsonElement(text).jsonObject

    private fun JsonObject.text(key: String) = get(key)?.jsonPrimitive?.contentOrNull

    private companion object {
        const val PORT = 47610
        const val TIMEOUT_MS = 5000
        const val ANSWER_MS = 700
        const val TRIES = 2
        val HELLO = "aiostreams-upscaling?".toByteArray()
    }
}
