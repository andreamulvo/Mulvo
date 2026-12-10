// Sticker WhatsApp con audio — server Express
// Richiede ffmpeg e yt-dlp nel PATH.
const express = require('express');
const multer = require('multer');
const { spawn } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const os = require('os');

const PORT = process.env.PORT || 3000;
const JOBS_DIR = path.join(os.tmpdir(), 'sticker-jobs');
const JOB_TTL_MS = 60 * 60 * 1000; // i file vengono cancellati dopo 1 ora
const MAX_UPLOAD = 100 * 1024 * 1024; // 100 MB
const WEBP_MAX_BYTES = 500 * 1024; // limite WhatsApp per sticker animati
const MAX_DURATION = 10; // secondi

// Solo questi host sono accettati per i link (evita di scaricare da indirizzi arbitrari).
const ALLOWED_HOSTS = [
  'instagram.com', 'www.instagram.com', 'instagr.am',
  'tiktok.com', 'www.tiktok.com', 'vm.tiktok.com', 'vt.tiktok.com', 'm.tiktok.com',
];

fs.mkdirSync(JOBS_DIR, { recursive: true });

const app = express();
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

// ---------- limite di lavori simultanei (per l'uso pubblico) ----------
const MAX_BUSY = Number(process.env.MAX_JOBS) || 2;
let busy = 0;
function limit(handler) {
  return async (req, res) => {
    if (busy >= MAX_BUSY) return res.status(429).json({ error: 'Il server è occupato, riprova tra qualche secondo.' });
    busy++;
    try { await handler(req, res); } finally { busy--; }
  };
}

// ---------- utilità ----------
function newJob() {
  const id = crypto.randomBytes(12).toString('hex');
  const dir = path.join(JOBS_DIR, id);
  fs.mkdirSync(dir);
  return { id, dir };
}

function jobDir(id) {
  if (!/^[a-f0-9]{24}$/.test(id || '')) return null;
  const dir = path.join(JOBS_DIR, id);
  return fs.existsSync(dir) ? dir : null;
}

function findSource(dir) {
  const f = fs.readdirSync(dir).find((n) => n.startsWith('source.') && !n.endsWith('.part'));
  return f ? path.join(dir, f) : null;
}

function run(cmd, args, { timeout = 120000 } = {}) {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '', err = '';
    const t = setTimeout(() => { p.kill('SIGKILL'); reject(new Error(`${cmd}: timeout`)); }, timeout);
    p.stdout.on('data', (d) => { out += d; });
    p.stderr.on('data', (d) => { err += d; if (err.length > 20000) err = err.slice(-20000); });
    p.on('error', (e) => { clearTimeout(t); reject(e); });
    p.on('close', (code) => {
      clearTimeout(t);
      code === 0 ? resolve(out) : reject(new Error(`${cmd} è uscito con codice ${code}: ${err.slice(-600)}`));
    });
  });
}

async function probe(file) {
  const out = await run('ffprobe', ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', file]);
  const j = JSON.parse(out);
  const v = j.streams.find((s) => s.codec_type === 'video');
  return {
    duration: parseFloat(j.format.duration) || 0,
    hasAudio: j.streams.some((s) => s.codec_type === 'audio'),
    width: v ? v.width : 0,
    height: v ? v.height : 0,
  };
}

function videoFilter({ mode, fps, bg }) {
  const f = [];
  if (fps) f.push(`fps=${fps}`);
  if (mode === 'fill') {
    f.push('scale=512:512:force_original_aspect_ratio=increase', 'crop=512:512');
  } else {
    // "fit": il video intero, bordi trasparenti (WebP) o colorati (MP4)
    f.push('scale=512:512:force_original_aspect_ratio=decrease', 'format=rgba',
      `pad=512:512:(ow-iw)/2:(oh-ih)/2:color=${bg}`);
  }
  return f.join(',');
}

// ---------- API ----------
const upload = multer({
  storage: multer.diskStorage({
    destination: (req, file, cb) => { const j = newJob(); req.job = j; cb(null, j.dir); },
    filename: (req, file, cb) => {
      const ext = (path.extname(file.originalname) || '.mp4').toLowerCase().replace(/[^.a-z0-9]/g, '');
      cb(null, 'source' + ext);
    },
  }),
  limits: { fileSize: MAX_UPLOAD },
  fileFilter: (req, file, cb) => cb(null, /^video\//.test(file.mimetype)),
});

app.post('/api/upload', upload.single('video'), async (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'Carica un file video.' });
  try {
    const info = await probe(req.file.path);
    res.json({ jobId: req.job.id, ...info });
  } catch (e) {
    res.status(400).json({ error: 'Il file non sembra un video leggibile.' });
  }
});

app.post('/api/fetch', limit(async (req, res) => {
  let url;
  try { url = new URL(String(req.body.url || '').trim()); } catch { return res.status(400).json({ error: 'Link non valido.' }); }
  if (url.protocol !== 'https:' || !ALLOWED_HOSTS.includes(url.hostname.toLowerCase())) {
    return res.status(400).json({ error: 'Sono supportati solo link https di Instagram e TikTok.' });
  }
  const job = newJob();
  try {
    await run('yt-dlp', [
      '--no-playlist', '--no-warnings', '--quiet',
      '--max-filesize', '100M',
      '-f', 'bv*[ext=mp4]+ba[ext=m4a]/b[ext=mp4]/bv*+ba/b',
      '--merge-output-format', 'mp4',
      '-o', path.join(job.dir, 'source.%(ext)s'),
      url.href,
    ], { timeout: 180000 });
    const src = findSource(job.dir);
    if (!src) throw new Error('nessun file scaricato');
    const info = await probe(src);
    res.json({ jobId: job.id, ...info });
  } catch (e) {
    console.error(e.message);
    fs.rmSync(job.dir, { recursive: true, force: true });
    res.status(502).json({
      error: 'Non sono riuscito a scaricare il video. Il post potrebbe essere privato, richiedere il login, ' +
        'oppure la piattaforma ha cambiato qualcosa (prova ad aggiornare yt-dlp). In alternativa scaricalo e caricalo come file.',
    });
  }
}));

app.get('/api/source/:id', (req, res) => {
  const dir = jobDir(req.params.id);
  const src = dir && findSource(dir);
  if (!src) return res.sendStatus(404);
  res.sendFile(src);
});

app.post('/api/convert', limit(async (req, res) => {
  const dir = jobDir(req.body.jobId);
  const src = dir && findSource(dir);
  if (!src) return res.status(404).json({ error: 'Video non trovato (forse è scaduto: ricaricalo).' });

  const start = Math.max(0, Number(req.body.start) || 0);
  const duration = Math.min(MAX_DURATION, Math.max(0.5, Number(req.body.duration) || 5));
  const mode = req.body.mode === 'fill' ? 'fill' : 'fit';
  const bgHex = /^#[0-9a-f]{6}$/i.test(req.body.bg || '') ? req.body.bg.slice(1) : 'ffffff';

  try {
    const info = await probe(src);
    const trim = ['-ss', String(start), '-t', String(duration), '-i', src];
    const out = {};

    // 1) MP4 quadrato 512x512 CON audio: da importare nell'editor sticker di WhatsApp (sticker sonori)
    const mp4 = path.join(dir, 'sticker-con-audio.mp4');
    await run('ffmpeg', ['-y', ...trim,
      '-vf', videoFilter({ mode, fps: 30, bg: '0x' + bgHex }) + ',format=yuv420p',
      '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23', '-profile:v', 'main',
      ...(info.hasAudio ? ['-c:a', 'aac', '-b:a', '128k', '-ac', '2'] : ['-an']),
      '-movflags', '+faststart', '-shortest', mp4]);
    out.mp4 = { file: 'sticker-con-audio.mp4', size: fs.statSync(mp4).size };

    // 2) WebP animato 512x512 (sticker classico, senza audio) ≤ 500 KB: abbassa qualità/fps finché ci sta
    const webp = path.join(dir, 'sticker.webp');
    const attempts = [[15, 70], [15, 55], [12, 45], [10, 40], [10, 30], [8, 25], [6, 20]];
    let ok = false;
    for (const [fps, q] of attempts) {
      await run('ffmpeg', ['-y', ...trim,
        '-vf', videoFilter({ mode, fps, bg: '0x00000000' }),
        '-an', '-c:v', 'libwebp_anim', '-lossless', '0', '-q:v', String(q),
        '-compression_level', '6', '-loop', '0', webp]);
      if (fs.statSync(webp).size <= WEBP_MAX_BYTES) { ok = true; break; }
    }
    out.webp = { file: 'sticker.webp', size: fs.statSync(webp).size, withinLimit: ok };

    // 3) Solo audio (Opus/OGG, il formato dei vocali WhatsApp)
    if (info.hasAudio) {
      const ogg = path.join(dir, 'audio.ogg');
      await run('ffmpeg', ['-y', ...trim, '-vn', '-c:a', 'libopus', '-b:a', '64k', ogg]);
      out.audio = { file: 'audio.ogg', size: fs.statSync(ogg).size };
    }

    res.json({ jobId: req.body.jobId, hasAudio: info.hasAudio, outputs: out });
  } catch (e) {
    console.error(e.message);
    res.status(500).json({ error: 'Conversione fallita.' });
  }
}));

app.get('/api/file/:id/:name', (req, res) => {
  const dir = jobDir(req.params.id);
  const allowed = ['sticker.webp', 'sticker-con-audio.mp4', 'audio.ogg'];
  if (!dir || !allowed.includes(req.params.name)) return res.sendStatus(404);
  const f = path.join(dir, req.params.name);
  if (!fs.existsSync(f)) return res.sendStatus(404);
  if (req.query.download) res.attachment(req.params.name);
  res.sendFile(f);
});

app.use((err, req, res, next) => {
  if (err && err.code === 'LIMIT_FILE_SIZE') return res.status(413).json({ error: 'File troppo grande (max 100 MB).' });
  console.error(err);
  res.status(500).json({ error: 'Errore interno.' });
});

// Pulizia periodica dei lavori vecchi
setInterval(() => {
  for (const id of fs.readdirSync(JOBS_DIR)) {
    const d = path.join(JOBS_DIR, id);
    try { if (Date.now() - fs.statSync(d).mtimeMs > JOB_TTL_MS) fs.rmSync(d, { recursive: true, force: true }); } catch {}
  }
}, 10 * 60 * 1000).unref();

app.listen(PORT, () => console.log(`Sticker app su http://localhost:${PORT}`));
