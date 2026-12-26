![Claude Connect: Claude Code from your PC, on your phone](docs/images/banner.png)

**[Download the Android app](https://github.com/ItsHezy/ClaudeConnect/releases/latest/download/claude-connect.apk)** · [Set it up](#set-it-up) · [Deutsch](README.de.md)

Claude Connect shows the Claude Code chats of your Windows PC on your Android phone, live. Read along, answer, start new chats and allow what Claude asks for, while Claude keeps working on your PC. It is free, needs no account and no server, and phone and PC talk to each other encrypted.

| | | |
|---|---|---|
| ![List of chats, sorted by project](docs/images/chats.png) | ![Claude asks whether it may write a file](docs/images/ask.png) | ![An answer with code](docs/images/answer.png) |
| All chats of your PC, by project | Allow or deny from anywhere | Answers with code, files and pictures |

## What it can do

- **Go on where you were.** A chat is the same one on PC and phone. What you write on the phone is there on the PC.
- **Start new chats.** Pick folder, model, effort and permission mode.
- **Get told.** A notification comes when Claude is done or needs your permission. You can allow right from it.
- **Load files.** Videos, pictures, PDFs and anything else up to 500 MB, from the PC to the phone.
- **Send things to Claude.** Photos, files, dictated texts, or anything through "Share" in other apps.
- **Use the browser** of the Claude desktop app on your PC from the phone.

## Set it up

You need Windows 10 or 11 with [Claude Code](https://claude.com/claude-code), signed in once in a terminal, and a phone with Android 8 or newer.

**1. On the PC**, open PowerShell and paste this:

```powershell
irm https://raw.githubusercontent.com/ItsHezy/ClaudeConnect/main/install.ps1 | iex
```

It shows what it is going to change and asks first. At the end it shows a code. If Node.js is missing, it offers to install it.

**2. On the phone**, open [this link](https://github.com/ItsHezy/ClaudeConnect/releases/latest/download/claude-connect.apk) and install the app. Android asks whether your browser may install apps, because it does not come from the Play Store.

**3. Type the code** into the app, with the phone in the same Wi-Fi as the PC. That is all.

The app is in German for now. Claude answers in the language you write in.

## Away from home

Install [Tailscale](https://tailscale.com/download) on PC and phone and sign in to both with the same account. It is free for personal use and connects the two wherever you are. Claude Connect finds the way by itself.

If you would rather run a small server of your own, see [docs/own-server.md](docs/own-server.md).

## Is it safe?

- **A paired phone can do on your PC what Claude Code can do there.** Only pair your own. In the app's settings you can lock it with fingerprint or PIN.
- Chats stay on your PC and your phone. Everything between the two is encrypted with a key that only they have. Notifications go through Google, encrypted as well.
- On the PC, the setup adds a skill and seven hooks to Claude Code, a small background service that starts with Windows, and a firewall rule that lets in your own network only. All of it is in [setup.mjs](setup.mjs).

## Help

| | |
|---|---|
| New code | Ask Claude "pair my phone", or run `node "$HOME\.claude\skills\text-me\connect.mjs" pair` |
| The phone cannot find the PC | Same Wi-Fi? Guest networks often keep devices apart. Run the command from step 1 again and allow the firewall when Windows asks. |
| Claude does not answer | Type `claude` in a terminal on the PC and check that you are signed in. |
| Update the PC part | Run the command from step 1 again. The phone stays paired. The app says itself when there is a new version. |
| Remove it | `node "$HOME\.claude-connect\setup\setup.mjs" remove` |

Something else? [Open an issue](https://github.com/ItsHezy/ClaudeConnect/issues).

## For developers

[docs/how-it-works.md](docs/how-it-works.md) explains the parts, the encryption and how to build the app. Run the tests with `npm test` in `server`.

## License

[MIT](LICENSE). This is a private project and not made or endorsed by Anthropic. "Claude" and the Claude mascot belong to Anthropic and are not covered by the license.
