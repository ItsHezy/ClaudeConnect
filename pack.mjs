// Puts together what a release on GitHub offers, in dist: the app, its version for the update check, and the part for the PC.
//   node pack.mjs <signed APK>
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('.', import.meta.url));
const dist = join(root, 'dist');
const pc = join(dist, 'pc');
const apk = process.argv[2];
if (!apk) throw new Error('Usage: node pack.mjs <signed APK>');

rmSync(dist, { recursive: true, force: true });
mkdirSync(pc, { recursive: true });

const gradle = readFileSync(join(root, 'android', 'app', 'build.gradle.kts'), 'utf8');
const version = { code: Number(/versionCode = (\d+)/.exec(gradle)[1]), name: /versionName = "([\d.]+)"/.exec(gradle)[1] };
writeFileSync(join(dist, 'version.json'), `${JSON.stringify(version)}\n`);
copyFileSync(apk, join(dist, 'claude-connect.apk'));

for (const part of ['setup.mjs', 'LICENSE', 'skill/text-me', 'skill/autostart.ps1', 'server/api', 'server/lib']) cpSync(join(root, part), join(pc, part), { recursive: true });
const zip = join(dist, 'claude-connect-pc.zip');
execFileSync('powershell.exe', ['-NoProfile', '-Command', `Compress-Archive -Path '${pc}\\*' -DestinationPath '${zip}'`], { stdio: 'inherit' });
rmSync(pc, { recursive: true });

const sums = ['claude-connect.apk', 'claude-connect-pc.zip'].map((f) => `${createHash('sha256').update(readFileSync(join(dist, f))).digest('hex')}  ${f}`);
writeFileSync(join(dist, 'SHA256SUMS.txt'), `${sums.join('\n')}\n`);
console.log(`Claude Connect ${version.name} (${version.code})\n${sums.join('\n')}`);
