package io.github.viren070.aiostreams

import android.content.Context
import io.github.viren070.aiostreams.exoplayer.pc.PcLink
import io.github.viren070.aiostreams.logs.AppLog
import java.util.concurrent.Executors
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.addJsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.doubleOrNull
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonArray

/** Fork only. The page's side of pairing this TV with a computer that upscales for it. */
class PcUpscaling(
    context: Context,
    private val tvName: () -> String,
    private val upNext: (key: String, url: String, headers: Map<String, String>) -> Unit,
    private val send: (JsonObject) -> Unit,
) {
    val link = PcLink(context)
    private val work = Executors.newSingleThreadExecutor { Thread(it, "pc-pairing") }
    private var found = emptyList<PcLink.Found>()

    fun handle(type: String, message: JsonObject): Boolean {
        if (type != "pc-upscaling") return false
        fun text(key: String) = message[key]?.jsonPrimitive?.contentOrNull.orEmpty()
        val action = text("action")
        if (action == "next") {
            val headers = (message["headers"] as? JsonObject)?.mapValues { it.value.jsonPrimitive.contentOrNull.orEmpty() }.orEmpty()
            if (text("key").isNotEmpty() && text("url").startsWith("http")) upNext(text("key"), text("url"), headers)
            return true
        }
        if (action == "early") {
            val headers = (message["headers"] as? JsonObject)?.mapValues { it.value.jsonPrimitive.contentOrNull.orEmpty() }.orEmpty()
            val position = message["positionMs"]?.jsonPrimitive?.doubleOrNull ?: 0.0
            if (text("key").isEmpty() || !text("url").startsWith("http")) return true
            work.execute {
                runCatching { link.early(text("key"), text("url"), headers, position, text("upscaler")) }
                    .onFailure { AppLog.w("pc", "couldn't start early", it) }
            }
            return true
        }
        work.execute {
            var error: String? = null
            when (action) {
                "find" -> {
                    answer(null, busy = true)
                    found = runCatching { link.find() }
                        .onFailure { AppLog.w("pc", "couldn't look for computers", it) }
                        .getOrDefault(emptyList())
                    if (found.isEmpty()) error = "none"
                }
                "pair" -> {
                    answer(null, busy = true)
                    error = runCatching { link.pair(text("address"), text("code"), tvName()) }.fold(
                        { right -> if (right) null else "code" },
                        {
                            AppLog.w("pc", "couldn't pair", it)
                            "unreachable"
                        },
                    )
                }
                "forget" -> link.forget()
            }
            answer(error, busy = false)
            if (action != "status" && action != "pair" || link.name == null) return@execute
            link.refresh()
            answer(error, busy = false)
        }
        return true
    }

    private fun answer(error: String?, busy: Boolean) = send(buildJsonObject {
        put("type", "pc-upscaling")
        put("name", link.name)
        put("busy", busy)
        put("error", error)
        put("using", link.using)
        putJsonArray("upscalers") {
            for (upscaler in link.upscalers) addJsonObject {
                put("id", upscaler.id)
                put("label", upscaler.label)
                put("tooSlow", link.tooSlow(upscaler))
            }
        }
        putJsonArray("found") {
            for (pc in found) addJsonObject {
                put("name", pc.name)
                put("address", pc.address)
            }
        }
    })
}
