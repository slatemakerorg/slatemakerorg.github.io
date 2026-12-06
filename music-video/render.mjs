// Renders index.html to an MP4: audio via OfflineAudioContext, frames via canvas, muxed by ffmpeg.
// Usage: node render.mjs [out.mp4] [fps] [audio file]     (needs playwright + ffmpeg)
//        node render.mjs --stills dir 3,20,40  -> PNG stills at those times
import { createRequire } from 'node:module';
const { chromium } = createRequire(import.meta.url)('playwright'); // resolves global installs via NODE_PATH too
import { spawn } from 'node:child_process';
import { writeFileSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const here = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] });
const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
page.on('console', m => { if (m.type() === 'error') console.error('[page]', m.text()); });
page.on('pageerror', e => console.error('[pageerror]', e.message));
await page.addInitScript(() => { window.__EXPORT = true; });
const pageFile = process.env.PAGE || 'index.html'; // PAGE=synth-draft.html renders the original synth version
await page.goto('file://' + path.join(here, pageFile));
const DUR = await page.evaluate(() => window.__song.DUR);

if (args[0] === '--stills') {
  mkdirSync(args[1], { recursive: true });
  for (const t of args[2].split(',').map(Number)) {
    const url = await page.evaluate(t => { window.__song.draw(t); return document.getElementById('c').toDataURL('image/png'); }, t);
    writeFileSync(path.join(args[1], `t${String(t).padStart(6, '0')}.png`), Buffer.from(url.split(',')[1], 'base64'));
  }
  await browser.close(); process.exit(0);
}

const out = args[0] || 'cream-cheese-moon.mp4', fps = Number(args[1] || 30);

// ---- audio ----
// The synth draft renders its own audio in the page; the recorded-song version muxes an audio file (3rd arg, default song.mp3).
let wavPath = args[2] || path.join(here, 'song.mp3');
if (await page.evaluate(() => !!window.__song.renderSong)) {
  wavPath = out.replace(/\.mp4$/, '') + '.wav';
  console.log('rendering audio…');
  const SR = 44100;
  const n = await page.evaluate(async (SR) => {
    const b = await window.__song.renderSong(SR); const L = b.getChannelData(0), R = b.getChannelData(1);
    const pcm = new Int16Array(L.length * 2);
    for (let i = 0; i < L.length; i++) { pcm[2 * i] = L[i] * 32767; pcm[2 * i + 1] = R[i] * 32767; }
    window.__pcm = new Uint8Array(pcm.buffer); return window.__pcm.length;
  }, SR);
  const chunks = []; const CH = 3 << 20;
  for (let o = 0; o < n; o += CH) chunks.push(Buffer.from(await page.evaluate(([o, CH]) => { const s = window.__pcm.subarray(o, o + CH); let r = ''; for (let i = 0; i < s.length; i += 32768) r += String.fromCharCode.apply(null, s.subarray(i, i + 32768)); return btoa(r); }, [o, CH]), 'base64'));
  const pcm = Buffer.concat(chunks); const h = Buffer.alloc(44);
  h.write('RIFF', 0); h.writeUInt32LE(36 + pcm.length, 4); h.write('WAVEfmt ', 8); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(2, 22);
  h.writeUInt32LE(SR, 24); h.writeUInt32LE(SR * 4, 28); h.writeUInt16LE(4, 32); h.writeUInt16LE(16, 34); h.write('data', 36); h.writeUInt32LE(pcm.length, 40);
  writeFileSync(wavPath, Buffer.concat([h, pcm]));
}

// ---- video ----
const ff = spawn('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'image2pipe', '-framerate', String(fps), '-c:v', 'mjpeg', '-i', '-', '-i', wavPath,
  '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '24', '-preset', 'medium', '-c:a', 'aac', '-b:a', '192k', '-shortest', '-movflags', '+faststart', out], { stdio: ['pipe', 'inherit', 'inherit'] });
const total = Math.floor(DUR * fps);
for (let f = 0; f < total; f++) {
  const url = await page.evaluate(t => { window.__song.draw(t); return document.getElementById('c').toDataURL('image/jpeg', 0.93); }, f / fps);
  if (!ff.stdin.write(Buffer.from(url.split(',')[1], 'base64'))) await new Promise(r => ff.stdin.once('drain', r));
  if (f % 300 === 0) console.log(`frame ${f}/${total}`);
}
ff.stdin.end(); await new Promise(r => ff.on('close', r));
await browser.close(); console.log('wrote', out);
