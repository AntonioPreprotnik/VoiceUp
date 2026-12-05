package com.antoniopreprotnik.voiceup.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.gestures.rememberTransformableState
import androidx.compose.foundation.gestures.transformable
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.material3.Button
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import com.antoniopreprotnik.voiceup.audio.VoiceState
import com.antoniopreprotnik.voiceup.feedback.PcFeed
import org.webrtc.EglBase
import org.webrtc.VideoTrack

/**
 * The PC's screen, full screen (S11.3 video). View-only by construction: touches only zoom and pan
 * the picture on the phone (double tap resets); nothing goes to the PC. The mic and Claude's state
 * stay at hand.
 */
@Composable
fun ScreenViewer(
    track: VideoTrack,
    egl: EglBase.Context,
    feed: PcFeed,
    voice: VoiceState,
    onSpeak: () -> Unit,
    onClose: () -> Unit,
    modifier: Modifier = Modifier,
) {
    var ratio by remember { mutableFloatStateOf(DEFAULT_RATIO) }
    var scale by remember { mutableFloatStateOf(1f) }
    var offset by remember { mutableStateOf(Offset.Zero) }
    val zoom =
        rememberTransformableState { zoomChange, panChange, _ ->
            scale = (scale * zoomChange).coerceIn(1f, MAX_ZOOM)
            offset = if (scale == 1f) Offset.Zero else offset + panChange
        }
    Box(
        modifier =
            modifier
                .fillMaxSize()
                .background(Color.Black)
                .transformable(zoom)
                .pointerInput(Unit) {
                    detectTapGestures(onDoubleTap = {
                        scale = 1f
                        offset = Offset.Zero
                    })
                },
        contentAlignment = Alignment.Center,
    ) {
        ScreenSurface(
            track = track,
            egl = egl,
            onRatio = { ratio = it },
            modifier =
                Modifier.aspectRatio(ratio).graphicsLayer {
                    scaleX = scale
                    scaleY = scale
                    translationX = offset.x
                    translationY = offset.y
                },
        )
        Button(onClick = onClose, modifier = Modifier.align(Alignment.TopStart).padding(16.dp)) { Text("Back") }
        Surface(
            color = Color.Black.copy(alpha = OVERLAY_ALPHA),
            modifier = Modifier.align(Alignment.BottomEnd).padding(16.dp).widthIn(max = OVERLAY_WIDTH.dp),
        ) {
            Column(modifier = Modifier.padding(8.dp)) {
                feed.claude?.let { Text(it.name.lowercase().replace('_', ' '), color = Color.White) }
                Button(onClick = onSpeak) {
                    Text(
                        when (voice) {
                            is VoiceState.Idle -> "Speak"
                            is VoiceState.Listening -> "Listening… tap to send"
                            VoiceState.Sending -> "Sending…"
                        },
                        style = MaterialTheme.typography.titleMedium,
                    )
                }
            }
        }
    }
}

@Composable
private fun ScreenSurface(
    track: VideoTrack,
    egl: EglBase.Context,
    onRatio: (Float) -> Unit,
    modifier: Modifier = Modifier,
) {
    var renderer by remember { mutableStateOf<ScreenRenderer?>(null) }
    AndroidView(
        factory = { context ->
            ScreenRenderer(context, egl) { width, height -> if (height > 0) onRatio(width.toFloat() / height) }
                .also { renderer = it }
        },
        onRelease = { it.release() },
        modifier = modifier,
    )
    val current = renderer
    DisposableEffect(track, current) {
        if (current != null) attach(track, current)
        onDispose { if (current != null) detach(track, current) }
    }
}

// The link disposes a track when its connection closes; drawing just stops then.
private fun attach(
    track: VideoTrack,
    renderer: ScreenRenderer,
) {
    try {
        track.addSink(renderer)
    } catch (_: IllegalStateException) {
        // Already disposed: the next connection brings a new track.
    }
}

private fun detach(
    track: VideoTrack,
    renderer: ScreenRenderer,
) {
    try {
        track.removeSink(renderer)
    } catch (_: IllegalStateException) {
        // Already disposed, and with it every sink.
    }
}

private const val DEFAULT_RATIO = 16f / 9f
private const val MAX_ZOOM = 5f
private const val OVERLAY_ALPHA = 0.6f
private const val OVERLAY_WIDTH = 280
