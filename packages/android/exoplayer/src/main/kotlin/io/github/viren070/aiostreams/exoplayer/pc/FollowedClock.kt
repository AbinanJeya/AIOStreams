package io.github.viren070.aiostreams.exoplayer.pc

import android.os.SystemClock
import androidx.annotation.OptIn
import androidx.media3.common.PlaybackParameters
import androidx.media3.common.util.UnstableApi
import androidx.media3.exoplayer.MediaClock
import androidx.media3.exoplayer.NoSampleRenderer
import androidx.media3.exoplayer.Renderer

/**
 * Fork only. Has one player keep the time of another, both on one playback thread: [leader] goes in
 * the player with the sound and [follower] in the one with only a picture.
 */
@OptIn(UnstableApi::class)
internal class FollowedClock {
    /** The sound waits for the computer's picture. */
    @Volatile
    var waiting = false

    private var positionUs = 0L
    private var readAtUs = 0L
    private var running = false
    private var speed = 1f

    private fun nowUs(): Long {
        if (!running) return positionUs
        val since = (SystemClock.elapsedRealtime() * 1000 - readAtUs).coerceIn(0, MAX_AHEAD_US)
        return positionUs + (since * speed).toLong()
    }

    fun leader(): Renderer = object : NoSampleRenderer() {
        private var offsetUs = 0L

        override fun getName() = "FollowedClock"

        override fun onRendererOffsetChanged(offsetUs: Long) {
            this.offsetUs = offsetUs
        }

        override fun onPositionReset(positionUs: Long, joining: Boolean, sampleStreamIsResetToKeyFrame: Boolean) =
            read(positionUs, SystemClock.elapsedRealtime() * 1000)

        override fun render(positionUs: Long, elapsedRealtimeUs: Long) = read(positionUs, elapsedRealtimeUs)

        private fun read(positionUs: Long, atUs: Long) {
            this@FollowedClock.positionUs = positionUs - offsetUs
            readAtUs = atUs
        }

        override fun setPlaybackSpeed(currentPlaybackSpeed: Float, targetPlaybackSpeed: Float) {
            speed = currentPlaybackSpeed
        }

        override fun onStarted() {
            running = true
        }

        override fun onStopped() {
            positionUs = nowUs()
            running = false
        }
    }

    fun follower(): Renderer = object : NoSampleRenderer(), MediaClock {
        private var offsetUs = 0L

        /** Where the picture was last sent to: it waits there for the sound, rather than going back. */
        private var fromUs = 0L
        private var parameters = PlaybackParameters.DEFAULT

        override fun getName() = "FollowingClock"

        override fun getMediaClock(): MediaClock = this

        override fun onRendererOffsetChanged(offsetUs: Long) {
            this.offsetUs = offsetUs
        }

        override fun onPositionReset(positionUs: Long, joining: Boolean, sampleStreamIsResetToKeyFrame: Boolean) {
            fromUs = positionUs - offsetUs
        }

        override fun render(positionUs: Long, elapsedRealtimeUs: Long) = Unit

        // The player with the sound says when it is over.
        override fun isEnded() = false

        override fun getPositionUs() = maxOf(fromUs, nowUs()) + offsetUs

        override fun setPlaybackParameters(playbackParameters: PlaybackParameters) {
            parameters = playbackParameters
        }

        override fun getPlaybackParameters() = parameters
    }

    private companion object {
        /** The leader is read many times a second while it plays. */
        const val MAX_AHEAD_US = 200_000L
    }
}
