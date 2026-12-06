// The picture side of a series made its own way (Bohratoons): one keyframe still per scene drawn on kie from the cast
// sheets, the part prompts in the series' approved shape (every reference labelled, the part's recorded dialogue as
// Audio 1, a DIRECTION block, timed shots, continuity locks, the style line), and the lip sync of every speaking shot to
// its recorded line. Every paid job is priced first, checked against what the owner approved, and logged; a job that was
// sent is waited for again after a restart, never sent twice.
import fs from 'node:fs';
import path from 'node:path';
import { now } from '../db.js';
import { partFile, shotStarts } from './edit.js';
import { ffmpeg, probe, py } from './media.js';
import { lineId, partTrack } from './own.js';
import { download, fileRef, KIE_USD, kieImageSubmit, kieTask, kieWait, kieLinks } from './providers.js';
import { named, type PartRefs } from './prompts.js';
import { ensureDir, epFile, formula, getEpisode, log, patch, ReelError, series, seriesDir, type Series } from './store.js';
import type { CastMember, Check, Episode, Keyframe, LipShot, Script } from './types.js';

const sentence = (s: string) => { const t = String(s ?? '').trim(); return !t ? '' : /[.!?]$/.test(t) ? t : `${t}.`; };
const sec = (t: number) => `${Math.round(t * 100) / 100}`;
/** A picture of the series' own as a file reference, if it is there. */
const seriesFile = (rel?: string) => (rel && fs.existsSync(path.join(seriesDir(), rel)) ? fileRef(path.join(seriesDir(), rel)) : '');
/** Who can be drawn: the episode's cast without voices only heard on a phone. */
const drawn = (e: Episode, sr: Series) => e.cast.filter((c) => !sr.cast.find((k) => k.key === c.key)?.voiceOnly);
/** A person's pictures: their sheet, then the series' other sheets of them (outfits, expressions). */
function sheetsOf(c: CastMember, e: Episode, sr: Series): { name: string; asset: string }[] {
  const k = sr.cast.find((q) => q.key === c.key);
  if (k) return [k.image, ...(k.sheets ?? [])].map((f, i) => ({ name: i ? `${k.name.toUpperCase()} (sheet ${i + 1})` : k.name.toUpperCase(), asset: seriesFile(f) })).filter((x) => x.asset);
  return c.image ? [{ name: c.name.toUpperCase(), asset: fileRef(epFile(e, c.image)) }] : [];
}
const inShot = (c: CastMember, x: { speaker?: string; picture: string; offscreen?: boolean }) => ((x.speaker ?? '').toLowerCase() === c.key && !x.offscreen) || named(c, x.picture);

// ---------- keyframes ----------
/** One keyframe's prompt and references: the scene before it (continuity), then the sheets of everyone in it. */
export function keyframePlan(e: Episode, sceneId: string, sr: Series = series()): { prompt: string; refs: { name: string; asset: string }[] } {
  const s = e.script!, sc = s.scenes!.find((x) => x.id === sceneId)!, i = s.scenes!.indexOf(sc);
  const people = drawn(e, sr).filter((c) => sc.cast.includes(c.key) || named(c, sc.picture));
  const refs: { name: string; asset: string }[] = [];
  const prev = [...(e.keyframes ?? [])].reverse().find((k) => k.state === 'completed' && k.file && s.scenes!.findIndex((x) => x.id === k.id) === i - 1);
  if (prev) refs.push({ name: `the previous scene (${prev.name}): the same place and people, as they look here`, asset: fileRef(epFile(e, prev.file!)) });
  for (const c of people) for (const r of sheetsOf(c, e, sr)) if (refs.length < 8) refs.push({ name: `${r.name}'s sheet: ${c.lock}`, asset: r.asset });
  const style = seriesFile(sr.styleRefFile);
  if (style && refs.length < 8) refs.push({ name: 'the series style: rendering and light only, nobody in it appears', asset: style });
  const n = people.length;
  const prompt = [
    `Reference images: ${refs.map((r, k) => `${k + 1}) ${r.name}`).join(', ')}.${n > 1 ? ` ${n === 2 ? 'Two' : n === 3 ? 'Three' : n} clearly different people.` : ''}`,
    `Create ONE new 9:16 portrait frame, ${sc.name}: ${sentence(sc.picture)}`,
    `Location: ${sentence(s.location)}`,
    n ? `Exactly ${n} ${n === 1 ? 'person' : 'people'}: ${people.map((c) => c.name).join(', ')}.` : '',
    formula().locks,
    `${sr.style} Same faces and outfits as the sheets. No logos, no text, no watermarks. Phone and laptop screens are plain bright rectangles.`,
  ].filter(Boolean).join('\n');
  return { prompt, refs };
}
/** Draws every scene's keyframe that isn't drawn yet (or one again, with a note): nano-banana-pro on kie, priced first. */
export async function drawKeyframes(id: string, signal: AbortSignal, say: (t: string) => void, left: () => number, o: { scene?: string; note?: string } = {}): Promise<void> {
  const sr = series(), k = sr.keyframes ?? { provider: 'kie', model: 'nano-banana-pro' };
  const scenes = getEpisode(id)!.script?.scenes ?? [];
  if (!scenes.length) throw new ReelError('The script has no keyframe scenes. Ask for them in the script.');
  for (const sc of scenes) {
    if (o.scene && sc.id !== o.scene) continue;
    let e = getEpisode(id)!;
    const had = [...(e.keyframes ?? [])].reverse().find((x) => x.id === sc.id);
    if (!o.scene && had?.state === 'completed') continue;
    let kf: Keyframe;
    if (had?.state === 'submitted' && had.task) kf = had; // sent before a restart: waited for, not sent again
    else {
      const plan = keyframePlan(e, sc.id, sr), v = Math.max(0, ...(e.keyframes ?? []).filter((x) => x.id === sc.id).map((x) => x.v)) + 1;
      const prompt = o.note && o.scene === sc.id ? `${plan.prompt}\nMake sure: ${o.note}` : plan.prompt;
      say(`Drawing keyframe ${sc.id}, ${sc.name.toLowerCase()}`);
      const sub = await kieImageSubmit({ prompt, images: plan.refs.map((r) => r.asset), aspect_ratio: k.ratio ?? '9:16' }, left(), `${id}-${sc.id}-v${v}`, { model: k.model, credits: k.creditsEach ?? 18, resolution: k.resolution ?? '2K' });
      kf = { id: sc.id, name: sc.name, part: sc.part, v, prompt, refs: plan.refs.map((r) => r.name), state: 'submitted', task: sub.task, estimate: sub.estimate, at: now(), ...(o.note && o.scene === sc.id ? { note: o.note } : {}) };
      patch(id, (x) => { x.keyframes = [...(x.keyframes ?? []), kf]; x.ledger.push({ at: now(), what: `Keyframe ${sc.id} v${v}`, provider: 'kie', model: k.model, task: sub.task, usd: 0, estimate: sub.estimate, state: 'submitted' }); });
      log(id, 'keyframes', 'spend', `Keyframe ${sc.id} (${sc.name}): kie.ai job started, about $${sub.estimate.toFixed(2)}`);
    }
    const set = (fn: (q: Keyframe) => void, usd?: number, state?: string) => patch(id, (x) => { const q = x.keyframes!.find((z) => z.id === kf.id && z.v === kf.v); if (q) fn(q); const l = x.ledger.find((z) => z.task === kf.task); if (l) { if (usd !== undefined) l.usd = usd; if (state) l.state = state; } });
    let res;
    try { res = await kieWait(kf.task!, kf.estimate ?? 0, (t) => say(`Keyframe ${sc.id}: ${t}`), signal); }
    catch (err) { if (/failed at/.test((err as Error).message)) set((q) => { q.state = 'failed'; q.error = (err as Error).message; }, 0, 'failed'); throw err; }
    e = getEpisode(id)!;
    const rel = `keyframes/${sc.id}-v${kf.v}.png`;
    await download(res.outputs[0], ensureDir(epFile(e, rel)));
    set((q) => { q.state = 'completed'; q.file = rel; q.usd = res.usd; delete q.error; }, res.usd, 'completed');
  }
}
/** The newest drawn keyframe of each scene. */
export const keyframesNow = (e: Episode) => (e.script?.scenes ?? []).map((sc) => [...(e.keyframes ?? [])].reverse().find((k) => k.id === sc.id && k.state === 'completed')).filter(Boolean) as Keyframe[];

// ---------- the part prompts ----------
const lastShot = (s: Script, part: number) => s.parts[part - 1]?.shots[s.parts[part - 1].shots.length - 1];
/** A part's length to render, whole seconds (kie takes whole seconds, 4 to 30). */
export const partSeconds = (s: Script, part: number) => Math.max(4, Math.min(30, Math.ceil((lastShot(s, part)?.end ?? 0) - 1e-6)));
/** A part's references: its keyframes, the end of the part before it, the sheets of everyone in it; Audio 1 its dialogue. */
export function ownRefs(e: Episode, part: number, sr: Series = series()): PartRefs & { labels: string[] } {
  const s = e.script!, p = s.parts[part - 1], images: { name: string; asset: string }[] = [], labels: string[] = [];
  const scenes = new Set(p.shots.map((x) => x.scene).filter(Boolean));
  for (const k of keyframesNow(e).filter((k) => scenes.has(k.id) || k.part === part)) { images.push({ name: `KEYFRAME ${k.id}`, asset: fileRef(epFile(e, k.file!)) }); labels.push(`${k.name}: ${sentence(s.scenes!.find((x) => x.id === k.id)?.picture ?? '')}`); }
  const prevPart = part > 1 ? e.render.parts[part - 2] : null, prev = prevPart?.versions.find((v) => v.v === prevPart.picked);
  if (prev?.last && fs.existsSync(epFile(e, prev.last))) { images.push({ name: 'LAST FRAME', asset: fileRef(epFile(e, prev.last)) }); labels.push(`THE END OF PART ${part - 1}: where everyone is and the set state, carried on from here`); }
  const members = drawn(e, sr).filter((c) => c.parts.includes(part) || p.shots.some((x) => inShot(c, x)));
  for (const c of members) for (const r of sheetsOf(c, e, sr)) { if (images.length >= 12) break; images.push({ name: r.name, asset: r.asset }); labels.push(`${r.name}: ${c.lock}`); }
  const track = e.lines?.some((l) => l.part === part && l.file) && fs.existsSync(epFile(e, `lines/part${part}.wav`)) ? [{ name: 'DIALOGUE', asset: fileRef(epFile(e, `lines/part${part}.wav`)), seconds: lastShot(s, part)!.end }] : [];
  return { images, audio: track, members, labels };
}
/** The part prompt, as the series' approved prompts are written (example-prompts.md). */
export function ownPrompt(e: Episode, part: number, refs: ReturnType<typeof ownRefs>, sr: Series = series()): string {
  const s = e.script!, p = s.parts[part - 1], F = formula(), len = lastShot(s, part)!.end;
  const who = (k?: string) => e.cast.find((c) => c.key === (k ?? '').toLowerCase())?.name.toUpperCase() ?? '';
  const shot = (x: Script['parts'][number]['shots'][number]) => `Shot ${x.n} (${sec(x.start)}-${sec(x.end)} s): ${sentence(x.camera)} ${sentence(x.picture)}${x.line && x.speaker ? ` ${who(x.speaker)}${x.offscreen ? ' (heard from the phone, not seen)' : ''}${x.delivery ? `, ${x.delivery}` : ''}, says the line from Audio 1.` : ` ${sentence(x.sound || 'Nobody speaks.')}`}`;
  return [
    'AUDIO', `${sr.audio}${refs.audio.length ? ` Audio 1 runs from 0 s to ${sec(len)} s.` : ''} ${sentence(p.audio)}`, '',
    'CAST & WORLD', ...refs.labels.map((l, i) => `Image ${i + 1} = ${l}`), sentence(`Location: ${s.location}`), sentence(`Props: ${p.props}`), '',
    `DIRECTION: ${F.locks} Every shot has a clear physical gag or action, real acting with the whole body, and a moving camera. Listeners react silently; only the speaker's mouth moves.`, '',
    `SHOTS (${sec(len)} seconds, ${p.shots.length} shots, hard cuts)`, ...p.shots.map(shot), '',
    `CONTINUITY LOCKS: same faces and outfits as the images in every shot. ${sentence(`Time: ${p.time}`)} The phone and laptop screens are plain bright rectangles. No subtitles, no on-screen text, no logos, no brand names. No music, no added sound effects over the dialogue.`,
    `STYLE: ${sr.style} ${sentence(p.light)}`,
  ].join('\n').trim();
}
/** What the parts cost on kie (the series' own credits per second), for those not rendered yet. */
export const ownQuote = (e: Episode, parts: number[], sr: Series = series()) => parts.reduce((a, p) => a + partSeconds(e.script!, p) * (sr.render?.creditsPerSecond ?? 28) * KIE_USD, 0);
/** The storyboard of a series made its own way: built after the keyframes, priced from the series' own credits. */
export async function ownStoryboard(id: string, signal: AbortSignal, say: (t: string) => void): Promise<void> {
  let e = getEpisode(id)!;
  const n = e.script!.parts.length, checks: Check[] = [], P = series().parts;
  say('Laying each part’s recorded lines on its own track');
  for (let p = 1; p <= n; p++) if (e.lines?.some((l) => l.part === p && l.file)) await partTrack(e, p, signal);
  e = getEpisode(id)!;
  const refs = Array.from({ length: n }, (_, i) => ownRefs(e, i + 1)), prompts = refs.map((r, i) => ownPrompt(e, i + 1, r));
  refs.forEach((r, i) => {
    const len = lastShot(e.script!, i + 1)!.end, lo = P?.seconds?.[0] ?? 4, hi = P?.seconds?.[1] ?? 30;
    checks.push({ id: `len${i}`, label: `Part ${i + 1}: ${lo} to ${hi} seconds`, ok: len >= lo - 0.01 && len <= hi + 0.01, level: 'should', detail: `${sec(len)} s` });
    checks.push({ id: `audio${i}`, label: `Part ${i + 1}: its recorded dialogue is Audio 1`, ok: r.audio.length === 1 || !e.script!.parts[i].shots.some((x) => x.line), level: 'must' });
    checks.push({ id: `kf${i}`, label: `Part ${i + 1}: a keyframe for every scene in it`, ok: [...new Set(e.script!.parts[i].shots.map((x) => x.scene).filter(Boolean))].every((sc) => keyframesNow(e).some((k) => k.id === sc)), level: 'must' });
    checks.push({ id: `chars${i}`, label: `Part ${i + 1}: prompt under 7,500 characters`, ok: prompts[i].length <= 7500, level: 'must', detail: prompts[i].length.toLocaleString() });
  });
  patch(id, (x) => {
    x.storyboard = { prompts, chars: prompts.map((q) => q.length), checks, quoteUsd: ownQuote(x, Array.from({ length: n }, (_, i) => i + 1).filter((p) => x.render.parts[p - 1].picked === null)), quotedAt: now(), refs: refs.map((r) => ({ images: r.images.map((i) => i.name), audio: r.audio.map((a) => a.name), video: '' })), refData: refs.map((r) => ({ images: r.images, audio: r.audio })) };
  });
}
/** Just before a part is sent: its references and prompt again, so the part before it carries on (its last frame). */
export function refreshPart(id: string, part: number) {
  patch(id, (x) => {
    if (!x.storyboard || !x.script) return;
    const r = ownRefs(x, part);
    x.storyboard.prompts[part - 1] = ownPrompt(x, part, r);
    x.storyboard.chars[part - 1] = x.storyboard.prompts[part - 1].length;
    if (x.storyboard.refData) x.storyboard.refData[part - 1] = { images: r.images, audio: r.audio };
  });
}

// ---------- lip sync ----------
const CUT_PAD = 2; // frames left out at each cut, as the review does
/**
 * Each speaking shot of each approved part, cut from the render and lip-synced to the same stretch of its recorded
 * dialogue on kie (volcengine): "lite", or "basic" with scene detection where more than one face is in the shot. A job
 * kie fails ("server busy") costs nothing and is sent again, three times at most. The parts are then put back together
 * with the synced shots in place, at a steady 30 fps, with the recorded dialogue as their sound.
 */
export async function lipsync(id: string, signal: AbortSignal, say: (t: string) => void, left: () => number): Promise<{ done: number; failed: number }> {
  const sr = series(), L = sr.lipsync ?? { provider: 'kie', model: 'volcengine/video-to-video-lip-sync' };
  let e = getEpisode(id)!;
  const s = e.script!;
  for (let part = 1; part <= s.parts.length; part++) {
    e = getEpisode(id)!;
    const v = partFile(e, part);
    if (!v?.file) throw new ReelError(`Part ${part} isn’t rendered yet.`);
    if (e.lipsync?.shots.some((q) => q.part === part)) continue;
    say(`Part ${part}: finding the cuts`);
    const shots = s.parts[part - 1].shots, file = epFile(e, v.file);
    const c = await py<{ cuts: number[]; frames: number; fps: number }>('cuts', { file }, { signal });
    const st = shotStarts(shots, c.cuts, c.fps), plan: LipShot[] = [];
    shots.forEach((x, i) => {
      const a = (st[i] + (i ? CUT_PAD : 0)) / c.fps, b = ((st[i + 1] ?? c.frames) - (i < shots.length - 1 ? CUT_PAD : 0)) / c.fps;
      const l = x.line && x.speaker && !x.offscreen ? e.lines?.find((q) => q.id === lineId(part, x.n, String(x.speaker).toLowerCase())) : undefined;
      const faces = drawn(e, sr).filter((m) => inShot(m, x)).length;
      plan.push({ part, shot: x.n, a, b, line: l?.id ?? '', mode: faces > 1 ? (L.multiFaceMode ?? 'basic') : (L.mode ?? 'lite'), state: l?.file && b - a > 1.1 ? 'cut' : 'skipped' });
    });
    patch(id, (x) => { x.lipsync = { shots: [...(x.lipsync?.shots ?? []), ...plan] }; });
  }
  const perSec = Number((L as { creditsPerSecond?: number }).creditsPerSecond) || 10;
  for (let guard = 0; guard < 200; guard++) {
    e = getEpisode(id)!;
    const q = e.lipsync!.shots.find((z) => z.state === 'cut' || z.state === 'submitted');
    if (!q) break;
    const tag = `p${q.part}s${String(q.shot).padStart(2, '0')}`, clip = `lipsync/${tag}-in.mp4`, voice = `lipsync/${tag}.wav`;
    const set = (fn: (z: LipShot) => void) => patch(id, (x) => { const z = x.lipsync!.shots.find((y) => y.part === q.part && y.shot === q.shot)!; fn(z); });
    let task = q.task, est = q.estimate ?? 0, n = q.tries ?? 0;
    if (q.state !== 'submitted' || !task) {
      say(`Part ${q.part}, shot ${q.shot}: cutting the shot and its line`);
      await ffmpeg(['-ss', q.a.toFixed(3), '-to', q.b.toFixed(3), '-i', epFile(e, partFile(e, q.part)!.file!), '-an', '-c:v', 'libx264', '-crf', '14', '-pix_fmt', 'yuv420p', ensureDir(epFile(e, clip))], { signal });
      await ffmpeg(['-ss', q.a.toFixed(3), '-to', q.b.toFixed(3), '-i', epFile(e, `lines/part${q.part}.wav`), '-ar', '48000', '-ac', '1', ensureDir(epFile(e, voice))], { signal });
      const [vu, au] = await kieLinks([fileRef(epFile(e, clip)), fileRef(epFile(e, voice))]);
      n++;
      const sub = await kieTask(L.model, { mode: q.mode, video_url: vu, audio_url: au, ...(q.mode === 'basic' && L.sceneDetect !== false ? { open_scenedet: true } : {}) }, (q.b - q.a) * perSec, left(), `${id}-${tag}-lip${n}`, `the lip sync of Part ${q.part}, shot ${q.shot}`);
      task = sub.task; est = sub.estimate;
      set((z) => { z.state = 'submitted'; z.task = sub.task; z.estimate = sub.estimate; z.clip = clip; z.audio = voice; z.tries = n; delete z.error; });
      patch(id, (x) => { x.ledger.push({ at: now(), what: `Lip sync P${q.part} shot ${q.shot}`, provider: 'kie', model: L.model, task: sub.task, usd: 0, estimate: sub.estimate, state: 'submitted' }); });
    }
    try {
      const res = await kieWait(task!, est, (t) => say(`Part ${q.part}, shot ${q.shot}: lip sync ${t}`), signal);
      const out = `lipsync/${tag}-v${n || 1}.mp4`;
      await download(res.outputs[0], ensureDir(epFile(getEpisode(id)!, out)));
      set((z) => { z.state = 'completed'; z.file = out; z.usd = res.usd; });
      patch(id, (x) => { const l = x.ledger.find((z) => z.task === task); if (l) { l.usd = res.usd; l.state = 'completed'; } });
    } catch (err) {
      if (signal.aborted) throw err;
      const m = (err as Error).message;
      patch(id, (x) => { const l = x.ledger.find((z) => z.task === task); if (l) { l.usd = 0; l.state = 'failed'; } });
      // a job kie failed costs nothing: sent again up to three times, then left to the owner
      if (/failed at kie/.test(m) && n < 3) { set((z) => { z.state = 'cut'; z.error = m.slice(0, 200); delete z.task; }); continue; }
      set((z) => { z.state = 'failed'; z.error = m.slice(0, 200); });
      log(id, 'lipsync', 'error', `Part ${q.part}, shot ${q.shot}: ${m}`);
    }
  }
  e = getEpisode(id)!;
  const parts: string[] = [];
  for (let part = 1; part <= s.parts.length; part++) parts.push(await joinPart(e, part, signal, say));
  patch(id, (x) => { x.lipsync!.parts = parts; });
  const shots = getEpisode(id)!.lipsync!.shots;
  return { done: shots.filter((q) => q.state === 'completed').length, failed: shots.filter((q) => q.state === 'failed').length };
}
/** A part with its synced shots in place: every piece at 30 fps, the render's size, the recorded dialogue as sound. */
async function joinPart(e: Episode, part: number, signal: AbortSignal, say: (t: string) => void): Promise<string> {
  say(`Part ${part}: putting the synced shots in`);
  const v = partFile(e, part)!, src = epFile(e, v.file!), shots = e.lipsync!.shots.filter((q) => q.part === part).sort((a, b) => a.a - b.a);
  const pr = await probe(src), W = pr.width - (pr.width % 2), H = pr.height - (pr.height % 2);
  const pieces: { file: string; a: number; b: number }[] = [];
  let t = 0;
  for (const q of shots) {
    if (q.state !== 'completed' || !q.file) continue;
    if (q.a > t + 0.02) pieces.push({ file: src, a: t, b: q.a });
    pieces.push({ file: epFile(e, q.file), a: 0, b: q.b - q.a });
    t = q.b;
  }
  if (t < pr.seconds - 0.02) pieces.push({ file: src, a: t, b: pr.seconds });
  const rel = `lipsync/part${part}.mp4`, files = [...new Set(pieces.map((p) => p.file))], track = epFile(e, `lines/part${part}.wav`), withTrack = fs.existsSync(track);
  const fc = pieces.map((p, i) => `[${files.indexOf(p.file)}:v]trim=${p.a.toFixed(3)}:${p.b.toFixed(3)},setpts=PTS-STARTPTS,fps=30,scale=${W}:${H},setsar=1[v${i}]`).join(';');
  await ffmpeg([...files.flatMap((f) => ['-i', f]), ...(withTrack ? ['-i', track] : []), '-filter_complex', `${fc};${pieces.map((_, i) => `[v${i}]`).join('')}concat=n=${pieces.length}:v=1:a=0[v]`, '-map', '[v]', ...(withTrack ? ['-map', `${files.length}:a`, '-c:a', 'aac'] : []), '-fps_mode', 'cfr', '-c:v', 'libx264', '-crf', '14', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', ensureDir(epFile(e, rel))], { signal });
  return rel;
}
/** The file the cut uses for a part: the lip-synced one when there is one. */
export const cutPart = (e: Episode, part: number): string | null => e.lipsync?.parts?.[part - 1] ?? partFile(e, part)?.file ?? null;
