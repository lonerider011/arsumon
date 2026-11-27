const { app, BrowserWindow, Menu, ipcMain, dialog } = require('electron');
const path = require('path'), fs = require('fs'), os = require('os');
const { spawn } = require('child_process');
const ffmpegPath = require('ffmpeg-static').replace('app.asar', 'app.asar.unpacked');

function createWindow() {
  const win = new BrowserWindow({
    width: 1200, height: 800, backgroundColor: '#0f0f13',
    webPreferences: { preload: path.join(__dirname, 'preload.js') }
  });
  Menu.setApplicationMenu(null);
  win.loadFile('www/index.html');
}

ipcMain.handle('save-video', async (e, buf, ext) => {
  const win = BrowserWindow.fromWebContents(e.sender);
  const { filePath, canceled } = await dialog.showSaveDialog(win, {
    defaultPath: 'turjo-cut.mp4', filters: [{ name: 'MP4 video', extensions: ['mp4'] }]
  });
  if (canceled || !filePath) return { ok: false, canceled: true };
  const tmp = path.join(os.tmpdir(), 'turjocut-' + Date.now() + '.' + ext);
  fs.writeFileSync(tmp, Buffer.from(buf));
  if (ext === 'mp4') { fs.copyFileSync(tmp, filePath); fs.unlinkSync(tmp); return { ok: true }; }
  return new Promise(res => {
    const p = spawn(ffmpegPath, ['-y', '-i', tmp, '-c:v', 'libx264', '-preset', 'medium', '-crf', '18',
      '-pix_fmt', 'yuv420p', '-r', '30', '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart', filePath]);
    let err = '';
    p.stderr.on('data', d => { err += d; });
    p.on('close', c => { fs.unlink(tmp, () => {}); res(c === 0 ? { ok: true } : { ok: false, error: err.slice(-400) }); });
    p.on('error', x => res({ ok: false, error: String(x) }));
  });
});

app.whenReady().then(createWindow);
app.on('window-all-closed', () => app.quit());
