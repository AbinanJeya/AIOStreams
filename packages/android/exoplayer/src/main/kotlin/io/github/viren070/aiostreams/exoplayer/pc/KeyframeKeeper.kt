package io.github.viren070.aiostreams.exoplayer.pc

import androidx.annotation.OptIn
import androidx.media3.common.util.UnstableApi
import androidx.media3.exoplayer.source.MediaPeriod
import androidx.media3.exoplayer.source.MediaSource
import androidx.media3.exoplayer.source.WrappingMediaSource
import androidx.media3.exoplayer.upstream.Allocator

/**
 * Fork only. While the computer's picture shows, holds on to the file's own from the keyframe before
 * where it plays, so that it can come back without the file being read again, which the sound would stop for.
 */
@OptIn(UnstableApi::class)
internal class KeyframeKeeper(source: MediaSource, private val needed: () -> Boolean) : WrappingMediaSource(source) {
    override fun createPeriod(id: MediaSource.MediaPeriodId, allocator: Allocator, startPositionUs: Long): MediaPeriod =
        Period(super.createPeriod(id, allocator, startPositionUs), needed)

    override fun releasePeriod(mediaPeriod: MediaPeriod) = super.releasePeriod((mediaPeriod as Period).of)

    private class Period(val of: MediaPeriod, private val needed: () -> Boolean) : MediaPeriod by of, MediaPeriod.Callback {
        private lateinit var callback: MediaPeriod.Callback

        override fun prepare(callback: MediaPeriod.Callback, positionUs: Long) {
            this.callback = callback
            of.prepare(this, positionUs)
        }

        override fun onPrepared(mediaPeriod: MediaPeriod) = callback.onPrepared(this)

        override fun onContinueLoadingRequested(source: MediaPeriod) = callback.onContinueLoadingRequested(this)

        override fun discardBuffer(positionUs: Long, toKeyframe: Boolean) = of.discardBuffer(positionUs, toKeyframe || needed())
    }
}
