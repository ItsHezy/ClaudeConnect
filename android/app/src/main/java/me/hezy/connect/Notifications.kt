package me.hezy.connect

import android.app.Notification
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Paint
import android.text.format.Formatter
import androidx.core.app.NotificationChannelCompat
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.app.Person
import androidx.core.app.RemoteInput
import androidx.core.content.ContextCompat
import androidx.core.graphics.createBitmap
import androidx.core.graphics.drawable.IconCompat
import androidx.core.net.toUri
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull

object Notifications {
    const val CHANNEL = "messages"
    const val ASK_CHANNEL = "asks"
    private const val ID = 1
    private const val ASK_ID = 2
    private const val LOADED_ID = 3
    const val LOADING_ID = 4
    private const val LOADING_CHANNEL = "loading"
    private const val LOADED_CHANNEL = "loaded"
    private const val COLOR = 0xFFC6613F.toInt()
    const val KEY_REPLY = "reply"
    const val EXTRA_CHAT = "chat"
    const val EXTRA_TITLE = "title"
    const val EXTRA_ASK = "ask"
    const val EXTRA_TOOL = "tool"
    const val EXTRA_TEXT = "text"
    const val EXTRA_ALLOW = "allow"

    /** Several channels, so each can have its own sound. */
    fun createChannels(context: Context) = NotificationManagerCompat.from(context).createNotificationChannelsCompat(
        listOf(CHANNEL to "Antworten von Claude", ASK_CHANNEL to "Claude wartet auf dich").map { (id, name) ->
            NotificationChannelCompat.Builder(id, NotificationManager.IMPORTANCE_HIGH).setName(name).setVibrationEnabled(true).build()
        } + NotificationChannelCompat.Builder(LOADING_CHANNEL, NotificationManager.IMPORTANCE_LOW).setName("Download läuft").setShowBadge(false).build() +
            NotificationChannelCompat.Builder(LOADED_CHANNEL, NotificationManager.IMPORTANCE_DEFAULT).setName("Download fertig").build(),
    )

    /** What comes from the PC right now, with a button to stop it. */
    fun loading(context: Context, now: List<Load.Running>): Notification {
        val done = now.sumOf { it.done }
        val total = now.sumOf { it.total }.coerceAtLeast(1)
        val name = now.singleOrNull()?.name.takeIf { context.repo.state.value.options.preview }
        val cancel = PendingIntent.getForegroundService(
            context, 4, Intent(context, DownloadService::class.java).setAction(DownloadService.CANCEL), PendingIntent.FLAG_IMMUTABLE,
        )
        return NotificationCompat.Builder(context, LOADING_CHANNEL).setSmallIcon(R.drawable.ic_notification).setColor(COLOR)
            .setContentTitle(name ?: if (now.size > 1) "${now.size} Dateien vom PC" else "Datei vom PC")
            .setContentText("${Formatter.formatShortFileSize(context, done)} von ${Formatter.formatShortFileSize(context, total)}")
            .setProgress(100, (done * 100 / total).toInt(), done == 0L).setOngoing(true).setOnlyAlertOnce(true)
            .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE)
            .setContentIntent(PendingIntent.getActivity(context, 3, Intent(context, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK), PendingIntent.FLAG_IMMUTABLE))
            .addAction(NotificationCompat.Action.Builder(R.drawable.ic_close, "Abbrechen", cancel).build())
            .build()
    }

    fun showLoading(context: Context, now: List<Load.Running>) = try {
        NotificationManagerCompat.from(context).notify(LOADING_ID, loading(context, now))
    } catch (_: SecurityException) {
        // Notifications are off. The download goes on without one.
    }

    /** A file has arrived, or it has not. Tapping plays or shows it. */
    fun loaded(context: Context, chat: String, file: PcFile, end: Load) {
        val name = file.name.takeIf { context.repo.state.value.options.preview } ?: "Datei vom PC"
        val opens = (end as? Load.Done)?.takeIf { file.hasPreview || file.type.startsWith("audio/") || file.type == "application/pdf" }?.let {
            PendingIntent.getActivity(context, 5, viewIntent(it.uri, file.type).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK), PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
        }
        post(
            context, file.path, LOADED_ID,
            base(context, LOADED_CHANNEL).setCategory(NotificationCompat.CATEGORY_STATUS).setPriority(NotificationCompat.PRIORITY_DEFAULT).setContentTitle(name)
                .setContentText(if (end is Load.Failed) end.why else if (opens != null) "Ist da. Tippe zum Ansehen." else "Ist auf deinem Handy.")
                .setSilent(context.repo.state.value.options.isQuiet()).setContentIntent(opens ?: openChat(context, chat)),
        )
    }

    /** The app has updated itself, which closes it. */
    fun updated(context: Context) = post(
        context, "update", LOADED_ID,
        base(context, LOADED_CHANNEL).setCategory(NotificationCompat.CATEGORY_STATUS).setPriority(NotificationCompat.PRIORITY_DEFAULT).setSilent(true)
            .setContentTitle("Version ${BuildConfig.VERSION_NAME} ist installiert").setContentText("Tippe, um Claude Connect wieder zu öffnen.")
            .setContentIntent(PendingIntent.getActivity(context, 3, Intent(context, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK), PendingIntent.FLAG_IMMUTABLE)),
    )

    /** Shows what one would look and sound like right now. */
    fun test(context: Context) {
        val options = context.repo.state.value.options
        post(
            context, "test", ID,
            base(context, CHANNEL).setContentTitle("Claude").setSilent(options.isQuiet())
                .setContentText(if (options.isQuiet()) "Kommt an. Gerade ist Ruhezeit, deshalb ohne Ton." else "Kommt an. So meldet sich Claude bei dir.")
                .setContentIntent(PendingIntent.getActivity(context, 3, Intent(context, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK), PendingIntent.FLAG_IMMUTABLE)),
        )
    }

    /** The user wants to hear of this chat. */
    private fun wanted(context: Context, chat: String, kind: (Options) -> Boolean) = enabled(context) && context.repo.state.value.options.let { kind(it) && chat !in it.muted }

    private fun base(context: Context, channel: String) = NotificationCompat.Builder(context, channel).setSmallIcon(R.drawable.ic_notification).setColor(COLOR)
        .setCategory(NotificationCompat.CATEGORY_MESSAGE).setPriority(NotificationCompat.PRIORITY_HIGH).setAutoCancel(true)

    private fun post(context: Context, tag: String, id: Int, notification: NotificationCompat.Builder) = try {
        NotificationManagerCompat.from(context).notify(tag, id, notification.build())
    } catch (_: SecurityException) {
        // Permission was withdrawn between the check and here.
    }

    fun enabled(context: Context) = NotificationManagerCompat.from(context).areNotificationsEnabled()

    fun clear(context: Context, chat: String) = NotificationManagerCompat.from(context).cancel(chat, ID)

    fun clearAll(context: Context) = NotificationManagerCompat.from(context).cancelAll()

    fun clearAsk(context: Context, ask: String) = NotificationManagerCompat.from(context).cancel(ask, ASK_ID)

    /** Removes the notifications of all prompts that are not in [open]. */
    fun keepAsks(context: Context, open: Set<String>) {
        val manager = NotificationManagerCompat.from(context)
        manager.activeNotifications.filter { it.id == ASK_ID && it.tag !in open }.forEach { manager.cancel(it.tag, ASK_ID) }
    }

    fun showAsk(context: Context, chat: String, title: String, ask: Ask) =
        showAsk(
            context, chat, title, ask.id, if (ask.kind == AskKind.Permission) ask.tool else null,
            when (ask.kind) {
                AskKind.Permission -> listOf(ask.title, ask.body).filter { it.isNotEmpty() }.joinToString("\n")
                AskKind.Plan -> plain(ask.body)
                AskKind.Question -> ask.questions.joinToString("\n") { q -> q.question + q.options.joinToString("") { "\n•  ${it.label}" } }
            },
            heading = if (ask.kind == AskKind.Plan) "Claude hat einen Plan" else "Claude fragt dich",
        )

    /** A prompt. [tool] is null for plans and questions, which are answered in the app. [note] says why an answer did not get through. */
    fun showAsk(context: Context, chat: String, title: String, ask: String, tool: String?, text: String, note: String? = null, heading: String = "") {
        if (!wanted(context, chat, Options::asks)) return
        val options = context.repo.state.value.options
        fun answer(allow: Boolean) = PendingIntent.getBroadcast(
            context, 2,
            Intent(context, AskReceiver::class.java).setData("ask:$ask/$allow".toUri()).putExtra(EXTRA_CHAT, chat).putExtra(EXTRA_TITLE, title)
                .putExtra(EXTRA_ASK, ask).putExtra(EXTRA_TOOL, tool).putExtra(EXTRA_TEXT, text).putExtra(EXTRA_ALLOW, allow),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )
        // Whoever picks up a locked phone must not be able to answer.
        fun action(label: String, allow: Boolean) =
            NotificationCompat.Action.Builder(if (allow) R.drawable.ic_check else R.drawable.ic_close, label, answer(allow))
                .setAuthenticationRequired(true).setShowsUserInterface(false).build()
        // Nobody should allow what they cannot see.
        val open = tool != null && options.preview
        val shown = listOfNotNull(note, if (options.preview) text else "Tippe, um es dir anzusehen.").joinToString("\n")
        post(
            context, ask, ASK_ID,
            base(context, ASK_CHANNEL)
                .setContentTitle(if (tool == null) heading else if (options.preview) "$tool erlauben?" else "Claude braucht deine Erlaubnis")
                .setContentText(shown).setSubText(title).setStyle(NotificationCompat.BigTextStyle().bigText(shown))
                .setSilent(options.isQuiet()).setContentIntent(openChat(context, chat))
                .apply { if (open) addAction(action("Ablehnen", false)).addAction(action("Erlauben", true)) },
        )
    }

    // Without distinct data, Android would treat the intents of all chats as the same one.
    private fun openChat(context: Context, chat: String) = PendingIntent.getActivity(
        context, 0,
        Intent(context, MainActivity::class.java).setData("chat:$chat".toUri()).putExtra(EXTRA_CHAT, chat).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
        PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
    )

    /** One notification per chat. The chat's title stands where a messenger shows the sender. */
    fun show(context: Context, chat: String, title: String, messages: List<Message>, silent: Boolean = false) {
        if (messages.isEmpty() || !wanted(context, chat, Options::answers)) return
        val options = context.repo.state.value.options
        val me = Person.Builder().setName("Du").build()
        val claude = Person.Builder().setName(title).setKey(chat).setImportant(true)
            .setIcon(IconCompat.createWithBitmap(avatar(context))).build()
        val style = NotificationCompat.MessagingStyle(me)
        messages.takeLast(8).forEach { m ->
            val sender = if (m.fromClaude) claude else null
            if (!options.preview) {
                if (m.fromClaude) style.addMessage("Neue Antwort", m.at, sender)
                return@forEach
            }
            val picture = m.file?.takeIf { it.isPicture }?.let(context.repo.files::path)?.takeIf { it.isFile }
            if (picture != null) {
                style.addMessage(
                    NotificationCompat.MessagingStyle.Message("📷 Bild", m.at, sender)
                        .setData(m.file.type, context.repo.files.uri(picture)),
                )
            }
            // Android shows a picture instead of its text, so the text gets its own line. Below, or it gets cut off.
            if (picture == null || m.text.isNotBlank()) style.addMessage(m.summary, m.at, sender)
        }

        // Mutable because the system adds the typed reply to it. The target is our own class.
        val reply = PendingIntent.getBroadcast(
            context, 1,
            Intent(context, ReplyReceiver::class.java).setData("chat:$chat".toUri()).putExtra(EXTRA_CHAT, chat).putExtra(EXTRA_TITLE, title),
            PendingIntent.FLAG_MUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )
        post(
            context, chat, ID,
            base(context, CHANNEL).setStyle(style).setSilent(options.isQuiet()).setContentIntent(openChat(context, chat)).setOnlyAlertOnce(silent)
                .addAction(
                    NotificationCompat.Action.Builder(R.drawable.ic_send, "Antworten", reply)
                        .addRemoteInput(RemoteInput.Builder(KEY_REPLY).setLabel("Nachricht an Claude").build())
                        .setSemanticAction(NotificationCompat.Action.SEMANTIC_ACTION_REPLY)
                        // What is written here makes Claude do things on the PC, so not from a locked phone.
                        .setAuthenticationRequired(true)
                        .setShowsUserInterface(false)
                        .build(),
                ),
        )
    }

    private fun avatar(context: Context): Bitmap {
        val size = 128
        return createBitmap(size, size).also { bitmap ->
            val canvas = Canvas(bitmap)
            canvas.drawCircle(64f, 64f, 64f, Paint(Paint.ANTI_ALIAS_FLAG).apply { color = 0xFF1F1E25.toInt() })
            ContextCompat.getDrawable(context, R.drawable.ic_clawd)!!.apply {
                setBounds(22, 37, 106, 91)
                draw(canvas)
            }
        }
    }
}

class ReplyReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val text = RemoteInput.getResultsFromIntent(intent)?.getCharSequence(Notifications.KEY_REPLY)?.toString()
        if (text.isNullOrBlank()) return
        val chat = intent.getStringExtra(Notifications.EXTRA_CHAT) ?: return
        val title = intent.getStringExtra(Notifications.EXTRA_TITLE) ?: return
        val repo = context.repo
        // Posting again with the reply in it is what ends the "sending" spinner.
        val sent = Message(0, false, text, System.currentTimeMillis(), "")
        val now = repo.state.value
        Notifications.show(context, chat, title, now.talk(chat).unread(now.chat(chat)) + sent, silent = true)
        val pending = goAsync()
        // An unsent reply stays in the outbox and goes out on the next sync.
        val work = repo.scope.launch {
            repo.send(chat, text)
            repo.markRead(chat)
        }
        repo.scope.launch {
            // The network call itself cannot be interrupted, so only the wait is limited.
            withTimeoutOrNull(8_000) { work.join() }
            pending.finish()
        }
    }
}

/** Allow or Deny, tapped in the notification. */
class AskReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        fun extra(name: String) = intent.getStringExtra(name)
        val chat = extra(Notifications.EXTRA_CHAT) ?: return
        val ask = extra(Notifications.EXTRA_ASK) ?: return
        val allow = intent.getBooleanExtra(Notifications.EXTRA_ALLOW, false)
        val repo = context.repo
        val pending = goAsync()
        repo.scope.launch {
            // Android gives a receiver about ten seconds.
            val sent = withTimeoutOrNull(8_000) { repo.answer(chat, ask, allow) } ?: false
            if (!sent) {
                Notifications.showAsk(
                    context, chat, extra(Notifications.EXTRA_TITLE).orEmpty(), ask, extra(Notifications.EXTRA_TOOL).orEmpty(),
                    extra(Notifications.EXTRA_TEXT).orEmpty(), note = "Nicht gesendet. Prüf deine Verbindung und versuch es nochmal.",
                )
            }
            pending.finish()
        }
    }
}
