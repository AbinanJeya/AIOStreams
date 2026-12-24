package io.github.viren070.aiostreams.exoplayer.pc

import android.content.Context
import android.media.MediaFormat
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.view.Surface
import android.view.SurfaceControl
import android.view.SurfaceHolder
import android.view.SurfaceView
import androidx.annotation.OptIn
import androidx.annotation.RequiresApi
import androidx.media3.common.C
import androidx.media3.common.Format
import androidx.media3.common.MediaItem
import androidx.media3.common.PlaybackException
import androidx.media3.common.PlaybackParameters
import androidx.media3.common.Player
import androidx.media3.common.util.UnstableApi
import androidx.media3.datasource.DefaultHttpDataSource
import androidx.media3.exoplayer.DefaultLoadControl
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.Renderer
import androidx.media3.exoplayer.RenderersFactory
import androidx.media3.exoplayer.analytics.AnalyticsListener
import androidx.media3.exoplayer.hls.HlsMediaSource
import androidx.media3.exoplayer.video.MediaCodecVideoRenderer
import androidx.media3.exoplayer.video.VideoFrameMetadataListener

/**
 * Fork only. Plays the computer's picture in a layer over the file's own, by the clock of the player
 * with the sound, so that changing between the two pictures leaves the sound alone. On the main
 * thread, but for the frames.
 */
@RequiresApi(Build.VERSION_CODES.Q)
@OptIn(UnstableApi::class)
internal class PcScreen(
    context: Context,
    leader: ExoPlayer,
    clock: FollowedClock,
    private val main: Handler,
    private val listener: Listener,
) {
    interface Listener {
        /** Its picture took over from the file's. */
        fun onShown()
        /** False while it has nothing to show. */
        fun onReady(ready: Boolean)
        fun onFailed(error: PlaybackException)
        fun onDecoder(name: String)

        /** Each of its frames on the screen, on the playback thread. */
        fun onFrame(timeUs: Long, releaseNs: Long)
    }

    private val control = SurfaceControl.Builder().setName("pc-picture").setBufferSize(0, 0).build()
    private val surface = Surface(control)
    private var view: SurfaceView? = null

    /** Shows itself with the first frame past this, which is the first in time with the sound. */
    @Volatile
    private var showPastUs = C.TIME_UNSET

    /** Bumped each time it opens or stops, so that what comes late of the one before is dropped. */
    @Volatile
    private var round = 0

    @Volatile
    var visible = false
        private set

    val player: ExoPlayer

    init {
        val renderers = RenderersFactory { handler, video, _, _, _ ->
            arrayOf<Renderer>(
                MediaCodecVideoRenderer.Builder(context)
                    .setEnableDecoderFallback(true)
                    .setAllowedJoiningTimeMs(JOINING_MS)
                    .setEventHandler(handler)
                    .setEventListener(video)
                    .setMaxDroppedFramesToNotify(DROPPED_TO_NOTIFY)
                    .build(),
                clock.follower(),
            )
        }
        val bytes = (Runtime.getRuntime().maxMemory() / 4).coerceIn(LEAST_BYTES, MOST_BYTES).toInt()
        val events = Events()
        player = ExoPlayer.Builder(context, renderers)
            // The two take turns there, so a skip reaches the player with the sound first.
            .setPlaybackLooper(leader.playbackLooper)
            .setLoadControl(
                DefaultLoadControl.Builder()
                    .setBufferDurationsMs(BUFFER_MS, BUFFER_MS, START_MS, START_MS)
                    .setTargetBufferBytes(bytes)
                    .setPrioritizeTimeOverSizeThresholds(false)
                    .build(),
            )
            .build()
        player.addListener(events)
        player.addAnalyticsListener(events)
        player.setVideoFrameMetadataListener(events)
        player.setVideoSurface(surface)
        player.playWhenReady = true
    }

    private val holder = object : SurfaceHolder.Callback {
        override fun surfaceCreated(holder: SurfaceHolder) = Unit
        override fun surfaceChanged(holder: SurfaceHolder, format: Int, width: Int, height: Int) = place(width, height)
        override fun surfaceDestroyed(holder: SurfaceHolder) {
            SurfaceControl.Transaction().use { it.reparent(control, null).apply() }
        }
    }

    fun attach(view: SurfaceView) {
        if (view == this.view) return
        this.view?.holder?.removeCallback(holder)
        this.view = view
        view.holder.addCallback(holder)
        val frame = view.holder.surfaceFrame
        if (view.holder.surface.isValid) place(frame.width(), frame.height())
    }

    private fun place(width: Int, height: Int) {
        val parent = view?.surfaceControl ?: return
        SurfaceControl.Transaction().use {
            it.reparent(control, parent).setLayer(control, 1).setBufferSize(control, width, height)
                .setVisibility(control, visible).apply()
        }
    }

    private fun setVisible(on: Boolean) {
        visible = on
        SurfaceControl.Transaction().use { it.setVisibility(control, on).apply() }
    }

    /**
     * Plays from a position on, under the file's picture until its frames are in time with the sound,
     * or [atOnce] instead of it.
     */
    fun open(playlist: String, positionMs: Long, atOnce: Boolean) {
        round++
        showPastUs = if (atOnce) C.TIME_UNSET else positionMs * 1000 + FIRST_FRAME_US
        if (atOnce) setVisible(true)
        val source = HlsMediaSource.Factory(DefaultHttpDataSource.Factory().setReadTimeoutMs(READ_MS))
            .createMediaSource(MediaItem.fromUri(Uri.parse(playlist)))
        player.setMediaSource(source, positionMs)
        player.prepare()
    }

    fun seek(positionMs: Long) = player.seekTo(positionMs)

    fun setSpeed(parameters: PlaybackParameters) {
        player.playbackParameters = parameters
    }

    /** Lets go of the video and its decoder. Its last frame stays, where it shows, until [hide]. */
    fun stop() {
        round++
        showPastUs = C.TIME_UNSET
        player.stop()
        player.clearMediaItems()
    }

    fun hide() {
        if (visible) setVisible(false)
    }

    fun release() {
        view?.holder?.removeCallback(holder)
        player.release()
        surface.release()
        SurfaceControl.Transaction().use { it.reparent(control, null).apply() }
        control.release()
    }

    private inner class Events : Player.Listener, AnalyticsListener, VideoFrameMetadataListener {
        override fun onPlaybackStateChanged(state: Int) {
            if (state == Player.STATE_READY) listener.onReady(true)
            if (state == Player.STATE_BUFFERING) listener.onReady(false)
        }

        override fun onPlayerError(error: PlaybackException) = listener.onFailed(error)

        override fun onVideoDecoderInitialized(
            eventTime: AnalyticsListener.EventTime,
            decoderName: String,
            initializedTimestampMs: Long,
            initializationDurationMs: Long,
        ) = listener.onDecoder(decoderName)

        override fun onVideoFrameAboutToBeRendered(
            presentationTimeUs: Long,
            releaseTimeNs: Long,
            format: Format,
            mediaFormat: MediaFormat?,
        ) {
            val from = showPastUs
            if (from != C.TIME_UNSET && presentationTimeUs > from) {
                showPastUs = C.TIME_UNSET
                val shown = round
                main.post {
                    if (shown != round) return@post
                    setVisible(true)
                    listener.onShown()
                }
            }
            if (visible) listener.onFrame(presentationTimeUs, releaseTimeNs)
        }
    }

    private companion object {
        const val JOINING_MS = 5000L
        const val DROPPED_TO_NOTIFY = 50
        const val LEAST_BYTES = 16L shl 20
        const val MOST_BYTES = 80L shl 20
        const val BUFFER_MS = 20_000
        const val START_MS = 500

        /** The first frame shows as soon as it is there, ahead of the sound. */
        const val FIRST_FRAME_US = 20_000L

        /** The computer holds a request for up to 20 seconds while it makes the piece. */
        const val READ_MS = 25_000
    }
}
