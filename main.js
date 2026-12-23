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
function outFile() {
  const d = new Date(), p = n => String(n).padStart(2, '0');
  const stamp = d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + '_' + p(d.getHours()) + '-' + p(d.getMinutes()) + '-' + p(d.getSeconds());
  const dir = app.getPath('downloads');
  try { fs.mkdirSync(dir, { recursive: true }); } catch (x) { }
  let f = path.join(dir, FILE_PREFIX + stamp + '.mp4'), n = 1;
  while (fs.existsSync(f)) f = path.join(dir, FILE_PREFIX + stamp + '_' + (n++) + '.mp4');
  return f;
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
function finishVideo(tmp, ext) {
  const filePath = outFile(), name = path.basename(filePath);
  if (ext === 'mp4') { try { fs.copyFileSync(tmp, filePath); fs.unlinkSync(tmp); return Promise.resolve({ ok: true, name, file: filePath }); } catch (x) { return Promise.resolve({ ok: false, error: String(x) }); } }
  return new Promise(res => {
    const p = spawn(ffmpegPath, ['-y', '-i', tmp, '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '19', '-pix_fmt', 'yuv420p', '-r', '30', '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart', filePath]);
    let err = ''; p.stderr.on('data', d => { err = (err + d).slice(-400); });
    p.on('close', c => { fs.unlink(tmp, () => {}); res(c === 0 ? { ok: true, name, file: filePath } : { ok: false, error: err }); });
    p.on('error', x => res({ ok: false, error: String(x) }));
  });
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
  const filePath = outFile();
  ctl = {};
  const send = p => { try { win.webContents.send('fast-progress', p); } catch (x) { } };
  const r = await X.exportVideo(j, filePath, { ctl, onProgress: send });
  if (!r.ok && !r.canceled) log('fast-export failed: ' + JSON.stringify(r).slice(0, 800));
  ctl = null;
  if (r.ok) { r.name = path.basename(filePath); r.file = filePath; }
  return r;
});
ipcMain.handle('cancel-export', () => { if (ctl) { ctl.canceled = true; if (ctl.p) ctl.p.kill(); } });

app.whenReady().then(() => { createWindow(); X.pickEncoder(); });
app.on('window-all-closed', () => app.quit());
