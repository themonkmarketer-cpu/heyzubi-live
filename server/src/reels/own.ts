// A series made its own way (Bohratoons): its script shape and rules, the pronunciation guard, and every spoken line
// recorded on its own before anything is drawn or rendered. Everything here is read from the series' own files; Leo's
// episodes never come here (ownWay() is false for a series.json without these fields).
import fs from 'node:fs';
import path from 'node:path';
import { now } from '../db.js';
import { alike, spoken } from './checks.js';
import { ffmpeg, probe, py } from './media.js';
import { partsConf, pronunciationText, whisperOpts, wantsTts, isEnglish, hasPlatformRule, platformsFor } from './profile.js';
import { fileRef, plainLine, speakLine, type VoiceSpec } from './providers.js';
import { ensureDir, epFile, formula, getEpisode, log, patch, ReelError, series, seriesDir, type PastEpisode, type Series } from './store.js';
import type { CastMember, Check, Episode, LineTake, Script } from './types.js';

/** Made its own way: the series' file says how (stages, parts or a language other than English). */
export const ownWay = (sr: Series = series()) => !!(sr.stages?.length || sr.parts || !isEnglish(sr));
/** The render is sent the recorded lines (series.json render.audioRefs "lines"): every line is recorded at the cast stage. */
export const recordsLines = (sr: Series = series()) => sr.render?.audioRefs === 'lines';

// ---------- the pronunciation guard ----------
const DEVA = /[ऀ-ॿ]+/g;
/**
 * The series' pronunciation guide as rules: no digits, no Latin words (English is written in Devanagari), AI written as
 * two letters, and every Devanagari spelling its word table marks wrong. A line that breaks one is never voiced.
 */
export function guardRules(sr: Series = series()): { test: (t: string) => boolean; problem: string }[] {
  const text = pronunciationText(sr);
  if (!text) return [];
  const rules: { test: (t: string) => boolean; problem: string }[] = [
    { test: (t) => /[0-9]/.test(t), problem: 'digits: write numbers as spoken words' },
    { test: (t) => /\bA\.?I\b/.test(t) || /एआई/.test(t), problem: 'AI is written as two letters: ए आई' },
    { test: (t) => /[A-Za-z]{2,}/.test(t), problem: 'Latin letters: write English words in Devanagari' },
  ];
  // | Word | Wrong (what it sounded like) | Write it as | Caught |: a Devanagari word in "Wrong" that "Write it as" doesn't keep
  for (const row of text.split('\n').filter((l) => /^\|/.test(l.trim()) && !/^\|\s*-/.test(l.trim()))) {
    const c = row.split('|').map((x) => x.trim());
    // "(keep; …)": the row only notes what Whisper hears; the spelling stays
    if (c.length < 5 || /^word$/i.test(c[1]) || /\bkeep\b/i.test(c[3])) continue;
    // "Write it as" may also name what is never written ("मौसी; never ख़ाला or खाला"): those words are refused too
    const never = c[3].split(/\bnever\b/i).slice(1).join(' '), keep = c[3].split(/\bnever\b/i)[0];
    const right = new Set<string>(keep.match(DEVA) ?? []);
    for (const w of new Set<string>([...(c[2].match(DEVA) ?? []), ...(never.match(DEVA) ?? [])])) if (!right.has(w)) rules.push({ test: (t) => (t.match(DEVA) ?? ([] as string[])).includes(w), problem: `${w} (${c[1]}): write ${[...right].join(' / ') || 'it as the guide says'}` });
  }
  return rules;
}
/** What is wrong with one line the voice reads ([emotion tags] removed first). */
export const guardLine = (tts: string, rules = guardRules()) => { const t = plainLine(tts); return rules.filter((r) => r.test(t)).map((r) => r.problem); };

// ---------- who speaks how ----------
export function voiceOf(e: Pick<Episode, 'cast'>, key: string, sr: Series = series()): VoiceSpec | null {
  const k = sr.cast.find((c) => c.key === key), c = e.cast.find((x) => x.key === key);
  if (c && c.kind !== 'series' && c.voice?.voiceId) return { engine: c.voice.engine ?? 'elevenlabs', voiceId: c.voice.voiceId, model: c.voice.model, stability: c.voice.stability, similarity: c.voice.similarity, speed: c.voice.speed, pace: c.voice.pace, tags: c.voice.tags, languageCode: c.voice.languageCode };
  if (k?.voiceId) return { engine: k.voiceEngine === 'sarvam' ? 'sarvam' : 'elevenlabs', voiceId: k.voiceId, model: k.voiceModel || undefined, stability: k.stability, similarity: k.similarity, speed: k.speed, pace: k.pace, tags: !!k.tags, languageCode: k.languageCode };
  return null;
}
const tagsOk = (v: VoiceSpec | null) => !!v && v.engine === 'elevenlabs' && v.model === 'eleven_v3' && !!v.tags;

// ---------- the script ----------
/** The shape the writer fills for a series made its own way: N parts, a Devanagari line per spoken line, keyframe scenes. */
export function scriptShape(sr: Series = series()): string {
  const F = formula(), p = partsConf(sr), tts = wantsTts(sr), fmts = F.formats ? Object.keys(F.formats) : [];
  const voices = `"voice":{"engine" ("elevenlabs" or "sarvam"),"model" ("eleven_v3" with [emotion tags], "eleven_multilingual_v2", or "bulbul:v3"),"voiceId","voiceName","stability" (0.0 for eleven_v3, else 0.45),"similarity" 0.75,"tags" (true only for eleven_v3),"sample" (one line in character, about 4 seconds)}`;
  return `{
 "title" (as the series titles its episodes),"slug" (kebab-case, Latin letters),${hasPlatformRule(sr) ? '"kind" ("work" or "family"),' : ''}${fmts.length ? `"format" (${fmts.join(', ')}),` : ''}"trade","logline",
 "aiEmployee":{"name","icon" (one emoji),"color" ("#rrggbb"),"does":[3 short rows],"howItWorks" (2 to 4 sentences; what it really does and does not)} (a family episode without one: name ""),
 "honesty","tip" (one sentence or ""),"forward" (one share line or ""),"unexpected","runningGag","tradePhysics",
 "keywords":{"primary" (2 to 5 words people search),"ownerSide","secondary":[2],"evidence":[],"facebookTags":[],"youtubeTitle" (under 60 characters)},
 "location" (one paragraph: the place, its set state, ending "No signs, logos, brand names or printed labels anywhere."),
 "scenes":[ one per set-up, in order: {"id" ("k1","k2",...),"name" (THE HOOK, THE SHOP AND WHERE EVERYONE IS, THE FIX...),"part" (1 to ${p.count}),"picture" (one 9:16 keyframe still: who is where, exact headcount, set state, outfits, the moment; every person named),"cast":[cast keys in it]} ],
 "cast":[ ${F.castShape}
   {"key" (lower case first name),"name","kind":"sheet" (a new person who matters) | "ref" (one other person) | "described" (an extra),"castLine","lock","imagePrompt",${voices},"parts":[...]} ],
 "parts":[ ${p.count} x {"light","audio" (diegetic sounds only),"props","time","shots":[ {"n","start","end" (seconds from the part's start; the part is ${p.min} to ${p.max} s long),"camera" (moving: push-in, whip-pan, handheld),"picture" (one action, the speaker faces the camera at least three-quarters),"speaker" (cast key or ""),"delivery","line" (${tts ? 'Hinglish in Roman letters, numbers spelled out, used for the captions' : 'as spoken, numbers spelled out'})${tts ? ',"tts" (the same line in Devanagari as the voice reads it: numbers as words, English words in Devanagari, ए आई for AI, । at a sentence end, … for a held pause; [emotion tags] in English only for a voice with "tags": true)' : ''},"caption" (only if it differs),"offscreen" (true for a voice from a phone),"scene" (its keyframe id),"screen" (a screen id or ""),"sound" (for a silent shot)} ]} ],
 "screens":{ "<id>": {"kind" ("phone" a chat on a phone, "laptop" a card on a laptop, "card" a pop-up card),"title","rows":[short rows],"messages":[{"side":"in"|"out","text"}] (phone only)} },
 "graphics":{"hook":[2 short Hinglish lines for the boxed hook in the first 3 s: the first white on black, the second black on yellow; they ask the same question as frame 1 and the first line],"counter" (work episodes: {"n" (the episode's number, e.g. 30),"word" ("orders"),"doneWord" ("sorted"),"part","shot","at" (seconds into that shot, at the reveal)}; else null),"popups":[{"screen" (a phone or card screen id),"part","shot","in","out" (seconds into the shot)}],"details" ({"screen" (a card),"part","shot","at"} or null),"end" (the end pill, 2 to 5 words)},
 "caption":{"line1","story" (2 to 3 sentences)},"question","altText"
}`;
}

/** The series' rules as checks, for a script made its own way. */
export function scriptChecks(s: Script, history: PastEpisode[], sr: Series = series()): Check[] {
  const out: Check[] = [], F = formula(), P = partsConf(sr), fmt = F.formats?.[s.format ?? ''];
  const add = (id: string, label: string, ok: boolean, level: 'must' | 'should', detail = '') => out.push({ id, label, ok, level, ...(detail ? { detail } : {}) });
  const words = (t: string) => t.replace(/[“”"]/g, '').trim().split(/\s+/).filter(Boolean);
  const lines = spoken(s), first = lines[0], rules = guardRules(sr), keys = new Set((s.cast ?? []).map((c) => c.key));
  const parts = fmt?.parts ?? P.count;
  add('parts', `${parts} part${parts > 1 ? 's' : ''} of ${P.min} to ${P.max} seconds`, s.parts.length === parts && s.parts.every((p) => { const end = p.shots[p.shots.length - 1]?.end ?? 0; return end >= P.min - 0.01 && end <= P.max + 0.01; }), 'must', s.parts.map((p) => `${p.shots[p.shots.length - 1]?.end ?? 0} s`).join(', '));
  s.parts.forEach((p, i) => { const gap = p.shots.findIndex((x, k) => Math.abs(x.start - (k ? p.shots[k - 1].end : 0)) > 0.01 || x.end <= x.start); add(`times${i}`, `Part ${i + 1}: shot times join up from 0`, gap < 0, 'must', gap < 0 ? '' : `shot ${gap + 1}`); });
  const talks = !fmt || fmt.closer !== false || lines.length > 0;
  if (talks && first) {
    const w = words(first.line!).length;
    add('hook0', 'Spoken from the first frame', first.part === 1 && first.start === 0, 'must');
    add('hookwords', 'First line 5 to 10 words', w >= 5 && w <= 10, 'should', `${w} words: “${first.line}”`);
  }
  add('unexpected', 'One unexpected detail in the first frame', !!s.unexpected?.trim(), 'should', s.unexpected);
  const digits = lines.filter((l) => /\d/.test(`${l.line}${l.tts ?? ''}`));
  add('digits', 'Numbers spelled as spoken', !digits.length, 'must', digits.map((l) => l.line).join(' · '));
  if (wantsTts(sr)) {
    const none = lines.filter((l) => !l.tts?.trim());
    add('tts', 'Every spoken line also written as the voice reads it (Devanagari)', !none.length, 'must', none.map((l) => `P${l.part} shot ${l.n}`).join(', '));
  }
  if (rules.length) {
    const bad = lines.flatMap((l) => guardLine(l.tts || l.line!, rules).map((p) => `P${l.part} shot ${l.n}: ${p}`));
    add('pron', 'Every line passes the pronunciation guide', !bad.length, 'must', bad.slice(0, 4).join(' · '));
  }
  const tagged = lines.filter((l) => /\[[^\]]+\]/.test(l.tts ?? '') && !tagsOk(voiceOf({ cast: (s.cast ?? []) as CastMember[] }, String(l.speaker).toLowerCase(), sr)));
  add('tags', '[Emotion tags] only for voices that take them (eleven_v3)', !tagged.length, 'should', tagged.map((l) => `P${l.part} shot ${l.n}`).join(', '));
  const cta = fmt ? fmt.cta : true;
  if (cta && F.mustSay?.text) add('mustsay', F.mustSay.label, lines.some((l) => l.line!.toLowerCase().includes(F.mustSay.text)), 'must');
  if (cta && F.closing?.lines?.length) {
    const all = lines.map((l) => l.line!.toLowerCase()).join(' ');
    add('close', F.closing.label, F.closing.lines.every((g) => g.some((x) => all.includes(x))), 'must');
  }
  const reruns = lines.map((l) => { const h = history.flatMap((e) => e.lines.map((t) => ({ t, n: e.num }))).find((x) => !F.fixedLines.some((f) => l.line!.toLowerCase().includes(f.toLowerCase())) && words(l.line!).length > 4 && alike(l.line!, x.t) >= 0.85); return h ? `“${l.line}” (Ep ${h.n})` : null; }).filter(Boolean) as string[];
  add('rerun', 'No line repeated from earlier episodes', !reruns.length, 'must', reruns.slice(0, 3).join(' · '));
  const who = [...new Set(lines.map((l) => String(l.speaker).toLowerCase()).filter((k) => !keys.has(k)))];
  add('speakers', 'Every speaker is in the cast', !who.length, 'must', who.join(', '));
  if (s.kind === 'family') {
    const work = sr.cast.filter((c) => c.workOnly && keys.has(c.key)).map((c) => c.name);
    add('family', 'Nobody who is in work episodes only', !work.length, 'must', work.join(', '));
  }
  if (hasPlatformRule(sr)) add('kind', 'Work or family is set (it decides the platforms)', s.kind === 'work' || s.kind === 'family', 'must', s.kind ? platformsFor(s.kind, sr).join(', ') : '');
  if (sr.stages?.includes('keyframes')) {
    const ids = new Set((s.scenes ?? []).map((x) => x.id)), loose = s.parts.flatMap((p, i) => p.shots.filter((x) => !x.scene || !ids.has(x.scene)).map((x) => `P${i + 1} shot ${x.n}`));
    add('scenes', 'Every shot is staged from a keyframe scene', (s.scenes ?? []).length > 0 && !loose.length, 'must', loose.slice(0, 6).join(', '));
  }
  add('demo', 'Never “sample” or “demo” anywhere', !/\b(sample|demo)s?\b/i.test(JSON.stringify({ s: s.screens, p: s.parts, c: s.caption })), 'must');
  return out;
}

/** Leo's fix-ups of a fresh script, for N parts and the new fields. */
export function tidyScript(s: Script, sr: Series = series()): Script {
  const n = partsConf(sr).count;
  for (const part of s.parts ?? []) (part.shots ?? []).forEach((x, i) => { x.n = i + 1; x.start = Number(x.start); x.end = Number(x.end); x.speaker = String(x.speaker ?? '').toLowerCase().trim(); if (!x.line) { delete x.line; delete x.tts; } if (x.scene) x.scene = String(x.scene); });
  for (const c of s.cast ?? []) { c.key = String(c.key).toLowerCase(); c.parts = (c.parts ?? Array.from({ length: n }, (_, i) => i + 1)).map(Number); }
  if (s.kind && s.kind !== 'work' && s.kind !== 'family') delete s.kind;
  return s;
}
/** The series' own cast in an episode: pictures and sheets as files (sent to kie by upload), no TopView ids needed. */
export function seriesMember(c: CastMember, sr: Series = series()): CastMember {
  const k = sr.cast.find((q) => q.key === c.key)!;
  const img = k.image && fs.existsSync(path.join(seriesDir(), k.image)) ? path.join(seriesDir(), k.image) : '';
  return { ...c, kind: 'series', name: k.name, castLine: k.castLine, lock: c.lock?.length > k.lock.length ? c.lock : k.lock, image: k.image, imageAsset: k.imageAsset || (img ? fileRef(img) : undefined), voiceFile: k.voice, voiceAsset: k.voiceAsset, voiceSeconds: k.voiceSeconds, approved: true };
}

// ---------- every line, recorded ----------
const normSay = (t: string) => plainLine(t).normalize('NFD').replace(/़/g, '').toLowerCase().replace(/[^ऀ-ॿa-z0-9]/g, '');
/** How alike two lines sound on paper, 0..1 (1 - edit distance / the longer length), nukta and punctuation aside. */
export function similar(a: string, b: string): number {
  const x = normSay(a), y = normSay(b);
  if (!x.length || !y.length) return 0;
  let prev = Array.from({ length: y.length + 1 }, (_, j) => j);
  for (let i = 1; i <= x.length; i++) {
    const cur = [i];
    for (let j = 1; j <= y.length; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (x[i - 1] === y[j - 1] ? 0 : 1));
    prev = cur;
  }
  return Math.round((1 - prev[y.length] / Math.max(x.length, y.length)) * 1000) / 1000;
}
export const lineId = (part: number, shot: number, speaker: string) => `p${part}s${String(shot).padStart(2, '0')}-${speaker}`;
/** Trimmed at both ends, pauses over 0.3 s shortened, levelled to -16 LUFS (the series' voices14.py finish). */
const FINISH = 'silenceremove=start_periods=1:start_threshold=-45dB,areverse,silenceremove=start_periods=1:start_threshold=-45dB,areverse,silenceremove=stop_periods=-1:stop_duration=0.3:stop_threshold=-40dB:stop_silence=0.25,loudnorm=I=-16:TP=-1.5:LRA=7';
/** What Whisper hears in a file, with the series' own model and language (a smaller one if that model isn't on the box). */
export async function hear(file: string, signal?: AbortSignal): Promise<{ text: string; words: [number, number, string][] }> {
  const w = whisperOpts();
  const r = await py<{ words: [number, number, string][] }>('words', { file, model: w.model, language: w.language, fallback: 'small' }, { signal, minutes: 8 });
  return { text: r.words.map((x) => x[2]).join(' ').trim(), words: r.words };
}
/**
 * Every spoken line in its speaker's own voice, best of N takes by how closely Whisper hears the line (2 for eleven_v3,
 * 3 otherwise). A line the pronunciation guide refuses is not voiced at all. only: one line's id (recorded again).
 */
export async function recordLines(id: string, signal: AbortSignal, say: (t: string) => void, only?: string): Promise<void> {
  const sr = series(), rules = guardRules(sr);
  let e = getEpisode(id)!;
  const all = spoken(e.script!).map((x) => ({ x, id: lineId(x.part, x.n, String(x.speaker).toLowerCase()) }));
  const want = all.filter((q) => !only || q.id === only);
  if (only && !want.length) throw new ReelError('That line isn’t in the script.');
  const keep = new Set(all.map((q) => q.id));
  patch(id, (q) => { q.lines = (q.lines ?? []).filter((l) => keep.has(l.id)); });
  let n = 0;
  for (const { x, id: lid } of want) {
    n++;
    e = getEpisode(id)!;
    const key = String(x.speaker).toLowerCase(), text = (x.tts || x.line || '').trim(), had = e.lines?.find((l) => l.id === lid);
    if (!only && had?.file && had.tts === text && fs.existsSync(epFile(e, had.file))) continue; // recorded already, same words
    const row: LineTake = { id: lid, part: x.part, shot: x.n, speaker: key, text: x.line ?? '', tts: text, at: now() };
    const put = (r: LineTake) => patch(id, (q) => { q.lines = [...(q.lines ?? []).filter((l) => l.id !== lid), r].sort((a, b) => a.part - b.part || a.shot - b.shot); });
    const bad = rules.length ? guardLine(text, rules) : [];
    if (bad.length) { put({ ...row, error: `not voiced: ${bad.join('; ')}` }); continue; }
    const v = voiceOf(e, key, sr);
    if (!v) { put({ ...row, error: 'this character has no voice in the series yet' }); continue; }
    const name = e.cast.find((c) => c.key === key)?.name ?? key, tries = v.engine === 'elevenlabs' && v.model === 'eleven_v3' ? 2 : 3;
    const takes: { score: number; file: string; heard: string }[] = [];
    let err = '';
    for (let k = 1; k <= tries; k++) {
      say(`Recording ${name} (${n} of ${want.length}), take ${k} of ${tries}`);
      try {
        const f = await speakLine(v, tagsOk(v) ? text : plainLine(text), epFile(e, `lines/raw/${lid}-take${k}`), signal);
        const h = await hear(f, signal);
        takes.push({ score: similar(text, h.text), file: f, heard: h.text });
      } catch (ex) { if (signal.aborted) throw ex; err = (ex as Error).message; }
    }
    if (!takes.length) { put({ ...row, error: err || 'no take came back', engine: v.engine }); continue; }
    const best = takes.sort((a, b) => b.score - a.score)[0], rel = `lines/${lid}.wav`;
    await ffmpeg(['-i', best.file, '-af', FINISH, '-ar', '48000', '-ac', '1', ensureDir(epFile(e, rel))], { signal });
    const sec = (await probe(epFile(e, rel))).seconds;
    put({ ...row, file: rel, seconds: Math.round(sec * 100) / 100, score: best.score, heard: best.heard.slice(0, 300), takes: takes.map((t) => t.score), engine: `${v.engine}${v.model ? ` ${v.model}` : ''}` });
    log(id, 'cast', 'info', `${name}, ${lid}: ${Math.round(best.score * 100)}% heard as written (${takes.length} takes, ${sec.toFixed(1)} s)`);
  }
}

/**
 * The shots timed by the recorded lines: each speaking shot as long as its line and a 0.25 s gap, a silent shot keeps
 * its planned length, every cut on the theme's beat grid (editStyle.beatSeconds). Run after the lines are recorded, so
 * the render's prompt, its dialogue track and the cut agree.
 */
export function retime(e: Episode, sr: Series = series()): { part: number; seconds: number }[] {
  const beat = Number(sr.editStyle?.beatSeconds) || 0, out: { part: number; seconds: number }[] = [];
  const snap = (t: number) => (beat > 0 ? Math.ceil(t / beat - 1e-6) * beat : t);
  e.script!.parts.forEach((p, i) => {
    let t = 0;
    for (const x of p.shots) {
      const l = x.line && x.speaker ? e.lines?.find((q) => q.id === lineId(i + 1, x.n, String(x.speaker).toLowerCase())) : undefined;
      const len = l?.seconds ? l.seconds + 0.25 : x.end - x.start;
      x.start = Math.round(t * 1000) / 1000;
      t = snap(t + Math.max(0.5, len));
      x.end = Math.round(t * 1000) / 1000;
    }
    out.push({ part: i + 1, seconds: t });
  });
  return out;
}

/** A part's dialogue track: its recorded lines laid at their shots' starts (the render's audio reference, and the cut's voices). */
export async function partTrack(e: Episode, part: number, signal?: AbortSignal): Promise<{ file: string; seconds: number }> {
  const p = e.script!.parts[part - 1], seconds = p.shots[p.shots.length - 1].end, rel = `lines/part${part}.wav`;
  const lines = p.shots.map((x) => ({ x, l: x.line && x.speaker ? e.lines?.find((q) => q.id === lineId(part, x.n, String(x.speaker).toLowerCase())) : undefined })).filter((q) => q.l?.file);
  if (!lines.length) throw new ReelError(`Part ${part} has no recorded lines.`);
  const args = ['-f', 'lavfi', '-t', seconds.toFixed(3), '-i', 'anullsrc=r=48000:cl=mono', ...lines.flatMap((q) => ['-i', epFile(e, q.l!.file!)])];
  const mix = `${lines.map((q, i) => `[${i + 1}:a]adelay=${Math.round(q.x.start * 1000)}:all=1[d${i}]`).join(';')};[0:a]${lines.map((_, i) => `[d${i}]`).join('')}amix=inputs=${lines.length + 1}:normalize=0:duration=first[out]`;
  await ffmpeg([...args, '-filter_complex', mix, '-map', '[out]', '-ar', '48000', '-ac', '1', ensureDir(epFile(e, rel))], { signal });
  return { file: rel, seconds };
}

/** Lines that aren't ready to be used: not recorded, refused by the guide, or heard poorly (under 75%: listen first). */
export const lineTrouble = (e: Episode) => (e.lines ?? []).filter((l) => !l.file || l.error || (l.score ?? 0) < 0.75);
