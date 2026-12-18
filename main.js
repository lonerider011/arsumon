const { app, BrowserWindow, Menu, ipcMain } = require('electron');
const path = require('path'), fs = require('fs'), os = require('os');
const { spawn } = require('child_process');
const ffmpegPath = require('ffmpeg-static').replace('app.asar', 'app.asar.unpacked');
const X = require('./www/exporter.js')(ffmpegPath);

/* every export is saved automatically in the Downloads folder (no save dialog) */
const FILE_PREFIX = 'AR Video poro_';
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
    webPreferences: { preload: path.join(__dirname, 'preload.js') } });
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

/* exact (real time) export: convert the recorded WebM to MP4 */
ipcMain.handle('save-video', async (e, buf, ext) => {
  const filePath = outFile(), name = path.basename(filePath);
  const tmp = path.join(os.tmpdir(), 'arvp-' + Date.now() + '.' + ext);
  fs.writeFileSync(tmp, Buffer.from(buf));
  if (ext === 'mp4') { fs.copyFileSync(tmp, filePath); fs.unlinkSync(tmp); return { ok: true, name, file: filePath }; }
  return new Promise(res => {
    const p = spawn(ffmpegPath, ['-y', '-i', tmp, '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '19', '-pix_fmt', 'yuv420p', '-r', '30', '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart', filePath]);
    let err = ''; p.stderr.on('data', d => { err += d; });
    p.on('close', c => { fs.unlink(tmp, () => {}); res(c === 0 ? { ok: true, name, file: filePath } : { ok: false, error: err.slice(-400) }); });
    p.on('error', x => res({ ok: false, error: String(x) }));
  });
});

/* fast export: ffmpeg builds the whole timeline without playing it (GPU encoder when available) */
let ctl = null;
ipcMain.handle('fast-export', async (e, j) => {
  const win = BrowserWindow.fromWebContents(e.sender);
  const filePath = outFile();
  ctl = {};
  const send = p => { try { win.webContents.send('fast-progress', p); } catch (x) { } };
  const r = await X.exportVideo(j, filePath, { ctl, onProgress: send });
  ctl = null;
  if (r.ok) { r.name = path.basename(filePath); r.file = filePath; }
  return r;
});
ipcMain.handle('cancel-export', () => { if (ctl) { ctl.canceled = true; if (ctl.p) ctl.p.kill(); } });

app.whenReady().then(() => { createWindow(); X.pickEncoder(); });
app.on('window-all-closed', () => app.quit());
