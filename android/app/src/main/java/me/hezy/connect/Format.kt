package me.hezy.connect

import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle
import java.util.Locale

private val MARKUP = Regex("""`([^`\n]+)`|\*\*([^*\n]+)\*\*|(https?://[^\s<>"']*[^\s<>"'.,;:!?)\]])""")

/** For one-line previews and notifications. */
fun plain(text: String) = MARKUP.replace(text.replace(Regex("""```[\w+#.-]*\n?"""), "").trim()) { m -> m.groupValues.drop(1).first { it.isNotEmpty() } }

private fun date(at: Long): LocalDate = Instant.ofEpochMilli(at).atZone(ZoneId.systemDefault()).toLocalDate()

fun sameDay(a: Long, b: Long) = date(a) == date(b)

fun timeLabel(at: Long): String =
    DateTimeFormatter.ofLocalizedTime(FormatStyle.SHORT).format(Instant.ofEpochMilli(at).atZone(ZoneId.systemDefault()))

fun dayLabel(at: Long, today: LocalDate = LocalDate.now()): String = when (val day = date(at)) {
    today -> "Heute"
    today.minusDays(1) -> "Gestern"
    else -> day.format(DateTimeFormatter.ofLocalizedDate(FormatStyle.MEDIUM))
}

/** Time for today, otherwise the day. */
fun listTimeLabel(at: Long): String = if (sameDay(at, System.currentTimeMillis())) timeLabel(at) else dayLabel(at)

/** "claude-opus-5-6" as people say it, for models the PC no longer offers. */
fun modelName(id: String): String {
    val (name, major, minor) = Regex("""^(?:claude-)?([a-z]+)-(\d+)(?:-(\d{1,2}))?(?:-\d{8})?(?:\[\w+])?$""").find(id)?.destructured ?: return id.ifEmpty { "Modell" }
    return name.replaceFirstChar(Char::uppercase) + " " + major + if (minor.isEmpty()) "" else ".$minor"
}

/** 27_400 becomes "27,4k", 1_000_000 "1 Mio." */
fun tokens(n: Long): String = when {
    n >= 1_000_000 -> String.format(Locale.GERMANY, if (n % 1_000_000 < 50_000) "%.0f Mio." else "%.1f Mio.", n / 1e6)
    n >= 1000 -> String.format(Locale.GERMANY, if (n >= 100_000) "%.0fk" else "%.1fk", n / 1e3)
    else -> "$n"
}

/** How long until or since, in the two biggest units. */
fun span(ms: Long): String {
    val minutes = (ms / 60_000).coerceAtLeast(0)
    return when {
        minutes >= 48 * 60 -> "${minutes / 1440} Tage"
        minutes >= 60 -> "${minutes / 60} Std. ${minutes % 60} Min."
        minutes > 0 -> "$minutes Min."
        else -> "${(ms / 1000).coerceAtLeast(0)} Sek."
    }
}

/** Counted as Windows does: 34_359_738_368 becomes "32,0 GB". */
fun fileSize(bytes: Long): String = when {
    bytes >= 1L shl 30 -> String.format(Locale.GERMANY, "%.1f GB", bytes / 1073741824.0)
    bytes >= 1L shl 20 -> String.format(Locale.GERMANY, "%.0f MB", bytes / 1048576.0)
    else -> "${bytes / 1024} KB"
}
