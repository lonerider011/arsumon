const { app, BrowserWindow, Menu, ipcMain, dialog } = require('electron');
const path = require('path'), fs = require('fs'), os = require('os');
const { spawn } = require('child_process');
const ffmpegPath = require('ffmpeg-static').replace('app.asar', 'app.asar.unpacked');
const X = require('./www/exporter.js')(ffmpegPath);

function createWindow() {
  const win = new BrowserWindow({ width: 1280, height: 820, backgroundColor: '#0e0f13',
    webPreferences: { preload: path.join(__dirname, 'preload.js') } });
  Menu.setApplicationMenu(null);
  win.loadFile('www/index.html');
}

/* exact (real time) export: convert the recorded WebM to MP4 */
ipcMain.handle('save-video', async (e, buf, ext) => {
  const win = BrowserWindow.fromWebContents(e.sender);
  const { filePath, canceled } = await dialog.showSaveDialog(win, { defaultPath: 'ar-video-pro.mp4', filters: [{ name: 'MP4 video', extensions: ['mp4'] }] });
  if (canceled || !filePath) return { ok: false, canceled: true };
  const tmp = path.join(os.tmpdir(), 'arvp-' + Date.now() + '.' + ext);
  fs.writeFileSync(tmp, Buffer.from(buf));
  if (ext === 'mp4') { fs.copyFileSync(tmp, filePath); fs.unlinkSync(tmp); return { ok: true }; }
  return new Promise(res => {
    const p = spawn(ffmpegPath, ['-y', '-i', tmp, '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '19', '-pix_fmt', 'yuv420p', '-r', '30', '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart', filePath]);
    let err = ''; p.stderr.on('data', d => { err += d; });
    p.on('close', c => { fs.unlink(tmp, () => {}); res(c === 0 ? { ok: true } : { ok: false, error: err.slice(-400) }); });
    p.on('error', x => res({ ok: false, error: String(x) }));
  });
});

/* fast export: ffmpeg builds the whole timeline without playing it (GPU encoder when available) */
let ctl = null;
ipcMain.handle('fast-export', async (e, j) => {
  const win = BrowserWindow.fromWebContents(e.sender);
  const { filePath, canceled } = await dialog.showSaveDialog(win, { defaultPath: 'ar-video-pro.mp4', filters: [{ name: 'MP4 video', extensions: ['mp4'] }] });
  if (canceled || !filePath) return { ok: false, canceled: true };
  ctl = {};
  const send = p => { try { win.webContents.send('fast-progress', p); } catch (x) { } };
  const r = await X.exportVideo(j, filePath, { ctl, onProgress: send });
  ctl = null; return r;
});
ipcMain.handle('cancel-export', () => { if (ctl) { ctl.canceled = true; if (ctl.p) ctl.p.kill(); } });

app.whenReady().then(() => { createWindow(); X.pickEncoder(); });
app.on('window-all-closed', () => app.quit());
