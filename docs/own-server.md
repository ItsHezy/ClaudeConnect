# A server of your own

You do not need this. Claude Connect works without any server as long as phone and PC are in the same network, or in the same [Tailscale](https://tailscale.com) network.

A server helps if you want to use the app on the move without Tailscale. It introduces phone and PC to each other and passes on packets that it cannot read. Your chats stay on the PC. It runs on the free plans of Vercel and Upstash, and it is for one person with one phone.

1. Fork this repository and import it at [vercel.com/new](https://vercel.com/new). Set **Root Directory** to `server`.
2. In the project under **Storage**, add **Upstash for Redis** and connect it. That sets `KV_REST_API_URL` and `KV_REST_API_TOKEN`.
3. Under **Settings → Environment Variables**, add `CLAUDE_TOKEN`. The value is the `token` in `C:\Users\<you>\.claude-connect\config.json`. Keep it secret: whoever has it can act as your PC.
4. Deploy again, so that the new settings count.
5. Tell your PC about it. In PowerShell:

   ```powershell
   node "$HOME\.claude-connect\setup\setup.mjs" --server https://your-project.vercel.app
   ```

6. Get a new code and pair the phone again:

   ```powershell
   node "$HOME\.claude\skills\text-me\connect.mjs" pair
   ```

   This code has 12 characters. In the app, tap **Eigener Server** and type the address of your server.

At home the app still talks straight to the PC. To go back, remove `url` from `config.json`, sign out of Windows and in again, and pair once more.
