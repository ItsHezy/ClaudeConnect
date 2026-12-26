package me.hezy.connect

import kotlinx.coroutines.launch
import org.json.JSONObject
import org.unifiedpush.android.connector.FailedReason
import org.unifiedpush.android.connector.PushService
import org.unifiedpush.android.connector.data.PushEndpoint
import org.unifiedpush.android.connector.data.PushMessage

class ConnectPushService : PushService() {
    override fun onNewEndpoint(endpoint: PushEndpoint, instance: String) {
        val keys = endpoint.pubKeySet ?: return repo.pushFailed()
        repo.scope.launch { repo.savePushAddress(endpoint.url, keys.pubKey, keys.auth) }
    }

    override fun onMessage(message: PushMessage, instance: String) {
        // Anything we could not decrypt did not come from our server.
        if (!message.decrypted || !repo.state.value.paired) return
        val json = runCatching { JSONObject(String(message.content)) }.getOrNull() ?: return
        // The PC was off or asleep and is back. Nobody needs to know, but what waited for it can go out now.
        if (json.optBoolean("back")) {
            json.optJSONArray("doors")?.let { repo.wire.learn(it.strings(), json.optLong("at")) }
            if (repo.waiting) repo.scope.launch { repo.sync(null) }
            return
        }
        val chat = json.optString("chat").takeIf(Chat.ID::matches) ?: return
        val title = json.getString("title")
        json.optJSONArray("gone")?.let { ids -> repeat(ids.length()) { Notifications.clearAsk(this, ids.getString(it)) } }
        json.optJSONObject("ask")?.let { ask ->
            if (!repo.isOnScreen(chat)) Notifications.showAsk(this, chat, title, Ask.from(ask))
        }
        // Prompts come without a message. The sync also removes notifications of prompts that are over.
        if (json.getInt("id") == 0) {
            repo.scope.launch { repo.sync(chat) }
            return
        }
        val pushed = Message(json.getInt("id"), true, json.getString("text"), json.getLong("at"), "")
        // Show it straight from the push, then fetch the full text in the background.
        val now = repo.state.value
        val announce = !repo.isOnScreen(chat) && pushed.id > (now.chat(chat)?.phoneRead ?: 0)
        if (announce) {
            Notifications.show(this, chat, title, now.talk(chat).unread(now.chat(chat)).filter { it.id < pushed.id } + pushed)
        }
        repo.scope.launch {
            if (repo.sync(chat) && announce && !repo.isOnScreen(chat)) {
                val after = repo.state.value
                val unread = after.talk(chat).unread(after.chat(chat))
                Notifications.show(this@ConnectPushService, chat, title, unread, silent = true)
                val picture = unread.lastOrNull()?.file?.takeIf { it.isPicture } ?: return@launch
                // Now that the text is up, take the time to load the picture into it.
                if (runCatching { repo.files.get(picture) }.isSuccess && !repo.isOnScreen(chat)) {
                    Notifications.show(this@ConnectPushService, chat, title, unread, silent = true)
                }
            }
        }
    }

    override fun onRegistrationFailed(reason: FailedReason, instance: String) {
        repo.pushFailed()
    }

    override fun onUnregistered(instance: String) {
        if (repo.state.value.paired) repo.pushFailed()
    }
}
