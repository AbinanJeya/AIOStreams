package io.github.viren070.aiostreams.exoplayer

import android.content.Context
import android.os.Handler
import androidx.annotation.OptIn
import androidx.media3.common.MimeTypes
import androidx.media3.common.util.UnstableApi
import androidx.media3.exoplayer.DefaultRenderersFactory
import androidx.media3.exoplayer.Renderer
import androidx.media3.exoplayer.audio.AudioRendererEventListener
import androidx.media3.exoplayer.audio.AudioSink
import androidx.media3.exoplayer.mediacodec.MediaCodecSelector
import io.github.viren070.aiostreams.exoplayer.audio.AudioOutput
import io.github.viren070.aiostreams.exoplayer.audio.DeviceAudioRenderer
import io.github.viren070.aiostreams.exoplayer.audio.FfmpegAudioRenderer
import io.github.viren070.aiostreams.exoplayer.pc.FollowedClock
import io.github.viren070.aiostreams.exoplayer.video.CodecAliases

@OptIn(UnstableApi::class)
internal class Renderers(
    context: Context,
    private val audio: AudioOutput,
    /** Fork: what a computer's picture goes by. */
    private val clock: FollowedClock,
) : DefaultRenderersFactory(context) {
    init {
        setEnableDecoderFallback(true)
        setMediaCodecSelector(CodecAliases)
    }

    override fun buildAudioSink(
        context: Context,
        enableFloatOutput: Boolean,
        enableAudioOutputPlaybackParameters: Boolean,
    ): AudioSink = audio.sink(context, enableFloatOutput, enableAudioOutputPlaybackParameters)

    // FFmpeg after the device's own decoders, for what they can't play, such as TrueHD. DTS skips them, as some play silence.
    override fun buildAudioRenderers(
        context: Context,
        extensionRendererMode: Int,
        mediaCodecSelector: MediaCodecSelector,
        enableDecoderFallback: Boolean,
        audioSink: AudioSink,
        eventHandler: Handler,
        eventListener: AudioRendererEventListener,
        out: ArrayList<Renderer>,
    ) {
        val decoders = MediaCodecSelector { mime, secure, tunneling ->
            if (mime in DTS) emptyList() else mediaCodecSelector.getDecoderInfos(mime, secure, tunneling)
        }
        out += DeviceAudioRenderer(context, codecAdapterFactory, decoders, enableDecoderFallback, eventHandler, eventListener, audioSink, audio) { clock.waiting }
        out += FfmpegAudioRenderer(eventHandler, eventListener, audioSink) { clock.waiting }
    }

    init {
        setAllowedVideoJoiningTimeMs(JOINING_MS)
    }

    override fun buildMiscellaneousRenderers(
        context: Context,
        eventHandler: Handler,
        extensionRendererMode: Int,
        out: ArrayList<Renderer>,
    ) {
        out += clock.leader()
    }

    private companion object {
        /**
         * Fork: how long the sound plays on for the file's picture to come back from under a computer's, which
         * is decoded from a keyframe that can be ten seconds back.
         */
        const val JOINING_MS = 15_000L

        /** The DTS types FFmpeg decodes. */
        val DTS = setOf(MimeTypes.AUDIO_DTS, MimeTypes.AUDIO_DTS_EXPRESS, MimeTypes.AUDIO_DTS_HD)
    }
}
