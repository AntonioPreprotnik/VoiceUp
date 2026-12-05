package com.antoniopreprotnik.voiceup

import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.runtime.getValue
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.ui.Modifier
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
import com.antoniopreprotnik.voiceup.ui.SettingsScreen
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.launch

class MainActivity : ComponentActivity() {
    private var voice: VoiceController? = null

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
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
                Surface {
                    val saved by store.settings.collectAsStateWithLifecycle(initialValue = null)
                    val connection by link.status.collectAsStateWithLifecycle()
                    val voiceState by controller.state.collectAsStateWithLifecycle()
                    val feed by link.feed.collectAsStateWithLifecycle()
                    val scope = rememberCoroutineScope()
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
                        FeedbackPanel(
                            feed = feed,
                            onCancel = { clipId -> scope.launch { sendCancel(link, clipId) } },
                        )
                    }
                }
            }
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
