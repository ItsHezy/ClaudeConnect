// Whether somebody sits at this PC. When Claude is done there and nobody does, the phone says so.
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { CONFIG } from './lib.mjs';

const LONG = Number(process.env.CLAUDE_CONNECT_AWAY ?? 60); // Seconds without mouse and keyboard.
const HELPER = join(dirname(CONFIG), 'state', 'idle-1.dll'); // Built once, so that asking costs next to nothing.
const CODE = `using System; using System.Runtime.InteropServices;
public static class Idle {
  struct Info { public uint size; public uint time; }
  [DllImport("user32.dll")] static extern bool GetLastInputInfo(ref Info i);
  public static double Seconds() { var i = new Info(); i.size = 8; GetLastInputInfo(ref i); return unchecked((uint)Environment.TickCount - i.time) / 1000.0; }
}`;

/** Seconds since the last touch of mouse or keyboard. Null when this cannot be told. */
async function untouched() {
  if (process.platform !== 'win32') return null;
  const build = existsSync(HELPER) ? '' : `Add-Type -TypeDefinition $env:CONNECT_CODE -OutputAssembly $env:CONNECT_IDLE; `;
  const { stdout } = await promisify(execFile)('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `${build}Add-Type -Path $env:CONNECT_IDLE; [Idle]::Seconds().ToString([Globalization.CultureInfo]::InvariantCulture)`], {
    windowsHide: true, timeout: 20_000, env: { ...process.env, CONNECT_CODE: CODE, CONNECT_IDLE: HELPER },
  });
  const seconds = Number(stdout.trim());
  return Number.isFinite(seconds) && stdout.trim() ? seconds : null;
}

/** Whether nobody has been at the PC since the start of this call or before it. Takes up to a minute when somebody was there just now. */
export async function isAway(over = () => false) {
  try {
    const first = await untouched();
    if (first === null || first >= LONG) return first !== null;
    const began = Date.now();
    while (Date.now() - began < (LONG - first) * 1000 + 500) {
      if (over()) return false;
      await new Promise((done) => setTimeout(done, 1000));
    }
    return (await untouched()) >= LONG;
  } catch {
    return false;
  }
}
