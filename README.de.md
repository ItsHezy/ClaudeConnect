![Claude Connect: Claude Code von deinem PC auf deinem Handy](docs/images/banner.png)

**[Android-App laden](https://github.com/ItsHezy/ClaudeConnect/releases/latest/download/claude-connect.apk)** · [Einrichten](#einrichten) · [English](README.md)

Claude Connect zeigt die Claude-Code-Chats von deinem Windows-PC live auf deinem Android-Handy. Du liest mit, antwortest, startest neue Chats und erlaubst, was Claude braucht, während Claude auf dem PC weiterarbeitet. Es kostet nichts, braucht kein Konto und keinen Server, und Handy und PC reden verschlüsselt miteinander.

| | | |
|---|---|---|
| ![Liste der Chats, nach Projekt sortiert](docs/images/chats.png) | ![Claude fragt, ob es eine Datei schreiben darf](docs/images/ask.png) | ![Eine Antwort mit Code](docs/images/answer.png) |
| Alle Chats vom PC, nach Projekt | Von überall erlauben oder ablehnen | Antworten mit Code, Dateien und Bildern |

## Was es kann

- **Weitermachen, wo du warst.** Ein Chat ist auf PC und Handy derselbe. Was du am Handy schreibst, steht auch am PC.
- **Neue Chats starten.** Ordner, Modell, Aufwand und Berechtigungen wählst du selbst.
- **Bescheid bekommen.** Eine Benachrichtigung kommt, wenn Claude fertig ist oder deine Erlaubnis braucht. Erlauben kannst du direkt darin.
- **Dateien laden.** Videos, Bilder, PDFs und alles andere bis 500 MB, vom PC aufs Handy.
- **Claude etwas schicken.** Fotos, Dateien, diktierte Texte oder alles über „Teilen“ in anderen Apps.
- **Den Browser** der Claude-App am PC vom Handy aus bedienen.

## Einrichten

Du brauchst Windows 10 oder 11 mit [Claude Code](https://claude.com/claude-code), einmal im Terminal angemeldet, und ein Handy mit Android 8 oder neuer.

**1. Am PC** öffnest du PowerShell und fügst das ein:

```powershell
irm https://raw.githubusercontent.com/ItsHezy/ClaudeConnect/main/install.ps1 | iex
```

Es zeigt dir, was es ändert, und fragt vorher. Am Ende steht dort ein Code. Fehlt Node.js, bietet es an, das zu installieren.

**2. Am Handy** öffnest du [diesen Link](https://github.com/ItsHezy/ClaudeConnect/releases/latest/download/claude-connect.apk) und installierst die App. Android fragt, ob dein Browser Apps installieren darf, weil sie nicht aus dem Play Store kommt.

**3. Tipp den Code** in die App. Das Handy muss dabei im selben WLAN sein wie der PC. Fertig.

## Unterwegs

Installier [Tailscale](https://tailscale.com/download) auf PC und Handy und melde dich auf beiden mit demselben Konto an. Es ist privat kostenlos und verbindet die zwei, egal wo du bist. Claude Connect findet den Weg von selbst.

Wer lieber einen kleinen eigenen Server betreibt, liest [docs/own-server.md](docs/own-server.md) (Englisch).

## Ist das sicher?

- **Ein gekoppeltes Handy darf an deinem PC alles, was Claude Code dort darf.** Kopple nur dein eigenes. In den Einstellungen der App kannst du sie mit Fingerabdruck oder PIN sperren.
- Die Chats bleiben auf deinem PC und deinem Handy. Alles dazwischen ist mit einem Schlüssel verschlüsselt, den nur die beiden haben. Benachrichtigungen laufen über Google, ebenfalls verschlüsselt.
- Am PC kommen dazu: ein Skill und sieben Hooks in Claude Code, ein kleiner Dienst, der mit Windows startet, und eine Firewall-Regel, die nur dein eigenes Netz hereinlässt. Alles steht in [setup.mjs](setup.mjs).

## Hilfe

| | |
|---|---|
| Neuer Code | Schreib Claude „koppel mein Handy“ oder starte `node "$HOME\.claude\skills\text-me\connect.mjs" pair` |
| Das Handy findet den PC nicht | Im selben WLAN? Gastnetze trennen Geräte oft voneinander. Starte den Befehl aus Schritt 1 nochmal und erlaub die Firewall, wenn Windows fragt. |
| Claude antwortet nicht | Tipp am PC `claude` in ein Terminal und schau, ob du angemeldet bist. |
| PC-Teil aktualisieren | Starte den Befehl aus Schritt 1 nochmal. Das Handy bleibt gekoppelt. Die App meldet sich selbst, wenn es eine neue Version gibt. |
| Entfernen | `node "$HOME\.claude-connect\setup\setup.mjs" remove` |

Etwas anderes? [Schreib ein Issue](https://github.com/ItsHezy/ClaudeConnect/issues).

## Für Entwickler

[docs/how-it-works.md](docs/how-it-works.md) erklärt auf Englisch die Teile, die Verschlüsselung und wie man die App baut. Die Tests starten mit `npm test` in `server`.

## Lizenz

[MIT](LICENSE). Das ist ein privates Projekt und weder von Anthropic gemacht noch unterstützt. „Claude“ und das Claude-Maskottchen gehören Anthropic und sind von der Lizenz ausgenommen.
