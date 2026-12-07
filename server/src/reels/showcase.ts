// A showcase series (series.json kind "showcase", murtazabuildsaidesi): each episode features a trending faceless
// channel, builds a Claude plugin that makes that format, shows its test video, and ships a 7 to 8 minute Hindi
// explainer, the plugin's page, the Facebook + YouTube posts and the records. The steps and the gates are the series'
// own playbook (its workflow.md and rules.md); this file runs them inside Reels Factory's stage machinery (stages.ts):
//
// - The writer steps (plan, script, captions) run on the box with the series' own files.
// - The voice runs on the box or the PC, as series.json "runsOn" says.
// - Everything that needs the owner's PC (the reference reel, the channel numbers, the plugin, the test run, the build,
//   the render, the covers, the page, the records) is a job: the box writes shows/<id>/jobs/epNN-<stage>.json,
//   showcase_bridge.py on the PC takes it, runs it with Claude Code and pushes the files and a result back.
// - The schedule goes through the Facebook Graph and the YouTube Data API (Zubi's Composio), only after the owner
//   approved the time; the pinned comment and the 24 h check are follow-up jobs for the PC.
//
// Every gate in formula.json "gates" stops for the owner. A job never publishes, schedules or spends above the caps
// the owner set; the page is published and the posts are scheduled only after their own approval.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { now } from '../db.js';
import { zubiComposio } from '../panels.js';
import { py, probe } from './media.js';
import { speakLine, type VoiceSpec } from './providers.js';
import { cascade, finish, isRunning, start } from './stages.js';
import { allEpisodes, ensureDir, epDir, epFile, formula, getEpisode, inSeries, istToMs, log, ownerOf, patch, ReelError, series, seriesDir, seriesOf, seriesText, showDir, slotLabel, slots, type Series } from './store.js';
import { isShowcase, SHOWCASE_STAGES, type Check, type CoverStyle, type PerfRead, type Episode, type PcJob, type ShowcaseLine, type ShowcaseRecord, type ShowcaseTask, type StageId } from './types.js';
import { askJson, autocomplete, wakeApps } from './writer.js';

export const isShowcaseSeries = (sr: Partial<Series> | null | undefined) => sr?.kind === 'showcase';
/** The stages a new showcase episode runs: the series' list (never reordered), else all of them. */
export function showcaseStages(sr: Series = series()): StageId[] {
  const want = new Set((sr.stages ?? []).map(String));
  const l = SHOWCASE_STAGES.filter((s) => want.has(s));
  return l.length && l[0] === 'reference' && l.includes('schedule') ? l : [...SHOWCASE_STAGES];
}
/** Stages the box can do itself; the rest are the PC's. series.json runsOn.pc moves any of them to the PC. */
const BOX_STAGES: StageId[] = ['plan', 'script', 'captions', 'voice', 'schedule', 'followup'];
export function runsOn(stage: StageId, sr: Series = series()): 'box' | 'pc' {
  if (sr.runsOn?.pc?.includes(stage)) return 'pc';
  if (!BOX_STAGES.includes(stage)) return 'pc';
  return !sr.runsOn?.box || sr.runsOn.box.includes(stage) || stage === 'schedule' || stage === 'followup' ? 'box' : 'pc';
}

export function newShowcase(o: { reference: string }): ShowcaseRecord {
  const url = String(o.reference ?? '').trim(), youPick = !url || /^you pick$/i.test(url);
  if (!youPick && !/^https:\/\/(www\.|m\.)?(facebook\.com|fb\.watch|instagram\.com|youtube\.com|youtu\.be)\/\S+$/i.test(url)) throw new ReelError('Paste the Mahesh reel’s link (facebook.com/reel/…), or write “you pick”.');
  return { reference: { url: youPick ? '' : url, youPick }, candidates: [], tasks: [], decisions: {}, notes: {}, caps: { kieCredits: 0, elevenChars: 0 }, spend: { kieCredits: 0, elevenChars: 0 }, files: {}, reports: {}, checks: {}, jobs: {} };
}
const rec = (e: Episode): ShowcaseRecord => { if (!e.showcase) throw new ReelError('That isn’t a showcase episode.'); return e.showcase; };
const two = (n: number) => String(n).padStart(2, '0');
const say = (id: string, stage: StageId, t: string) => patch(id, (e) => { e.stages[stage].progress = t; });
const sleep = (ms: number, signal?: AbortSignal) => new Promise<void>((ok, no) => { const t = setTimeout(ok, ms); signal?.addEventListener('abort', () => { clearTimeout(t); no(new ReelError('Stopped by you.')); }, { once: true }); });
const readJson = <T>(f: string): T | null => { try { return JSON.parse(fs.readFileSync(f, 'utf8')) as T; } catch { return null; } };
const writeAtomic = (f: string, data: unknown) => { ensureDir(f); fs.writeFileSync(`${f}.tmp`, JSON.stringify(data, null, 2)); fs.renameSync(`${f}.tmp`, f); };
/** A file of the episode as text, '' when it isn't there (or is too big to hand to the writer). */
const epText = (e: Episode, rel: string | undefined, max = 60_000) => { if (!rel || path.isAbsolute(rel) || rel.split(/[\\/]/).includes('..')) return ''; try { const f = epFile(e, rel); return fs.statSync(f).size > max * 4 ? '' : fs.readFileSync(f, 'utf8').slice(0, max); } catch { return ''; } };

/** Width and height of an episode's JPG or PNG (the header only), or null. */
function imageSize(e: Episode, rel: string | undefined): [number, number] | null {
  if (!rel || path.isAbsolute(rel) || rel.split(/[\\/]/).includes('..')) return null;
  try {
    const fd = fs.openSync(epFile(e, rel), 'r'), b = Buffer.alloc(256 * 1024), n = fs.readSync(fd, b, 0, b.length, 0); fs.closeSync(fd);
    if (b.readUInt32BE(0) === 0x89504e47) return [b.readUInt32BE(16), b.readUInt32BE(20)];
    for (let i = 2; i + 9 < n;) {
      if (b[i] !== 0xff) { i++; continue; }
      const m = b[i + 1];
      if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return [b.readUInt16BE(i + 7), b.readUInt16BE(i + 5)];
      i += 2 + b.readUInt16BE(i + 2);
    }
  } catch { /* missing or unreadable */ }
  return null;
}
const sizeOk = (e: Episode, rel: string | undefined, w: number, h: number) => { const z = imageSize(e, rel); return !!z && z[0] === w && z[1] === h; };
const fileKb = (e: Episode, rel: string) => { try { return fs.statSync(epFile(e, rel)).size / 1024; } catch { return Infinity; } };

// ---------- the PC jobs ----------
export const jobsDir = (sid: string) => path.join(showDir(sid), 'jobs');
const jobName = (num: number, stage: StageId, task?: string) => `ep${two(num)}-${stage}${task ? `-${task}` : ''}`;
const jobPath = (sid: string, name: string) => path.join(jobsDir(sid), `${name}.json`);
/** What the PC job of each stage makes, and which record fields its result may fill. */
const GUIDE: Partial<Record<StageId, { what: string; keys: string[] }>> = {
  reference: { what: 'Workflow step 0.1: download the Mahesh video (references come from his YouTube videos tab, https://www.youtube.com/@MaheshMakwanaOfficial/videos; when inputs.record.reference.youPick, pick from that tab: skip the ones earlier episodes used, series.json usedMaheshVideos, rank the rest by views over his median and our niche breakouts of step 4b, and name the top 3 in the report with the one you took), transcribe it (Whisper large-v3, Hindi), detect the scenes, make a contact sheet and write the blueprint (scene table: start, end, on screen, the line that drives it). Also name the case-study channel Mahesh explains (step 0.2).', keys: ['reference', 'caseStudy'] },
  channel: { what: 'Workflow step 0.3: 2 or 3 channels trending now in the case study’s niche, topic and format, with yt-dlp numbers on the day (views, subscribers, first upload, videos, views per day, top videos, top comments); SHORTLIST.md; one recommended. Keep the congruence rule (step 0.4). Do NOT write FORMAT.md yet: the owner picks first.', keys: ['candidates'] },
  plugin: { what: 'Workflow step 6, for the plan in inputs.record.plan (FORMAT.md of the featured channel first if it isn’t written: step 0.3 last bullet). Build the plugin, `claude plugin validate`, build the ZIP. Spend nothing.', keys: ['plugin', 'formatDoc'] },
  testrun: { what: 'Workflow step 7: the test video made with the plugin in an empty test-run folder, FACTS.md with two sources each, a second-agent fact check, every frame checked, REPORT.md. Spend only inside inputs.cap, and report the kie credits and ElevenLabs characters with the balance before and after.', keys: ['testrun'] },
  voice: { what: 'Workflow step 9: voice inputs.record.script.lines with the series voice (pronunciation.md first), Whisper-check the risky lines, write timeline.json. Characters only inside inputs.cap.elevenChars; report characters and the balance before and after.', keys: ['voice'] },
  build: { what: 'Workflow steps 10 and 11: the HyperFrames project from the voiced timeline (shell, BRIEF.md, parallel scene builders, real assets only, lint, snapshots), and the audio mix.', keys: [] },
  render: { what: 'Workflow step 12: render 1080p30, mux, a 720p preview, a contact sheet; check for blank screens and that on-screen numbers match the voice. Put the final, the preview and the contact sheet in the out folder.', keys: ['render'] },
  covers: { what: 'Workflow steps 13 and 14 (the method Murtaza approved on 7 Dec 2026 for Ep 1 to 5). 13) Three YouTube thumbnails (1280x720 JPG, under 2 MB), one for each of 3 DIFFERENT styles from the Content Suite gallery (https://app.aisystemssociety.io/content-suite, in Murtaza’s Chrome; the library images’ YouTube ids give the full-size reference from i.ytimg.com): never a reference in inputs.usedStyles, and not the same creator twice in this episode; rotate creators from the last episode. Keep each reference’s composition, typography, colours and hierarchy, and fill it with THIS episode’s real content only: frames of the final render (ffmpeg stills, placed as they are, tone-graded at most), real screens and thumbnails the video shows, the Claude tile, and Murtaza’s real Drive photo (head-and-shoulders rembg cutouts, graded only: thumbnails/kit/me). Nothing AI-generated or redrawn, no invented numbers: every number is one the video says or shows. Headlines at most 4 words, about 24 characters, no trailing full stop; each headline and the episode title (inputs.record.script.title) work as a pair that opens a curiosity gap: the thumbnail shows the striking number or picture, the title adds what it leaves open, and neither repeats the other’s words. His FULL face in every one: head top, both ears, chin and the whole beard inside the frame, never cut by the edge and never covered by text (shoulders may run off); use a head-and-shoulders cutout, never a tight one. Build them as HTML rendered by headless Chrome (the kit and Ep 1 to 5 examples: G:/My Drive/murtazabuildsaidesi/thumbnails/kit/README.md). Check every one against its reference and the footage, and make a compare sheet (each reference small above our thumbnail). The first variant is the proposed main one. 14) The vertical Facebook reel cover (1080x1920 JPG): the vertical version of the main thumbnail, same gallery style, same real frames and photo. His whole face inside the reel’s safe area (y 230 to 1500: Facebook’s top bar above, the caption and buttons below), nothing that matters outside it; fade the cutout’s shoulders into the background (bottom and sides, clear of the ears) so the bust doesn’t end in a hard edge. The kit’s build_fb.py has Ep 1 to 4’s. Spend nothing.', keys: ['covers'] },
  page: { what: 'Workflow steps 16 to 19 for phase "draft": the landing page and the hidden thank-you page as Systeme DRAFTS, the media uploaded, the PayPal link. Check with curl only (step 20). Phase "publish" (only after the owner pressed Publish both in HeyZubi): publish both drafts, check again with curl at 375 px. Never publish in the draft phase.', keys: ['page'] },
  file: { what: 'Workflow step 21: Drive folders (video, covers, ZIP, README), the Sheet row (26 columns), the Notion FB-epNN row. Also give the video and both covers temporary anyone-with-link access for the schedule and put their direct download links in record.records (videoUrl, coverYoutubeUrl, coverFacebookUrl). Post or schedule nothing.', keys: ['records'] },
};
/** The exact shape of each record field a PC result may fill: told to the PC in every job, and what HeyZubi reads. */
const SHAPES: Record<string, string> = {
  reference: '{"url": "<the reel>", "transcript": "pc/reference/<file>", "blueprint": "pc/reference/<file>", "contactSheet": "pc/reference/<file>"}',
  caseStudy: '"<channel name: niche, format, the numbers Mahesh shows>" (text)',
  candidates: '[{"name": "", "handle": "@", "url": "", "firstUpload": "YYYY-MM-DD", "videos": 0, "views": 0, "subscribers": 0, "viewsPerDay": 0, "top": [{"title": "", "views": 0}], "format": "", "why": "", "recommended": false, "numbersAsOf": "YYYY-MM-DD"}] (numbers as numbers)',
  plugin: '{"name": "<Name> Studio", "command": "/<slug>:make", "folder": "D:/projects/<slug>-plugin", "zip": "pc/plugin/<slug>.zip", "validated": true}',
  formatDoc: '"pc/plugin/FORMAT.md"',
  testrun: '{"video": "pc/testrun/final.mp4", "preview": "pc/testrun/<720p>.mp4", "report": "pc/testrun/REPORT.md", "credits": {"kie": 0, "elevenChars": 0}}',
  voice: '{"chars": 0, "timeline": "pc/voice/timeline.json", "files": ["pc/voice/<file>"]}',
  render: '{"final": "pc/render/<final>.mp4", "preview": "pc/render/<720p>.mp4", "contactSheet": "pc/render/<file>.jpg", "seconds": 0}',
  covers: '{"youtube": "pc/covers/<the main one of the 3>.jpg", "facebook": "pc/covers/<1080x1920>.jpg", "variants": ["pc/covers/<style 1>.jpg", "pc/covers/<style 2>.jpg", "pc/covers/<style 3>.jpg"], "styles": [{"creator": "<gallery creator, e.g. nate-herk>", "ref": "<the YouTube id of the reference thumbnail>", "name": "<the layout in a few words>", "file": "pc/covers/<style N>.jpg", "headline": "<the words on our thumbnail>"}], "compare": "pc/covers/<compare sheet>.jpg"}',
  page: '{"url": "https://www.murtazabuildsai.com/<slug>-plugin", "slug": "", "systemeId": "", "thankYouId": "", "paypal": "", "published": false}',
  records: '{"drive": "", "videoUrl": "", "coverYoutubeUrl": "", "coverFacebookUrl": "", "sheetRow": 0, "notion": ""}',
};
const TASK_GUIDE: Record<ShowcaseTask['kind'], string> = {
  studio: 'Workflow step 23b, the YouTube Studio pass, in Murtaza’s Chrome through the browse MCP, on the video inputs.youtube: the Studio-only settings, and every API setting read back, since the API can refuse them (inputs.apiSettingsSet false: the box’s settings PUT didn’t take; Ep 5’s quota ran out and embedding came out off). In the order of the workflow: 1) Details → A/B testing: Thumbnail only (the title is approved), inputs.thumbnails (the first is the main one; they are in the episode files), Set test; “Ineligible” until public is expected. 2) Playlist inputs.playlist.id ticked (Select → tick → Done); if it is empty, New playlist titled inputs.playlist.title, Public, no description, and give its id as record.youtubePlaylist. 3) Not made for kids; age restriction No. 4) Show advanced settings: paid promotion No; AI use (altered content) No; automatic chapters Off; featured places On; automatic concepts On; tags unchanged. 5) Language Hindi, caption certification None; recording date and location empty. 6) Licence Standard YouTube; Allow embedding On; Publish to subscriptions feed and notify subscribers On. 7) Shorts remixing: video and audio; category People & Blogs. 8) Comments On, moderation Basic (Studio’s default is None), anyone, sort by Top, likes shown. Save, reload, read every value back. 9) Skip monetisation, ad suitability and Tag products (not monetised); never TubeMagic. 10) Make an SRT from the voice timeline (inputs.record.voice.timeline) and the approved script lines (inputs.record.script.lines) in written spelling (kie.ai, FFmpeg; never the voice spellings like Kai dot A I or ff-eff-em-peg), short cues split at sentence breaks, put it in out/; Languages → Upload manual → With timing; it arrives as a Draft: Languages → Details → Manual subtitles ⋮ → Publish → Update, and check the row says Published. 11) End screen: Add an end screen → “1 video, 1 subscribe” → Choose specific video → inputs.endScreenVideo (check the id); both elements from 15 s before the end (time field m:ss:ff). 12) One Video card to inputs.endScreenVideo at the first line naming an earlier episode or plugin, else where this plugin is introduced; no custom message or teaser. 13) The Claims page: “No claims were found”; stop and report any claim. 14) If inputs.pinBeforePublic (the video is unlisted now): on the watch page check the comment box’s author is inputs.channelHandle (the series’ channel), post inputs.comment exactly (emojis become images: check their alt text), ⋮ → Pin → Pin, reload and check it is pinned and the only comment. 15) Then Visibility → Schedule at inputs.slot (IST): the date, the time from the list, time zone Local (GMT+05:30), not a Premiere → Done → Save; reload and read “Scheduled” and the date and time back. Never make it public now. Report every setting with its value.',
  publishguard: 'Box only: 60 minutes before the slot the box makes sure the video is private and scheduled at the slot.',
  pin: 'Workflow step 24, first bullet, as the latest epNN-pinned-comment scheduled task does it: open the YouTube watch page in the owner’s Chrome, check the comment box’s author is the series’ channel, post inputs.comment exactly, pin it, reload and check it is the only one and pinned. If the video isn’t public yet, wait 5 minutes once, then report and stop. If inputs.pinBeforePublic, the Studio pass pinned it already: only check it is there, pinned and the only one, and post and pin it only if it is missing.',
  perf: 'Workflow step 24, second bullet, as the latest epNN-perf-24h scheduled task does it: READ ONLY on Facebook and YouTube; save the snapshot JSON, append to the Sheet’s Performance tab, set the Sheet summary cell, append (never replace) the Notion row’s Performance section. Then the analytics review (DecodingYT full course, approved 7 Dec 2026), READ ONLY in YouTube Studio through the browse MCP on inputs.youtube: Reach (impressions, thumbnail CTR, views, traffic sources in %, the YouTube search terms, the videos suggesting it), Engagement (average view duration, average percentage viewed, the key moments: where the biggest drop in the retention graph is in m:ss, and which script line it falls on by the voice timeline in inputs.record.voice), the dashboard’s ranking by views, and the A/B test’s state or result. Compare with the earlier episodes in inputs.previous. End with at most 3 changes for the next episode, each tied to a number: one for packaging (title and thumbnail, CTR), one for the first 30 s or the drop (retention), one for topic or search (traffic). Put it all in result.record.perf: {\"at\": \"<ISO time>\", \"youtube\": {\"impressions\": 0, \"ctr\": 0.0, \"views\": 0, \"avd\": \"m:ss\", \"avgPct\": 0, \"traffic\": {\"<source>\": <percent>}, \"searchTerms\": [], \"suggestedBy\": [], \"dropAt\": \"m:ss\", \"dropLine\": <script line n>, \"ranking\": \"<n of 10>\", \"abTest\": \"\"}, \"facebook\": {\"plays\": 0, \"avgWatch\": \"\"}, \"next\": [\"\"]}.',
  perf7: 'The 7-day review: the same reads and review as the 24 h check (above), now 7 days after the publish, labelled 7 days in the Sheet and Notion. Workflow step 24, second bullet, as the latest epNN-perf-24h scheduled task does it: READ ONLY on Facebook and YouTube; save the snapshot JSON, append to the Sheet’s Performance tab, set the Sheet summary cell, append (never replace) the Notion row’s Performance section. Then the analytics review (DecodingYT full course, approved 7 Dec 2026), READ ONLY in YouTube Studio through the browse MCP on inputs.youtube: Reach (impressions, thumbnail CTR, views, traffic sources in %, the YouTube search terms, the videos suggesting it), Engagement (average view duration, average percentage viewed, the key moments: where the biggest drop in the retention graph is in m:ss, and which script line it falls on by the voice timeline in inputs.record.voice), the dashboard’s ranking by views, and the A/B test’s state or result. Compare with the earlier episodes in inputs.previous. End with at most 3 changes for the next episode, each tied to a number: one for packaging (title and thumbnail, CTR), one for the first 30 s or the drop (retention), one for topic or search (traffic). Put it all in result.record.perf: {\"at\": \"<ISO time>\", \"youtube\": {\"impressions\": 0, \"ctr\": 0.0, \"views\": 0, \"avd\": \"m:ss\", \"avgPct\": 0, \"traffic\": {\"<source>\": <percent>}, \"searchTerms\": [], \"suggestedBy\": [], \"dropAt\": \"m:ss\", \"dropLine\": <script line n>, \"ranking\": \"<n of 10>\", \"abTest\": \"\"}, \"facebook\": {\"plays\": 0, \"avgWatch\": \"\"}, \"next\": [\"\"]}.',
  unshare: 'Remove the temporary anyone-with-link access of the episode’s video and covers on Drive, once Facebook’s upload phase is complete (GET the video’s status first). Change nothing else.',
};
const HARD_RULES = [
  'Follow the series’ workflow.md and rules.md (in this job folder under series/). They win over anything else.',
  'Every ✋ gate is the owner’s, in HeyZubi: finish this stage, write the result and stop. Never decide a gate yourself.',
  'Never post, schedule, publish, delete or message anything unless this job’s phase says so, and never spend above inputs.cap.',
  'Never print or save a token, key or password; if a sign-in is needed, stop and say so in the result.',
  'Every web page goes through the browse MCP (mcp__browse__*, Murtaza’s own signed-in Chrome): never the built-in browser pane or another browser. Close the tabs you opened.',
  'Public copy: no em dash, never “demo” or “sample”, no earnings claims, never say the featured channel uses AI or Claude.',
];

/** The job for one stage (or one follow-up task), written where the PC looks. */
function writeJob(e: Episode, stage: StageId, o: { phase?: string; task?: ShowcaseTask } = {}): PcJob {
  const r = rec(e), sid = seriesOf(e), name = jobName(e.num, stage, o.task?.kind);
  const attempt = (r.jobs[stage]?.attempt ?? 0) + (o.task ? 0 : 1);
  const job: PcJob = { id: `${e.id}-${name}-${attempt}-${Date.now().toString(36)}`, stage, attempt, ...(o.phase ? { phase: o.phase } : {}), ...(o.task ? { task: o.task.kind } : {}), state: 'pending', writtenAt: now(), ...(r.dry ? { dry: true } : {}) };
  const before = SHOWCASE_STAGES.slice(0, SHOWCASE_STAGES.indexOf(stage));
  const { jobs, checks, ...record } = r; void jobs; void checks;
  const sr = series();
  const body = {
    v: 1, ...job, name, series: { id: sid, name: sr.name, handle: sr.handle, files: ['workflow.md', 'rules.md', 'production-intel.md', 'accounts-and-ids.md', 'pronunciation.md', 'foundation.md', 'formula.json', 'series.json'].filter((f) => fs.existsSync(path.join(seriesDir(), f))) },
    episode: { id: e.id, num: e.num, title: e.title, folder: epDir(e.num, sid) },
    what: o.task ? TASK_GUIDE[o.task.kind] : `${GUIDE[stage]?.what ?? `Workflow step for “${stage}”.`}${(GUIDE[stage]?.keys ?? []).length ? ` Fill record with exactly these shapes: ${(GUIDE[stage]?.keys ?? []).map((k) => `"${k}": ${SHAPES[k] ?? '…'}`).join('; ')}.` : ''}`,
    shapes: o.task ? {} : Object.fromEntries((GUIDE[stage]?.keys ?? []).map((k) => [k, SHAPES[k] ?? ''])),
    fills: o.task ? [] : GUIDE[stage]?.keys ?? [],
    rules: HARD_RULES,
    inputs: {
      record, cap: { kieCredits: Math.max(0, r.caps.kieCredits - r.spend.kieCredits), elevenChars: Math.max(0, r.caps.elevenChars - r.spend.elevenChars) },
      notes: r.notes[stage] ?? [], decisions: r.decisions, slot: r.slot ?? null,
      ...(stage === 'covers' && !o.task ? { usedStyles: usedCoverStyles(e), gallery: 'https://app.aisystemssociety.io/content-suite' } : {}),
      ...(o.task?.kind === 'perf' || o.task?.kind === 'perf7' ? { youtube: r.posts?.youtube?.id ?? '', facebook: r.posts?.facebook?.video ?? '', previous: lessons(e, 5) } : {}),
      ...(o.task?.kind === 'pin' || o.task?.kind === 'studio' ? { comment: r.captions?.pinnedComment ?? '', youtube: r.posts?.youtube?.id ?? '', pinBeforePublic: !!r.posts?.youtube?.unlisted } : {}),
      ...(o.task?.kind === 'studio' ? { playlist: { id: series().youtubePlaylist ?? '', title: series().youtube?.playlistTitle ?? `${series().name}: every plugin` }, apiSettingsSet: !!r.posts?.youtube?.set, channelHandle: series().youtubeHandle ?? series().name, slot: r.slot ?? null, thumbnails: testThumbnails(r), endScreenVideo: previousYoutube() } : {}),
      ...(o.task ? { posts: r.posts ?? {}, records: r.records ?? {} } : {}),
    },
    // what the PC should have next to it: the files earlier stages made (inside the episode folder)
    files: [...new Set(before.flatMap((s) => r.files[s] ?? []))],
    out: o.task ? `pc/followup-${o.task.kind}` : `pc/${stage}`,
    result: `${name}.result.json`,
  };
  writeAtomic(jobPath(sid, name), body);
  for (const f of [`${name}.result.json`, `${name}.taken`, `${name}.cancel`]) fs.rmSync(path.join(jobsDir(sid), f), { force: true });
  log(e.id, stage, 'run', `Job for the PC written${o.phase ? ` (${o.phase})` : ''}${o.task ? ` (${o.task.kind})` : ''}${r.dry ? ', dry' : ''}`);
  return job;
}
interface JobResult { id: string; status: 'done' | 'failed' | 'needs_owner'; report?: string; files?: string[]; record?: Record<string, any>; spend?: { kieCredits?: number; elevenChars?: number; balanceBefore?: Record<string, number | null>; balanceAfter?: Record<string, number | null> }; error?: string }

/** Waits for the PC's answer to this stage's job (written now, or the one already out after a restart). */
async function pcStage(id: string, stage: StageId, signal: AbortSignal, o: { phase?: string; attach?: boolean } = {}): Promise<void> {
  const e = getEpisode(id)!;
  const sid = seriesOf(e), name = jobName(e.num, stage);
  const prev = rec(e).jobs[stage];
  let job: PcJob;
  if (o.attach && prev && ['pending', 'taken'].includes(prev.state) && fs.existsSync(jobPath(sid, name))) job = prev;
  else {
    job = writeJob(e, stage, o);
    const j = job;
    patch(id, (x) => { rec(x).jobs[stage] = j; });
  }
  const dir = jobsDir(sid), at = (t: number) => new Date(t).toLocaleTimeString('en-GB', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit' });
  // after a restart the job may be the PC's already: say so, not that it waits to be taken
  say(id, stage, job.state === 'taken' && job.takenAt ? `The PC is working on it (since ${at(job.takenAt)} IST)` : `Waiting for the PC to take it (written ${at(job.writtenAt)} IST)`);
  try {
    for (;;) {
      await sleep(4000, signal);
      const taken = readJson<{ id: string; at: string }>(path.join(dir, `${name}.taken`));
      if (taken?.id === job.id && job.state === 'pending') { const t = Date.parse(taken.at) || now(); job = { ...job, state: 'taken', takenAt: t }; const j = job; patch(id, (x) => { rec(x).jobs[stage] = j; x.stages[stage].progress = `The PC is working on it (since ${at(t)} IST)`; }); }
      const res = readJson<JobResult>(path.join(dir, `${name}.result.json`));
      if (!res || res.id !== job.id) continue;
      fs.renameSync(path.join(dir, `${name}.result.json`), path.join(dir, `${name}.result-${job.attempt}${o.phase ? `-${o.phase}` : ''}.json`));
      applyResult(id, stage, job, res);
      if (res.status !== 'done') throw new ReelError(`The PC ${res.status === 'needs_owner' ? 'needs you' : 'stopped'}: ${String(res.error || res.report || 'no reason given').slice(0, 400)}`);
      return;
    }
  } catch (err) {
    if (signal.aborted) { fs.writeFileSync(path.join(dir, `${name}.cancel`), JSON.stringify({ id: job.id, at: new Date().toISOString() })); patch(id, (x) => { const j = rec(x).jobs[stage]; if (j) j.state = 'cancelled'; }); }
    throw err;
  }
}
/** Takes the PC's result into the episode: its files (inside out/), its record fields, its report, what it spent. */
function applyResult(id: string, stage: StageId, job: PcJob, res: JobResult) {
  const e = getEpisode(id)!, out = `pc/${stage}/`;
  const files = (res.files ?? []).map(String).filter((f) => f.startsWith(out) && !f.includes('..') && fs.existsSync(epFile(e, f)));
  const keys = GUIDE[stage]?.keys ?? [];
  patch(id, (x) => {
    const r = rec(x);
    r.jobs[stage] = { ...job, state: res.status === 'done' ? 'done' : 'failed', doneAt: now(), ...(res.error ? { note: String(res.error).slice(0, 300) } : {}) };
    // a record field the PC gives keeps what the owner already decided in it (the render's rounds of notes)
    for (const k of keys) if (res.record && res.record[k] !== undefined) (r as any)[k] = normalise(k, res.record[k], r, res.report ?? '');
    r.files[stage] = [...new Set([...(job.phase === 'publish' ? r.files[stage] ?? [] : []), ...files])];
    if (res.report) r.reports[stage] = `${job.phase === 'publish' ? `${r.reports[stage] ?? ''}\n\n---\n\n` : ''}${String(res.report).slice(0, 8000)}`;
    const k = Math.max(0, Number(res.spend?.kieCredits) || 0), c = Math.max(0, Number(res.spend?.elevenChars) || 0);
    r.spend.kieCredits += k; r.spend.elevenChars += c;
    if (k) x.ledger.push({ at: now(), what: `${stage}: kie credits`, provider: 'kie', usd: 0, credits: k, state: 'completed' });
    if (c) x.ledger.push({ at: now(), what: `${stage}: ElevenLabs characters (${c})`, provider: 'elevenlabs', usd: 0, credits: c, state: 'completed' });
    r.checks[stage] = stageChecks(x, stage);
  });
  const b = res.spend?.balanceBefore, a = res.spend?.balanceAfter;
  if (res.spend && (res.spend.kieCredits || res.spend.elevenChars)) log(id, stage, 'spend', `Spent ${res.spend.kieCredits ?? 0} kie credits and ${res.spend.elevenChars ?? 0} ElevenLabs characters${b ? `; balance before ${JSON.stringify(b)}` : ''}${a ? `, after ${JSON.stringify(a)}` : ''}`);
  log(id, stage, res.status === 'done' ? 'info' : 'error', `The PC: ${res.status}${res.error ? `: ${res.error}` : ''}`.slice(0, 600));
}

// ---------- the writer's steps (on the box) ----------
const DOCS = (sr: Series) => (sr.docs?.length ? sr.docs : ['foundation.md', 'rules.md', 'production-intel.md', 'breakouts.md']);
const F = () => formula() as any;
function head(): string {
  const sr = series(), f = F();
  return `You write for the showcase series “${sr.name}” (${sr.handle}). ${sr.languageNote ?? ''} What the show is and its hard rules are in the series’ files below; they are binding, and where they disagree with your instinct, they win.\n\n# SERIES FILES\n${DOCS(sr).map((d) => seriesText(d)).filter(Boolean).join('\n\n---\n\n')}\n\n# FORMULA\nBeats: ${f.beats ?? ''}\nTitle formula: ${f.titleFormula ?? ''}\nHonesty lines: ${(f.honesty ?? []).join(' | ')}\nLocks: ${f.locks ?? ''}\nFixed lines: ${(f.fixedLines ?? []).join(' | ')}`;
}
const dry = (e: Episode) => !!rec(e).dry;
/** A record field the PC may give as text or as an object, as text for the writer. */
const asText = (v: unknown): string => (v === undefined || v === null ? '' : typeof v === 'string' ? v : JSON.stringify(v));
const featured = (r: ShowcaseRecord) => r.candidates.find((c) => c.name === r.featured);

async function runPlan(id: string, signal: AbortSignal): Promise<boolean> {
  const e = getEpisode(id)!, r = rec(e);
  if (!r.featured) throw new ReelError('Pick the featured channel first.');
  const f = F();
  const plan = dry(e) ? { pluginName: 'Dry Studio', command: '/dry-studio:make', slug: 'dry-studio', mapping: { theirChannel: r.featured, ours: 'Murtaza Builds AI Faceless Channel', theirPlugin: '(dry)', ourPlugin: 'Dry Studio', theirFilm: '(dry)', ourTestVideo: '(dry)' }, topics: [{ title: '[dry] topic one', why: 'dry run' }, { title: '[dry] topic two', why: 'dry run' }, { title: '[dry] topic three', why: 'dry run' }], recommended: 0, spend: { kieCredits: 0, elevenChars: 0, note: 'dry run: nothing is spent' } }
    : await askJson<NonNullable<ShowcaseRecord['plan']>>({
      instructions: head(), signal, minutes: 12,
      prompt: `Write the episode plan (workflow step 0.5). ${f.planEach ?? ''}\n\nMahesh's reel: ${r.reference.url || '(picked by us)'}\nCase study: ${asText(r.caseStudy)}\nBlueprint:\n${epText(e, r.reference.blueprint, 20_000)}\n\nFeatured channel (the owner's pick): ${JSON.stringify(featured(r) ?? { name: r.featured })}\n${r.formatDoc ? `FORMAT.md:\n${epText(e, r.formatDoc, 12_000)}` : ''}\nPast plugins (never repeat one): ${series().history.map((h) => `${h.plugin} (${h.command})`).join(', ')}\n${(r.notes.plan ?? []).length ? `The owner's notes, binding: ${r.notes.plan!.join(' | ')}` : ''}\n\nAnswer JSON: {"pluginName": "<Name> Studio", "command": "/<slug>:make", "slug": "<slug>", "mapping": {"theirChannel": "", "ours": "", "theirPlugin": "", "ourPlugin": "", "theirFilm": "", "ourTestVideo": ""}, "topics": [{"title": "", "why": ""}], "recommended": <index of topics>, "spend": {"kieCredits": <estimate for the test run and covers>, "elevenChars": <estimate for test run + the episode voice, about ${series().voice?.charsPerMinute ?? 600} a minute>, "note": ""}}`,
      check: (p) => [...(!/^\/[a-z0-9-]+:make$/.test(p.command ?? '') ? ['command must look like /<slug>:make'] : []), ...(!(p.topics?.length >= 3 && p.topics.length <= 5) ? ['3 to 5 topics'] : []), ...(!(p.recommended >= 0 && p.recommended < (p.topics?.length ?? 0)) ? ['recommended must be an index of topics'] : []), ...(typeof p.spend?.kieCredits !== 'number' || typeof p.spend?.elevenChars !== 'number' ? ['spend.kieCredits and spend.elevenChars must be plain numbers (the upper estimate); put the working in spend.note'] : [])],
    });
  patch(id, (x) => { const q = rec(x); q.plan = plan; x.title = `${plan.pluginName}: ${r.featured}`; q.checks.plan = stageChecks(x, 'plan'); });
  return true;
}

/** The pronunciation guard of a series whose English words stay in Latin (pronunciation.md's word table). */
export function showcaseGuard(text: string, guide = ''): string[] {
  const out: string[] = [];
  if (/[0-9]/.test(text)) out.push('digits: write numbers as spoken words');
  const DEVA = /[ऀ-ॿ]+/g, words = new Set<string>(text.match(DEVA) ?? []);
  for (const row of guide.split('\n').filter((l) => /^\|/.test(l.trim()) && !/^\|\s*-/.test(l.trim()))) {
    const c = row.split('|').map((x) => x.trim());
    if (c.length < 5 || /^word$/i.test(c[1])) continue;
    const right = new Set<string>(c[3].match(DEVA) ?? []), say = c[3].replace(/`/g, '');
    // a word to avoid ("HyperFrames: avoid it")
    if (/\bavoid\b/i.test(c[3]) && /^[A-Za-z][\w\s-]*$/.test(c[1]) && new RegExp(`\\b${c[1]}\\b`, 'i').test(text)) out.push(`${c[1]}: ${say}`);
    // a Devanagari spelling the table marks wrong (the word itself, or what it sounded like)
    for (const w of new Set<string>([...(c[1].match(DEVA) ?? []), ...(c[2].match(DEVA) ?? [])])) if (!right.has(w) && w.length > 1 && words.has(w)) out.push(`${w}: write ${say}`);
  }
  return [...new Set(out)];
}
const guide = () => { try { return fs.readFileSync(path.join(seriesDir(), path.basename(series().pronunciation || 'pronunciation.md')), 'utf8'); } catch { return ''; } };
const BANNED = /\b(demo|sample)s?\b/i;

async function runScript(id: string, signal: AbortSignal): Promise<boolean> {
  const e = getEpisode(id)!, r = rec(e), sr = series();
  if (!r.plan) throw new ReelError('Write the plan first.');
  const topic = r.plan.topic ?? r.plan.topics[r.plan.recommended]?.title ?? '';
  const s = dry(e) ? { title: `[dry] ${r.plan.pluginName}`, keyword: 'dry video kaise banaye', question: 'Aap batao: agla channel kaunsa?', lines: [
    { n: 1, chapter: 'THE HOOK', hindi: 'Is channel ke numbers dekho, na studio, na animator, na editor.', onScreen: 'NO STUDIO. NO ANIMATOR.' },
    { n: 2, chapter: 'THE PLUGIN', hindi: `Bas ek command: ${r.plan.command}. Link description mein hai.`, onScreen: r.plan.command },
    { n: 3, chapter: 'RECAP', hindi: 'Subscribe karo, aur comment mein batao.', onScreen: 'SUBSCRIBE' },
  ] }
    : await askJson<NonNullable<ShowcaseRecord['script']>>({
      instructions: head(), signal, minutes: 20,
      prompt: `Write the full episode script (workflow step 8), beat for beat as the formula's beats and Mahesh's reel.\n\n# PRONUNCIATION (apply before you write a line)\n${guide()}\n\nMahesh's blueprint:\n${epText(e, r.reference.blueprint, 20_000)}\n\nFeatured channel and its numbers (yt-dlp, dated):\n${JSON.stringify(featured(r) ?? { name: r.featured })}\nPlan: ${JSON.stringify(r.plan)}\nTest-video topic: ${topic}\nTest run report:\n${epText(e, r.testrun?.report, 12_000)}${lessonText(e)}\n${(r.notes.script ?? []).length ? `The owner's notes, binding: ${r.notes.script!.join(' | ')}` : ''}\n\nRules: Hindi narration in Devanagari with English words in Latin script; on-screen text in English; ${((sr.video?.minutes as number[]) ?? [7, 8]).join(' to ')} minutes (about ${sr.voice?.charsPerMinute ?? 600} Hindi characters a minute); say and show ${r.plan.command}; ${INTRO_RULE}; the quick pause (subscribe, which channel next) in the middle; recap and the route at the end; only dated numbers from above; never "demo" or "sample"; no earnings claims; never say the featured channel uses AI or Claude; no em dash; no digits in the Hindi line (write numbers as words).\n\nAnswer JSON: {"title": "<title per the title formula>", "keyword": "<the searched Roman Hindi/Urdu phrase>", "question": "<the comment question>", "lines": [{"n": 1, "chapter": "THE HOOK", "hindi": "", "onScreen": ""}], "intro": {"goal": <line n>, "problem": <line n>, "solution": <line n>, "reward": <line n where the end reward is teased>, "payoff": <line n where it is paid off>}}`,
      check: (x) => [...scriptProblems(x, r).filter((p) => !p.startsWith('~')), ...introProblems(x)],
    });
  patch(id, (x) => { const q = rec(x); q.script = { ...s, lines: s.lines.map((l, i) => ({ ...l, n: i + 1 })) }; x.title = q.script.title; q.checks.script = stageChecks(x, 'script'); });
  return true;
}
const INTRO_RULE = "THE FIRST 30 SECONDS (DecodingYT, approved 7 Dec 2026): line 1 or 2 names the viewer's goal, what the title and thumbnail promise (their own channel with videos like these), not just the featured channel's name; the next lines name the problem, why it is hard or what goes wrong (fear or frustration); then the solution, that this video has it (curiosity). All three end within the first 30 seconds of narration. Also tease an END REWARD there (the best part, e.g. the mistake in the comments or the finished test video), and pay it off in the last part of the video.";
/** The reference's intro rule on a script: goal, problem and solution in order inside the first 30 s, the end reward teased early and paid off late. */
function introProblems(s: NonNullable<ShowcaseRecord['script']>): string[] {
  const i = s?.intro, n = s?.lines?.length ?? 0;
  if (!i) return ['the intro map (goal, problem, solution, end reward and its payoff) is missing'];
  const out: string[] = [], ok = (k: keyof typeof i) => Number.isInteger(i[k]) && i[k] >= 1 && i[k] <= n;
  for (const k of ['goal', 'problem', 'solution', 'reward', 'payoff'] as const) if (!ok(k)) out.push(`intro.${k} isn’t a line of the script`);
  if (out.length) return out;
  const cps = (series().voice?.charsPerMinute ?? 600) / 60, end = (ln: number) => s.lines.slice(0, ln).reduce((a, l) => a + (l.hindi?.length ?? 0), 0) / cps;
  if (i.goal > 2) out.push(`the viewer’s goal comes at line ${i.goal}; it opens the video (line 1 or 2)`);
  if (!(i.goal < i.problem && i.problem < i.solution)) out.push('the intro order is the goal, then the problem, then the solution');
  if (end(i.solution) > 35) out.push(`the intro’s solution line ends at about ${Math.round(end(i.solution))} s; goal, problem and solution fit in the first 30 s`);
  if (end(i.reward) > 40) out.push(`the end reward is teased at about ${Math.round(end(i.reward))} s; tease it in the intro`);
  if (i.payoff < Math.ceil(n * 0.6)) out.push(`the end reward is paid off at line ${i.payoff} of ${n}; keep it for the last part`);
  return out;
}
/** What is wrong with a script (a leading ~ is a should, not a must). */
function scriptProblems(s: NonNullable<ShowcaseRecord['script']>, r: ShowcaseRecord): string[] {
  const sr = series(), f = F(), out: string[] = [];
  if (!s?.lines?.length) return ['no lines'];
  const all = s.lines.map((l) => `${l.hindi} ${l.onScreen}`).join('\n'), chars = s.lines.reduce((a, l) => a + l.hindi.length, 0);
  if (BANNED.test(all) || BANNED.test(s.title)) out.push('“demo” or “sample” is used');
  if (/—/.test(all) || /—/.test(s.title)) out.push('an em dash is used');
  if (r.plan && !s.lines.some((l) => l.hindi.includes(r.plan!.command) || l.onScreen.includes(r.plan!.command))) out.push(`the command ${r.plan.command} is never said and shown`);
  for (const w of (f.fixedLines ?? []) as string[]) if (!all.toLowerCase().includes(w.toLowerCase())) out.push(`the fixed line “${w}” is missing`);
  if (s.lines.some((l) => /[ऀ-ॿ]/.test(l.onScreen))) out.push('on-screen text must be English');
  const g = guide();
  for (const l of s.lines) { const p = showcaseGuard(l.hindi, g); if (p.length) out.push(`line ${l.n}: ${p.join('; ')}`); }
  const [lo, hi] = (sr.video?.minutes as [number, number]) ?? [7, 8], cpm = sr.voice?.charsPerMinute ?? 600;
  if (chars < lo * cpm * 0.8 || chars > hi * cpm * 1.25) out.push(`~about ${(chars / cpm).toFixed(1)} minutes of narration (${chars} characters); the show is ${lo} to ${hi}`);
  return out;
}

async function runCaptions(id: string, signal: AbortSignal): Promise<boolean> {
  const e = getEpisode(id)!, r = rec(e), sr = series();
  if (!r.script || !r.plan) throw new ReelError('The script and the plan come first.');
  const camp = `ep${two(e.num)}_${r.plan.slug.replace(/-/g, '_')}`, page = r.page?.url || `${sr.site ?? ''}/${r.plan.slug}-plugin`;
  const found = dry(e) ? null : await searchedPhrases(r.script.keyword), mail = sr.youtube?.footerEmail ?? '';
  const c = dry(e) ? { youtubeTitle: `[dry] ${r.script.keyword} with Claude`, youtubeDescription: `[dry]\nLog search karte hain: dry one · dry two · dry three · dry four · dry five\n${sr.offer?.priceLine ?? ''}\n${page}?utm_source=youtube&utm_medium=video&utm_campaign=${camp}&utm_content=description\n0:00 Hook${mail ? `\nBusiness: ${mail}` : ''}`, tags: Array.from({ length: 16 }, (_, i) => (i === 0 ? 'murtaza builds ai' : i === 1 ? String(r.featured ?? 'channel').split('(')[0].trim().toLowerCase() : `dry tag ${i}`)), facebookTitle: `[dry] ${r.script.keyword}`, facebookCaption: `[dry]\n${sr.offer?.priceLine ?? ''}\n${page}?utm_source=facebook&utm_medium=reel&utm_campaign=${camp}&utm_content=caption`, keywords: [r.script.keyword] }
    : await askJson<NonNullable<ShowcaseRecord['captions']>>({
      instructions: head(), signal, minutes: 12,
      prompt: `Write the YouTube and Facebook copy (workflow step 15) for this episode.\nPlugin page: ${page}\nUTM campaign: ${camp}\nPrice line (exactly): ${sr.offer?.priceLine ?? ''}\nScript title: ${r.script.title}\nSearched phrase: ${r.script.keyword}\nFeatured channel: ${JSON.stringify(featured(r) ?? { name: r.featured })}\nPlugin: ${r.plan.pluginName} (${r.plan.command})\nWhat people really type (YouTube autocomplete today, India): ${found?.phrases.length ? found.phrases.join(' · ') : '(none found)'}${found && !found.mainSearched ? `\nNote: the main phrase "${r.script.keyword}" itself gets no autocomplete suggestions, so lean on the phrases above.` : ''}\nPackaging (DecodingYT, approved 7 Dec 2026): the YouTube title and the main thumbnail work as a pair that opens a curiosity gap. The main thumbnail says: ${JSON.stringify((r.covers?.styles ?? []).find((x) => x.file === r.covers?.youtube)?.headline ?? '(not recorded)')}. The title adds what the thumbnail leaves open (why, how, what happens) and never repeats its words; keep it true. Put that question in \"curiosity\", one sentence.\nYouTube rules (DecodingYT, approved 7 Dec 2026): the searched phrase and the number hook sit inside the title's first 70 characters (97 stays the limit). Right under the description's 2-sentence hook, one line "Log search karte hain: " with 5 to 10 phrases taken only from the list above, separated by " · ". The description ends with About, the Facebook Page link${mail ? ` and "Business: ${mail}"` : ''}.\nScene starts for the chapters (from the voice timeline):\n${epText(e, r.voice?.timeline, 20_000) || '(not known: list the chapters without times and say so)'}\nScript:\n${r.script.lines.map((l) => `${l.chapter}: ${l.hindi}`).join('\n')}${lessonText(e)}\n${(r.notes.captions ?? []).length ? `The owner's notes, binding: ${r.notes.captions!.join(' | ')}` : ''}\n\nAnswer JSON: {"youtubeTitle": "", "youtubeDescription": "", "tags": [], "facebookTitle": "", "facebookCaption": "", "keywords": [], "curiosity": "<the question title + thumbnail open>"}`,
      check: (x) => captionProblems(x, r, camp).filter((p) => !p.startsWith('~')),
    });
  const comment = String(sr.commentBase ?? '').replace('<Plugin>', r.plan.pluginName).replace('<slug>', `${r.plan.slug}-plugin`).replace('<epNN_plugin>', camp).replace('<episode question>', commentQuestion(r.script.question));
  patch(id, (x) => { const q = rec(x); q.captions = { ...c, pinnedComment: comment }; q.checks.captions = stageChecks(x, 'captions'); });
  return true;
}
/** What people really type: YouTube's own autocomplete (India) for the episode's phrase and the show's two evergreen topics. */
async function searchedPhrases(keyword: string): Promise<{ phrases: string[]; mainSearched: boolean }> {
  const qs = [keyword, keyword.split(' ').slice(0, 3).join(' '), 'faceless youtube channel kaise banaye', 'ai video kaise banaye'];
  const got = await Promise.all(qs.map((q) => autocomplete(q, true, { hl: 'hi', gl: 'in' })));
  const phrases = [...new Set(got.flat().map((x) => x.trim()).filter(Boolean))].slice(0, 14);
  return { phrases, mainSearched: got[0].length > 0 };
}
/** The latest reads of the series' other episodes (newest first): their numbers and what to change next. */
function lessons(e: Episode, n = 3): { ep: number; read: PerfRead }[] {
  const sid = seriesOf(e);
  return allEpisodes().filter((x) => isShowcase(x) && x.id !== e.id && seriesOf(x) === sid && (x.showcase?.perf?.perf7 || x.showcase?.perf?.perf))
    .sort((a, b) => b.num - a.num).slice(0, n).map((x) => ({ ep: x.num, read: (x.showcase!.perf!.perf7 ?? x.showcase!.perf!.perf)! }));
}
const lessonText = (e: Episode) => { const l = lessons(e); return l.length ? `\nWhat the last episodes' numbers say to change (binding unless the owner says otherwise):\n${l.map((x) => `ep${two(x.ep)} (CTR ${x.read.youtube?.ctr ?? '?'}%, AVD ${x.read.youtube?.avd ?? '?'}, drop ${x.read.youtube?.dropAt ?? '?'}): ${x.read.next.join(' / ')}`).join('\n')}` : ''; };
/** The gallery styles the series' earlier episodes used: series.json's hand-made list plus every other episode's record. */
function usedCoverStyles(e: Episode): CoverStyle[] {
  const sid = seriesOf(e), own = (series().thumbnailStyles ?? []).filter((x) => x.ep !== e.num);
  const recs = allEpisodes().filter((x) => isShowcase(x) && x.id !== e.id && seriesOf(x) === sid).flatMap((x) => (x.showcase?.covers?.styles ?? []).map((st) => ({ ...st, ep: x.num })));
  return [...own, ...recs];
}
const styleKey = (x: CoverStyle) => (x.ref || `${x.creator}:${x.name ?? ''}`).toLowerCase();
/** The A/B test's thumbnails: the main one first, then the other variants (older episodes: the covers step's other pictures). */
function testThumbnails(r: ShowcaseRecord): string[] {
  const main = r.covers?.youtube;
  const rest = r.covers?.variants?.length ? r.covers.variants : (r.files.covers ?? []).filter((f) => /\.(jpe?g|png)$/i.test(f) && f !== r.covers?.facebook && !/facebook|1080x1920|compare/i.test(f));
  return [...new Set([main, ...rest].filter((f): f is string => !!f))].slice(0, 3);
}
/** The YouTube id of the latest earlier episode (its end screen and card point there). */
function previousYoutube(): string {
  const h = [...(series().history ?? [])].sort((a, b) => b.num - a.num).find((x) => /youtu/.test(x.links?.youtube ?? ''));
  return /(?:v=|youtu\.be\/|shorts\/)([\w-]{11})/.exec(h?.links?.youtube ?? '')?.[1] ?? '';
}
/** The episode's question as the pinned comment's template ends ("💬 Aap batao: <episode question>") needs it: no second "Aap", no second "comment mein batao". */
export const commentQuestion = (q: string) => q.trim().replace(/^aap batao:\s*/i, '').replace(/^aap\s+/i, '').replace(/\s*comment mein batao[.!]?\s*$/i, '');
function captionProblems(c: NonNullable<ShowcaseRecord['captions']>, r: ShowcaseRecord, camp: string): string[] {
  const sr = series(), y = sr.youtube ?? {}, out: string[] = [], all = [c.youtubeTitle, c.youtubeDescription, c.facebookTitle, c.facebookCaption, ...(c.tags ?? [])].join('\n');
  if ((c.youtubeTitle ?? '').length > (y.titleMax ?? 97)) out.push(`the YouTube title is ${c.youtubeTitle.length} characters (at most ${y.titleMax ?? 97})`);
  const [tl, th] = y.tags ?? [16, 17];
  if (!((c.tags ?? []).length >= tl && c.tags.length <= th)) out.push(`${(c.tags ?? []).length} tags (${tl} to ${th})`);
  if ((c.tags ?? []).join(',').length > 500) out.push('the tags are over 500 characters');
  if (!(c.tags ?? []).some((t) => /murtaza builds ai/i.test(t))) out.push('the tags lack “murtaza builds ai”');
  if (r.featured && !(c.tags ?? []).some((t) => t.toLowerCase().includes(r.featured!.split('(')[0].trim().toLowerCase()))) out.push('the tags lack the featured channel’s name');
  const price = sr.offer?.priceLine ?? '';
  if (price && !(c.youtubeDescription ?? '').includes(price)) out.push('the YouTube description lacks the exact price line');
  if (price && !(c.facebookCaption ?? '').includes(price)) out.push('the Facebook caption lacks the exact price line');
  if (/₹\s*99/.test(all) && sr.offer?.india?.onHold) out.push('₹99 is on hold: take it out');
  if (/—/.test(all)) out.push('an em dash is used');
  if (BANNED.test(all)) out.push('“demo” or “sample” is used');
  if (!(c.youtubeDescription ?? '').includes(`utm_campaign=${camp}`) || !/utm_source=youtube/.test(c.youtubeDescription ?? '')) out.push(`the YouTube description’s link needs utm_source=youtube and utm_campaign=${camp}`);
  if (!(c.facebookCaption ?? '').includes(`utm_campaign=${camp}`) || !/utm_source=facebook/.test(c.facebookCaption ?? '')) out.push(`the Facebook caption’s link needs utm_source=facebook and utm_campaign=${camp}`);
  if (!/(^|\n)\s*0:00\b/.test(c.youtubeDescription ?? '')) out.push('~the chapters start at 0:00');
  if (!(c.curiosity ?? '').trim()) out.push('~say in “curiosity” which question the title and the main thumbnail open together');
  const head = ((r.covers?.styles ?? []).find((x) => x.file === r.covers?.youtube)?.headline ?? '').toLowerCase().replace(/[^\p{L}\p{N} ]/gu, ' ').split(/\s+/).filter((w) => w.length > 3);
  if (head.length >= 2 && head.every((w) => (c.youtubeTitle ?? '').toLowerCase().includes(w))) out.push('~the title repeats the main thumbnail’s words; let it add what the thumbnail leaves open');
  if (r.script?.keyword && !(c.youtubeTitle ?? '').slice(0, 70).toLowerCase().includes(r.script.keyword.toLowerCase().slice(0, 12))) out.push('~the searched phrase should sit in the first 70 characters of the YouTube title');
  const sline = /log search karte hain:([^\n]*)/i.exec(c.youtubeDescription ?? ''), sn = sline ? sline[1].split(/·|,|\|/).map((x) => x.trim()).filter(Boolean).length : 0;
  if (!(sn >= 5 && sn <= 10)) out.push(`~the description needs a "Log search karte hain:" line with 5 to 10 searched phrases${sline ? ` (it has ${sn})` : ''}`);
  if (sr.youtube?.footerEmail && !(c.youtubeDescription ?? '').includes(sr.youtube.footerEmail)) out.push(`~the description footer should end with ${sr.youtube.footerEmail}`);
  return out;
}

// ---------- the voice on the box (when series.json runsOn puts it there) ----------
export function voiceSpec(sr: Series = series()): VoiceSpec {
  const v = sr.voice;
  if (!v?.id) throw new ReelError('series.json has no voice.');
  return { engine: 'elevenlabs', voiceId: v.id, model: v.model || 'eleven_multilingual_v2', stability: v.stability ?? 0.45, similarity: v.similarity ?? 0.8, speed: v.speed, style: v.style, speakerBoost: v.speakerBoost };
}
async function runVoice(id: string, signal: AbortSignal): Promise<boolean> {
  const e = getEpisode(id)!, r = rec(e), sr = series();
  const lines = r.script?.lines ?? [];
  if (!lines.length || !r.script?.approvedAt) throw new ReelError('Approve the script first.');
  const g = guide(), bad = lines.flatMap((l) => showcaseGuard(l.hindi, g).map((p) => `line ${l.n}: ${p}`));
  if (bad.length) throw new ReelError(`Not voiced, the pronunciation guide refuses: ${bad.slice(0, 4).join('; ')}`);
  const key = (t: string) => createHash('sha1').update(`${sr.voice?.id}|${sr.voice?.model}|${sr.voice?.speed}|${t}`).digest('hex').slice(0, 16);
  const todo = lines.filter((l) => !fs.existsSync(epFile(e, `voice/lines/${key(l.hindi)}.mp3`))), chars = todo.reduce((a, l) => a + l.hindi.length, 0);
  const left = r.caps.elevenChars - r.spend.elevenChars;
  if (!dry(e) && chars > left) throw new ReelError(`The voice needs ${chars} ElevenLabs characters and ${left} are left of what you allowed. Raise the cap first.`);
  log(id, 'voice', 'spend', `${dry(e) ? '[dry] would voice' : 'Voicing'} ${todo.length} of ${lines.length} lines: ${chars} characters (takes are kept by text, so only new lines are sent)`);
  const v = voiceSpec(sr), w = { model: sr.whisper?.model || 'medium', language: sr.whisper?.language || 'hi' };
  const timeline: { n: number; chapter: string; file: string; start: number; seconds: number; heard?: string }[] = [];
  let t = 0, spent = 0;
  for (const l of lines) {
    if (signal.aborted) throw new ReelError('Stopped by you.');
    const rel = `voice/lines/${key(l.hindi)}.mp3`;
    if (!dry(e) && !fs.existsSync(epFile(e, rel))) {
      say(id, 'voice', `Line ${l.n} of ${lines.length}`);
      await speakLine(v, l.hindi, epFile(e, rel).replace(/\.mp3$/, ''), signal);
      spent += l.hindi.length;
    }
    const seconds = dry(e) ? Math.max(1, l.hindi.length / ((sr.voice?.charsPerMinute ?? 600) / 60)) : (await probe(epFile(e, rel))).seconds;
    let heard: string | undefined;
    // the risky lines (English words, numbers) are heard back, as the playbook says
    if (!dry(e) && /[A-Za-z]|सौ|हज़ार|लाख|करोड़/.test(l.hindi)) heard = (await py<{ words: [number, number, string][] }>('words', { file: epFile(e, rel), model: w.model, language: w.language, fallback: 'small' }, { signal, minutes: 6 }).catch(() => ({ words: [] as [number, number, string][] }))).words.map((x) => x[2]).join(' ');
    timeline.push({ n: l.n, chapter: l.chapter, file: rel, start: Math.round(t * 100) / 100, seconds: Math.round(seconds * 100) / 100, ...(heard !== undefined ? { heard } : {}) });
    t += seconds + 0.25;
  }
  writeAtomic(epFile(e, 'voice/timeline.json'), { voice: sr.voice, lines: timeline, seconds: t });
  patch(id, (x) => {
    const q = rec(x);
    q.spend.elevenChars += spent;
    if (spent) x.ledger.push({ at: now(), what: `voice: ElevenLabs characters (${spent})`, provider: 'elevenlabs', usd: 0, credits: spent, state: 'completed' });
    q.voice = { chars: (q.voice?.chars ?? 0) + spent, balanceBefore: null, balanceAfter: null, timeline: 'voice/timeline.json', files: timeline.map((l) => l.file) };
    q.files.voice = ['voice/timeline.json', ...(dry(x) ? [] : timeline.map((l) => l.file))];
    q.checks.voice = stageChecks(x, 'voice');
  });
  return true;
}

// ---------- the schedule (Facebook Graph + YouTube Data API through Zubi's Composio) ----------
/** The proposal at the gate: the time, and everything that will be posted. Nothing leaves the app here. */
async function runScheduleAsk(id: string): Promise<boolean> {
  const e = getEpisode(id)!, r = rec(e);
  if (!r.captions || !r.render?.final) throw new ReelError('The captions and the render come first.');
  const u = ownerOf(id) ?? '', free = slots(u, 14, id).filter((s) => !s.taken);
  const at = r.slot && free.some((s) => s.at === r.slot) ? r.slot : free[0]?.at ?? null;
  const missing = [!r.records?.videoUrl && 'the video’s temporary download link (file stage: records.videoUrl)', !r.covers?.facebook && 'the Facebook cover', !r.covers?.youtube && 'the YouTube thumbnail'].filter(Boolean) as string[];
  patch(id, (x) => {
    const q = rec(x); q.slot = at; x.wantSlot = at;
    q.reports.schedule = `Proposed: ${at ? `${slotLabel(at).label} (${slotLabel(at).us})` : 'no free slot in the next two weeks'}. ${(series().platforms ?? ['facebook', 'youtube']).join(' + ')}: the Facebook Page reel (scheduled, with the vertical cover) and YouTube (private until then, category ${series().youtube?.categoryId ?? '22'}, Hindi, not for kids, ${q.captions!.tags.length} tags, the thumbnail).${missing.length ? `\n\nMissing before it can be scheduled: ${missing.join('; ')}.` : ''}${q.dry ? '\n\nDry run: approving records what would be scheduled, and nothing is sent.' : ''}`;
    q.checks.schedule = [{ id: 'files', label: 'The video and covers are reachable', ok: !missing.length || !!q.dry, level: 'must', ...(missing.length ? { detail: missing.join('; ') } : {}) }];
  });
  return true;
}
const unix = (at: string) => Math.round(istToMs(at) / 1000);
/** One field of the series' own series.json (the playlist id once made). */
function setSeriesField(k: string, v: unknown) {
  const f = path.join(seriesDir(), 'series.json'), j = JSON.parse(fs.readFileSync(f, 'utf8'));
  j[k] = v; fs.writeFileSync(`${f}.tmp`, JSON.stringify(j, null, 1)); fs.renameSync(`${f}.tmp`, f);
}
const pyStr = (v: unknown) => JSON.stringify(String(v ?? ''));
/**
 * The sandbox's one result line, read from the raw output strings as Python printed them (valid JSON there): never by
 * un-escaping the whole answer, which broke on a value with a quote in it (Ep 5's YouTube settings, 7 Dec 2026).
 */
export function workbenchResult(r: unknown): any {
  const seen: unknown[] = [];
  const find = (v: unknown, depth: number): any => {
    if (depth > 8 || v == null) return undefined;
    if (typeof v === 'string') {
      for (const m of v.matchAll(/@@RESULT (\{[\s\S]*?\}) @@END/g)) { try { return JSON.parse(m[1]); } catch { /* a later match may be the whole line */ } }
      const t = v.trim();
      if ((t.startsWith('{') || t.startsWith('[')) && t.includes('@@RESULT')) { try { return find(JSON.parse(t), depth + 1); } catch { return undefined; } }
      return undefined;
    }
    if (typeof v === 'object') {
      if (seen.includes(v)) return undefined; seen.push(v);
      for (const x of Object.values(v as Record<string, unknown>)) { const f = find(x, depth + 1); if (f !== undefined) return f; }
    }
    return undefined;
  };
  return find(r, 0);
}
async function workbench(code: string, thought: string, ms = 200_000): Promise<any> {
  const r = await zubiComposio('COMPOSIO_REMOTE_WORKBENCH', { code_to_execute: code, thought }, ms);
  const out = workbenchResult(r);
  if (out === undefined) throw new ReelError(`Composio’s sandbox gave no result (${String((r as any)?.error ?? (r as any)?.data?.error ?? '').slice(0, 200) || 'no answer'}).`);
  return out;
}
/** Facebook: the Page's token is fetched inside the sandbox and never leaves it. */
function facebookCode(r: ShowcaseRecord, at: string): string {
  const sr = series(), c = r.captions!, cover = r.records?.coverFacebookUrl ?? '';
  return `import requests, json
page_id = ${pyStr(sr.facebookPage?.id)}
tok, after = None, None
for _ in range(10):
    args = {'fields': 'id,name,access_token', 'limit': 100}
    if after: args['after'] = after
    res, err = run_composio_tool('FACEBOOK_LIST_MANAGED_PAGES', args)
    if err: break
    d = res.get('data', {}) if isinstance(res, dict) else {}
    items = d.get('data', []) if isinstance(d, dict) else d
    for p in items or []:
        if str(p.get('id')) == page_id: tok = p.get('access_token')
    paging = d.get('paging', {}) if isinstance(d, dict) else {}
    after = (paging.get('cursors') or {}).get('after') if paging.get('next') else None
    if tok or not after: break
out = {}
if not tok:
    out = {'ok': False, 'error': 'the Page token was not found for this Page'}
else:
    g = 'https://graph.facebook.com/v21.0'
    v = requests.post(f'{g}/{page_id}/videos', data={'file_url': ${pyStr(r.records?.videoUrl)}, 'title': ${pyStr(c.facebookTitle)}, 'description': ${pyStr(c.facebookCaption)}, 'published': 'false', 'scheduled_publish_time': ${unix(at)}, 'access_token': tok}, timeout=170).json()
    vid = v.get('id')
    out = {'ok': bool(vid), 'video': vid, 'error': (v.get('error') or {}).get('message')}
    if vid and ${pyStr(cover)}:
        img = requests.get(${pyStr(cover)}, timeout=60).content
        t = requests.post(f'{g}/{vid}/thumbnails', data={'is_preferred': 'true', 'access_token': tok}, files={'source': ('cover.jpg', img, 'image/jpeg')}, timeout=60).json()
        out['thumbnail'] = True if t.get('success') else (t.get('error') or {}).get('message', 'not set')
        if t.get('success'):
            try:
                import io
                from PIL import Image, ImageChops, ImageStat
                th = requests.get(f'{g}/{vid}/thumbnails', params={'fields': 'uri,is_preferred', 'access_token': tok}, timeout=30).json()
                pref = [x for x in th.get('data', []) if x.get('is_preferred')]
                fb = Image.open(io.BytesIO(requests.get(pref[0]['uri'], timeout=60).content)).convert('RGB')
                ours = Image.open(io.BytesIO(img)).convert('RGB')
                diff = sum(ImageStat.Stat(ImageChops.difference(ours.resize((108, 192)), fb.resize((108, 192)))).mean) / 3
                out['thumbnailCheck'] = f'{fb.size[0]}x{fb.size[1]}, difference {diff:.1f} of 255'
            except Exception as ex:
                out['thumbnailCheck'] = f'not read back: {str(ex)[:120]}'
tok = None
print('@@RESULT ' + json.dumps(out) + ' @@END')`;
}
function youtubeCode(r: ShowcaseRecord, at: string, step: 'download' | 'upload' | 'settings' | 'playlist', video = '', o: { unlisted?: boolean; playlist?: string } = {}): string {
  const sr = series(), c = r.captions!, y = sr.youtube ?? {};
  if (step === 'playlist') return `import json
pid = ${pyStr(o.playlist ?? '')}
out = {'ok': False}
if not pid:
    res, err = proxy_execute('POST', 'https://www.googleapis.com/youtube/v3/playlists', 'youtube', query_params={'part': 'snippet,status'}, body={'snippet': {'title': ${pyStr(y.playlistTitle ?? `${sr.name}: every plugin`)}, 'description': ${pyStr(`${sr.name} (${sr.handle}): every episode, one trending faceless format and the Claude plugin that makes it.`)}, 'defaultLanguage': 'hi'}, 'status': {'privacyStatus': 'public'}})
    d = res.get('data', res) if isinstance(res, dict) else {}
    pid = (d or {}).get('id') if not err else None
    out['created'] = bool(pid)
    if err: out['error'] = str(err)[:200]
if pid:
    res, err = proxy_execute('POST', 'https://www.googleapis.com/youtube/v3/playlistItems', 'youtube', query_params={'part': 'snippet'}, body={'snippet': {'playlistId': pid, 'resourceId': {'kind': 'youtube#video', 'videoId': ${pyStr(video)}}}})
    out = {**out, 'ok': not err, 'playlist': pid, 'error': str(err)[:200] if err else None}
print('@@RESULT ' + json.dumps(out) + ' @@END')`;
  const pub = new Date(istToMs(at)).toISOString().replace(/\.\d+Z$/, 'Z');
  if (step === 'download') return `import requests, json, os
p = '/home/user/showcase-ep.mp4'
with requests.get(${pyStr(r.records?.videoUrl)}, stream=True, timeout=170) as s:
    s.raise_for_status()
    with open(p, 'wb') as f:
        for ch in s.iter_content(1 << 20): f.write(ch)
print('@@RESULT ' + json.dumps({'ok': True, 'bytes': os.path.getsize(p)}) + ' @@END')`;
  if (step === 'upload') return `import json
up, err = upload_local_file('/home/user/showcase-ep.mp4')
out = {'ok': False, 'error': str(err)[:200]}
if not err:
    key = (up.get('data') or up).get('s3key') if isinstance(up, dict) else None
    res, err = run_composio_tool('YOUTUBE_MULTIPART_UPLOAD_VIDEO', {'title': ${pyStr(c.youtubeTitle)}, 'description': ${pyStr(c.youtubeDescription)}, 'categoryId': ${pyStr(y.categoryId ?? '22')}, 'privacyStatus': ${pyStr(o.unlisted ? 'unlisted' : 'private')}, 'tags': ${JSON.stringify(c.tags)}, 'videoFile': {'name': 'episode.mp4', 'mimetype': 'video/mp4', 's3key': key}})
    d = (res or {}).get('data', {}) if isinstance(res, dict) else {}
    vid = d.get('id') or (d.get('response_data') or {}).get('id') or (d.get('video') or {}).get('id')
    out = {'ok': bool(vid) and not err, 'video': vid, 'error': str(err)[:200] if err else None}
print('@@RESULT ' + json.dumps(out) + ' @@END')`;
  return `import json
body = {'id': ${pyStr(video)}, 'snippet': {'title': ${pyStr(c.youtubeTitle)}, 'description': ${pyStr(c.youtubeDescription)}, 'categoryId': ${pyStr(y.categoryId ?? '22')}, 'tags': ${JSON.stringify(c.tags)}, 'defaultLanguage': ${pyStr(y.defaultLanguage ?? 'hi')}, 'defaultAudioLanguage': ${pyStr(y.defaultAudioLanguage ?? 'hi')}}, 'status': {${o.unlisted ? `'privacyStatus': 'unlisted'` : `'privacyStatus': 'private', 'publishAt': ${pyStr(pub)}`}, 'selfDeclaredMadeForKids': ${y.madeForKids ? 'True' : 'False'}, 'license': 'youtube', 'embeddable': True, 'publicStatsViewable': True, 'containsSyntheticMedia': False}}
res, err = proxy_execute('PUT', 'https://www.googleapis.com/youtube/v3/videos', 'youtube', query_params={'part': 'snippet,status'}, body=body)
extras = 'set'
if err:
    for k in ('containsSyntheticMedia', 'publicStatsViewable', 'license', 'embeddable'): body['status'].pop(k, None)
    res, err = proxy_execute('PUT', 'https://www.googleapis.com/youtube/v3/videos', 'youtube', query_params={'part': 'snippet,status'}, body=body)
    extras = 'refused by YouTube, set without them'
out = {'ok': not err, 'error': str(err)[:200] if err else None, 'extras': extras}
if not err:
    p, perr = proxy_execute('PUT', 'https://www.googleapis.com/youtube/v3/videos', 'youtube', query_params={'part': 'paidProductPlacementDetails'}, body={'id': ${pyStr(video)}, 'paidProductPlacementDetails': {'hasPaidProductPlacement': False}})
    out['paidPromotion'] = 'No' if not perr else str(perr)[:120]
if not err and ${pyStr(r.records?.coverYoutubeUrl ?? '')}:
    t, terr = run_composio_tool('YOUTUBE_UPDATE_THUMBNAIL', {'videoId': ${pyStr(video)}, 'thumbnailUrl': ${pyStr(r.records?.coverYoutubeUrl ?? '')}})
    out['thumbnail'] = 'set' if not terr else str(terr)[:160]
print('@@RESULT ' + json.dumps(out) + ' @@END')`;
}
/** After the owner approved the time: Facebook, then YouTube. A platform already scheduled is never done twice. */
async function runSchedule(id: string, signal: AbortSignal): Promise<'approved'> {
  const e = getEpisode(id)!, r = rec(e), at = r.slot;
  if (!at) throw new ReelError('Pick the posting time first.');
  if (istToMs(at) < Date.now() + 20 * 60_000) throw new ReelError('That time is too close or past: pick another.');
  const platforms = series().platforms ?? ['facebook', 'youtube'];
  if (r.dry) {
    patch(id, (x) => { const q = rec(x); q.posts = { ...(platforms.includes('facebook') ? { facebook: { video: 'dry', at } } : {}), ...(platforms.includes('youtube') ? { youtube: { id: 'dry', at, ...(series().youtube?.pinBeforePublic ? { unlisted: true } : {}) } } : {}) }; q.reports.schedule = `${q.reports.schedule ?? ''}\n\n[dry] Nothing was sent. Would schedule ${platforms.join(' + ')} at ${slotLabel(at).label}.`; });
    return 'approved';
  }
  if (!r.records?.videoUrl) throw new ReelError('The video’s download link is missing (the file stage gives it).');
  await wakeApps(signal);
  if (platforms.includes('facebook') && !r.posts?.facebook?.video) {
    say(id, 'schedule', 'Facebook: uploading and scheduling the reel');
    const f = await workbench(facebookCode(r, at), 'Schedule the approved episode on the owner’s Facebook Page (approved in HeyZubi).');
    if (!f.ok) throw new ReelError(`Facebook: ${f.error ?? 'not scheduled'}`);
    patch(id, (x) => { const q = rec(x); q.posts = { ...q.posts, facebook: { video: String(f.video), at } }; });
    log(id, 'schedule', 'info', `Facebook scheduled (video ${f.video}); cover: ${f.thumbnail ?? 'none given'}${f.thumbnailCheck ? ` (read back: ${f.thumbnailCheck})` : ''}`);
  }
  // YouTube in three parts, each recorded, so Run again picks up where it stopped and never uploads twice
  if (platforms.includes('youtube') && !getEpisode(id)!.showcase!.posts?.youtube?.id) {
    say(id, 'schedule', 'YouTube: fetching the video into Composio’s sandbox');
    const d = await workbench(youtubeCode(r, at, 'download'), 'Fetch the approved episode video for its YouTube upload.');
    if (!d.ok) throw new ReelError(`YouTube: the video couldn’t be fetched (${d.error ?? ''})`);
    const unlisted = !!series().youtube?.pinBeforePublic;
    say(id, 'schedule', `YouTube: uploading (${unlisted ? 'unlisted, for the pin-before-public test' : 'private'})`);
    const u = await workbench(youtubeCode(r, at, 'upload', '', { unlisted }), `Upload the approved episode to the owner’s YouTube channel as ${unlisted ? 'unlisted' : 'private'}.`);
    if (!u.ok || !u.video) throw new ReelError(`YouTube: ${u.error ?? 'the upload gave no video id'}. Look in YouTube Studio before trying again, so it isn’t uploaded twice.`);
    patch(id, (x) => { const q = rec(x); q.posts = { ...q.posts, youtube: { id: String(u.video), at, ...(unlisted ? { unlisted: true } : {}) } }; });
  }
  const yt = getEpisode(id)!.showcase!.posts?.youtube;
  if (platforms.includes('youtube') && yt?.id && !yt.set) {
    const unlisted = !!yt.unlisted, vid = String(yt.id);
    say(id, 'schedule', 'YouTube: the publish time, language, tags, licence, embedding, altered content and thumbnail');
    const s = await workbench(youtubeCode(r, at, 'settings', vid, { unlisted }), 'Set the approved publish time and settings of the uploaded episode.');
    if (!s.ok) throw new ReelError(`YouTube: uploaded (${vid}, ${unlisted ? 'unlisted' : 'private'}) but its settings didn’t take: ${s.error ?? ''}. Press Run again, or set them in YouTube Studio.`);
    patch(id, (x) => { const q = rec(x); if (q.posts?.youtube) q.posts.youtube.set = true; });
    log(id, 'schedule', 'info', `YouTube ${unlisted ? 'uploaded unlisted (the Studio pass pins the comment, then schedules it; the box makes sure 60 min before the slot)' : 'scheduled'} (${vid}); thumbnail: ${s.thumbnail ?? 'none given'}; licence, embedding, stats, altered content: ${s.extras}; paid promotion: ${s.paidPromotion ?? 'not set'}`);
  }
  const yp = getEpisode(id)!.showcase!.posts?.youtube;
  if (platforms.includes('youtube') && yp?.id && yp.set && !yp.playlist) {
    // the series playlist: made once, its id kept in series.json
    try {
      say(id, 'schedule', 'YouTube: adding it to the series playlist');
      const pl = await workbench(youtubeCode(r, at, 'playlist', String(yp.id), { playlist: series().youtubePlaylist ?? '' }), 'Add the uploaded episode to the series playlist (made once if missing).');
      if (pl.playlist && pl.playlist !== series().youtubePlaylist) setSeriesField('youtubePlaylist', pl.playlist);
      if (pl.ok && pl.playlist) patch(id, (x) => { const q = rec(x); if (q.posts?.youtube) q.posts.youtube.playlist = pl.playlist; });
      log(id, 'schedule', pl.ok ? 'info' : 'error', pl.ok ? `Added to the playlist ${pl.playlist}${pl.created ? ' (made now)' : ''}` : `Playlist not set: ${pl.error ?? 'no answer'}`);
    } catch (err) { log(id, 'schedule', 'error', `Playlist not set: ${(err as Error).message}`); }
  }
  return 'approved';
}

// ---------- the follow-ups: the pinned comment and the 24 h check, as PC jobs at their time ----------
async function runFollowup(id: string): Promise<boolean> {
  const e = getEpisode(id)!, r = rec(e), sr = series();
  const at = r.posts?.youtube?.at ?? r.posts?.facebook?.at ?? r.slot;
  if (!at) throw new ReelError('Nothing is scheduled yet.');
  const t = istToMs(at), tasks: ShowcaseTask[] = [];
  // the Studio pass first (right after the upload), then the box's guard an hour before the slot when the video went up unlisted
  if (r.posts?.youtube?.id) tasks.push({ kind: 'studio', due: Date.now(), state: 'waiting' });
  if (r.posts?.youtube?.unlisted) tasks.push({ kind: 'publishguard', due: t - 60 * 60_000, state: 'waiting' });
  if (r.posts?.youtube?.id) tasks.push({ kind: 'pin', due: t + (sr.commentOffsetMin ?? 10) * 60_000, state: 'waiting' });
  tasks.push({ kind: 'perf', due: t + (sr.perfCheckHours ?? 24) * 3600_000, state: 'waiting' });
  tasks.push({ kind: 'perf7', due: t + 7 * 24 * 3600_000, state: 'waiting' });
  if (r.records?.videoUrl) tasks.push({ kind: 'unshare', due: Math.min(t, Date.now() + 60 * 60_000), state: 'waiting' });
  patch(id, (x) => { const q = rec(x); const old = new Map(q.tasks.map((k) => [k.kind, k])); q.tasks = tasks.map((k) => (old.get(k.kind)?.state === 'done' ? old.get(k.kind)! : k)); q.reports.followup = q.tasks.map((k) => `${k.kind}: ${new Date(k.due).toLocaleString('en-GB', { timeZone: 'Asia/Kolkata' })} IST (${k.state})`).join('\n'); });
  return true;
}
/** Every minute: a follow-up that is due becomes a PC job, and a finished one is noted. */
export function tickFollowups() {
  for (const e of allEpisodes().filter((x) => isShowcase(x) && !x.archived && x.showcase?.tasks.length)) inSeries(seriesOf(e), () => {
    const r = rec(e), sid = seriesOf(e);
    // the box's own safety net first: a PC job that is still out (the Studio pass with the PC off) must never hold it back
    const guard = r.tasks.find((t) => t.kind === 'publishguard');
    if (guard?.state === 'waiting' && guard.due <= Date.now()) guardPublish(e.id);
    for (const t of r.tasks) {
      const name = jobName(e.num, 'followup', t.kind);
      if (t.kind === 'publishguard') continue;
      if (t.state === 'sent') {
        const res = readJson<JobResult>(path.join(jobsDir(sid), `${name}.result.json`));
        if (!res || res.id !== t.job) return; // still out: the next one waits (one job per episode at a time)
        fs.renameSync(path.join(jobsDir(sid), `${name}.result.json`), path.join(jobsDir(sid), `${name}.result-done.json`));
        patch(e.id, (x) => { const k = rec(x).tasks.find((q) => q.kind === t.kind); if (k) { k.state = res.status === 'done' ? 'done' : 'failed'; k.note = String(res.report ?? res.error ?? '').slice(0, 600); k.at = now(); } });
        // the 24 h and 7-day reads: kept on the episode, one line in the series' breakouts, and their changes feed the next script and captions
        const pr = (res.record as Record<string, unknown> | undefined)?.perf as PerfRead | undefined;
        if ((t.kind === 'perf' || t.kind === 'perf7') && pr && typeof pr === 'object') {
          const read: PerfRead = { at: String(pr.at ?? new Date().toISOString()), ...(pr.youtube ? { youtube: pr.youtube } : {}), ...(pr.facebook ? { facebook: pr.facebook } : {}), next: Array.isArray(pr.next) ? pr.next.map(String).filter(Boolean).slice(0, 3) : [] };
          patch(e.id, (x) => { const q = rec(x); q.perf = { ...(q.perf ?? {}), [t.kind]: read }; });
          const y = read.youtube ?? {};
          try { fs.appendFileSync(path.join(seriesDir(), 'breakouts.md'), `\n- ep${two(e.num)} ${t.kind === 'perf' ? '24 h' : '7 days'} (${read.at.slice(0, 10)}): YouTube ${y.impressions ?? '?'} impressions, CTR ${y.ctr ?? '?'}%, ${y.views ?? '?'} views, AVD ${y.avd ?? '?'} (${y.avgPct ?? '?'}%), biggest drop ${y.dropAt ?? '?'}${y.dropLine ? ` (line ${y.dropLine})` : ''}; Facebook ${read.facebook?.plays ?? '?'} plays. Next: ${read.next.join(' / ') || 'none given'}\n`); } catch { /* the series folder is read-only here */ }
        }
        // the Studio pass may have made the series playlist (the API couldn't): kept once for every later episode
        const pl = String((res.record as Record<string, unknown> | undefined)?.youtubePlaylist ?? '');
        if (t.kind === 'studio' && /^PL[\w-]{8,}$/.test(pl)) {
          if (pl !== series().youtubePlaylist) setSeriesField('youtubePlaylist', pl);
          patch(e.id, (x) => { const q = rec(x); if (q.posts?.youtube) q.posts.youtube.playlist = pl; });
        }
        log(e.id, 'followup', res.status === 'done' ? 'info' : 'error', `${t.kind}: ${res.status}${res.report ? `: ${String(res.report).slice(0, 300)}` : ''}`);
        return;
      }
      if (t.state === 'waiting' && t.due <= Date.now() && !isRunning(e.id)) {
        const job = writeJob(e, 'followup', { task: t });
        patch(e.id, (x) => { const k = rec(x).tasks.find((q) => q.kind === t.kind); if (k) { k.state = 'sent'; k.job = job.id; k.at = now(); } });
        return;
      }
    }
  });
}
/** An hour before the slot: a video that went up unlisted for the pin test is made private and scheduled at the slot (the same PUT the Studio pass makes in Studio, so doing it twice is harmless). */
function guardPublish(id: string) {
  const e = getEpisode(id)!, r = rec(e), video = r.posts?.youtube?.id, at = r.posts?.youtube?.at ?? r.slot;
  patch(id, (x) => { const k = rec(x).tasks.find((q) => q.kind === 'publishguard'); if (k) { k.state = 'sent'; k.at = now(); } });
  const done = (ok: boolean, note: string) => { patch(id, (x) => { const k = rec(x).tasks.find((q) => q.kind === 'publishguard'); if (k) { k.state = ok ? 'done' : 'failed'; k.note = note; k.at = now(); } }); log(id, 'followup', ok ? 'info' : 'error', `Publish guard: ${note}`); };
  if (r.dry || !video || video === 'dry' || !at) return done(true, 'nothing to do (dry or no video)');
  void (async () => {
    try {
      const s = await workbench(youtubeCode(r, at, 'settings', video), 'Make sure the approved episode is private and scheduled at its approved time (the pin-before-public test’s safety net).');
      done(!!s.ok, s.ok ? `private and scheduled at ${at} IST (${s.extras})` : `not set: ${s.error ?? 'no answer'}. Set the schedule in YouTube Studio now.`);
    } catch (err) { done(false, `${(err as Error).message}. Set the schedule in YouTube Studio now.`); }
  })();
}
export function initShowcase() {
  if (process.env.HEYZUBI_NO_SCHEDULER) return;
  setInterval(() => { try { tickFollowups(); } catch (err) { console.warn('[showcase] follow-ups:', (err as Error).message); } }, 60_000).unref?.();
}

// ---------- checks ----------
/**
 * A record field as HeyZubi reads it, whatever shape the PC gave (Ep 5's plugin came back as the ZIP's path alone): the
 * missing parts come from the plan and the report, and what the owner already decided in it is kept.
 */
export function normalise(k: string, v: any, r: ShowcaseRecord, report: string): any {
  const str = typeof v === 'string' ? v : '';
  switch (k) {
    case 'plugin': { const o = str ? (/\.zip$/i.test(str) ? { zip: str } : { folder: str }) : { ...(v ?? {}) }; return { name: r.plan?.pluginName ?? '', command: r.plan?.command ?? '', ...o, validated: typeof o.validated === 'boolean' ? o.validated : /plugin validate[^.]*pass/i.test(report) }; }
    case 'reference': return { ...r.reference, ...(str ? { blueprint: str } : v ?? {}) };
    case 'testrun': return str ? { video: str } : v;
    case 'render': return { rounds: r.render?.rounds ?? [], ...(str ? { final: str } : v ?? {}) };
    case 'page': return str ? { url: str } : v;
    case 'voice': return str ? { timeline: str } : v;
    case 'candidates': return Array.isArray(v) ? v : Array.isArray(v?.candidates) ? v.candidates : v && typeof v === 'object' ? Object.values(v) : [];
    default: return v;
  }
}
export function stageChecks(e: Episode, stage: StageId): Check[] {
  const r = rec(e), c = (id: string, label: string, ok: boolean, level: 'must' | 'should' = 'must', detail?: string): Check => ({ id, label, ok, level, ...(detail ? { detail } : {}) });
  const capOk = r.spend.kieCredits <= r.caps.kieCredits && r.spend.elevenChars <= r.caps.elevenChars;
  const spendCheck = c('cap', 'Spent inside the caps you set', capOk || !!r.dry, 'must', `${r.spend.kieCredits} of ${r.caps.kieCredits} kie credits, ${r.spend.elevenChars} of ${r.caps.elevenChars} ElevenLabs characters`);
  switch (stage) {
    case 'reference': return [c('blueprint', 'The blueprint is written', !!r.reference.blueprint), c('case', 'The case-study channel is named', !!r.caseStudy, 'should')];
    case 'channel': return [c('n', '2 or 3 candidates', r.candidates.length >= 2 && r.candidates.length <= 3, 'should', `${r.candidates.length}`), c('numbers', 'Every candidate has dated numbers', r.candidates.length > 0 && r.candidates.every((x) => x.views !== undefined && !!x.numbersAsOf)), c('rec', 'One is recommended', r.candidates.some((x) => x.recommended), 'should')];
    case 'plan': return r.plan ? [c('cmd', 'The command is /<name>:make', /^\/[a-z0-9-]+:make$/.test(r.plan.command)), c('new', 'A plugin we haven’t made', !series().history.some((h) => h.plugin?.toLowerCase() === r.plan!.pluginName.toLowerCase())), c('topics', '3 to 5 test-video topics', r.plan.topics.length >= 3 && r.plan.topics.length <= 5, 'should')] : [];
    case 'plugin': return [c('validated', 'claude plugin validate passed', !!r.plugin?.validated), c('zip', 'The ZIP is built', !!r.plugin?.zip)];
    case 'testrun': return [c('video', 'The test video is there', !!r.testrun?.video), c('report', 'REPORT.md is there', !!r.testrun?.report, 'should'), spendCheck];
    case 'script': { const p = r.script ? scriptProblems(r.script, r) : ['no script']; const must = p.filter((x) => !x.startsWith('~')), should = p.filter((x) => x.startsWith('~')).map((x) => x.slice(1)); const ip = r.script ? introProblems(r.script) : []; return [c('rules', 'The series’ rules and the pronunciation guide', !must.length, 'must', must.slice(0, 6).join('; ')), c('intro', 'The first 30 s: goal, problem, solution and the end reward', !ip.length, r.script?.intro ? 'must' : 'should', ip.join('; ')), c('length', 'Seven to eight minutes', !should.length, 'should', should.join('; '))]; }
    case 'voice': return [c('timeline', 'timeline.json is written', !!r.voice?.timeline), spendCheck];
    case 'render': return [c('final', 'The final render is there', !!r.render?.final), c('preview', 'A 720p preview', !!r.render?.preview, 'should')];
    case 'covers': {
      const v = r.covers?.variants ?? [], st = r.covers?.styles ?? [], keys = st.map(styleKey), used = new Set(usedCoverStyles(e).map(styleKey));
      const reused = st.filter((x) => used.has(styleKey(x))).map((x) => x.name || x.ref || x.creator);
      return [c('yt', 'The YouTube thumbnail', !!r.covers?.youtube), c('three', '3 thumbnails for the A/B test', v.length === 3, 'must', `${v.length}`),
        c('main', 'The main thumbnail is one of the 3', !v.length || v.includes(r.covers?.youtube ?? '')),
        c('styles', '3 different gallery styles, 3 creators', st.length === 3 && new Set(keys).size === 3 && new Set(st.map((x) => x.creator.toLowerCase())).size === 3, 'must', st.map((x) => `${x.creator}${x.name ? ` (${x.name})` : ''}`).join(', ')),
        c('fresh', 'No style an earlier episode used', !reused.length, 'must', reused.join(', ')),
        c('compare', 'A sheet next to the references', !!r.covers?.compare, 'should'),
        c('ytsize', 'Each thumbnail 1280x720, under 2 MB', v.length > 0 && v.every((f) => sizeOk(e, f, 1280, 720) && fileKb(e, f) < 2048), 'must', v.filter((f) => !sizeOk(e, f, 1280, 720) || fileKb(e, f) >= 2048).map((f) => `${path.basename(f)} ${imageSize(e, f)?.join('x') ?? 'unreadable'}`).join(', ')),
        c('fb', 'The vertical Facebook cover', !!r.covers?.facebook),
        c('fbsize', 'The Facebook cover is 1080x1920', !r.covers?.facebook || sizeOk(e, r.covers.facebook, 1080, 1920), 'must', r.covers?.facebook ? imageSize(e, r.covers.facebook)?.join('x') ?? 'unreadable' : ''), spendCheck];
    }
    case 'captions': { const camp = `ep${two(e.num)}_${(r.plan?.slug ?? '').replace(/-/g, '_')}`, p = r.captions ? captionProblems(r.captions, r, camp) : ['no captions']; const must = p.filter((x) => !x.startsWith('~')), should = p.filter((x) => x.startsWith('~')).map((x) => x.slice(1)); return [c('rules', 'SEO v3 and the caption rules', !must.length, 'must', must.join('; ')), c('should', 'Chapters and the searched phrase', !should.length, 'should', should.join('; '))]; }
    case 'page': return [c('url', 'The page link', !!r.page?.url), c('draft', 'Drafts only until you press Publish', !r.page?.published || !!r.decisions.page)];
    case 'file': return [c('sheet', 'The Sheet row', !!r.records?.sheetRow, 'should'), c('notion', 'The Notion row', !!r.records?.notion, 'should'), c('video', 'The video’s temporary link for the schedule', !!r.records?.videoUrl || !!r.dry)];
    default: return [];
  }
}

// ---------- the stage runners and the owner's decisions ----------
type Run = (id: string, signal: AbortSignal, opts: Record<string, any>) => Promise<boolean | 'approved'>;
const BOX_RUN: Partial<Record<StageId, Run>> = {
  plan: (id, s) => runPlan(id, s), script: (id, s) => runScript(id, s), captions: (id, s) => runCaptions(id, s), voice: (id, s) => runVoice(id, s),
  schedule: (id, s, o) => (o.go ? runSchedule(id, s) : runScheduleAsk(id)), followup: (id) => runFollowup(id),
};
/** The run of a showcase stage: on the box, or a job for the PC (page publishing is the PC's second phase). */
export function showcaseRun(stage: StageId): Run | undefined {
  if (!SHOWCASE_STAGES.includes(stage)) return undefined;
  return async (id, signal, opts) => {
    if (runsOn(stage) === 'box' && BOX_RUN[stage]) return BOX_RUN[stage]!(id, signal, opts);
    await pcStage(id, stage, signal, { phase: opts.phase ?? (stage === 'page' ? 'draft' : undefined), attach: !!opts.attach });
    return opts.phase === 'publish' ? 'approved' : true;
  };
}
/** The owner's decision at a showcase gate; it becomes the next job's input. */
export function showcaseApprove(id: string, stage: StageId, b: Record<string, any>) {
  const e = getEpisode(id)!, r = rec(e), words = String(b.words ?? '').trim().slice(0, 300);
  const bad = (r.checks[stage] ?? []).filter((x) => !x.ok && x.level === 'must');
  if (bad.length && !b.anyway) throw new ReelError(`${bad.map((x) => `${x.label}${x.detail ? ` (${x.detail})` : ''}`).join('; ')}. Fix it, or approve anyway.`);
  const decide = (text: string, pick?: string) => patch(id, (x) => { rec(x).decisions[stage] = { at: now(), words: text, ...(pick !== undefined ? { pick } : {}) }; });
  switch (stage) {
    case 'channel': {
      const i = Number(b.pick), c = r.candidates[i] ?? r.candidates.find((x) => x.name === b.pick);
      if (!c) throw new ReelError('Pick one of the channels.');
      patch(id, (x) => { rec(x).featured = c.name; });
      decide(words || `Featured channel: ${c.name}`, c.name);
      return finish(id, stage, words || `Featured channel: ${c.name}`);
    }
    case 'plan': {
      const k = Number(b.kieCredits), ch = Number(b.elevenChars);
      if (!(Number.isFinite(k) && Number.isFinite(ch) && k >= 0 && k <= 5000 && ch >= 0 && ch <= 100_000) || b.kieCredits === undefined || b.elevenChars === undefined) throw new ReelError('Set what this episode may spend: kie credits and ElevenLabs characters.');
      const t = b.topic === undefined ? r.plan?.recommended ?? 0 : Number(b.topic), topic = r.plan?.topics[t]?.title;
      if (!topic) throw new ReelError('Pick the test-video topic.');
      patch(id, (x) => { const q = rec(x); q.caps = { kieCredits: k, elevenChars: ch }; q.plan!.topic = topic; });
      decide(words || `Plan: ${r.plan!.pluginName}, test video “${topic}”; up to ${k} kie credits and ${ch} ElevenLabs characters`, topic);
      return finish(id, stage, words || `${r.plan!.pluginName}, “${topic}”, up to ${k} kie credits and ${ch} ElevenLabs characters`);
    }
    case 'script': patch(id, (x) => { rec(x).script!.approvedAt = now(); }); break;
    case 'page': {
      // "Publish both": the PC publishes the drafts it built (its second phase); then the stage is done
      if (b.publish !== true) throw new ReelError('Say Publish both to publish the page and the thank-you page.');
      decide(words || 'Publish both');
      patch(id, (x) => { x.stages.page.status = 'ready'; });
      log(id, 'page', 'approve', words || 'Publish both');
      void start(id, 'page', { phase: 'publish' }).catch((err) => log(id, 'page', 'error', (err as Error).message));
      return;
    }
    case 'schedule': {
      if (b.confirm !== true) throw new ReelError('Confirm the time and what will be posted.');
      const at = String(b.slot ?? r.slot ?? ''), u = ownerOf(id) ?? '';
      if (!slots(u, 20, id).some((s) => s.at === at && !s.taken)) throw new ReelError('That time is taken or past.');
      patch(id, (x) => { const q = rec(x); q.slot = at; x.wantSlot = at; x.stages.schedule.status = 'ready'; });
      decide(words || `Time approved: ${slotLabel(at).label}`, at);
      log(id, 'schedule', 'approve', words || `Time approved: ${slotLabel(at).label}`);
      void start(id, 'schedule', { go: true }).catch((err) => log(id, 'schedule', 'error', (err as Error).message));
      return;
    }
  }
  decide(words || 'Approved');
  return finish(id, stage, words || 'Approved');
}
/**
 * The owner's notes on a stage: they go to the stage that must change (the render's notes may go back to the build or
 * the voice), which runs again with them; what came after it is out of date.
 */
export async function showcaseNotes(id: string, at: StageId, text: string, to?: StageId) {
  const e = getEpisode(id)!, list = e.stageList ?? [];
  const target = to && list.includes(to) && list.indexOf(to) <= list.indexOf(at) ? to : at;
  if (!text.trim()) throw new ReelError('Write the notes first.');
  if (isRunning(id)) throw new ReelError('Wait for the running stage to finish.');
  patch(id, (x) => {
    const q = rec(x); q.notes[target] = [...(q.notes[target] ?? []), text.trim().slice(0, 2000)];
    if (at === 'render') q.render = { ...(q.render ?? {}), rounds: [...(q.render?.rounds ?? []), { at: now(), notes: text.trim().slice(0, 2000), to: target }] };
    cascade(x, target);
    if (['needs_you', 'done', 'failed', 'stale'].includes(x.stages[target].status)) x.stages[target].status = 'ready';
  });
  log(id, at, 'change', `Notes${target !== at ? ` for the ${target} stage` : ''}: ${text.trim().slice(0, 400)}`);
  await start(id, target);
}
/** The owner's own edits while a stage waits for them: script lines, the captions; the dry switch and the caps. */
export function showcaseEdit(id: string, b: Record<string, any>) {
  if (isRunning(id) && (b.dry !== undefined || b.lines || b.captions)) throw new ReelError('Wait for the running stage to finish.');
  patch(id, (x) => {
    const q = rec(x);
    if (Array.isArray(b.lines)) {
      if (x.stages.script.status !== 'needs_you' || !q.script) throw new ReelError('The script is approved. Send notes to change it.');
      const S = (v: unknown, n: number) => String(v ?? '').slice(0, n);
      q.script.lines = (b.lines as any[]).slice(0, 400).map((l, i): ShowcaseLine => ({ n: i + 1, chapter: S(l.chapter, 80), hindi: S(l.hindi, 1200), onScreen: S(l.onScreen, 300) }));
      q.checks.script = stageChecks(x, 'script');
    }
    if (b.captions && typeof b.captions === 'object') {
      if (x.stages.captions.status !== 'needs_you' || !q.captions) throw new ReelError('The captions are approved. Send notes to change them.');
      for (const k of ['youtubeTitle', 'youtubeDescription', 'facebookTitle', 'facebookCaption', 'pinnedComment'] as const) if (b.captions[k] !== undefined) (q.captions as any)[k] = String(b.captions[k]).slice(0, 5000);
      if (Array.isArray(b.captions.tags)) q.captions.tags = b.captions.tags.map((t: unknown) => String(t).slice(0, 60).trim()).filter(Boolean).slice(0, 20);
      q.checks.captions = stageChecks(x, 'captions');
    }
    // the owner picks the YouTube thumbnail from the variants the covers step holds (until it is scheduled)
    if (b.coverYoutube !== undefined) {
      const f = String(b.coverYoutube);
      if (!(q.files.covers ?? []).includes(f) || !/\.(jpe?g|png)$/i.test(f)) throw new ReelError('That picture isn’t one of this episode’s covers.');
      if (x.stages.schedule.status === 'done') throw new ReelError('It is scheduled already.');
      q.covers = { ...q.covers, youtube: f };
      q.checks.covers = stageChecks(x, 'covers');
    }
    if (b.dry !== undefined) q.dry = !!b.dry;
    if (b.caps && typeof b.caps === 'object') { const k = Number(b.caps.kieCredits), c = Number(b.caps.elevenChars); if (k >= q.spend.kieCredits && c >= q.spend.elevenChars && k <= 5000 && c <= 100_000) q.caps = { kieCredits: k, elevenChars: c }; else throw new ReelError('A cap is at least what is spent already, and at most 5000 credits or 100000 characters.'); }
  });
}
/** After a restart: a stage waiting for the PC goes on waiting for the same job; anything else says so. */
export function resumeShowcase(e: Episode, s: StageId) {
  const j = e.showcase?.jobs[s];
  if (runsOn(s) === 'pc' && j && ['pending', 'taken'].includes(j.state)) {
    patch(e.id, (x) => { x.stages[s].status = 'ready'; delete x.stages[s].error; });
    void start(e.id, s, { attach: true, ...(j.phase ? { phase: j.phase } : {}) }).catch((err) => console.warn('[showcase] resume:', (err as Error).message));
    return;
  }
  patch(e.id, (x) => { x.stages[s].status = 'failed'; x.stages[s].error = 'HeyZubi restarted while this was working. Press Run again.'; delete x.stages[s].progress; });
}
