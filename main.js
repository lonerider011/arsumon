const { app, BrowserWindow, Menu } = require('electron');
function createWindow() {
  const win = new BrowserWindow({ width: 1200, height: 800, backgroundColor: '#0f0f13' });
  Menu.setApplicationMenu(null);
  win.loadFile('www/index.html');
}
app.whenReady().then(createWindow);
app.on('window-all-closed', () => app.quit());
