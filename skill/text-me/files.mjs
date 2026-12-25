// Pictures and files: preparing what Claude sends and fetching what the user sent.
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, extname, join, resolve } from 'node:path';
import { CONFIG, Problem, transfer } from './lib.mjs';
import { MOST, typeOf } from './pcfiles.mjs';

const MAX_BYTES = 3_000_000;
const INBOX = join(dirname(CONFIG), 'files');
/** Width and height of a PNG or JPEG, so the app can reserve the space. */
export function pixels(b) {
  if (b.length > 24 && b.readUInt32BE(0) === 0x89504e47) return { w: b.readUInt32BE(16), h: b.readUInt32BE(20) };
  if (b.length > 4 && b.readUInt16BE(0) === 0xffd8) {
    for (let i = 2; i + 9 < b.length && b[i] === 0xff; i += 2 + b.readUInt16BE(i + 2)) {
      const marker = b[i + 1];
      if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
        return { w: b.readUInt16BE(i + 7), h: b.readUInt16BE(i + 5) };
      }
    }
  }
  return {};
}

// Re-encodes as JPEG with at most 6 megapixels. System.Drawing ships with Windows, so nothing gets installed.
const SHRINK = `
$ErrorActionPreference = 'Stop'; Add-Type -AssemblyName System.Drawing
$img = [Drawing.Image]::FromFile($env:CC_IN)
$s = [Math]::Min(1, [Math]::Min([Math]::Sqrt(6e6 / ($img.Width * $img.Height)), 8000 / [Math]::Max($img.Width, $img.Height)))
$out = New-Object Drawing.Bitmap ([int][Math]::Max(1, $img.Width * $s)), ([int][Math]::Max(1, $img.Height * $s))
$g = [Drawing.Graphics]::FromImage($out); $g.Clear([Drawing.Color]::White)
$g.InterpolationMode = 'HighQualityBicubic'; $g.PixelOffsetMode = 'HighQuality'
$g.DrawImage($img, 0, 0, $out.Width, $out.Height)
if ($img.PropertyIdList -contains 274) { $out.SetPropertyItem($img.GetPropertyItem(274)) }
$codec = [Drawing.Imaging.ImageCodecInfo]::GetImageEncoders() | Where-Object MimeType -eq 'image/jpeg'
$p = New-Object Drawing.Imaging.EncoderParameters 1
foreach ($q in 85, 60, 35) {
  $p.Param[0] = New-Object Drawing.Imaging.EncoderParameter ([Drawing.Imaging.Encoder]::Quality), ([long]$q)
  $out.Save($env:CC_OUT, $codec, $p)
  if ((Get-Item $env:CC_OUT).Length -le ${MAX_BYTES}) { break }
}`;

function shrink(path) {
  const dir = mkdtempSync(join(tmpdir(), 'claude-connect-'));
  try {
    const out = join(dir, 'small.jpg');
    execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(SHRINK, 'utf16le').toString('base64')], {
      env: { ...process.env, CC_IN: path, CC_OUT: out }, stdio: 'ignore', timeout: 60_000, windowsHide: true,
    });
    return readFileSync(out);
  } catch {
    return null;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** Uploads a file and returns what the message has to say about it. */
export async function upload(input) {
  const path = resolve(input);
  if (!existsSync(path) || !statSync(path).isFile()) throw new Problem(`There is no file at ${path}`);
  const { size, mtimeMs } = statSync(path);
  let name = basename(path).slice(-120);
  if (size > MOST) throw new Problem(`${name} is ${Math.round(size / 1e6)} MB. The phone takes files up to ${MOST / 1e6} MB.`);
  let bytes = readFileSync(path);
  let type = typeOf(name);
  if (['image/png', 'image/jpeg', 'image/bmp'].includes(type) && (bytes.length > 1_000_000 || type === 'image/bmp')) {
    const small = shrink(path);
    if (small && small.length < bytes.length) {
      bytes = small;
      type = 'image/jpeg';
      name = `${basename(name, extname(name))}.jpg`;
    }
  }
  if (!bytes.length) throw new Problem(`${name} is empty`);
  const id = randomUUID();
  // Too big for the server. The message says where it is, and the phone loads it from this PC.
  if (bytes.length > MAX_BYTES) return { id, name, type, size, path, at: Math.floor(mtimeMs) };
  await transfer('PUT', `file?id=${id}`, bytes);
  return { id, name, type, size: bytes.length, ...pixels(bytes) };
}

/** Saves a file from the phone and returns its path. */
async function fetchFile(file) {
  mkdirSync(INBOX, { recursive: true });
  for (const old of readdirSync(INBOX)) {
    const path = join(INBOX, old);
    if (Date.now() - statSync(path).mtimeMs > 30 * 86_400_000) rmSync(path, { force: true });
  }
  // The name comes from outside, so only harmless characters stay.
  const safe = file.name.replace(/[^\p{L}\p{N}._ -]/gu, '_').replace(/^\.+/, '').slice(-80) || 'file';
  const path = join(INBOX, `${file.id.replace(/[^\w-]/g, '').slice(0, 8)}-${safe}`);
  if (!existsSync(path)) writeFileSync(path, await transfer('GET', `file?id=${encodeURIComponent(file.id)}`));
  return path;
}

/** A message from the phone as text for Claude, with its file saved on this PC. */
export async function readable(message) {
  const { text, file } = message;
  if (!file) return text;
  const kind = file.type.startsWith('image/') ? 'Picture' : 'File';
  let note;
  try {
    note = `[${kind} from the user, saved at ${await fetchFile(file)} - open it with the Read tool]`;
  } catch (error) {
    note = `[${kind} "${file.name}" could not be loaded: ${error.message}. Ask the user to send it again.]`;
  }
  return text ? `${text}\n${note}` : note;
}
