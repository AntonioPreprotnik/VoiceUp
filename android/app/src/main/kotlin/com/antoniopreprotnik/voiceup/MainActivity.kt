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
import com.antoniopreprotnik.voiceup.rtc.PhoneLink
import com.antoniopreprotnik.voiceup.settings.SettingsStore
import com.antoniopreprotnik.voiceup.ui.SettingsScreen
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.launch

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        val store = SettingsStore(applicationContext)
        val link = PhoneLink(applicationContext)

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
                    val scope = rememberCoroutineScope()
                    SettingsScreen(
                        saved = saved,
                        connection = connection,
                        onSave = { scope.launch { store.save(it) } },
                        modifier = Modifier.safeDrawingPadding(),
                    )
                }
            }
        }
    }
}
