# ChemistVoice Web

Billing and inventory for small Indian medical stores. You can update stock by voice, from an invoice photo, or by hand, and every change goes into a full audit trail. It is an installable, offline-first PWA: the database (SQLite), matching, OCR and speech models all run in your browser, on your device.

> **Status: all five milestones (P1–P5) are built.** Lint, typecheck, 141 unit tests, 26 Playwright tests and the accuracy gates pass. What has *not* been tried on real hardware is listed under [Not yet verified](#not-yet-verified).

## Open in GitHub Codespaces

1. On the repository page, click **Code → Codespaces → Create codespace on main**.
2. Wait for the container to finish building. It runs `npm ci` and installs Playwright's Chromium with its Linux libraries, so you have nothing to install yourself. The terminal shows `Done` when it is finished.
3. In the terminal, run:

   ```sh
   npm run dev
   ```

4. A notification says *"Your application running on port 5173 is available"*. Click **Open in Browser**. If you miss it, open the **Ports** tab, find port **5173 (Vite dev server)** and click the globe icon.

   The forwarded address looks like `https://<codespace-name>-5173.app.github.dev`. It is HTTPS, so it is a *secure context*, which is what OPFS storage, service workers, the microphone and the camera all require. Leave the port **Private**: the app sends your GitHub session cookie with its own requests, including the manifest, so it works without making the port public.

5. On first run, enter the shop name, the owner's name and a 4–6 digit PIN. Tick **Load demo stock** to get two sample purchase invoices, with some batches near expiry and some low on stock.

Codespaces has no microphone or camera. Every voice and image feature can also be driven by a **Type a command** box, an **Upload audio** button (both at the top of every screen) and image uploads: **Purchases → From invoice photo** and **Scan from a photo…** in the barcode dialog both accept a picture file. To try voice in Codespaces, upload one of the clips in `fixtures/audio/synthetic/` after setting up a speech engine (below).

### Run the production build (service worker, install, offline)

The service worker only exists in the production build:

```sh
npm run build && npm run preview
```

Then open port **4173 (Vite preview)** from the Ports tab, the same way as above.

- **Install:** use the app's **Install** button, or the install icon at the right of Chrome's address bar. The installed app opens in its own window and has shortcuts for New Bill, Quick Sale and Add Stock (right-click the app icon).
- **Test offline:** load the app once and wait for "Ready to work offline". Then open DevTools (F12), go to **Network → Throttling → Offline** (or **Application → Service workers → Offline**) and reload. Everything keeps working, including deep links such as `/inventory`.
- **Updates:** a new build shows "Update available, reload". While a bill, quick sale or purchase is being entered, the banner does not offer the reload; it offers it again once you have saved or cleared it.

## Using the app

- **Sign in.** Every change is recorded against the signed-in user. **Switch user** asks for a PIN; five wrong PINs lock the screen for 30 seconds. The owner adds staff and can disable them in **Settings → Users**. Only the owner can change shop details, the bill prefix, or restore a backup.
- **Bill.** The layout is built for the keyboard. Stock is taken earliest expiry first and can come from more than one batch. You can sell by box, strip or loose tablet. Each line shows the batch, its expiry and the stock left afterwards. A line that cannot be sold, for example because there is not enough stock, turns red and blocks saving. An unsaved bill survives a reload in the same tab.
- **Quick sale** takes stock off with no bill and no customer, after a before → after preview.
- **Purchases.** Enter the supplier invoice row by row: batch, expiry (`MM/YY`), quantity, free quantity, rate, MRP, GST and discount. If you type the invoice total, the rows must add up to within ₹1.
- **Purchases from an invoice photo.** **Purchases → 📷 From invoice photo**, then take or choose a photo. The text is read on this device (Tesseract), a tilted photo is straightened, and the rows open in an editable review table next to the photo:
  - **Red** rows break a rule: qty × rate must equal the printed amount within ₹1, expiry must be in the future, the batch must be present, the product must be chosen. The rows must also add up to the printed total, and the supplier GSTIN check digit must be right.
  - **Amber "check"** marks a field the reader was unsure of: low OCR confidence, characters it had to correct, an unclear product name, or a disagreement with the second reader (below). Edit the field, or press **✓** once you have compared the row with the paper.
  - Nothing is saved until you press **Save purchase**, and Save stays disabled while anything is red or amber. The photo is kept with the purchase as evidence (**Purchases → Photo**, and linked from the audit log). Product choices you make for an invoice spelling are remembered as taught names.
- **Customer returns.** Open a bill (**Bills**), press **Return items**, enter how many base units come back, and choose a cash, UPI or khata-credit refund. The stock goes back to the batch it was sold from.
- **Barcodes.** A USB scanner works in every product search. The **Scan** button next to a search, and the product form's barcode field, open the camera (or **Scan from a photo…**). Chrome on Android and macOS has a built-in barcode reader; elsewhere the app uses its own bundled reader (ZXing, WebAssembly).
- **Timelines and recall.** Each product page has a **Stock history** with a batch filter. Each batch has a **Recall list**: every bill and customer it was sold to. Both export to CSV and PDF.
- **Audit log** (Alt+Shift+L). Filter by date, user, action, source or text; open any entry to see its before and after values; export to CSV or PDF; **Verify audit chain**.
- **Undo.** **Home → Recent changes**, a toast's **Undo** button, **Cancel bill** and a purchase's **Cancel** button all add reversing stock movements. Nothing is deleted.
- **Adjust stock / write off** (product page or Alerts) needs a reason.

### Commands (typed or spoken)

Type into the box at the top of any screen (Ctrl+K), or speak (hold **🎤 Hold to talk**, hold **Space**, or press **Ctrl+M** to start and again to stop), in Hindi, English or a mix, in any word order:

- **Sell:** "Combiflam 1 patta de diya", "sold 2 tablets Crocin", "dedh patta Dolo 650 becha". In the bill screen, "dolo 650 5 goli" adds a bill line instead.
- **Add stock:** "Dolo 650 das patta add karo" opens purchase entry with the product and quantity filled in. You type the batch, expiry and rate; voice never sets them.
- **Adjust:** "Crocin Advance 2 patta damage ho gaya" opens the adjustment form. You choose the batch.
- **Undo:** "pichla wala cancel karo" or "undo" shows your last change and asks before reversing it.
- **Questions (no confirmation):** "Pan 40 kitna hai", "Montair LC kahan hai", "Allegra 120 kitne ka hai", "paracetamol wali dawa dikhao", "kya mangana hai", "expiry wali dawai dikhao".

Nothing is written until you confirm a card showing the name, strength, form, quantity and the resulting stock:

- **Auto-confirm** (saved after a visible 4-second countdown; **Esc** or **Undo** cancels it) applies only to a sale where all of these hold: the best match scores ≥ 0.85 and is ≥ 0.15 ahead of the next; every spoken name word matched exactly or by identical sound; no other product has a similar name (same brand at another strength, e.g. Pan 40 / Pan D); the unit was said right after the number and the product is sold in that unit; and nothing said contradicts the product (strength, form).
- Otherwise you get a **pick list** of the top 3 with their scores and the reason. Press **1–3**, then **Enter**, or **None of these — search**.
- Choosing anything other than the top match **teaches the name**: next time that phrase goes straight to your choice. **Teach names** (Alt+Shift+T) lists the taught names, adds new ones and lets you test a phrase.

### Keyboard shortcuts

| Where | Keys | Action |
|---|---|---|
| Anywhere | Alt+Shift+H / B / Q / I / P / K / A / R / L / T / D / S | Home, Bill, Quick sale, Inventory, Purchases, Khata, Alerts, Reports, Audit log, Teach names, Debug, Settings |
| Anywhere | Ctrl+K | Type a command |
| Anywhere (outside text boxes) | Hold Space | Push to talk; release to stop. Esc cancels |
| Anywhere | Ctrl+M | Start talking; press again to stop |
| Command card | 1 / 2 / 3, Enter, Esc | Pick a match, confirm, cancel (Esc also cancels an auto-confirm countdown) |
| Bill | F3 or `/` | Jump to the medicine search |
| Bill | ↑ ↓, Enter | Pick a search result and add it; the cursor moves to its quantity |
| Bill | Enter (in quantity) | Back to search for the next item |
| Bill | Alt+Del | Remove the current line |
| Bill | Alt+C / Alt+U / Alt+R | Cash / UPI / Udhar (credit) |
| Bill | Alt+G | Switch between a GST invoice and a bill of supply |
| Bill | F2 or Ctrl+Enter | Save the bill |
| Any search box | Scan a barcode | A USB barcode scanner types the code and presses Enter, which picks the product |

## Run on your own machine

You need Node.js 22.18 or newer (Node 26 LTS recommended) and Chrome or Edge.

```sh
npm ci
npx playwright install chromium   # only for the end-to-end tests
npm run dev                       # http://localhost:5173
```

## Scripts

| Command | What it does |
|---|---|
| `npm run dev` | Dev server on 0.0.0.0:5173 with hot reload (also through the Codespaces HTTPS URL) |
| `npm run build` | Typecheck, accuracy gates (`npm run eval`), production build into `dist/`, then the size check: fails if the precached app shell is over 3 MB gzip |
| `npm run preview` | Serve `dist/` on 0.0.0.0:4173 (real service worker) |
| `npm run check` | Lint + typecheck + unit tests |
| `npm test` | Unit tests (Vitest, Node, in-memory SQLite) |
| `npm run test:e2e` | Builds, serves on :4173 and runs Playwright in headless Chromium |
| `npm run lint` / `npm run typecheck` | ESLint (zero warnings allowed) / `tsc` for app, worker and Node projects |
| `npm run icons` | Regenerate the PWA icons in `public/icons/` |
| `npm run eval:speech` | Transcribe `fixtures/audio` clips with Whisper tiny/base in Node and save the transcripts (downloads models once) |
| `npm run eval` | Accuracy report for commands, speech transcripts and invoice photos; fails if a gate is missed (`--all` lists every phrase, `--ocr-refresh` re-runs OCR instead of using the cache). Also runs inside `npm run build` |
| `npm run fixtures:invoices` | Regenerate the synthetic invoice images and `fixtures/invoices/expected.json` (uses Playwright's Chromium) |

## How data is kept

- **One SQLite file per browser profile.** It lives in the origin private file system (OPFS) and uses SQLite's `opfs-sahpool` storage layer, which does not need cross-origin isolation or SharedArrayBuffer. All SQL runs in a Web Worker.
- **Stock is never edited.** Each change appends a row to `stock_movements`, such as a purchase, sale, quick sale, adjustment, return or undo. A batch's stock is the sum of its movements, in whole base units (tablets, capsules, ml, pieces). Money is stored as integer paise. Undo writes a reversing movement; nothing is deleted.
- **Audit chain.** Every change also writes an `audit_log` row in the same transaction: hash = SHA-256(previous hash + row). **Settings → Verify audit chain** recomputes the whole chain and checks stock totals against the movements.
- **Several tabs.** Only one tab can open the database file at a time. The first tab holds a Web Lock and saves changes. Other tabs open **read-only**: they show live data, which the main tab serves to them, but refuse changes. Click **Use this tab instead** to move the database to another tab. If the main tab closes, the next tab takes over automatically.
- **Nothing leaves the device** unless you explicitly turn on an online option (for example, browser cloud speech recognition, which asks first).
- **Backups.** **Settings → Backup**: choose a passphrase and press **Back up now** to download a single encrypted file (AES-GCM, PBKDF2 passphrase). A banner reminds you when the last backup is more than 7 days old. **Restore** (owner only, or **Moving from another device?** on the first-run screen) checks file integrity, the audit chain and stock totals before it replaces anything. **Clear all data…** asks you to type DELETE.
- **Storage.** **Settings** shows the quota used and whether the browser has granted persistent storage; a banner warns when less than 200 MB is free.

If the browser has no OPFS, the app still runs from memory and shows a red **Not saved on this device** banner.

## Speech: what runs where

**Settings → AI on this device** runs a capability check at start-up and shows which "rung" each task uses. Speech uses the best rung available:

1. **Browser on-device recognition.** Web Speech with `processLocally`. Press **Install** for hi-IN or en-IN; Chrome downloads the language. The browser reports no download progress, only when it is done.
2. **Offline engine.** Whisper (base recommended, ~77 MB; or tiny, ~41 MB) running in a worker with WebAssembly. Press **Download for offline use**. The files come from Hugging Face once and are then kept in this browser; the engine runs offline after that. It never downloads anything unless you press the button.
3. **Browser cloud recognition.** Off until you agree in a dialog; your agreement is recorded in the audit log. While it is on, your voice is sent to the browser maker's service, only while you hold the mic.
4. **Typed commands.** Always available.

**Shop mode** keeps the screen on. The optional **wake phrase** (e.g. "suniye Dolo 650 do patta becha") works only with on-device recognition and only while the tab is visible.

**/debug** (Alt+Shift+D) shows every stage of a typed, uploaded or spoken command: transcript and alternatives, recogniser repairs, tokens, intent scores, top 3 matches and the decision, with timings. It can also score the labelled phrases, or a speech rung on a set of audio clips, on this device.

## Language model and OCR: what runs where

**Language model (helper only).** It is used only when the rule parser finds no command in what you said, and to cross-check invoice rows. Its answer must be JSON matching a fixed schema; every product id must be one the app offered and still exist; then the command is rebuilt as plain text and re-parsed by the rules, which must agree. It never auto-confirms: you always get a pick card. Anything invalid is discarded and shown on /debug as text, never as HTML.

1. **Chrome's built-in model** (Prompt API), if Chrome reports it available. **Settings → AI on this device → Download built-in model** starts Chrome's own download, with progress.
2. **Small local model** (Qwen2.5 0.5B Instruct, about 480 MB, WebGPU only). Off by default; tick it and press **Download**.
3. **None.** Everything works without a model.

**Invoice OCR.** Rung 1 is Tesseract (English) in a worker. Its files are part of the app (about 3 MB, not fetched from a CDN) and are stored for offline use the first time you read an invoice, or when you press **Download for offline use**. Rung 2: if Chrome's built-in model accepts images, it reads the same photo as a second reader. Any field where the two disagree is marked amber with both values; the second reader never overwrites what OCR read. Turn it off in Settings.

**Invoice accuracy.** `fixtures/invoices/` has 5 synthetic invoices in two layouts, each as a clean PNG and a tilted, blurred JPEG. One invoice contains deliberate errors (wrong amount, expired batch, bad GSTIN check digit). `npm run eval` scores every field and gates on: every deliberate error flagged, and **no wrong field left unflagged**. OCR output is cached in `ocr-cache.json` by image hash, so the eval is fast and the same on every machine; `--ocr-refresh` re-runs Tesseract. To test your own invoices, upload a photo on **/debug → Upload invoice image**: it shows every OCR line with its confidence, the parsed rows, the checks and the second reader's answer.

## Voice accuracy and your own recordings

- `npm run eval:speech` runs Whisper tiny and base in Node on `fixtures/audio` and saves the transcripts. It downloads the models once (about 120 MB, cached in `node_modules/.cache`).
- `npm run eval` re-scores those transcripts for every rung. The "wrong auto-confirm = 0" gate applies to speech rungs as well.
- The bundled clips are **synthetic**: Windows' US-English voices reading romanised Hindi (`npm run fixtures:audio`, Windows only). They are a rough check, not a measure of real-world accuracy.
- To measure on real voices, add recordings: see [fixtures/audio/README.md](fixtures/audio/README.md). Browser rungs (on-device, cloud) can be scored on /debug.

## Troubleshooting

- **Yellow "Read-only" bar:** ChemistVoice is open in another tab or window. Use that one, close it, or click **Use this tab instead**.
- **Blank page or "Invalid Host header" in Codespaces:** open the URL from the Ports tab, not `localhost`. The dev server accepts `*.app.github.dev`.
- **Hot reload not updating in Codespaces:** stop the dev server and start it again from the Codespaces terminal (it sets `CODESPACES=true`, which points the HMR socket at port 443).
- **Logs:** Settings → Logs shows errors from this device. They are never uploaded.
- **Camera or microphone blocked:** click the lock icon in the address bar, allow it, and try again. Photo and audio upload work without either permission.
- **Invoice photo reads badly:** photograph the page flat, filling the frame, in good light. Anything the reader is unsure of is marked for you to check; you can always correct the rows by hand.

## Not yet verified

These parts are built and feature-detected but could not be tried here (headless Chromium, no GPU, no camera or microphone):

- Chrome's built-in model (Prompt API), both as command helper and as invoice second reader.
- The local WebGPU language model.
- Live camera scanning (scanning from a photo is tested). Desktop Chrome on Windows and Linux has no built-in barcode reader, so the bundled ZXing reader is used there.
- Web Speech on-device and cloud recognition, and real (non-synthetic) voices.
- Real supplier invoices: the OCR fixtures are synthetic.
