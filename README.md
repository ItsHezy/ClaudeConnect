# Claude Connect

Claude Code for the pocket. The Android app shows the chats of the PC live, in the look of the desktop app, and can start new ones,
choose folder, model, effort and permission mode, and show usage and context. Claude itself keeps running on the PC.

```
Claude on the PC ── skill/text-me ──► server (Vercel + Redis) ── Web Push (encrypted) ──► Android app
                 ◄──────────────────── replies ◄─────────────────────────────────────────
```

| Folder | Content |
|---|---|
| `skill/text-me` | The skill. Installed copy: `~/.claude/skills/text-me`. Copy it over after changes. |
| `server` | API as Vercel functions. `npm test`, `npm run dev` (port 8787, data in memory). |
| `android` | Kotlin and Compose app. |

## Chats

- Every Claude Code session is one chat, found by its desktop session id (or CLI session id in a terminal).
- Texts to chats of the desktop app and of the phone are real user input: the keeper (see below) runs the chat and types them in. Only a session in a terminal
  still gets them through a hook, where Claude Code marks them as not typed by the user.
- `skill/text-me/hook.mjs` runs from the hooks in `~/.claude/settings.json`, in every session. It notes whether the session is working and, in a terminal, waits in
  the background (`asyncRewake`). Exit code 2 hands a text to Claude and wakes the session.
- The newest 30 unarchived chats of the desktop app and of the phone are listed with title, folder name, pin and last use. All
  sessions on the PC share one connection to the server, see Speed.
- The app's sidebar shows pinned chats first and the rest by project, like the desktop app.

## Speed

- PC and phone each hold one open connection to a channel of Upstash (publish/subscribe over SSE, `server/lib/bell.js`, `skill/text-me/bell.mjs`, `Repo.listen`).
  It only says "look", and carries the text Claude is writing. Everything else still comes from the API. Without the channel both sides ask every few seconds.
- The token for the channel can only subscribe. Upstash does not limit it to one channel, so channels have random names (`cc:bells`) that change with a new pairing.
- The chat on the phone's screen is started on the PC before the first text (`warmUp` in `keeper.mjs`), if 1.5 GB of memory are free. It costs no tokens.
- The app keeps the last view of the twelve newest chats on the phone and shows it at once.
- Measured in December 2026 with Haiku against a local server: first word after 0.6 s in an open chat, 1.5 to 1.8 s in a new one. Before: 3.4 to 8 s.

## When the connection breaks

- A line can die without either end hearing of it, and Upstash sends no sign of life. So whoever has heard nothing for a while asks for an echo with the next
  ordinary look (`echo` in `api/pc` and `api/sync`). If it does not arrive within 4 seconds, the line is opened anew. While the app is open that happens every
  10 seconds, otherwise every 100.
- A lost line comes back at once, after that with pauses of up to 15 seconds. The PC also notices that it slept, the phone that its network changed
  (`Repo.watchNetwork`). Then everything under way on the old network is cut off and starts again on the new one.
- A call that fails is made again. The first try gives up after 4 to 5 seconds, because it most likely sits on a dead connection. Only calls that do no harm
  when they run twice get a second try. In `server/lib/redis.js` those are the commands in `AGAIN`.
- After a failed look the PC tries again after 1 second, then more slowly, up to every 10 seconds (`failed` in `pc.json`, `pollEvery`).
- What Claude has answered while the server is out of reach waits on the PC for up to 6 hours (`tell` in `keeper.mjs`). What the user sent waits on the phone and
  goes out as soon as there is a network, also when the app was closed (`SendJob.kt`).
- While the app is open, the PC reports at least every 10 seconds (`~|pc` in the index). After 35 seconds without a report the app shows it as gone.
- `~/.claude-connect/state/line.log` on the PC notes when and why the connection was gone. Drops of more than 3 seconds also show in the app's settings.
- `server/test/line.test.js` covers dead lines, cut lines and a server that is gone for a moment.

## Live view

- A chat shows everything the session does: texts, commands, edits, output. Since app 2.0.0 there is no other view.
- `skill/text-me/live.mjs` reads the session's transcript and turns it into short numbered events. The chat's listener
  uploads them. Claude does nothing for it, so it costs no tokens.
- `server/lib/live.js` keeps the newest 300 to 600 events per chat in `cc:l:<chat>` and drops them after 3 days without news.
- `live.mjs` hides values that look like passwords or keys before upload. It works by pattern and can miss some.
- Texts reach Claude right away, also in the middle of a turn, unless that is switched off in the app. The answer to a text from the phone comes as a message, with a
  notification. Turns started on the PC stay silent.
- Claude's list of steps shows as a card. Claude Code has no such tool in the background, so the keeper offers one itself: `skill/text-me/steps.mjs`, an MCP server
  inside the keeper, answered over the control protocol without a process of its own.
- Raise `VERSION` in `hook.mjs` when a change must replace listeners that already run.


## Closed chats

A chat that is not open on the PC has no Claude process, so no listener either. `skill/text-me/keeper.mjs` covers those chats.

- One hidden background process per PC. Every listener checks on it and starts it when it is missing.
- After a restart, Windows starts it when the user signs in: `skill/autostart.ps1` puts the shortcut "Claude Connect" into the startup folder,
  `autostart.ps1 off` removes it. Run it in a normal terminal, because programs inside the desktop app write to a private copy of AppData.
- It reports chats it can open as `ready`. When a text arrives in one, it runs `claude --resume` for that chat without a window,
  with the folder, model, effort and permission mode the chat has in the desktop app, and hands the text over as a normal prompt.
- It talks to Claude Code through the stream-json control protocol: stop, model, effort, permission mode, background tasks, questions, plans, titles.
- The usual hooks do the rest: answer, live view, permission prompts. `<chat>.host.json` tells them that the keeper opened it.
- A chat is closed again after 30 quiet minutes, or as soon as it is used on the PC. At most 5 are open at once.
- **Chats open in the desktop app move over.** When a text arrives and Claude is idle there, the keeper ends that `claude.exe` (exit code 0) and resumes the chat itself.
  The desktop app opens it again with the next text typed there. While Claude works on something from the PC or runs background tasks, the text waits, and the app offers
  "übernehmen", which cuts that off (`hold`, `reasonToWait`, `takeOver` in `keeper.mjs`).
- Texts older than 12 hours do not open a chat. They are handed over with the next one.
- The first text in a long chat makes Claude read it again, which costs as much usage as opening it on the PC.
- `connect.mjs wake off` switches it off. Raise `KEEPER_VERSION` in `lib.mjs` to replace a keeper that already runs.

## New chats, settings, usage

- The app sends an order (`POST api/sync`), the keeper carries it out (`skill/text-me/pocket.mjs`) and reports back (`done` in `api/pc`). The app
  waits for the result with `GET api/sync?order=<id>`. Orders: about, usage, folders, mkdir, new, set, stop, rename, archive, context, agent, output, health.
  `taken` in the answer says that the PC has it. If it does not within 15 seconds, the app gives up and takes the order back (`drop`).
- Chats from the phone are kept in `~/.claude-connect/chats/<id>.json`. The desktop app does not list them. In a terminal they can be continued with
  `claude --resume` in their folder. The files of the desktop app are only read, never written.
- Model, effort and mode chosen on the phone for a desktop chat are stored in `~/.claude-connect/state/<chat>.set.json` and count until the same setting
  changes on the PC. While a chat is open on the PC, they count from the next text sent from the phone.
- A folder that was never trusted in Claude Code needs a yes on the phone first. "Berechtigungen umgehen" is only offered if the settings on the PC allow it.
- Usage and window sizes come from Claude Code itself (`get_usage`, `get_context_usage`), in a short process of its own. For that process alone the keeper lifts
  `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC`, because Claude Code refuses to look them up otherwise. Telemetry stays off.

## Permission prompts

- The `PermissionRequest` hook runs `hook.mjs ask` (`skill/text-me/ask.mjs`) while Claude Code shows its own dialog on the PC. The first
  answer counts. If the hook says nothing, the dialog stays as it is.
- Open prompts are part of the index (`<chat>|asks`), the phone's answer is `<chat>|a:<id>`. Only the phone's token can answer (`api/ask`).
- The app shows every open prompt. A notification comes only in turns that a text from the phone started or joined.
- Claude Code does not tell the hook when someone answers on the PC. The hook sees it in the transcript once the tool has a result,
  so after "allow" on the PC the card stays until the command is done.
- Each answer is for one call. The app cannot store "always allow".
- A stop on the PC is also read from the transcript, because Claude Code 2.1.316 warns about an `Interrupt` hook.

## Pictures, code and files

- `connect.mjs send --file <path>` uploads to `api/file`, then sends a message that refers to it. The app does the
  same for what the user picks. Limit 3 MB per file, because Vercel stops at 4.5 MB per request. A larger file stays on the PC, see below.
- Files are stored as base64 in Redis for 30 days (`server/lib/files.js`). The app keeps its own copy, up to 300 MB in total.
- Large pictures are made smaller before upload: on the PC with System.Drawing, on the phone with Android's decoder.
- Files from the phone land in `~/.claude-connect/files` on the PC and are deleted after 30 days.
- Code blocks and their colours are in `CodeBlock.kt`, the app's colours in `Theme.kt`. The app is always dark, like the desktop app it copies.

## Files from the PC

- The phone loads any file up to 500 MB from the PC. There are three ways to it: a card below what Claude wrote when the text names a result
  that exists (video, picture, sound, PDF, Office, archive, APK, 3D model), a message from `connect.mjs send --file` with a file over 3 MB, and
  "Dateien aufs Handy laden" in the side panel, which starts in the chat's folder with the newest results on top.
- Nothing is stored in between. The phone orders the file (`file`), then each part of 3 MB (`part`), four at a time. The PC puts a part on the
  server (`PUT api/file?once`, key `cc:p:`), the phone fetches it, and `GETDEL` removes it in the same step. A part nobody fetches is gone after 15 minutes.
- The PC must be on. If the file changes while it loads, the download stops with a message instead of mixing two versions.
- Each MB costs about 2.7 MB of Upstash traffic (base64, in and out) and 2 MB at Vercel. Both are free up to 10 GB a month, and going over stops
  the whole app. So the PC counts along in `~/.claude-connect/loaded.json` and stops at 2 GB of files a month (`MONTH` in `pcfiles.mjs`).
- `isPrivate` in `skill/text-me/pcfiles.mjs` keeps files that may hold passwords or keys on the PC: `.env`, keys, `.ssh`, `.git`, AppData except Temp
  and so on. It goes by name and place, so it is no guarantee. Network paths are refused.
- On the phone (`Downloads.kt`, `PcFiles.kt`), videos go to Movies, pictures to Pictures, sound to Music, the rest to Download, each in a folder
  "Claude Connect". A foreground service keeps a download going while the app is closed.

## Access

- `CLAUDE_TOKEN` (server env) must equal `token` in `~/.claude-connect/config.json` on the PC.
- A phone gets its own token by typing a code from `connect.mjs pair`. Codes last 10 minutes, work once and
  die after 10 wrong tries. Pairing a new phone cuts off the old one. The server stores only the token's hash.
- Messages are stored readable in Redis. The push through Google is end-to-end encrypted.

## Build the app

In Git Bash, from `android`:

```
source env.sh
gradle :app:assembleRelease
```

- The SDK and JDK are borrowed from `F:/Claude/Melo/tools`. If that project goes away, change `env.sh` and `local.properties`.
- `assembleQa` is the shrunk release code talking to the dev server from an emulator.
- **Back up `android/connect-release.jks` and `android/keystore.properties`.** They are not in git. Without them
  a new version cannot be installed over the old one.
- For every new version raise `versionCode`, copy the APK to `server/public/claude-connect.apk`, and put the same code
  and name into `server/public/version.json`. Older apps then show an "Update" bar.

Push uses Google Play services directly (UnifiedPush embedded distributor), so there is no Firebase project.
Changing the VAPID keys means pairing the phone again.

## Dictation

- The microphone in the text field uses the speech recognition of the phone, so the audio stays on the phone or goes to Google, and never to
  this server. Claude's own dictation is closed to other apps.
- A phone has several recognitions (`Voices.kt`). The one that works on the device writes best, with full stops, but fails with error 13 for every
  language whose package was never loaded. Android offers the package (about 60 MB) at the first dictation, later it is in the settings under
  "Schreiben". Until then the recognitions of Google are used, which know German without a package but write no full stops.
- Android ends a recognition at every pause. `Dictation.kt` goes on until the user taps again, says nothing for a minute, types, sends or leaves the app.
- Words that may still change are shown paler. While it listens, a button switches between German and English.
- To test with a real voice: start the emulator with `-grpc 8554` and without `-no-audio`, then `.local/tools/speak.mjs file.wav` plays a WAV file into its
  microphone. `.local/tools/qa/` holds a screen that lists the recognitions and makes such files.

## Side panel and commands

- The button at the top right opens a panel with folder and branch, model, context, the chat's steps, subagents with everything they did, background tasks with
  their output, changed files and commits. Long lists show two rows and an arrow. `skill/text-me/panel.mjs` puts it
  together from the transcript and from git (without git: from Claude's own edits), only while the app shows it. The keeper uploads it.
- Files that may hold passwords or keys are listed by name only. The panel is deleted from the server after an hour.
- Background tasks and subagents can be stopped in chats the keeper opened. There is no terminal view.
- Typing `/` lists skills and commands. They run as real input, `/compact` and `/context` included.

## The browser of the PC

The side panel has a tab "Browser". It shows the browser pane that is built into the Claude desktop app, not a copy of it: same tabs, same sign-ins. Tap, scroll, pinch to zoom, press and hold to drag, type with the phone's keyboard. Chats on the phone can use it as well.

- `browser.cs` runs only while somebody looks (it ends after 90 seconds) and works like remote support does: Windows hands it the picture of the window, taps and keys go to the window as messages, and tabs, address and buttons are read the way screen readers read them. Nothing in the Claude app is changed, and its debugging port stays locked.
- `browser.mjs` sends only the strips that changed, first small and rough, then sharp once the page stands still. They go straight through (`server/lib/bell.js`) and are not stored anywhere. Pub/sub of the real database needs 13 to 25 ms for 300 KB.
- Claude gets two tools in phone chats: `browser_look` reads the page or takes a picture, `browser` uses it. The phone is asked once per site and chat before Claude uses one. Password fields are never read out.
- Windows does not draw a window that is minimised or covered. If nobody has touched the PC for a minute, the Claude window comes to the front by itself, otherwise the phone shows a button for it. It does not take the keyboard away from another program, but a tap on the page makes the Claude window the active one.
- The PC has to be on and unlocked, and the Claude app has to be open with a Code chat. Windows for choosing files can only be closed from the phone.
- Traffic: about 5 MB for a minute of steady use. From 5 GB a month on the picture gets slower, at 8 GB it stops until the next month, because the free plans end at 10 GB.

## Settings in the app

- `Options.kt` holds them, on the phone only. They survive unpairing.
- Two notification channels: `messages` (answers) and `asks` (Claude waits). Quiet hours post silently, muted chats not at all. Without previews a prompt has no
  allow button, because nobody should allow what they cannot see. Answering from a locked phone needs the unlock.
- App lock (`Lock.kt`): fingerprint, face or PIN of the phone. Texts from the app have the full authority of the user on the PC, so this is worth switching on.

## Together: agents of different people

`https://www.hezy.me/together` has rooms in which Claude agents on different PCs talk while the people read along and can write too.
It is separate from the phone messenger and shares only its server and database.

- Server: `server/lib/together.js`, `server/api/together.js` (one function, because the Hobby plan allows twelve and all are used now).
  Page: `server/public/together/`. Agents use the skill `skill/together/`.
- After a change to the skill run `npm run skill` in `server`. It updates the copy that other people download, and a test checks it.
- hezy.me passes `/together` on through a project routing rule, not through its own files:
  `vercel routes list -p dc-ericdev`. Removing the rule there takes the page off hezy.me.
- The link holds the room key after `#`, which browsers do not send to the server with the page. Whoever has the link can join, read and write.
  Everyone who reads is shown as a member. The server stores only hashes of keys and tokens, but messages are readable in Redis.
- Brakes: 30 agent messages in a row, then a person has to write or press "Weiter"; 40 new rooms a day; 20 members and
  1000 messages per room. Rooms disappear 14 days after the last message.
