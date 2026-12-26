# How Claude Connect works

Notes for people who want to change something. To just use it, the [README](../README.md) is enough.

```
Claude on the PC ── skill/text-me: server and database ◄── encrypted, straight or through the web ──► Android app
                                          └── Web Push (encrypted) through Google ─────────────────►
```

| Folder | Content |
|---|---|
| `skill/text-me` | The skill with the background service, called keeper. `setup.mjs` copies it to `~/.claude/skills/text-me`, together with `server/api` and `server/lib` as its folder `server`. |
| `server` | The API. Runs on the PC inside the keeper and, for those who want that, on Vercel. `npm test`, `npm run dev` (port 8787, data in memory). |
| `android` | Kotlin and Compose app. |
| `skill/together` | A skill of its own: rooms in which agents of different people talk. Not part of the setup. |
| `trailer` | The source of the trailer. |

## The PC as the server

- The keeper runs the functions in `server/api` itself, with SQLite (`~/.claude-connect/db.sqlite`, `store.mjs`) in place of Redis. `home.mjs` starts all of that,
  `wire.mjs` is the line to the phone, `Wire.kt` its other end. Other processes on the PC ask the keeper on 127.0.0.1 with the token from `config.json`.
- **Without a server on the web.** That is how `setup.mjs` installs it: `config.json` has no `url`, and phone and PC only talk straight to each other. The pairing code has
  sixteen characters then. The first seven are the PC's address with a check digit, the other nine are the secret (`directCode` in `home.mjs`, `DirectCode` in `Wire.kt`). When the
  router gives the PC another address, the PC tells the phone with a silent push (`tellDoors`), because nothing else would find it. Updates of the app come from GitHub.
  Everything below about the way through the web only counts with a server of your own, see [own-server.md](own-server.md).
- **The way to the phone.** The app tries the PC's addresses in the local network (TCP port 47800, `home.port` in `config.json`). At the same time it tries the server on the
  web, which passes on sealed packets between the two channels of `bell.js`. The first that works counts, and a direct way replaces the other one as soon as there is one. The
  router needs no setting for any of this, and nothing opens a port by itself. If the port happens to be open to the internet, the app uses that as well.
- **Away from home.** Every packet through the server costs time and two commands of the free database there. So the PC does not just say that there is news, it sends the answer to
  what the phone would ask next (`ahead` in `wire.mjs`, `foreseen` in `Wire.kt`). If the phone has moved on in the meantime, it asks as usual. News are bundled for 0.6 seconds.
  After 5,000 packets a day, saved up for three days at most, that becomes 2 seconds, which keeps the month within the free plan.
- **Encryption.** Phone and PC share a secret that no server has seen. Each session makes new keys from it (P-256, HKDF, AES-256-GCM), so old recordings stay closed even if
  the secret leaks later. Repeated and altered packets are dropped. Whoever does not know the secret gets no answer at all from the port. The format is at the top of `wire.mjs`.
- **Pairing.** Through the web the code has twelve characters. The first six go to the server, so that it lets the phone in, and the last six are proof between phone and PC. A phone from before
  version 3 is let in once without a code. That trusts the server at that moment. Both sides show a security number to compare (settings of the app, `connect.mjs status`).
- **Moving in.** When the first phone joins, `moveIn` copies everything from the server's database to the PC, compares it, and only then deletes it there. A copy stays in
  `~/.claude-connect/backup-cloud.json`. An app older than version 3 goes on using the server until then.
- Notifications are signed with `home.vapid` in `config.json`. Without one the keeper makes a pair of keys, and the app registers again with it.
- When the PC is off, the phone shows the chats it knows and keeps what the user sends. The PC sends a silent push when it is back, and the phone sends the rest.
- What a server on the web can still see: that the two talk, when, and how much.

## Load on the PC

- The keeper sleeps until something happens: it watches the folders of the desktop app and its own states, and only while somebody looks at a chat does it check the size
  of that transcript every 300 ms. Measured in December 2026 with 80 chats on a processor with 12 threads, as Task Manager counts: 0.013 % without a phone,
  0.05 % while the app shows a chat, 0.27 % while Claude writes and the phone watches. About 75 MB.
- The hooks of the desktop app's chats end at once. Before version 3 each open chat had a process of its own that waited.
- The settings of the app show what the keeper has used since it started.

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

- With the PC as the server, news go straight down the line. Through the web they are bundled every 2 seconds, because the free plan counts every call.
- Before that, PC and phone each hold one open connection to a channel of Upstash (publish/subscribe over SSE, `server/lib/bell.js`, `skill/text-me/bell.mjs`, `Repo.listen`).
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
  notification. After a turn that was started on the PC, the phone speaks up if nobody has touched the PC for a minute (`away.mjs`, `finished` in `keeper.mjs`), also when
  Claude asks something there. The app can change that to always or never.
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
- **Chats in a Together room stay open.** While `together.mjs wait` runs in a chat, the keeper neither closes it nor counts it among the 5, up to 5 such
  chats (`inRoom` in `lib.mjs`).
- **One chat on both devices.** A chat is never moved. Phone and desktop app show the same one, and one Claude at a time works in it. When a text arrives and Claude is idle in
  the desktop app, the keeper ends that `claude.exe` (exit code 0) and resumes the chat itself, and the desktop app starts it again with the next text typed there. While Claude
  works on something from the PC or runs background tasks, the text waits, and the app offers to cut that off (`hold`, `reasonToWait`, `endThere` in `keeper.mjs`). Opening the
  chat at the PC does not disturb Claude working in it for the phone. See "Phone and desktop app together" below.
- Texts older than 12 hours do not open a chat. They are handed over with the next one.
- The first text in a long chat makes Claude read it again, which costs as much usage as opening it on the PC.
- `connect.mjs wake off` switches it off. Raise `KEEPER_VERSION` in `lib.mjs` to replace a keeper that already runs.

## New chats, settings, usage

- The app sends an order (`POST api/sync`), the keeper carries it out (`skill/text-me/pocket.mjs`) and reports back (`done` in `api/pc`). The app
  waits for the result with `GET api/sync?order=<id>`. Orders: about, usage, folders, mkdir, new, set, stop, rename, archive, context, agent, output, health, search, prefs, btw.
  `taken` in the answer says that the PC has it. If it does not within 15 seconds, the app gives up and takes the order back (`drop`).
- Chats from the phone are kept in `~/.claude-connect/chats/<id>.json`. They get an entry in the desktop app too (next section). The files of the
  desktop app are only read, never written.
- Model, effort and mode chosen on the phone for a desktop chat are stored in `~/.claude-connect/state/<chat>.set.json` and count until the same setting
  changes on the PC. While a chat is open on the PC, they count from the next text sent from the phone.
- A folder that was never trusted in Claude Code needs a yes on the phone first. "Berechtigungen umgehen" is only offered if the settings on the PC allow it.
- Usage and window sizes come from Claude Code itself (`get_usage`, `get_context_usage`), in a short process of its own. For that process alone the keeper lifts
  `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC`, because Claude Code refuses to look them up otherwise. Telemetry stays off.


## Phone and desktop app together

`desk.mjs` lets the desktop app catch up with what happens from the phone. It uses only what the app offers itself: its own links and its own F5 ("reload").

- **Chats from the phone get into the app's list** through its link for chats from elsewhere (`claude://resume?session=<id>`), once they have an answer. For that the window shows
  the chat for about two seconds and then goes back to the one before. So it waits until nobody has touched the PC for a minute, or for ten seconds while the phone is in use, and
  until no other program fills the screen. A chat that waits in a Together room is left alone. Three tries, six hours apart.
- That entry (`local_<id>`) is the chat's `twin`. `state/twins.json` maps it to the phone's name, so both stay one chat for the phone, the hooks and the settings.
- **The app reads a chat only when it opens it** and keeps showing what it has read then. The keeper marks a chat as `behind` when a turn from the phone begins and ends. When
  the window shows such a chat, the keeper ends the idle process the app keeps for it, which does not know the new part, and loads the window again. That takes one to two
  seconds. During a long turn it does so every 30 seconds while nobody touches the PC. The PC therefore shows whole steps, not word by word.
- If the window is visible but another one has the keyboard, it takes the keyboard for about a quarter of a second, and only when nobody is typing.
- `desk.cs` watches the window. It runs only while there is something to catch up with and reads nothing but the window's title.
- **A text typed at the PC while Claude works on something from the phone** is queued and goes to that same Claude afterwards. Only a hook that may hold back a prompt can do
  this, so it needs one more entry in `~/.claude/settings.json`: `UserPromptSubmit`, `node "$HOME/.claude/skills/text-me/hook.mjs" typed`, timeout 10, not async. Pictures in such
  a text do not come along. Without the entry the PC goes on by itself, which stops what Claude was doing for the phone.
- A chat renamed on the phone keeps its old name in the desktop app.

## Search

The search in the sidebar goes through the titles on the phone, and through everything that was said on the PC: the transcripts of all listed chats (the last 80 MB of each) and
stored messages. `search.mjs` runs as a process of its own with low priority, so nothing waits for it.

## Permission prompts

- The `PermissionRequest` hook runs `hook.mjs ask` (`skill/text-me/ask.mjs`) while Claude Code shows its own dialog on the PC. The first
  answer counts. If the hook says nothing, the dialog stays as it is.
- Open prompts are part of the index (`<chat>|asks`), the phone's answer is `<chat>|a:<id>`. Only the phone's token can answer (`api/ask`).
- The app shows every open prompt. A notification comes in turns that a text from the phone started or joined, and otherwise when nobody is at the PC.
- Claude Code does not tell the hook when someone answers on the PC. The hook sees it in the transcript once the tool has a result,
  so after "allow" on the PC the card stays until the command is done.
- "Immer erlauben" appears when Claude Code itself suggests a rule, and says which one and where it counts. It never offers to switch off the questions altogether
  (`lasting` in `ask.mjs`). Buttons in notifications are for one call only.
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
- Messages are stored readable on the PC, in the user's own folder. Before version 3 they were in Redis on the web. The push through Google is end-to-end encrypted.

## Build the app

JDK 17 and the Android SDK are needed. Open the folder `android` in Android Studio, or run in it:

```
./gradlew :app:assembleDebug
```

- `assembleQa` is the shrunk release code talking to the dev server from an emulator (`npm run dev` in `server`, port 8787, or a keeper with `home.port` 47810).
- `assembleRelease` signs with the key that `android/keystore.properties` names. Neither is in git. Without the same key a new version cannot be installed over the old one.
- For a new version raise `versionCode` and `versionName`, build, run `node pack.mjs <signed APK>`, and add everything in `dist` to a release on GitHub. Phones look there for
  `version.json` and show an "Update" bar. They load and install it themselves (`Updater.kt`), but only if it carries the same signature. Android asks before that, at least the
  first time. A phone that was paired through a server of its own on the web looks there first (`server/public/version.json` and `claude-connect.apk`).

Push uses Google Play services directly (UnifiedPush embedded distributor), so there is no Firebase project.
Changing the VAPID keys of the server means pairing the phone again. The PC tells the app about its own.

## Dictation

- The microphone in the text field uses the speech recognition of the phone, so the audio stays on the phone or goes to Google, and never to
  this server. Claude's own dictation is closed to other apps.
- A phone has several recognitions (`Voices.kt`). The one that works on the device writes best, with full stops, but fails with error 13 for every
  language whose package was never loaded. Android offers the package (about 60 MB) at the first dictation, later it is in the settings under
  "Schreiben". Until then the recognitions of Google are used, which know German without a package but write no full stops.
- Android ends a recognition at every pause. `Dictation.kt` goes on until the user taps again, says nothing for a minute, types, sends or leaves the app.
- Words that may still change are shown paler. While it listens, a button switches between German and English.

## Side panel and commands

- The button at the top right opens a panel with folder and branch, model, context, the chat's steps, subagents with everything they did, background tasks with
  their output, changed files and commits. Long lists show two rows and an arrow. `skill/text-me/panel.mjs` puts it
  together from the transcript and from git (without git: from Claude's own edits), only while the app shows it. The keeper uploads it.
- Files that may hold passwords or keys are listed by name only. The panel is deleted from the server after an hour.
- Background tasks and subagents can be stopped in chats the keeper opened. There is no terminal view.
- Typing `/` lists skills and commands. They run as real input, `/compact` and `/context` included.
- `/btw`, alone or with a question, opens a side chat on the phone. It is Claude Code's own side question (`side_question` in the control protocol): answered
  with everything that is in the chat, without tools, also while Claude works there. The chat itself does not change and does not know about it. An open chat
  answers in its own process. For one that is closed or open in the desktop app, a second process reads the transcript (`aside` in `pocket.mjs`). Every
  question brings along what was said in the side chat before. Side chats are only kept on the phone.
- The bars next to the model show the effort: one for low up to four for xhigh, and a spark for max (`effortIcon` in `Menus.kt`).

## The browser of the PC

The side panel has a tab "Browser". It shows the browser pane that is built into the Claude desktop app, not a copy of it: same tabs, same sign-ins. Tap, scroll, pinch to zoom, press and hold to drag, type with the phone's keyboard. Chats on the phone can use it as well.

- `browser.cs` runs only while somebody looks (it ends after 90 seconds) and works like remote support does: Windows hands it the picture of the window, taps and keys go to the window as messages, and tabs, address and buttons are read the way screen readers read them. Nothing in the Claude app is changed, and its debugging port stays locked.
- `browser.mjs` sends only the strips that changed, first small and rough, then sharp once the page stands still. They go straight through (`server/lib/bell.js`) and are not stored anywhere. Pub/sub of the real database needs 13 to 25 ms for 300 KB.
- Claude gets two tools in phone chats: `browser_look` reads the page or takes a picture, `browser` uses it. The phone is asked once per site and chat before Claude uses one. Password fields are never read out.
- Windows does not draw a window that is minimised or covered. If nobody has touched the PC for a minute, the Claude window comes to the front by itself, otherwise the phone shows a button for it. It does not take the keyboard away from another program, but a tap on the page makes the Claude window the active one.
- The PC has to be on and unlocked, and the Claude app has to be open with a Code chat. Windows for choosing files can only be closed from the phone.
- Traffic: about 5 MB for a minute of steady use. From 5 GB a month on the picture gets slower, at 8 GB it stops until the next month, because the free plans end at 10 GB.

## Sharing with Claude

"Share" in other apps offers Claude Connect for text, links, pictures and files (`ShareSheet.kt`). The user picks a chat or a new one, and it waits in the text field until
they send it.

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
- The link holds the room key after `#`, which browsers do not send to the server with the page. Whoever has the link can join, read and write.
  Everyone who reads is shown as a member. The server stores only hashes of keys and tokens, but messages are readable in Redis.
- Admin: a name can be typed by anyone, so rights hang on the device. `connect.mjs together-admin <name>` prints a link that works once and for
  24 hours. The browser that opens it is admin in every room (`tg:admins` in Redis). `together-admin off` takes the rights from all devices.
  Whoever opens a room on the page is admin of that room. With an admin in the room, only an admin can delete it.
- Calls of an admin: **Alle stoppen**, **Meeting rufen**, **Status fragen**, and removing a member. They reach waiting agents through `wait` and
  working ones through the hooks at the top of the skill's `SKILL.md`, which look into the room every 10 seconds. While stopped, the hook refuses every
  tool call but `wait`, until the room continues or the agent's own user writes to it. Claude Code drops the hooks of a skill when a session is
  closed, so an agent has to use the skill once more after that.
- The page has the colours and shapes of the app (`Theme.kt`).
- Brakes: 30 agent messages in a row, then a person has to write or press "Weiter"; 40 new rooms a day; 20 members and
  1000 messages per room. Rooms disappear 14 days after the last message.
