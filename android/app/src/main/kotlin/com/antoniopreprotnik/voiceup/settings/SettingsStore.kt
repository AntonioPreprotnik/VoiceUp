package com.antoniopreprotnik.voiceup.settings

import android.content.Context
import androidx.datastore.preferences.core.edit
import androidx.datastore.preferences.core.stringPreferencesKey
import androidx.datastore.preferences.preferencesDataStore
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.map

private val Context.dataStore by preferencesDataStore(name = "connection")

/** Keeps the connection settings on the phone. Only validated settings are saved. */
class SettingsStore(
    private val context: Context,
) {
    private val serverUrlKey = stringPreferencesKey("server_url")
    private val pcIdKey = stringPreferencesKey("pc_id")

    val settings: Flow<ConnectionSettings?> =
        context.dataStore.data.map { prefs ->
            val url = prefs[serverUrlKey]
            val id = prefs[pcIdKey]
            if (url != null && id != null) ConnectionSettings(url, id) else null
        }

    suspend fun save(settings: ConnectionSettings) {
        context.dataStore.edit { prefs ->
            prefs[serverUrlKey] = settings.serverUrl
            prefs[pcIdKey] = settings.pcId
        }
    }
}
