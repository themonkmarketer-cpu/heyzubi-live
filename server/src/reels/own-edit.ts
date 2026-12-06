// The Bohratoons edit template (series.json edit "bohratoons", numbers in editStyle): the cut planned as an EDL on the
// theme's beat grid from the lip-synced parts, the recorded lines as the only voices (a phone voice gets the phone
// filter), the approved screens keyed onto the lit devices, the pop-up cards, the counter, the boxed hook, the details
// card and the end pill, Hinglish captions two to three words at a time, the series' sfx, the theme running under the
// whole film (quieter under the hook, ducked under every word), mastered to -14 LUFS, then checked: loudness, keyed
// screens, and Whisper on every line of the final mix.
import fs from 'node:fs';
import path from 'node:path';
import { shotStarts } from './edit.js';
import { boxScript, ffmpeg, FONT_FILE, loudness, probe, py, type RunOpts } from './media.js';
import { hear, lineId, similar } from './own.js';
import { cutPart } from './own-render.js';
import { ensureDir, epFile, ReelError, series, seriesDir } from './store.js';
import type { Check, Episode } from './types.js';

interface EdlShot { part: number; shot: number; src: string; a: number; b: number; start: number; dur: number; line?: string; phone?: boolean; screen?: string }
const round = (t: number) => Math.round(t * 1000) / 1000;

/** The series' caption font: its own file (editStyle.captionFontFile), Arial Black where the box has it, else the house font. */
function captionFont(st: Record<string, any>): string {
  const own = st.captionFontFile ? path.join(seriesDir(), String(st.captionFontFile)) : '';
  for (const f of [own, '/usr/share/fonts/truetype/msttcorefonts/Arial_Black.ttf', '/usr/share/fonts/truetype/msttcorefonts/ariblk.ttf', 'C:/Windows/Fonts/ariblk.ttf']) if (f && fs.existsSync(f)) return f;
  return FONT_FILE();
}
/** "sidechaincompress threshold 0.02 ratio 10 attack 10 release 400" as the filter's own options. */
const duckOpts = (s: unknown) => { const m = Object.fromEntries([...String(s ?? '').matchAll(/(threshold|ratio|attack|release)\s+([\d.]+)/g)].map((x) => [x[1], x[2]])); return `threshold=${m.threshold ?? 0.02}:ratio=${m.ratio ?? 10}:attack=${m.attack ?? 10}:release=${m.release ?? 400}`; };

/** The cut's plan: every shot of every part, in order, at its place on the beat grid (the script's times, set by the lines). */
async function edl(e: Episode, o: RunOpts): Promise<{ shots: EdlShot[]; total: number }> {
  const s = e.script!, drop = new Set((e.edit.options.dropShots ?? []).map((d) => `${d.part}-${d.shot}`)), out: EdlShot[] = [];
  let t = 0;
  for (let part = 1; part <= s.parts.length; part++) {
    const file = cutPart(e, part);
    if (!file) throw new ReelError(`Part ${part} has no video.`);
    const shots = s.parts[part - 1].shots, lip = [...(e.lipsync?.shots ?? [])].filter((q) => q.part === part).sort((a, b) => a.shot - b.shot);
    let bounds: [number, number][];
    if (lip.length === shots.length) bounds = lip.map((q) => [q.a, q.b]);
    else {
      const c = await py<{ cuts: number[]; frames: number; fps: number }>('cuts', { file: epFile(e, file) }, o), st = shotStarts(shots, c.cuts, c.fps);
      bounds = shots.map((_, i) => [st[i] / c.fps, (st[i + 1] ?? c.frames) / c.fps]);
    }
    shots.forEach((x, i) => {
      if (drop.has(`${part}-${x.n}`)) return;
      const dur = round(x.end - x.start), l = x.line && x.speaker ? lineId(part, x.n, String(x.speaker).toLowerCase()) : undefined;
      out.push({ part, shot: x.n, src: epFile(e, file), a: bounds[i][0], b: Math.max(bounds[i][0] + 0.1, bounds[i][1]), start: round(t), dur, line: l, phone: !!x.offscreen, screen: x.screen || undefined });
      t += dur;
    });
  }
  return { shots: out, total: round(t) };
}
/** Captions: the line as written (Hinglish), two to three words a chunk, each shown for its share of the line's length. */
function captions(e: Episode, plan: EdlShot[], fixes: [string, string][]): [number, number, string][] {
  const out: [number, number, string][] = [], s = e.script!;
  for (const q of plan) {
    const x = s.parts[q.part - 1].shots.find((y) => y.n === q.shot), l = q.line ? e.lines?.find((z) => z.id === q.line) : undefined;
    if (!x?.line || !l?.seconds) continue;
    let text = String(x.caption || x.line).replace(/\.\.\./g, '…');
    for (const [a, b] of fixes) if (a) text = text.split(a).join(b);
    const chunks: string[] = [];
    let cur: string[] = [];
    for (const w of text.split(/\s+/).filter(Boolean)) { cur.push(w); if (cur.length === 3 || /[,.!?…]$/.test(w) || (cur.length === 2 && cur.join(' ').length > 14)) { chunks.push(cur.join(' ')); cur = []; } }
    if (cur.length) chunks.push(cur.join(' '));
    const tot = chunks.reduce((a, c) => a + c.length + 2, 0);
    let t = q.start;
    for (const c of chunks) { const d = (l.seconds * (c.length + 2)) / tot; out.push([round(t), round(t + d - 0.02), c.replace(/,$/, '')]); t += d; }
  }
  return out;
}

export async function buildOwnEdit(e: Episode, o: RunOpts & { say: (t: string) => void }): Promise<Partial<Episode['edit']>> {
  const sr = series(), st = sr.editStyle ?? {}, s = e.script!, g = s.graphics ?? {};
  o.say('Planning the cut on the beat grid');
  const { shots, total } = await edl(e, o);
  const idx = (part: number, shot: number) => shots.findIndex((x) => x.part === part && x.shot === shot);
  const at = (part: number, shot: number, sec = 0) => { const q = shots[idx(part, shot)]; return q ? round(q.start + sec) : null; };
  const endOf = (i: number) => (shots[i] ? round(shots[i].start + shots[i].dur) : total);
  const png = (id: string) => { const sc = e.screens.find((x) => x.id === id); return sc ? epFile(e, sc.png) : ''; };

  // the voices: every recorded line at its shot's start; a voice from a phone through the phone filter
  o.say('Laying the recorded lines');
  const voiced = shots.filter((q) => q.line && e.lines?.some((l) => l.id === q.line && l.file));
  const vt = ensureDir(epFile(e, 'edit/voice-track.wav'));
  await ffmpeg(['-f', 'lavfi', '-t', total.toFixed(3), '-i', 'anullsrc=r=48000:cl=mono', ...voiced.flatMap((q) => ['-i', epFile(e, e.lines!.find((l) => l.id === q.line)!.file!)]), '-filter_complex',
    `${voiced.map((q, i) => `[${i + 1}:a]${q.phone ? 'highpass=f=320,lowpass=f=3400,acompressor=threshold=-18dB:ratio=3,volume=1.5,' : ''}adelay=${Math.round(q.start * 1000)}:all=1[d${i}]`).join(';')}${voiced.length ? ';' : ''}[0:a]${voiced.map((_, i) => `[d${i}]`).join('')}amix=inputs=${voiced.length + 1}:normalize=0:duration=first[o]`,
    '-map', '[o]', '-ar', '48000', '-ac', '1', vt], o);

  // the picture: keyed screens, graphics, captions
  const keys = (q: EdlShot) => {
    const sc = q.screen ? e.screens.find((x) => x.id === q.screen) : undefined;
    if (!sc || !['phone', 'laptop'].includes(sc.kind)) return [];
    const laptop = sc.kind === 'laptop', own = (e.edit.options as { keys?: Record<string, any> }).keys?.[`${q.part}-${q.shot}`] ?? {};
    return [{ png: epFile(e, sc.png), roi: own.roi ?? (laptop ? [0, 700, 1080, 1700] : [0, 600, 1080, 1920]), mode: own.mode ?? (laptop ? 'cyan' : 'pale'), strip: own.strip ?? laptop, fill: own.fill ?? (laptop ? 8 : 0), amin: laptop ? 8000 : 2500, armin: laptop ? 1.5 : 1.0, armax: 9, smin: laptop ? 0.7 : 0.6 }];
  };
  const pops = (g.popups ?? []).map((p) => ({ png: png(p.screen), a: at(p.part, p.shot, p.in), b: at(p.part, p.shot, p.out), width: Number(st.popup?.width) || 300, x: Number(st.popup?.x ?? -12) })).filter((p) => p.png && p.a !== null && p.b !== null);
  const di = g.details ? idx(g.details.part, g.details.shot) : -1;
  const det = g.details && di >= 0 && png(g.details.screen) ? { png: png(g.details.screen), a: round(shots[di].start + g.details.at), b: endOf(di), size: st.detailsCard?.size ?? [882, 540], y: Number(st.detailsCard?.y) || 1290 } : null;
  const ci = g.counter ? idx(g.counter.part, g.counter.shot) : -1;
  const plan = {
    fps: 24, total, font: captionFont(st), captionSize: Number(st.captionSize) || 66, captionY: Number(st.captionY) || 1130,
    shots: shots.map((q) => ({ src: q.src, a: q.a, b: q.b, start: q.start, dur: q.dur, keys: keys(q) })),
    captions: captions(e, shots, e.edit.options.captionFixes ?? []),
    hook: g.hook?.length ? { lines: g.hook.slice(0, 2), until: Number(st.hookBoxes?.until) || 3, y: Number(st.hookBoxes?.y) || 140 } : null,
    popups: pops, details: det,
    // the counter runs from the reveal to the end of the shot after it (the customer's), as the series does it
    counter: g.counter && ci >= 0 ? { n: g.counter.n, word: g.counter.word ?? 'orders', doneWord: g.counter.doneWord ?? 'sorted', a: round(shots[ci].start + g.counter.at), b: endOf(Math.min(shots.length - 1, ci + 1)), y: Number(st.counter?.y) || 150 } : null,
    end: g.end ? { text: g.end, from: round(total - 1.4), y: Number(st.endPill?.y) || 1650 } : null,
    out: ensureDir(epFile(e, 'edit/picture.mp4')), sheet: ensureDir(epFile(e, 'edit/qc/sheet.jpg')), blank: epFile(e, 'edit/qc/blank-screen-check.jpg'),
  };
  o.say('Keying the screens and laying the graphics (a few minutes)');
  const pic = await py<{ misses: Record<string, number> }>('edit', plan, { ...o, minutes: 90, onLine: (l) => o.say(`The picture: ${l}`) }, boxScript('bohra.py'));

  // the sounds: the series' own sfx at the edit's moments
  const sfx = (n: string) => path.join(seriesDir(), 'sfx', `${n}.mp3`);
  const hits: [string, number, number][] = [];
  const laptop = shots.find((q) => q.screen && e.screens.find((x) => x.id === q.screen)?.kind === 'laptop');
  if (shots[2]) hits.push([sfx('whoosh'), shots[2].start - 0.25, -14]);
  if (laptop) hits.push([sfx('whoosh'), laptop.start - 0.05, -12]);
  for (const p of pops) hits.push([sfx('ding'), p.a!, -13]);
  if (plan.counter) hits.push([sfx('impact'), plan.counter.a + 1, -14]);
  hits.push([sfx('end-hit'), total - 1, -10]);
  const have = hits.filter((h) => fs.existsSync(h[0]) && h[1] >= 0);
  const fx = epFile(e, 'edit/sfx.wav');
  await ffmpeg(['-f', 'lavfi', '-t', total.toFixed(3), '-i', 'anullsrc=r=48000:cl=mono', ...have.flatMap((h) => ['-i', h[0]]), '-filter_complex',
    `${have.map((h, i) => `[${i + 1}:a]aresample=48000,aformat=channel_layouts=mono,volume=${h[2]}dB,adelay=${Math.round(h[1] * 1000)}:all=1[h${i}]`).join(';')}${have.length ? ';' : ''}[0:a]${have.map((_, i) => `[h${i}]`).join('')}amix=inputs=${have.length + 1}:normalize=0:duration=first[o]`, '-map', '[o]', fx], o);

  // the mix: the theme continuous, quieter under the hook, ducked under the voices; mastered to the series' loudness
  o.say('Mixing and mastering');
  const theme = sr.theme ? path.join(seriesDir(), sr.theme) : '', hasTheme = !!theme && fs.existsSync(theme), version = (e.edit.version ?? 0) + 1, rel = `edit/reel-v${version}.mp4`;
  const hookEnd = shots[0] ? shots[0].start + shots[0].dur : 4.7, lufs = Number(st.lufs) || -14, tp = Number(st.truePeak) || -1.5;
  const music = hasTheme
    ? `[1:a]aresample=48000,atrim=0:${total.toFixed(3)},asetpts=PTS-STARTPTS,volume='if(lt(t,${hookEnd.toFixed(2)}),${Number(st.musicGainHook) || 0.141},${Number(st.musicGain) || 0.251})':eval=frame,afade=t=in:d=0.2,afade=t=out:st=${(total - 1.4).toFixed(3)}:d=1.4,aformat=channel_layouts=stereo[mus];[0:a]aresample=48000,aformat=channel_layouts=stereo,asplit=2[voc][key];[mus][key]sidechaincompress=${duckOpts(st.duck)}[duck];[2:a]aresample=48000,aformat=channel_layouts=stereo[fx];[voc][duck][fx]amix=inputs=3:normalize=0`
    : '[0:a]aresample=48000,aformat=channel_layouts=stereo[voc];[2:a]aresample=48000,aformat=channel_layouts=stereo[fx];[voc][fx]amix=inputs=2:normalize=0';
  await ffmpeg(['-i', vt, ...(hasTheme ? ['-i', theme] : ['-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=stereo']), '-i', fx, '-i', plan.out,
    '-filter_complex', `${music},apad,atrim=0:${total.toFixed(3)},loudnorm=I=${lufs}:TP=${tp}:LRA=11[a]`, '-map', '3:v', '-map', '[a]', '-c:v', 'copy', '-c:a', 'aac', '-b:a', '192k', '-ar', '48000', '-t', total.toFixed(3), '-movflags', '+faststart', ensureDir(epFile(e, rel))], { ...o, minutes: 20 });
  const L = await loudness(epFile(e, rel)), pr = await probe(epFile(e, rel));

  // QC: Whisper on each line of the final mix (the music can bury a voice)
  const weak: string[] = [];
  for (const q of voiced) {
    const l = e.lines!.find((z) => z.id === q.line)!, slice = ensureDir(epFile(e, `edit/qc/${q.line}.wav`));
    o.say(`Listening to the cut: ${q.line}`);
    await ffmpeg(['-ss', q.start.toFixed(3), '-t', ((l.seconds ?? q.dur) + 0.2).toFixed(3), '-i', epFile(e, rel), '-vn', '-ac', '1', '-ar', '16000', slice], o);
    try { const h = await hear(slice, o.signal); const sc = similar(l.tts, h.text); if (sc < 0.6) weak.push(`${q.line} ${Math.round(sc * 100)}%`); } catch (err) { if (o.signal?.aborted) throw err; }
  }
  const miss = Object.entries(pic.misses ?? {}).filter(([, n]) => n > 0);
  const checks: Check[] = [
    { id: 'lufs', label: `Loudness about ${lufs} LUFS`, ok: Math.abs(L.lufs - lufs) <= 1, level: 'must', detail: `${L.lufs} LUFS` },
    { id: 'peak', label: `True peak at most ${tp} dB`, ok: !(L.peak > tp + 0.6), level: 'should', detail: `${L.peak} dB` },
    { id: 'keys', label: 'Every screen keyed on its device (see the blank-screen sheet)', ok: !miss.length, level: 'should', detail: miss.map(([k, n]) => `shot ${k}: ${n} frames missed`).join(', ') },
    { id: 'whisper', label: 'Every line heard in the final mix', ok: !weak.length, level: 'should', detail: weak.join(', ') },
  ];
  return { final: rel, seconds: pr.seconds, lufs: L.lufs, peak: L.peak, version, checks, previews: ['edit/qc/sheet.jpg', 'edit/qc/blank-screen-check.jpg'], partFiles: s.parts.map((_, i) => cutPart(e, i + 1) ?? ''), studioSig: undefined };
}
