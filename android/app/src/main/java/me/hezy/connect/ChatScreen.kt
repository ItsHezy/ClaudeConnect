package me.hezy.connect

import android.content.Context
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.DrawerValue
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.ModalNavigationDrawer
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberDrawerState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.saveable.rememberSaveableStateHolder
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.zIndex
import kotlinx.coroutines.launch

private enum class Menu { Mode, Model, Context, Usage }

@Composable
fun ChatScreen(repo: Repo, state: AppState, notificationsAllowed: Boolean) {
    val drawer = rememberDrawerState(DrawerValue.Closed)
    val scope = rememberCoroutineScope()
    val focus = LocalFocusManager.current
    // Keeps the draft and scroll position of every chat.
    val holder = rememberSaveableStateHolder()
    val chat = state.chat(state.current)

    var typing by remember(chat?.id) { mutableStateOf(false) } // A command, so its suggestions are needed.
    var panel by rememberSaveable { mutableStateOf(false) }
    var settings by rememberSaveable { mutableStateOf(false) }
    // Opened from the side panel.
    var agent by rememberSaveable(chat?.id) { mutableStateOf<String?>(null) }
    var task by rememberSaveable(chat?.id) { mutableStateOf<String?>(null) }
    var aside by rememberSaveable(chat?.id) { mutableStateOf(false) }
    var menu by rememberSaveable { mutableStateOf<Menu?>(null) }
    var renaming by remember { mutableStateOf<Chat?>(null) }
    var unpairing by remember { mutableStateOf(false) }
    var files by rememberSaveable { mutableStateOf(false) }
    val watched = chat != null && (panel || typing)
    DisposableEffect(chat?.id, watched) {
        if (chat != null) repo.wantPanel(chat.id, watched)
        onDispose { if (chat != null) repo.wantPanel(chat.id, false) }
    }
    val context = LocalContext.current
    val view = LocalView.current
    val awake = state.options.stayAwake && chat?.presence == Presence.Busy
    DisposableEffect(awake) {
        view.keepScreenOn = awake
        onDispose { view.keepScreenOn = false }
    }
    fun putAway(c: Chat) = repo.scope.launch { if (c.own) repo.archive(c.id) else repo.setHidden(c.id, !c.hidden) }

    BackHandler(drawer.isOpen) { scope.launch { drawer.close() } }
    Box(Modifier.fillMaxSize()) {
        ModalNavigationDrawer(
            drawerState = drawer,
            gesturesEnabled = !panel,
            scrimColor = Color.Black.copy(alpha = 0.5f),
            drawerContent = {
                Sidebar(
                    repo, state,
                    onOpen = { id ->
                        focus.clearFocus()
                        repo.open(id)
                        scope.launch { drawer.close() }
                    },
                    onUsage = { menu = Menu.Usage }, onSettings = { settings = true }, onRename = { renaming = it }, onPutAway = { putAway(it) },
                    onMute = { repo.mute(it.id, it.id !in state.options.muted) },
                )
            },
        ) {
            Box(Modifier.fillMaxSize()) {
                // The bars lie above the messages and hide whatever is drawn beyond the list.
                val bar = Modifier.zIndex(1f).background(Pocket.Back)
                Column(Modifier.fillMaxSize().background(Pocket.Back)) {
                    Column(bar) {
                        TopBar(state, chat, onPanel = {
                            focus.clearFocus()
                            panel = true
                        }) {
                            focus.clearFocus()
                            scope.launch { drawer.open() }
                        }
                        Banners(repo, state, notificationsAllowed)
                    }
                    holder.SaveableStateProvider(chat?.id ?: "new") {
                        if (chat == null) NewChat(repo, state, onMode = { menu = Menu.Mode }, onModel = { menu = Menu.Model })
                        else Column(Modifier.fillMaxSize()) {
                            Transcript(
                                chat, state.talk(chat.id), state.events[chat.id].orEmpty(), state.writing?.takeIf { it.chat == chat.id }?.text, state.options.tools, state.link,
                                state.reachable, onTakeOver = { repo.scope.launch { repo.sendNow(chat.id) } }, Modifier.weight(1f),
                            )
                            Column(bar) {
                                AskCard(chat.asks) { ask, allow, picked, always -> repo.scope.launch { repo.answer(chat.id, ask.id, allow, picked, always) } }
                                val info = chat.info
                                state.asides[chat.id]?.lastOrNull()?.let { SideChatLine(it, { aside = true }) { repo.dropAsides(chat.id) } }
                                Composer(
                                    hint = if (chat.asks.any { it.allowed == null && it.kind != AskKind.Permission }) "Eigene Antwort" else "Antworte oder gib eine neue Aufgabe",
                                    controls = Controls(
                                        info?.mode ?: "default", info?.model?.let { id -> state.about?.models?.find { it.id == id.substringBefore('[') }?.name ?: modelName(id) }.orEmpty(),
                                        info?.effort.orEmpty(), info?.fill ?: 0f, { menu = Menu.Mode }, { menu = Menu.Model }, { menu = Menu.Context },
                                    ),
                                    canStop = chat.presence == Presence.Busy, onStop = { repo.scope.launch { repo.stop(chat.id) } },
                                    commands = state.panels[chat.id]?.commands, onCommand = { typing = it }, enterSends = state.options.enterSends, speech = state.options.speech,
                                    onSpeech = { speech -> repo.setOptions { it.copy(speech = speech) } }, given = state.draft, onTaken = repo::draftTaken,
                                    onAside = { question ->
                                        focus.clearFocus()
                                        if (question.isNotEmpty()) repo.aside(chat.id, question)
                                        aside = true
                                    },
                                ) { text, picked -> repo.scope.launch { repo.send(chat.id, text, picked) } }
                            }
                        }
                    }
                }
                if (chat != null) {
                    SidePanel(
                        panel, repo, state, chat,
                        PanelActions(
                            onRename = { renaming = chat },
                            onPutAway = {
                                panel = false
                                putAway(chat)
                            },
                            onModel = { menu = Menu.Model }, onMode = { menu = Menu.Mode }, onContext = { menu = Menu.Context }, onAgent = { agent = it.id }, onTask = { task = it.id },
                            onShare = { scope.launch { shareChat(context, chat, state.talk(chat.id), state.events[chat.id].orEmpty()) } }, onFiles = { files = true },
                        ),
                    ) { panel = false }
                }
            }
        }
        SettingsScreen(settings, repo, state, notificationsAllowed, onUnpair = { unpairing = true }) { settings = false }
    }

    val close = { menu = null }
    val next = state.next
    val onPc = chat?.info?.pc == true
    when (menu) {
        Menu.Mode -> ModeSheet(chat?.info?.mode ?: next.mode, state.about?.modes, onPc, onPick = { mode ->
            if (chat == null) repo.pick { it.copy(mode = mode) } else repo.scope.launch { repo.setUp(chat.id, mode = mode) }
        }, close)
        Menu.Model -> ModelSheet(
            state.about, chat?.info?.model ?: next.model, chat?.info?.effort ?: next.effort, onPc,
            onModel = { model -> if (chat == null) repo.pick { it.copy(model = model) } else repo.scope.launch { repo.setUp(chat.id, model = model) } },
            onEffort = { effort -> if (chat == null) repo.pick { it.copy(effort = effort) } else repo.scope.launch { repo.setUp(chat.id, effort = effort) } }, close,
        )
        Menu.Context -> if (chat != null) ContextSheet(repo, chat, onCompact = { repo.scope.launch { repo.send(chat.id, "/compact") } }, close)
        Menu.Usage -> UsageSheet(repo, close)
        null -> {}
    }
    val shown = state.panels[chat?.id]
    if (chat != null) {
        shown?.agents?.find { it.id == agent }?.let { a -> AgentSheet(repo, chat.id, a, shown.tasks.any { it.id == a.id }) { agent = null } }
        shown?.tasks?.find { it.id == task }?.let { TaskSheet(repo, chat.id, it) { task = null } }
    }
    if (aside && chat != null) SideChat(repo, state, chat) { aside = false }
    renaming?.let { c ->
        NameDialog("Umbenennen", c.title, "Speichern", { renaming = null }) { title ->
            renaming = null
            repo.scope.launch { repo.rename(c.id, title) }
        }
    }
    state.shared?.let { ShareSheet(state, it, repo::takeShared, repo::dropShared) }
    if (unpairing) UnpairDialog(repo) { unpairing = false }
    if (files && chat != null) PcFiles(repo, chat.id) { files = false }
}

@Composable
private fun TopBar(state: AppState, chat: Chat?, onPanel: () -> Unit, onChats: () -> Unit) {
    Row(Modifier.fillMaxWidth().statusBarsPadding().height(56.dp).padding(horizontal = 4.dp), verticalAlignment = Alignment.CenterVertically) {
        Box {
            IconButton(onChats) { Icon(painterResource(R.drawable.ic_menu), "Alle Chats", Modifier.size(22.dp)) }
            if (state.chats.any { (it.unread || it.needsOk) && it.id != chat?.id }) UnreadDot(Modifier.align(Alignment.TopEnd).offset((-9).dp, 11.dp))
        }
        Column(
            Modifier.weight(1f).padding(horizontal = 4.dp).then(if (chat == null) Modifier else Modifier.clip(RoundedCornerShape(8.dp)).clickable(onClickLabel = "Einzelheiten", onClick = onPanel))
                .padding(horizontal = 6.dp, vertical = 4.dp),
        ) {
            Text(
                chat?.title ?: "Neuer Chat", Modifier.semantics { heading() }, fontSize = 16.sp, fontWeight = FontWeight.SemiBold, lineHeight = 21.sp, maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            val about = when (state.link) {
                Link.Connecting -> "Verbinde…"
                Link.Offline -> if (state.online) "Server nicht erreichbar, versuche es weiter" else "Kein Internet auf dem Handy"
                Link.Online -> if (chat == null) "" else listOfNotNull(
                    chat.project.ifEmpty { null }, chat.info?.branch?.ifEmpty { null }, chat.status.takeIf { chat.presence == Presence.Away || chat.needsOk },
                ).joinToString(" · ")
            }
            if (about.isNotEmpty()) {
                Text(about, color = if (state.link == Link.Offline) Pocket.Red else Pocket.Dim, fontSize = 12.5.sp, lineHeight = 16.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
        }
        if (chat != null) IconButton(onPanel) { Icon(painterResource(R.drawable.ic_panel), "Umgebung und Änderungen", Modifier.size(22.dp), tint = Pocket.Dim) }
    }
}

@Composable
private fun Banners(repo: Repo, state: AppState, notificationsAllowed: Boolean) {
    val context = LocalContext.current
    when {
        state.notice != null -> Banner(state.notice, "OK", repo::dismissNotice)
        !notificationsAllowed -> Banner("Benachrichtigungen sind aus, du bekommst nichts mit.", "Einschalten", context::openNotificationSettings)
        state.pushFailed -> Banner("Push geht gerade nicht. Neues kommt nur an, solange die App offen ist.", "Nochmal", repo::registerPush)
        state.update != null -> UpdateBanner(repo, state.update)
    }
}

@Composable
fun Banner(text: String, action: String, onClick: () -> Unit) = Row(
    Modifier.fillMaxWidth().padding(horizontal = 10.dp, vertical = 4.dp).clip(RoundedCornerShape(12.dp)).background(Color(0xFF3A2A20), RoundedCornerShape(12.dp)).padding(start = 14.dp, end = 4.dp),
    verticalAlignment = Alignment.CenterVertically,
) {
    Text(text, Modifier.weight(1f).padding(vertical = 10.dp), color = Color(0xFFF3DCCB), fontSize = 14.sp, lineHeight = 19.sp)
    TextButton(onClick) { Text(action, color = Pocket.AccentText, fontWeight = FontWeight.SemiBold) }
}
