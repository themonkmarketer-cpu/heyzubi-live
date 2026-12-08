// Scheduling from here: a Chrome of its own (its own profile, never the team member's) that HeyZubi drives on the box,
// the way the series was scheduled before. The owner signs in to it once, by hand, on the screen. Every field is read back
// and the last button is pressed only when all of them are right; afterwards the platform's own list must show it once.
// It is driven through a pipe, so there is no port another program on the box could use.
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { Readable, Writable } from 'node:stream';
import Database from 'better-sqlite3';
import { box, displayFor } from '../box.js';
import { screenFor, screenForWork } from '../computer.js';
import { primaryBotId } from '../engine.js';
import { getBotRow } from '../store.js';
import { currentSeries, DEFAULT_SERIES, epFile, ensureDir, ReelError, series, seriesDir } from './store.js';
import type { Episode } from './types.js';

export type Platform = 'instagram' | 'facebook' | 'youtube' | 'whatsapp';
export const PLATFORMS: Platform[] = ['instagram', 'facebook', 'youtube', 'whatsapp'];
export const TITLE: Record<Platform, string> = { instagram: 'Instagram', facebook: 'The Facebook Page', youtube: 'YouTube', whatsapp: 'WhatsApp Status' };
const HOME: Record<Platform, string> = { instagram: 'https://www.instagram.com/', facebook: 'https://business.facebook.com/latest/home', youtube: 'https://studio.youtube.com/', whatsapp: 'https://web.whatsapp.com/' };

/** Which accounts: private, beside the rest of the series. */
interface Accounts { instagram?: { handle: string }; facebook?: { assetId: string; businessId: string; page: string }; youtube?: { channelId: string; handle?: string } }
export function accounts(): Accounts {
  try { return JSON.parse(fs.readFileSync(path.join(seriesDir(), 'posting.json'), 'utf8')) as Accounts; } catch { return {}; }
}
/** Outside the team members' profiles, which a screen's tidy-up may close. */
/** One Chrome profile per series, so each stays signed in to its own accounts; Leo's is the one it always had. */
const PROFILE = () => { const base = process.env.HQ_POSTING_PROFILE || path.join(process.env.HOME || '/root', 'heyzubi', 'posting'), sid = currentSeries(); return sid === DEFAULT_SERIES ? base : `${base}-${sid}`; };
const CHROME = () => ['/opt/google/chrome/chrome', '/usr/bin/google-chrome-stable', '/usr/lib/chromium/chromium', '/usr/bin/chromium'].find((f) => fs.existsSync(f));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// ---------- the browser ----------
class Browser {
  private id = 0; private buf = ''; private open = new Map<number, { ok: (v: any) => void; no: (e: Error) => void }>();
  listeners = new Set<(method: string, params: any, session?: string) => void>();
  gone = false;
  constructor(readonly child: ChildProcess, private out: Writable, input: Readable) {
    input.setEncoding('utf8');
    input.on('data', (d: string) => {
      this.buf += d;
      for (let i = this.buf.indexOf('\0'); i >= 0; i = this.buf.indexOf('\0')) {
        const m = JSON.parse(this.buf.slice(0, i)); this.buf = this.buf.slice(i + 1);
        if (m.id) { const p = this.open.get(m.id); this.open.delete(m.id); if (p) { if (m.error) p.no(new Error(m.error.message)); else p.ok(m.result); } }
        else for (const l of [...this.listeners]) l(m.method, m.params, m.sessionId);
      }
    });
    const end = () => { this.gone = true; for (const p of this.open.values()) p.no(new Error('The posting browser closed.')); this.open.clear(); };
    child.on('exit', end); out.on('error', end); input.on('error', end);
  }
  send(method: string, params: object = {}, sessionId?: string, seconds = 60): Promise<any> {
    if (this.gone) return Promise.reject(new Error('The posting browser closed.'));
    const id = ++this.id;
    return new Promise((ok, no) => {
      const t = setTimeout(() => { this.open.delete(id); no(new Error(`${method} took too long.`)); }, seconds * 1000);
      this.open.set(id, { ok: (v) => { clearTimeout(t); ok(v); }, no: (e) => { clearTimeout(t); no(e); } });
      this.out.write(`${JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) })}\0`);
    });
  }
}
let browser: Browser | null = null, busy = false;
/** The owner's sign-in window: an ordinary Chrome on the same profile, with nothing connected to it. */
let plain: ChildProcess | null = null;
export const postingBusy = () => busy;
export const browserOpen = () => (!!browser && !browser.gone) || !!plain;

async function spawnChrome(extra: string[], stdio: ('ignore' | 'pipe')[]): Promise<ChildProcess> {
  const bin = CHROME(), zubi = primaryBotId();
  if (!bin || !zubi) throw new ReelError('There is no Chrome for posting on this computer.');
  const user = String(getBotRow(zubi)!.user_id);
  await screenForWork(user, zubi).catch(() => {});
  const { screenId } = await screenFor(user, zubi);
  fs.mkdirSync(PROFILE(), { recursive: true, mode: 0o700 });
  for (const f of fs.readdirSync(PROFILE())) if (f.startsWith('Singleton')) fs.rmSync(path.join(PROFILE(), f), { force: true });
  const child = spawn(bin, ['--no-sandbox', '--no-first-run', '--no-default-browser-check', '--hide-crash-restore-bubble', '--password-store=basic', '--disable-dev-shm-usage', '--lang=en-GB', '--class=HQPosting', '--window-size=1280,780', `--user-data-dir=${PROFILE()}`, ...extra], {
    stdio, env: { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: process.env.HOME ?? '/root', LANG: 'C.UTF-8', DISPLAY: displayFor(screenId), ...(process.env.TZ ? { TZ: process.env.TZ } : {}) },
  });
  child.on('error', () => {});
  return child;
}
async function closePlain(): Promise<void> {
  const c = plain;
  plain = null;
  if (!c || c.exitCode !== null || c.signalCode) return;
  const gone = new Promise<void>((ok) => c.once('exit', () => ok()));
  c.kill('SIGTERM'); // Chrome closes its windows and writes the sign-ins down
  await Promise.race([gone, sleep(8000)]);
  if (c.exitCode === null && !c.signalCode) c.kill('SIGKILL');
}
let browserProfile = '';
async function launch(): Promise<Browser> {
  if (browser && !browser.gone && browserProfile === PROFILE()) return browser;
  if (browser && !browser.gone) await closeBrowser(); // open on another series' profile
  await closePlain();
  const child = await spawnChrome(['--remote-debugging-pipe', '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding', '--disable-features=CalculateNativeWinOcclusion', 'about:blank'], ['ignore', 'ignore', 'ignore', 'pipe', 'pipe']);
  const b = new Browser(child, child.stdio[3] as Writable, child.stdio[4] as Readable);
  await b.send('Target.setDiscoverTargets', { discover: true }, undefined, 30).catch(() => { throw new ReelError('The posting browser didn’t start.'); });
  browser = b; browserProfile = PROFILE();
  return b;
}
/** Closed properly, so the sign-ins are written down. */
export async function closeBrowser(): Promise<void> {
  const b = browser;
  browser = null;
  await closePlain();
  if (!b || b.gone) return;
  await b.send('Browser.close', {}, undefined, 8).catch(() => {});
  for (let i = 0; i < 30 && !b.gone; i++) await sleep(200);
  if (!b.gone) b.child.kill('SIGKILL');
}

class Tab {
  private constructor(readonly b: Browser, readonly target: string, readonly s: string, private signal?: AbortSignal) {}
  static async open(url: string, signal?: AbortSignal, size?: [number, number]): Promise<Tab> {
    const b = await launch();
    const all = (await b.send('Target.getTargets')).targetInfos as { targetId: string; type: string; url: string }[];
    const blank = all.find((t) => t.type === 'page' && /^(about:blank|chrome:\/\/newtab)/.test(t.url));
    const target = blank?.targetId ?? (await b.send('Target.createTarget', { url: 'about:blank' })).targetId;
    const { sessionId } = await b.send('Target.attachToTarget', { targetId: target, flatten: true });
    const t = new Tab(b, target, sessionId, signal);
    for (const d of ['Page', 'Runtime', 'DOM']) await t.send(`${d}.enable`);
    if (size) { await t.send('Emulation.setDeviceMetricsOverride', { width: size[0], height: size[1], deviceScaleFactor: 1, mobile: false }); await t.send('Emulation.setFocusEmulationEnabled', { enabled: true }); }
    // "Leave this page?" never holds it up: nothing is saved from here.
    b.listeners.add((m, _p, s) => { if (m === 'Page.javascriptDialogOpening' && s === sessionId) void b.send('Page.handleJavaScriptDialog', { accept: true }, sessionId).catch(() => {}); });
    if (url !== 'about:blank') await t.go(url);
    return t;
  }
  send(m: string, p: object = {}, seconds = 60): Promise<any> { if (this.signal?.aborted) return Promise.reject(new ReelError('Stopped.')); return this.b.send(m, p, this.s, seconds); }
  async go(url: string) { await this.send('Page.bringToFront').catch(() => {}); await this.send('Page.navigate', { url }); await sleep(2500); }
  /** A function run in the page, with plain values for arguments. */
  async ev<T = any>(fn: (...a: any[]) => T | Promise<T>, ...args: any[]): Promise<T> {
    const r = await this.send('Runtime.evaluate', { expression: `(${fn.toString()})(...${JSON.stringify(args)})`, returnByValue: true, awaitPromise: true }, 90);
    if (r.exceptionDetails) throw new Error(String(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text).slice(0, 200));
    return r.result.value as T;
  }
  async wait<T>(what: string, seconds: number, fn: () => Promise<T | null | undefined | false>): Promise<T> {
    const end = Date.now() + seconds * 1000;
    for (;;) {
      const v = await fn().catch((e) => { if (this.signal?.aborted || this.b.gone) throw e; return null; });
      if (v) return v;
      if (Date.now() > end) throw new ReelError(`${what} didn’t appear.`);
      await sleep(700);
    }
  }
  async clickAt(p: { x: number; y: number }) {
    await this.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: p.x, y: p.y });
    for (const type of ['mousePressed', 'mouseReleased']) await this.send('Input.dispatchMouseEvent', { type, x: p.x, y: p.y, button: 'left', clickCount: 1 });
    await sleep(500);
  }
  /** Where something is: a selector, and (with text) the innermost visible one that says exactly that. */
  spot(sel: string, o: { text?: string; last?: boolean; within?: string; scroll?: boolean; starts?: boolean } = {}) {
    return this.ev((sel: string, o: { text?: string; last?: boolean; within?: string; scroll?: boolean; starts?: boolean }) => {
      const roots: ParentNode[] = o.within ? [...document.querySelectorAll<HTMLElement>(o.within)].filter((e) => e.getBoundingClientRect().width > 0) : [document];
      const els = roots.flatMap((r) => [...r.querySelectorAll<HTMLElement>(sel)]).filter((e) => {
        const r = e.getBoundingClientRect(), t = (e.innerText ?? '').trim() || e.getAttribute('aria-label') || '';
        return r.width > 0 && r.height > 0 && (o.text === undefined || (o.starts ? t.startsWith(o.text) : t === o.text));
      });
      const deep = o.text === undefined ? els : els.filter((e) => !els.some((q) => q !== e && e.contains(q)));
      const e = o.last ? deep[deep.length - 1] : deep[0];
      if (!e) return null;
      if (o.scroll !== false) e.scrollIntoView({ block: 'center' });
      const r = e.getBoundingClientRect();
      return { x: r.x + r.width / 2, y: r.y + r.height / 2, w: r.width, h: r.height, n: deep.length };
    }, sel, o);
  }
  async click(sel: string, o: { text?: string; last?: boolean; within?: string; scroll?: boolean; starts?: boolean; seconds?: number; what?: string } = {}) {
    const p = await this.wait(o.what ?? o.text ?? sel, o.seconds ?? 15, () => this.spot(sel, o));
    await this.clickAt(p);
    return p;
  }
  async key(key: string, code: string, vk: number, modifiers = 0, text?: string) {
    await this.send('Input.dispatchKeyEvent', { type: text ? 'keyDown' : 'rawKeyDown', key, code, windowsVirtualKeyCode: vk, modifiers, ...(text ? { text, unmodifiedText: text } : {}) });
    await this.send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode: vk, modifiers });
    await sleep(140);
  }
  async typeKeys(s: string) { for (const ch of s) { const up = ch.toUpperCase(); await this.key(ch, /\d/.test(ch) ? `Digit${ch}` : `Key${up}`, up.charCodeAt(0), 0, ch); } }
  enter() { return this.key('Enter', 'Enter', 13, 0, '\r'); }
  /** Everything in a field replaced. */
  async fill(sel: string, text: string) {
    const p = await this.wait(sel, 20, () => this.ev((sel: string) => { const e = [...document.querySelectorAll<HTMLElement>(sel)].find((x) => x.getBoundingClientRect().width > 0); if (!e) return null; e.scrollIntoView({ block: 'center' }); e.focus(); const r = e.getBoundingClientRect(); return { x: r.x + Math.min(30, r.width / 2), y: r.y + Math.min(14, r.height / 2) }; }, sel));
    await this.clickAt(p);
    await this.key('a', 'KeyA', 65, 2); await this.key('Backspace', 'Backspace', 8);
    await sleep(300);
    await this.send('Input.insertText', { text });
    await sleep(900);
  }
  text(sel: string): Promise<string | null> { return this.ev((sel: string) => [...document.querySelectorAll<HTMLElement>(sel)].find((x) => x.getBoundingClientRect().width > 0)?.innerText ?? null, sel); }
  /** A file put in a file field. */
  async setFile(sel: string, file: string): Promise<boolean> {
    const { root } = await this.send('DOM.getDocument', { depth: -1, pierce: true });
    const { nodeIds } = await this.send('DOM.querySelectorAll', { nodeId: root.nodeId, selector: sel });
    if (!nodeIds.length) return false;
    await this.send('DOM.setFileInputFiles', { nodeId: nodeIds[nodeIds.length - 1], files: [file] });
    return true;
  }
  /** A button that opens the computer's file window: the file is given instead. */
  async choose(file: string, press: () => Promise<unknown>): Promise<void> {
    await this.send('Page.setInterceptFileChooserDialog', { enabled: true });
    try {
      for (let i = 0; i < 3; i++) {
        let hit: (m: string, p: any, s?: string) => void = () => {};
        const opened = new Promise<any>((ok) => { hit = (m, p, s) => { if (m === 'Page.fileChooserOpened' && s === this.s) ok(p); }; this.b.listeners.add(hit); });
        await press();
        const p = await Promise.race([opened, sleep(8000).then(() => null)]);
        this.b.listeners.delete(hit);
        if (p) { await this.send('DOM.setFileInputFiles', { backendNodeId: p.backendNodeId, files: [file] }); return; }
      }
      throw new ReelError('The page didn’t open its file window.');
    } finally { await this.send('Page.setInterceptFileChooserDialog', { enabled: false }).catch(() => {}); }
  }
  async shot(file: string) { const { data } = await this.b.send('Page.captureScreenshot', { format: 'jpeg', quality: 72 }, this.s); fs.writeFileSync(ensureDir(file), Buffer.from(data, 'base64')); }
  /** The tab stays, empty, for the next one: a window without tabs closes. */
  async close() { await this.b.send('Page.navigate', { url: 'about:blank' }, this.s, 15).catch(() => {}); await sleep(1200); await this.b.send('Target.detachFromTarget', { sessionId: this.s }).catch(() => {}); }
}

// ---------- signing in (the owner, by hand) ----------
/** Whether each account's sign-in is kept in the profile: the names and dates of cookies only, never their values. */
export function signedIn(): Record<Platform, boolean> {
  const none = { instagram: false, facebook: false, youtube: false, whatsapp: false }, f = path.join(PROFILE(), 'Default', 'Cookies');
  // WhatsApp keeps its link in the site's own storage, not in cookies: its folder there is only big once linked.
  const wa = (() => { try { const d = path.join(PROFILE(), 'Default', 'IndexedDB', 'https_web.whatsapp.com_0.indexeddb.leveldb'); return fs.readdirSync(d).reduce((a, x) => a + fs.statSync(path.join(d, x)).size, 0) > 400_000; } catch { return false; } })();
  none.whatsapp = wa;
  const tmp = path.join(PROFILE(), `.look-${process.pid}`);
  try {
    if (!fs.existsSync(f)) return none;
    fs.copyFileSync(f, tmp);
    if (fs.existsSync(`${f}-wal`)) fs.copyFileSync(`${f}-wal`, `${tmp}-wal`);
    const d = new Database(tmp, { fileMustExist: true });
    const nowUtc = (Date.now() / 1000 + 11644473600) * 1e6;
    const has = (host: string, name: string) => !!d.prepare('SELECT 1 FROM cookies WHERE host_key LIKE ? AND name=? AND (expires_utc=0 OR expires_utc>?)').get(host, name, nowUtc);
    const r = { instagram: has('%instagram.com', 'sessionid'), facebook: has('%facebook.com', 'c_user'), youtube: has('%google.com', 'SID'), whatsapp: wa };
    d.close();
    return r;
  } catch { return none; } finally { for (const x of ['', '-wal', '-shm', '-journal']) fs.rmSync(`${tmp}${x}`, { force: true }); }
}
/** The posting browser in front on the team member's screen, at a sign-in page. */
export function openForSignIn(p: Platform): Promise<void> { return openUrlForSignIn(HOME[p]); }
/** Any sign-in page (Higgsfield's too), in the same plain window on Zubi's screen. */
export async function openUrlForSignIn(url: string): Promise<void> {
  if (busy) throw new ReelError('It is scheduling right now. Wait until it is done.');
  // Nothing is connected to it (Google refuses a sign-in otherwise): the owner's sign-in is theirs alone.
  await closeBrowser();
  // "localhost" is IPv6 first in this container, and a sign-in that comes back to a tool on 127.0.0.1 (Higgsfield's) must find it.
  const c = await spawnChrome(['--host-resolver-rules=MAP localhost 127.0.0.1', '--new-window', url], ['ignore', 'ignore', 'ignore']);
  plain = c;
  c.once('exit', () => { if (plain === c) plain = null; });
  await sleep(3000);
  const zubi = primaryBotId()!, { screenId } = await screenFor(String(getBotRow(zubi)!.user_id), zubi);
  await box.bash('wmctrl -x -a HQPosting; wmctrl -x -r HQPosting -b add,maximized_vert,maximized_horz', 8, screenId).catch(() => {});
}

/**
 * A date picker's own calendar (Instagram's, Facebook's), found as the smallest box around a "Month YYYY" heading that holds
 * a month's grid of day numbers, so a month shown anywhere else on the page (Instagram's weekly calendar behind its window)
 * never counts. Its own arrow beside that heading is pressed until the month is right (the next month is often the slot's),
 * and the day is picked from its own grid, never a greyed-out one. Anything that can't be done stops with the reason.
 */
async function calendarPick(t: Tab, y: number, m: number, d: number, who: string): Promise<void> {
  const want = `${MONTHS[m - 1]} ${y}`;
  const look = () => t.ev((want: string, d: number) => {
    const vis = (e: Element) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
    const txt = (e: Element) => ((e as HTMLElement).innerText ?? e.textContent ?? '').trim();
    // Only a heading a person can read: text kept for screen readers (a 1 px copy, Facebook has one by its date field) doesn't count.
    const readable = (e: Element) => { const r = e.getBoundingClientRect(), cs = getComputedStyle(e); return r.width >= 30 && r.height >= 8 && cs.visibility !== 'hidden' && Number(cs.opacity) > 0.1 && !/rect\(0|inset\(50%/.test(cs.clip + cs.clipPath); };
    const heads = [...document.querySelectorAll<HTMLElement>('body *')].filter((e) => vis(e) && readable(e) && /^[A-Z][a-z]+ \d{4}$/.test(txt(e)));
    let best: { head: HTMLElement; box: HTMLElement; area: number } | null = null;
    for (const head of heads.filter((h) => !heads.some((o) => o !== h && h.contains(o)))) {
      let box: HTMLElement | null = head;
      for (let i = 0; i < 9 && box; i++) {
        box = box.parentElement;
        if (!box) break;
        const nums = [...box.querySelectorAll('*')].filter((e) => e.children.length === 0 && vis(e) && /^\d{1,2}$/.test(txt(e)));
        if (nums.length >= 28) { const r = box.getBoundingClientRect(), area = r.width * r.height; if (!best || area < best.area) best = { head, box, area }; break; }
      }
    }
    if (!best) return null;
    const { head, box } = best, hr = head.getBoundingClientRect(), mid = hr.y + hr.height / 2, month = txt(head);
    const at = (e: Element) => { const r = e.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; };
    // Its arrows: buttons, or small icons, on the heading's line and close beside it. They may sit a level or three above the
    // grid's own box (Facebook keeps them beside it), so they are looked for in the picker around it, never across the page.
    const small = (b: Element) => { const r = b.getBoundingClientRect(); return r.width <= 60 && r.height <= 60; };
    let scope: HTMLElement = box;
    for (let i = 0; i < 3 && scope.parentElement && scope.parentElement !== document.body; i++) scope = scope.parentElement;
    const near = (b: Element) => { const c = at(b); return Math.abs(c.y - mid) < Math.max(24, hr.height) && c.x > hr.x - 160 && c.x < hr.x + hr.width + 160; };
    const arrows = [...scope.querySelectorAll<HTMLElement>('*')].filter((b) => vis(b) && !head.contains(b) && !b.contains(head) && near(b) && !/^\d{1,2}$/.test(txt(b)) && (b.matches('button,[role=button],svg,i') || small(b)) && !/^(Sun|Mon|Tue|Wed|Thu|Fri|Sat)/.test(txt(b)) && !b.querySelector('input'));
    const named = arrows.find((b) => /next/i.test(b.getAttribute('aria-label') ?? ''));
    const right = arrows.filter((b) => at(b).x > hr.x + hr.width / 2).sort((a, b) => at(b).x - at(a).x)[0];
    const off = (e: Element) => !!e.closest('[aria-disabled="true"],[disabled]') || getComputedStyle(e as HTMLElement).pointerEvents === 'none' || Number(getComputedStyle(e as HTMLElement).opacity) < 0.5;
    // The day: by its full label where the calendar gives one ("Tuesday, 1 December 2026"), otherwise by its number.
    const full = new RegExp(`\\b${d} ${want}\\b`);
    const day = [...box.querySelectorAll('[aria-label]')].find((e) => vis(e) && full.test(e.getAttribute('aria-label') ?? '') && !off(e))
      ?? [...box.querySelectorAll('*')].filter((e) => e.children.length === 0 && vis(e) && txt(e) === String(d) && e.getBoundingClientRect().y > hr.y + hr.height / 2 && !off(e))[0];
    // What is on the heading's line, for the reason when no arrow is found.
    const line = [...document.querySelectorAll<HTMLElement>('body *')].filter((b) => vis(b) && Math.abs(at(b).y - mid) < 30 && Math.abs(at(b).x - (hr.x + hr.width / 2)) < 400 && !b.contains(head)).slice(0, 10).map((b) => `${b.tagName.toLowerCase()}${b.getAttribute('role') ? `[${b.getAttribute('role')}]` : ''}${b.getAttribute('aria-label') ? `"${b.getAttribute('aria-label')}"` : ''} ${Math.round(b.getBoundingClientRect().width)}px${box.contains(b) ? '' : ' outside'}`).join(', ');
    return { month, on: month === want, next: named ? at(named) : right ? at(right) : null, day: day ? at(day) : null, arrows: arrows.length, line, head: { y: Math.round(hr.y), h: Math.round(hr.height), x: Math.round(hr.x), w: Math.round(hr.width), n: heads.length }, dump: box.outerHTML.replace(/\s(class|style)="[^"]*"/g, '').slice(0, 30000) };
  }, want, d);
  for (let i = 0; i < 14; i++) {
    const p = await look();
    if (!p) throw new ReelError(`${who}’s calendar wasn’t found. Nothing was pressed.`);
    if (p.on) {
      if (!p.day) throw new ReelError(`${who}’s calendar shows ${p.month}, but day ${d} can’t be picked. Nothing was pressed.`);
      await t.clickAt(p.day); await sleep(900);
      return;
    }
    if (!p.next) {
      if (process.env.HQ_CAL_DEBUG) fs.writeFileSync(process.env.HQ_CAL_DEBUG, JSON.stringify({ head: p.head, line: p.line }) + '\n' + p.dump);
      throw new ReelError(`${who}’s calendar shows ${p.month} and has no arrow towards ${want} (on its line: ${p.line || 'nothing'}). Nothing was pressed.`);
    }
    await t.clickAt(p.next); await sleep(800);
  }
  throw new ReelError(`${who}’s calendar didn’t reach ${want}. Nothing was pressed.`);
}

// ---------- the three platforms ----------
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const same = (a: string, b: string) => { const n = (s: string) => s.replace(/[​ ]/g, ' ').replace(/\s+/g, ' ').trim(); return n(a) === n(b); };
interface Job { sending?: () => void; ep: Episode | null; dir: string; at: { y: number; m: number; d: number; hh: string; mm: string; dow: string }; say: (t: string) => void; signal: AbortSignal; dry: boolean }
export interface Posted { status: 'scheduled' | 'ready'; link?: string; note: string; shot?: string }
const read = (j: Job, f: string) => fs.readFileSync(path.join(j.dir, f), 'utf8').replace(/\r/g, '').trim();
async function needLogin(t: Tab, p: Platform) {
  const out = await t.ev(() => /\/accounts\/login|accounts\.google\.com|\/login(\/|\?|$)|loginpage/.test(location.href) || !!document.querySelector('input[type=password]'));
  if (out) throw new ReelError(`The posting browser isn’t signed in to ${p === 'facebook' ? 'Facebook' : TITLE[p]}. Say “sign in”, sign in on the screen, then “schedule” again.`);
}

/** Instagram's own calendar, the week the slot is in: what stands on that day, with its time and first words. */
async function igDay(t: Tab, j: Job): Promise<{ time: string; text: string }[]> {
  await t.go('https://www.instagram.com/scheduled_content/');
  await sleep(6000);
  await needLogin(t, 'instagram');
  const head = `${j.at.dow} ${j.at.d}`;
  for (let i = 0; i < 6; i++) {
    const r = await t.wait('Instagram’s calendar', 30, () => t.ev((head: string, month: string) => {
      const els = [...document.querySelectorAll<HTMLElement>('body *')];
      if (!els.some((e) => e.children.length === 0 && (e.innerText ?? '').trim() === 'Schedule content')) return null;
      const col = els.find((e) => { const x = (e.innerText ?? '').replace(/\s+/g, ' ').trim(), q = e.getBoundingClientRect(); return x === head && q.width > 0 && q.height < 80; });
      if (!col || !document.body.innerText.includes(month)) return { on: false, tiles: [] as { time: string; text: string }[] };
      const c = col.getBoundingClientRect(), mid = c.x + c.width / 2;
      const tiles = [...document.querySelectorAll<HTMLElement>('[role=button], a')].map((e) => ({ r: e.getBoundingClientRect(), x: (e.innerText ?? '').trim() })).filter((q) => /\d{1,2}:\d\d [AP]M/.test(q.x) && q.r.width > 30 && q.r.width < 400 && Math.abs(q.r.x + q.r.width / 2 - mid) < 70);
      return { on: true, tiles: tiles.map((q) => ({ time: /\d{1,2}:\d\d [AP]M/.exec(q.x)![0], text: q.x.slice(0, 200) })) };
    }, head, MONTHS[j.at.m - 1]));
    if (r.on) return r.tiles.filter((x, n) => r.tiles.findIndex((y) => y.time === x.time && y.text === x.text) === n);
    const next = await t.ev(() => { const today = [...document.querySelectorAll<HTMLElement>('[role=button],button')].find((e) => (e.innerText ?? '').trim() === 'Today'); const row = today?.parentElement; const s = [...document.querySelectorAll('svg[aria-label]')].find((e) => /next/i.test(e.getAttribute('aria-label') ?? '')); const b = s?.closest('[role=button],button') ?? [...(row?.querySelectorAll('[role=button],button') ?? [])].pop(); if (!b) return null; const r = b.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; });
    if (!next) break;
    await t.clickAt(next); await sleep(3500);
  }
  throw new ReelError('Instagram’s calendar couldn’t be read, so nothing was pressed.');
}

async function instagram(t: Tab, j: Job): Promise<Posted> {
  const acc = accounts().instagram, cap = read(j, 'caption-us-ig.txt'), first = cap.replace(/\s+/g, ' ').slice(0, 26), H = Number(j.at.hh), h12 = H % 12 || 12, ap = H < 12 ? 'AM' : 'PM', clock = `${h12}:${j.at.mm} ${ap}`;
  if (!acc) throw new ReelError('Which Instagram account is it? posting.json doesn’t say.');
  const mineOf = (l: { time: string; text: string }[]) => l.filter((x) => x.text.replace(/\s+/g, ' ').includes(first));
  j.say('Instagram: looking at the calendar');
  const before = await igDay(t, j), mine = mineOf(before);
  if (mine.some((x) => x.time === clock)) return { status: 'scheduled', note: 'It was on the calendar already; nothing was pressed.' };
  if (mine.length) throw new ReelError(`It is on the calendar already, but at ${mine[0].time}. Change or remove that one first.`);
  if (before.some((x) => x.time === clock)) throw new ReelError(`Another post already stands at ${clock} that day. Nothing was pressed.`);
  if (!await t.ev((h: string) => [...document.querySelectorAll('a[href]')].some((a) => a.getAttribute('href') === `/${h}/`), acc.handle)) throw new ReelError(`The posting browser is on another Instagram account than @${acc.handle}.`);
  j.say('Instagram: uploading the reel');
  let set = false;
  for (let i = 0; i < 5 && !set; i++) { await t.click('button,[role=button],div', { text: 'Schedule content', scroll: false }); await sleep(2500); set = await t.setFile('input[type=file]', path.join(j.dir, 'reel-v1.mp4')); }
  if (!set) throw new ReelError('Instagram didn’t ask for the video.');
  await t.wait('Instagram’s crop step', 120, async () => { const ok = await t.spot('button,[role=button]', { text: 'OK', within: '[role=dialog]' }); if (ok) await t.clickAt(ok); return t.spot('[role=button],button,div', { text: 'Next', within: '[role=dialog]' }); });
  await t.click('svg[aria-label="Select crop"]', { scroll: false });
  await t.click('span,div', { text: 'Original', within: '[role=dialog]' });
  await t.click('[role=button],button,div', { text: 'Next', within: '[role=dialog]', scroll: false });
  await t.wait('The cover step', 40, () => t.spot('span,div', { text: 'Cover photo' }));
  if (!await t.setFile('[role=dialog] input[type=file]', path.join(j.dir, 'cover.jpg'))) throw new ReelError('Instagram’s cover step has no place for the picture.');
  await sleep(4500);
  await t.click('[role=button],button,div', { text: 'Next', within: '[role=dialog]', scroll: false });
  j.say('Instagram: caption, AI label and time');
  await t.fill('[role=dialog] [contenteditable="true"]', cap);
  // A list of hashtags may open over the fields: the title bar closes it.
  const bar = await t.spot('[role=dialog] [role=heading], [role=dialog] h1, [role=dialog] div', { text: 'New reel', scroll: false });
  if (bar) await t.clickAt(bar);
  const toggle = async (label: string, want: boolean) => {
    const now = () => t.ev((label: string) => { const l = [...document.querySelectorAll<HTMLElement>('[role=dialog] span,[role=dialog] div')].find((e) => e.children.length === 0 && (e.innerText ?? '').trim() === label); let n: Element | null = l ?? null, b: HTMLInputElement | null = null; for (let i = 0; i < 8 && n && !b; i++) { n = n.parentElement; b = n?.querySelector<HTMLInputElement>('input[type=checkbox],[role=switch]') ?? null; } if (!b) return null; b.scrollIntoView({ block: 'center' }); const r = b.getBoundingClientRect(); return { on: b.checked ?? b.getAttribute('aria-checked') === 'true', x: r.x + r.width / 2, y: r.y + r.height / 2 }; }, label);
    const a = await t.wait(label, 12, now);
    if (a.on !== want) { await t.clickAt(a); await sleep(900); }
    if ((await now())?.on !== want) throw new ReelError(`Instagram’s “${label}” didn’t switch.`);
  };
  await toggle('Add AI label', true);
  await toggle('Schedule content', true);
  const label = `${j.at.dow}, ${MONTHS[j.at.m - 1].slice(0, 3)} ${j.at.d}, ${j.at.y}`;
  const dates = () => t.ev(() => [...document.querySelectorAll<HTMLElement>('[role=dialog] [role=button],[role=dialog] button')].map((e) => (e.innerText ?? '').trim()).filter((x) => /^[A-Z][a-z]{2}, [A-Z][a-z]{2} \d+, \d{4}$/.test(x)));
  if (!(await dates()).includes(label)) {
    const cur = (await dates())[0];
    if (!cur) throw new ReelError('Instagram’s date field wasn’t found.');
    await t.click('[role=button],button', { text: cur, within: '[role=dialog]' });
    await sleep(900);
    await calendarPick(t, j.at.y, j.at.m, j.at.d, 'Instagram');
  }
  for (const [l, k] of [['Hours', String(h12).padStart(2, '0')], ['Minutes', j.at.mm], ['AM PM', ap[0]]] as const) { await t.click(`[role=dialog] input[aria-label="${l}"]`); await t.typeKeys(k); await sleep(400); }
  const b = await t.ev(() => { const g = (l: string) => { const i = document.querySelector<HTMLInputElement>(`[role=dialog] input[aria-label="${l}"]`); return i ? i.getAttribute('aria-valuetext') || i.getAttribute('aria-valuenow') || i.value : null; }; return { h: g('Hours'), m: g('Minutes'), ap: g('AM PM'), cap: document.querySelector<HTMLElement>('[role=dialog] [contenteditable="true"]')?.innerText ?? '' }; });
  const d = await dates();
  if (!d.includes(label) || Number(b.h) !== h12 || Number(b.m) !== Number(j.at.mm) || String(b.ap).toUpperCase() !== ap || !same(b.cap, cap)) throw new ReelError(`Instagram’s fields didn’t read back right (${d[0] ?? 'no date'}, ${b.h}:${b.m} ${b.ap}${same(b.cap, cap) ? '' : ', the caption differs'}). Nothing was pressed.`);
  if (j.dry) return { status: 'ready', note: `Everything read back right: ${label}, ${clock}, AI label on, the caption in place. That day the calendar holds: ${before.map((x) => x.time).join(', ') || 'nothing yet'}. Schedule was not pressed.` };
  j.say('Instagram: scheduling');
  if (j.signal.aborted) throw new ReelError('Stopped.');
  await t.click('[role=button],button,div', { text: 'Schedule', within: '[role=dialog]', scroll: false });
  await t.wait('Instagram’s “has been scheduled”', 240, () => t.ev(() => /has been scheduled/i.test(document.body.innerText) || null));
  const after = mineOf(await igDay(t, j)).filter((x) => x.time === clock);
  return { status: 'scheduled', note: after.length === 1 ? `Cover and AI label on; the calendar shows it once, ${label} at ${clock}.` : `Instagram said it is scheduled, but the calendar shows it ${after.length} times: have a look.` };
}

async function facebook(t: Tab, j: Job): Promise<Posted> {
  const acc = accounts().facebook, cap = read(j, 'caption-us-fb.txt'), first = cap.replace(/\s+/g, ' ').slice(0, 40);
  if (!acc) throw new ReelError('Which Facebook Page is it? posting.json doesn’t say.');
  const when = `${j.at.d} ${MONTHS[j.at.m - 1]}`, hm = `${j.at.hh}:${j.at.mm}`;
  const listed = async () => {
    await t.go(`https://business.facebook.com/latest/posts/scheduled_posts?asset_id=${acc.assetId}&business_id=${acc.businessId}`);
    await sleep(9000);
    await needLogin(t, 'facebook');
    await t.wait('The Page’s scheduled list', 40, () => t.ev(() => /Scheduled/.test(document.body.innerText) || null));
    return t.ev((first: string) => { const L = document.body.innerText.split('\n').map((x) => x.replace(/\s+/g, ' ').trim()).filter((x) => x && x !== '​'); return L.map((x, i) => (x.startsWith(first) ? L.slice(i, i + 9).join(' | ') : '')).filter(Boolean); }, first);
  };
  j.say('Facebook: looking at what is scheduled');
  const was = await listed();
  if (was.some((x) => x.includes(when) && x.includes(hm))) return { status: 'scheduled', note: 'It was in the Page’s scheduled list already; nothing was pressed.' };
  if (was.length) throw new ReelError('It is in the Page’s scheduled list already, at another time. Change or remove that one first.');
  j.say('Facebook: uploading the reel');
  await t.go(`https://business.facebook.com/latest/reels_composer/?asset_id=${acc.assetId}&business_id=${acc.businessId}`);
  await t.wait('Facebook’s “Create reel”', 60, () => t.spot('[role=button],span,div', { text: 'Add video' }));
  // The Page only: Instagram has its own scheduling.
  const to = () => t.ev(() => (document.querySelector<HTMLElement>('[role=combobox]')?.innerText ?? '').replace(/[​\n]+/g, ' ').trim());
  await t.wait('Facebook’s “Post to”', 30, () => t.spot('[role=combobox]', { scroll: false }));
  if (!same(await to(), acc.page)) {
    const ig = accounts().instagram?.handle ?? '';
    // A click before the page is ready leaves the list shut: open it again until the Instagram row shows.
    const option = () => t.spot('[role=option],[role=menuitemcheckbox],label', { text: ig, starts: true });
    let row: Awaited<ReturnType<typeof option>> = null;
    for (let i = 0; i < 4 && !row; i++) {
      if (await t.ev(() => document.querySelector('[role=combobox]')?.getAttribute('aria-expanded')) !== 'true') await t.click('[role=combobox]');
      row = await t.wait('Facebook’s “Post to” list', 6, option).catch(() => null);
    }
    if (!row) throw new ReelError('Facebook’s “Post to” list wasn’t found.');
    await t.clickAt(row); await sleep(700);
    const head = await t.spot('span,div', { text: 'Create reel' }); if (head) await t.clickAt({ x: head.x + 500, y: head.y });
    await sleep(900);
  }
  if (!same(await to(), acc.page)) throw new ReelError(`Facebook would post to “${await to()}”, not only to the Page. Nothing was pressed.`);
  await t.choose(path.join(j.dir, 'reel-v1.mp4'), () => t.click('[role=button],span,div', { text: 'Add video' }));
  await t.wait('Facebook’s copyright check', 420, () => t.ev(() => /safe to publish/i.test(document.body.innerText) || null));
  j.say('Facebook: thumbnail, text and tags');
  await t.click('span,div', { text: 'Upload image', seconds: 60 });
  await sleep(1500);
  await t.choose(path.join(j.dir, 'cover.jpg'), () => t.click('a,span,div,[role=button]', { text: 'Upload Image', last: true }));
  await t.wait('The thumbnail', 60, () => t.ev(() => /change image/i.test(document.body.innerText) || null));
  await t.fill('[contenteditable="true"]', cap);
  const rd = await t.spot('span,div', { text: 'Reel details' }); if (rd) await t.clickAt({ x: rd.x + 320, y: rd.y });
  if (!same(await t.text('[contenteditable="true"]') ?? '', cap)) throw new ReelError('Facebook’s text didn’t read back right. Nothing was pressed.');
  const tagBox = () => t.ev(() => { const h = [...document.querySelectorAll('span,div')].find((x) => x.children.length === 0 && (x.textContent ?? '').trim() === 'Tags'); let c: Element | null = h ?? null; for (let i = 0; i < 8 && c; i++) { c = c.parentElement; const q = c?.querySelector<HTMLInputElement>('input'); if (q) { q.scrollIntoView({ block: 'center' }); q.focus(); const r = q.getBoundingClientRect(); return { x: r.x + Math.min(40, r.width / 2), y: r.y + r.height / 2, text: (c as HTMLElement).innerText }; } } return null; });
  const tags: string[] = JSON.parse(read(j, 'keywords.json')).facebook_tags ?? [];
  for (const tag of tags.slice(0, 8)) { const p = await tagBox(); if (!p) break; await t.clickAt(p); await t.send('Input.insertText', { text: tag }); await sleep(900); await t.enter(); await sleep(700); }
  const tagged = ((await tagBox())?.text ?? '').split('\n').map((x) => x.replace(/​/g, '').trim()).filter((x) => x && !/^(Tags|optional|•)/i.test(x) && !/maximum number/i.test(x));
  for (let i = 0; i < 2; i++) { await t.click('[role=button],button,span,div', { text: 'Next', last: true, scroll: false }); await sleep(4500); }
  await t.wait('Facebook’s scheduling step', 40, () => t.spot('span,div', { text: 'Scheduling options' }));
  await t.click('span,div,[role=button]', { text: 'Schedule', scroll: false });
  await sleep(1500);
  // The date is a text field (dd/mm/yyyy): typed in, as a person would; the calendar only if that doesn't read back right.
  const typed = `${String(j.at.d).padStart(2, '0')}/${String(j.at.m).padStart(2, '0')}/${j.at.y}`, dateNow = () => t.ev(() => document.querySelector<HTMLInputElement>('input[placeholder="dd/mm/yyyy"]')?.value ?? '');
  await t.fill('input[placeholder="dd/mm/yyyy"]', typed); await t.enter(); await sleep(900);
  { const so0 = await t.spot('span,div', { text: 'Scheduling options' }); if (so0) await t.clickAt({ x: so0.x + 320, y: so0.y }); await sleep(700); }
  if (![typed, `${when} ${j.at.y}`].includes((await dateNow()).trim())) {
    await t.click('input[placeholder="dd/mm/yyyy"]'); await sleep(900);
    await calendarPick(t, j.at.y, j.at.m, j.at.d, 'Facebook');
  }
  for (const [l, k] of [['hours', j.at.hh], ['minutes', j.at.mm]] as const) { await t.click(`input[aria-label="${l}"]`); await t.typeKeys(k); await sleep(300); }
  const so = await t.spot('span,div', { text: 'Scheduling options' }); if (so) await t.clickAt({ x: so.x + 320, y: so.y });
  const f = await t.ev(() => { const v = (l: string) => { const i = document.querySelector<HTMLInputElement>(`input[aria-label="${l}"]`); return i ? i.value || i.getAttribute('aria-valuetext') || i.getAttribute('aria-valuenow') || i.placeholder || '' : ''; }; const box = document.querySelector('input[aria-label="hours"]')?.closest('div')?.parentElement?.parentElement; return { d: document.querySelector<HTMLInputElement>('input[placeholder="dd/mm/yyyy"]')?.value ?? '', h: v('hours'), m: v('minutes'), near: (box?.innerText ?? '').replace(/\s+/g, ' '), tz: /Asia\/(Kolkata|Calcutta)/.test(document.body.innerText) }; });
  const timeOk = (f.h !== '' && Number(f.h) === Number(j.at.hh) && f.m !== '' && Number(f.m) === Number(j.at.mm)) || f.near.replace(/\s/g, '').includes(hm);
  if (f.d !== `${when} ${j.at.y}` || !timeOk || !f.tz) throw new ReelError(`Facebook’s date and time didn’t read back right (${f.d || 'no date'}, ${f.h}:${f.m} ${f.near.slice(0, 40)}). Nothing was pressed.`);
  if (j.dry) return { status: 'ready', note: `Everything read back right: ${f.d}, ${hm}, the Page only, text, thumbnail and ${tagged.length} tags in place. Schedule was not pressed.` };
  j.say('Facebook: scheduling');
  if (j.signal.aborted) throw new ReelError('Stopped.');
  await t.click('[role=button],button,span,div', { text: 'Schedule', last: true, scroll: false });
  await t.wait('Facebook’s “Reel scheduled”', 120, () => t.ev(() => /reel scheduled/i.test([...document.querySelectorAll<HTMLElement>('[role=dialog]')].map((d) => d.innerText).join(' ')) || null));
  const done = await t.spot('[role=button],span,div', { text: 'Done' }); if (done) await t.clickAt(done);
  // A reel shows in the list once Facebook has processed it.
  let right: string[] = [];
  for (let i = 0; i < 6 && !right.length; i++) { if (i) await sleep(30_000); right = (await listed()).filter((x) => x.includes(when) && x.includes(hm)); }
  return { status: 'scheduled', note: `Thumbnail in place; tags: ${tagged.join(', ') || 'none'}. ${right.length === 1 ? `The Page’s list shows it once, ${when} ${hm}.` : `The Page’s list shows it ${right.length} times at that time: have a look.`}` };
}

async function youtube(t: Tab, j: Job): Promise<Posted> {
  const acc = accounts().youtube;
  if (!acc) throw new ReelError('Which YouTube channel is it? posting.json doesn’t say.');
  const [title, ...rest] = read(j, 'youtube.txt').split('\n'), body = rest.join('\n').trim(), cut = body.lastIndexOf('\n\nTags: ');
  const description = (cut < 0 ? body : body.slice(0, cut)).trim(), tags = cut < 0 ? [] : body.slice(cut + 8).split(',').map((x) => x.trim()).filter(Boolean);
  const day = `${j.at.d} ${MONTHS[j.at.m - 1].slice(0, 3)} ${j.at.y}`, hm = `${j.at.hh}:${j.at.mm}`, D = 'ytcp-uploads-dialog';
  j.say('YouTube: looking in Studio');
  await t.go(`https://studio.youtube.com/channel/${acc.channelId}/videos/short`);
  await sleep(9000);
  await needLogin(t, 'youtube');
  await t.wait('Your list of Shorts in Studio', 40, () => t.ev((c: string) => (location.href.includes(c) && !!document.querySelector('ytcp-video-row')) || null, acc.channelId));
  const row = await t.ev((title: string) => { const r = [...document.querySelectorAll<HTMLElement>('ytcp-video-row')].find((x) => x.innerText.includes(title)); return r ? { text: r.innerText.replace(/\s+/g, ' '), href: r.querySelector('a[href*="/video/"]')?.getAttribute('href') ?? '', vi: /\/vi(?:_webp)?\/([\w-]{11})\//.exec(r.innerHTML)?.[1] ?? '' } : null; }, title);
  let draftId = '', draft = false;
  if (row) {
    const id = /\/video\/([\w-]+)/.exec(row.href)?.[1] || row.vi || undefined, link = id ? `https://youtube.com/shorts/${id}` : undefined;
    if (/Scheduled/i.test(row.text)) return { status: 'scheduled', link, note: 'It was scheduled in Studio already; nothing was pressed.' };
    // A draft left by an earlier try that stopped before Schedule took: finish that one instead of uploading again.
    // A draft's row has no link to its page, so its id comes from the thumbnail or, failing that, from the draft's window.
    if (/Edit draft|\bDraft\b/i.test(row.text)) {
      if (j.dry) return { status: 'ready', link, note: 'Signed in to the right channel. A draft of this video from an earlier try is in Studio; scheduling finishes that draft instead of uploading again.' };
      draft = true; draftId = id ?? '';
    } else throw new ReelError(`A video with this title is in Studio already (${/Draft|Private|Public|Unlisted/i.exec(row.text)?.[0] ?? 'not scheduled'}). Finish or delete it there first; nothing was pressed.`);
  }
  if (j.dry) return { status: 'ready', note: 'Signed in to the right channel, and the title is free. The upload itself isn’t tried without scheduling, because Studio keeps a draft of it.' };
  if (draft) {
    j.say('YouTube: finishing the draft from an earlier try');
    await t.ev((title: string) => { const r = [...document.querySelectorAll<HTMLElement>('ytcp-video-row')].find((x) => x.innerText.includes(title)); r?.setAttribute('data-hq-draft', '1'); }, title);
    await t.click('[data-hq-draft] *', { text: 'Edit draft', seconds: 30 });
    // Studio's newer layout opens a draft as a full "Video details" page; its "Review and publish" opens the same uploads
    // window (Details, Video elements, Checks, Visibility) the rest of this step works in.
    const where = await t.wait('Studio’s draft', 60, async () => (await t.spot(`${D} #title-textarea #textbox`, { scroll: false })) ? 'dialog' : (await t.spot('ytcp-button#review-and-publish', { scroll: false })) ? 'page' : null);
    if (where === 'page') { await sleep(3000); await t.click('ytcp-button#review-and-publish', { scroll: false }); }
  } else {
    j.say('YouTube: uploading');
    await t.go(`https://studio.youtube.com/channel/${acc.channelId}/videos/upload?d=ud`);
    await t.wait('Studio’s upload window', 40, async () => (await t.setFile('input[type=file][name=Filedata]', path.join(j.dir, 'reel-v1.mp4'))) || null);
  }
  await t.wait('Studio’s details', 120, () => t.spot(`${D} #title-textarea #textbox`, { scroll: false }));
  await sleep(6000);
  await t.fill(`${D} #title-textarea #textbox`, title);
  await t.fill(`${D} #description-textarea #textbox`, description);
  if (!same(await t.text(`${D} #title-textarea #textbox`) ?? '', title) || !same(await t.text(`${D} #description-textarea #textbox`) ?? '', description)) throw new ReelError('Studio’s title or description didn’t read back right. A draft stays in Studio.');
  j.say('YouTube: cover, playlist and settings');
  await t.wait('Studio’s thumbnail', 30, async () => (await t.setFile(`${D} input#file-loader`, path.join(j.dir, 'cover.jpg'))) || null);
  await sleep(5000);
  const playlist = series().youtubePlaylist;
  if (playlist && !draft) { // a draft has its playlist from the earlier try, and clicking it again would take it off
    await t.click(`${D} ytcp-video-metadata-playlists ytcp-dropdown-trigger`); await sleep(2000);
    await t.click('ytcp-playlist-dialog *', { text: playlist, starts: true }); await sleep(700);
    await t.click('ytcp-playlist-dialog button, ytcp-playlist-dialog ytcp-button', { text: 'Done' }); await sleep(1200);
  }
  await t.click(`${D} tp-yt-paper-radio-button[name=VIDEO_MADE_FOR_KIDS_NOT_MFK]`); await sleep(500);
  await t.click(`${D} #toggle-button`); await sleep(2000);
  await t.click(`${D} tp-yt-paper-radio-button[name=VIDEO_HAS_ALTERED_CONTENT_YES]`); await sleep(800);
  await t.ev((keep: string[]) => { for (const c of document.querySelectorAll<HTMLElement>('ytcp-uploads-dialog #tags-container ytcp-chip')) if (!keep.includes(c.innerText.trim().toLowerCase())) c.querySelector<HTMLElement>('#delete-icon, ytcp-icon-button')?.click(); }, tags.map((x) => x.toLowerCase()));
  await sleep(800);
  const chips = () => t.ev(() => [...document.querySelectorAll<HTMLElement>('ytcp-uploads-dialog #tags-container ytcp-chip')].map((c) => c.innerText.trim()));
  for (const tag of tags) { if ((await chips()).some((c) => c.toLowerCase() === tag.toLowerCase())) continue; await t.click(`${D} #tags-container input#text-input`); await t.send('Input.insertText', { text: tag }); await sleep(200); await t.enter(); await sleep(350); }
  const set = await t.ev(() => { const on = (n: string) => document.querySelector(`ytcp-uploads-dialog tp-yt-paper-radio-button[name=${n}]`)?.getAttribute('aria-checked') === 'true', d = document.querySelector<HTMLElement>('ytcp-uploads-dialog'); return { ai: on('VIDEO_HAS_ALTERED_CONTENT_YES'), kids: on('VIDEO_MADE_FOR_KIDS_NOT_MFK'), id: /(?:youtube\.com\/shorts\/|youtu\.be\/)([\w-]+)/.exec(`${d?.innerText ?? ''} ${[...(d?.querySelectorAll('a') ?? [])].map((a) => a.getAttribute('href')).join(' ')}`)?.[1] ?? '' }; });
  if (!set.ai || !set.kids) throw new ReelError('Studio’s AI use or audience didn’t switch. A draft stays in Studio.');
  if (!set.id) set.id = draftId;
  for (let i = 0; i < 3; i++) { await t.click(`${D} #next-button`, { scroll: false }); await sleep(3500); if (await t.spot(`${D} #second-container-expand-button`, { scroll: false })) break; }
  j.say('YouTube: setting the time');
  await t.click(`${D} #second-container-expand-button`); await sleep(2000);
  await t.click(`${D} #datepicker-trigger`); await sleep(1500);
  await t.click('ytcp-date-picker input'); await t.key('a', 'KeyA', 65, 2); await t.send('Input.insertText', { text: day }); await t.enter(); await sleep(1500);
  await t.click(`${D} ytcp-visibility-scheduler input`); await t.key('a', 'KeyA', 65, 2); await t.send('Input.insertText', { text: hm }); await t.enter(); await sleep(1200);
  const st = () => t.ev(() => { const d = document.querySelector('ytcp-uploads-dialog')!; return { date: d.querySelector<HTMLElement>('#datepicker-trigger')?.innerText.trim() ?? '', time: d.querySelector<HTMLInputElement>('ytcp-visibility-scheduler input')?.value ?? '', txt: (d.querySelector<HTMLElement>('ytcp-visibility-scheduler')?.innerText ?? '').replace(/\s+/g, ' '), btn: d.querySelector<HTMLElement>('#done-button')?.innerText.trim() ?? '' }; });
  if (!/GMT\+0?5:?30/.test((await st()).txt)) {
    await t.click(`${D} ytcp-visibility-scheduler *`, { text: 'Time zone' }); await sleep(1500);
    await t.click('tp-yt-paper-item, ytcp-text-menu *', { text: '(GMT+0530)', starts: true });
    await sleep(1200);
  }
  const r = await st();
  if (r.date !== day || r.time !== hm || !/GMT\+0?5:?30/.test(r.txt) || r.btn !== 'Schedule') throw new ReelError(`Studio’s date and time didn’t read back right (${r.date}, ${r.time}, ${r.btn}). A draft stays in Studio.`);
  j.say('YouTube: scheduling');
  if (j.signal.aborted) throw new ReelError('Stopped. A draft stays in Studio.');
  await t.click(`${D} #done-button`, { scroll: false });
  // Studio can answer Schedule with a checks warning, or stay open while it saves: wait for the window to close or say it's scheduled.
  for (let i = 0; i < 20; i++) {
    await sleep(3000);
    const w = await t.ev(() => {
      const vis = (e: Element | null) => !!e && (e as HTMLElement).getBoundingClientRect().width > 0;
      const up = document.querySelector('ytcp-uploads-dialog'), btn = up?.querySelector('#done-button') ?? null;
      const said = [...document.querySelectorAll<HTMLElement>('ytcp-video-share-dialog, ytcp-uploads-still-processing-dialog, tp-yt-paper-dialog')].filter(vis).map((d) => d.innerText).join(' ');
      return { open: vis(btn), done: /Video scheduled|scheduled/i.test(said), warn: /Schedule anyway/i.test(said) };
    });
    if (w.done || !w.open) break;
    if (w.warn) { await t.click('ytcp-button, button, tp-yt-paper-button', { text: 'Schedule anyway', seconds: 5 }).catch(() => undefined); continue; }
    if (i === 5) await t.click(`${D} #done-button`, { scroll: false }).catch(() => undefined);
  }
  await sleep(4000);
  if (!set.id) { // no id to open its page: read its row in the Shorts list instead
    await t.go(`https://studio.youtube.com/channel/${acc.channelId}/videos/short`); await sleep(9000);
    const now = await t.ev((title: string) => [...document.querySelectorAll<HTMLElement>('ytcp-video-row')].find((x) => x.innerText.includes(title))?.innerText.replace(/\s+/g, ' ') ?? '', title);
    if (!/Scheduled/i.test(now)) throw new ReelError(`Studio’s list says “${/Draft|Private|Public|Unlisted/i.exec(now)?.[0] ?? 'nothing'}” for it, not Scheduled. Look at it in Studio.`);
    return { status: 'scheduled', note: `${day} at ${hm} (India); Studio’s list shows it Scheduled.` };
  }
  await t.go(`https://studio.youtube.com/video/${set.id}/edit`);
  await sleep(9000);
  const ed = await t.ev(() => ({ title: document.querySelector<HTMLElement>('#title-textarea #textbox')?.innerText ?? '', vis: (document.querySelector<HTMLElement>('ytcp-video-metadata-visibility')?.innerText ?? '').replace(/\s+/g, ' ') }));
  if (!/Scheduled/i.test(ed.vis)) throw new ReelError(`Studio’s page says “${ed.vis.slice(0, 60) || 'nothing'}”, not Scheduled. Look at it in Studio.`);
  return { status: 'scheduled', link: `https://youtube.com/shorts/${set.id}`, note: `${day} at ${hm} (India), the cover, AI use Yes, ${tags.length} tags.${same(ed.title, title) ? '' : ' The title on the page differs: have a look.'}` };
}
/**
 * WhatsApp Status, by the owner's playbook: My Status only, the composer and the My status row are the only things read
 * (never the chat or status lists, never a picture of them), one press of Send, and posted only when My status shows it.
 * WhatsApp has no scheduler: this runs at the slot's time (flow.ts).
 */
async function whatsapp(t: Tab, j: Job): Promise<Posted> {
  const file = path.join(j.dir, 'whatsapp-status.mp4'), cap = read(j, 'caption-whatsapp.txt').replace(/\s+/g, ' ');
  if (!fs.existsSync(file) || fs.statSync(file).size > 9_900_000) throw new ReelError('The WhatsApp copy of the reel is missing or over 10 MB.');
  j.say('WhatsApp: opening');
  await t.go('https://web.whatsapp.com/');
  const st = await t.wait('WhatsApp Web', 90, () => t.ev(() => (document.querySelector('#pane-side') ? 'in' : document.querySelector('[data-ref], canvas[aria-label]') ? 'qr' : null)));
  if (st === 'qr') throw new ReelError('WhatsApp isn’t linked on the posting browser. Say “sign in to whatsapp” and scan the code with your phone.');
  await sleep(4000);
  if (await t.ev(() => document.querySelector('button[aria-label="Status"],[role=button][aria-label="Status"]')?.getAttribute('aria-pressed')) !== 'true') await t.click('button[aria-label="Status"],[role=button][aria-label="Status"]', { scroll: false });
  await sleep(15000); // My status syncs late in a fresh tab
  const mine = () => t.ev(() => document.querySelector<HTMLElement>('[data-testid="status-header"]')?.innerText.replace(/\s+/g, ' ').slice(0, 60) ?? '');
  const before = await mine();
  const COMPOSE = '[contenteditable=true][aria-label="Add a caption"]';
  j.say('WhatsApp: loading the reel');
  await t.choose(file, async () => {
    if (!await t.spot('[role=menuitem]', { text: 'Photos & videos', starts: true, scroll: false })) { await t.click('[aria-label="Add status"]', { scroll: false }); await sleep(1500); }
    await t.click('[role=menuitem]', { text: 'Photos & videos', starts: true, scroll: false });
  });
  const secs = Number((await t.wait('WhatsApp’s composer', 90, () => t.ev((c: string) => { const v = [...document.querySelectorAll('video')].map((x) => x.duration).filter((x) => x > 0); return document.querySelector(c) && v.length ? v[0] : null; }, COMPOSE))));
  await t.click(COMPOSE, { scroll: false });
  await t.send('Input.insertText', { text: cap });
  await sleep(1200);
  // The audience chip reads "Status" at first and gains "(Contacts)" once WhatsApp has loaded the privacy setting
  // (27 Nov 2026: Ep 15 failed at 05:28 on a plain "Status"). Wait up to 20 s for it; a plain "Status" chip still
  // means My Status and is accepted, any other audience ("Status (Excluded 3)", "Status (Only share with 5)") is not.
  // Only the composer's own panel is read (the nearest ancestor that holds no chat list), never the left rail's Status button.
  const AUD_OK = ['Status (Contacts)', 'Status'];
  const read1 = () => t.ev((c: string) => {
    const box = document.querySelector<HTMLElement>(c);
    let root: HTMLElement | null = box;
    while (root?.parentElement && root.parentElement !== document.body && !root.parentElement.querySelector('#pane-side')) root = root.parentElement;
    const aud = root ? [...root.querySelectorAll<HTMLElement>('button,[role=button]')].filter((e) => !e.hasAttribute('aria-pressed')).map((e) => (e.innerText ?? '').trim()).filter((x) => /^Status(?: \([^)]*\))?$/.test(x)) : [];
    return { cap: (box?.innerText ?? '').trim(), send: document.querySelectorAll('[aria-label="Send 1 selected"]').length, aud };
  }, COMPOSE);
  let c = await read1();
  for (let i = 0; i < 20 && !c.aud.includes('Status (Contacts)'); i++) { await sleep(1000); c = await read1(); }
  const ok = same(c.cap, cap) && c.send === 1 && c.aud.length === 1 && AUD_OK.includes(c.aud[0]);
  // The composer fills the window now, so this picture shows only the post.
  const rel = `review/posting-whatsapp.jpg`, shot = await t.shot(j.ep ? epFile(j.ep, rel) : path.join(j.dir, 'posting-whatsapp.jpg')).then(() => rel, () => undefined);
  const discard = async () => { await t.click('[aria-label="Close"]', { scroll: false }).catch(() => {}); await sleep(900); await t.click('button,[role=button]', { text: 'Discard', scroll: false, seconds: 5 }).catch(() => {}); };
  if (!ok || j.dry) {
    await discard();
    if (!ok) throw new ReelError(`WhatsApp’s composer didn’t read back right (${same(c.cap, cap) ? 'caption right' : 'the caption differs'}, ${c.send === 1 ? 'one Send' : `${c.send} Send buttons`}, audience ${c.aud.join(', ') || 'not found'}). Nothing was sent; your Status privacy is left as it is.`);
    return { status: 'ready', shot, note: `The reel (${Math.round(secs)} s) and the caption are in the composer, audience ${c.aud[0]}. It was discarded: nothing was sent.` };
  }
  j.say('WhatsApp: sending');
  if (j.signal.aborted) { await discard(); throw new ReelError('Stopped before Send.'); }
  j.sending?.();
  await t.click('[aria-label="Send 1 selected"]', { scroll: false });
  let row = '';
  for (let i = 0; i < 90; i++) { await sleep(2000); row = await mine(); if (row && row !== before && !/Sending|Click to add/i.test(row) && /Today|now|minute/i.test(row)) break; }
  if (!/Today|now|minute/i.test(row) || /Sending/i.test(row)) throw new ReelError(`Send was pressed once, but My status doesn’t show it yet (“${row || 'nothing'}”). It is not sent again: look at My status on your phone.`);
  return { status: 'scheduled', shot, note: `Posted to My Status (audience chip “${c.aud[0]}”); My status shows “${row}”.` };
}
const DO: Record<Platform, (t: Tab, j: Job) => Promise<Posted>> = { instagram, facebook, youtube, whatsapp };

// ---------- WhatsApp: the owner's approved chats (a series' posting.json "whatsappChats") ----------
// The guarded flow of the series' own tool (bohratoons/tools/wa_chats.py): one send per chat; no other chat is ever
// opened (a number by its own link, a group only by an exact title match whose composer names it); a chat with a typed
// draft is left alone; never Escape or Enter; Send pressed once, after the composer reads back right; never sent again.
export interface WaChat { kind: 'phone' | 'group'; target: string; title: string }
/** The approved chats, in order: {phone, chat} for a number, {group} for a group (or {kind, target, title}). */
export function waChats(): WaChat[] {
  const list = (accounts() as { whatsappChats?: any[] }).whatsappChats;
  if (!Array.isArray(list)) return [];
  return list.map((c): WaChat | null => {
    if (c?.kind === 'phone' || c?.kind === 'group') return c.target && c.title ? { kind: c.kind, target: String(c.target), title: String(c.title) } : null;
    if (c?.phone && c?.chat) return { kind: 'phone', target: String(c.phone).replace(/\D/g, ''), title: String(c.chat) };
    if (c?.group) return { kind: 'group', target: String(c.group), title: String(c.group) };
    return null;
  }).filter((c): c is WaChat => !!c && !!c.target);
}
async function whatsappChat(t: Tab, chat: WaChat, file: string, cap: string, o: { dry: boolean; signal: AbortSignal; sending: () => void; say: (s: string) => void }): Promise<Posted> {
  const label = `${chat.kind === 'group' ? 'Type a message to group ' : 'Type a message to '}${chat.title}`;
  o.say(`WhatsApp: opening ${chat.title}`);
  await t.go(chat.kind === 'phone' ? `https://web.whatsapp.com/send?phone=${encodeURIComponent(chat.target)}` : 'https://web.whatsapp.com/');
  const st = await t.wait('WhatsApp Web', 90, () => t.ev(() => (document.querySelector('#pane-side') ? 'in' : document.querySelector('[data-ref], canvas[aria-label]') ? 'qr' : null)));
  if (st === 'qr') throw new ReelError('WhatsApp isn’t linked on the posting browser. Say “sign in to whatsapp” and scan the code with your phone.');
  await sleep(4000);
  const composer = () => t.ev(() => { const b = document.querySelector<HTMLElement>('#main footer [contenteditable=true]'); return { label: b?.getAttribute('aria-label') ?? null, draft: (b?.innerText ?? '').trim(), title: (document.querySelector<HTMLElement>('#main header')?.innerText ?? '').split('\n')[0], invalid: [...document.querySelectorAll<HTMLElement>('[role=dialog]')].some((d) => /invalid|not on WhatsApp/i.test(d.innerText)) }; });
  if (chat.kind === 'group') {
    // the exact title only; a community's Announcements or a message-search hit is tried and refused by its composer label
    await t.fill('#side [role=textbox]', chat.target);
    await sleep(4000);
    const hits = await t.ev((title: string) => [...document.querySelectorAll<HTMLElement>('#pane-side span[title]')].filter((s) => s.getAttribute('title') === title).length, chat.target);
    if (!hits) throw new ReelError(`WhatsApp: the group “${chat.title}” wasn’t found. Nothing was opened or sent.`);
    let found = false;
    for (let h = 0; h < hits && !found; h++) {
      await t.click('#pane-side span[title]', { text: chat.target, scroll: true, seconds: 10, ...(h ? { last: true } : {}) });
      for (let i = 0; i < 8 && !found; i++) { await sleep(750); found = (await composer()).label === label; }
    }
    if (!found) throw new ReelError(`WhatsApp: no chat named “${chat.title}” with a composer of its own. Nothing was sent.`);
  }
  let c = await composer();
  for (let i = 0; i < 30 && !c.label && !c.invalid; i++) { await sleep(1000); c = await composer(); }
  if (c.invalid) throw new ReelError(`WhatsApp: ${chat.target} isn’t on WhatsApp. Nothing was sent.`);
  if (c.label !== label || c.title !== chat.title) throw new ReelError(`WhatsApp opened “${c.title || c.label || 'nothing'}”, not “${chat.title}”. Nothing was sent.`);
  if (c.draft) throw new ReelError(`WhatsApp: “${chat.title}” has a message typed in it already; it is left as it is. Nothing was sent.`);
  o.say(`WhatsApp: loading the reel for ${chat.title}`);
  await t.choose(file, async () => {
    if (!await t.spot('[role=menuitem]', { text: 'Photos & videos', starts: true, scroll: false })) { await t.click('#main button[aria-label="Attach"],#main [role=button][aria-label="Attach"]', { scroll: false }); await sleep(1500); }
    await t.click('[role=menuitem]', { text: 'Photos & videos', starts: true, scroll: false });
  });
  const COMPOSE = '[contenteditable=true][aria-label="Add a caption"]';
  await t.wait('WhatsApp’s composer', 90, () => t.ev((s: string) => (document.querySelector(s) && [...document.querySelectorAll('video')].some((v) => v.duration > 0) ? true : null), COMPOSE));
  await t.click(COMPOSE, { scroll: false });
  await t.send('Input.insertText', { text: cap });
  await sleep(1500);
  const read1 = () => t.ev((s: string) => ({ cap: (document.querySelector<HTMLElement>(s)?.innerText ?? '').trim(), send: document.querySelectorAll('[aria-label="Send 1 selected"]').length, title: (document.querySelector<HTMLElement>('#main header')?.innerText ?? '').split('\n')[0] }), COMPOSE);
  const r = await read1(), ok = same(r.cap, cap) && r.send === 1 && r.title === chat.title;
  const discard = async () => { await t.click('[aria-label="Close"]', { scroll: false }).catch(() => {}); await sleep(900); await t.click('button,[role=button]', { text: 'Discard', scroll: false, seconds: 5 }).catch(() => {}); };
  if (!ok || o.dry) {
    await discard();
    if (!ok) throw new ReelError(`WhatsApp’s composer for “${chat.title}” didn’t read back right (${same(r.cap, cap) ? 'caption right' : 'the caption differs'}, ${r.send === 1 ? 'one Send' : `${r.send} Send buttons`}, chat “${r.title}”). Nothing was sent.`);
    return { status: 'ready', note: `“${chat.title}”: the reel and the caption were in the composer and were discarded. Nothing was sent.` };
  }
  if (o.signal.aborted) { await discard(); throw new ReelError('Stopped before Send.'); }
  o.sending();
  await t.click('[aria-label="Send 1 selected"]', { scroll: false });
  // WhatsApp draws emoji as pictures: the row is found by the caption's plain words before the first emoji
  const key = cap.replace(/[^\x20-\x7E].*$/, '').trim().slice(0, 40);
  let row = '';
  for (let i = 0; i < 60 && !row; i++) { await sleep(2000); row = await t.ev((k: string) => { const m = [...document.querySelectorAll<HTMLElement>('#main [role=row]')].slice(-4).reverse().find((x) => x.innerText.includes(k)); return m && !m.querySelector('[data-icon="msg-time"]') ? m.innerText.slice(-60).replace(/\n/g, ' ') : ''; }, key); }
  if (!row) throw new ReelError(`Send was pressed once in “${chat.title}”, but the message isn’t shown as sent yet. It is not sent again: look at the chat on your phone.`);
  return { status: 'scheduled', note: `Sent to “${chat.title}”.` };
}
/**
 * The episode's reel to each approved chat that hasn't had it, in the order of posting.json, one at a time. `sending`
 * is told before each Send (so a restart never sends it again); `done` after each chat. With `dry`, nothing is sent.
 */
export async function postChats(ep: Episode, o: { signal: AbortSignal; dry?: boolean; skip: string[]; sending: (title: string) => void; done: (title: string, r: Posted | { error: string }) => void; say: (t: string) => void }): Promise<void> {
  if (busy) throw new ReelError('The posting browser is busy.');
  const pack = ep.pack!, dir = epFile(ep, pack.folder!), file = path.join(dir, 'whatsapp-status.mp4');
  const cap = (fs.existsSync(path.join(dir, 'caption-whatsapp-chats.txt')) ? fs.readFileSync(path.join(dir, 'caption-whatsapp-chats.txt'), 'utf8') : pack.whatsapp ?? '').replace(/\s+/g, ' ').trim();
  if (!fs.existsSync(file) || fs.statSync(file).size > 9_900_000) throw new ReelError('The WhatsApp copy of the reel is missing or over 10 MB.');
  if (!cap) throw new ReelError('There is no WhatsApp caption for the chats.');
  busy = true;
  try {
    for (const chat of waChats().filter((c) => !o.skip.includes(c.title))) {
      if (o.signal.aborted) break;
      let tab: Tab | null = null;
      try {
        tab = await Tab.open('about:blank', o.signal, [1680, 900]);
        o.done(chat.title, await whatsappChat(tab, chat, file, cap, { dry: !!o.dry, signal: o.signal, sending: () => o.sending(chat.title), say: o.say }));
      } catch (e) {
        // never a picture: the chat list would be in it
        o.done(chat.title, { error: o.signal.aborted ? 'Stopped.' : e instanceof ReelError ? e.message : `The page didn’t work as expected (${String((e as Error).message).slice(0, 120)}).` });
      } finally { await tab?.close(); }
    }
  } finally { busy = false; await closeBrowser(); }
}

// ---------- the daily YouTube comment ----------
export interface PinJob { label: string; id: string; text: string }
export interface Pinned { label: string; id: string; result: 'pinned' | 'already' | 'not public' | 'would pin' | 'failed'; note?: string }
/**
 * Once a Short is public: the prepared comment, posted once as the channel and pinned (Murtaza, 24 Nov 2026: "Yes, daily
 * check"). A video that already has a comment pinned by the channel is left alone, so nothing is ever posted twice.
 * With `dry`, only looks.
 */
export async function pinComments(list: PinJob[], o: { signal: AbortSignal; dry?: boolean }): Promise<Pinned[]> {
  const handle = accounts().youtube?.handle;
  if (!handle) throw new ReelError('Which YouTube handle is it? posting.json doesn’t say.');
  if (busy) throw new ReelError('The posting browser is busy.');
  busy = true;
  const out: Pinned[] = [];
  let t: Tab | null = null;
  try {
    t = await Tab.open('about:blank', o.signal, [1680, 1000]);
    for (const v of list) {
      if (o.signal.aborted) break;
      try {
        await t.go(`https://studio.youtube.com/video/${v.id}/edit`);
        await sleep(7000);
        await needLogin(t, 'youtube');
        const vis = await t.wait('Studio’s visibility', 40, () => t!.ev(() => document.querySelector<HTMLElement>('ytcp-video-metadata-visibility')?.innerText.replace(/\s+/g, ' ').trim() || null));
        if (!/\bPublic\b/.test(vis) || /\bScheduled\b/i.test(vis)) { out.push({ label: v.label, id: v.id, result: 'not public', note: vis.slice(0, 40) }); continue; }
        await t.go(`https://www.youtube.com/watch?v=${v.id}`);
        await sleep(6000);
        const comments = async () => {
          await t!.ev(() => document.querySelector('ytd-comments')?.scrollIntoView({ block: 'start' }));
          await sleep(2500);
          return t!.ev((h: string) => [...document.querySelectorAll<HTMLElement>('ytd-comment-thread-renderer')].slice(0, 10).map((c) => ({ mine: !!c.querySelector(`a[href="/${h}"], a[href$="/${h}"]`) || (c.querySelector<HTMLElement>('#author-text')?.innerText.trim() === h), pinned: !!c.querySelector('#pinned-comment-badge ytd-pinned-comment-badge-renderer, #pinned-comment-badge:not([hidden]) *') && /Pinned by/i.test(c.querySelector<HTMLElement>('#pinned-comment-badge')?.innerText ?? ''), text: (c.querySelector<HTMLElement>('#content-text')?.innerText ?? '').replace(/\s+/g, ' ').slice(0, 80) })), handle);
        };
        await t.wait('The comments', 40, () => t!.ev(() => !!document.querySelector('ytd-comments #simplebox-placeholder, ytd-comments ytd-comment-thread-renderer') || null).then(async (x) => { if (!x) await t!.ev(() => window.scrollBy(0, 700)); return x; }));
        const now = await comments(), first = v.text.replace(/\s+/g, ' ').slice(0, 40);
        if (now.some((c) => c.mine && c.pinned)) { out.push({ label: v.label, id: v.id, result: 'already' }); continue; }
        if (o.dry) { out.push({ label: v.label, id: v.id, result: 'would pin', note: `public and not pinned yet${now.some((c) => c.mine && c.text.startsWith(first.slice(0, 30))) ? ', but our comment is there unpinned' : ''}: it would get the comment` }); continue; }
        // Posted only when our comment isn't there yet (a run stopped between posting and pinning finds it).
        if (!now.some((c) => c.mine && c.text.startsWith(first.slice(0, 30)))) {
          await t.click('ytd-comments #simplebox-placeholder');
          await sleep(1200);
          await t.click('ytd-comments #contenteditable-root');
          await t.send('Input.insertText', { text: v.text });
          await sleep(1000);
          // YouTube's box shows each emoji as a picture: it is read back as the emoji its picture stands for
          const typed = await t.ev(() => { const root = document.querySelector('ytd-comments #contenteditable-root'); if (!root) return null; const walk = (n: Node): string => n.nodeType === 3 ? n.textContent ?? '' : n.nodeName === 'IMG' ? ((n as HTMLImageElement).alt || '') : n.nodeName === 'BR' ? '\n' : [...n.childNodes].map(walk).join('') + (/^(DIV|P)$/.test(n.nodeName) ? '\n' : ''); return walk(root); });
          if (!same(typed ?? '', v.text)) throw new ReelError('The comment didn’t read back right; nothing was posted.');
          await t.click('ytd-comments #submit-button button, ytd-comments #submit-button');
          await t.wait('The new comment', 40, async () => (await comments()).some((c) => c.mine && c.text.startsWith(first.slice(0, 30))) || null);
        }
        const menu = await t.ev((h: string, first: string) => { const c = [...document.querySelectorAll<HTMLElement>('ytd-comment-thread-renderer')].find((x) => (x.querySelector<HTMLElement>('#author-text')?.innerText.trim() === h || !!x.querySelector(`a[href$="/${h}"]`)) && (x.querySelector<HTMLElement>('#content-text')?.innerText ?? '').replace(/\s+/g, ' ').startsWith(first)); const b = c?.querySelector<HTMLElement>('#action-menu button, #action-menu yt-icon-button'); if (!b) return null; b.scrollIntoView({ block: 'center' }); const r = b.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; }, handle, first.slice(0, 30));
        if (!menu) throw new ReelError('The comment is posted, but its menu wasn’t found to pin it. Pin it by hand.');
        await t.clickAt(menu); await sleep(1200);
        await t.click('ytd-menu-service-item-renderer, tp-yt-paper-item', { text: 'Pin', scroll: false });
        await sleep(1200);
        await t.click('yt-confirm-dialog-renderer #confirm-button button, yt-confirm-dialog-renderer #confirm-button', { scroll: false, seconds: 10 });
        await sleep(3000);
        await t.go(`https://www.youtube.com/watch?v=${v.id}`); await sleep(6000);
        await t.wait('The comments', 40, () => t!.ev(() => !!document.querySelector('ytd-comments ytd-comment-thread-renderer') || null).then(async (x) => { if (!x) await t!.ev(() => window.scrollBy(0, 700)); return x; }));
        const after = await comments();
        out.push(after.some((c) => c.mine && c.pinned) ? { label: v.label, id: v.id, result: 'pinned' } : { label: v.label, id: v.id, result: 'failed', note: 'posted, but “Pinned by” doesn’t show yet: have a look' });
      } catch (e) {
        out.push({ label: v.label, id: v.id, result: 'failed', note: e instanceof ReelError ? e.message : String((e as Error).message).slice(0, 120) });
      }
    }
  } finally { await t?.close(); busy = false; await closeBrowser(); }
  return out;
}

/** One platform after the other; each tells its result. With `dry` nothing is scheduled: it stops before the last button. */
/**
 * A WhatsApp Status that isn't a Reels Factory episode (the series' own queue, moved from the owner's PC): its folder holds
 * whatsapp-status.mp4 and caption-whatsapp.txt, approved before it was queued.
 */
export async function postStatus(dir: string, o: { signal: AbortSignal; dry?: boolean; sending?: () => void }): Promise<Posted> {
  if (busy) throw new ReelError('The posting browser is busy.');
  busy = true;
  let tab: Tab | null = null;
  try {
    tab = await Tab.open('about:blank', o.signal, [1680, 900]);
    return await whatsapp(tab, { ep: null, dir, at: { y: 0, m: 1, d: 1, hh: '00', mm: '00', dow: 'Sun' }, say: () => {}, signal: o.signal, dry: !!o.dry, sending: o.sending });
  } finally { await tab?.close(); busy = false; await closeBrowser(); }
}

/**
 * A read-only look with the posting browser (metrics.ts: the Leo reels' numbers for Notion). Only navigate, read and
 * scroll are offered: nothing can be clicked or typed. It waits its turn like posting does and closes the browser after.
 */
export interface ReadTab { go(url: string): Promise<void>; ev<T = any>(fn: (...a: any[]) => T | Promise<T>, ...args: any[]): Promise<T>; wheel(dy: number): Promise<void> }
export async function withReadTab<T>(fn: (t: ReadTab) => Promise<T>, signal: AbortSignal): Promise<T> {
  if (busy) throw new ReelError('The posting browser is busy. Try again in a few minutes.');
  busy = true;
  let tab: Tab | null = null;
  try {
    tab = await Tab.open('about:blank', signal, [1696, 1000]);
    const t = tab;
    return await fn({ go: (u) => t.go(u), ev: (f, ...a) => t.ev(f, ...a), wheel: async (dy) => { await t.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: 900, y: 650, deltaX: 0, deltaY: dy }); } });
  } finally { await tab?.close(); busy = false; await closeBrowser(); }
}

export async function postAll(ep: Episode, list: Platform[], o: { signal: AbortSignal; dry?: boolean; sending?: () => void; say: (t: string) => void; done: (p: Platform, r: Posted | { error: string; shot?: string }) => void }): Promise<void> {
  if (busy) throw new ReelError('Another episode is being scheduled. Wait until it is done.');
  const pack = ep.pack!, dir = epFile(ep, pack.folder!), m = /^(\d{4})-(\d\d)-(\d\d)T(\d\d):(\d\d)$/.exec(pack.slot ?? '');
  if (!m) throw new ReelError('The slot isn’t set.');
  const at = { y: Number(m[1]), m: Number(m[2]), d: Number(m[3]), hh: m[4], mm: m[5], dow: DAYS[new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]))).getUTCDay()] };
  busy = true;
  try {
    for (const p of list) {
      let tab: Tab | null = null;
      try {
        o.say(`${TITLE[p]}: opening`);
        tab = await Tab.open('about:blank', o.signal, [1680, 900]);
        const r = await DO[p](tab, { ep, dir, at, say: o.say, signal: o.signal, dry: !!o.dry, sending: o.sending }), rel = `review/posting-${p}.jpg`;
        if (r.status === 'ready' && p !== 'whatsapp') r.shot = await tab.shot(epFile(ep, rel)).then(() => rel, () => undefined);
        o.done(p, r);
      } catch (e) {
        const rel = `review/posting-${p}.jpg`;
        // Never a picture of WhatsApp outside its composer: the chats would be in it.
        const shot = p === 'whatsapp' ? undefined : await tab?.shot(epFile(ep, rel)).then(() => rel, () => undefined);
        if (!(e instanceof ReelError)) console.warn('[reels] posting', p, (e as Error).message);
        o.done(p, { error: o.signal.aborted ? 'Stopped.' : e instanceof ReelError ? e.message : `The page didn’t work as expected (${String((e as Error).message).slice(0, 120)}).`, shot });
      } finally { await tab?.close(); }
      if (o.signal.aborted) break;
    }
  } finally { busy = false; await closeBrowser(); }
}

// ---------- taking a scheduled post off again (a corrected cut replaces it) ----------
/** removed: it was there once and is gone now; absent: it wasn't there; ready (dry): found once, Delete not pressed. */
export interface Unscheduled { status: 'removed' | 'absent' | 'ready'; note: string; shot?: string }
const visibleTexts = (t: Tab, within = 'body') => t.ev((w: string) => [...document.querySelectorAll<HTMLElement>(`${w} [role=button], ${w} button, ${w} [role=menuitem], ${w} tp-yt-paper-item`)].filter((e) => e.getBoundingClientRect().width > 0).map((e) => (e.innerText || e.getAttribute('aria-label') || '').replace(/\s+/g, ' ').trim()).filter((x) => x && x.length < 60).filter((x, i, a) => a.indexOf(x) === i).slice(0, 40), within);

async function igUnschedule(t: Tab, j: Job): Promise<Unscheduled> {
  const first = read(j, 'caption-us-ig.txt').replace(/\s+/g, ' ').slice(0, 26), H = Number(j.at.hh), clock = `${H % 12 || 12}:${j.at.mm} ${H < 12 ? 'AM' : 'PM'}`;
  const mine = async () => (await igDay(t, j)).filter((x) => x.text.replace(/\s+/g, ' ').includes(first) && x.time === clock);
  j.say('Instagram: finding the scheduled reel');
  const was = await mine();
  if (!was.length) return { status: 'absent', note: `Not on the calendar at ${clock}; nothing to remove.` };
  if (was.length > 1) throw new ReelError(`The calendar shows it ${was.length} times at ${clock}. Nothing was removed; look at it on Instagram.`);
  const tile = await t.ev((first: string, clock: string) => { const e = [...document.querySelectorAll<HTMLElement>('[role=button], a')].find((e) => { const x = (e.innerText ?? '').replace(/\s+/g, ' '), r = e.getBoundingClientRect(); return x.includes(first) && x.includes(clock) && r.width > 30 && r.width < 400; }); if (!e) return null; e.scrollIntoView({ block: 'center' }); const r = e.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; }, first, clock);
  if (!tile) throw new ReelError('Its tile on the calendar couldn’t be opened. Nothing was removed.');
  await t.clickAt(tile); await sleep(3500);
  const del = await t.wait('Instagram’s “Delete scheduled content”', 20, () => t.spot('[role=dialog] [role=button], [role=dialog] button, [role=dialog] div', { text: 'Delete scheduled content' }));
  if (j.dry) return { status: 'ready', note: `Found once at ${clock}, opened, and “Delete scheduled content” is there. Nothing was removed.` };
  if (j.signal.aborted) throw new ReelError('Stopped. Nothing was removed.');
  await t.clickAt(del); await sleep(2000);
  // Instagram asks once more
  const sure = await t.wait('Instagram’s confirmation', 15, () => t.spot('[role=dialog] [role=button], [role=dialog] button', { text: 'Delete', last: true }));
  await t.clickAt(sure); await sleep(5000);
  const left = await mine();
  if (left.length) throw new ReelError(`Instagram still shows it at ${clock} after Delete. Look at it on Instagram.`);
  return { status: 'removed', note: `Taken off the calendar (${clock}); the calendar no longer shows it.` };
}

async function fbUnschedule(t: Tab, j: Job): Promise<Unscheduled> {
  const acc = accounts().facebook, first = read(j, 'caption-us-fb.txt').replace(/\s+/g, ' ').slice(0, 40);
  if (!acc) throw new ReelError('Which Facebook Page is it? posting.json doesn’t say.');
  const list = async () => {
    await t.go(`https://business.facebook.com/latest/posts/scheduled_posts?asset_id=${acc.assetId}&business_id=${acc.businessId}`);
    await sleep(9000);
    await needLogin(t, 'facebook');
    await t.wait('The Page’s scheduled list', 40, () => t.ev(() => /Scheduled/.test(document.body.innerText) || null));
    return t.ev((first: string) => [...document.querySelectorAll<HTMLElement>('[role=row], tr')].filter((r) => (r.innerText ?? '').replace(/\s+/g, ' ').trim().startsWith(first)).length, first);
  };
  j.say('Facebook: finding the scheduled reel');
  const n = await list();
  if (!n) return { status: 'absent', note: 'Not in the Page’s scheduled list; nothing to remove.' };
  if (n > 1) throw new ReelError(`The Page’s scheduled list shows it ${n} times. Nothing was removed; look at it in Business Suite.`);
  // its own row's tick box: the list's actions then work on that row only
  const tick = await t.ev((first: string) => { const r = [...document.querySelectorAll<HTMLElement>('[role=row], tr')].find((r) => (r.innerText ?? '').replace(/\s+/g, ' ').trim().startsWith(first)); const b = r?.querySelector<HTMLElement>('input[type=checkbox], [role=checkbox]'); if (!b) return null; b.scrollIntoView({ block: 'center' }); const q = b.getBoundingClientRect(); return { x: q.x + q.width / 2, y: q.y + q.height / 2 }; }, first);
  if (!tick) throw new ReelError('Its row in the Page’s list has no tick box. Nothing was removed.');
  await t.clickAt(tick); await sleep(1500);
  // with a row ticked the list's "Actions" menu works on that row
  const actions = await t.wait('the list’s “Actions”', 12, () => t.spot('[role=button], button', { text: 'Actions', starts: true, scroll: false })).catch(() => null);
  if (!actions) { await t.clickAt(tick); throw new ReelError('With its row ticked the list shows no “Actions”. Nothing was removed.'); }
  await t.clickAt(actions); await sleep(1500);
  const items = await t.ev(() => [...document.querySelectorAll<HTMLElement>('[role=menuitem], [role=menu] [role=button], [role=menu] div, [role=listbox] [role=option]')].filter((e) => e.getBoundingClientRect().width > 0 && e.children.length < 3).map((e) => (e.innerText ?? '').replace(/​/g, '').replace(/\s+/g, ' ').trim()).filter((x) => x && x.length < 40).filter((x, i, a) => a.indexOf(x) === i));
  const del = items.find((x) => /^(Delete|Delete post|Delete reel|Delete posts)$/i.test(x));
  if (j.dry) { await t.key('Escape', 'Escape', 27); await sleep(500); await t.clickAt(tick); return { status: 'ready', note: `Found once. Its row's Actions menu offers: ${items.slice(0, 12).join(', ')}. Nothing was removed.` }; }
  if (!del) { await t.key('Escape', 'Escape', 27); await t.clickAt(tick); throw new ReelError(`Its Actions menu has no Delete (it offers: ${items.slice(0, 12).join(', ')}). Nothing was removed.`); }
  if (j.signal.aborted) throw new ReelError('Stopped. Nothing was removed.');
  await t.click('[role=menuitem], [role=menu] [role=button], [role=menu] div, [role=option]', { text: del, starts: true, scroll: false }); await sleep(2000);
  const sure = await t.wait('Facebook’s confirmation', 15, async () => (await t.spot('[role=dialog] [role=button], [role=dialog] button', { text: del, last: true })) ?? t.spot('[role=dialog] [role=button], [role=dialog] button', { text: 'Delete', last: true }));
  await t.clickAt(sure); await sleep(6000);
  if (await list()) throw new ReelError('The Page’s list still shows it after Delete. Look at it in Business Suite.');
  return { status: 'removed', note: 'Taken out of the Page’s scheduled list; the list no longer shows it.' };
}

async function ytUnschedule(t: Tab, j: Job): Promise<Unscheduled> {
  const acc = accounts().youtube, title = read(j, 'youtube.txt').split('\n')[0];
  if (!acc) throw new ReelError('Which YouTube channel is it? posting.json doesn’t say.');
  const rows = async () => {
    await t.go(`https://studio.youtube.com/channel/${acc.channelId}/videos/short`);
    await sleep(9000);
    await needLogin(t, 'youtube');
    await t.wait('Your list of Shorts in Studio', 40, () => t.ev((c: string) => (location.href.includes(c) && !!document.querySelector('ytcp-video-row')) || null, acc.channelId));
    return t.ev((title: string) => [...document.querySelectorAll<HTMLElement>('ytcp-video-row')].filter((x) => x.innerText.includes(title)).map((x) => x.innerText.replace(/\s+/g, ' ')), title);
  };
  j.say('YouTube: finding the scheduled Short');
  const was = await rows();
  if (!was.length) return { status: 'absent', note: 'Not in Studio; nothing to remove.' };
  if (was.length > 1) throw new ReelError(`Studio has ${was.length} videos with this title. Nothing was removed; look at them in Studio.`);
  if (!/Scheduled/i.test(was[0])) throw new ReelError(`The video in Studio isn’t scheduled (${/Draft|Private|Public|Unlisted/i.exec(was[0])?.[0] ?? 'unknown'}), so it was left alone.`);
  const row = await t.ev((title: string) => { const r = [...document.querySelectorAll<HTMLElement>('ytcp-video-row')].find((x) => x.innerText.includes(title))!; r.setAttribute('data-hq-gone', '1'); r.scrollIntoView({ block: 'center' }); const q = r.getBoundingClientRect(); return { x: q.x + q.width / 2, y: q.y + q.height / 2 }; }, title);
  await t.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: row.x, y: row.y }); await sleep(1500);
  await t.click('[data-hq-gone] [aria-label="Options"], [data-hq-gone] #menu-button', { seconds: 15, what: 'its Options menu' });
  await sleep(1500);
  const items = await t.ev(() => [...document.querySelectorAll<HTMLElement>('tp-yt-paper-item, ytcp-text-menu [role=menuitem], ytcp-ve[role=menuitem], [role=menuitem]')].filter((e) => e.getBoundingClientRect().width > 0).map((e) => (e.innerText ?? '').replace(/\s+/g, ' ').trim()).filter((x) => x && x.length < 40).filter((x, i, a) => a.indexOf(x) === i));
  const del = items.find((x) => /^Delete forever$/i.test(x));
  if (j.dry) { await t.key('Escape', 'Escape', 27); return { status: 'ready', note: `Found once, Scheduled. Its menu offers: ${items.join(', ')}. Nothing was removed.` }; }
  if (!del) throw new ReelError(`Its menu has no “Delete forever” (it offers: ${items.join(', ')}). Nothing was removed.`);
  if (j.signal.aborted) throw new ReelError('Stopped. Nothing was removed.');
  await t.click('tp-yt-paper-item, tp-yt-iron-dropdown *', { text: 'Delete forever' }); await sleep(2000);
  await t.click('ytcp-dialog #confirm-checkbox, ytcp-confirmation-dialog #confirm-checkbox, #confirm-checkbox', { seconds: 15, what: 'Studio’s “I understand” box' }); await sleep(800);
  await t.click('ytcp-dialog #confirm-button, ytcp-confirmation-dialog #confirm-button, #confirm-button', { seconds: 15, what: 'Studio’s “Delete forever” button' }); await sleep(8000);
  if ((await rows()).length) throw new ReelError('Studio still lists it after Delete forever. Look at it in Studio.');
  return { status: 'removed', note: 'Deleted from Studio; the Shorts list no longer shows it.' };
}

const UNDO: Partial<Record<Platform, (t: Tab, j: Job) => Promise<Unscheduled>>> = { instagram: igUnschedule, facebook: fbUnschedule, youtube: ytUnschedule };
/** Takes one episode's scheduled posts off, one platform after the other (WhatsApp Status is HeyZubi's own and isn't here). */
export async function unscheduleAll(ep: Episode, list: Platform[], o: { signal: AbortSignal; dry?: boolean; say: (t: string) => void; done: (p: Platform, r: Unscheduled | { error: string; shot?: string }) => void }): Promise<void> {
  if (busy) throw new ReelError('The posting browser is busy with another episode. Wait until it is done.');
  const pack = ep.pack!, dir = epFile(ep, pack.folder!), m = /^(\d{4})-(\d\d)-(\d\d)T(\d\d):(\d\d)$/.exec(pack.slot ?? '');
  if (!m) throw new ReelError('The slot isn’t set.');
  const at = { y: Number(m[1]), m: Number(m[2]), d: Number(m[3]), hh: m[4], mm: m[5], dow: DAYS[new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]))).getUTCDay()] };
  busy = true;
  try {
    for (const p of list) {
      const fn = UNDO[p];
      if (!fn) continue;
      let tab: Tab | null = null;
      const rel = `review/unposting-${p}.jpg`;
      try {
        o.say(`${TITLE[p]}: opening`);
        tab = await Tab.open('about:blank', o.signal, [1680, 900]);
        const r = await fn(tab, { ep, dir, at, say: o.say, signal: o.signal, dry: !!o.dry });
        r.shot = await tab.shot(epFile(ep, rel)).then(() => rel, () => undefined);
        o.done(p, r);
      } catch (e) {
        const shot = await tab?.shot(epFile(ep, rel)).then(() => rel, () => undefined);
        if (!(e instanceof ReelError)) console.warn('[reels] unposting', p, (e as Error).message);
        o.done(p, { error: o.signal.aborted ? 'Stopped.' : e instanceof ReelError ? e.message : `The page didn’t work as expected (${String((e as Error).message).slice(0, 120)}).`, shot });
      } finally { await tab?.close(); }
      if (o.signal.aborted) break;
    }
  } finally { busy = false; await closeBrowser(); }
}

// ---------- TopView's balance (its API has no balance call; its own Usage page shows it) ----------
let tvBalance: { usd: number; at: number } | null = null;
/** The available paid balance on TopView, read from platform.topview.ai/usage in the posting profile (signed in there by the owner). */
export async function topviewBalance(maxAgeMs = 60_000): Promise<number> {
  if (tvBalance && Date.now() - tvBalance.at < maxAgeMs) return tvBalance.usd;
  if (busy) throw new ReelError('HeyZubi’s posting browser is busy right now, so TopView’s balance can’t be read. Nothing was started; try again in a minute.');
  busy = true;
  let t: Tab | null = null;
  try {
    t = await Tab.open('about:blank', AbortSignal.timeout(120_000), [1400, 1000]);
    await t.go('https://platform.topview.ai/usage');
    const from = Date.now();
    const r = await t.wait('TopView’s balance', 45, async () => {
      const v = await t!.ev(() => {
        const x = document.body.innerText.replace(/\s+/g, ' ');
        const m = /Available paid balance \$([\d,]+(?:\.\d+)?)/.exec(x) ?? /Available balance \$([\d,]+(?:\.\d+)?)/.exec(x);
        if (m) return { usd: Number(m[1].replace(/,/g, '')) };
        return /Log in to Topview|Login →/.test(x) ? { out: true } : null;
      });
      // the page shows "Login" for a moment before the session loads
      return v && 'out' in v && Date.now() - from < 15_000 ? null : v;
    });
    if ('out' in r) throw new ReelError('HeyZubi’s posting browser isn’t signed in to TopView, so its balance can’t be checked and nothing was started. Sign in to TopView again on Zubi’s screen.');
    tvBalance = { usd: r.usd, at: Date.now() };
    return r.usd;
  } catch (e) {
    if (e instanceof ReelError) throw e;
    throw new ReelError(`TopView’s balance couldn’t be read (${String((e as Error).message).slice(0, 100)}), so nothing was started.`);
  } finally { await t?.close(); busy = false; await closeBrowser(); }
}
/** Nothing starts unless TopView's balance covers what the episode may still spend. */
export async function ensureTopviewFunds(need: number): Promise<number> {
  const usd = await topviewBalance();
  if (usd + 1e-6 < need) throw new ReelError(`Not started: TopView’s balance is $${usd.toFixed(2)}, and this episode may need up to $${need.toFixed(2)} (its limit). Top up TopView first.`);
  return usd;
}

/** A series' accounts, as the owner types them in (any can stay empty until the series launches). */
export function setAccounts(a: { instagram?: string; facebookPage?: string; facebookAsset?: string; facebookBusiness?: string; youtubeChannel?: string; youtubeHandle?: string }): Accounts {
  const t = (v: unknown, n: number) => String(v ?? '').trim().slice(0, n);
  const ig = t(a.instagram, 31).replace(/^@+/, ''), page = t(a.facebookPage, 100), asset = t(a.facebookAsset, 25), biz = t(a.facebookBusiness, 25), ch = t(a.youtubeChannel, 40), yh = t(a.youtubeHandle, 40).replace(/^@+/, '');
  if (ig && !/^[A-Za-z0-9._]{1,30}$/.test(ig)) throw new ReelError('An Instagram handle is letters, numbers, dots and underscores.');
  if ((asset && !/^\d{5,25}$/.test(asset)) || (biz && !/^\d{5,25}$/.test(biz))) throw new ReelError('The Facebook Page and business ids are numbers, from the Page’s Meta Business Suite link.');
  if ((page || asset || biz) && !(page && asset && biz)) throw new ReelError('The Facebook Page needs its name and both ids together.');
  if (ch && !/^UC[\w-]{20,24}$/.test(ch)) throw new ReelError('A YouTube channel id starts with UC, from the channel’s Studio link.');
  const out: Accounts = { ...(ig ? { instagram: { handle: ig } } : {}), ...(page ? { facebook: { page, assetId: asset, businessId: biz } } : {}), ...(ch ? { youtube: { channelId: ch, ...(yh ? { handle: yh } : {}) } } : {}) };
  fs.mkdirSync(seriesDir(), { recursive: true });
  fs.writeFileSync(path.join(seriesDir(), 'posting.json'), JSON.stringify(out, null, 2), { mode: 0o600 });
  return out;
}
