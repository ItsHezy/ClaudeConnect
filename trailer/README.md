# Trailer for Claude Connect

30.5 seconds, 1920×1080, 60 fps, 114 BPM. The picture is a web page that is a pure function of time. The app in it is an English recreation, because the app itself is in German.

| File | What it does |
|---|---|
| `claude-connect-trailer.mp4` | The finished video with its own music. |
| `claude-connect-trailer-no-music.mp4` | The same with effects only, for adding a song in TikTok or an editor. |
| `index.html`, `src/` | The picture. Open it through a web server with `?play` to watch it, or with `#33` to see beat 33. |
| `src/intro.js`, `src/show.js`, `src/outro.js` | The scenes. All times are beats. |
| `render.mjs` | Renders the picture: `node render.mjs picture.mp4` |
| `sound.py` | Makes the music and the effects from scratch: `python sound.py sound` |
| `mix.py` | Puts sound under the picture, also another song (`--song`). |
| `shoot.mjs` | Pictures of single beats, for checking. |

Needs Node, Python with numpy and scipy, ffmpeg, and playwright-core with its Chromium. `PLAYWRIGHT` names the folder it is installed in.

## Another song

```
python mix.py claude-connect-trailer.mp4 sound with-fights.mp4 --song "Fights.mp3"
```

The song should have about 114 BPM. The script finds its drop and puts it on the drop of the picture, at 6.3 seconds. If it finds the wrong spot, add `--drop 33.68` with the right second.

"Fights" by AGST belongs to Epidemic Sound. It needs their subscription or a licence for the video, so the file is not part of this folder.

## Fonts

Archivo, Inter and Noto Serif, all under the SIL Open Font License (texts in `fonts/`).
