const { app, BrowserWindow, Menu, ipcMain, dialog } = require('electron');
const path = require('path'), fs = require('fs'), os = require('os');
const { spawn } = require('child_process');
const ffmpegPath = require('ffmpeg-static').replace('app.asar', 'app.asar.unpacked');
const X = require('./www/exporter.js')(ffmpegPath);

/* long exports and big projects need memory: raise the limit and keep a log of any crash */
try { app.commandLine.appendSwitch('js-flags', '--max-old-space-size=8192'); } catch (x) { }
const logPath = () => path.join(app.getPath('userData'), 'arvp-log.txt');
const log = m => { try { fs.appendFileSync(logPath(), new Date().toISOString() + ' ' + m + '\n'); } catch (x) { } };
process.on('uncaughtException', e => log('uncaughtException ' + (e && e.stack || e)));
process.on('unhandledRejection', e => log('unhandledRejection ' + (e && e.stack || e)));
try {
  app.on('child-process-gone', (e, d) => log('child-process-gone ' + JSON.stringify(d)));
  app.on('render-process-gone', (e, wc, d) => {
    log('render-process-gone ' + JSON.stringify(d));
    if (dialog) dialog.showMessageBox({ type: 'error', title: 'AR Video Pro', message: 'The editor window stopped working (reason: ' + d.reason + ').', detail: 'The details were saved in:\n' + logPath() + '\n\nIf this happened during an export, please tell the reason shown above.' }).then(() => { try { createWindow(); } catch (x) { } });
  });
} catch (x) { }

/* every export is saved automatically in the Downloads folder (no save dialog) */
const FILE_PREFIX = 'AR Video Pro_';
function outFile(dir, ext) {
  const d = new Date(), p = n => String(n).padStart(2, '0');
  const stamp = d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + '_' + p(d.getHours()) + '-' + p(d.getMinutes()) + '-' + p(d.getSeconds());
  dir = dir || app.getPath('downloads'); ext = ext || '.mp4';
  try { fs.mkdirSync(dir, { recursive: true }); } catch (x) { }
  let f = path.join(dir, FILE_PREFIX + stamp + ext), n = 1;
  while (fs.existsSync(f)) f = path.join(dir, FILE_PREFIX + stamp + '_' + (n++) + ext);
  return f;
}
const sleep = ms => new Promise(r => setTimeout(r, ms));
const tmpName = ext => path.join(os.tmpdir(), 'arvp-' + Date.now() + '-' + Math.random().toString(36).slice(2, 7) + ext);
/* the finished video is made in the temp folder first and then copied to Downloads. Writing straight into
   Downloads can fail on Windows when antivirus or OneDrive touches the new file, so the copy is retried
   and other folders are tried if Downloads cannot be written */
async function deliver(src, ext) {
  const dirs = [app.getPath('downloads')];
  for (const k of ['desktop', 'documents']) { try { dirs.push(app.getPath(k)); } catch (x) { } }
  dirs.push(os.homedir());
  let last = '';
  for (const d of dirs) for (let i = 0; i < 4; i++) {
    try { const f = outFile(d, ext); fs.copyFileSync(src, f); try { fs.unlinkSync(src); } catch (x) { } return { ok: true, name: path.basename(f), file: f }; }
    catch (x) { last = String(x); await sleep(600); }
  }
  log('deliver failed: ' + last);
  return { ok: false, error: 'Could not copy the finished video into your Downloads folder (' + last + '). It was kept at: ' + src };
}
/* run ffmpeg and return a short, readable reason if it fails */
function runFfmpeg(args) {
  return new Promise(res => {
    const p = spawn(ffmpegPath, args); let head = '', tail = '';
    p.stderr.on('data', d => { const s = String(d); if (head.length < 4000) head += s; tail = (tail + s).slice(-8000); });
    p.on('close', c => {
      if (c === 0) return res({ ok: true });
      const lines = (head + '\n' + tail).split(/[\r\n]+/).filter(l => /error|invalid|fail|denied|no space|unable|cannot|could not|not found|permission|trailer|muxing/i.test(l) && !/^\s*frame=/.test(l));
      const uniq = [...new Set(lines)].slice(-5).join(' | ');
      log('ffmpeg failed (code ' + c + '): ' + (uniq || tail.slice(-1500)));
      res({ ok: false, error: uniq || tail.slice(-400).replace(/\s+/g, ' ') });
    });
    p.on('error', x => res({ ok: false, error: String(x) }));
  });
}
function createWindow() {
  const win = new BrowserWindow({ width: 1280, height: 820, backgroundColor: '#0e0f13',
    webPreferences: { preload: path.join(__dirname, 'preload.js'), backgroundThrottling: false } });
  /* allow the ElevenLabs voice service to answer the app (Script to Voice) */
  win.webContents.session.webRequest.onHeadersReceived({ urls: ['https://api.elevenlabs.io/*'] }, (d, cb) => {
    const h = {}; for (const k in d.responseHeaders) if (!/^access-control-/i.test(k)) h[k] = d.responseHeaders[k];
    h['Access-Control-Allow-Origin'] = ['*']; h['Access-Control-Allow-Headers'] = ['*']; h['Access-Control-Allow-Methods'] = ['GET, POST, OPTIONS'];
    cb({ responseHeaders: h, statusLine: d.statusLine });
  });
  /* keep the menu bar hidden, but keep Ctrl+C / Ctrl+V / right click working in text boxes */
  Menu.setApplicationMenu(Menu.buildFromTemplate([{ label: 'Edit', submenu: [
    { role: 'undo' }, { role: 'redo' }, { type: 'separator' }, { role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'selectAll' }] }]));
  win.setMenuBarVisibility(false);
  win.webContents.on('context-menu', (e, p) => {
    if (!p.isEditable && !p.selectionText) return;
    Menu.buildFromTemplate([{ role: 'cut', enabled: p.editFlags.canCut }, { role: 'copy', enabled: p.editFlags.canCopy },
      { role: 'paste', enabled: p.editFlags.canPaste }, { type: 'separator' }, { role: 'selectAll' }]).popup();
  });
  win.loadFile('www/index.html');
}

/* convert a recorded WebM (or copy an MP4) into the final MP4 in Downloads */
async function finishVideo(tmp, ext) {
  if (ext === 'mp4') return deliver(tmp, '.mp4');
  const base = ['-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-r', '30', '-c:a', 'aac', '-b:a', '192k'];
  const tries = [
    [...base.slice(0, 2), '-preset', 'veryfast', '-crf', '19', ...base.slice(2), '-movflags', '+faststart'],
    [...base.slice(0, 2), '-preset', 'veryfast', '-crf', '21', ...base.slice(2)],
    [...base.slice(0, 2), '-preset', 'ultrafast', '-crf', '23', '-vf', 'scale=trunc(iw/2)*2:trunc(ih/2)*2', ...base.slice(2)]
  ];
  let lastErr = '';
  for (const t of tries) {
    const out = tmpName('.mp4'), r = await runFfmpeg(['-y', '-i', tmp, ...t, out]);
    let size = 0; try { size = fs.statSync(out).size; } catch (x) { }
    if (r.ok && size > 1000) { const d = await deliver(out, '.mp4'); if (d.ok) { try { fs.unlinkSync(tmp); } catch (x) { } } return d; }
    lastErr = r.error || 'output was empty'; try { fs.unlinkSync(out); } catch (x) { }
  }
  /* last resort: keep the recording itself so the export is never lost */
  const raw = await deliver(tmp, '.webm');
  if (raw.ok) return { ...raw, note: 'The video could not be converted to MP4 (' + lastErr + '). Your export was saved as a WebM file instead, it plays in most players and can be converted later.' };
  return { ok: false, error: lastErr };
}

/* exact (real time) export, small file in one piece */
ipcMain.handle('save-video', async (e, buf, ext) => {
  const tmp = path.join(os.tmpdir(), 'arvp-' + Date.now() + '.' + ext);
  fs.writeFileSync(tmp, Buffer.from(buf));
  return finishVideo(tmp, ext);
});

/* exact (real time) export, any length: the recording is written to disk piece by piece, nothing piles up in memory */
let chunkJob = null;
ipcMain.handle('chunk-start', (e, ext) => {
  if (chunkJob) { try { fs.unlinkSync(chunkJob.tmp); } catch (x) { } }
  chunkJob = { ext, tmp: path.join(os.tmpdir(), 'arvp-rt-' + Date.now() + '.' + ext) };
  fs.writeFileSync(chunkJob.tmp, ''); return true;
});
ipcMain.handle('chunk', (e, buf) => { if (chunkJob) fs.appendFileSync(chunkJob.tmp, Buffer.from(buf)); return true; });
ipcMain.handle('chunk-end', async () => {
  if (!chunkJob) return { ok: false, error: 'No recording' };
  const j = chunkJob; chunkJob = null; return finishVideo(j.tmp, j.ext);
});
ipcMain.handle('chunk-abort', () => { if (chunkJob) { try { fs.unlinkSync(chunkJob.tmp); } catch (x) { } chunkJob = null; } return true; });

/* music library: send an original audio file from www/music untouched */
ipcMain.handle('read-music', (e, name) => {
  const n = path.basename(String(name));
  const rp = process.resourcesPath, dirs = [path.join(__dirname, 'www', 'music'), rp && path.join(rp, 'app.asar.unpacked', 'www', 'music'), rp && path.join(rp, 'music'), path.join(path.dirname(process.execPath), 'music')].filter(Boolean);
  for (const d of dirs) { try { const f = path.join(d, n); if (fs.existsSync(f)) return fs.readFileSync(f); } catch (x) { } }
  throw new Error('Music file "' + n + '" was not found. Looked in: ' + dirs.join(' | ') + '. Make sure www/music is uploaded to GitHub and included by the build (package.json "files").');
});

/* music library: list every audio file inside the music folder */
ipcMain.handle('list-music', () => {
  const rp = process.resourcesPath, dirs = [path.join(__dirname, 'www', 'music'), rp && path.join(rp, 'app.asar.unpacked', 'www', 'music'), rp && path.join(rp, 'music'), path.join(path.dirname(process.execPath), 'music')].filter(Boolean);
  const all = new Set();
  for (const d of dirs) { try { fs.readdirSync(d).forEach(f => { if (/\.(mp3|wav|m4a|aac|ogg|flac)$/i.test(f)) all.add(f); }); } catch (x) { } }
  return [...all].sort((a, b) => a.localeCompare(b));
});

/* fast export: ffmpeg builds the whole timeline without playing it (GPU encoder when available) */
let ctl = null;
ipcMain.handle('fast-export', async (e, j) => {
  const win = BrowserWindow.fromWebContents(e.sender);
  const filePath = tmpName('.mp4');
  ctl = {};
  const send = p => { try { win.webContents.send('fast-progress', p); } catch (x) { } };
  const r = await X.exportVideo(j, filePath, { ctl, onProgress: send });
  if (!r.ok && !r.canceled) log('fast-export failed: ' + JSON.stringify(r).slice(0, 800));
  ctl = null;
  if (r.ok) { const d = await deliver(filePath, '.mp4'); if (d.ok) { r.name = d.name; r.file = d.file; } else { r.ok = false; r.error = d.error; } }
  else { try { fs.unlinkSync(filePath); } catch (x) { } }
  return r;
});
ipcMain.handle('cancel-export', () => { if (ctl) { ctl.canceled = true; if (ctl.p) ctl.p.kill(); } });

app.whenReady().then(() => { createWindow(); X.pickEncoder(); });
app.on('window-all-closed', () => app.quit());
