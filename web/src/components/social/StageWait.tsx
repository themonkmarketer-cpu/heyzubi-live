import { useEffect, useState, type CSSProperties, type ReactNode } from 'react';
import { Briefcase, CalendarCheck, Camera, CircleCheck, Clock, Coins, FileText, GraduationCap, KeyRound, Laptop, Lightbulb, LoaderCircle, MessageCircle, Pizza, Send, Smartphone, Snowflake, Sparkles, Star, TriangleAlert, User, Wrench, type LucideIcon } from 'lucide-react';
import zubiSvg from '../../assets/zubi-live.svg?raw';
import { epFileUrl, seriesFileUrl, type Cast, type Episode } from '../../lib/socialApi';
import '../../styles/factory-wait.css';

/**
 * What a step shows while it works: Zubi beside a small scene of that step's own work, filled from the episode wherever
 * it is known already (the stories, the picked story's lines, the cast and their pictures, the AI Employee, the shots,
 * the platforms), with the server's own progress line, a timer and how long it usually takes. Motion stops for anyone
 * who asks their computer for less of it.
 */
type Tab = 'story' | 'script' | 'cast' | 'screens' | 'storyboard' | 'render' | 'cover' | 'schedule';
const USUAL: Record<Tab, string> = { story: 'about 1 min', script: 'about 5 min', cast: '2 to 4 min', screens: 'about 1 min', storyboard: 'about 1 min', render: 'about 8 min a part', cover: 'under a minute', schedule: '1 to 3 min each' };
const TONES = [['#E6F1FB', '#185FA5'], ['#FAEEDA', '#854F0B'], ['#EEEDFE', '#3C3489'], ['#FAECE7', '#993C1D'], ['#E1F5EE', '#0F6E56'], ['#FBEAF0', '#993556']] as const;
const SPEAKERS = ['#C2477A', '#1D9E75', '#8B5CF6', '#C27A1F', '#378ADD'];
const FACES = [['#F5C4B3', '#4A1B0C'], ['#F4C0D1', '#B4B2A9'], ['#F0997B', '#26215C'], ['#E8B08A', '#3B2A1E'], ['#D85A30', '#F1EFE8']] as const;
const tradeIcon = (t: string): LucideIcon => (/snow|plow|ice/i.test(t) ? Snowflake : /light|electric/i.test(t) ? Lightbulb : /tutor|school|teach|lesson/i.test(t) ? GraduationCap : /pizza|restaurant|bak|food|cater|café|cafe/i.test(t) ? Pizza : /plumb|hvac|repair|handy|mechanic|roof|install/i.test(t) ? Wrench : /clean|maid|wash/i.test(t) ? Sparkles : /lock|key|security/i.test(t) ? KeyRound : Briefcase);
const pick = <T,>(a: readonly T[], i: number): T => a[i % a.length];
const cap = (t: string) => (t ? t[0].toUpperCase() + t.slice(1) : t);

function Tile({ icon: I, tone = 0, children, style, className = '' }: { icon?: LucideIcon; tone?: number; children: ReactNode; style?: CSSProperties; className?: string }) {
  const [bg, fg] = pick(TONES, tone);
  return <div className={`fw__card ${className}`} style={style}>{I && <span className="fw__ic" style={{ background: bg, color: fg }}><I size={14} aria-hidden /></span>}<div className="fw__txt">{children}</div></div>;
}
/** A cast member's own picture when there is one; a drawn face until then. */
function Face({ ep, c, i, size = 44 }: { ep: Episode; c?: Cast; i: number; size?: number }) {
  const src = c?.image ? (c.kind === 'series' ? seriesFileUrl(c.image) : epFileUrl(ep.id, c.image)) : null;
  const [skin, hair] = pick(FACES, i);
  return src
    ? <img className="fw__face is-photo" src={src} alt="" style={{ width: size, height: size }} />
    : <span className="fw__face" style={{ width: size, height: size, background: skin }} aria-hidden><i style={{ background: hair }} /></span>;
}
const Wave = ({ delay = 0 }: { delay?: number }) => <span className="fw__wave" aria-hidden>{[6, 12, 8, 14, 7].map((h, j) => <i key={j} style={{ height: h, animationDelay: `${j * 0.1 + delay}s` }} />)}</span>;

function Scene({ ep, tab }: { ep: Episode; tab: Tab }) {
  const s = ep.script, story = ep.story.picked, shots = s?.parts.flatMap((p) => p.shots) ?? [], people = ep.cast;
  switch (tab) {
    case 'story': {
      const opts = ep.story.options.length ? ep.story.options.map((o) => ({ trade: o.trade, title: o.title, line: `“${o.hookLine}”` }))
        : [{ trade: 'Snow plowing', title: 'Thirty-one driveways', line: 'A missed renewal, a lost route' }, { trade: 'Holiday lights', title: 'Eleven installs', line: 'Bookings lost in a text thread' }, { trade: 'Tutoring', title: 'Two hundred bucks', line: 'A parent who never got an update' }, { trade: 'Pizzeria', title: 'Thirty-eight orders', line: 'Out of dough on a Friday' }];
      return <div className="fw__grid is-2">{opts.slice(0, 4).map((o, i) => <Tile key={i} icon={tradeIcon(o.trade)} tone={i} className="is-flip" style={{ animationDelay: `${i * 0.6}s` }}><small>{cap(o.trade)}</small><b>{o.title}</b><span>{o.line}</span></Tile>)}</div>;
    }
    case 'script': {
      const lines: [string, string][] = story ? [[story.hookSpeaker, story.hookLine], [story.secondSpeaker, story.secondLine], ['Leo', 'Give me twenty-four hours.'], ['Unc', 'In my day, the notebook was the system.'], [story.hookSpeaker, 'It answered all of them by itself?']]
        : [['Owner', 'We lost another booking.'], ['Leo', 'Give me twenty-four hours.'], ['Unc', 'In my day, the notebook was the system.']];
      return <div className="fw__card fw__page">{lines.map(([who, text], i) => <div key={i} className="fw__line"><em>{String(i + 1).padStart(2, '0')}</em><span className="fw__type" style={{ animationDelay: `${i * 1.1}s` }}><b style={{ color: pick(SPEAKERS, i) }}>{who}</b> {text}</span></div>)}</div>;
    }
    case 'cast': {
      const list: Cast[] = people.length ? people.slice(0, 5) : ['Owner', 'Client', 'Leo', 'Unc'].map((name, i) => ({ key: String(i), name, kind: i > 1 ? 'series' : 'sheet', castLine: '', lock: '' }));
      return <div className="fw__row">{list.map((c, i) => <div key={c.key} className="fw__who" style={{ animationDelay: `${i * 0.5}s` }}><Face ep={ep} c={people.length ? c : undefined} i={i} /><b>{c.name}</b><small>{c.kind === 'series' ? 'Series' : c.kind === 'described' ? 'Extra' : 'New'}</small>{c.kind !== 'described' && <Wave delay={i * 0.2} />}</div>)}</div>;
    }
    case 'screens': {
      const ai = s?.aiEmployee, does = (ai?.does?.length ? ai.does : ['Answers texts', 'Books visits', 'Sends quotes', 'Asks for reviews']).slice(0, 4);
      const icons = [MessageCircle, CalendarCheck, FileText, Star];
      const chat: [string, boolean][] = [['Can you fit me in this week?', false], ['Yes: Thursday at 10. Shall I book it?', true], ['Yes please!', false], ['Booked. Confirmation sent.', true]];
      return <>
        <div className="fw__phone"><small>{s?.trade ? cap(s.trade) : 'Your business'}</small>
          {chat.map(([t, me], i) => <span key={i} className={`fw__bub${me ? ' is-me' : ''}`} style={{ animationDelay: `${0.3 + i * 0.8}s` }}>{t}</span>)}</div>
        <div><div className="fw__laptop"><small>{ai?.name ? `${ai.name} AI Employee` : 'My AI Employees'} <span className="fw__on">● working</span></small>
          <div className="fw__grid is-2 is-tight">{does.map((d, i) => <Tile key={i} icon={pick(icons, i)} tone={i} className="is-pop is-mini" style={{ animationDelay: `${0.5 + i * 0.5}s` }}><span>{d}</span></Tile>)}</div></div><div className="fw__base" /></div>
      </>;
    }
    case 'storyboard': {
      const CAM = ['Close-up', 'Insert', 'Two-shot', 'Doorway', 'Top-down', 'Close-up', 'Push-in'];
      const list = shots.length ? shots.slice(0, 7) : CAM.map((camera, i) => ({ n: i + 1, camera, picture: '', start: 0, end: 0, screen: i === 1 ? 's1' : undefined, speaker: undefined }));
      const who = (x: (typeof list)[number]) => (x.screen ? 'Screen' : x.speaker ? (people.find((c) => c.key === String(x.speaker).toLowerCase())?.name ?? x.speaker) : 'Silent');
      return <div className="fw__grid is-4">{list.map((x, i) => <Tile key={i} icon={x.screen ? Smartphone : /laptop/i.test(x.picture ?? '') ? Laptop : x.speaker ? User : Camera} tone={i} className="is-pin" style={{ animationDelay: `${i * 0.35}s`, rotate: `${((i % 3) - 1) * 1.2}deg` }}><small>{String(x.n).padStart(2, '0')}</small><b>{who(x)}</b><span>{String(x.camera ?? '').split(/[,.]/)[0]}</span></Tile>)}
        <Tile icon={Coins} tone={1} className="is-pin" style={{ animationDelay: `${list.length * 0.35}s` }}><small>Price</small><b>Asking</b><span>free quote</span></Tile></div>;
    }
    case 'render': {
      const P = ep.render.parts;
      const bar = (n: number) => { const done = P[n - 1].picked !== null, busy = P[n - 1].versions.some((v) => ['submitted', 'quoted'].includes(v.state)); return <><small>Part {n} · {done ? 'done' : busy ? 'rendering' : n === 1 ? 'after Part 2' : 'waiting'}</small><span className="fw__bar"><i className={done ? 'is-full' : busy ? 'is-busy' : ''} /></span></>; };
      return <div className="fw__render"><div className="fw__film"><div className="fw__roll">{Array.from({ length: 12 }, (_, i) => <span key={i}><Face ep={ep} c={people.length ? pick(people, i) : undefined} i={i} size={30} /></span>)}</div><i className="fw__sweep" /></div>{bar(2)}{bar(1)}</div>;
    }
    case 'cover':
      return <div className="fw__sheet">{Array.from({ length: 8 }, (_, i) => <span key={i} style={{ animationDelay: `${i * 0.12}s` }}><Face ep={ep} c={people.length ? pick(people, i) : undefined} i={i} size={30} /><small>{(i * 7.3 + 0.1).toFixed(1)}s</small>{i === 0 && <Star size={12} className="fw__star" aria-hidden />}</span>)}<i className="fw__lens" /></div>;
    case 'schedule': {
      const plats = ep.pack?.platforms?.length ? ep.pack.platforms : ['instagram', 'facebook', 'youtube', 'whatsapp'];
      const NAME: Record<string, string> = { instagram: 'Instagram', facebook: 'Facebook Page', youtube: 'YouTube Shorts', whatsapp: 'WhatsApp Status' };
      const LOGO: Record<string, string> = { instagram: '/icons/integrations/instagram.png', youtube: '/icons/integrations/youtube.png', whatsapp: '/icons/integrations/whatsapp.svg' };
      return <div className="fw__grid is-2 fw__plats"><Send size={20} className="fw__plane" aria-hidden />{plats.map((k, i) => {
        const r = ep.schedule.results[k], st = !r ? 'todo' : ['scheduled', 'live'].includes(r.status) ? (k === 'whatsapp' && r.status === 'scheduled' ? 'later' : 'done') : r.status === 'failed' ? 'bad' : 'busy';
        return <div key={k} className="fw__card is-pop is-plat" style={{ animationDelay: `${i * 0.4}s` }}>
          {LOGO[k] ? <img src={LOGO[k]} alt="" /> : <span className="fw__fb" aria-hidden>f</span>}
          <div className="fw__txt"><b>{NAME[k] ?? k}</b><small>{st === 'done' ? 'Scheduled' : st === 'later' ? 'Posts at its time' : st === 'bad' ? 'Not done' : st === 'busy' ? 'Scheduling…' : 'Next'}</small></div>
          {st === 'done' ? <CircleCheck size={16} className="is-ok" aria-hidden /> : st === 'busy' ? <LoaderCircle size={16} className="spin is-busy" aria-hidden /> : st === 'bad' ? <TriangleAlert size={16} className="is-bad" aria-hidden /> : <Clock size={16} className="is-later" aria-hidden />}
        </div>; })}</div>;
    }
  }
}

export function StageWait({ ep, tab, progress, since }: { ep: Episode; tab: string; progress: string; since?: number }) {
  const [now, setNow] = useState(() => Date.now());
  const [t0] = useState(() => (since && since <= Date.now() ? since : Date.now()));
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(t); }, []);
  const sec = Math.max(0, Math.floor((now - t0) / 1000)), T = (tab in USUAL ? tab : 'story') as Tab;
  return (
    <div className="fw" role="status" aria-live="polite">
      <div className={`fw__stage is-${T}`}>
        {/* Zubi's own mark from the app (a constant file, never user text). */}
        <span className="fw__zubi" aria-hidden dangerouslySetInnerHTML={{ __html: zubiSvg }} />
        <Scene ep={ep} tab={T} />
      </div>
      <div className="fw__cap"><span>{progress}…</span><span>{Math.floor(sec / 60)}:{String(sec % 60).padStart(2, '0')} · usually {USUAL[T]}</span></div>
    </div>
  );
}
