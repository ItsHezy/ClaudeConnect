package me.hezy.connect

import android.content.ContentResolver
import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.ImageDecoder
import android.net.Uri
import android.os.Build
import android.provider.OpenableColumns
import android.util.LruCache
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap
import androidx.core.content.FileProvider
import androidx.core.graphics.createBitmap
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.IOException
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import kotlin.math.max
import kotlin.math.min
import kotlin.math.sqrt
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext

/** The phone's own copies of pictures and files. The server deletes its copies after 30 days. */
class FileStore(private val context: Context, private val api: () -> Api?) {
    private val root = File(context.filesDir, "files")
    private val locks = ConcurrentHashMap<String, Mutex>()
    private val thumbs = object : LruCache<String, ImageBitmap>(48_000_000) {
        override fun sizeOf(key: String, value: ImageBitmap) = value.width * value.height * 4
    }

    // Only harmless characters, because the name comes from the other side.
    fun path(a: Attachment) =
        File(root, "${a.id}/${a.name.replace(Regex("""[^\p{L}\p{N}._ ()-]"""), "_").trimStart('.').takeLast(100).ifEmpty { "file" }}")

    /** Returns the local copy and downloads it first when there is none. */
    suspend fun get(a: Attachment): File = locks.getOrPut(a.id) { Mutex() }.withLock {
        val file = path(a)
        if (file.isFile) return file
        val bytes = (api() ?: throw IOException("Nicht gekoppelt")).download(a.id)
        store(file, bytes)
        file
    }

    private suspend fun store(file: File, bytes: ByteArray) = withContext(Dispatchers.IO) {
        file.parentFile!!.mkdirs()
        val next = File(file.parentFile, "${file.name}.new")
        next.writeBytes(bytes)
        next.renameTo(file)
    }

    fun uri(file: File): Uri = FileProvider.getUriForFile(context, "${context.packageName}.files", file)

    fun cachedThumb(a: Attachment): ImageBitmap? = thumbs[a.id]

    suspend fun thumb(a: Attachment): ImageBitmap {
        thumbs[a.id]?.let { return it }
        val file = get(a)
        return withContext(Dispatchers.IO) { decode(file, 1_500_000).asImageBitmap() }.also { thumbs.put(a.id, it) }
    }

    suspend fun full(a: Attachment): ImageBitmap {
        val file = get(a)
        return withContext(Dispatchers.IO) { decode(file, 12_000_000).asImageBitmap() }
    }

    suspend fun preview(uri: Uri): ImageBitmap? = withContext(Dispatchers.IO) {
        runCatching { decode(uri, 60_000).asImageBitmap() }.getOrNull()
    }

    /** Copies something the user picked. Pictures are made smaller on the way. */
    suspend fun import(uri: Uri): Attachment = withContext(Dispatchers.IO) {
        val resolver = context.contentResolver
        var name = nameOf(uri)
        var type = resolver.getType(uri)?.takeIf { TYPE.matches(it) } ?: "application/octet-stream"
        val picture = if (type.startsWith("image/") && type != "image/gif") runCatching { decode(uri, 4_000_000) }.getOrNull() else null
        val bytes = if (picture != null) {
            name = name.substringBeforeLast('.') + ".jpg"
            type = "image/jpeg"
            ByteArrayOutputStream().also { picture.onWhite().compress(Bitmap.CompressFormat.JPEG, 85, it) }.toByteArray()
        } else {
            resolver.read(uri, MAX_BYTES + 1)
        }
        if (bytes.isEmpty()) throw IOException("„$name“ ist leer.")
        if (bytes.size > MAX_BYTES) throw IOException("„$name“ ist größer als 3 MB und kann nicht gesendet werden.")
        val a = Attachment(
            UUID.randomUUID().toString(), name.takeLast(120), type, bytes.size.toLong(), picture?.width ?: 0, picture?.height ?: 0,
        )
        store(path(a), bytes)
        a
    }

    fun nameOf(uri: Uri): String = runCatching {
        context.contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use {
            if (it.moveToFirst()) it.getString(0) else null
        }
    }.getOrNull()?.trim()?.ifEmpty { null } ?: "file"

    private fun ContentResolver.read(uri: Uri, limit: Int): ByteArray {
        val input = openInputStream(uri) ?: throw IOException("Diese Datei lässt sich nicht öffnen.")
        return input.use {
            val out = ByteArrayOutputStream()
            val buffer = ByteArray(64 * 1024)
            while (out.size() < limit) {
                val n = it.read(buffer)
                if (n < 0) break
                out.write(buffer, 0, n)
            }
            out.toByteArray()
        }
    }

    /** Where the camera app puts the next photo. */
    fun cameraUri(): Uri {
        val dir = File(context.cacheDir, "camera").apply { mkdirs() }
        dir.listFiles()?.forEach { if (System.currentTimeMillis() - it.lastModified() > 86_400_000) it.delete() }
        return uri(File(dir, "Foto ${System.currentTimeMillis()}.jpg"))
    }

    /** Drops the oldest copies once they take more than 300 MB. */
    suspend fun prune() = withContext(Dispatchers.IO) {
        val dirs = root.listFiles().orEmpty().sortedByDescending { it.lastModified() }
        var total = 0L
        for (dir in dirs) {
            total += dir.listFiles().orEmpty().sumOf { it.length() }
            if (total > 300_000_000) dir.deleteRecursively()
        }
    }

    fun size(): Long = root.walkTopDown().filter { it.isFile }.sumOf { it.length() }

    fun clear() {
        root.deleteRecursively()
        thumbs.evictAll()
    }

    private fun scale(w: Int, h: Int, maxPixels: Int) =
        min(1.0, min(sqrt(maxPixels.toDouble() / (w.toDouble() * h)), 8000.0 / max(w, h)))

    private fun decode(file: File, maxPixels: Int) =
        if (Build.VERSION.SDK_INT >= 28) decode(ImageDecoder.createSource(file), maxPixels) else decodeOld(maxPixels) { file.inputStream() }

    private fun decode(uri: Uri, maxPixels: Int) =
        if (Build.VERSION.SDK_INT >= 28) decode(ImageDecoder.createSource(context.contentResolver, uri), maxPixels)
        else decodeOld(maxPixels) { context.contentResolver.openInputStream(uri)!! }

    @androidx.annotation.RequiresApi(28)
    private fun decode(source: ImageDecoder.Source, maxPixels: Int): Bitmap =
        ImageDecoder.decodeBitmap(source) { decoder, info, _ ->
            val (w, h) = info.size.width to info.size.height
            val s = scale(w, h, maxPixels)
            if (s < 1) decoder.setTargetSize(max(1, (w * s).toInt()), max(1, (h * s).toInt()))
            decoder.allocator = ImageDecoder.ALLOCATOR_SOFTWARE
        }

    private fun decodeOld(maxPixels: Int, open: () -> java.io.InputStream): Bitmap {
        val options = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        open().use { BitmapFactory.decodeStream(it, null, options) }
        if (options.outWidth <= 0) throw IOException("Not a picture")
        options.inSampleSize = max(1, (1 / scale(options.outWidth, options.outHeight, maxPixels)).toInt())
        options.inJustDecodeBounds = false
        return open().use { BitmapFactory.decodeStream(it, null, options) } ?: throw IOException("Not a picture")
    }

    /** JPEG has no transparency and would turn it black. */
    private fun Bitmap.onWhite(): Bitmap {
        if (!hasAlpha()) return this
        return createBitmap(width, height).also {
            it.eraseColor(Color.WHITE)
            Canvas(it).drawBitmap(this, 0f, 0f, null)
        }
    }

    private companion object {
        const val MAX_BYTES = 3_000_000
        val TYPE = Regex("""[\w.+-]{1,60}/[\w.+-]{1,80}""")
    }
}
