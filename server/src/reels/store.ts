// Episodes (one JSON document each) and the series they belong to. The series itself (its bible, cast, voices, music,
// sounds, past episodes) is the owner's own material: a private folder beside the database, never in the code.
import { AsyncLocalStorage } from 'node:async_hooks';
import fs from 'node:fs';
import path from 'node:path';
import { db, now } from '../db.js';
import { env } from '../env.js';
import { hub } from '../lib/hub.js';
import { newId } from '../lib/ids.js';
import { STAGES, type CoverStyle, type Episode, type ShowcaseRecord, type Slot, type StageId, type StageState } from './types.js';
import { partsConf, seriesStages } from './profile.js';

db.exec(`CREATE TABLE IF NOT EXISTS reel_episodes (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL, num INTEGER NOT NULL, data TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS reel_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT, episode_id TEXT NOT NULL REFERENCES reel_episodes(id) ON DELETE CASCADE, at INTEGER NOT NULL, stage TEXT, kind TEXT NOT NULL, text TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS reel_events_ep ON reel_events(episode_id, id);`);

export class ReelError extends Error {}

export const socialDir = () => process.env.HQ_SOCIAL_DIR || path.join(path.dirname(env.dbPath), 'social');
// ---------- which series ----------
// A series is one show for one set of accounts: its own cast, voices, rules, look, music, captions, posting times,
// history and accounts. Leo's 24-Hour Fix is the first and keeps the folders it always had (social/series,
// social/episodes, the posting profile); a new one lives in social/shows/<id>/series and social/shows/<id>/episodes.
// Every request, stage and posting run works inside one series; anything without one is Leo's.
export const DEFAULT_SERIES = 'leo';
const seriesCtx = new AsyncLocalStorage<string>();
export const currentSeries = (): string => seriesCtx.getStore() ?? DEFAULT_SERIES;
export const inSeries = <T>(id: string, fn: () => T): T => seriesCtx.run(id || DEFAULT_SERIES, fn);
export const seriesOf = (ep: { series?: string }): string => ep.series || DEFAULT_SERIES;
export const showDir = (id: string) => path.join(socialDir(), 'shows', id);
export const seriesDirOf = (id: string) => (id === DEFAULT_SERIES ? path.join(socialDir(), 'series') : path.join(showDir(id), 'series'));
export const seriesDir = () => seriesDirOf(currentSeries());
export const epDir = (num: number, sid = currentSeries()) => path.join(sid === DEFAULT_SERIES ? socialDir() : showDir(sid), 'episodes', `ep${String(num).padStart(2, '0')}`);
/** A file inside an episode's folder, as the app knows it ("renders/part1-v1.mp4"). */
export const epFile = (ep: Episode, rel: string) => path.join(epDir(ep.num, seriesOf(ep)), rel);
export function ensureDir(f: string) { fs.mkdirSync(path.dirname(f), { recursive: true }); return f; }

const readJson = <T>(f: string, fallback: T): T => { try { return JSON.parse(fs.readFileSync(f, 'utf8')) as T; } catch { return fallback; } };
export const seriesText = (f: string) => { try { return fs.readFileSync(path.join(seriesDir(), f), 'utf8'); } catch { return ''; } };

export interface SeriesCast { key: string; name: string; image: string; imageAsset: string; voice: string; voiceAsset: string; voiceSeconds: number; lock: string; castLine: string; about: string; voiceId?: string; voiceName?: string; stability?: number; similarity?: number;
  /** Which engine speaks for them (none = ElevenLabs multilingual v2, as Leo's cast). */ voiceEngine?: 'elevenlabs' | 'sarvam' | ''; voiceModel?: string;
  /** ElevenLabs speed; Sarvam pace. */ speed?: number; pace?: number;
  /** [emotion tags] allowed in their lines (eleven_v3 only). */ tags?: boolean; languageCode?: string;
  /** Other outfit and expression sheets. */ sheets?: string[];
  /** Heard, never drawn (a voice on a phone). */ voiceOnly?: boolean;
  /** Never in a family episode. */ workOnly?: boolean }
export interface SeriesVoice { id: string; name: string; note: string }
export interface PastEpisode { num: number; title: string; trade: string; aiEmployee: string; lines: string[]; slot: string | null; usd: number | null; status: string; cast: string[]; hook: string[]; cover?: string; links?: Record<string, string>; youtubeAt?: string | null; youtubeTitle?: string; keyword?: string; platforms?: string[]; page?: string; pagePreview?: string;
  /** A showcase series' episode: its plugin, the featured channel, the Mahesh reel and the vertical Facebook cover. */
  plugin?: string; command?: string; featuredChannel?: string; reference?: string; seconds?: number; coverFacebook?: string }
export interface Series {
  name: string; handle: string; style: string; audio: string; sheetStyle: string; theme: string; refVideoAsset: string; refVideoNote: string;
  closing: string; courseLine: string; courseLineFacebook: string; hashtags: string; commentBase: string; commentBaseFacebook: string; youtubeLink: string;
  slots: { id: string; time: string; us: string }[]; cast: SeriesCast[]; voices: SeriesVoice[]; history: PastEpisode[]; assetsExpire: string; hookTypes: string[]; styleRefAsset: string; updatedAt: string; youtubePlaylist?: string; youtubeHandle?: string;
  /** Showcase covers: the gallery styles earlier episodes used (Ep 1 to 5 were made by hand), so each episode picks new ones. */
  thumbnailStyles?: CoverStyle[];
  /** Local copies (in the series folder) of the style picture and the reference video, so they can be uploaded again to a new TopView workspace. */
  styleRefFile?: string; refVideoFile?: string;
  /** Where this series' episodes go by default (Leo: no Facebook Page from 3 Dec 2026). */
  platforms?: string[];
  /** Landing pages of episodes made in HeyZubi, by episode number: the page and a small picture of it (series/pages/…). */
  pages?: Record<string, { url: string; preview?: string }>;
  // ---- set by a series that isn't made like Leo's (README of its pack); a missing field means Leo's way ----
  /** "hinglish": scripts in Roman Hinglish with each spoken line also in Devanagari (tts). None: English. */
  language?: string; languageNote?: string;
  /** The checker of spoken lines (Leo: small.en, English). */
  whisper?: { model: string; language: string };
  /** The series' pronunciation guide (a file in its folder): every spoken line passes it before a voice is paid for. */
  pronunciation?: string;
  /** How many parts and how long (Leo: 2 of 30 s); gateEach: each part is approved before the next is rendered. */
  parts?: { count: number; seconds: [number, number]; gateEach?: boolean };
  /** The stages this series runs, in order. */
  stages?: string[];
  render?: { provider: 'topview' | 'kie' | 'higgsfield'; model?: string; mode?: string; resolution?: string; ratio?: string; imageRefs?: string[]; audioRefs?: string; returnLastFrame?: boolean; creditsPerSecond?: number; useRenderAudio?: boolean };
  keyframes?: { provider: 'kie'; model: string; resolution?: string; ratio?: string; creditsEach?: number };
  lipsync?: { provider: 'kie'; model: string; mode?: 'lite' | 'basic'; multiFaceMode?: 'lite' | 'basic'; sceneDetect?: boolean };
  /** The edit template ("bohratoons") and its numbers. */
  edit?: string; editStyle?: Record<string, any>;
  /** Where an episode goes by its kind: work or family. */
  platformRule?: Record<string, string[]>;
  /** WhatsApp times around the slot, in minutes. */
  whatsapp?: { statusOffsetMin?: number; chatsOffsetMin?: number; liveCheckOffsetMin?: number };
  // ---- a showcase series (kind "showcase", its pack's README); none of these is read for any other ----
  /** "showcase": an episode is a featured channel, a Claude plugin, its test video and a long explainer (showcase.ts). */
  kind?: string;
  /** Which stages need the owner's PC and which run on the box (showcase.ts decides where none is said). */
  runsOn?: { pc?: string[]; box?: string[] };
  /** The narrator's voice (ElevenLabs). */
  voice?: { engine?: string; id: string; name?: string; model?: string; stability?: number; similarity?: number; style?: number; speakerBoost?: boolean; speed?: number; charsPerMinute?: number };
  video?: Record<string, any>; offer?: { price?: string; priceLine?: string; [k: string]: any }; site?: string; pixel?: string;
  facebookPage?: { id: string; name?: string }; youtubeChannel?: string;
  youtube?: { categoryId?: string; defaultLanguage?: string; defaultAudioLanguage?: string; madeForKids?: boolean; tags?: [number, number]; titleMax?: number;
    /** Upload unlisted, pin the comment in the Studio pass, then schedule there (the pin-before-public test, 7 Dec 2026). */ pinBeforePublic?: boolean;
    /** The business e-mail the description footer ends with, and the series playlist's title. */ footerEmail?: string; playlistTitle?: string };
  /** Minutes after publishing for the pinned comment; hours after for the performance check. */
  commentOffsetMin?: number; perfCheckHours?: number;
  /** The series' own bible files for the writer (Leo's: foundation, characters, rules, breakouts). */
  docs?: string[];
}
export function series(): Series {
  const s = readJson<Series | null>(path.join(seriesDir(), 'series.json'), null);
  if (!s) throw new ReelError('The series isn’t set up on the server yet (series.json is missing).');
  return s;
}
/** How the series tells its stories: who plays what, the beats, the lines every episode has. Private, like the rest of it. */
export interface Formula {
  roles: { hero: string; closer: string }; names: { hero: string; closer: string };
  storyEach: string; beats: string; voiceNote: string; castShape: string; clockShape: string; locks: string;
  fixedLines: string[]; mustSay: { label: string; text: string }; closing: { label: string; lines: string[][] }; closerLabel: string;
  hear: [string, string][]; packPrefix: string; turn: string; whatsappEnd: string; captionEnd: string; youtube: string[];
  /** The stages that stop for the owner; none = Leo's (each stage decides). */
  gates?: string[]; gateNotes?: Record<string, string>;
  formats?: Record<string, { name: string; seconds: [number, number]; parts: number; closer: boolean; cta: boolean; platforms: string; beats: string }>;
  storyOptions?: number; counterShape?: string; platformRule?: Record<string, string[]>;
}
export function formula(): Formula {
  const f = readJson<Formula | null>(path.join(seriesDir(), 'formula.json'), null);
  if (!f) throw new ReelError('The series isn’t set up on the server yet (formula.json is missing).');
  return f;
}
export const seriesReady = () => ['series.json', 'formula.json'].every((f) => fs.existsSync(path.join(seriesDir(), f)));

// ---------- keys (typed in by the owner in the app; never sent back) ----------
const KEYS = () => path.join(socialDir(), 'keys.json');
export type KeyName = 'topview' | 'kie' | 'notion';
const KEY_ENV: Record<KeyName, string> = { topview: 'TOPVIEW_API_PLATFORM_KEY', kie: 'KIE_API_KEY', notion: 'NOTION_API_KEY' };
export const getKey = (k: KeyName): string => process.env[KEY_ENV[k]] || readJson<Record<string, string>>(KEYS(), {})[k] || '';
export function setKey(k: KeyName, v: string) {
  const all = readJson<Record<string, string>>(KEYS(), {});
  if (v) all[k] = v; else delete all[k];
  fs.mkdirSync(socialDir(), { recursive: true });
  fs.writeFileSync(KEYS(), JSON.stringify(all), { mode: 0o600 });
  fs.chmodSync(KEYS(), 0o600);
}

// ---------- episodes ----------
const blankStages = () => Object.fromEntries(STAGES.map((s, i) => [s, { status: i === 0 ? 'ready' : 'idle' } as StageState])) as Record<StageId, StageState>;
/** A stage an older episode never had (keyframes, lipsync) reads as idle: its own list doesn't run it. */
function fillStages(ep: Episode): Episode { for (const s of STAGES) if (!ep.stages[s]) ep.stages[s] = { status: 'idle' }; return ep; }

export function newEpisode(userId: string, o: { num: number; brief: string; hookStyle: string; capUsd: number; showcase?: ShowcaseRecord; stageList?: StageId[] }): Episode {
  // A series made its own way says how in its files (profile.ts); Leo's episodes are made exactly as they always were.
  const sr = seriesReady() ? series() : null, list = sr ? seriesStages(sr) : undefined, n = sr ? partsConf(sr).count : 2;
  const ep: Episode = {
    id: newId('reel'), series: currentSeries(), ...(list ? { stageList: list } : {}), num: o.num, title: `Episode ${o.num}`, createdAt: now(), updatedAt: now(), capUsd: o.capUsd, auto: true,
    stages: blankStages(), ledger: [],
    story: { brief: o.brief, hookStyle: o.hookStyle, options: [], picked: null }, script: null, checks: [], cast: [], screens: [], storyboard: null,
    render: { parts: Array.from({ length: n }, () => ({ versions: [], picked: null })), provider: sr?.render?.provider ?? 'topview' }, review: Array.from({ length: n }, () => null),
    edit: { options: { musicDb: -11, trimStart: 0, trimEnd: 0, dropShots: [], screens: {}, captionFixes: [] }, final: null, version: 0, checks: [] },
    cover: { candidates: [], picked: null }, pack: null, schedule: { method: null, results: {} },
  };
  // a showcase episode: its own stages and record; the cartoon fields stay empty
  if (o.showcase && o.stageList?.length) {
    Object.assign(ep, { format: 'showcase', showcase: o.showcase, stageList: o.stageList, title: `Episode ${o.num}` });
    for (const s of STAGES) ep.stages[s] = { status: s === o.stageList[0] ? 'ready' : 'idle' };
  }
  db.prepare('INSERT INTO reel_episodes(id,user_id,num,data,created_at,updated_at) VALUES (?,?,?,?,?,?)').run(ep.id, userId, ep.num, JSON.stringify(ep), now(), now());
  fs.mkdirSync(epDir(ep.num, seriesOf(ep)), { recursive: true });
  return ep;
}

const parse = (r: any): Episode => fillStages(JSON.parse(r.data));
export const ownerOf = (id: string): string | null => (db.prepare('SELECT user_id FROM reel_episodes WHERE id=?').get(id) as any)?.user_id ?? null;
export function getEpisode(id: string): Episode | null {
  const r = db.prepare('SELECT data FROM reel_episodes WHERE id=?').get(id);
  return r ? parse(r) : null;
}
/** This person's episodes of the series being worked in. */
export const listEpisodes = (userId: string): Episode[] => (db.prepare('SELECT data FROM reel_episodes WHERE user_id=? ORDER BY num DESC, created_at DESC').all(userId) as any[]).map(parse).filter((e) => seriesOf(e) === currentSeries());
/** Every episode of every series (for the jobs that look after all of them). */
export const allEpisodes = (): Episode[] => (db.prepare('SELECT data FROM reel_episodes').all() as any[]).map(parse);
/** Every episode of the series being worked in. */
export const seriesEpisodes = (): Episode[] => allEpisodes().filter((e) => seriesOf(e) === currentSeries());

/** Change an episode: always read fresh, changed and written in one step, so a running stage and a click never undo each other. */
export function patch(id: string, fn: (ep: Episode) => void): Episode {
  const run = db.transaction(() => {
    const ep = getEpisode(id);
    if (!ep) throw new ReelError('That episode is gone.');
    fn(ep);
    ep.updatedAt = now();
    db.prepare('UPDATE reel_episodes SET num=?, data=?, updated_at=? WHERE id=?').run(ep.num, JSON.stringify(ep), ep.updatedAt, id);
    return ep;
  });
  const ep = run.immediate();
  const u = ownerOf(id);
  if (u) hub.emit(u, { type: 'social', episodeId: id });
  return ep;
}
export function deleteEpisode(id: string) { db.prepare('DELETE FROM reel_episodes WHERE id=?').run(id); }

export function log(id: string, stage: StageId | null, kind: 'info' | 'run' | 'approve' | 'spend' | 'error' | 'change', text: string) {
  db.prepare('INSERT INTO reel_events(episode_id,at,stage,kind,text) VALUES (?,?,?,?,?)').run(id, now(), stage, kind, text.slice(0, 1200));
}
export const events = (id: string) => db.prepare('SELECT id, at, stage, kind, text FROM reel_events WHERE episode_id=? ORDER BY id DESC LIMIT 200').all(id) as { id: number; at: number; stage: string | null; kind: string; text: string }[];

export const spent = (ep: Episode) => ep.ledger.filter((l) => l.state !== 'failed').reduce((a, l) => a + (l.usd || l.estimate || 0), 0);

/** The next number: after everything made here and everything in the series' history. */
export function nextNum(userId: string): number {
  const hist = seriesReady() ? series().history.map((h) => h.num) : [];
  return Math.max(0, ...hist, ...listEpisodes(userId).map((e) => e.num)) + 1;
}

// ---------- posting slots (IST) ----------
const IST = 5.5 * 3600_000;
const pad = (n: number) => String(n).padStart(2, '0');
/** "2026-11-28T22:30" in IST as a moment. */
export const istToMs = (at: string) => Date.parse(`${at}:00Z`) - IST;
export function slotLabel(at: string): { label: string; us: string } {
  const ms = istToMs(at);
  const f = (tz: string) => new Intl.DateTimeFormat('en-GB', { timeZone: tz, weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false }).format(ms);
  return { label: `${f('Asia/Kolkata')} IST`, us: `${new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }).format(ms)} New York` };
}
/** The coming slots, with what's in them: slots fill in order, earliest empty first. */
export function slots(userId: string, days = 10, exceptId?: string): Slot[] {
  const taken = new Map<string, string>();
  if (seriesReady()) for (const h of series().history) if (h.slot) taken.set(h.slot, `Ep ${h.num}`);
  for (const e of listEpisodes(userId)) { const at = e.pack?.slot ?? e.wantSlot; if (e.id !== exceptId && at && !e.archived) taken.set(at, `Ep ${e.num}`); }
  for (const [at, why] of Object.entries(readJson<Record<string, string>>(path.join(socialDir(), 'blocked-slots.json'), {}))) taken.set(at, why);
  const out: Slot[] = [];
  const today = new Date(Date.now() + IST);
  for (let d = 0; d < days; d++) {
    const day = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate() + d));
    for (const s of seriesReady() ? series().slots : []) {
      const at = `${day.getUTCFullYear()}-${pad(day.getUTCMonth() + 1)}-${pad(day.getUTCDate())}T${s.time}`;
      if (istToMs(at) < Date.now() + 30 * 60_000) continue;
      out.push({ at, ...slotLabel(at), ...(taken.has(at) ? { taken: taken.get(at) } : {}) });
    }
  }
  return out;
}
export function blockSlot(at: string, why: string | null) {
  const f = path.join(socialDir(), 'blocked-slots.json');
  const all = readJson<Record<string, string>>(f, {});
  if (why) all[at] = why.slice(0, 60); else delete all[at];
  fs.mkdirSync(socialDir(), { recursive: true });
  fs.writeFileSync(f, JSON.stringify(all));
}

// ---------- the series list and setting one up ----------
export interface Show { id: string; name: string; handle: string; createdAt: number; archived?: boolean; from?: string; language?: string; niche?: string }
const SHOWS = () => path.join(socialDir(), 'shows.json');
const savedShows = (): Show[] => readJson<{ list: Show[] }>(SHOWS(), { list: [] }).list.filter((s) => s && s.id && s.id !== DEFAULT_SERIES);
/**
 * What the Series dropdown calls a series, where that isn't the series' own name: Leo's is "murtazabuildsai |
 * reelsfactory-heyzubi" (Murtaza, 6 Dec 2026), while its series.json keeps "Leo's 24-Hour Fix" for the prompts and captions.
 */
const labels = (): Record<string, string> => readJson<{ labels?: Record<string, string> }>(SHOWS(), {}).labels ?? {};
function writeShows(list: Show[], lab = labels()) { ensureDir(SHOWS()); fs.writeFileSync(SHOWS(), JSON.stringify({ list, ...(Object.keys(lab).length ? { labels: lab } : {}) }, null, 2)); }
/** Leo's series first (its name and handle from its own series.json), then the ones added in the app. */
export function shows(): Show[] {
  const s = readJson<Partial<Series> | null>(path.join(seriesDirOf(DEFAULT_SERIES), 'series.json'), null);
  return [{ id: DEFAULT_SERIES, name: labels()[DEFAULT_SERIES] || s?.name || 'Leo’s 24-Hour Fix', handle: s?.handle || '', createdAt: 0 }, ...savedShows()];
}
export const showExists = (id: string) => shows().some((s) => s.id === id);
/** Folders a series can be brought in from: social/import/<folder>, in the same shape as a series folder. */
export const importDir = () => path.join(socialDir(), 'import');
export const importable = (): string[] => { try { return fs.readdirSync(importDir(), { withFileTypes: true }).filter((d) => d.isDirectory() && !d.name.startsWith('.')).map((d) => d.name); } catch { return []; } };
/** What isn't copied into a new series: the accounts, the landing pages, the YouTube comments, old covers and backups. */
const COPY_SKIP = /^(posting\.json|pages|youtube-comments\.json|covers|.*\.bak.*)$/;
const slug = (t: string) => t.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 32) || 'series';
const cleanHandle = (h: string) => { const v = String(h ?? '').trim().replace(/^@+/, ''); if (v && !/^[A-Za-z0-9._]{1,30}$/.test(v)) throw new ReelError('A handle is letters, numbers, dots and underscores, like @mybrand.'); return v ? `@${v}` : ''; };
export function createShow(o: { name: string; handle?: string; how: 'copy' | 'blank' | 'import'; from?: string; folder?: string; language?: string; niche?: string }): Show {
  const name = String(o.name ?? '').trim().slice(0, 80);
  if (name.length < 2) throw new ReelError('Give the series a name.');
  const handle = cleanHandle(o.handle ?? '');
  let id = slug(name);
  if (id === DEFAULT_SERIES || showExists(id) || fs.existsSync(showDir(id))) { let n = 2; while (showExists(`${id}-${n}`) || fs.existsSync(showDir(`${id}-${n}`))) n++; id = `${id}-${n}`; }
  const dir = seriesDirOf(id);
  let from = 'blank';
  if (o.how === 'copy') {
    const src = String(o.from ?? DEFAULT_SERIES);
    if (!showExists(src)) throw new ReelError('There is no such series to copy.');
    const sdir = seriesDirOf(src);
    if (!fs.existsSync(path.join(sdir, 'series.json'))) throw new ReelError('That series has nothing to copy yet.');
    fs.cpSync(sdir, dir, { recursive: true, filter: (p) => { const top = path.relative(sdir, p).split(path.sep)[0]; return !top || !COPY_SKIP.test(top); } });
    const f = path.join(dir, 'series.json'), s = JSON.parse(fs.readFileSync(f, 'utf8'));
    Object.assign(s, { name, handle, history: [], pages: {}, youtubePlaylist: '', updatedAt: new Date().toISOString() });
    fs.writeFileSync(f, JSON.stringify(s, null, 2));
    from = `copy:${src}`;
  } else if (o.how === 'import') {
    const folder = String(o.folder ?? '');
    if (!importable().includes(folder)) throw new ReelError(`Put the folder in ${importDir()} on the box first.`);
    fs.cpSync(path.join(importDir(), folder), dir, { recursive: true, filter: (p) => !/(^|[\\/])posting\.json$/.test(p) });
    from = `import:${folder}`;
  } else fs.mkdirSync(dir, { recursive: true });
  fs.mkdirSync(path.join(showDir(id), 'episodes'), { recursive: true });
  const show: Show = { id, name, handle, createdAt: now(), from, ...(o.language ? { language: String(o.language).slice(0, 40) } : {}), ...(o.niche ? { niche: String(o.niche).slice(0, 120) } : {}) };
  writeShows([...savedShows(), show]);
  return show;
}
/** Leo's series is changed in its own files, never here: only the name its dropdown shows can be set (shows.json labels). */
export function updateShow(id: string, p: { name?: string; handle?: string; archived?: boolean }): Show {
  if (id === DEFAULT_SERIES) {
    if (p.handle !== undefined || p.archived !== undefined || p.name === undefined) throw new ReelError('Leo’s series is kept as it is; only the name shown in the Series list can change.');
    const n = String(p.name).replace(/\s+/g, ' ').trim().slice(0, 80);
    if (n.length < 2) throw new ReelError('Give the series a name.');
    writeShows(savedShows(), { ...labels(), [DEFAULT_SERIES]: n });
    return shows()[0];
  }
  const list = savedShows(), s = list.find((x) => x.id === id);
  if (!s) throw new ReelError('There is no such series.');
  if (p.name !== undefined) { const n = String(p.name).trim().slice(0, 80); if (n.length < 2) throw new ReelError('Give the series a name.'); s.name = n; }
  if (p.handle !== undefined) s.handle = cleanHandle(p.handle);
  if (p.archived !== undefined) s.archived = !!p.archived;
  writeShows(list);
  // The series' own file says the same, so captions and pages use it.
  const f = path.join(seriesDirOf(id), 'series.json');
  if (fs.existsSync(f)) { const j = JSON.parse(fs.readFileSync(f, 'utf8')); j.name = s.name; j.handle = s.handle; fs.writeFileSync(f, JSON.stringify(j, null, 2)); }
  return s;
}
/** What a series still needs before an episode can be made, and what it needs before it can post. */
export function setupOf(id: string): { key: string; label: string; done: boolean; optional?: boolean; note: string }[] {
  const dir = seriesDirOf(id), has = (f: string) => fs.existsSync(path.join(dir, f));
  const s = readJson<Partial<Series> | null>(path.join(dir, 'series.json'), null);
  const acc = readJson<Record<string, any>>(path.join(dir, 'posting.json'), {});
  // a showcase series has no cast, look or theme music: its own list (CODE-SPEC item 8)
  if (s?.kind === 'showcase') {
    const f = readJson<Record<string, any> | null>(path.join(dir, 'formula.json'), null), v = s.voice;
    return [
      { key: 'show', label: 'Show details', done: !!(s.name && s.handle && s.stages?.length), note: 'series.json: the name, handle, stages and where each runs' },
      { key: 'rules', label: 'Formula', done: !!(f?.beats && Array.isArray(f?.gates)), note: 'formula.json: the episode beats, the title formula, the gates' },
      { key: 'docs', label: 'Playbook', done: has('workflow.md') && has('rules.md'), note: 'workflow.md and rules.md: what the PC worker follows' },
      { key: 'voice', label: 'Voice', done: !!(v?.id && v?.model) && has(s.pronunciation || 'pronunciation.md'), note: v?.id ? `${v.name || v.id} (${v.model}), with ${s.pronunciation || 'pronunciation.md'}` : 'The narrator’s ElevenLabs voice and the pronunciation guide' },
      { key: 'offer', label: 'Offer and page', done: !!(s.offer?.priceLine && s.site), note: s.offer?.priceLine ? `${s.offer.price ?? ''} on ${s.site ?? ''}; pages from the PC’s generators` : 'The price line, the site and the page generator' },
      { key: 'slots', label: 'Posting times', done: !!s.slots?.length, note: s.slots?.length ? s.slots.map((x) => x.time).join(', ') + ' IST' : 'When episodes go out' },
      { key: 'accounts', label: 'Accounts', done: !!(s.facebookPage?.id && s.youtubeChannel), note: 'The Facebook Page and the YouTube channel (series.json); posted through Zubi’s Composio' },
      { key: 'pc', label: 'PC worker', done: pcSeen(id), optional: true, note: pcSeen(id) ? 'showcase_bridge.py checked in within the last day' : 'showcase_bridge.py on the PC: it does the plugin, the test run, the build, the render, the covers and the page' },
    ];
  }
  return [
    { key: 'show', label: 'Show details', done: !!s, note: 'series.json: the name, handle, look and caption lines' },
    { key: 'rules', label: 'Story rules', done: has('formula.json'), note: 'formula.json: who plays what, the beats, the fixed lines' },
    { key: 'cast', label: 'Cast and voices', done: !!s?.cast?.length, note: s?.cast?.length ? `${s.cast.length} characters` : 'Characters with a picture and a voice' },
    { key: 'look', label: 'Look', done: !!(s?.sheetStyle && s?.styleRefAsset), note: 'The drawing style and its reference picture' },
    { key: 'music', label: 'Theme music', done: !!(s?.theme && has(s.theme)), note: 'The series’ own theme under every episode' },
    { key: 'slots', label: 'Posting times', done: !!s?.slots?.length, note: s?.slots?.length ? s.slots.map((x) => x.time).join(', ') + ' IST' : 'When episodes go out' },
    { key: 'accounts', label: 'Accounts', done: !!(acc.instagram?.handle || acc.facebook?.page || acc.youtube?.channelId), optional: true, note: 'Instagram, Facebook Page and YouTube: add them when the series launches' },
  ];
}

/** When the PC worker (showcase_bridge.py) last looked for this series' jobs: it writes jobs/.pc-seen each time. */
export function pcSeen(id: string, withinMs = 24 * 3600_000): boolean {
  try { return Date.now() - fs.statSync(path.join(showDir(id), 'jobs', '.pc-seen')).mtimeMs < withinMs; } catch { return false; }
}
/** A series started blank, filled later from another series or an import folder: only files it doesn't have are added. */
export function fillShow(id: string, o: { how: 'copy' | 'import'; from?: string; folder?: string }): void {
  if (id === DEFAULT_SERIES) throw new ReelError('Leo’s series is kept as it is.');
  if (!savedShows().some((x) => x.id === id)) throw new ReelError('There is no such series.');
  const dir = seriesDirOf(id);
  let src = '';
  if (o.how === 'copy') { const f = String(o.from ?? DEFAULT_SERIES); if (f === id || !showExists(f)) throw new ReelError('Pick another series to copy from.'); src = seriesDirOf(f); }
  else { const folder = String(o.folder ?? ''); if (!importable().includes(folder)) throw new ReelError(`Put the folder in ${importDir()} on the box first.`); src = path.join(importDir(), folder); }
  if (!fs.existsSync(src)) throw new ReelError('That has nothing to copy yet.');
  fs.mkdirSync(dir, { recursive: true });
  fs.cpSync(src, dir, { recursive: true, force: false, errorOnExist: false, filter: (p) => { const top = path.relative(src, p).split(path.sep)[0]; return !top || !COPY_SKIP.test(top); } });
  const f = path.join(dir, 'series.json'), s = savedShows().find((x) => x.id === id)!;
  if (fs.existsSync(f)) { const j = JSON.parse(fs.readFileSync(f, 'utf8')); if (o.how === 'copy') Object.assign(j, { history: [], pages: {}, youtubePlaylist: '' }); j.name = s.name; j.handle = s.handle; fs.writeFileSync(f, JSON.stringify(j, null, 2)); }
}
