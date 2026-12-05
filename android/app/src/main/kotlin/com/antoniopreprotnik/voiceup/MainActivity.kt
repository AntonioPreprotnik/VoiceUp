package com.antoniopreprotnik.voiceup

import android.content.pm.ActivityInfo
import android.os.Bundle
import android.view.WindowManager
import androidx.activity.ComponentActivity
import androidx.activity.compose.BackHandler
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.lifecycleScope
import androidx.lifecycle.repeatOnLifecycle
import com.antoniopreprotnik.voiceup.audio.VoiceController
import com.antoniopreprotnik.voiceup.audio.VoiceRecorder
import com.antoniopreprotnik.voiceup.protocol.Cancel
import com.antoniopreprotnik.voiceup.protocol.Frame
import com.antoniopreprotnik.voiceup.protocol.clipFrames
import com.antoniopreprotnik.voiceup.protocol.encode
import com.antoniopreprotnik.voiceup.rtc.ConnectionStatus
import com.antoniopreprotnik.voiceup.rtc.PhoneLink
import com.antoniopreprotnik.voiceup.settings.SettingsStore
import com.antoniopreprotnik.voiceup.ui.FeedbackPanel
import com.antoniopreprotnik.voiceup.ui.MicButton
import com.antoniopreprotnik.voiceup.ui.ScreenViewer
import com.antoniopreprotnik.voiceup.ui.SettingsScreen
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.launch

class MainActivity : ComponentActivity() {
    private var voice: VoiceController? = null

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        // The PC's screen and transcripts stay out of screenshots and the recent-apps list (S9.1).
        window.setFlags(WindowManager.LayoutParams.FLAG_SECURE, WindowManager.LayoutParams.FLAG_SECURE)
        enableEdgeToEdge()
        val store = SettingsStore(applicationContext)
        val link = PhoneLink(applicationContext)
        val controller = voiceController(link)
        voice = controller

        // Connected only while the app is on screen (battery), and again with new settings.
        lifecycleScope.launch {
            repeatOnLifecycle(Lifecycle.State.STARTED) {
                store.settings.collectLatest { settings ->
                    if (settings != null) link.run(settings)
                }
            }
        }

        setContent {
            MaterialTheme {
                Surface { App(store, link, controller) }
            }
        }
    }

    @Composable
    private fun App(
        store: SettingsStore,
        link: PhoneLink,
        controller: VoiceController,
    ) {
        val saved by store.settings.collectAsStateWithLifecycle(initialValue = null)
        val connection by link.status.collectAsStateWithLifecycle()
        val voiceState by controller.state.collectAsStateWithLifecycle()
        val feed by link.feed.collectAsStateWithLifecycle()
        val video by link.video.collectAsStateWithLifecycle()
        var watching by rememberSaveable { mutableStateOf(false) }
        val scope = rememberCoroutineScope()
        val track = video
        val showScreen = watching && track != null
        LaunchedEffect(showScreen) { fullScreen(showScreen) }
        BackHandler(enabled = showScreen) { watching = false }
        if (showScreen && track != null) {
            ScreenViewer(
                track = track,
                egl = link.egl.eglBaseContext,
                feed = feed,
                voice = voiceState,
                onSpeak = controller::tap,
                onClose = { watching = false },
            )
            return
        }
        SettingsScreen(
            saved = saved,
            connection = connection,
            onSave = { scope.launch { store.save(it) } },
            modifier = Modifier.safeDrawingPadding(),
        ) {
            MicButton(
                state = voiceState,
                connected = connection == ConnectionStatus.CONNECTED,
                onTap = controller::tap,
            )
            OutlinedButton(onClick = { watching = true }, enabled = track != null) {
                Text(if (track != null) "Watch the PC screen" else "Waiting for the PC screen…")
            }
            FeedbackPanel(
                feed = feed,
                onCancel = { clipId -> scope.launch { sendCancel(link, clipId) } },
            )
        }
    }

    /** Landscape with the system bars hidden while watching; back to normal after. */
    private fun fullScreen(on: Boolean) {
        requestedOrientation =
            if (on) ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE else ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED
        val bars = WindowCompat.getInsetsController(window, window.decorView)
        if (on) {
            bars.systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
            bars.hide(WindowInsetsCompat.Type.systemBars())
        } else {
            bars.show(WindowInsetsCompat.Type.systemBars())
        }
    }

    private fun voiceController(link: PhoneLink): VoiceController {
        val recorder = VoiceRecorder(applicationContext)
        return VoiceController(
            scope = lifecycleScope,
            record = { onLevel -> recorder.record(onLevel) },
            stopRecording = recorder::stop,
            send = { pcm ->
                val clipId = link.newId("clip")
                val sent = link.send(clipFrames(pcm, clipId, { link.newId("msg") }, System::currentTimeMillis))
                if (sent) link.clipSent(clipId)
                sent
            },
        )
    }

    /** The preview's Cancel: the PC drops the clip and answers `result: cancelled` (S12.4). */
    private suspend fun sendCancel(
        link: PhoneLink,
        clipId: String,
    ) {
        val cancel = Cancel(id = link.newId("msg"), ts = System.currentTimeMillis(), clipId = clipId)
        link.send(listOf(Frame.Text(encode(cancel))))
    }

    // Recording only while VoiceUp is on screen: leaving drops the clip (S11.4; S11.6 may add a
    // foreground service).
    override fun onStop() {
        voice?.cancel()
        super.onStop()
    }
}
