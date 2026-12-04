const { app, BrowserWindow, Menu, ipcMain, dialog } = require('electron');
const path = require('path'), fs = require('fs'), os = require('os');
const { spawn } = require('child_process');
const ffmpegPath = require('ffmpeg-static').replace('app.asar', 'app.asar.unpacked');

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
    const p = spawn(ffmpegPath, ['-y', '-i', tmp, '-c:v', 'libx264', '-preset', 'medium', '-crf', '18', '-pix_fmt', 'yuv420p', '-r', '30', '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart', filePath]);
    let err = ''; p.stderr.on('data', d => { err += d; });
    p.on('close', c => { fs.unlink(tmp, () => {}); res(c === 0 ? { ok: true } : { ok: false, error: err.slice(-400) }); });
    p.on('error', x => res({ ok: false, error: String(x) }));
  });
});

/* fast export: ffmpeg builds the whole timeline without playing it */
const probe = p => new Promise(r => {
  const c = spawn(ffmpegPath, ['-hide_banner', '-i', p]); let e = '';
  c.stderr.on('data', d => { e += d; });
  c.on('error', () => r({ w: 1920, h: 1080, a: false }));
  c.on('close', () => {
    const m = e.match(/Video:.*?(\d{2,5})x(\d{2,5})/), rot = e.match(/rotation of (-?[\d.]+)/);
    let w = m ? +m[1] : 1920, h = m ? +m[2] : 1080;
    if (rot && Math.abs(+rot[1]) % 180 === 90) [w, h] = [h, w];
    r({ w, h, a: /Audio:/.test(e) });
  });
});
const atempo = s => { const a = []; while (s > 2) { a.push('atempo=2'); s /= 2; } while (s < .5) { a.push('atempo=.5'); s *= 2; } a.push('atempo=' + s); return a.join(','); };
const eqf = c => `eq=brightness=${((c.br - 100) / 250).toFixed(3)}:contrast=${(c.ct / 100).toFixed(3)}:saturation=${(c.sat / 100).toFixed(3)}`
  + (c.hue ? `,hue=h=${c.hue}` : '') + (c.warm ? `,colorchannelmixer=rr=${(1 + c.warm / 400).toFixed(3)}:bb=${(1 - c.warm / 400).toFixed(3)}` : '')
  + (c.sharp ? `,unsharp=5:5:${(c.sharp / 100 * 1.5).toFixed(2)}` : '')
  + (c.curve ? `,curves=all='${c.curve.map((y, i) => `${(i / (c.curve.length - 1)).toFixed(4)}/${y.toFixed(3)}`).join(' ')}'` : '')
  + (c.vig ? `,vignette=a=${(Math.PI / 2 * (1 - c.vig / 100 * .85)).toFixed(3)}` : '');
function vfx(pr, c, W, H, fit) {
  const k = (fit === 'fit' ? Math.min : Math.max)(W / pr.w, H / pr.h) * c.s, tw = Math.max(2, Math.round(pr.w * k / 2) * 2), th = Math.max(2, Math.round(pr.h * k / 2) * 2);
  return `scale=${tw}:${th},${eqf(c)}` + (c.r ? `,format=rgba,rotate=${(c.r * Math.PI / 180).toFixed(4)}:ow=hypot(iw\\,ih):oh=ow:c=none` : '')
    + (c.o < 100 ? `,format=rgba,colorchannelmixer=aa=${(c.o / 100).toFixed(3)}` : '');
}
const pos = (c, W, H) => `x=(main_w-overlay_w)/2+(${(c.x * W).toFixed(1)}):y=(main_h-overlay_h)/2+(${(c.y * H).toFixed(1)})`;
const XF = { fade: 'fade', slide: 'slideleft', wipe: 'wiperight', zoom: 'zoomin', flash: 'fadewhite' };

/* VR stabilizer: two-pass vidstab (best), deshake as fallback */
const LVL = { 1: { sh: 4, sm: 10, z: 2, rx: 16 }, 2: { sh: 6, sm: 25, z: 4, rx: 32 }, 3: { sh: 8, sm: 45, z: 7, rx: 64 } };
async function stabChain(c, pre, len, i, tmp) {
  if (!c.stab) return '';
  const L = LVL[c.stab], name = `arvp-${Date.now()}-${i}.trf`, full = path.join(os.tmpdir(), name);
  const ok = await new Promise(r => {
    const p = spawn(ffmpegPath, ['-y', '-hide_banner', '-ss', String(c.start), '-t', String(len), '-i', c.p, '-vf', `${pre}vidstabdetect=shakiness=${L.sh}:accuracy=15:result=${name}`, '-an', '-f', 'null', '-'], { cwd: os.tmpdir() });
    p.on('error', () => r(false)); p.on('close', code => r(code === 0 && fs.existsSync(full)));
  });
  if (ok) { tmp.push(full); return `vidstabtransform=input=${name}:smoothing=${L.sm}:zoom=${L.z}:optzoom=0:interpol=bicubic,unsharp=5:5:0.6:5:5:0,`; }
  return `deshake=rx=${L.rx}:ry=${L.rx}:edge=mirror,`;
}

ipcMain.handle('fast-export', async (e, j) => {
  const win = BrowserWindow.fromWebContents(e.sender);
  const { filePath, canceled } = await dialog.showSaveDialog(win, { defaultPath: 'ar-video-pro.mp4', filters: [{ name: 'MP4 video', extensions: ['mp4'] }] });
  if (canceled || !filePath) return { ok: false, canceled: true };
  const tmp = [], W = j.W, H = j.H, args = ['-y', '-hide_banner'], F = [], AL = []; let n = 0;
  const wr = (buf, ext) => { const f = path.join(os.tmpdir(), `arvp-${Date.now()}-${tmp.length}.${ext}`); fs.writeFileSync(f, Buffer.from(buf)); tmp.push(f); return f; };
  const add = (p, pre = []) => { args.push(...pre.map(String), '-i', p); return n++; };
  try {
    const C = j.clips, durs = C.map(c => (c.end - c.start) / c.speed);
    for (let i = 0; i < C.length; i++) {
      const c = C[i], pr = await probe(c.p), len = c.end - c.start, ix = add(c.p, ['-ss', c.start, '-t', len]);
      const pre = `setpts=(PTS-STARTPTS)/${c.speed},fps=30,`, st = await stabChain(c, pre, len, i, tmp);
      F.push(`[${ix}:v]${pre}${st}${vfx(pr, c, W, H, j.fit)}[v${i}]`);
      F.push(`color=c=black:s=${W}x${H}:r=30:d=${durs[i].toFixed(3)}[bg${i}]`);
      F.push(`[bg${i}][v${i}]overlay=${pos(c, W, H)}:shortest=1,format=yuv420p,fps=30[c${i}]`);
      F.push(pr.a && !c.mute ? `[${ix}:a]asetpts=PTS-STARTPTS,${atempo(c.speed)},volume=${c.vol},aresample=48000,aformat=channel_layouts=stereo[a${i}]`
        : `anullsrc=r=48000:cl=stereo,atrim=0:${durs[i].toFixed(3)},asetpts=PTS-STARTPTS[a${i}]`);
    }
    let cur = '[c0]', acc = durs[0];
    for (let i = 1; i < C.length; i++) {
      const t = C[i].tr && C[i].tr !== 'none' ? XF[C[i].tr] : null, td = Math.max(.1, Math.min(C[i].td, durs[i] - .05, durs[i - 1]));
      if (t) { F.push(`${cur}tpad=stop_mode=clone:stop_duration=${td}[p${i}]`); F.push(`[p${i}][c${i}]xfade=transition=${t}:duration=${td}:offset=${acc.toFixed(3)}[s${i}]`); }
      else F.push(`${cur}[c${i}]concat=n=2:v=1:a=0[s${i}]`);
      cur = `[s${i}]`; acc += durs[i];
    }
    F.push(`${C.map((_, i) => `[a${i}]`).join('')}concat=n=${C.length}:v=0:a=1[ab]`); AL.push('[ab]');
    let lab = cur;
    const O = j.ovs || [];
    for (let i = 0; i < O.length; i++) {
      const o = O[i], pr = await probe(o.p), ix = add(o.p, ['-ss', o.start, '-t', o.end - o.start]);
      if (o.vis !== false) {
        F.push(`[${ix}:v]setpts=(PTS-STARTPTS)/${o.speed}+${o.at}/TB,${vfx(pr, o, W, H, 'fit')}[o${i}]`);
        F.push(`${lab}[o${i}]overlay=${pos(o, W, H)}:eof_action=pass[m${i}]`); lab = `[m${i}]`;
      }
      if (pr.a && !o.mute) { const ms = Math.round(o.at * 1000); F.push(`[${ix}:a]asetpts=PTS-STARTPTS,${atempo(o.speed)},volume=${o.vol},aresample=48000,aformat=channel_layouts=stereo,adelay=${ms}|${ms}[ao${i}]`); AL.push(`[ao${i}]`); }
    }
    const L = j.layers || [];
    for (let i = 0; i < L.length; i++) {
      if (L[i].frames) {
        const base = path.join(os.tmpdir(), `arvp-s${Date.now()}-${i}-`);
        L[i].frames.forEach((b, k) => { const f = `${base}${String(k).padStart(3, '0')}.png`; fs.writeFileSync(f, Buffer.from(b)); tmp.push(f); });
        const ix = add(`${base}%03d.png`, ['-framerate', '30']);
        F.push(`[${ix}:v]setpts=PTS+${L[i].from.toFixed(3)}/TB[lf${i}]`);
        F.push(`${lab}[lf${i}]overlay=0:0:eof_action=pass[l${i}]`); lab = `[l${i}]`;
      } else {
        const ix = add(wr(L[i].png, 'png'));
        F.push(`${lab}[${ix}:v]overlay=0:0:enable='between(t,${L[i].from.toFixed(3)},${L[i].to.toFixed(3)})'[l${i}]`); lab = `[l${i}]`;
      }
    }
    F.push(`${lab}format=yuv420p[vout]`);
    (j.audio || []).forEach((a, i) => {
      const ix = add(a.p || wr(a.bytes, 'webm')), ms = Math.round(a.at * 1000);
      F.push(`[${ix}:a]atrim=${a.off || 0}:${(a.off || 0) + a.dur * (a.speed || 1)},asetpts=PTS-STARTPTS,${atempo(a.speed || 1)},volume=${a.vol},aresample=48000,aformat=channel_layouts=stereo,adelay=${ms}|${ms}[at${i}]`); AL.push(`[at${i}]`);
    });
    const fx = []; if (j.nr) fx.push('highpass=f=150', 'lowpass=f=9000'); if (j.en) fx.push('acompressor=threshold=0.032:ratio=6', 'equalizer=f=3000:t=q:w=1:g=4');
    if (j.bs) fx.push('bass=g=' + j.bs); if (j.tb) fx.push('treble=g=' + j.tb); if (j.ld) fx.push('volume=' + j.ld + 'dB', 'alimiter=limit=0.95');
    F.push((AL.length > 1 ? `${AL.join('')}amix=inputs=${AL.length}:duration=longest:dropout_transition=0,volume=${AL.length}` : `${AL[0]}anull`) + (fx.length ? ',' + fx.join(',') : '') + '[aout]');
    const fp = path.join(os.tmpdir(), `arvp-f-${Date.now()}.txt`); fs.writeFileSync(fp, F.join(';\n')); tmp.push(fp);
    args.push('-filter_complex_script', fp, '-map', '[vout]', '-map', '[aout]', '-t', String(j.total), '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '18', '-pix_fmt', 'yuv420p', '-r', '30', '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart', filePath);
    return await new Promise(res => {
      const p = spawn(ffmpegPath, args, { cwd: os.tmpdir() }); let err = '';
      p.stderr.on('data', d => {
        const s = d.toString(); err = (err + s).slice(-1500);
        const m = s.match(/time=(\d+):(\d+):(\d+\.?\d*)/g);
        if (m) { const t = m[m.length - 1].match(/(\d+):(\d+):(\d+\.?\d*)/); win.webContents.send('fast-progress', Math.min(1, (+t[1] * 3600 + +t[2] * 60 + +t[3]) / j.total)); }
      });
      p.on('error', x => res({ ok: false, error: String(x) }));
      p.on('close', c => res(c === 0 ? { ok: true } : { ok: false, error: err.slice(-600) }));
    });
  } catch (x) { return { ok: false, error: String(x) }; }
  finally { tmp.forEach(f => fs.unlink(f, () => {})); }
});

app.whenReady().then(createWindow);
app.on('window-all-closed', () => app.quit());
