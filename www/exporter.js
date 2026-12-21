'use strict';
/* AR Video Pro fast exporter: builds one ffmpeg command for the whole timeline.
   Tries a hardware encoder first (NVIDIA, Intel, AMD), falls back to the CPU. */
const path = require('path'), fs = require('fs'), os = require('os'), { spawn } = require('child_process');

module.exports = function (ffmpegPath) {
  const tmpd = os.tmpdir();
  function run(args, opt = {}) {
    return new Promise(res => {
      const p = spawn(ffmpegPath, args, { cwd: opt.cwd || tmpd }); let o = '', e = '';
      const t = opt.timeout ? setTimeout(() => p.kill(), opt.timeout) : null;
      p.stdout.on('data', d => { o = (o + d).slice(-300000); }); p.stderr.on('data', d => { e = (e + d).slice(-8000); });
      p.on('error', x => { clearTimeout(t); res({ code: -1, o, e: String(x) }); });
      p.on('close', c => { clearTimeout(t); res({ code: c, o, e }); });
    });
  }
  const PC = {};
  const probe = p => PC[p] || (PC[p] = run(['-hide_banner', '-i', p]).then(r => {
    const m = r.e.match(/Video:.*?(\d{2,5})x(\d{2,5})/), rot = r.e.match(/rotation of (-?[\d.]+)/);
    let w = m ? +m[1] : 1920, h = m ? +m[2] : 1080;
    if (rot && Math.abs(+rot[1]) % 180 === 90) [w, h] = [h, w];
    return { w, h, a: /Audio:/.test(r.e) };
  }));

  /* ---------- encoders ---------- */
  const ENCS = [
    { id: 'nvenc', codec: 'h264_nvenc', name: 'GPU (NVIDIA)',
      fast: ['-c:v', 'h264_nvenc', '-preset', 'p1', '-tune', 'll', '-rc', 'vbr', '-cq', '28', '-b:v', '0', '-maxrate', '25M', '-bufsize', '50M', '-bf', '0', '-g', '60', '-spatial_aq', '0', '-temporal_aq', '0', '-rc-lookahead', '0'],
      balanced: ['-c:v', 'h264_nvenc', '-preset', 'p3', '-rc', 'vbr', '-cq', '22', '-b:v', '0', '-maxrate', '35M', '-bufsize', '70M', '-bf', '0', '-g', '48'],
      quality: ['-c:v', 'h264_nvenc', '-preset', 'p5', '-rc', 'vbr', '-cq', '19', '-b:v', '0', '-maxrate', '40M', '-bufsize', '80M', '-g', '48'] },
    { id: 'qsv', codec: 'h264_qsv', name: 'GPU (Intel)',
      fast: ['-c:v', 'h264_qsv', '-preset', 'veryfast', '-global_quality', '28', '-look_ahead', '0', '-bf', '0', '-g', '60'],
      balanced: ['-c:v', 'h264_qsv', '-preset', 'faster', '-global_quality', '22', '-g', '48'],
      quality: ['-c:v', 'h264_qsv', '-preset', 'medium', '-global_quality', '20', '-g', '48'] },
    { id: 'amf', codec: 'h264_amf', name: 'GPU (AMD)',
      fast: ['-c:v', 'h264_amf', '-quality', 'speed', '-rc', 'cqp', '-qp_i', '28', '-qp_p', '28', '-qp_b', '28', '-bf_delta_qp', '0', '-g', '60'],
      balanced: ['-c:v', 'h264_amf', '-quality', 'balanced', '-rc', 'cqp', '-qp_i', '22', '-qp_p', '24', '-qp_b', '24', '-g', '48'],
      quality: ['-c:v', 'h264_amf', '-quality', 'quality', '-rc', 'cqp', '-qp_i', '19', '-qp_p', '21', '-qp_b', '21', '-g', '48'] },
    { id: 'x264', codec: 'libx264', name: 'CPU',
      fast: ['-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '26', '-tune', 'zerolatency', '-g', '60', '-bf', '0', '-refs', '1', '-subq', '0', '-me_method', 'dia', '-trellis', '0', '-aq-mode', '0'],
      balanced: ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '22', '-g', '48', '-bf', '0'],
      quality: ['-c:v', 'libx264', '-preset', 'fast', '-crf', '19', '-g', '48'] }
  ];
  function encArgs(en, mode) {
    const m = mode || 'balanced';
    return en[m] || en.balanced || en.fast || ['-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '23'];
  }
  let ENC = null;
  async function pickEncoder() {
    if (ENC) return ENC;
    const l = await run(['-hide_banner', '-encoders']), txt = l.o + l.e;
    for (const en of ENCS) {
      if (en.id === 'x264') { ENC = en; break; }
      if (!txt.includes(en.codec)) continue;
      const r = await run(['-hide_banner', '-f', 'lavfi', '-i', 'color=c=black:s=1280x720:d=0.5:r=30', '-frames:v', '10', ...encArgs(en, 'fast'), '-pix_fmt', 'yuv420p', '-f', 'null', '-'], { timeout: 10000 });
      if (r.code === 0) { ENC = en; break; }
    }
    return ENC || ENCS[3];
  }

  /* ---------- filter helpers ---------- */
  const atempo = s => { const a = []; while (s > 2) { a.push('atempo=2'); s /= 2; } while (s < .5) { a.push('atempo=.5'); s *= 2; } a.push('atempo=' + s); return a.join(','); };
  const grade = c => {
    const a = [];
    if (c.br !== 100 || c.ct !== 100 || c.sat !== 100) a.push(`eq=brightness=${((c.br - 100) / 250).toFixed(3)}:contrast=${(c.ct / 100).toFixed(3)}:saturation=${Math.min(3, Math.max(0, c.sat / 100)).toFixed(3)}`);
    if (c.hue) a.push(`hue=h=${c.hue}`);
    if (c.warm) a.push(`colorchannelmixer=rr=${(1 + c.warm / 400).toFixed(3)}:bb=${(1 - c.warm / 400).toFixed(3)}`);
    if (c.sharp) a.push(`unsharp=5:5:${(c.sharp / 100 * 1.5).toFixed(2)}`);
    if (c.curve) a.push(`curves=all='${c.curve.map((y, i) => `${(i / (c.curve.length - 1)).toFixed(4)}/${y.toFixed(3)}`).join(' ')}'`);
    if (c.vig) a.push(`vignette=a=${(Math.PI / 2 * (1 - c.vig / 100 * .85)).toFixed(3)}`);
    return a;
  };
  function scaleFilter(w, h, mode, extra) {
    const fast = mode === 'fast';
    const flags = fast ? ':flags=fast_bilinear' : '';
    return `scale=${w}:${h}${flags}${extra || ''}`;
  }
  const orient = c => [c.rot === 90 ? 'transpose=1' : c.rot === 270 ? 'transpose=2' : c.rot === 180 ? 'hflip,vflip' : '', c.mx ? 'hflip' : '', c.my ? 'vflip' : ''].filter(Boolean).map(f => f + ',').join('');
  const turned = (pr, c) => c.rot % 180 ? { ...pr, w: pr.h, h: pr.w } : pr;
  function vfx(pr, c, W, H, fit) {
    const k = (fit === 'fit' ? Math.min : Math.max)(W / pr.w, H / pr.h) * c.s, tw = Math.max(2, Math.round(pr.w * k / 2) * 2), th = Math.max(2, Math.round(pr.h * k / 2) * 2);
    return [scaleFilter(tw, th, 'fast'), ...grade(c)].join(',') + (c.r ? `,format=rgba,rotate=${(c.r * Math.PI / 180).toFixed(4)}:ow='hypot(iw,ih)':oh=ow:c=none` : '')
      + (c.o < 100 ? `,format=rgba,colorchannelmixer=aa=${(c.o / 100).toFixed(3)}` : '');
  }
  const pos = (c, W, H) => `x=(main_w-overlay_w)/2+(${(c.x * W).toFixed(1)}):y=(main_h-overlay_h)/2+(${(c.y * H).toFixed(1)})`;
  const XF = { fade: 'fade', slide: 'slideleft', wipe: 'wiperight', zoom: 'zoomin', flash: 'fadewhite' };
  function kfExpr(k, key) {
    const v = i => (+k[i][key]).toFixed(5);
    if (k.length === 1) return v(0);
    let ex = v(k.length - 1);
    for (let i = k.length - 2; i >= 0; i--) {
      const a = k[i].t, b = Math.max(k[i + 1].t, a + .001), u = `clip((t-${a.toFixed(4)})/${(b - a).toFixed(4)},0,1)`;
      ex = `if(lt(t,${b.toFixed(4)}),${v(i)}+(${v(i + 1)}-${v(i)})*(${u})*(${u})*(3-2*(${u})),${ex})`;
    }
    return `if(lt(t,${k[0].t.toFixed(4)}),${v(0)},${ex})`;
  }

  /* VR stabilizer: two-pass vidstab (best), deshake as fallback */
  const LVL = { 1: { sh: 4, sm: 10, z: 2, rx: 16 }, 2: { sh: 6, sm: 25, z: 4, rx: 32 }, 3: { sh: 8, sm: 45, z: 7, rx: 64 } };
  async function stabChain(c, pre, len, i, tmp) {
    if (!c.stab) return '';
    const L = LVL[c.stab], name = `arvp-${Date.now()}-${i}.trf`, full = path.join(tmpd, name);
    const r = await run(['-y', '-hide_banner', '-ss', String(c.start), '-t', String(len), '-i', c.p, '-vf', `${pre}vidstabdetect=shakiness=${L.sh}:accuracy=15:result=${name}`, '-an', '-f', 'null', '-']);
    if (r.code === 0 && fs.existsSync(full)) { tmp.push(full); return `vidstabtransform=input=${name}:smoothing=${L.sm}:zoom=${L.z}:optzoom=0:interpol=bicubic,unsharp=5:5:0.6:5:5:0,`; }
    return `deshake=rx=${L.rx}:ry=${L.rx}:edge=mirror,`;
  }

  /* ---------- the filter graph ---------- */
  async function build(j, tmp, stage) {
    const W = j.W, H = j.H, F = [], INP = [], AL = []; let n = 0;
    const wr = (buf, ext) => { const f = path.join(tmpd, `arvp-${Date.now()}-${tmp.length}.${ext}`); fs.writeFileSync(f, Buffer.from(buf)); tmp.push(f); return f; };
    const add = (p, pre = [], hw = false) => { if (/\.(jpe?g|png|webp|bmp)$/i.test(p) && pre.includes('-ss')) { pre = ['-loop', '1', '-framerate', '30', '-t', pre[pre.indexOf('-t') + 1]]; hw = false; } INP.push({ p, pre: pre.map(String), hw }); return n++; };
    const C = j.clips, durs = C.map(c => (c.end - c.start) / c.speed);
    for (let i = 0; i < C.length; i++) {
      const c = C[i], pr = turned(await probe(c.p), c), len = c.end - c.start, d = durs[i].toFixed(3), ix = add(c.p, ['-ss', c.start, '-t', len], true);
      const pre = `setpts=(PTS-STARTPTS)/${c.speed},fps=30,`; /* fps=30 always: xfade/overlay need a constant frame rate */
      if (c.stab && stage) stage({ stage: 'stab', msg: `Clip ${i + 1} of ${C.length}` });
      const st = await stabChain(c, pre, len, i, tmp);
      /* 360°: convert equirectangular to flat view from yaw/pitch/fov */
      let v360f = '';
      if (c.is360 && !c.keep360) {
        const yaw = (c.yaw || 0).toFixed(2), pitch = (c.pitch || 0).toFixed(2), fov = (c.fov || 90).toFixed(1);
        v360f = `v360=e:flat:yaw=${yaw}:pitch=${pitch}:h_fov=${fov}:w=${W}:h=${H},`;
      }
      const base = `[${ix}:v]${pre}${st}${v360f}${orient(c)}`, grd = grade(c), kf = c.kf && c.kf.length ? c.kf : null;
      const ident = c.s === 1 && !c.x && !c.y && (c.o ?? 100) >= 100 && !c.r && !(c.is360 && !c.keep360);
      if (!kf && ident) {
        const fl = (j.exportMode === 'fast') ? ':flags=fast_bilinear' : '';
        const sc = j.fit === 'fit' ? `scale=${W}:${H}:force_original_aspect_ratio=decrease:force_divisible_by=2${fl},pad=${W}:${H}:(ow-iw)/2:(oh-ih)/2:black`
          : `scale=${W}:${H}:force_original_aspect_ratio=increase:force_divisible_by=2${fl},crop=${W}:${H}`;
        F.push(`${base}${[sc, ...grd, 'setsar=1', 'format=yuv420p'].join(',')}[c${i}]`);
      } else if (!kf && c.is360 && !c.keep360) {
        /* already sized by v360 */
        F.push(`${base}${[...grd, 'setsar=1', 'format=yuv420p'].join(',')}[c${i}]`);
      } else if (kf) {
        const k0 = (j.fit === 'fit' ? Math.min : Math.max)(W / pr.w, H / pr.h), bw = Math.max(2, Math.round(pr.w * k0 / 2) * 2), bh = Math.max(2, Math.round(pr.h * k0 / 2) * 2), sx = kfExpr(kf, 's');
        F.push(`${base}${[`scale=${bw}:${bh}`, ...grd].join(',')},scale=w='trunc(${bw}*max(0.1,${sx})/2)*2':h='trunc(${bh}*max(0.1,${sx})/2)*2':eval=frame[v${i}]`);
        F.push(`color=c=black:s=${W}x${H}:r=30:d=${d}[bg${i}]`);
        F.push(`[bg${i}][v${i}]overlay=x='(main_w-overlay_w)/2+(${kfExpr(kf, 'x')})*${W}':y='(main_h-overlay_h)/2+(${kfExpr(kf, 'y')})*${H}':shortest=1,format=yuv420p,fps=30[c${i}]`);
      } else {
        F.push(`${base}${vfx(pr, c, W, H, j.fit)}[v${i}]`);
        F.push(`color=c=black:s=${W}x${H}:r=30:d=${d}[bg${i}]`);
        F.push(`[bg${i}][v${i}]overlay=${pos(c, W, H)}:shortest=1,format=yuv420p,fps=30[c${i}]`);
      }
      F.push(pr.a && !c.mute ? `[${ix}:a]asetpts=PTS-STARTPTS,${atempo(c.speed)},volume=${c.vol},aresample=48000,aformat=channel_layouts=stereo[a${i}]`
        : `anullsrc=r=48000:cl=stereo,atrim=0:${d},asetpts=PTS-STARTPTS[a${i}]`);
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
      const o = O[i], pr = await probe(o.p), ix = add(o.p, ['-ss', o.start, '-t', o.end - o.start], true);
      if (o.vis !== false) {
        F.push(`[${ix}:v]setpts=(PTS-STARTPTS)/${o.speed}+${o.at}/TB,${orient(o)}${vfx(turned(pr, o), o, W, H, 'fit')}[o${i}]`);
        F.push(`${lab}[o${i}]overlay=${pos(o, W, H)}:eof_action=pass[m${i}]`); lab = `[m${i}]`;
      }
      if (pr.a && !o.mute) { const ms = Math.round(o.at * 1000); F.push(`[${ix}:a]asetpts=PTS-STARTPTS,${atempo(o.speed)},volume=${o.vol},aresample=48000,aformat=channel_layouts=stereo,adelay=${ms}|${ms}[ao${i}]`); AL.push(`[ao${i}]`); }
    }
    const L = j.layers || [];
    for (let i = 0; i < L.length; i++) {
      if (L[i].frames) {
        const base = path.join(tmpd, `arvp-s${Date.now()}-${i}-`);
        L[i].frames.forEach((b, k) => { const f = `${base}${String(k).padStart(3, '0')}.png`; fs.writeFileSync(f, Buffer.from(b)); tmp.push(f); });
        const ix = add(`${base}%03d.png`, ['-framerate', '30']);
        F.push(`[${ix}:v]setpts=PTS+${L[i].from.toFixed(3)}/TB[lf${i}]`);
        F.push(`${lab}[lf${i}]overlay=0:0:eof_action=pass[l${i}]`); lab = `[l${i}]`;
      } else {
        const ix = add(wr(L[i].png, 'png'));
        F.push(`${lab}[${ix}:v]overlay=0:0:enable='between(t,${L[i].from.toFixed(3)},${L[i].to.toFixed(3)})'[l${i}]`); lab = `[l${i}]`;
      }
    }
    if (j.logo) {
      const g = j.logo, ix = add(wr(g.png, 'png'), ['-loop', '1', '-framerate', '30']);
      let ch = `[${ix}:v]format=rgba`;
      if (g.anim === 'fade') ch += ',fade=in:st=0:d=1.5:alpha=1';
      if (g.anim === 'pulse') ch += `,scale=w='trunc(${g.w}*(1+0.08*sin(t*4))/2)*2':h='trunc(${g.h}*(1+0.08*sin(t*4))/2)*2':eval=frame`;
      if (g.anim === 'swing') ch += `,rotate=a='sin(t*3)*0.25':ow='hypot(iw,ih)':oh=ow:c=none`;
      F.push(`${ch}[lg]`);
      const xs = g.anim === 'slide' ? `'${g.cx}-overlay_w/2+(1-min(1,t/0.8))*${W}'` : `'${g.cx}-overlay_w/2'`;
      const ys = g.anim === 'bounce' ? `'${g.cy}-overlay_h/2-abs(sin(t*4))*${g.h}*0.3'` : `'${g.cy}-overlay_h/2'`;
      F.push(`${lab}[lg]overlay=x=${xs}:y=${ys}:shortest=1[lgo]`); lab = '[lgo]';
    }
    F.push(`${lab}format=yuv420p[vout]`);
    (j.audio || []).forEach((a, i) => {
      const ix = add(a.p || wr(a.bytes, 'webm')), ms = Math.round(a.at * 1000);
      F.push(`[${ix}:a]atrim=${a.off || 0}:${(a.off || 0) + a.dur * (a.speed || 1)},asetpts=PTS-STARTPTS,${atempo(a.speed || 1)},volume=${a.vol},aresample=48000,aformat=channel_layouts=stereo,adelay=${ms}|${ms}[at${i}]`); AL.push(`[at${i}]`);
    });
    const fx = []; if (j.nr) fx.push('highpass=f=150', 'lowpass=f=9000'); if (j.en) fx.push('acompressor=threshold=0.032:ratio=6', 'equalizer=f=3000:t=q:w=1:g=4');
    if (j.bs) fx.push('bass=g=' + j.bs); if (j.tb) fx.push('treble=g=' + j.tb); if (j.ld) fx.push('volume=' + j.ld + 'dB', 'alimiter=limit=0.95');
    F.push((AL.length > 1 ? `${AL.join('')}amix=inputs=${AL.length}:duration=longest:dropout_transition=0,volume=${AL.length}` : `${AL[0]}anull`) + (fx.length ? ',' + fx.join(',') : '') + '[aout]');
    return { F, INP };
  }

  /* ---------- running ffmpeg with live progress ---------- */
  function runEnc(args, total, enc, hooks, ctl) {
    return new Promise(res => {
      const p = spawn(ffmpegPath, args, { cwd: tmpd });
      ctl.p = p;
      let err = '', buf = '', t = 0, sp = 0, lastFrac = 0;
      const t0 = Date.now();
      let emaSp = 0;
      const emit = (forceFrac) => {
        if (!hooks.onProgress) return;
        const elapsed = (Date.now() - t0) / 1000;
        let frac = forceFrac != null ? forceFrac : (total > 0 ? t / total : 0);
        if (frac < lastFrac) frac = lastFrac;
        if (frac > 0.999 && forceFrac == null) frac = 0.999;
        lastFrac = frac;
        // Prefer ffmpeg speed; fall back to wall-clock estimate
        let speed = sp;
        if (!(speed > 0) && elapsed > 0.4 && t > 0.2) speed = t / elapsed;
        if (speed > 0) emaSp = emaSp > 0 ? (emaSp * 0.7 + speed * 0.3) : speed;
        const useSp = emaSp > 0 ? emaSp : speed;
        let eta = null;
        if (useSp > 0 && total > 0) eta = Math.max(0, (total - t) / useSp);
        else if (frac > 0.03 && elapsed > 0.5) eta = Math.max(0, elapsed * (1 - frac) / frac);
        hooks.onProgress({
          stage: 'enc',
          frac,
          speed: useSp || 0,
          eta,
          enc: enc.name,
          time: t,
          total,
          elapsed
        });
      };
      p.stdout.on('data', d => {
        buf += d;
        const ls = buf.split('\n');
        buf = ls.pop();
        ls.forEach(l => {
          const q = l.indexOf('=');
          if (q < 0) return;
          const k = l.slice(0, q), v = l.slice(q + 1);
          if (k === 'out_time_us') {
            const x = +v / 1e6;
            if (x >= 0) t = x;
          } else if (k === 'out_time_ms') {
            const x = +v / 1e3;
            if (x >= 0) t = x;
          } else if (k === 'out_time') {
            const m = v.match(/(\d+):(\d+):([\d.]+)/);
            if (m) t = (+m[1]) * 3600 + (+m[2]) * 60 + (+m[3]);
          } else if (k === 'speed') {
            const x = parseFloat(v);
            if (x > 0) sp = x;
          } else if (k === 'progress') {
            emit();
          }
        });
      });
      p.stderr.on('data', d => { err = (err + d).slice(-2500); });
      p.on('error', x => res({ ok: false, error: String(x) }));
      p.on('close', c => {
        if (c === 0) emit(1);
        res(c === 0 ? { ok: true } : { ok: false, error: err.slice(-900) });
      });
    });
  }

  async function exportVideo(j, outPath, hooks = {}) {
    const t0 = Date.now(), tmp = [], ctl = hooks.ctl || {};
    try {
      if (hooks.onProgress) hooks.onProgress({ stage: 'prep', msg: 'Building timeline filters...', frac: 0 });
      const g = await build(j, tmp, hooks.onProgress);
      if (ctl.canceled) return { ok: false, canceled: true };
      const fp = path.join(tmpd, `arvp-f-${Date.now()}.txt`); fs.writeFileSync(fp, g.F.join(';\n')); tmp.push(fp);
      const enc = await pickEncoder(), x264 = ENCS[3];
      const mode = j.exportMode || 'fast';
      if (hooks.onProgress) hooks.onProgress({ stage: 'prep', msg: 'Encoder: ' + enc.name + ' (' + mode + ')', frac: 0.02 });
      const attempts = [];
      attempts.push({ enc, hw: true, faststart: false, mode });
      if (enc.id !== 'x264') attempts.push({ enc: x264, hw: false, faststart: false, mode: 'fast' });
      attempts.push({ enc: x264, hw: false, faststart: false, mode: 'balanced', safe: true });
      let last = '';
      for (const at of attempts) {
        if (ctl.canceled) break;
        const args = ['-y', '-hide_banner', '-nostats', '-progress', 'pipe:1'];
        if (!at.safe) args.push('-threads', '0', '-filter_threads', '0', '-filter_complex_threads', String(Math.max(1, os.cpus().length)));
        g.INP.forEach(i => {
          if (i.hw && at.hw && !at.safe) args.push('-hwaccel', 'auto');
          // slightly larger demuxer probe helps some files
          args.push('-fflags', '+genpts', ...i.pre, '-i', i.p);
        });
        const ea = encArgs(at.enc, at.mode);
        args.push('-filter_complex_script', fp, '-map', '[vout]', '-map', '[aout]', '-t', String(Math.max(0.1, j.total)), ...ea);
        args.push('-pix_fmt', 'yuv420p', '-r', '30', '-fps_mode', 'cfr');
        args.push('-c:a', 'aac', '-b:a', at.mode === 'quality' ? '192k' : '96k', '-ac', '2', '-ar', '44100');
        if (at.faststart) args.push('-movflags', '+faststart');
        args.push(outPath); /* FIX: the output file was never given to ffmpeg */
        if (hooks.onProgress) hooks.onProgress({ stage: 'retry', msg: 'Encoding with ' + at.enc.name + '...' });
        const r = await runEnc(args, j.total, at.enc, hooks, ctl);
        if (r.ok) {
          if (hooks.onProgress) hooks.onProgress({ stage: 'enc', frac: 1, eta: 0, enc: at.enc.name });
          return { ok: true, seconds: (Date.now() - t0) / 1000, enc: at.enc.name };
        }
        last = r.error; if (ctl.canceled) break;
        try { fs.unlinkSync(outPath); } catch (e) { }
        if (hooks.onProgress) hooks.onProgress({ stage: 'retry', msg: 'Retrying with safer settings...' });
      }
      try { fs.unlinkSync(outPath); } catch (e) { }
      return ctl.canceled ? { ok: false, canceled: true } : { ok: false, error: last };
    } catch (x) { return { ok: false, error: String(x) }; }
    finally { tmp.forEach(f => fs.unlink(f, () => { })); }
  }
  return { exportVideo, pickEncoder, build, run };
};
