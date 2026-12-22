package io.github.viren070.aiostreams.exoplayer.pc

import android.os.Handler
import androidx.annotation.OptIn
import androidx.media3.common.util.UnstableApi
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.PlayerMessage
import io.github.viren070.aiostreams.logs.AppLog
import java.util.concurrent.Executors
import kotlin.math.ceil
import kotlin.math.max

/**
 * Fork only. Has the computer upscale what plays and says when to show its picture: the original
 * plays until enough of it is ready ahead, and again after a skip, or when the computer falls behind
 * or goes away. On the main thread.
 */
@OptIn(UnstableApi::class)
internal class PcPicture(
    private val link: PcLink,
    private val player: ExoPlayer,
    private val main: Handler,
    /** Plays on from a position, with the computer's picture from a playlist or the file's own for null. */
    private val show: (playlist: String?, positionMs: Long) -> Unit,
) {
    class Video(
        val url: String,
        val headers: Map<String, String>,
        val durationMs: Long,
        val frameRate: Float,
        val width: Int,
        val height: Int,
    )

    private val calls = Executors.newSingleThreadExecutor { Thread(it, "pc-upscaling") }
    private var video: Video? = null
    private var session: PcLink.Session? = null
    private var ready: PcLink.Ready? = null
    private var planned: PlayerMessage? = null
    private var falls = 0
    private var asking = false
    private var askedForMs = 0L
    private var askedAt = 0L
    private var stalledAt = 0L

    /** Bumped for each file and session, so late answers for another are dropped. */
    private var round = 0

    /** The computer's picture is the one playing. */
    var showing = false
        private set

    /** For the statistics; null where this has nothing to do with what plays. */
    var status: String? = null
        private set

    private val tick = object : Runnable {
        override fun run() {
            if (video == null) return
            watchStall()
            ask()
            main.postDelayed(this, if (showing) SHOWING_TICK_MS else WAITING_TICK_MS)
        }
    }

    /** A video this suits plays. */
    fun begin(video: Video) {
        end()
        if (link.name == null) return
        this.video = video
        falls = 0
        connect(player.currentPosition)
        main.post(tick)
    }

    /** Lets go of the file, whose own picture is left to the caller. */
    fun end() {
        round++
        main.removeCallbacks(tick)
        cancelPlan()
        session?.let { old -> calls.execute { runCatching { link.stop(old) } } }
        session = null
        video = null
        ready = null
        showing = false
        asking = false
        stalledAt = 0
        status = null
    }

    fun release() {
        end()
        calls.shutdown()
    }

    /** True where the skip is taken care of here; false leaves it to the player. */
    fun seek(positionMs: Long): Boolean {
        val session = session ?: return false
        cancelPlan()
        val held = ready
        if (showing && held != null && positionMs >= held.fromMs && positionMs + MIN_LEAD_MS <= held.toMs) return false
        val was = showing
        restartAt(session, positionMs)
        if (!was) return false
        showing = false
        show(null, positionMs)
        return true
    }

    /** The player failed while showing the computer's picture; false where it wasn't. */
    fun failed(): Boolean {
        if (!showing) return false
        fallBack("the picture stopped coming")
        return true
    }

    /** Faster playback than the computer keeps up with goes by the original. */
    fun speedChanged() {
        val session = session ?: return
        if (tooFast()) {
            cancelPlan()
            if (showing) {
                showing = false
                show(null, player.currentPosition)
            }
        } else if (!showing) {
            restartAt(session, player.currentPosition)
        }
    }

    private fun tooFast() = player.playbackParameters.speed > MAX_SPEED

    private fun connect(positionMs: Long) {
        val video = video ?: return
        val asked = round
        status = "asking ${link.name}"
        askedForMs = positionMs + HEAD_START_MS
        askedAt = now()
        calls.execute {
            val answer = runCatching {
                link.start(video.url, video.headers, askedForMs, video.durationMs, video.frameRate, video.width, video.height)
            }
            main.post {
                if (asked != round) {
                    answer.getOrNull()?.let { late -> calls.execute { runCatching { link.stop(late) } } }
                    return@post
                }
                answer.onSuccess {
                    session = it
                    status = "starting"
                }.onFailure {
                    AppLog.w(TAG, "couldn't start", it)
                    giveUp(if (it is PcLink.Refused) it.message.orEmpty() else "${link.name} can't be reached")
                }
            }
        }
    }

    private fun restartAt(session: PcLink.Session, positionMs: Long) {
        ready = null
        askedForMs = positionMs + HEAD_START_MS
        askedAt = now()
        status = "starting"
        val to = askedForMs
        calls.execute { runCatching { link.seek(session, to) } }
    }

    private fun ask() {
        val session = session ?: return
        if (asking) return
        asking = true
        val asked = round
        val at = askedAt
        calls.execute {
            val answer = runCatching { link.report(session) }
            main.post {
                if (asked != round) return@post
                asking = false
                // From before the last skip.
                if (at != askedAt) return@post
                val report = answer.getOrNull()
                when {
                    report == null -> lost("${link.name} stopped answering")
                    report.failed != null -> lost(report.failed)
                    else -> {
                        ready = report.ready
                        if (!showing) plan(session, report)
                    }
                }
            }
        }
    }

    private fun plan(session: PcLink.Session, report: PcLink.Report) {
        if (planned != null || tooFast()) return
        val ready = report.ready
        if (ready == null) {
            status = if (report.building && now() - askedAt > BUILDING_AFTER_MS) "preparing for this picture size" else "starting"
            return
        }
        val position = player.currentPosition
        val end = video?.durationMs ?: return
        // Where a piece starts, so the player has no frames to decode before the first it shows.
        val next = ceil((position + NOTICE_MS) / session.pieceMs) * session.pieceMs
        val at = max(next, ready.fromMs)
        if (at + MIN_LEAD_MS <= ready.toMs || ready.toMs >= end) {
            if (at >= end - LAST_MS) return
            val asked = round
            planned = player.createMessage { _, _ ->
                planned = null
                if (asked != round || showing) return@createMessage
                showing = true
                stalledAt = 0
                status = "on, by ${link.name}"
                AppLog.i(TAG, "showing the computer's picture from ${at.toLong()} ms")
                show("${session.url}/list.m3u8", max(player.currentPosition, at.toLong()))
            }.setLooper(main.looper).setPosition(at.toLong()).send()
            return
        }
        // It started too late, as after building an engine, or playback went past what it makes.
        if (position > ready.toMs - MIN_LEAD_MS && now() - askedAt > RETRY_MS) restartAt(session, position)
    }

    /** Waiting for the computer's picture for a while plays the original on. */
    private fun watchStall() {
        val waiting = showing && player.playWhenReady && player.playbackState == ExoPlayer.STATE_BUFFERING
        if (!waiting) {
            stalledAt = 0
        } else if (stalledAt == 0L) {
            stalledAt = now()
        } else if (now() - stalledAt > STALL_MS) {
            fallBack("the picture came too slowly")
        }
    }

    private fun lost(why: String) {
        if (showing) fallBack(why) else giveUp(why)
    }

    private fun fallBack(why: String) {
        val position = player.currentPosition
        AppLog.w(TAG, "back to the original: $why")
        showing = false
        stalledAt = 0
        show(null, position)
        falls++
        val session = session
        if (falls >= MAX_FALLS || session == null) giveUp(why) else restartAt(session, position)
    }

    private fun giveUp(why: String) {
        end()
        status = "off, $why"
    }

    private fun cancelPlan() {
        planned?.cancel()
        planned = null
    }

    private fun now() = android.os.SystemClock.elapsedRealtime()

    private companion object {
        const val TAG = "pc"
        const val WAITING_TICK_MS = 500L
        const val SHOWING_TICK_MS = 1000L
        /** How far ahead of playback the computer starts, about what it takes to have some ready. */
        const val HEAD_START_MS = 8000L
        const val MIN_LEAD_MS = 4000L
        const val NOTICE_MS = 300L
        const val LAST_MS = 15_000L
        const val RETRY_MS = 8000L
        const val BUILDING_AFTER_MS = 10_000L
        const val STALL_MS = 2500L
        const val MAX_FALLS = 3
        const val MAX_SPEED = 1.25f
    }
}
