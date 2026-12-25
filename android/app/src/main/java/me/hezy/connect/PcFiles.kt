package me.hezy.connect

import android.content.Context
import android.net.Uri
import android.os.Build
import android.text.format.Formatter
import android.util.Size
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import java.io.IOException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/** What the phone has of [file]. One that is older than the file on the PC does not count. */
@Composable
private fun loadOf(file: PcFile): Load? {
    val downloads = LocalContext.current.repo.downloads
    val load by remember(file.path) { downloads.all.map { it[file.path] }.distinctUntilChanged() }.collectAsState(downloads.all.value[file.path])
    LaunchedEffect(file.path, load is Load.Done) { downloads.has(file.path) }
    return load.takeUnless { it is Load.Done && it.at < file.at }
}

/** Hands a file that is on the phone to another app. When it was deleted in the meantime, the next tap loads it again. */
private fun use(context: Context, file: PcFile, load: Load.Done, how: (Context, Uri, String) -> Unit) {
    context.repo.scope.launch(Dispatchers.Main) {
        if (context.repo.downloads.has(file.path)) how(context, load.uri, file.type) else toast(context, "Die Datei ist nicht mehr auf dem Handy. Tipp nochmal, um sie zu laden.")
    }
}

private fun iconOf(file: PcFile) = if (file.isVideo || file.type.startsWith("audio/")) R.drawable.ic_play else R.drawable.ic_file

/** Loading, stopping or sharing, depending on how far the file is. */
@Composable
private fun LoadButton(file: PcFile, load: Load?, onStart: () -> Unit) {
    val context = LocalContext.current
    when (load) {
        is Load.Running -> IconButton({ context.repo.downloads.cancel(file.path) }) {
            Box(contentAlignment = Alignment.Center) {
                if (load.done == 0L) CircularProgressIndicator(Modifier.size(30.dp), color = Pocket.Spark, trackColor = Pocket.CardEdge, strokeWidth = 2.5.dp)
                else CircularProgressIndicator({ load.part }, Modifier.size(30.dp), color = Pocket.Spark, trackColor = Pocket.CardEdge, strokeWidth = 2.5.dp, gapSize = 0.dp)
                Icon(painterResource(R.drawable.ic_close), "Abbrechen", Modifier.size(12.dp), tint = Pocket.Text)
            }
        }
        is Load.Done -> IconButton({ use(context, file, load, ::shareFile) }) { Icon(painterResource(R.drawable.ic_share), "Teilen", Modifier.size(19.dp), tint = Pocket.Dim) }
        else -> IconButton(onStart) { Icon(painterResource(R.drawable.ic_save), "Aufs Handy laden", Modifier.size(20.dp), tint = Pocket.Text) }
    }
}

/** "13,8 MB", and what there is to say about it. */
@Composable
private fun about(file: PcFile, load: Load?, more: String = ""): String {
    val context = LocalContext.current
    fun size(n: Long) = Formatter.formatShortFileSize(context, n)
    return when (load) {
        is Load.Running -> if (load.done == 0L) "${size(load.total)} · Hole sie vom PC…" else "${size(load.done)} von ${size(load.total)}"
        is Load.Failed -> load.why
        is Load.Done -> "${size(file.size)} · Auf dem Handy"
        null -> size(file.size) + more
    }
}

/** A file on the PC inside a chat. One tap loads it, the next one opens it. */
@Composable
fun PcCard(file: PcFile, chat: String, modifier: Modifier = Modifier) {
    val context = LocalContext.current
    val load = loadOf(file)
    fun start() = context.repo.downloads.start(chat, file)
    val done = load as? Load.Done
    Column(
        modifier.widthIn(max = 420.dp).fillMaxWidth().clip(RoundedCornerShape(14.dp)).background(Pocket.Bubble).border(1.dp, Pocket.CardEdge, RoundedCornerShape(14.dp))
            .clickable(enabled = load !is Load.Running, onClickLabel = if (done != null) "Öffnen" else "Aufs Handy laden", role = Role.Button) {
                if (done != null) use(context, file, done, ::viewFile) else start()
            },
    ) {
        if (done != null && file.hasPreview) preview(done.uri)?.let { image ->
            Box(Modifier.fillMaxWidth().aspectRatio((image.width.toFloat() / image.height).coerceIn(1f, 2.4f)), contentAlignment = Alignment.Center) {
                Image(image, null, Modifier.fillMaxSize(), contentScale = ContentScale.Crop)
                if (file.isVideo) Box(Modifier.size(54.dp).background(Color(0xB3000000), CircleShape), contentAlignment = Alignment.Center) {
                    Icon(painterResource(R.drawable.ic_play), null, Modifier.size(28.dp), tint = Color.White)
                }
            }
        }
        Row(Modifier.padding(start = 12.dp, end = 4.dp, top = 8.dp, bottom = 8.dp), verticalAlignment = Alignment.CenterVertically) {
            Box(Modifier.size(40.dp).background(Pocket.Button, RoundedCornerShape(11.dp)), contentAlignment = Alignment.Center) {
                Icon(painterResource(iconOf(file)), null, Modifier.size(20.dp), tint = Pocket.Text)
            }
            Column(Modifier.weight(1f).padding(horizontal = 11.dp)) {
                Text(file.name, fontSize = 15.sp, lineHeight = 20.sp, fontWeight = FontWeight.Medium, maxLines = 1, overflow = TextOverflow.MiddleEllipsis)
                Text(about(file, load), color = if (load is Load.Failed) Pocket.Red else Pocket.Dim, fontSize = 12.5.sp, lineHeight = 17.sp, maxLines = 4, overflow = TextOverflow.Ellipsis)
            }
            LoadButton(file, load, ::start)
        }
    }
}

/** A picture of what is in a video or picture, as the gallery shows it. */
@Composable
private fun preview(uri: Uri): ImageBitmap? {
    val context = LocalContext.current
    return produceState<ImageBitmap?>(null, uri) {
        if (Build.VERSION.SDK_INT >= 29) value = withContext(Dispatchers.IO) { runCatching { context.contentResolver.loadThumbnail(uri, Size(1024, 1024), null).asImageBitmap() }.getOrNull() }
    }.value
}

@Composable
private fun PcRow(file: PcFile, chat: String, now: Long) {
    val context = LocalContext.current
    val load = loadOf(file)
    fun start() = context.repo.downloads.start(chat, file)
    Row(
        Modifier.fillMaxWidth().clip(RoundedCornerShape(10.dp)).clickable(enabled = load !is Load.Running, onClickLabel = if (load is Load.Done) "Öffnen" else "Aufs Handy laden", role = Role.Button) {
            if (load is Load.Done) use(context, file, load, ::viewFile) else start()
        }.heightIn(min = 56.dp).padding(start = 12.dp, top = 6.dp, bottom = 6.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Icon(painterResource(iconOf(file)), null, Modifier.size(20.dp), tint = Pocket.Dim)
        Column(Modifier.weight(1f).padding(start = 12.dp, end = 4.dp)) {
            Text(file.name, fontSize = 15.sp, lineHeight = 20.sp, maxLines = 1, overflow = TextOverflow.MiddleEllipsis)
            Text(
                about(file, load, " · vor ${span(now - file.at)}"), color = if (load is Load.Failed) Pocket.Red else Pocket.Dim, fontSize = 12.5.sp, lineHeight = 16.sp,
                maxLines = 3, overflow = TextOverflow.Ellipsis,
            )
        }
        LoadButton(file, load, ::start)
    }
}

/** Walks through the files of the PC, starting where the chat works. */
@Composable
fun PcFiles(repo: Repo, chat: String, onClose: () -> Unit) {
    var path by rememberSaveable { mutableStateOf("") } // Empty is the chat's own folder.
    var here by remember { mutableStateOf<Shelf?>(null) }
    var problem by remember { mutableStateOf<String?>(null) }
    var tries by remember { mutableIntStateOf(0) }
    val now = remember(here) { System.currentTimeMillis() }
    // Where to go back to, the last one first.
    var trail by rememberSaveable { mutableStateOf(emptyList<String>()) }
    LaunchedEffect(path, tries) {
        here = null
        problem = null
        try {
            here = repo.shelf(chat, path)
        } catch (e: IOException) {
            problem = repo.reason(e)
        }
    }
    fun go(to: String) {
        trail = listOf(path) + trail
        path = to
    }
    fun back() {
        path = trail.first()
        trail = trail.drop(1)
    }

    Dialog(onClose, DialogProperties(usePlatformDefaultWidth = false, decorFitsSystemWindows = false)) {
        BackHandler(trail.isNotEmpty(), ::back)
        Column(Modifier.fillMaxSize().background(Pocket.Back).safeDrawingPadding()) {
            Row(Modifier.fillMaxWidth().height(56.dp).padding(horizontal = 4.dp), verticalAlignment = Alignment.CenterVertically) {
                IconButton(onClose) { Icon(painterResource(R.drawable.ic_close), "Schließen", Modifier.size(20.dp)) }
                Column(Modifier.weight(1f)) {
                    Text(here?.name ?: "Dateien am PC", Modifier.semantics { heading() }, fontSize = 17.sp, lineHeight = 22.sp, fontWeight = FontWeight.SemiBold, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    here?.let { Text(it.path, color = Pocket.Dim, fontSize = 12.sp, lineHeight = 16.sp, maxLines = 1, overflow = TextOverflow.StartEllipsis) }
                }
                IconButton({ tries++ }) { Icon(painterResource(R.drawable.ic_refresh), "Neu laden", Modifier.size(20.dp), tint = Pocket.Dim) }
            }
            HorizontalDivider(color = Pocket.Line)
            Box(Modifier.weight(1f).fillMaxWidth()) {
                val shelf = here
                when {
                    problem != null -> Hint(problem!!, Modifier.padding(16.dp))
                    shelf == null -> Burst(24.dp, Modifier.align(Alignment.Center))
                    else -> LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(start = 8.dp, end = 8.dp, bottom = 20.dp)) {
                        if (shelf.newest.isNotEmpty()) {
                            item { Label("Neueste Ergebnisse") }
                            items(shelf.newest, key = { "new ${it.path}" }) { PcRow(it, chat, now) }
                            item { Label("Ordner") }
                        }
                        if (shelf.parent.isNotEmpty()) item { Entry(R.drawable.ic_up, "Eine Ebene höher") { go(shelf.parent) } }
                        items(shelf.folders, key = { "folder $it" }) { name ->
                            Entry(R.drawable.ic_folder, name) { go(shelf.path.trimEnd('\\', '/') + (if ('\\' in shelf.path) "\\" else "/") + name) }
                        }
                        items(shelf.files, key = { it.path }) { PcRow(it, chat, now) }
                        if (shelf.folders.isEmpty() && shelf.files.isEmpty()) item { Hint("Hier ist nichts.") }
                        if (shelf.more > 0) item { Hint("${shelf.more} weitere passen hier nicht hin.") }
                    }
                }
            }
        }
    }
}
