# Voice clips for the accuracy harness

`synthetic/` holds 39 clips generated with `npm run fixtures:audio`, which only runs on Windows. Windows' built-in US-English voices read the romanised Hindi phrases. That roughly imitates an accented Hinglish speaker, but it is **not** how people talk at a medical-store counter. Treat scores on these clips as a smoke test.

## Adding real recordings

1. Record short clips, one command each, 1–6 seconds long. A phone recorder is fine. Speak the way you would at the counter, with background noise if that's realistic.
2. Save them in this folder (or a subfolder) as `.wav`. WAV can be scored in Node; `.webm`, `.ogg`, `.mp3` and `.m4a` can only be scored on `/debug` in the browser.
3. Add each clip to `clips.json`:

   ```json
   { "file": "recorded/combiflam-1-patta.wav", "text": "Combiflam 1 patta de diya", "voice": "shop owner", "source": "recorded" }
   ```

   `text` must exactly match a `text` entry in `fixtures/commands.json`. Its labels (intent, products, quantity, unit) are what the clip is scored against. If the phrase is new, add it there first.

## Scoring

- **`npm run eval:speech`** transcribes every clip with Whisper tiny and base, in both Hindi and English settings, using Node. It prints per-rung accuracy and saves the transcripts to `transcripts.json`. The first run downloads the models from Hugging Face (about 120 MB, cached in `node_modules/.cache/transformers`).
- **`npm run eval`** re-scores the saved transcripts after any parser change, without loading the models. Intent and top-3 accuracy on clips are reported but not gated. The wrong-auto-confirm = 0 gate is applied to every speech rung.
- **Browser rungs** (Web Speech on-device and cloud) can't run in Node. To score them, open `/debug` → **Score a speech rung on audio clips** and select `clips.json` together with the audio files.

Recordings never leave your machine. Don't commit customers' voices to a public repository.
