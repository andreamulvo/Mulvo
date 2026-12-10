# Sticker WhatsApp con audio

Web app: carichi un video (o incolli un link Instagram/TikTok), scegli il pezzo e ottieni:

- **sticker-con-audio.mp4**: 512×512 con audio, da importare nell'editor sticker di WhatsApp (sticker sonori)
- **sticker.webp**: sticker animato 512×512, ≤ 500 KB, senza audio
- **audio.ogg**: solo l'audio (Opus)

## Requisiti
- Node.js 18+
- ffmpeg (con libwebp, libx264, libopus)
- yt-dlp (`pip install -U yt-dlp`), solo per i link

## Avvio
```bash
npm install
npm start
```
Poi apri http://localhost:3000

I file temporanei stanno in `$TMPDIR/sticker-jobs` e vengono cancellati dopo 1 ora.

## Metterla online (pubblica) con Render

GitHub Pages non basta, perché l'app ha bisogno di un server con ffmpeg. Render la costruisce dal `Dockerfile`:

1. Vai su https://render.com, accedi con GitHub e scegli **New → Web Service**.
2. Seleziona il repository `andreamulvo/mulvo` e il branch con questa cartella.
3. **Root Directory:** `sticker-app` · **Language/Runtime:** Docker · **Instance type:** Free.
4. Crea il servizio: dopo qualche minuto hai un indirizzo pubblico `https://<nome>.onrender.com`.

Note:
- Sul piano gratuito il servizio si addormenta dopo un po' di inattività: la prima apertura richiede ~30 secondi.
- Variabile opzionale `MAX_JOBS` (default 2): conversioni contemporanee massime.
- Instagram e TikTok bloccano spesso i download dai server cloud: i link possono fallire, il caricamento di file funziona sempre.
- Usa solo contenuti propri o che hai il diritto di riutilizzare.
