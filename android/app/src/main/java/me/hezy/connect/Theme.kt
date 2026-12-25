package me.hezy.connect

import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Typography
import androidx.compose.material3.darkColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.sp

/** The colours of Claude Code on the PC, measured there. */
object Pocket {
    val Back = Color(0xFF181818)
    val Side = Color(0xFF1F1F1F)
    val Selected = Color(0xFF353535)
    val Bubble = Color(0xFF262626)
    val Card = Color(0xFF303030)
    val CardEdge = Color(0xFF3D3D3D)
    val Line = Color(0xFF2A2A2A)
    val Button = Color(0xFF3B3B3B)
    val Code = Color(0xFF212121)
    val Text = Color(0xFFF0F0F0)
    val Dim = Color(0xFF9C9C9C)
    val Accent = Color(0xFFC6613F)
    val Spark = Color(0xFFD97757)
    /** The same hue, bright enough to read on [Back]. */
    val AccentText = Color(0xFFE08A6B)
    val Amber = Color(0xFFD69A3C)
    val Green = Color(0xFF6CBF75)
    val Red = Color(0xFFF49090)
    val Blue = Color(0xFF4A97E8)
}

/** What Claude writes. The PC app sets it in a serif face too. */
val ClaudeFont = FontFamily.Serif

private val Colors = darkColorScheme(
    primary = Pocket.Accent, onPrimary = Color.White,
    secondary = Pocket.Accent, onSecondary = Color.White, secondaryContainer = Pocket.Button, onSecondaryContainer = Pocket.Text,
    background = Pocket.Back, onBackground = Pocket.Text, surface = Pocket.Back, onSurface = Pocket.Text,
    surfaceVariant = Pocket.Card, onSurfaceVariant = Pocket.Dim,
    surfaceContainerLowest = Pocket.Back, surfaceContainerLow = Pocket.Side, surfaceContainer = Pocket.Card, surfaceContainerHigh = Pocket.Card,
    surfaceContainerHighest = Pocket.Button,
    outline = Pocket.CardEdge, outlineVariant = Pocket.Line, error = Pocket.Red, onError = Color(0xFF3B0A04),
    errorContainer = Color(0xFF3A2A20), onErrorContainer = Color(0xFFF3DCCB),
)

private val Type = Typography().let { it.copy(bodyLarge = it.bodyLarge.copy(letterSpacing = 0.sp), headlineSmall = it.headlineSmall.copy(fontSize = 19.sp, lineHeight = 25.sp, fontWeight = FontWeight.SemiBold)) }

@Composable
fun ConnectTheme(textSize: Float = 1f, content: @Composable () -> Unit) {
    val density = LocalDensity.current
    CompositionLocalProvider(LocalDensity provides Density(density.density, density.fontScale * textSize)) {
        MaterialTheme(colorScheme = Colors, typography = Type, content = content)
    }
}
