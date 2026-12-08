import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { AlertTriangle, Archive, ArrowLeft, Check as CheckIcon, Clapperboard, Download, KeyRound, Loader2, Plus, Rocket, X } from 'lucide-react';
import { currentShow, epFileUrl, GEN_NAME, setShow, socialApi, STAGE_INFO, stagesOf, usd, type Accounts, type Brief, type Gen, type GenState, type Home, type Posting, type Show, type StageId, type StageStatus } from '../../lib/socialApi';
import { lsGet, lsSet } from '../../lib/storage';
import { useStore } from '../../store';
import { Modal } from '../modals/Modal';
import { Icon } from '../Icon';
import { HomeTabs } from './HomeTabs';
import { FactoryPage } from './Factory';
import { WORD } from './Workspace';
import '../../styles/social.css';

/**
 * Reels Factory: the cartoon reel workflow as a pipeline. Each episode goes through eight steps; what can run by
 * itself does, and it stops in the Zubi window wherever the owner decides. Everything lives on the server, so a
 * stage carries on when this page is closed.
 */
const stateOf = (b: Brief): { s: StageStatus; stage: StageId } => {
  const find = (x: StageStatus) => stagesOf(b).find((k) => b.stages[k] === x);
  for (const x of ['running', 'needs_you', 'failed', 'stale', 'ready'] as StageStatus[]) { const k = find(x); if (k) return { s: x, stage: k }; }
  return { s: 'done', stage: 'schedule' };
};

export function SocialView() {
  const [home, setHome] = useState<Home | null>(null);
  const [id, setId] = useState<string | null>(() => lsGet('socialEpisode') || null);
  const [error, setError] = useState<string | null>(null);
  const [dialog, setDialog] = useState<'new' | 'auto' | 'keys' | 'series' | null>(null);
  const [view, setView] = useState<{ src: string; name: string } | null>(null);
  // An episode gets the room: the app's sidebar folds while one is open, and comes back as it was.
  useEffect(() => {
    if (!id) return;
    const st = useStore.getState(), before = lsGet('socialSidebar') || (st.sidebarCollapsed ? '1' : '0');
    lsSet('socialSidebar', before);
    st.set({ sidebarCollapsed: true });
    return () => { lsSet('socialSidebar', ''); if (before === '0' && useStore.getState().sidebarCollapsed) useStore.getState().set({ sidebarCollapsed: false }); };
  }, [id]);
  const unview = useCallback(() => setView(null), []);
  const load = useCallback(() => { socialApi.home().then((h) => { if (h.show && h.show.id !== currentShow()) setShow(h.show.id); setHome(h); setError(null); }).catch((e) => setError((e as Error).message)); }, []);
  const pickSeries = useCallback((x: string) => { setShow(x); setHome(null); load(); }, [load]);
  const open = useCallback((x: string | null) => { setId(x); lsSet('socialEpisode', x ?? ''); if (!x) load(); }, [load]);
  useEffect(() => {
    load();
    let t: ReturnType<typeof setTimeout> | null = null;
    const on = (e: Event) => { if ((e as CustomEvent<{ type: string }>).detail?.type === 'social' && !t) t = setTimeout(() => { t = null; load(); }, 900); };
    window.addEventListener('heyzubi:event', on);
    return () => { window.removeEventListener('heyzubi:event', on); if (t) clearTimeout(t); };
  }, [load]);

  return (
    <main className="chat social" aria-label="Reels Factory" onClickCapture={(e) => {
      // Our own pictures open over the app, with a way back: in the Windows app a new tab would replace it.
      const a = (e.target as HTMLElement).closest?.('a[href^="/api/social/"]') as HTMLAnchorElement | null;
      if (!a || a.getAttribute('href')!.includes('download=1') || e.ctrlKey || e.metaKey || e.button !== 0) return;
      e.preventDefault(); e.stopPropagation();
      setView({ src: a.getAttribute('href')!, name: a.querySelector('img')?.alt || 'Picture' });
    }}>
      {id ? <FactoryPage key={id} id={id} onBack={() => open(null)} onKeys={() => setDialog('keys')} />
        : !home ? <div className="social__state">{error ?? 'Loading…'}</div>
        : <HomePage home={home} onOpen={open} onNew={() => setDialog('new')} onAuto={() => setDialog('auto')} onKeys={() => setDialog('keys')} onSeries={pickSeries} onManage={() => setDialog('series')} reload={load} />}
      {view && <Viewer {...view} onClose={unview} />}
      {(dialog === 'new' || dialog === 'auto') && home && <NewEpisode home={home} auto={dialog === 'auto'} onClose={() => setDialog(null)} onMade={(x) => { setDialog(null); open(x); }} />}
      {dialog === 'keys' && home && <Keys home={home} onClose={() => setDialog(null)} onSaved={load} />}
      {dialog === 'series' && <SeriesDialog current={home?.show?.id ?? currentShow()} onClose={() => { setDialog(null); load(); }} onPicked={(x) => { setDialog(null); pickSeries(x); }} />}
    </main>
  );
}

/** A picture over the whole app. Back, the close button, Escape or a click beside it return to where you were. */
function Viewer({ src, name, onClose }: { src: string; name: string; onClose: () => void }) {
  const [big, setBig] = useState(false);
  const back = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const prev = document.activeElement as HTMLElement | null;
    back.current?.focus();
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); onClose(); } };
    window.addEventListener('keydown', k, true);
    return () => { window.removeEventListener('keydown', k, true); prev?.focus?.(); };
  }, [onClose]);
  return createPortal(
    <div className="sview" role="dialog" aria-modal="true" aria-label={name}>
      <div className="sview__bar">
        <button ref={back} type="button" className="is-back" onClick={onClose}><ArrowLeft size={15} aria-hidden /> Back</button>
        <b>{name}</b>
        <button type="button" onClick={() => setBig(!big)}>{big ? 'Fit' : 'Full size'}</button>
        <a href={`${src}${src.includes('?') ? '&' : '?'}download=1`} download><Download size={14} aria-hidden /> Save</a>
        <button type="button" aria-label="Close" onClick={onClose}><X size={15} aria-hidden /></button>
      </div>
      <div className={`sview__pic${big ? ' is-big' : ''}`} onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}><img src={src} alt={name} onClick={() => setBig(!big)} /></div>
    </div>, document.body);
}

// ---------- home ----------
function HomePage({ home, onOpen, onNew, onAuto, onKeys, onSeries, onManage, reload }: { home: Home; onOpen: (id: string) => void; onNew: () => void; onAuto: () => void; onKeys: () => void; onSeries: (id: string) => void; onManage: () => void; reload: () => void }) {
  const live = home.episodes.filter((e) => !e.archived);
  const waiting = live.filter((e) => ['needs_you', 'failed'].includes(stateOf(e).s)), working = live.filter((e) => stateOf(e).s === 'running');
  const nextFree = home.slots.find((s) => !s.taken);
  return (
    <div className="social__scroll">
      <header className="social__head">
        <div><h1>Reels Factory</h1><SeriesSwitch home={home} onPick={onSeries} onManage={onManage} /></div>
        <div className="social__acts">
          <button type="button" className="btn btn--secondary btn--sm" onClick={onKeys}><KeyRound size={14} aria-hidden /> Connections{!home.keys.topview && <i className="social__dot" aria-label="TopView key missing" />}</button>
          {home.series?.kind !== 'showcase' && <button type="button" className="btn btn--secondary btn--sm" disabled={!home.ready} onClick={onAuto} title="Start a new episode that Zubi takes from story to schedule by itself"><Rocket size={14} aria-hidden /> Autopilot</button>}
          <button type="button" className="btn btn--primary btn--sm" disabled={!home.ready} onClick={onNew}><Plus size={14} aria-hidden /> New episode</button>
        </div>
      </header>
      {(!home.ready || (home.series?.kind === 'showcase' && home.show?.setup.some((i) => !i.done && !i.optional))) && <SetupCard home={home} onManage={onManage} onKeys={onKeys} reload={reload} />}
      {home.ready && !home.keys.topview && home.series?.kind !== 'showcase' && <div className="social__note is-warn"><AlertTriangle size={16} aria-hidden /><span>TopView has no key here yet. Stories and scripts work; pictures, voices’ upload and renders need it.</span><button type="button" className="link-btn" onClick={onKeys}>Add it</button></div>}
      <section className="social__cards">
        <div className="scard"><b>{waiting.length}</b><span>waiting for you</span></div>
        <div className="scard"><b>{working.length}</b><span>working now</span></div>
        <div className="scard"><b>{live.length + home.history.length}</b><span>episodes so far</span></div>
        <div className="scard is-wide"><b>{nextFree ? nextFree.label : 'None'}</b><span>next free slot{nextFree ? ` · ${nextFree.us}` : ''}</span></div>
      </section>

      <HomeTabs home={home} onOpen={onOpen} reload={reload} first={{ label: 'Video generation', count: live.length, body: live.length === 0 ? <div className="social__empty"><Clapperboard size={26} aria-hidden /><b>No episode is being made here yet</b><span>{home.series?.kind === 'showcase' ? `Start Episode ${home.next} from a Mahesh reel: the PC worker reads it, then finds the featured channels for you to pick.` : `Start Episode ${home.next}: you get four stories to pick from in about a minute.`}</span><button type="button" className="btn btn--primary btn--sm" disabled={!home.ready} onClick={onNew}>New episode</button></div>
        : (
          <ul className="social__list">
            {live.map((e) => {
              const st = stateOf(e);
              return (
                <li key={e.id}>
                  <button type="button" className={`sep is-${st.s}`} onClick={() => onOpen(e.id)}>
                    <span className="sep__pic">{e.cover ? <img src={epFileUrl(e.id, e.cover)} alt="" /> : <Clapperboard size={20} aria-hidden />}</span>
                    <span className="sep__main">
                      <b>Episode {e.num}: {e.title}</b>
                      <small className={`spill is-${st.s}`}>{st.s === 'running' ? <Loader2 size={11} className="spin" aria-hidden /> : null}{STAGE_INFO[st.stage].name}: {st.s === 'done' ? 'all done' : WORD[st.s].toLowerCase()}{e.progress ? ` · ${e.progress}` : ''}</small>
                      <span className="sep__bar" aria-hidden>{stagesOf(e).map((k) => <i key={k} className={`is-${e.stages[k]}`} />)}</span>
                    </span>
                    <span className="sep__side"><span>{usd(e.spent)}{e.cap ? <small> of {usd(e.cap)}</small> : null}</span>{e.slot && <small>{e.slot.replace('T', ' ')} IST</small>}</span>
                  </button>
                </li>
              );
            })}
          </ul>
        ) }} />
      {home.episodes.some((e) => e.archived) && <><h2 className="social__h2">Put away</h2><ul className="social__list">{home.episodes.filter((e) => e.archived).map((e) => <li key={e.id}><button type="button" className="sep is-idle" onClick={() => onOpen(e.id)}><span className="sep__pic"><Archive size={18} aria-hidden /></span><span className="sep__main"><b>Episode {e.num}: {e.title}</b></span></button></li>)}</ul></>}
    </div>
  );
}

/** A showcase series' new episode: the Mahesh reel it starts from (or "you pick"), and whether it is a dry run. */
function NewShowcase({ home, onClose, onMade }: { home: Home; onClose: () => void; onMade: (id: string) => void }) {
  const [ref, setRef] = useState('');
  const [dry, setDry] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const close = useCallback(() => onClose(), []); // eslint-disable-line react-hooks/exhaustive-deps
  const go = async () => { setBusy(true); setErr(null); try { const r = await socialApi.create({ brief: '', hookStyle: '', reference: ref.trim() || 'you pick', dry }); onMade(r.episode.id); } catch (e) { setErr((e as Error).message); setBusy(false); } };
  return (
    <Modal onClose={close} className="social-modal" label="New episode">
      <form onSubmit={(e) => { e.preventDefault(); if (!busy) void go(); }}>
        <div className="modal__header"><div className="modal__title">Episode {home.next}</div><button type="button" className="modal__close" onClick={close} aria-label="Close"><Icon name="close" size={14} opacity={0.68} /></button></div>
        <div className="social-modal__body">
          <label className="sfield"><span>Mahesh’s reel</span><input className="text-input" value={ref} maxLength={300} placeholder="https://www.facebook.com/reel/… (empty: the PC picks his next one)" onChange={(e) => setRef(e.target.value)} /></label>
          <label className="sfield"><span><input type="checkbox" checked={dry} onChange={(e) => setDry(e.target.checked)} /> Dry run</span><small className="social__fine">Walks every step with stand-in results: nothing is voiced, spent, published or scheduled. To try the flow.</small></label>
          <p className="social__fine">The PC worker reads the reel first, then finds two or three featured channels for you to pick. Every gate stops for you; nothing is spent above the caps you set at the plan.</p>
          {err && <div className="card__error">{err}</div>}
        </div>
        <div className="modal__footer"><button type="button" className="btn btn--secondary btn--sm" onClick={close}>Cancel</button><button type="submit" className="btn btn--primary btn--sm" disabled={busy}>{busy ? 'Starting…' : 'Start'}</button></div>
      </form>
    </Modal>
  );
}

function NewEpisode({ home, auto: onAuto = false, onClose, onMade }: { home: Home; auto?: boolean; onClose: () => void; onMade: (id: string) => void }) {
  if (home.series?.kind === 'showcase') return <NewShowcase home={home} onClose={onClose} onMade={onMade} />;
  return <NewCartoon home={home} auto={onAuto} onClose={onClose} onMade={onMade} />;
}
function NewCartoon({ home, auto: onAuto = false, onClose, onMade }: { home: Home; auto?: boolean; onClose: () => void; onMade: (id: string) => void }) {
  const [brief, setBrief] = useState('');
  const [hook, setHook] = useState('');
  const [auto, setAuto] = useState<'off' | 'real' | 'dry'>(onAuto ? 'real' : 'off');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const close = useCallback(() => onClose(), []); // eslint-disable-line react-hooks/exhaustive-deps
  const go = async () => { setBusy(true); setErr(null); try { const r = await socialApi.create({ brief, hookStyle: hook, ...(auto !== 'off' ? { autopilot: { dry: auto === 'dry' } } : {}) }); onMade(r.episode.id); } catch (e) { setErr((e as Error).message); setBusy(false); } };
  return (
    <Modal onClose={close} className="social-modal" label="New episode">
      <form onSubmit={(e) => { e.preventDefault(); if (!busy) void go(); }}>
        <div className="modal__header"><div className="modal__title">Episode {home.next}{auto !== 'off' ? ' on autopilot' : ''}</div><button type="button" className="modal__close" onClick={close} aria-label="Close"><Icon name="close" size={14} opacity={0.68} /></button></div>
        <div className="social-modal__body">
          <label className="sfield"><span>Your idea (optional)</span><textarea className="text-input" rows={4} maxLength={1500} value={brief} placeholder="e.g. A florist the week before Valentine’s Day. Leave empty for four fresh ideas." onChange={(e) => setBrief(e.target.value)} /></label>
          <label className="sfield"><span>Hook style</span><select className="text-input" value={hook} onChange={(e) => setHook(e.target.value)}><option value="">Any that fits</option>{home.series?.hookTypes.map((h) => <option key={h}>{h}</option>)}</select></label>
          <label className="sfield"><span>Autopilot</span><select className="text-input" value={auto} onChange={(e) => setAuto(e.target.value as typeof auto)}><option value="off">Off: I answer each step</option><option value="real">Story → Schedule, scheduling for real</option><option value="dry">Story → Schedule, ending with a test schedule</option></select></label>
          {auto !== 'off' && <p className="social__fine">Zubi answers every step itself: picks the story and the cover, approves the script, cast and captions, renders within this episode’s limit, and {auto === 'dry' ? 'fills in the schedule without pressing Schedule' : 'schedules the posts'}. It stops for your approval at the final cut, then carries on; otherwise only at a blocker, and says why.</p>}
          <p className="social__fine">Writing the four stories costs nothing. Nothing is generated or paid for until you approve it.</p>
          {err && <div className="card__error">{err}</div>}
        </div>
        <div className="modal__footer"><button type="button" className="btn btn--secondary btn--sm" onClick={close}>Cancel</button><button type="submit" className="btn btn--primary btn--sm" disabled={busy}>{busy ? 'Starting…' : auto !== 'off' ? 'Start autopilot' : 'Get four stories'}</button></div>
      </form>
    </Modal>
  );
}

function Keys({ home, onClose, onSaved }: { home: Home; onClose: () => void; onSaved: () => void }) {
  const close = useCallback(() => onClose(), []); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <Modal onClose={close} className="social-modal" label="Connections">
      <div className="modal__header"><div className="modal__title">Connections</div><button type="button" className="modal__close" onClick={close} aria-label="Close"><Icon name="close" size={14} opacity={0.68} /></button></div>
      <div className="social-modal__body">
        <KeyRow name="topview" title="TopView" set={home.keys.topview} about="Pictures and renders (first choice). Make a key at platform.topview.ai with models:generate and requests:read. It is checked with a free call before it is saved." onSaved={onSaved} />
        <KeyRow name="kie" title="kie.ai" set={home.keys.kie} about="Pictures and renders when you choose it below: about $4.20 a part and $0.09 a picture, from the credits you have there. It is checked with a free call before it is saved." onSaved={onSaved} />
        <KeyRow name="notion" title="Notion" set={!!home.keys.notion} about="Logs Leo’s reel numbers in “Published posts” at 05:45 and 22:45 IST. Make an internal integration at notion.so/profile/integrations, share only “Published posts” with it (••• › Connections), then paste its secret. It is checked before it is saved." onSaved={onSaved} />
        <GenRow home={home} onOpened={close} />
        <AccountsRow home={home} />
        <div className="skey"><div><b>ElevenLabs</b><small>Voices, through Zubi’s Composio. Nothing to add here.</small></div></div>
        <div className="skey"><div><b>Writing and checking</b><small>Zubi’s own Claude subscription.</small></div></div>
        <PostingRow onOpened={close} />
        <p className="social__fine">Keys stay on the server, readable only by HeyZubi, and are never shown again.</p>
      </div>
    </Modal>
  );
}
/** Who draws the pictures and who renders the videos, and Higgsfield's sign-in (in a browser on Zubi's screen, by the owner). */
function GenRow({ home, onOpened }: { home: Home; onOpened: () => void }) {
  const [g, setG] = useState<GenState | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [rate, setRate] = useState('');
  const load = useCallback(() => { socialApi.gen().then((x) => { setG(x); setRate((r) => r || (x.hfUsd ? String(x.hfUsd) : '')); }).catch((e) => setMsg((e as Error).message)); }, []);
  useEffect(() => { load(); const t = setInterval(load, 10_000); return () => clearInterval(t); }, [load]);
  const set = async (b: Parameters<typeof socialApi.genSet>[0]) => { setMsg(null); try { const n = await socialApi.genSet(b); setG((o) => ({ ...n, higgsfield: o?.higgsfield })); } catch (e) { setMsg((e as Error).message); } };
  const can = (k: Gen) => (k === 'topview' ? home.keys.topview : k === 'kie' ? home.keys.kie : !!g?.higgsfield);
  const why = (k: Gen) => (can(k) ? '' : k === 'higgsfield' ? ' (sign in below)' : ' (add its key above)');
  const pick = (what: 'pictures' | 'videos', label: string) => (
    <label className="skey__row skey__post"><span>{label}</span>
      <select className="text-input" value={g?.[what] ?? 'topview'} disabled={!g} aria-label={`${label} provider`} onChange={(e) => void set({ [what]: e.target.value as Gen })}>
        {(['topview', 'kie', 'higgsfield'] as Gen[]).map((k) => <option key={k} value={k} disabled={!can(k) && g?.[what] !== k}>{GEN_NAME[k]}{why(k)}</option>)}
      </select></label>);
  const login = async () => {
    setMsg(null);
    try {
      await socialApi.hfLogin();
      const st = useStore.getState(), zubi = st.bots.find((b) => b.isPrimary);
      if (zubi && st.selectedBotId !== zubi.id) st.selectBot(zubi.id);
      st.set({ viewerOpen: true, viewerMode: 'control', viewerHint: 'Sign in to Higgsfield here yourself, then press Continue on its “Connect Higgsfield CLI” page. It shows under Connections a few seconds later.' });
      onOpened();
    } catch (e) { setMsg((e as Error).message); }
  };
  const hf = g?.higgsfield;
  return (
    <div className="skey"><div><b>Pictures and videos</b><small>Who draws the cast’s pictures and who renders the parts. A new episode renders with the Videos choice; one already started keeps its own, which you can change on its Render step. Every job is priced first and checked against the episode’s limit.</small></div>
      {pick('pictures', 'Pictures')}
      {pick('videos', 'Videos')}
      <div className="skey__row skey__post"><span>Higgsfield{hf ? ` · ${hf.credits} credits${hf.plan ? `, ${hf.plan} plan` : ''}` : ''}</span>{hf ? <span className="spill is-done"><CheckIcon size={11} aria-hidden /> Signed in</span> : <span className="spill">Not signed in</span>}<button type="button" className="btn btn--secondary btn--sm" disabled={!g} onClick={() => void login()}>{hf ? 'Sign in again' : 'Sign in'}</button></div>
      <form className="skey__row" onSubmit={(e) => { e.preventDefault(); const n = Number(rate); if (n > 0) void set({ hfUsd: n }); }}>
        <input className="text-input" inputMode="decimal" value={rate} placeholder="What one Higgsfield credit costs you, in $ (e.g. 0.06)" aria-label="Higgsfield credit price in dollars" onChange={(e) => setRate(e.target.value.replace(/[^\d.]/g, ''))} />
        <button type="submit" className="btn btn--primary btn--sm" disabled={!(Number(rate) > 0) || Number(rate) === g?.hfUsd}>Save</button>
      </form>
      <small className="social__fine">{g?.hfUsd ? `One credit is $${g.hfUsd}: a 30-second part at 480p takes 90 credits (about ${usd(90 * g.hfUsd)}), a picture 1.5 to 3.` : 'Higgsfield prices in credits, so HeyZubi needs what a credit costs you before it renders there; that keeps each episode’s dollar limit.'}</small>
      {msg && <div className="card__error">{msg}</div>}
    </div>
  );
}
/** The Chrome on Hermes that schedules: signed in to by the owner, by hand, on the screen. */
function PostingRow({ onOpened }: { onOpened: () => void }) {
  const [p, setP] = useState<Posting | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const load = useCallback(() => { socialApi.posting().then(setP).catch(() => {}); }, []);
  useEffect(() => { load(); const t = setInterval(load, 5000); return () => clearInterval(t); }, [load]);
  const open = async (k: string) => {
    setMsg(null);
    try {
      await socialApi.postingOpen(k);
      const st = useStore.getState(), zubi = st.bots.find((b) => b.isPrimary);
      if (zubi && st.selectedBotId !== zubi.id) st.selectBot(zubi.id);
      st.set({ viewerOpen: true, viewerMode: 'control', viewerHint: 'Sign in here yourself. It shows under Connections half a minute later.' });
      onOpened();
    } catch (e) { setMsg((e as Error).message); }
  };
  return (
    <div className="skey"><div><b>Posting browser</b><small>Schedules Instagram, the Facebook Page and YouTube from Hermes, and posts WhatsApp Status at its time. You sign in once, on the screen (WhatsApp: scan its code with your phone); HeyZubi never sees or types a password.</small></div>
      {([['instagram', 'Instagram'], ['facebook', 'Facebook'], ['youtube', 'YouTube'], ['whatsapp', 'WhatsApp Status']] as const).map(([k, l]) => (
        <div key={k} className="skey__row skey__post"><span>{l}{k !== 'whatsapp' && p?.accounts[k] ? ` (${p.accounts[k]})` : ''}</span>{p?.signedIn[k] ? <span className="spill is-done"><CheckIcon size={11} aria-hidden /> {k === 'whatsapp' ? 'Linked' : 'Signed in'}</span> : <span className="spill">{k === 'whatsapp' ? 'Not linked' : 'Not signed in'}</span>}<button type="button" className="btn btn--secondary btn--sm" disabled={!p || p.busy} onClick={() => void open(k)}>{p?.signedIn[k] ? 'Open' : k === 'whatsapp' ? 'Link' : 'Sign in'}</button></div>))}
      {p?.open && !p.busy && <div className="skey__row skey__post"><span>It is open on the screen.</span><button type="button" className="btn btn--secondary btn--sm" onClick={() => void socialApi.postingClose().then(load, (e) => setMsg((e as Error).message))}>Close it</button></div>}
      {msg && <div className="card__error">{msg}</div>}
    </div>
  );
}
function KeyRow({ name, title, set, about, onSaved }: { name: string; title: string; set: boolean; about: string; onSaved: () => void }) {
  const [v, setV] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; t: string } | null>(null);
  const save = async (key: string) => { setBusy(true); setMsg(null); try { await socialApi.key(name, key); setV(''); setMsg({ ok: true, t: key ? 'Saved' : 'Removed' }); onSaved(); } catch (e) { setMsg({ ok: false, t: (e as Error).message }); } setBusy(false); };
  return (
    <form className="skey" onSubmit={(e) => { e.preventDefault(); if (v.trim()) void save(v.trim()); }}>
      <div><b>{title} {set && <span className="spill is-done"><CheckIcon size={11} aria-hidden /> Added</span>}</b><small>{about}</small></div>
      <div className="skey__row"><input className="text-input" type="password" autoComplete="off" value={v} placeholder={set ? 'Paste a new key to replace it' : 'Paste the key'} aria-label={`${title} key`} onChange={(e) => setV(e.target.value)} /><button type="submit" className="btn btn--primary btn--sm" disabled={busy || !v.trim()}>{busy ? 'Checking…' : 'Save'}</button>{set && <button type="button" className="btn btn--secondary btn--sm" disabled={busy} onClick={() => void save('')}>Remove</button>}</div>
      {msg && <div className={msg.ok ? 'social__fine' : 'card__error'}>{msg.t}</div>}
    </form>
  );
}


// ---------- series: the switcher, what a new one still needs, managing them, their accounts ----------
const seriesName = (home: Home) => home.show?.list.find((x) => x.id === home.show?.id)?.name ?? home.series?.name ?? 'This series';
function SeriesSwitch({ home, onPick, onManage }: { home: Home; onPick: (id: string) => void; onManage: () => void }) {
  const list = home.show?.list ?? [], cur = home.show?.id ?? currentShow(), me = list.find((x) => x.id === cur);
  return (
    <div className="sseries">
      <select className="text-input" value={cur} aria-label="Series" onChange={(e) => (e.target.value === '+new' ? onManage() : onPick(e.target.value))}>
        {list.map((x) => <option key={x.id} value={x.id}>{x.name}{x.ready ? '' : ' (setting up)'}</option>)}
        <option value="+new">New series…</option>
      </select>
      {me?.handle ? <span className="sseries__handle">{me.handle}</span> : <span className="sseries__handle is-none">No account yet</span>}
      <button type="button" className="link-btn" onClick={onManage}>Manage series</button>
    </div>
  );
}
/** A series that can't make episodes yet: what it has, what it still needs, and how to fill it. */
function SetupCard({ home, onManage, onKeys, reload }: { home: Home; onManage: () => void; onKeys: () => void; reload: () => void }) {
  const items = home.show?.setup ?? [], id = home.show?.id ?? currentShow(), others = (home.show?.list ?? []).filter((x) => x.id !== id && x.ready);
  const [from, setFrom] = useState(others[0]?.id ?? '');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const fill = async () => { setBusy(true); setErr(null); try { await socialApi.showFill(id, { how: 'copy', from }); reload(); } catch (e) { setErr((e as Error).message); } setBusy(false); };
  return (
    <section className="ssetup" aria-label={`Set up ${seriesName(home)}`}>
      <h2>Set up {seriesName(home)}</h2>
      <p>Episodes can be made once the show itself is in place. Accounts can wait until the series launches: nothing is posted without them.</p>
      <ul>{items.map((i) => <li key={i.key} className={i.done ? 'is-done' : ''}>{i.done ? <CheckIcon size={14} aria-hidden /> : <span className="ssetup__dot" aria-hidden />}<b>{i.label}{i.optional ? ' (optional)' : ''}</b><small>{i.note}</small></li>)}</ul>
      <div className="ssetup__acts">
        {others.length > 0 && <><select className="text-input" value={from} aria-label="Copy the show from" onChange={(e) => setFrom(e.target.value)}>{others.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select>
          <button type="button" className="btn btn--secondary btn--sm" disabled={busy || !from} onClick={() => void fill()}>{busy ? 'Copying…' : 'Copy rules, cast and look from it'}</button></>}
        <button type="button" className="btn btn--secondary btn--sm" onClick={onManage}>Import a folder</button>
        <button type="button" className="btn btn--secondary btn--sm" onClick={onKeys}><KeyRound size={14} aria-hidden /> Accounts</button>
      </div>
      {err && <div className="card__error">{err}</div>}
      <p className="social__fine">Copying adds only what this series doesn’t have yet; its own files are never overwritten. Its posting browser has its own profile, so signing in there never touches another series.</p>
    </section>
  );
}
function SeriesDialog({ current, onClose, onPicked }: { current: string; onClose: () => void; onPicked: (id: string) => void }) {
  const close = useCallback(() => onClose(), []); // eslint-disable-line react-hooks/exhaustive-deps
  const [d, setD] = useState<{ list: Show[]; importable: string[]; importDir: string } | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [f, setF] = useState({ name: '', handle: '', how: 'copy' as 'copy' | 'blank' | 'import', from: 'leo', folder: '', language: '', niche: '' });
  const [edit, setEdit] = useState<{ id: string; name: string; handle: string } | null>(null);
  const load = useCallback(() => { socialApi.shows().then((x) => { setD(x); setF((o) => ({ ...o, folder: o.folder || x.importable[0] || '' })); }).catch((e) => setErr((e as Error).message)); }, []);
  useEffect(() => { load(); }, [load]);
  const run = async (fn: () => Promise<unknown>) => { setBusy(true); setErr(null); try { await fn(); } catch (e) { setErr((e as Error).message); } setBusy(false); };
  const create = () => run(async () => { const r = await socialApi.showCreate({ name: f.name, handle: f.handle, how: f.how, from: f.from, folder: f.folder, language: f.language, niche: f.niche }); onPicked(r.show.id); });
  const done = (x: Show) => x.setup.filter((i) => i.done && !i.optional).length, need = (x: Show) => x.setup.filter((i) => !i.optional).length;
  return (
    <Modal onClose={close} className="social-modal is-wide" label="Series">
      <div className="modal__header"><div className="modal__title">Series</div><button type="button" className="modal__close" onClick={close} aria-label="Close"><Icon name="close" size={14} opacity={0.68} /></button></div>
      <div className="social-modal__body">
        <p className="social__fine">Each series is one show for one set of accounts: its own cast, voices, rules, look, music, captions, posting times, history and posting browser.</p>
        <ul className="sshows">{(d?.list ?? []).map((x) => (
          <li key={x.id} className={`${x.id === current ? 'is-on' : ''}${x.archived ? ' is-off' : ''}`}>
            {edit?.id === x.id ? <form className="sshows__edit" onSubmit={(e) => { e.preventDefault(); void run(async () => { await socialApi.showUpdate(x.id, { name: edit.name, handle: edit.handle }); setEdit(null); load(); }); }}>
                <input className="text-input" value={edit.name} aria-label="Series name" onChange={(e) => setEdit({ ...edit, name: e.target.value })} /><input className="text-input" value={edit.handle} placeholder="@handle (optional)" aria-label="Handle" onChange={(e) => setEdit({ ...edit, handle: e.target.value })} />
                <button type="submit" className="btn btn--primary btn--sm" disabled={busy}>Save</button><button type="button" className="btn btn--secondary btn--sm" onClick={() => setEdit(null)}>Cancel</button></form>
              : <><div><b>{x.name}</b><small>{x.handle || 'No account yet'} · {x.episodes} episode{x.episodes === 1 ? '' : 's'} · {x.ready ? 'Ready' : `Setting up, ${done(x)} of ${need(x)}`}{x.archived ? ' · Put away' : ''}</small></div>
                <span className="sshows__acts">
                  {x.id !== current && !x.archived && <button type="button" className="btn btn--secondary btn--sm" onClick={() => onPicked(x.id)}>Open</button>}
                  {x.id !== 'leo' && <button type="button" className="btn btn--secondary btn--sm" onClick={() => setEdit({ id: x.id, name: x.name, handle: x.handle })}>Rename</button>}
                  {x.id !== 'leo' && <button type="button" className="btn btn--secondary btn--sm" disabled={busy || x.id === current} onClick={() => void run(async () => { await socialApi.showUpdate(x.id, { archived: !x.archived }); load(); })}>{x.archived ? 'Bring back' : 'Put away'}</button>}
                  {x.id === 'leo' && <small className="sshows__keep">Kept as it is</small>}
                </span></>}
          </li>))}</ul>
        <form className="snew" onSubmit={(e) => { e.preventDefault(); if (!busy) void create(); }}>
          <h3>New series</h3>
          <div className="snew__row"><label className="sfield"><span>Name</span><input className="text-input" value={f.name} maxLength={80} placeholder="e.g. Bohratoons" onChange={(e) => setF({ ...f, name: e.target.value })} /></label>
            <label className="sfield"><span>Account handle (optional)</span><input className="text-input" value={f.handle} maxLength={31} placeholder="@handle, when there is one" onChange={(e) => setF({ ...f, handle: e.target.value })} /></label></div>
          <fieldset className="snew__how"><legend>Start from</legend>
            <label><input type="radio" name="how" checked={f.how === 'copy'} onChange={() => setF({ ...f, how: 'copy' })} /> A copy of a series <select className="text-input" value={f.from} disabled={f.how !== 'copy'} aria-label="Series to copy" onChange={(e) => setF({ ...f, from: e.target.value })}>{(d?.list ?? []).filter((x) => x.ready).map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select><small>Its cast, voices, rules, look, music and posting times. Not its accounts, history or landing pages.</small></label>
            <label><input type="radio" name="how" checked={f.how === 'import'} disabled={!d?.importable.length} onChange={() => setF({ ...f, how: 'import' })} /> A folder on the box {d?.importable.length ? <select className="text-input" value={f.folder} disabled={f.how !== 'import'} aria-label="Folder to import" onChange={(e) => setF({ ...f, folder: e.target.value })}>{d.importable.map((x) => <option key={x}>{x}</option>)}</select> : null}<small>{d?.importable.length ? 'A series folder in the same shape (series.json, formula.json, cast, voices…).' : `None yet. Put a series folder in ${d?.importDir ?? 'social/import'} on the box, like an existing project such as Bohratoons.`}</small></label>
            <label><input type="radio" name="how" checked={f.how === 'blank'} onChange={() => setF({ ...f, how: 'blank' })} /> Blank<small>An empty series with its setup checklist; fill it later from a copy or a folder.</small></label>
          </fieldset>
          <div className="snew__row"><label className="sfield"><span>Language (optional)</span><input className="text-input" value={f.language} maxLength={40} placeholder="e.g. English, Hinglish" onChange={(e) => setF({ ...f, language: e.target.value })} /></label>
            <label className="sfield"><span>Who it’s for (optional)</span><input className="text-input" value={f.niche} maxLength={120} placeholder="e.g. US small-business owners" onChange={(e) => setF({ ...f, niche: e.target.value })} /></label></div>
          <div className="snew__go"><button type="submit" className="btn btn--primary btn--sm" disabled={busy || f.name.trim().length < 2}>{busy ? 'Creating…' : 'Create series'}</button><small>No account is created or connected, and nothing is posted.</small></div>
        </form>
        {err && <div className="card__error">{err}</div>}
      </div>
    </Modal>
  );
}
/** Where this series posts. Empty until the series launches; the posting browser below signs in to these. */
function AccountsRow({ home }: { home: Home }) {
  const [a, setA] = useState({ instagram: '', facebookPage: '', facebookAsset: '', facebookBusiness: '', youtubeChannel: '', youtubeHandle: '' });
  const [msg, setMsg] = useState<{ ok: boolean; t: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const fromServer = (x: Accounts) => setA({ instagram: x.instagram?.handle ? `@${x.instagram.handle}` : '', facebookPage: x.facebook?.page ?? '', facebookAsset: x.facebook?.assetId ?? '', facebookBusiness: x.facebook?.businessId ?? '', youtubeChannel: x.youtube?.channelId ?? '', youtubeHandle: x.youtube?.handle ? `@${x.youtube.handle}` : '' });
  useEffect(() => { socialApi.accounts().then((r) => fromServer(r.accounts)).catch(() => {}); }, []);
  const save = async () => { setBusy(true); setMsg(null); try { const r = await socialApi.accountsSet(a); fromServer(r.accounts); setMsg({ ok: true, t: 'Saved for this series' }); } catch (e) { setMsg({ ok: false, t: (e as Error).message }); } setBusy(false); };
  const F = (k: keyof typeof a, label: string, ph: string) => <label className="sfield"><span>{label}</span><input className="text-input" value={a[k]} placeholder={ph} aria-label={label} onChange={(e) => setA({ ...a, [k]: e.target.value })} /></label>;
  return (
    <form className="skey" onSubmit={(e) => { e.preventDefault(); if (!busy) void save(); }}>
      <div><b>Accounts for {seriesName(home)}</b><small>Where this series posts. Leave them empty until it launches: nothing is posted without them, and the posting browser below signs in to these for this series only.</small></div>
      <div className="saccts">
        {F('instagram', 'Instagram', '@handle')}
        {F('facebookPage', 'Facebook Page', 'Page name')}{F('facebookAsset', 'Page id', 'asset_id from Business Suite')}{F('facebookBusiness', 'Business id', 'business_id from Business Suite')}
        {F('youtubeChannel', 'YouTube channel id', 'UC…')}{F('youtubeHandle', 'YouTube handle', '@handle (optional)')}
      </div>
      <div className="skey__row"><button type="submit" className="btn btn--primary btn--sm" disabled={busy}>{busy ? 'Saving…' : 'Save accounts'}</button>{msg && <span className={msg.ok ? 'social__fine' : 'card__error'}>{msg.t}</span>}</div>
    </form>
  );
}
