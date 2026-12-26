package me.hezy.connect

import android.app.Service
import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.net.Uri
import android.os.Build
import android.os.IBinder
import android.os.PowerManager
import android.os.StatFs
import android.provider.MediaStore
import android.webkit.MimeTypeMap
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat
import androidx.core.content.edit
import androidx.core.net.toUri
import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.nio.ByteBuffer
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicLong
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.sync.withPermit
import kotlinx.coroutines.withContext
import org.json.JSONObject

/** How far a file from the PC is. */
sealed interface Load {
    data class Running(val name: String, val done: Long, val total: Long) : Load {
        val part get() = if (total > 0) (done.toFloat() / total).coerceIn(0f, 1f) else 0f
    }

    /** It is on the phone. [at]: when it was last changed on the PC, so a newer one can be told apart. */
    data class Done(val uri: Uri, val at: Long) : Load

    data class Failed(val why: String) : Load
}

/** Loads files from the PC into the phone's gallery and Downloads folder. They come in parts, several at the same time. */
class Downloads(private val context: Context, private val repo: Repo) {
    private val prefs = context.getSharedPreferences("downloads", Context.MODE_PRIVATE)
    private val _all = MutableStateFlow(stored())

    /** By path on the PC. */
    val all: StateFlow<Map<String, Load>> = _all

    private val jobs = ConcurrentHashMap<String, Job>()

    /** Something is on its way. */
    val busy get() = _all.value.values.any { it is Load.Running }

    /** Across all files, because the line does not get wider with more of them. */
    private val lanes = Semaphore(4)

    private fun stored(): Map<String, Load> = runCatching {
        val json = JSONObject(prefs.getString("done", null) ?: "{}")
        json.keys().asSequence().associateWith { path -> json.getJSONObject(path).let { Load.Done(it.getString("uri").toUri(), it.getLong("at")) } }
    }.getOrDefault(emptyMap())

    private fun keep() {
        val done = _all.value.entries.mapNotNull { (path, load) -> (load as? Load.Done)?.let { path to it } }.takeLast(300)
        prefs.edit { putString("done", JSONObject(done.associate { (path, load) -> path to JSONObject().put("uri", load.uri.toString()).put("at", load.at) }).toString()) }
    }

    private fun set(path: String, load: Load?) = _all.update { if (load == null) it - path else it - path + (path to load) }

    fun start(chat: String, file: PcFile) {
        if (jobs[file.path]?.isActive == true) return
        set(file.path, Load.Running(file.name, 0, file.size))
        DownloadService.start(context)
        lateinit var job: Job
        job = repo.scope.launch(start = kotlinx.coroutines.CoroutineStart.LAZY) {
            val end = try {
                fetch(chat, file)
            } catch (e: CancellationException) {
                throw e
            } catch (e: IOException) {
                Load.Failed(repo.reason(e))
            } catch (_: Exception) {
                Load.Failed("Die Datei ließ sich auf dem Handy nicht speichern.")
            }
            // Cancelled and started again in the meantime.
            if (jobs[file.path] !== job) return@launch
            set(file.path, end)
            keep()
            if (!repo.visible) Notifications.loaded(context, chat, file, end)
        }
        jobs[file.path] = job
        job.start()
    }

    fun cancel(path: String) {
        jobs.remove(path)?.cancel()
        set(path, null)
    }

    fun cancelAll() = jobs.keys.toList().forEach { if (_all.value[it] is Load.Running) cancel(it) }

    /** Whether the file is still on the phone. Someone may have deleted it there, and then the PC has to send it again. */
    suspend fun has(path: String): Boolean {
        val load = _all.value[path] as? Load.Done ?: return false
        if (withContext(Dispatchers.IO) { runCatching { context.contentResolver.openFileDescriptor(load.uri, "r")!!.close() }.isSuccess }) return true
        if (_all.value[path] === load) {
            set(path, null)
            keep()
        }
        return false
    }

    suspend fun checkAll() = _all.value.keys.forEach { has(it) }

    private suspend fun fetch(chat: String, asked: PcFile): Load.Done = withContext(Dispatchers.IO) {
        // It may have changed since the chat showed it.
        val (file, size) = repo.offer(chat, asked.path)
        val free = StatFs(context.filesDir.path).availableBytes
        if (free < file.size + 200_000_000) throw Repo.Refused("Auf deinem Handy ist dafür zu wenig Platz.")
        val target = place(file)
        try {
            (context.contentResolver.openFileDescriptor(target, "rw") ?: throw IOException("No place to save to")).use { open ->
                FileOutputStream(open.fileDescriptor).channel.use { out ->
                    val done = AtomicLong()
                    coroutineScope {
                        for (n in 0..((file.size - 1) / size).toInt()) launch {
                            lanes.withPermit {
                                val bytes = ByteBuffer.wrap(part(file, n, minOf(size.toLong(), file.size - n.toLong() * size).toInt()))
                                val length = bytes.remaining()
                                while (bytes.hasRemaining()) out.write(bytes, n.toLong() * size + bytes.position())
                                val now = done.addAndGet(length.toLong())
                                _all.update { all ->
                                    val before = all[asked.path] as? Load.Running ?: return@update all
                                    all + (asked.path to Load.Running(file.name, maxOf(before.done, now), file.size))
                                }
                            }
                        }
                    }
                }
            }
            if (Build.VERSION.SDK_INT >= 29) context.contentResolver.update(target, ContentValues().apply { put(MediaStore.MediaColumns.IS_PENDING, 0) }, null, null)
            Load.Done(target, maxOf(file.at, asked.at))
        } catch (e: Throwable) {
            withContext(NonCancellable) { runCatching { context.contentResolver.delete(target, null, null) } }
            throw e
        }
    }

    /** Asks again when a part got lost on the way. */
    private suspend fun part(file: PcFile, n: Int, length: Int): ByteArray {
        var tries = 0
        while (true) {
            try {
                val bytes = repo.part(file, n) ?: break
                if (bytes.size == length) return bytes
                throw IOException("Part $n is incomplete")
            } catch (e: IOException) {
                if (++tries == 4) throw e
            }
            delay(1000L shl tries)
        }
        throw Repo.Refused("Die Datei hat sich auf dem PC gerade geändert. Versuch es gleich nochmal.")
    }

    /** An empty file where the phone keeps such things. Others see it once it is complete. */
    private fun place(file: PcFile): Uri {
        if (Build.VERSION.SDK_INT < 29) {
            val own = File(context.filesDir, "files/${UUID.randomUUID()}/${file.name}")
            own.parentFile!!.mkdirs()
            own.createNewFile()
            return repo.files.uri(own)
        }
        // Android puts another ending behind the name when it does not know this one for the type.
        val type = MimeTypeMap.getSingleton().getMimeTypeFromExtension(file.name.substringAfterLast('.', "").lowercase()) ?: "application/octet-stream"
        fun put(into: Uri, folder: String) = context.contentResolver.insert(into, ContentValues().apply {
            put(MediaStore.MediaColumns.DISPLAY_NAME, file.name)
            put(MediaStore.MediaColumns.MIME_TYPE, type)
            put(MediaStore.MediaColumns.RELATIVE_PATH, "$folder/Claude Connect")
            put(MediaStore.MediaColumns.IS_PENDING, 1)
        })
        val media = runCatching {
            when (type.substringBefore('/')) {
                "video" -> put(MediaStore.Video.Media.EXTERNAL_CONTENT_URI, "Movies")
                "image" -> put(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, "Pictures")
                "audio" -> put(MediaStore.Audio.Media.EXTERNAL_CONTENT_URI, "Music")
                else -> null
            }
        }.getOrNull()
        return media ?: put(MediaStore.Downloads.EXTERNAL_CONTENT_URI, "Download") ?: throw IOException("No place to save to")
    }
}

/** Keeps downloads going while the app is not on screen, and shows how far they are. */
class DownloadService : Service() {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main)
    private var awake: PowerManager.WakeLock? = null
    private var watching: Job? = null
    private var newest = 0

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        newest = startId
        if (intent?.action == CANCEL) repo.downloads.cancelAll()
        val type = if (Build.VERSION.SDK_INT >= 29) ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC else 0
        try {
            ServiceCompat.startForeground(this, Notifications.LOADING_ID, Notifications.loading(this, running()), type)
        } catch (_: RuntimeException) {
            // Not allowed right now. The download goes on as long as Android lets the app live.
            stopSelf()
            return START_NOT_STICKY
        }
        if (awake == null) awake = getSystemService(PowerManager::class.java).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "connect:download").apply { acquire(3_600_000) }
        if (watching == null) watching = scope.launch {
            repo.downloads.all.collect {
                val now = running()
                if (now.isEmpty()) stopSelfResult(newest) else Notifications.showLoading(this@DownloadService, now)
                delay(400)
            }
        }
        return START_NOT_STICKY
    }

    private fun running() = repo.downloads.all.value.values.filterIsInstance<Load.Running>()

    /** Android ends this kind of work after six hours. */
    override fun onTimeout(startId: Int, fgsType: Int) = stopSelf()

    override fun onDestroy() {
        scope.cancel()
        awake?.takeIf { it.isHeld }?.release()
    }

    companion object {
        const val CANCEL = "cancel"

        fun start(context: Context) {
            runCatching { ContextCompat.startForegroundService(context, Intent(context, DownloadService::class.java)) }
        }
    }
}
