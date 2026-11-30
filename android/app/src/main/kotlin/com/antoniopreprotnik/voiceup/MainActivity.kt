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
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.antoniopreprotnik.voiceup.settings.SettingsStore
import com.antoniopreprotnik.voiceup.ui.SettingsScreen
import kotlinx.coroutines.launch

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        val store = SettingsStore(applicationContext)
        setContent {
            MaterialTheme {
                Surface {
                    val saved by store.settings.collectAsStateWithLifecycle(initialValue = null)
                    val scope = rememberCoroutineScope()
                    SettingsScreen(
                        saved = saved,
                        onSave = { scope.launch { store.save(it) } },
                        modifier = Modifier.safeDrawingPadding(),
                    )
                }
            }
        }
    }
}
