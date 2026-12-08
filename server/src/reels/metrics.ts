// Leo reels' numbers for the Notion log "Published posts" (Murtaza, 25 Nov 2026 "Yes, set it up"; moved onto hermes-box
// 8 Dec 2026: "Create this on hermes-box, let scheduled task run on hermes", then "Own Notion key"). Twice a day
// (jobs.ts) it reads the Notion rows, works out the plan below and writes it with the owner's own Notion integration
// key (Connections), which is shared with that one database only. The tool reel_numbers_plan gives Zubi the same plan.
// Everything here is read-only: Business Suite's published list, the Instagram and Facebook reels pages, and this app's
// own Leo schedule. Nothing is clicked or typed on Meta; the page is only navigated, scrolled and read.
import { accounts, postingBusy, withReadTab } from './poster.js';
import { allEpisodes, getKey, seriesOf } from './store.js';

const COLS = ['Reach', 'Views', 'Viewers', 'Follows', 'Interactions', 'Likes and reactions', 'Comments', 'Shares', 'Saves',
  'Link clicks', 'Watch time', 'Video average play time', '3-second views', 'Approximate in-stream ad earnings'];
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const DATE = /^([0-9]{1,2}) ([A-Z][a-z]+)(?: ([0-9]{4}))?,? ([0-9]{2}):([0-9]{2})$/;
const IST_MS = 5.5 * 3600_000;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export interface Read { platform: 'Instagram' | 'Facebook'; caption: string; published_ist: string; hours_live: number; reach: number | null; views: number | null; viewers: number | null; follows: number | null; likes: number | null; comments: number | null; shares: number | null; saves: number | null; average_play: string | null; url?: string }

function parseDate(s: string | undefined): string | null {
  const m = DATE.exec(s ?? '');
  if (!m || MONTHS.indexOf(m[2]) < 0) return null;
  const iso = (y: number) => `${y}-${String(MONTHS.indexOf(m[2]) + 1).padStart(2, '0')}-${m[1].padStart(2, '0')}T${m[4]}:${m[5]}`;
  let y = m[3] ? Number(m[3]) : new Date().getFullYear();
  if (!m[3] && Date.parse(`${iso(y)}:00+05:30`) > Date.now() + 86400000) y -= 1;
  return iso(y);
}
// A plain whole number only: "1.2K", "--" or anything else is null, so nothing is guessed.
const num = (s: string | undefined) => (/^[0-9]{1,3}(,[0-9]{3})*$|^[0-9]+$/.test(s ?? '') ? Number(s!.replace(/,/g, '')) : null);

function parseRows(lines: string[], ig: string, fbPage: string): Read[] {
  const out: Read[] = [];
  for (let i = 0; i < lines.length; i++) {
    if (lines[i] !== 'Reel' && !lines[i].startsWith('Reel ')) continue;
    let acc: string | null = null;
    for (let a = i; a < i + 4 && a < lines.length; a++) if (lines[a].includes(ig) || lines[a].includes(fbPage)) { acc = lines[a]; break; }
    if (!acc) continue;
    let j = i + 1;
    while (j < lines.length && j < i + 12 && !parseDate(lines[j])) j++;
    const at = parseDate(lines[j]), cells = lines.slice(j + 1, j + 1 + COLS.length);
    if (!at || cells.length < COLS.length) continue;
    const g = (n: string) => cells[COLS.indexOf(n)];
    out.push({ platform: acc.includes(fbPage) ? 'Facebook' : 'Instagram', caption: (lines[i - 1] ?? '').slice(0, 80), published_ist: at,
      hours_live: Math.round((Date.now() - Date.parse(`${at}:00+05:30`)) / 360000) / 10,
      reach: num(g('Reach')), views: num(g('Views')), viewers: num(g('Viewers')), follows: num(g('Follows')), likes: num(g('Likes and reactions')),
      comments: num(g('Comments')), shares: num(g('Shares')), saves: num(g('Saves')), average_play: g('Video average play time') ?? null });
  }
  return out;
}

/** Business Suite's published list (the latest ~20 reels per platform), plus the links of the reels published at `want` (IST "YYYY-MM-DDTHH:MM"). */
export async function readPublished(want: string[], signal: AbortSignal): Promise<{ read_at_utc: string; rows: Read[]; notes: string[] }> {
  const acc = accounts(), ig = acc.instagram?.handle ?? 'murtazabuildsai', fb = acc.facebook;
  if (!fb?.assetId || !fb.businessId) throw new Error('posting.json has no Facebook Page ids, so Business Suite cannot be opened.');
  const fbWord = (fb.page.split(/\s+/).pop() ?? fb.page);
  const notes: string[] = [];
  const rows = await withReadTab(async (t) => {
    await t.go(`https://business.facebook.com/latest/posts/published_posts?asset_id=${fb.assetId}&business_id=${fb.businessId}`);
    await sleep(12000);
    const seen = new Map<string, Read>();
    let head = false, first = '', sample = '';
    for (let i = 0; i < 20; i++) {
      const txt: string = await t.ev(() => document.body.innerText.split(String.fromCharCode(0x200b)).join(''));
      if (i === 0) first = txt.slice(0, 160);
      const lines = txt.split('\n').map((x: string) => x.trim()).filter(Boolean);
      // The header must list our columns in our order, or the cells would be mislabelled.
      for (let k = lines.indexOf('Reach'); !head && k >= 0; k = lines.indexOf('Reach', k + 1)) {
        if (!sample) sample = lines.slice(k, k + 30).join(' | ');
        let p = k, ok = true;
        for (const c of COLS) { const q = lines.indexOf(c, p); if (q < 0 || q - p > 4) { ok = false; break; } p = q; }
        head = ok;
      }
      for (const r of parseRows(lines, ig, fbWord)) seen.set(r.platform + r.published_ist, r);
      await t.wheel(420);
      await sleep(1600);
    }
    if (!seen.size) throw new Error(`no reels read; Business Suite says: ${first.replace(/\n/g, ' / ')}`);
    if (!head) throw new Error(`the column headers were not in the expected order, so the numbers cannot be trusted. Saw: ${sample}`);
    const list = [...seen.values()].sort((a, b) => (a.published_ist < b.published_ist ? 1 : -1)).slice(0, 40);
    const ms = (s: string) => Date.parse(`${s}:00+05:30`);
    const wantIg = list.filter((r) => r.platform === 'Instagram' && want.includes(r.published_ist));
    if (wantIg.length) try {
      await t.go(`https://www.instagram.com/${ig}/reels/`); await sleep(9000);
      const hrefs: string[] = await t.ev((h: string) => [...new Set([...document.links].map((a) => a.href.split('?')[0]).filter((x) => x.includes(`/${h}/reel/`)))].slice(0, 16), ig);
      for (const h of hrefs) {
        if (wantIg.every((r) => r.url)) break;
        await t.go(h); await sleep(4500);
        const d: string | null = await t.ev(() => document.querySelector('time')?.getAttribute('datetime') ?? null);
        const hit = d && wantIg.find((r) => !r.url && Math.abs(Date.parse(d) - ms(r.published_ist)) < 600000);
        if (hit) hit.url = h;
      }
    } catch (e) { notes.push(`Instagram links: ${(e as Error).message}`); }
    const wantFb = list.filter((r) => r.platform === 'Facebook' && want.includes(r.published_ist));
    if (wantFb.length) try {
      await t.go(`https://www.facebook.com/${ig}/reels/`); await sleep(11000);
      const hrefs: string[] = await t.ev(() => [...new Set([...document.links].map((a) => a.href.split('?')[0]).filter((x) => x.includes('/reel/') && /[0-9]{8}/.test(x)))].slice(0, 16));
      for (const h of hrefs) {
        if (wantFb.every((r) => r.url)) break;
        await t.go(h); await sleep(5500);
        const body = String(await t.ev(() => document.body.innerText)).replace(/\s+/g, ' ');
        // Matched on the caption's opening words, and only when exactly one wanted reel fits.
        const key = (r: Read) => r.caption.replace(/[….]+$/, '').replace(/\s+/g, ' ').trim().slice(0, 34);
        const hits = wantFb.filter((r) => !r.url && key(r).length > 12 && body.includes(key(r)));
        if (hits.length === 1) hits[0].url = h;
      }
    } catch (e) { notes.push(`Facebook links: ${(e as Error).message}`); }
    return list;
  }, signal);
  return { read_at_utc: new Date().toISOString(), rows, notes };
}

// ---------- the plan for Notion ----------
export interface NotionRow { url: string; Post?: string; Platform?: string; Status?: string; pub?: string; 'Post URL'?: string | null; 'Metrics window'?: string | null; Notes?: string | null }
const OLD_TAILS = [/\s*Fill URL and numbers after it goes live; read again at 72 h\./g, /\s*Read again at 72 h\./g, /\s*72 h is [^.]*IST\./g];
const CHECK_RE = /\s*Check \d{1,2} \w{3} \d{2}:\d{2} IST \(~\d+ h\)[^:]*:[^.]*\./g;
const toUtc = (s: string) => Date.parse(/[zZ]$|[+-]\d\d:\d\d$/.test(s) ? s.replace(' ', 'T') : `${s.replace(' ', 'T')}Z`);
const istOf = (ms: number) => new Date(ms + IST_MS).toISOString().slice(0, 16);
const secs = (s: string | null) => { if (!s) return null; let t = 0; for (const m of s.matchAll(/(\d+)\s*([hms])/g)) t += Number(m[1]) * ({ h: 3600, m: 60, s: 1 } as Record<string, number>)[m[2]]; return t || null; };
const windowOf = (h: number) => (h >= 71.9 && h <= 78 ? '72h final' : h > 78 ? 'Lifetime to date' : 'First 72h so far');

/** What to change in Notion, from its current Leo rows. Nothing is written here. */
export async function metricsPlan(rows: NotionRow[], signal: AbortSignal) {
  const now = Date.now();
  const eps = allEpisodes().filter((e) => seriesOf(e) === 'leo' && !e.archived && e.pack?.slot).map((e) => ({ num: e.num, title: e.title, slot: e.pack!.slot!, platforms: (e.pack!.platforms ?? []) as string[], ig: (e.pack!.instagram ?? '').split('\n')[0].slice(0, 220), fb: (e.pack!.facebook ?? '').split('\n')[0].slice(0, 220) }));
  const hasRow = (plat: string, pub: number) => rows.some((r) => r.Platform === plat && r.pub && Math.abs(toUtc(r.pub) - pub) <= 120000);
  const slotUtc = (slot: string) => Date.parse(`${slot}:00+05:30`);
  const want = new Set<string>();
  for (const r of rows) if (r.pub && !r['Post URL'] && r.Status !== 'Removed' && toUtc(r.pub) < now) want.add(istOf(toUtc(r.pub)));
  for (const e of eps) { const p = slotUtc(e.slot); if (p < now && ([['instagram', 'Instagram'], ['facebook', 'Facebook']] as const).some(([k, t]) => e.platforms.includes(k) && !hasRow(t, p))) want.add(e.slot); }
  const m = await readPublished([...want].sort(), signal);
  const stamp = (() => { const d = new Date(Date.parse(m.read_at_utc) + IST_MS); return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()].slice(0, 3)} ${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}`; })();
  const find = (plat: string, pub: number) => { const hit = m.rows.filter((x) => x.platform === plat && Math.abs(Date.parse(`${x.published_ist}:00+05:30`) - pub) <= 1800000); return hit.length === 1 ? hit[0] : hit.length ? 'many' : null; };
  const numbers = (x: Read) => {
    const p: Record<string, unknown> = { Views: x.views, Likes: x.likes, Comments: x.comments, Reach: x.reach, Follows: x.follows, Shares: x.shares, Saves: x.saves, 'Avg watch (s)': secs(x.average_play),
      'Hours live at check': Math.round(x.hours_live * 10) / 10, 'date:Metrics checked:start': m.read_at_utc, 'date:Metrics checked:is_datetime': 1, 'Metrics window': windowOf(x.hours_live) };
    return Object.fromEntries(Object.entries(p).filter(([, v]) => v !== null && v !== undefined));
  };
  const checkLine = (x: Read) => {
    const bits = (['reach', 'views', 'likes', 'follows', 'shares', 'saves'] as const).filter((k) => x[k] !== null).map((k) => `${x[k]} ${k}`);
    if (x.average_play) bits.push(`average play ${x.average_play}`);
    return ` Check ${stamp} IST (~${Math.round(x.hours_live)} h)${x.hours_live > 78 ? ' (past the 72 h mark, which was missed)' : ''}: ${bits.join(', ')}.`;
  };
  const notes = (old: string | null | undefined, x: Read) => { let t = old ?? ''; for (const re of [...OLD_TAILS, CHECK_RE]) t = t.replace(re, ''); return (t.trimEnd() + checkLine(x)).replace(/\u2014/g, ',').trim(); };
  const plan = { read_at_utc: m.read_at_utc, creates: [] as Record<string, unknown>[], updates: [] as { page: string; post?: string; platform?: string; properties: Record<string, unknown> }[], skipped: [] as string[], notes: m.notes };
  for (const r of rows) {
    if (!r.pub || r.Status === 'Removed' || !['Instagram', 'Facebook'].includes(r.Platform ?? '')) continue;
    if (['72h final', 'Lifetime to date'].includes(r['Metrics window'] ?? '')) continue;
    const pub = toUtc(r.pub);
    if (pub > now) continue;
    const x = find(r.Platform!, pub);
    if (!x || x === 'many') { plan.skipped.push(`${r.Post} (${r.Platform}): ${x ? 'more than one' : 'no'} matching post in Business Suite's list`); continue; }
    const props: Record<string, unknown> = { ...numbers(x), Notes: notes(r.Notes, x) };
    if (r.Status !== 'Live') props.Status = 'Live';
    if (!r['Post URL'] && x.url) props['Post URL'] = x.url;
    plan.updates.push({ page: r.url, post: r.Post, platform: r.Platform, properties: props });
  }
  for (const e of eps) {
    const pub = slotUtc(e.slot);
    if (pub > now) continue;
    for (const [k, plat, cap] of [['instagram', 'Instagram', e.ig], ['facebook', 'Facebook', e.fb]] as const) {
      if (!e.platforms.includes(k) || hasRow(plat, pub)) continue;
      const props: Record<string, unknown> = { Post: `Leo Ep ${e.num}: ${e.title}`, Series: 'Leo 24-Hour Fix', Platform: plat, Status: 'Live', 'date:Published:start': new Date(pub).toISOString().replace(/\.\d+Z$/, 'Z'), 'date:Published:is_datetime': 1, Caption: cap,
        Notes: `Scheduled by HeyZubi (Reels Factory) for ${e.slot.replace('T', ' ')} IST. Row added by the 72 h log.` };
      const x = find(plat, pub);
      if (x && x !== 'many') { Object.assign(props, numbers(x)); props.Notes += checkLine(x); if (x.url) props['Post URL'] = x.url; }
      else plan.skipped.push(`Leo Ep ${e.num} (${plat}): row added without numbers (${x ? 'more than once' : 'not'} in Business Suite's list)`);
      plan.creates.push(props);
    }
  }
  return plan;
}

// ---------- writing it: the owner's own Notion integration, shared with "Published posts" only ----------
const DB = '41e6f54be885811baa0cea1b5e5b13bb';
const NUMBER = new Set(['Views', 'Likes', 'Comments', 'Reach', 'Follows', 'Shares', 'Saves', 'Avg watch (s)', 'Hours live at check']);
const SELECT = new Set(['Series', 'Platform', 'Status', 'Metrics window']);
const TEXT = new Set(['Caption', 'Notes', 'Launch row']);

async function notion(method: string, p: string, body?: unknown): Promise<any> {
  const key = getKey('notion');
  if (!key) throw new Error('There is no Notion key in Connections.');
  for (let i = 0; ; i++) {
    const r = await fetch(`https://api.notion.com/v1${p}`, { method, headers: { authorization: `Bearer ${key}`, 'notion-version': '2022-06-28', 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(60_000) });
    if (r.status === 429 && i < 4) { await sleep(Number(r.headers.get('retry-after') ?? 2) * 1000 + 500); continue; }
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(`Notion ${r.status}: ${j?.message ?? r.statusText}`);
    return j;
  }
}
/** The key works and the database is shared with it (free, read-only). */
export async function notionCheck(): Promise<void> {
  try { await notion('GET', `/databases/${DB}`); }
  catch (e) { throw new Error(/40[134]/.test((e as Error).message) ? 'Notion took the key, but “Published posts” isn’t shared with that integration. Open the database in Notion, ••• › Connections, and add it.' : (e as Error).message); }
}
const rich = (s: string) => { const out = []; for (let i = 0; i < s.length && out.length < 50; i += 1900) out.push({ type: 'text', text: { content: s.slice(i, i + 1900) } }); return out; };
/** The plan's properties (the same shape Notion's SQL tools use) as the Notion API wants them. */
function toNotion(p: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(p)) {
    if (k === 'Post') out.Post = { title: rich(String(v)) };
    else if (NUMBER.has(k)) out[k] = { number: v === null ? null : Number(v) };
    else if (SELECT.has(k)) out[k] = { select: v ? { name: String(v) } : null };
    else if (TEXT.has(k)) out[k] = { rich_text: rich(String(v ?? '')) };
    else if (k === 'Post URL') out[k] = { url: v ? String(v) : null };
    else if (k === 'date:Published:start') out.Published = { date: { start: String(v) } };
    else if (k === 'date:Metrics checked:start') out['Metrics checked'] = { date: { start: String(v) } };
    else if (k.startsWith('date:')) continue; // is_datetime: the start's own form says it
    else throw new Error(`The plan names a property this log doesn’t write: ${k}`);
  }
  return out;
}
const plain = (x: any) => (x?.title ?? x?.rich_text ?? []).map((t: any) => t.plain_text ?? '').join('');
/** The Leo rows from 26 Nov on, in the plan's row shape (url = the page id). */
async function notionRows(): Promise<(NotionRow & { views: number | null })[]> {
  const rows: (NotionRow & { views: number | null })[] = [];
  let cursor: string | undefined;
  do {
    const r = await notion('POST', `/databases/${DB}/query`, { page_size: 100, ...(cursor ? { start_cursor: cursor } : {}), filter: { and: [{ property: 'Series', select: { equals: 'Leo 24-Hour Fix' } }, { property: 'Published', date: { on_or_after: '2026-11-26' } }] } });
    for (const pg of r.results ?? []) {
      const P = pg.properties ?? {};
      rows.push({ url: pg.id, Post: plain(P.Post), Platform: P.Platform?.select?.name, Status: P.Status?.select?.name, pub: P.Published?.date?.start, 'Post URL': P['Post URL']?.url ?? null, 'Metrics window': P['Metrics window']?.select?.name ?? null, Notes: plain(P.Notes), views: P.Views?.number ?? null });
    }
    cursor = r.has_more ? r.next_cursor : undefined;
  } while (cursor);
  return rows.filter((r) => r.Platform === 'Instagram' || r.Platform === 'Facebook');
}

/** The twice-daily run (jobs.ts): read, plan, write, read back. Returns one line for the owner. */
export async function logReelNumbers(): Promise<string> {
  if (!getKey('notion')) return '';
  for (let i = 0; i < 30 && postingBusy(); i++) await sleep(60_000); // scheduling has the browser: wait for it
  const rows = await notionRows();
  const plan = await metricsPlan(rows, AbortSignal.timeout(15 * 60_000));
  for (const c of plan.creates) await notion('POST', '/pages', { parent: { database_id: DB }, properties: toNotion(c) });
  for (const u of plan.updates) await notion('PATCH', `/pages/${u.page}`, { properties: toNotion(u.properties) });
  const after = await notionRows();
  const missing = plan.creates.filter((c) => !after.some((r) => r.Post === c.Post && r.Platform === c.Platform)).map((c) => `${c.Post} (${c.Platform})`);
  const wrong = plan.updates.filter((u) => after.find((r) => r.url === u.page)?.views !== (u.properties.Views ?? null)).map((u) => `${u.post} (${u.platform})`);
  const final = plan.updates.filter((u) => u.properties['Metrics window'] === '72h final').map((u) => `${String(u.post).replace(/^Leo /, '').replace(/:.*/, '')} ${u.platform === 'Instagram' ? 'IG' : 'FB'} ${u.properties.Views} views, ${u.properties['Avg watch (s)'] ?? '?'} s watch, ${u.properties.Shares ?? 0} shares, ${u.properties.Follows ?? 0} follows`);
  if (missing.length || wrong.length) throw new Error(`written, but the read-back differs: ${[...missing, ...wrong].join('; ')}`);
  return `Reel numbers in Notion: ${plan.creates.length} added, ${plan.updates.length} updated.${final.length ? ` At 72 hours: ${final.join('; ')}.` : ''}${plan.skipped.length ? ` Skipped: ${plan.skipped.length}.` : ''}`;
}
