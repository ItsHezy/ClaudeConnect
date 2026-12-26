package me.hezy.connect

import android.Manifest
import android.content.Intent
import android.graphics.Color
import android.os.Build
import android.os.Bundle
import android.view.WindowManager
import androidx.activity.ComponentActivity
import androidx.activity.SystemBarStyle
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveableStateHolder
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LifecycleResumeEffect
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.repeatOnLifecycle
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.launch

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        // Always dark, so the bars get light symbols.
        enableEdgeToEdge(SystemBarStyle.dark(Color.TRANSPARENT), SystemBarStyle.dark(Color.TRANSPARENT))
        super.onCreate(savedInstanceState)
        if (savedInstanceState == null) openChat(intent)
        setContent {
            val state by repo.state.collectAsStateWithLifecycle()
            val locked = state.paired && state.options.lock && Lock.shut && remember(Lock.shut) { Lock.possible(this) }
            LaunchedEffect(state.options.lock) { hide(state.options.lock) }
            // Keeps drafts and picked files while the lock screen is up.
            val holder = rememberSaveableStateHolder()
            ConnectTheme(state.options.textSize) {
                Surface(Modifier.fillMaxSize(), color = MaterialTheme.colorScheme.background) {
                    when {
                        !state.paired -> PairScreen(repo, state.notice)
                        locked -> LockScreen()
                        else -> holder.SaveableStateProvider("open") { Conversation(state) }
                    }
                }
            }
        }
    }

    /** A locked app shows nothing among the recent ones either. */
    private fun hide(on: Boolean) {
        if (Build.VERSION.SDK_INT >= 33) setRecentsScreenshotEnabled(!on)
        else if (on) window.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
        else window.clearFlags(WindowManager.LayoutParams.FLAG_SECURE)
    }

    override fun onStart() {
        super.onStart()
        Lock.back(repo.state.value.options)
    }

    override fun onStop() {
        super.onStop()
        // Turning the phone also stops the screen for a moment.
        if (!isChangingConfigurations) Lock.left()
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        openChat(intent)
    }

    /** A tapped notification says which chat it belongs to. Other apps can share something with Claude. */
    private fun openChat(intent: Intent) {
        if (!repo.state.value.paired) return
        intent.getStringExtra(Notifications.EXTRA_CHAT)?.let(repo::open)
        sharedFrom(intent)?.let(repo::receive)
    }

    @Composable
    private fun Conversation(state: AppState) {
        val lifecycle = LocalLifecycleOwner.current.lifecycle
        var allowed by remember { mutableStateOf(Notifications.enabled(this)) }
        val ask = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { allowed = it }

        LaunchedEffect(Unit) {
            if (Build.VERSION.SDK_INT >= 33 && !allowed) ask.launch(Manifest.permission.POST_NOTIFICATIONS)
            lifecycle.repeatOnLifecycle(Lifecycle.State.RESUMED) {
                launch {
                    repo.visible = true
                    repo.scope.launch { repo.downloads.checkAll() }
                    try {
                        awaitCancellation()
                    } finally {
                        repo.visible = false
                    }
                }
                // Push addresses can change, so this renews once per start of the app.
                launch { repo.keepPushAlive() }
                launch {
                    repo.checkUpdate()
                    repo.files.prune()
                }
                launch {
                    // After the first look, so the PC already knows that the app is open. Again whenever the PC has been away.
                    repo.state.map { it.reachable }.distinctUntilChanged().collectLatest {
                        delay(1_500)
                        repo.loadAbout()
                    }
                }
                launch {
                    repo.state.collect {
                        val chat = it.current ?: return@collect
                        if (it.talk(chat).unread(it.chat(chat)).isNotEmpty()) repo.markRead(chat)
                    }
                }
                launch {
                    repo.state.map { it.current }.distinctUntilChanged().collect { chat ->
                        if (chat != null) Notifications.clear(this@MainActivity, chat)
                    }
                }
                repo.follow()
            }
        }
        LifecycleResumeEffect(Unit) {
            allowed = Notifications.enabled(this@MainActivity)
            onPauseOrDispose {}
        }
        ChatScreen(repo, state, notificationsAllowed = allowed)
    }
}
