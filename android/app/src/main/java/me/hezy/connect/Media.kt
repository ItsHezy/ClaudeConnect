package me.hezy.connect

import android.content.ActivityNotFoundException
import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.MediaStore
import android.text.format.Formatter
import android.widget.Toast
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.gestures.detectTransformGestures
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import java.io.IOException
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

private fun problem(e: Exception) =
    if (e is ApiException && e.status == 404) "Nicht mehr auf dem Server" else "Nicht geladen. Tipp für einen neuen Versuch."

/** A picture inside a bubble. Tapping opens it full screen. */
@Composable
fun Picture(a: Attachment, modifier: Modifier = Modifier) {
    val files = LocalContext.current.repo.files
    var image by remember(a.id) { mutableStateOf(files.cachedThumb(a)) }
    var failed by remember(a.id) { mutableStateOf<String?>(null) }
    var tries by remember(a.id) { mutableIntStateOf(0) }
    var open by remember { mutableStateOf(false) }
    LaunchedEffect(a.id, tries) {
        if (image != null) return@LaunchedEffect
        failed = null
        try {
            image = files.thumb(a)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            failed = problem(e)
        }
    }
    val shape = image?.let { it.width.toFloat() / it.height } ?: if (a.w > 0 && a.h > 0) a.w.toFloat() / a.h else 1.33f
    Box(
        modifier.width(260.dp).aspectRatio(shape.coerceIn(0.7f, 2.4f)).clip(RoundedCornerShape(14.dp))
            .background(MaterialTheme.colorScheme.surfaceContainerHigh, RoundedCornerShape(14.dp))
            .clickable(onClickLabel = "Bild öffnen") { if (image != null) open = true else tries++ }
            .semantics { contentDescription = "Bild ${a.name}" },
        contentAlignment = Alignment.Center,
    ) {
        val now = image
        when {
            // Tall screenshots are cut at the bottom, because their top says what they show.
            now != null -> Image(now, null, Modifier.fillMaxSize(), alignment = Alignment.TopCenter, contentScale = ContentScale.Crop)
            failed != null -> Text(
                failed!!, Modifier.padding(16.dp), color = MaterialTheme.colorScheme.onSurfaceVariant, fontSize = 13.sp, textAlign = TextAlign.Center,
            )
            else -> CircularProgressIndicator(Modifier.size(28.dp), color = MaterialTheme.colorScheme.secondary, strokeWidth = 3.dp)
        }
    }
    if (open) Viewer(a) { open = false }
}

@Composable
private fun Viewer(a: Attachment, onClose: () -> Unit) {
    val context = LocalContext.current
    val files = context.repo.files
    val scope = rememberCoroutineScope()
    var image by remember { mutableStateOf<ImageBitmap?>(files.cachedThumb(a)) }
    var zoom by remember { mutableFloatStateOf(1f) }
    var offset by remember { mutableStateOf(Offset.Zero) }
    var box by remember { mutableStateOf(IntSize.Zero) }
    LaunchedEffect(Unit) { runCatching { files.full(a) }.onSuccess { image = it } }

    /** Zooms around [at], which stays under the finger. */
    fun change(at: Offset, pan: Offset, by: Float) {
        val next = (zoom * by).coerceIn(1f, 10f)
        val centre = at - Offset(box.width / 2f, box.height / 2f)
        val moved = (offset - centre) * (next / zoom) + centre + pan
        val limit = Offset(box.width * (next - 1) / 2, box.height * (next - 1) / 2)
        offset = Offset(moved.x.coerceIn(-limit.x, limit.x), moved.y.coerceIn(-limit.y, limit.y))
        zoom = next
    }

    Dialog(onClose, DialogProperties(usePlatformDefaultWidth = false, decorFitsSystemWindows = false)) {
        Box(Modifier.fillMaxSize().background(Color.Black)) {
            Box(
                Modifier.fillMaxSize().onSizeChanged { box = it }
                    .pointerInput(Unit) { detectTransformGestures { at, pan, by, _ -> change(at, pan, by) } }
                    .pointerInput(Unit) { detectTapGestures(onDoubleTap = { change(it, Offset.Zero, if (zoom > 1.1f) 0.01f else 3f) }) },
            ) {
                image?.let {
                    Image(
                        it, "Bild ${a.name}",
                        Modifier.fillMaxSize().graphicsLayer {
                            scaleX = zoom
                            scaleY = zoom
                            translationX = offset.x
                            translationY = offset.y
                        },
                    )
                }
            }
            Row(Modifier.fillMaxWidth().safeDrawingPadding().padding(8.dp), verticalAlignment = Alignment.CenterVertically) {
                ViewerButton(R.drawable.ic_close, "Schließen", onClose)
                Box(Modifier.weight(1f))
                if (Build.VERSION.SDK_INT >= 29) ViewerButton(R.drawable.ic_save, "In der Galerie speichern") { scope.launch { save(context, a) } }
                Box(Modifier.width(8.dp))
                ViewerButton(R.drawable.ic_share, "Teilen") { scope.launch { share(context, a) } }
            }
        }
    }
}

@Composable
private fun ViewerButton(icon: Int, label: String, onClick: () -> Unit) =
    IconButton(onClick, Modifier.size(48.dp).background(Color(0x99000000), CircleShape)) {
        Icon(painterResource(icon), label, tint = Color.White)
    }

/** Any other file inside a bubble. */
@Composable
fun FileChip(a: Attachment, front: Color, modifier: Modifier = Modifier) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var menu by remember { mutableStateOf(false) }
    Box(modifier) {
        Row(
            Modifier.clip(RoundedCornerShape(12.dp)).clickable(onClickLabel = "Datei-Optionen") { menu = true }.padding(vertical = 8.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Box(Modifier.size(42.dp).background(front.copy(alpha = 0.14f), RoundedCornerShape(12.dp)), contentAlignment = Alignment.Center) {
                Icon(painterResource(R.drawable.ic_file), null, Modifier.size(22.dp), tint = front)
            }
            Column(Modifier.padding(start = 10.dp, end = 6.dp)) {
                Text(
                    a.name, color = front, fontSize = 15.sp, lineHeight = 20.sp, fontWeight = FontWeight.Medium,
                    maxLines = 2, overflow = TextOverflow.Ellipsis,
                )
                Text(Formatter.formatShortFileSize(context, a.size), color = front.copy(alpha = 0.75f), fontSize = 12.sp, lineHeight = 16.sp)
            }
        }
        DropdownMenu(menu, { menu = false }, shape = RoundedCornerShape(16.dp)) {
            @Composable
            fun item(label: String, action: suspend (Context, Attachment) -> Unit) = DropdownMenuItem(text = { Text(label) }, onClick = {
                menu = false
                scope.launch { action(context, a) }
            })
            item("Öffnen", ::view)
            if (Build.VERSION.SDK_INT >= 29) item("In Downloads speichern", ::save)
            item("Teilen", ::share)
        }
    }
}

/** Opens a file in another app. */
fun viewIntent(uri: Uri, type: String): Intent = Intent(Intent.ACTION_VIEW).setDataAndType(uri, type).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)

fun toast(context: Context, text: String) = Toast.makeText(context, text, Toast.LENGTH_SHORT).show()

private suspend fun view(context: Context, a: Attachment) = hand(context, a) { viewFile(context, it, a.type) }

fun viewFile(context: Context, uri: Uri, type: String) = try {
    context.startActivity(viewIntent(uri, type))
} catch (_: ActivityNotFoundException) {
    toast(context, "Keine App auf deinem Handy öffnet diese Datei")
} catch (_: SecurityException) {
    toast(context, "Die Datei ist nicht mehr auf dem Handy")
}

private suspend fun share(context: Context, a: Attachment) = hand(context, a) { shareFile(context, it, a.type) }

fun shareFile(context: Context, uri: Uri, type: String) {
    val intent = Intent(Intent.ACTION_SEND).setType(type).putExtra(Intent.EXTRA_STREAM, uri)
        .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
    // Lets the share sheet show a preview, and carries the read permission.
    intent.clipData = android.content.ClipData.newRawUri(null, uri)
    try {
        context.startActivity(Intent.createChooser(intent, null))
    } catch (_: SecurityException) {
        toast(context, "Die Datei ist nicht mehr auf dem Handy")
    }
}

private suspend fun hand(context: Context, a: Attachment, use: (Uri) -> Unit) {
    val files = context.repo.files
    try {
        use(files.uri(files.get(a)))
    } catch (e: IOException) {
        toast(context, if (e is ApiException && e.status == 404) "Nicht mehr auf dem Server" else "Die Datei konnte nicht geladen werden")
    }
}

/** Pictures go to the gallery, everything else to Downloads. Needs no permission from Android 10 on. */
private suspend fun save(context: Context, a: Attachment) {
    if (Build.VERSION.SDK_INT < 29) return
    val done = withContext(Dispatchers.IO) {
        runCatching {
            val file = context.repo.files.get(a)
            val resolver = context.contentResolver
            val values = ContentValues().apply {
                put(MediaStore.MediaColumns.DISPLAY_NAME, a.name)
                put(MediaStore.MediaColumns.MIME_TYPE, a.type)
                put(MediaStore.MediaColumns.RELATIVE_PATH, if (a.isPicture) "Pictures/Claude Connect" else "Download/Claude Connect")
            }
            val into = if (a.isPicture) MediaStore.Images.Media.EXTERNAL_CONTENT_URI else MediaStore.Downloads.EXTERNAL_CONTENT_URI
            val target = resolver.insert(into, values) ?: throw IOException("No place to save to")
            resolver.openOutputStream(target)!!.use { out -> file.inputStream().use { it.copyTo(out) } }
        }.isSuccess
    }
    toast(context, if (!done) "Konnte nicht gespeichert werden" else if (a.isPicture) "In deiner Galerie gespeichert" else "In Downloads gespeichert")
}
