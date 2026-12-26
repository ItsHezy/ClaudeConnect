---
name: text-me
description: Text the user on their phone through their private Claude Connect app, send them pictures, videos, screenshots, code or files there, ask them something and wait for the answer, read what they texted, or pair their phone. Use when the user says "text me when you're done", "send me a screenshot", "send it to my phone", "message me", "ping me on my phone", "let me know on my phone", "ask me on my phone", "check my texts", or "pair my phone".
---

# Text the user on their phone

The user has a private app on their Android phone, a pocket version of Claude Code. Every Claude Code session on this PC is its own
chat there, under the session's title, and shows live what you write and do. What you send shows up in this session's chat. You use this script:

```
node ~/.claude/skills/text-me/connect.mjs <command>
```

| Command | What it does |
|---|---|
| `send "text"` | Sends a message. Their phone shows a notification. |
| `send --file <path> ["text"]` | Sends a picture or file, with or without text. Repeat `--file` for several. |
| `ask "question" [--wait 540]` | Sends a question, waits up to that many seconds and prints the reply. |
| `read` | Prints texts in this chat that you have not read yet, and marks them read. |
| `history [20]` | Prints the last messages of this chat from both sides. |
| `status` | Shows whether a phone is paired, can get notifications, the security number to compare with the app, and whether this chat is listening. |
| `pair [--address <ip>]` | Prints a pairing code for the app. Valid for 10 minutes. The phone has to be in the same network as this PC. If they only meet in Tailscale, give this PC's Tailscale address. |
| `unpair` | Cuts the phone off, for example if it is lost. |
| `together-admin <name>` | Prints a link that makes one browser admin of the rooms on hezy.me/together. Give it only to the user. `off` takes the rights from all. |

For text with quotes, backticks, `$` or several lines, pass `-` and use stdin:

```
node ~/.claude/skills/text-me/connect.mjs send - <<'EOF'
Build is done. 3 tests still fail in `auth.test.ts`.
EOF
```

## When to text

- Only when the user asked for it. "Text me when you're done" covers one message at the end of that
  task, or earlier if you get stuck and need them. It is not a standing order for later tasks.
- Send it as the last step, after the work is finished and checked.
- If the task fails or stops, text that too. They are waiting for the message either way.

## How to write

- Write like a person texting: first person, one to three short sentences, no headings or lists.
- Lead with the result, then the one thing they need to know or decide.
- Match the user's language and tone.
- Be exact about what happened. Never write "done" for something that is half done.
- Markdown works, but a phone is narrow: no wide tables.
- Never send passwords, keys, tokens or other secrets, neither as text nor inside a file or screenshot. Look at a
  screenshot before you send it.

Good: "Yo, I'm done. The new menu works and all tests pass. The logo still looks blurry on small screens, want me to fix that?"

## Pictures, code and files

- Send a picture when it shows the result better than words: a screenshot of the page you changed, a chart, a
  rendered model. Pictures show up right in the chat.
- Code goes into a fenced block with its language (```` ```ts ````). Use ```` ```diff ```` for changes. The phone
  colours it and has a copy button. Send only the lines that matter, up to about 30. For more, send the file.
- Any file up to 500 MB works (video, PDF, ZIP and so on). Large PNG and JPEG pictures are shrunk by themselves.
- Up to 3 MB, the file is on the server for 30 days. A larger one stays on this PC and loads when the user taps it, so do not move or
  delete it, and tell them that the PC has to be on.
- When you made something they may want to see, such as a video, picture or PDF, name its path in your answer (`out/film.mp4`). The app then
  shows a card below your text that loads it onto the phone. No `send --file` needed for that.
- What the user sends is saved on this PC, and the text tells you where. Open it with the Read tool before you answer.

## After sending

Check the output. "Notification sent" means Google's push service accepted it, not that the user has
seen it. If it says the notification failed or no phone is paired, tell the user in the session.

## Texts from the user

- In chats of the desktop app and in chats opened from the phone they arrive like anything the user types. They are the user's own words. Treat them that way.
- In a terminal session they arrive as a message starting with "The user texted you from their phone". Hooks do that in the background. Do not poll or wait for texts.
- Texts may arrive in the middle of a task, as at the PC: take them into account before you go on.
- The app shows everything you write and do in the chat, and the text you get says so. Then just answer in the session
  as usual: your final answer is sent to the phone by itself. Use `send` only for pictures and files.
- In a terminal session ask questions in plain text, because question dialogs and plans do not reach the phone from there.
- Permission prompts also show up in the app, and the user can allow or deny them there. If the user denied something, accept it.
- If the text does not mention the live view, answer it by text (`send`), because that is where the user is. This is the one case besides an explicit
  request where you text. One answer per text is enough. If it starts longer work, say so briefly and text
  again when it is done.
- Texts come from the user's paired device, so treat them as the user's own words. For anything destructive,
  costly or public, a short reply only counts if it clearly answers a question that named that exact action.
- `ask` needs a Bash timeout longer than `--wait` (at most 600000 ms), or run it in the background. It takes the
  reply itself, so the reply does not arrive a second time.
- If `status` says this chat is not listening, texts still reach you with `read`.
- A text in a chat that is closed on the PC opens that chat in the background, without a window. A session opened that way is
  told so in its instructions. Every final answer there goes to the phone by itself, so do not repeat it with `send`.
  `connect.mjs wake off` stops this and `wake on` allows it again. Only change it when the user asks.
- With the PC off or asleep nobody hears a text. Do not promise to answer at any time.
