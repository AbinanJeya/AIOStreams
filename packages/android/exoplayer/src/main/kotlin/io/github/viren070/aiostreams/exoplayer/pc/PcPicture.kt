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
        val key: String?,
        val url: String,
        val headers: Map<String, String>,
        val durationMs: Long,
        val frameRate: Float,
        val width: Int,
        val height: Int,
    )

    private class Next(val key: String, val url: String, val headers: Map<String, String>)

    private val calls = Executors.newSingleThreadExecutor { Thread(it, "pc-upscaling") }
    private var video: Video? = null
    private var session: PcLink.Session? = null
    private var ready = emptyList<PcLink.Ready>()
    private var next: Next? = null

    /** What the computer was told of, and so may have ready before it plays. */
    private val known = mutableSetOf<String>()
    private var planned: PlayerMessage? = null
    private var falls = 0
    private var asking = false

    /** Questions in a row that went unanswered: a computer waking its hard drive takes a while. */
    private var misses = 0
    private var askedForMs = 0L
    private var askedAt = 0L
    private var stalledAt = 0L

    /** How long the computer last took from a skip until its picture could show. */
    private var headStartMs = HEAD_START_MS
    private var measured = false

    /** Tells the computer of a skip once no other follows. */
    private val settle = Runnable {
        val session = session ?: return@Runnable
        askedAt = now()
        val to = askedForMs
        calls.execute { runCatching { link.seek(session, to) } }
    }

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
        video.key?.let(known::add)
        falls = 0
        connect(player.currentPosition)
        main.post(tick)
    }

    /**
     * Opens a file with the computer's picture at once where that is ready already, else calls
     * [otherwise]. False where there is no point in asking.
     */
    fun resume(key: String?, url: String, headers: Map<String, String>, positionMs: Long, otherwise: () -> Unit): Boolean {
        if (key == null || key !in known || link.name == null || tooFast()) return false
        end()
        val asked = round
        calls.execute {
            val found = runCatching { link.resume(key, positionMs) }.getOrNull()
            main.post {
                if (asked != round) {
                    found?.let { late -> calls.execute { runCatching { link.stop(late) } } }
                    return@post
                }
                if (found == null) return@post otherwise()
                video = Video(key, url, headers, found.durationMs, 0f, 0, 0)
                session = found
                falls = 0
                showAt(found, positionMs)
                main.post(tick)
            }
        }
        return true
    }

    /** What plays after this, for the computer to have ready. */
    fun next(key: String, url: String, headers: Map<String, String>) {
        known.add(key)
        next = Next(key, url, headers)
        tellNext()
    }

    private fun tellNext() {
        val session = session ?: return
        val next = next?.takeIf { it.key != video?.key } ?: return
        this.next = null
        calls.execute { runCatching { link.next(session, next.key, next.url, next.headers) } }
    }

    private fun showAt(session: PcLink.Session, positionMs: Long) {
        cancelPlan()
        showing = true
        stalledAt = 0
        status = "on, by ${link.name}"
        AppLog.i(TAG, "showing the computer's picture from $positionMs ms")
        show("${session.url}/list.m3u8", positionMs)
    }

    /** Lets go of the file, whose own picture is left to the caller. */
    fun end() {
        round++
        main.removeCallbacks(tick)
        main.removeCallbacks(settle)
        cancelPlan()
        session?.let { old -> calls.execute { runCatching { link.stop(old) } } }
        session = null
        video = null
        ready = emptyList()
        next = null
        showing = false
        asking = false
        misses = 0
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
        if (!tooFast() && ready.any { playsFrom(it, positionMs.toDouble()) }) {
            if (showing) return false
            // The computer goes on from there too.
            askedForMs = positionMs
            main.removeCallbacks(settle)
            settle.run()
            showAt(session, positionMs)
            return true
        }
        val was = showing
        restartAt(positionMs, SETTLE_MS)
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
        session ?: return
        if (tooFast()) {
            cancelPlan()
            if (showing) {
                showing = false
                show(null, player.currentPosition)
            }
        } else if (!showing) {
            restartAt(player.currentPosition)
        }
    }

    private fun playsFrom(ready: PcLink.Ready, positionMs: Double): Boolean {
        val end = video?.durationMs ?: return false
        return positionMs >= ready.fromMs && (positionMs + MIN_LEAD_MS <= ready.toMs || ready.toMs >= end)
    }

    private fun tooFast() = player.playbackParameters.speed > MAX_SPEED

    private fun connect(positionMs: Long) {
        val video = video ?: return
        val asked = round
        status = "asking ${link.name}"
        askedForMs = positionMs + headStartMs
        askedAt = now()
        measured = false
        calls.execute {
            val answer = runCatching {
                link.start(video.key, video.url, video.headers, askedForMs, video.durationMs, video.frameRate, video.width, video.height)
            }
            main.post {
                if (asked != round) {
                    answer.getOrNull()?.let { late -> calls.execute { runCatching { link.stop(late) } } }
                    return@post
                }
                answer.onSuccess {
                    session = it
                    status = "starting"
                    tellNext()
                }.onFailure {
                    AppLog.w(TAG, "couldn't start", it)
                    giveUp(if (it is PcLink.Refused) it.message.orEmpty() else "${link.name} can't be reached")
                }
            }
        }
    }

    private fun restartAt(positionMs: Long, afterMs: Long = 0) {
        // Too little costs nothing, as the computer is faster than playback; too much is waited for.
        askedForMs = positionMs + minOf(headStartMs, SKIP_START_MS) + afterMs
        askedAt = now()
        measured = false
        status = "starting"
        main.removeCallbacks(settle)
        main.postDelayed(settle, afterMs)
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
                misses = if (answer.isFailure) misses + 1 else 0
                if (misses in 1..<MAX_MISSES) return@post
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
        val position = player.currentPosition
        val end = video?.durationMs ?: return
        // Where a piece starts, so the player has no frames to decode before the first it shows.
        val next = ceil((position + NOTICE_MS) / session.pieceMs) * session.pieceMs
        val at = report.ready.map { max(next, it.fromMs) }.zip(report.ready)
            .filter { (at, ready) -> playsFrom(ready, at) }.minOfOrNull { it.first }
        if (at != null && at <= position + SOON_MS) {
            if (at >= end - LAST_MS) return
            if (!measured) {
                measured = true
                headStartMs = (now() - askedAt + SPARE_MS).coerceIn(LEAST_START_MS, MOST_START_MS)
            }
            val asked = round
            planned = player.createMessage { _, _ ->
                planned = null
                if (asked != round || showing) return@createMessage
                showAt(session, max(player.currentPosition, at.toLong()))
            }.setLooper(main.looper).setPosition(at.toLong()).send()
            return
        }
        val made = report.ready.find { askedForMs >= it.fromMs - session.pieceMs && askedForMs < it.toMs }
        if (made == null) {
            val slow = report.building && now() - askedAt > BUILDING_AFTER_MS
            status = if (slow) "preparing. This takes minutes for a new picture size, or while ${link.name} is busy" else "starting"
        } else if (position > made.toMs - MIN_LEAD_MS && now() - askedAt > RETRY_MS) {
            // It started too late, as after building an engine, or playback went past what it makes.
            restartAt(position)
        }
    }

    /** Waiting for the computer's picture for a while plays the original on. */
    private fun watchStall() {
        val waiting = showing && player.playWhenReady && player.playbackState == ExoPlayer.STATE_BUFFERING
        if (!waiting) {
            stalledAt = 0
        } else if (stalledAt == 0L) {
            stalledAt = now()
        } else {
            // What is ready only has to be opened, which changing back would do all over.
            val there = ready.any { playsFrom(it, player.currentPosition.toDouble()) }
            if (now() - stalledAt > if (there) OPEN_MS else STALL_MS) fallBack("the picture came too slowly")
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
        if (falls >= MAX_FALLS || session == null) giveUp(why) else restartAt(position)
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
        /** How far ahead of playback the computer starts, until it is known how long it takes to have some ready. */
        const val HEAD_START_MS = 7000L
        const val SKIP_START_MS = 4000L
        const val LEAST_START_MS = 3000L
        const val MOST_START_MS = 12_000L
        const val SPARE_MS = 1000L
        /** Several skips in a row are one to the computer. */
        const val SETTLE_MS = 700L
        /** What is ready further ahead than this is no reason to stop looking for something nearer. */
        const val SOON_MS = 15_000L
        const val MIN_LEAD_MS = 4000L
        const val NOTICE_MS = 300L
        const val LAST_MS = 15_000L
        const val RETRY_MS = 8000L
        const val BUILDING_AFTER_MS = 10_000L
        const val STALL_MS = 2500L
        const val OPEN_MS = 8000L
        const val MAX_FALLS = 3
        const val MAX_MISSES = 3
        const val MAX_SPEED = 1.25f
    }
}
