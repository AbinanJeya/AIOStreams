package io.github.viren070.aiostreams.exoplayer.pc

import android.content.Context
import java.net.DatagramPacket
import java.net.DatagramSocket
import java.net.HttpURLConnection
import java.net.InetAddress
import java.net.NetworkInterface
import java.net.SocketTimeoutException
import java.net.URL
import java.util.concurrent.ConcurrentHashMap
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.doubleOrNull
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put

/**
 * Fork only. The computer on the home network that upscales for this TV, as the desktop app's
 * `tv_upscaling.rs` answers. Calls block, so none may come from the main thread but for [name].
 */
class PcLink(context: Context) {
    class Found(val name: String, val address: String)

    /** A stretch the computer has ready. */
    internal class Ready(val fromMs: Double, val toMs: Double)

    /** One of the upscalers it has, by the name it knows it by, and the frames it makes in a second by the video's size. */
    class Upscaler(val id: String, val label: String, private val speeds: Map<String, Double>) {
        internal fun tooSlow(video: Playing) = speeds["${video.width}x${video.height}"]?.let { it < video.frameRate } ?: false
    }

    internal class Playing(val width: Int, val height: Int, val frameRate: Double)

    internal class Report(val ready: List<Ready>, val building: Boolean, val failed: String?, val slow: Boolean)
    internal class Session(val url: String, val pieceMs: Double, val durationMs: Long)

    /** The computer said no, for the reason in the message. */
    internal class Refused(message: String) : Exception(message)

    /** The videos it was told of, and so may have ready before they play, by their keys. */
    internal val known: MutableSet<String> = ConcurrentHashMap.newKeySet()

    /** What plays on this TV now. */
    @Volatile
    internal var playing: Playing? = null

    private val saved = context.getSharedPreferences("pc-upscaling", Context.MODE_PRIVATE)

    val name: String? get() = saved.getString("name", null)
    private val base get() = saved.getString("address", null)?.let { "http://$it" }
    private val token get() = saved.getString("token", null)

    /** This TV can't play its picture beside the file's own, even for a moment. */
    internal var onePicture: Boolean
        get() = saved.getBoolean("one-picture", false)
        set(value) = saved.edit().putBoolean("one-picture", value).apply()

    /** The upscalers it said it has when last asked. */
    val upscalers: List<Upscaler>
        get() = saved.getString("upscalers", null)?.let { runCatching { upscalersIn(Json.parseToJsonElement(it)) }.getOrNull() }.orEmpty()

    /** What the computer uses for the picture it was last asked for, by its label. */
    @Volatile
    private var used: String? = null

    /** What the picture that plays is upscaled with. */
    val using: String? get() = used.takeIf { showing }

    /** Its picture is the one that shows. */
    @Volatile
    internal var showing = false

    /** The computer is known not to keep up with what plays now with it. */
    fun tooSlow(upscaler: Upscaler) = playing?.let(upscaler::tooSlow) ?: false

    /** Asks it for its upscalers again; quietly nothing where it is off. */
    fun refresh() {
        val base = base ?: return
        val answer = runCatching { call("GET", "$base/paired", token = token, timeoutMs = SOON_MS).second }.getOrNull()
        keepUpscalers(answer)
    }

    private fun keepUpscalers(answer: JsonObject?) {
        val list = answer?.get("upscalers") as? JsonArray ?: return
        saved.edit().putString("upscalers", list.toString()).apply()
    }

    private fun upscalersIn(list: JsonElement) = list.jsonArray.mapNotNull {
        val id = it.jsonObject.text("name") ?: return@mapNotNull null
        val speeds = (it.jsonObject["speeds"] as? JsonObject)?.mapNotNull { (size, fps) -> fps.jsonPrimitive.doubleOrNull?.let { size to it } }
        Upscaler(id, it.jsonObject.text("label") ?: id, speeds.orEmpty().toMap())
    }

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

    internal fun start(video: PcPicture.Video, positionMs: Long): Session {
        val base = base ?: throw Refused("no computer paired")
        val (status, answer) = call("POST", "$base/start", buildJsonObject {
            put("key", video.key)
            put("url", video.url)
            put("headers", JsonObject(video.headers.mapValues { JsonPrimitive(it.value) }))
            put("positionMs", positionMs)
            put("durationMs", video.durationMs)
            put("frameRate", video.frameRate)
            put("width", video.width)
            put("height", video.height)
            put("upscaler", video.upscaler)
        }, token, START_MS)
        keepUpscalers(answer)
        if (status == 403) throw Refused("pair this TV with the computer again")
        answer?.text("error")?.let { throw Refused(it) }
        return session(base, answer) ?: throw Refused("the computer answered $status")
    }

    /** A session for a video the computer has ready from there on already, or null; soon either way. */
    internal fun resume(key: String, positionMs: Long, upscaler: String): Session? {
        val base = base ?: return null
        val (_, answer) = call("POST", "$base/resume", buildJsonObject {
            put("key", key)
            put("positionMs", positionMs)
            put("upscaler", upscaler)
        }, token, SOON_MS)
        return session(base, answer)?.takeIf { it.durationMs > 0 }
    }

    /** A video that may be about to play, for the computer to make the start of. */
    fun early(key: String, url: String, headers: Map<String, String>, positionMs: Double, upscaler: String) {
        val base = base ?: return
        val (status, _) = call("POST", "$base/early", buildJsonObject {
            put("key", key)
            put("url", url)
            put("headers", JsonObject(headers.mapValues { JsonPrimitive(it.value) }))
            put("positionMs", positionMs)
            put("upscaler", upscaler)
        }, token, START_MS)
        if (status == 200) known.add(key)
    }

    /** What plays next, for the computer to make once it is done with this. */
    internal fun next(session: Session, key: String, url: String, headers: Map<String, String>) {
        call("POST", "${session.url}/next", buildJsonObject {
            put("key", key)
            put("url", url)
            put("headers", JsonObject(headers.mapValues { JsonPrimitive(it.value) }))
        })
    }

    private fun session(base: String, answer: JsonObject?): Session? {
        val id = answer?.text("session") ?: return null
        val piece = answer["pieceMs"]?.jsonPrimitive?.doubleOrNull ?: return null
        used = answer.text("upscaler")
        return Session("$base/s/$id", piece, answer["durationMs"]?.jsonPrimitive?.doubleOrNull?.toLong() ?: 0)
    }

    /** Null once the computer has let go of the session. */
    internal fun report(session: Session): Report? {
        val (status, answer) = call("GET", "${session.url}/state")
        if (status != 200 || answer == null) return null
        // A computer yet to update names only the stretch it works on.
        val stretches = (answer["ready"] as? JsonArray)?.map { it.jsonArray } ?: listOf(listOf(answer["fromMs"], answer["toMs"]))
        return Report(
            ready = stretches.mapNotNull { (from, to) ->
                Ready(from?.jsonPrimitive?.doubleOrNull ?: return@mapNotNull null, to?.jsonPrimitive?.doubleOrNull ?: return@mapNotNull null)
            },
            building = answer.text("building") == "true",
            failed = answer.text("failed"),
            slow = answer.text("slow") == "true",
        )
    }

    internal fun seek(session: Session, positionMs: Long) {
        call("POST", "${session.url}/seek", buildJsonObject { put("positionMs", positionMs) })
    }

    internal fun stop(session: Session) {
        call("POST", "${session.url}/stop", JsonObject(emptyMap()))
    }

    private fun call(method: String, url: String, body: JsonObject? = null, token: String? = null, timeoutMs: Int = TIMEOUT_MS): Pair<Int, JsonObject?> {
        val connection = URL(url).openConnection() as HttpURLConnection
        try {
            connection.requestMethod = method
            connection.connectTimeout = minOf(timeoutMs, TIMEOUT_MS)
            connection.readTimeout = timeoutMs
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

        /** Its hard drive may be asleep. */
        const val START_MS = 20_000
        const val SOON_MS = 1000
        const val ANSWER_MS = 700
        const val TRIES = 2
        val HELLO = "aiostreams-upscaling?".toByteArray()
    }
}
