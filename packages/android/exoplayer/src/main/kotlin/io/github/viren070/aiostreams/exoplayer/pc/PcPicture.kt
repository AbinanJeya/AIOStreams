package io.github.viren070.aiostreams.exoplayer.pc

import android.annotation.TargetApi
import android.content.Context
import android.os.Build
import android.os.Handler
import android.view.SurfaceView
import androidx.annotation.OptIn
import androidx.media3.common.C
import androidx.media3.common.PlaybackException
import androidx.media3.common.util.UnstableApi
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.SeekParameters
import io.github.viren070.aiostreams.logs.AppLog
import java.util.concurrent.Executors
import kotlin.math.ceil
import kotlin.math.max

/**
 * Fork only. Has the computer upscale what plays and says when to show its picture: the original
 * plays until enough of it is ready ahead, and again after a skip, or when the computer falls behind
 * or goes away. The sound plays on through each change, as the computer's picture is a player's of
 * its own. On the main thread.
 */
@TargetApi(Build.VERSION_CODES.Q)
@OptIn(UnstableApi::class)
internal class PcPicture(
    private val context: Context,
    private val link: PcLink,
    /** Plays the file, whose sound the computer's picture goes by. */
    private val player: ExoPlayer,
    private val clock: FollowedClock,
    private val main: Handler,
    private val listener: Listener,
) {
    interface Listener {
        /** The computer's picture shows, or no longer does. */
        fun onShowing(on: Boolean)
        fun onDecoder(name: String)

        /** Each of its frames on the screen, on the playback thread. */
        fun onFrame(timeUs: Long, releaseNs: Long)
    }

    class Video(
        val key: String?,
        val url: String,
        val headers: Map<String, String>,
        val durationMs: Long,
        val frameRate: Float,
        val width: Int,
        val height: Int,
        /** One of the computer's upscalers, [AUTO] or [AUTO_LIVE]. */
        val upscaler: String,
    )

    private class Next(val key: String, val url: String, val headers: Map<String, String>)

    private val calls = Executors.newSingleThreadExecutor { Thread(it, "pc-upscaling") }
    private var video: Video? = null
    private var session: PcLink.Session? = null
    private var ready = emptyList<PcLink.Ready>()
    private var next: Next? = null

    /** What the computer already knows plays after this. */
    private var told: Next? = null

    private var leftAt = 0L

    /** How many times it was asked for a faster upscaler for what plays. */
    private var others = 0
    private var falls = 0
    private var asking = false

    /** Questions in a row that went unanswered: a computer waking its hard drive takes a while. */
    private var misses = 0
    private var askedForMs = 0L
    private var askedAt = 0L
    private var stalledAt = 0L
    private var shownAt = 0L

    /** How long the computer last took from a skip until its picture could show. */
    private var headStartMs = HEAD_START_MS
    private var measured = false

    private var screen: PcScreen? = null
    private var view: SurfaceView? = null

    /** Where the computer's picture, opened behind the original, takes over. */
    private var armedAt: Long? = null

    /** The computer's picture stays until the original shows again. */
    private var leaving = false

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
        private set(value) {
            if (field == value) return
            field = value
            link.showing = value
            stalledAt = 0
            shownAt = now()
            listener.onShowing(value)
        }

    /** The file's own picture is left out. */
    var originalOff = false
        private set

    /**
     * The file's own picture has to be held from its last keyframe on, for it to come back without the
     * sound stopping: until it shows, as it is only then that the player has read it.
     */
    @Volatile
    var holdsOriginal = false
        private set

    /** The frames on the screen are the computer's. */
    val covers get() = screen?.visible == true

    /** Its player, while its picture shows. */
    val shown: ExoPlayer? get() = screen?.player?.takeIf { showing }

    /** For the statistics; null where this has nothing to do with what plays. */
    var status: String? = null
        private set

    private val tick = object : Runnable {
        override fun run() {
            if (video == null) return
            watch()
            ask()
            main.postDelayed(this, TICK_MS)
        }
    }

    private val events = object : PcScreen.Listener {
        override fun onShown() {
            val at = armedAt ?: return
            armedAt = null
            show(at)
            useOriginal(false)
        }

        override fun onReady(ready: Boolean) {
            if (!showing) return
            if (ready) {
                clock.waiting = false
                stalledAt = 0
                // The size it has is known by now.
                listener.onShowing(true)
            } else if (!clock.waiting && !nearEnd()) {
                fallBack("the picture came too slowly")
            }
        }

        override fun onFailed(error: PlaybackException) {
            if (leaving) return
            AppLog.w(TAG, "the computer's picture failed (${error.errorCodeName})", error)
            val decoder = error.errorCode in DECODER_ERRORS
            if (decoder && !link.onePicture) {
                // Not both at once then, which leaves the picture still for a moment at each change.
                link.onePicture = true
                if (showing) fallBack("this TV plays one picture at a time") else disarm()
                return
            }
            if (decoder) return giveUp("this TV can't play the larger picture")
            if (showing) fallBack("the picture stopped coming") else missed("the picture stopped coming")
        }

        override fun onDecoder(name: String) = listener.onDecoder(name)
        override fun onFrame(timeUs: Long, releaseNs: Long) = listener.onFrame(timeUs, releaseNs)
    }

    fun attach(view: SurfaceView) {
        this.view = view
        screen?.attach(view)
    }

    private fun screen() = screen ?: PcScreen(context, player, clock, main, events).also { made ->
        screen = made
        view?.let(made::attach)
    }

    /** A video this suits plays. */
    fun begin(video: Video) {
        leave()
        letGo()
        if (link.name == null) return
        this.video = video
        video.key?.let(link.known::add)
        falls = 0
        others = 0
        connect(player.currentPosition)
        main.post(tick)
    }

    /**
     * Opens a file, by [open], with the computer's picture at once where that is ready already. False
     * where there is no point in asking.
     */
    fun resume(video: Video, positionMs: Long, open: () -> Unit): Boolean {
        val key = video.key
        if (key == null || key !in link.known || link.name == null || tooFast()) return false
        end()
        val asked = round
        calls.execute {
            val found = runCatching { link.resume(key, positionMs, video.upscaler) }.getOrNull()
            main.post {
                if (asked != round) {
                    found?.let { late -> calls.execute { runCatching { link.stop(late) } } }
                    return@post
                }
                if (found == null) return@post open()
                this.video = Video(
                    key, video.url, video.headers, found.durationMs, video.frameRate, video.width, video.height, video.upscaler,
                )
                session = found
                falls = 0
                others = 0
                useOriginal(false)
                clock.waiting = true
                open()
                screen().open("${found.url}/list.m3u8", positionMs, atOnce = true)
                show(positionMs)
                main.post(tick)
            }
        }
        return true
    }

    /** What plays after this, for the computer to have ready. */
    fun next(key: String, url: String, headers: Map<String, String>) {
        link.known.add(key)
        next = Next(key, url, headers)
        tellNext()
    }

    private fun tellNext() {
        val session = session ?: return
        val next = next?.takeIf { it.key != video?.key } ?: return
        this.next = null
        told = next
        calls.execute { runCatching { link.next(session, next.key, next.url, next.headers) } }
    }

    private fun show(positionMs: Long) {
        showing = true
        status = "on, by ${link.name}"
        AppLog.i(TAG, "showing the computer's picture from $positionMs ms")
    }

    /** Has the computer's picture take over from the original at a position, both playing until then. */
    private fun arm(session: PcLink.Session, positionMs: Long) {
        armedAt = positionMs
        val screen = screen()
        screen.setSpeed(player.playbackParameters)
        if (link.onePicture) useOriginal(false)
        AppLog.i(TAG, "opening the computer's picture for $positionMs ms")
        screen.open("${session.url}/list.m3u8", positionMs, atOnce = false)
    }

    private fun disarm() {
        if (armedAt == null) return
        armedAt = null
        screen?.stop()
        useOriginal(true)
    }

    /** Back to the original, under the computer's picture until it shows. */
    private fun leave() {
        disarm()
        if (!showing) return
        showing = false
        clock.waiting = false
        leaving = true
        leftAt = now()
        if (link.onePicture) screen?.stop()
        useOriginal(true)
    }

    /** The file's own picture is on the screen, or would be. */
    fun originalShown() {
        if (!originalOff) holdsOriginal = false
        if (showing) return
        screen?.hide()
        if (leaving) {
            AppLog.i(TAG, "the original showed after ${now() - leftAt} ms")
            screen?.stop()
        }
        leaving = false
    }

    private fun useOriginal(on: Boolean) {
        if (originalOff == !on) return
        originalOff = !on
        if (!on) holdsOriginal = true
        player.trackSelectionParameters =
            player.trackSelectionParameters.buildUpon().setTrackTypeDisabled(C.TRACK_TYPE_VIDEO, !on).build()
    }

    /** The player of the file failed; true where it may do better without the computer's picture. */
    fun recover(): Boolean {
        if (!leaving) return false
        AppLog.w(TAG, "the original couldn't come back beside the computer's picture")
        link.onePicture = true
        screen?.stop()
        return true
    }

    /** Lets go of the file. What shows stays until another file's picture does. */
    fun end() {
        if (showing || armedAt != null || leaving) screen?.stop()
        armedAt = null
        leaving = false
        showing = false
        clock.waiting = false
        useOriginal(true)
        letGo()
    }

    private fun letGo() {
        round++
        main.removeCallbacks(tick)
        main.removeCallbacks(settle)
        session?.let { old -> calls.execute { runCatching { link.stop(old) } } }
        session = null
        video = null
        ready = emptyList()
        next = null
        told = null
        asking = false
        misses = 0
        status = null
    }

    fun release() {
        end()
        screen?.release()
        screen = null
        calls.shutdown()
    }

    /** Nothing more of it for what plays. */
    fun turnOff() {
        if (showing) AppLog.i(TAG, "back to the original: turned off")
        giveUp("turned off")
    }

    fun seek(positionMs: Long) {
        val session = session
        if (session == null) {
            leave()
            return player.seekTo(positionMs)
        }
        val there = !tooFast() && ready.any { playsFrom(it, positionMs.toDouble()) }
        if (showing && there) {
            // Both have to land on the same frame.
            player.setSeekParameters(SeekParameters.EXACT)
            clock.waiting = true
            stalledAt = 0
            player.seekTo(positionMs)
            screen().seek(positionMs)
            return
        }
        disarm()
        if (showing) {
            // Its picture ends where it is; the original's shows once that is there.
            screen?.stop()
            leave()
            leaving = false
        }
        player.seekTo(positionMs)
        if (!there) return restartAt(positionMs, SETTLE_MS)
        // The computer goes on from there too.
        askedForMs = positionMs
        main.removeCallbacks(settle)
        settle.run()
        if (!link.onePicture) arm(session, positionMs)
    }

    /** Faster playback than the computer keeps up with goes by the original. */
    fun speedChanged() {
        session ?: return
        if (tooFast()) {
            leave()
        } else if (showing) {
            screen?.setSpeed(player.playbackParameters)
        } else {
            disarm()
            restartAt(player.currentPosition)
        }
    }

    private fun playsFrom(ready: PcLink.Ready, positionMs: Double): Boolean {
        val end = video?.durationMs ?: return false
        // Each time it fell behind, it has to be further ahead before it shows again.
        val lead = MIN_LEAD_MS shl (2 * falls)
        return positionMs >= ready.fromMs && (positionMs + lead <= ready.toMs || ready.toMs >= end)
    }

    private fun nearEnd() = video?.let { player.currentPosition > it.durationMs - END_MS } ?: true

    private fun tooFast() = player.playbackParameters.speed > MAX_SPEED

    private fun connect(positionMs: Long) {
        val video = video ?: return
        val asked = round
        status = "asking ${link.name}"
        askedForMs = positionMs + headStartMs
        askedAt = now()
        measured = false
        calls.execute {
            val answer = runCatching { link.start(video, askedForMs) }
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
                    report.failed != null -> if (!report.slow || !another()) lost(report.failed)
                    else -> {
                        ready = report.ready
                        if (!showing) plan(session, report)
                    }
                }
            }
        }
    }

    private fun plan(session: PcLink.Session, report: PcLink.Report) {
        if (armedAt != null || leaving || tooFast()) return
        val position = player.currentPosition
        val end = video?.durationMs ?: return
        // Where a piece starts, so there are no frames to decode before the first it shows.
        val notice = if (link.onePicture) ALONE_NOTICE_MS else NOTICE_MS
        val next = ceil((position + notice) / session.pieceMs) * session.pieceMs
        val at = report.ready.map { max(next, it.fromMs) }.zip(report.ready)
            .filter { (at, ready) -> playsFrom(ready, at) }.minOfOrNull { it.first }
        if (at != null && at <= position + SOON_MS) {
            if (at >= end - LAST_MS) return
            if (!measured) {
                measured = true
                headStartMs = (now() - askedAt + SPARE_MS).coerceIn(LEAST_START_MS, MOST_START_MS)
            }
            // The original would stand still until then.
            if (link.onePicture && at > position + ALONE_NOTICE_MS + TICK_MS) return
            // Rounded up, as just before a piece is in the one before it, which may never be made.
            arm(session, ceil(at - ROUNDING_MS).toLong())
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

    private fun watch() {
        val position = player.currentPosition
        val armed = armedAt
        if (armed != null) {
            if (player.isPlaying && position > armed + LATE_MS) missed("the picture opened too slowly")
            return
        }
        val screen = screen?.takeIf { showing && player.playWhenReady } ?: return
        if (now() - shownAt > STEADY_MS) falls = 0
        if (clock.waiting) {
            // The sound waits for it too, but only so long.
            if (stalledAt == 0L) stalledAt = now()
            // What is ready only has to be opened, which changing back would do all over.
            val there = ready.any { playsFrom(it, position.toDouble()) }
            if (now() - stalledAt > if (there) OPEN_MS else STALL_MS) fallBack("the picture came too slowly")
        } else if (screen.player.totalBufferedDuration < LOW_MS && !nearEnd()) {
            // Before it stops, so that the original is there in time.
            val more = ready.any { position >= it.fromMs && it.toMs > screen.player.bufferedPosition + LOW_MS }
            if (!more) fallBack("the computer fell behind")
        }
    }

    /** Automatic has the computer go on with a faster upscaler, or say that it has none; false where it doesn't apply. */
    private fun another(): Boolean {
        val auto = video?.upscaler == AUTO || video?.upscaler == AUTO_LIVE
        if (!auto || others >= MAX_OTHERS) return false
        others++
        AppLog.i(TAG, "${link.name} looks for a faster upscaler")
        leave()
        main.removeCallbacks(settle)
        session = null
        ready = emptyList()
        next = next ?: told
        connect(player.currentPosition)
        return true
    }

    private fun lost(why: String) {
        if (showing) fallBack(why, final = true) else giveUp(why)
    }

    /** It never came to showing it. */
    private fun missed(why: String) {
        AppLog.w(TAG, why)
        disarm()
        falls++
        if (falls >= MAX_FALLS) giveUp(why) else restartAt(player.currentPosition)
    }

    private fun fallBack(why: String, final: Boolean = false) {
        AppLog.w(TAG, "back to the original: $why")
        leave()
        falls++
        if (final || falls >= MAX_FALLS || session == null) giveUp(why) else restartAt(player.currentPosition)
    }

    private fun giveUp(why: String) {
        leave()
        letGo()
        status = "off, $why"
    }

    private fun now() = android.os.SystemClock.elapsedRealtime()

    companion object {
        /** Its best for anime. */
        const val AUTO = "auto"

        /** Its best for anything else. */
        const val AUTO_LIVE = "auto-live"
        private const val TAG = "pc"
        private const val TICK_MS = 500L
        private const val ROUNDING_MS = 0.01

        /** How far ahead of playback the computer starts, until it is known how long it takes to have some ready. */
        private const val HEAD_START_MS = 7000L
        private const val SKIP_START_MS = 4000L
        private const val LEAST_START_MS = 3000L
        private const val MOST_START_MS = 12_000L
        private const val SPARE_MS = 1000L

        /** Several skips in a row are one to the computer. */
        private const val SETTLE_MS = 700L

        /** What is ready further ahead than this is no reason to stop looking for something nearer. */
        private const val SOON_MS = 15_000L
        private const val MIN_LEAD_MS = 4000L

        /** Time to open its picture behind the original, or in its place. */
        private const val NOTICE_MS = 1500L
        private const val ALONE_NOTICE_MS = 300L
        private const val LATE_MS = 6000L
        private const val LAST_MS = 15_000L
        private const val END_MS = 5000L
        private const val RETRY_MS = 8000L
        private const val BUILDING_AFTER_MS = 10_000L
        private const val LOW_MS = 1500L
        private const val STEADY_MS = 60_000L
        private const val STALL_MS = 2500L
        private const val OPEN_MS = 8000L
        private const val MAX_FALLS = 3
        private const val MAX_OTHERS = 2
        private const val MAX_MISSES = 3
        private const val MAX_SPEED = 1.25f
        private val DECODER_ERRORS = setOf(
            PlaybackException.ERROR_CODE_DECODER_INIT_FAILED,
            PlaybackException.ERROR_CODE_DECODER_QUERY_FAILED,
            PlaybackException.ERROR_CODE_DECODING_FAILED,
            PlaybackException.ERROR_CODE_DECODING_FORMAT_EXCEEDS_CAPABILITIES,
            PlaybackException.ERROR_CODE_DECODING_FORMAT_UNSUPPORTED,
            PlaybackException.ERROR_CODE_DECODING_RESOURCES_RECLAIMED,
        )
    }
}
