package me.hezy.connect

import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageInfo
import android.content.pm.PackageInstaller
import android.content.pm.PackageManager
import android.os.Build
import android.provider.Settings
import android.widget.Toast
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.platform.LocalContext
import androidx.core.content.edit
import androidx.core.net.toUri
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import java.io.File
import java.io.IOException
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/** Brings a new version of the app onto the phone without the way through the browser. Android asks before it installs anything. */
class Updater(private val context: Context, private val repo: Repo, private val source: suspend () -> Api) {
    /** How much is loaded, from 0 to 1. Null while nothing is on its way. */
    private val _progress = MutableStateFlow<Float?>(null)
    val progress: StateFlow<Float?> = _progress

    /** Android only lets an app install something after the user has allowed that once. */
    private val allowed get() = context.packageManager.canRequestPackageInstalls()

    fun start(from: Context) {
        if (_progress.value != null) return
        if (!allowed) {
            Toast.makeText(from, "Schalte das einmal an und tipp dann nochmal auf „Laden“", Toast.LENGTH_LONG).show()
            from.startActivity(Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, "package:${context.packageName}".toUri()))
            return
        }
        _progress.value = 0f
        repo.scope.launch {
            try {
                val file = File(context.cacheDir, "update.apk")
                source().newestApp(file) { _progress.value = it }
                check(file)
                install(file)
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                repo.say(if (e is Unwanted) e.message!! else "Das Update ließ sich nicht laden. Prüf deine Verbindung und versuch es nochmal.")
            } finally {
                _progress.value = null
            }
        }
    }

    private class Unwanted(message: String) : IOException(message)

    /** Android refuses a stranger's app as well. Here it can be said in plain words, and before anything is asked. */
    @Suppress("DEPRECATION")
    private fun check(file: File) {
        val manager = context.packageManager
        val flag = if (Build.VERSION.SDK_INT >= 28) PackageManager.GET_SIGNING_CERTIFICATES else PackageManager.GET_SIGNATURES
        fun signers(p: PackageInfo?) = (if (Build.VERSION.SDK_INT >= 28) p?.signingInfo?.apkContentsSigners else p?.signatures).orEmpty().map { it.toCharsString() }.toSet()
        val next = manager.getPackageArchiveInfo(file.path, flag)
        val mine = manager.getPackageInfo(context.packageName, flag)
        if (next?.packageName != context.packageName || signers(next).isEmpty() || signers(next) != signers(mine)) throw Unwanted("Das Update ist nicht echt. Es wurde nicht installiert.")
        val code = if (Build.VERSION.SDK_INT >= 28) next!!.longVersionCode else next!!.versionCode.toLong()
        if (code <= BuildConfig.VERSION_CODE) throw Unwanted("Du hast schon die neueste Version.")
    }

    private suspend fun install(file: File) = withContext(Dispatchers.IO) {
        val installer = context.packageManager.packageInstaller
        installer.mySessions.forEach { runCatching { installer.abandonSession(it.sessionId) } }
        val params = PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL).apply {
            setAppPackageName(context.packageName)
            setSize(file.length())
            // From the second time on, Android need not ask any more.
            if (Build.VERSION.SDK_INT >= 31) setRequireUserAction(PackageInstaller.SessionParams.USER_ACTION_NOT_REQUIRED)
        }
        installer.openSession(installer.createSession(params)).use { session ->
            session.openWrite("app", 0, file.length()).use { output ->
                file.inputStream().use { it.copyTo(output) }
                session.fsync(output)
            }
            val done = PendingIntent.getBroadcast(context, 6, Intent(context, UpdateReceiver::class.java), PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_MUTABLE)
            // Android ends the app for this, so the new version has to say that it is there.
            context.getSharedPreferences("update", Context.MODE_PRIVATE).edit(commit = true) { putBoolean("running", true) }
            session.commit(done.intentSender)
        }
        file.delete()
    }
}

/** Hears from Android how the installation goes. */
class UpdateReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        when (intent.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE)) {
            PackageInstaller.STATUS_PENDING_USER_ACTION -> {
                @Suppress("DEPRECATION")
                val question = if (Build.VERSION.SDK_INT >= 33) intent.getParcelableExtra(Intent.EXTRA_INTENT, Intent::class.java) else intent.getParcelableExtra(Intent.EXTRA_INTENT)
                question?.let { runCatching { context.startActivity(it.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) } }
            }
            PackageInstaller.STATUS_SUCCESS, PackageInstaller.STATUS_FAILURE_ABORTED -> {}
            else -> context.repo.say("Android hat das Update nicht installiert: ${intent.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE).orEmpty().take(120)}")
        }
    }
}

/** Runs in the new version right after it was installed. */
class UpdatedReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action != Intent.ACTION_MY_PACKAGE_REPLACED) return
        val prefs = context.getSharedPreferences("update", Context.MODE_PRIVATE)
        // Someone who installed it another way is looking at it anyway.
        if (!prefs.getBoolean("running", false)) return
        prefs.edit { clear() }
        Notifications.updated(context)
    }
}

@Composable
fun UpdateBanner(repo: Repo, version: String) {
    val context = LocalContext.current
    val progress by repo.updater.progress.collectAsStateWithLifecycle()
    val now = progress
    Banner(if (now == null) "Version $version ist da." else "Version $version wird geladen… ${(now * 100).toInt()} %", if (now == null) "Laden" else "") { repo.updater.start(context) }
}
