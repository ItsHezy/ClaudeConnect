"""Puts sound under the picture.

  python mix.py picture.mp4 sound/ out.mp4                    the trailer's own music
  python mix.py picture.mp4 sound/ out.mp4 --song Fights.mp3  another song at 114 BPM. Its drop lands on the drop of the picture.
  python mix.py picture.mp4 sound/ out.mp4 --silent-music     effects only

--drop 33.68 sets the second of the drop by hand, if the found one is wrong.
"""
import argparse, os, re, subprocess, tempfile
import numpy as np
from scipy.io import wavfile
from scipy.signal import butter, sosfilt

SR, BEAT, DROP, END = 48000, 60 / 114, 12, 58
N = int(SR * END * BEAT)

def decode(path):
    raw = subprocess.run(['ffmpeg', '-v', 'error', '-i', path, '-f', 'f32le', '-ac', '2', '-ar', str(SR), '-'], capture_output=True, check=True).stdout
    return np.frombuffer(raw, np.float32).reshape(-1, 2).astype(float)

def find_drop(x):
    """The moment the song jumps from quiet to loud and stays there, moved onto its beat."""
    hop = 240
    mono = x.mean(1); low = sosfilt(butter(4, 160 / (SR / 2), output='sos'), mono)
    frames = len(mono) // hop
    env = lambda s: np.sqrt((s[:frames * hop].reshape(frames, hop) ** 2).mean(1))
    loud, bass = env(mono), env(low); per = BEAT * SR / hop
    total = np.concatenate([[0], np.cumsum(loud + bass)]); w = int(round(8 * per))
    score = np.array([(total[i + w] - total[i]) - 1.4 * (total[i] - total[i - w]) if i >= w and i + w < frames else -1e9 for i in range(frames)])
    score[:int(DROP * per)] = -1e9
    rough = int(score.argmax())
    # Kicks after it tell where the beat sits.
    flux = np.maximum(0, np.diff(np.log(bass + 1e-3), prepend=np.log(bass[0] + 1e-3)))
    def comb(offset): return sum(flux[max(0, i - 1):i + 2].max() for i in (int(round(rough + offset + k * per)) for k in range(16)) if 0 < i < frames - 2)
    span = np.arange(-per / 2, per / 2, .5); best = span[int(np.argmax([comb(o) for o in span]))]
    return (rough + best) * hop / SR

def loudness(path):
    log = subprocess.run(['ffmpeg', '-hide_banner', '-nostats', '-i', path, '-af', 'ebur128=framelog=quiet:peak=true', '-f', 'null', '-'], capture_output=True, text=True).stderr
    return float(re.findall(r'I:\s+(-?[\d.]+) LUFS', log)[-1]), float(re.findall(r'Peak:\s+(-?[\d.]+) dBFS', log)[-1])

if __name__ == '__main__':
    a = argparse.ArgumentParser(); a.add_argument('picture'); a.add_argument('sound'); a.add_argument('out'); a.add_argument('--song'); a.add_argument('--drop', type=float); a.add_argument('--silent-music', action='store_true'); a.add_argument('--loudness', type=float, default=-13)
    a = a.parse_args()
    t = np.arange(N) / SR / BEAT
    effects = decode(os.path.join(a.sound, 'effects.wav'))[:N]
    if a.silent_music: music = np.zeros((N, 2))
    elif a.song:
        song = decode(a.song); drop = a.drop if a.drop is not None else find_drop(song); print(f'drop of the song: {drop:.3f} s')
        i = int(round((drop - DROP * BEAT) * SR)); lead = max(0, -i); piece = song[max(0, i):max(0, i) + N - lead]
        music = np.zeros((N, 2)); music[lead:lead + len(piece)] = piece
        music *= .24 / np.sqrt((music[int(DROP * BEAT * SR):int(28 * BEAT * SR)] ** 2).mean())
        # A breath before the drop, and a soft end under the last card.
        music *= np.interp(t, [0, .25, 11.44, 11.5, 11.97, 12, 54.5, 57.8], [0, 1, 1, 0, 0, 1, 1, 0])[:, None]
    else: music = decode(os.path.join(a.sound, 'music.wav'))[:N]
    x = np.zeros((N, 2)); x[:len(music)] += music * .8; x[:len(effects)] += effects * (1.05 if not a.silent_music else 1.6)
    x *= np.interp(t, [0, 57.4, 58], [1, 1, 0])[:, None]
    with tempfile.TemporaryDirectory() as d:
        wav = os.path.join(d, 'mix.wav'); wavfile.write(wav, SR, x.astype(np.float32)); now, _ = loudness(wav)
        gain = (a.loudness if not a.silent_music else -18) - now
        subprocess.run(['ffmpeg', '-v', 'error', '-y', '-i', a.picture, '-i', wav, '-map', '0:v', '-map', '1:a', '-c:v', 'copy', '-af', f'volume={gain:.2f}dB,alimiter=limit=0.82:level=false:attack=2:release=60', '-ar', str(SR), '-c:a', 'aac', '-b:a', '320k', '-movflags', '+faststart', a.out], check=True)
    print('%s: %.1f LUFS, peak %.1f dB' % (a.out, *loudness(a.out)))
