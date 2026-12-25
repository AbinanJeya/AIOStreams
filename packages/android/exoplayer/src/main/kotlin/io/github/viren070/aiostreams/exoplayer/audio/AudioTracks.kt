package io.github.viren070.aiostreams.exoplayer.audio

import android.content.Context
import android.os.Build
import androidx.annotation.OptIn
import androidx.media3.common.util.UnstableApi
import androidx.media3.common.util.Util
import androidx.media3.exoplayer.audio.AudioOutput
import androidx.media3.exoplayer.audio.AudioOutputProvider.OutputConfig
import androidx.media3.exoplayer.audio.AudioTrackAudioOutput
import androidx.media3.exoplayer.audio.AudioTrackAudioOutputProvider
import androidx.media3.exoplayer.audio.DefaultAudioSink.AudioTrackBufferSizeProvider
import androidx.media3.exoplayer.audio.DefaultAudioTrackBufferSizeProvider
import androidx.media3.exoplayer.audio.ForwardingAudioOutputProvider

/**
 * The sink's audio tracks. A passthrough track starts on its first frames, as Android otherwise
 * waits for a full buffer, which a seek can't always fill for DTS-HD.
 */
@OptIn(UnstableApi::class)
internal class AudioTracks(
    context: Context,
    /** Fork: holds more sound, for the file's picture to catch up beside it when a computer's goes away. */
    private val roomy: () -> Boolean,
) : ForwardingAudioOutputProvider(
    AudioTrackAudioOutputProvider.Builder(context).setAudioTrackBufferSizeProvider { least, encoding, mode, frame, rate, bitrate, speed ->
        val sizes = if (roomy() && Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) ROOMY else AudioTrackBufferSizeProvider.DEFAULT
        sizes.getBufferSizeInBytes(least, encoding, mode, frame, rate, bitrate, speed)
    }.build(),
) {
    override fun getAudioOutput(config: OutputConfig): AudioOutput {
        val output = super.getAudioOutput(config)
        val pcm = Util.isEncodingLinearPcm(config.encoding)
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S || pcm && !roomy()) return output
        val track = (output as? AudioTrackAudioOutput)?.audioTrack ?: return output
        // A compressed track's frame is a byte. Plain sound starts at the half second it would hold otherwise.
        track.setStartThresholdInFrames(minOf(track.bufferSizeInFrames, if (pcm) track.sampleRate / 2 else START_BYTES))
        return output
    }

    private companion object {
        const val START_BYTES = 64 shl 10

        /** Not before Android 12, where a track only starts once it is full. */
        val ROOMY: AudioTrackBufferSizeProvider = DefaultAudioTrackBufferSizeProvider.Builder()
            .setTargetPcmBufferDurationUs(1_500_000)
            .setPassthroughBufferDurationUs(1_000_000)
            .build()
    }
}
