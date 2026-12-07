import { isValidElement, useEffect, useState, type ReactNode } from 'react';
import { AlertTriangle, ArrowLeft, Check as CheckIcon, Cpu, FileText, Loader2, Monitor, Send, Square, Play } from 'lucide-react';
import { epFileUrl, socialApi, STAGE_INFO, stagesOf, type Check, type Episode, type Showcase, type Slot, type StageId } from '../../lib/socialApi';
import { Markdown } from '../Markdown';
import '../../styles/factory.css';
import '../../styles/showcase.css';

/**
 * A showcase episode (series.json kind "showcase"): one step per stage of the series' playbook. Each step shows where it
 * runs (the box, or the owner's PC through showcase_bridge.py), what it made, its checks and report, and, at a gate,
 * the owner's decision: approve (with what the gate needs) or notes back to the step that must change.
 */
type S = 'todo' | 'done' | 'running' | 'needs' | 'failed' | 'ready';
const stateOf = (ep: Episode, s: StageId): S => { const x = ep.stages[s].status; return x === 'needs_you' ? 'needs' : x === 'idle' ? 'todo' : x === 'stale' ? 'ready' : x; };
const SAYS: Record<S, string> = { todo: 'Not yet', done: 'Done', running: 'Working', needs: 'Your answer', failed: 'Stopped', ready: 'Next' };
const when = (t: number) => new Date(t).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const num = (n: unknown) => (typeof n === 'number' ? n.toLocaleString() : plain(n) || '–');
function nowStage(ep: Episode): StageId {
  const l = stagesOf(ep);
  for (const want of ['running', 'failed', 'needs', 'ready'] as S[]) { const s = l.find((k) => stateOf(ep, k) === want); if (s) return s; }
  return l.find((k) => stateOf(ep, k) !== 'done') ?? l[l.length - 1];
}

export function ShowcasePage({ ep, slots, reload, onBack }: { ep: Episode; slots: Slot[]; reload: () => void; onBack: () => void }) {
  const r = ep.showcase!, list = stagesOf(ep), now = nowStage(ep);
  const [open, setOpen] = useState<StageId | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { setOpen(null); }, [now]);
  const cur = open ?? now;
  const act = async (fn: () => Promise<unknown>) => { setBusy(true); setError(null); try { await fn(); reload(); } catch (e) { setError((e as Error).message); } finally { setBusy(false); } };
  return (
    <div className="fx sc">
      <header className="fx__head">
        <button type="button" className="icon-btn" onClick={onBack} aria-label="All episodes" title="All episodes"><ArrowLeft size={16} /></button>
        <div className="fx__name"><b>Episode {ep.num}: {ep.title}</b><small>{ep.running ? ep.stages[ep.running].progress ?? 'Working' : stateOf(ep, now) === 'needs' ? `${STAGE_INFO[now].name} is waiting for you` : ''}</small></div>
        <span className="fx__sp" />
        {r.dry && <span className="fx__chip is-needs" title="PC jobs get a stand-in answer; nothing is voiced, spent, published or scheduled">Dry run</span>}
        <span className={`fx__chip ${ep.pcSeen ? 'is-done' : 'is-failed'}`} title="showcase_bridge.py on the PC checks in each time it looks for jobs"><Cpu size={12} aria-hidden /> PC worker {ep.pcSeen ? 'checked in today' : 'not seen today'}</span>
        <span className="sc__spend" title="Spent of what you allowed (set at the plan)">{num(r.spend.kieCredits)}/{num(r.caps.kieCredits)} kie credits · {num(r.spend.elevenChars)}/{num(r.caps.elevenChars)} ElevenLabs chars</span>
      </header>
      <nav className="fx__line sc__line" aria-label="Progress">
        {list.map((s, i) => { const x = stateOf(ep, s); return (
          <button key={s} type="button" className={`is-${x}${s === now ? ' is-now' : ''}${s === cur ? ' is-open' : ''}${i <= list.indexOf(now) ? ' is-past' : ''}`} aria-current={s === now ? 'step' : undefined} aria-label={`${i + 1}. ${STAGE_INFO[s].name}: ${SAYS[x]}`} onClick={() => setOpen(s)}>
            <i>{x === 'done' ? <CheckIcon size={14} aria-hidden /> : x === 'running' ? <Loader2 size={14} className="spin" aria-hidden /> : x === 'failed' ? <AlertTriangle size={14} aria-hidden /> : ep.runsOn?.[s] === 'pc' ? <Monitor size={14} aria-hidden /> : <Cpu size={14} aria-hidden />}</i>
            <b>{STAGE_INFO[s].name}</b><small>{SAYS[x]}</small>
          </button>); })}
      </nav>
      <div className="fx__body">
        <main className="fx__main">
          {error && <div className="social__note is-bad" role="alert"><AlertTriangle size={15} aria-hidden /><span>{error}</span><button type="button" className="link-btn" onClick={() => setError(null)}>Dismiss</button></div>}
          <Stage key={cur} ep={ep} s={cur} slots={slots} busy={busy} act={act} />
        </main>
        <aside className="sc__side">
          <b>History</b>
          <ol className="fx__log">{ep.events.slice(0, 60).map((e) => <li key={e.id} className={`is-${e.kind}`}><time>{when(e.at)}</time><span>{e.stage && <b>{STAGE_INFO[e.stage as StageId]?.name ?? e.stage}: </b>}{e.text}</span></li>)}</ol>
          <label className="sc__dry"><input type="checkbox" checked={!!r.dry} disabled={busy || !!ep.running} onChange={(e) => void act(() => socialApi.showcaseEdit(ep.id, { dry: e.target.checked }))} /> Dry run <small>PC jobs answer with a stand-in, the writer isn’t asked, nothing is voiced, spent, published or scheduled.</small></label>
        </aside>
      </div>
    </div>
  );
}

type Act = (fn: () => Promise<unknown>) => Promise<void>;
function Stage({ ep, s, slots, busy, act }: { ep: Episode; s: StageId; slots: Slot[]; busy: boolean; act: Act }) {
  const r = ep.showcase!, st = ep.stages[s], x = stateOf(ep, s), job = r.jobs[s], info = STAGE_INFO[s];
  const where = ep.runsOn?.[s] === 'pc' ? 'On your PC (showcase_bridge.py, with Claude Code)' : 'On the box';
  const blocked = ep.blocked[s];
  return (
    <>
      <div className="fx__title"><h2>{info.name}</h2><span className={`fx__chip is-${x}`}>{x === 'needs' ? 'Waiting for your answer' : SAYS[x]}</span><small>{where}</small>
        <span className="fx__sp" />
        {x === 'running' ? <button type="button" className="btn btn--secondary btn--sm" disabled={busy} onClick={() => void act(() => socialApi.stop(ep.id))}><Square size={13} aria-hidden /> Stop</button>
          : x !== 'done' && x !== 'needs' && <button type="button" className="btn btn--primary btn--sm" disabled={busy || !!blocked} title={blocked || undefined} onClick={() => void act(() => socialApi.run(ep.id, s))}><Play size={13} aria-hidden /> {x === 'failed' ? 'Run again' : 'Run'}</button>}
        <p>{info.what}{info.gate ? ` · ${info.gate}.` : ''}</p></div>
      {st.status === 'running' && <div className="social__note"><Loader2 size={15} className="spin" aria-hidden /><span>{st.progress ?? 'Working'}</span></div>}
      {st.status === 'failed' && st.error && <div className="social__note is-bad"><AlertTriangle size={15} aria-hidden /><span>{st.error}</span></div>}
      {job && <p className="social__fine">PC job #{job.attempt}{job.phase ? ` (${job.phase})` : ''}: {job.state}{job.dry ? ', dry' : ''} · written {when(job.writtenAt)}{job.takenAt ? ` · taken ${when(job.takenAt)}` : ''}{job.doneAt ? ` · answered ${when(job.doneAt)}` : ''}{job.note ? ` · ${job.note}` : ''}</p>}
      {st.approval && <p className="social__fine"><CheckIcon size={12} aria-hidden /> {st.approval}</p>}
      <Body ep={ep} s={s} />
      {(r.checks[s]?.length ?? 0) > 0 && <Checks list={r.checks[s]!} />}
      {r.reports[s] && <section className="fx__card"><h3>Report</h3><Markdown text={r.reports[s]!} /></section>}
      {(r.files[s]?.length ?? 0) > 0 && <section className="fx__card"><h3>Files</h3><ul className="sc__files">{r.files[s]!.map((f) => <li key={f}><FileText size={13} aria-hidden /> <a href={epFileUrl(ep.id, f)} target="_blank" rel="noreferrer">{f}</a></li>)}</ul></section>}
      {(r.notes[s]?.length ?? 0) > 0 && <section className="fx__card"><h3>Your notes</h3><ul>{r.notes[s]!.map((n, i) => <li key={i}>{n}</li>)}</ul></section>}
      {x === 'needs' && <Gate ep={ep} s={s} slots={slots} busy={busy} act={act} />}
      {(x === 'done' || x === 'needs') && s !== 'followup' && <Notes ep={ep} s={s} busy={busy} act={act} />}
    </>
  );
}

function Checks({ list }: { list: Check[] }) {
  return <div className="fx__checks"><b>Checks</b><ul>{list.map((c) => <li key={c.id} className={c.ok ? 'is-ok' : ''}>{c.ok ? <CheckIcon size={13} aria-hidden /> : <AlertTriangle size={13} aria-hidden />}<span>{c.label}{c.level === 'should' && !c.ok ? ' (should)' : ''}{c.detail ? <small> {c.detail}</small> : null}</span></li>)}</ul></div>;
}
/** What the PC gave, readable whatever its shape: text as it is, a list or an object as its lines ("niche: deep sea creatures"). */
const plain = (v: unknown): string => (v === undefined || v === null ? '' : typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean' ? String(v) : Array.isArray(v) ? v.map(plain).join(', ') : Object.entries(v as Record<string, unknown>).map(([k, x]) => `${k}: ${plain(x)}`).join('\n'));
const Row = ({ k, v }: { k: string; v: unknown }) => { const show: ReactNode = v !== null && typeof v === 'object' && !isValidElement(v) ? <span className="sc__pre">{plain(v)}</span> : (v as ReactNode); return v === undefined || v === null || v === '' ? null : <tr><th>{k}</th><td>{show}</td></tr>; };
const fileLink = (ep: Episode, f?: string) => (f ? <a href={epFileUrl(ep.id, f)} target="_blank" rel="noreferrer">{f}</a> : null);

/** What the stage made, shown in its own shape. */
function Body({ ep, s }: { ep: Episode; s: StageId }) {
  const r: Showcase = ep.showcase!;
  switch (s) {
    case 'reference': return <section className="fx__card"><table className="sc__kv"><tbody>
      <Row k="Mahesh reel" v={r.reference.url ? <a href={r.reference.url} target="_blank" rel="noreferrer">{r.reference.url}</a> : r.reference.youPick ? 'You asked the PC to pick his next reel' : ''} />
      <Row k="Case study" v={r.caseStudy} /><Row k="Blueprint" v={fileLink(ep, r.reference.blueprint)} /><Row k="Transcript" v={fileLink(ep, r.reference.transcript)} /><Row k="Contact sheet" v={fileLink(ep, r.reference.contactSheet)} />
    </tbody></table></section>;
    case 'channel': return r.candidates.length ? <div className="sc__cands">{r.candidates.map((c, i) => <section key={i} className={`fx__card${r.featured === c.name ? ' is-on' : ''}`}><header><em>{i + 1}</em><h3>{plain(c.name)}</h3>{c.recommended && <span className="fx__chip is-done">Recommended</span>}</header>
      <p>{plain(c.handle)} · {num(c.views)} views · {num(c.videos)} videos · {num(c.viewsPerDay)} a day{c.subscribers ? ` · ${num(c.subscribers)} subscribers` : ''}{c.firstUpload ? ` · since ${c.firstUpload}` : ''}</p>
      {c.format && <p><b>Format:</b> {plain(c.format)}</p>}{c.why && <p><b>Why:</b> {plain(c.why)}</p>}
      {Array.isArray(c.top) && c.top.length ? <ul>{c.top.map((t, j) => <li key={j}>{plain(t?.title ?? t)}: {num(t?.views)}</li>)}</ul> : null}
      <small>Numbers as of {plain(c.numbersAsOf) || '?'}</small></section>)}</div> : null;
    case 'plan': return r.plan ? <section className="fx__card"><h3>{r.plan.pluginName} <code>{r.plan.command}</code></h3>
      <table className="sc__kv"><tbody>{Object.entries(r.plan.mapping).map(([k, v]) => <Row key={k} k={k} v={v} />)}</tbody></table>
      <ol>{r.plan.topics.map((t, i) => <li key={i}><b>{t.title}</b>{i === r.plan!.recommended ? ' (recommended)' : ''}{r.plan!.topic === t.title ? ' · picked' : ''}: {t.why}</li>)}</ol>
      <p>Estimated spend: {num(r.plan.spend.kieCredits)} kie credits, {num(r.plan.spend.elevenChars)} ElevenLabs characters. {r.plan.spend.note}</p></section> : null;
    case 'plugin': return r.plugin ? <section className="fx__card"><table className="sc__kv"><tbody><Row k="Plugin" v={typeof r.plugin === 'string' ? r.plugin : `${plain(r.plugin.name) || r.plan?.pluginName || ''} (${plain(r.plugin.command) || r.plan?.command || ''})`} /><Row k="Validated" v={r.plugin.validated ? 'Yes' : 'No'} /><Row k="ZIP" v={fileLink(ep, typeof r.plugin === 'string' ? r.plugin : r.plugin.zip)} /><Row k="FORMAT.md" v={fileLink(ep, r.formatDoc)} /></tbody></table></section> : null;
    case 'testrun': return r.testrun ? <section className="fx__card"><table className="sc__kv"><tbody><Row k="Test video" v={fileLink(ep, r.testrun.video)} /><Row k="Report" v={fileLink(ep, r.testrun.report)} /><Row k="Spent" v={`${num(r.testrun.credits?.kie)} kie credits, ${num(r.testrun.credits?.elevenChars)} ElevenLabs characters`} /></tbody></table></section> : null;
    case 'script': return r.script ? <ScriptView ep={ep} /> : null;
    case 'voice': return r.voice ? <section className="fx__card"><table className="sc__kv"><tbody><Row k="Characters" v={num(r.voice.chars)} /><Row k="Timeline" v={fileLink(ep, r.voice.timeline)} /></tbody></table></section> : null;
    case 'render': return r.render ? <section className="fx__card">
      {r.render.preview && /\.mp4$/i.test(r.render.preview) && <video className="sc__video" src={epFileUrl(ep.id, r.render.preview)} controls preload="metadata" />}
      <table className="sc__kv"><tbody><Row k="Final" v={fileLink(ep, r.render.final)} /><Row k="Preview" v={fileLink(ep, r.render.preview)} /><Row k="Contact sheet" v={fileLink(ep, r.render.contactSheet)} /><Row k="Rounds of notes" v={r.render.rounds?.length ? r.render.rounds.map((x) => `${when(x.at)} → ${x.to}: ${x.notes}`).join(' | ') : ''} /></tbody></table></section> : null;
    case 'covers': return r.covers ? <CoversView ep={ep} /> : null;
    case 'captions': return r.captions ? <CaptionsView ep={ep} /> : null;
    case 'page': return r.page ? <section className="fx__card"><table className="sc__kv"><tbody><Row k="Page" v={r.page.url ? <a href={r.page.url} target="_blank" rel="noreferrer">{r.page.url}</a> : ''} /><Row k="Published" v={r.page.published ? 'Yes' : 'Drafts only'} /></tbody></table></section> : null;
    case 'file': return r.records ? <section className="fx__card"><table className="sc__kv"><tbody><Row k="Drive" v={r.records.drive} /><Row k="Sheet row" v={r.records.sheetRow} /><Row k="Notion" v={r.records.notion} /><Row k="Video link for the schedule" v={r.records.videoUrl ? 'Set (temporary)' : ''} /></tbody></table></section> : null;
    case 'schedule': return r.posts ? <section className="fx__card"><table className="sc__kv"><tbody><Row k="Facebook" v={r.posts.facebook?.video ? `${r.posts.facebook.video} at ${r.posts.facebook.at}` : ''} /><Row k="YouTube" v={r.posts.youtube?.id ? `${r.posts.youtube.id} at ${r.posts.youtube.at}` : ''} /></tbody></table></section> : null;
    case 'followup': return r.tasks.length ? <section className="fx__card"><table className="social__table"><thead><tr><th>Follow-up</th><th>When</th><th>State</th><th>Note</th></tr></thead><tbody>{r.tasks.map((t) => <tr key={t.kind}><td>{t.kind === 'pin' ? 'Pinned comment' : t.kind === 'perf' ? '24 h check' : t.kind === 'perf7' ? '7-day review' : t.kind === 'studio' ? 'YouTube Studio pass' : t.kind === 'publishguard' ? 'Schedule safety net (box)' : 'Drive links taken back'}</td><td>{when(t.due)}</td><td>{t.state}</td><td>{t.note ?? ''}</td></tr>)}</tbody></table></section> : null;
    default: return null;
  }
}

/** The covers, and every YouTube thumbnail variant as a preview to pick from. */
function CoversView({ ep }: { ep: Episode }) {
  const r = ep.showcase!, cur = r.covers?.youtube;
  const [msg, setMsg] = useState<string | null>(null);
  const variants = (r.files.covers ?? []).filter((f) => /1280x720\.(jpe?g|png)$/i.test(f));
  const pick = (f: string) => { setMsg(null); socialApi.showcaseEdit(ep.id, { coverYoutube: f }).then(() => setMsg('Picked.'), (e) => setMsg((e as Error).message)); };
  return (
    <>
      <div className="sc__covers">{(['youtube', 'facebook'] as const).map((k) => r.covers?.[k] ? <figure key={k}>{/\.(jpe?g|png)$/i.test(r.covers[k]!) ? <img src={epFileUrl(ep.id, r.covers[k]!)} alt={`${k} cover`} /> : fileLink(ep, r.covers[k])}<figcaption>{k === 'youtube' ? 'YouTube thumbnail (in use)' : 'Facebook cover (vertical)'}</figcaption></figure> : null)}</div>
      {variants.length > 1 && <section className="fx__card"><h3>YouTube thumbnail: pick one</h3>
        <div className="sc__variants">{variants.map((f) => <figure key={f} className={f === cur ? 'is-on' : ''}><img src={epFileUrl(ep.id, f)} alt={f} /><figcaption><span>{f.split('/').pop()}</span>{f === cur ? <b>In use</b> : <button type="button" className="btn btn--secondary btn--sm" disabled={ep.stages.schedule.status === 'done'} onClick={() => pick(f)}>Use this</button>}</figcaption></figure>)}</div>
        {msg && <small>{msg}</small>}</section>}
    </>
  );
}
function ScriptView({ ep }: { ep: Episode }) {
  const sc = ep.showcase!.script!, editable = ep.stages.script.status === 'needs_you';
  const [lines, setLines] = useState(sc.lines);
  const [msg, setMsg] = useState<string | null>(null);
  useEffect(() => { setLines(sc.lines); }, [sc.lines]);
  const chars = lines.reduce((a, l) => a + l.hindi.length, 0);
  const set = (i: number, k: 'hindi' | 'onScreen', v: string) => setLines(lines.map((l, j) => (j === i ? { ...l, [k]: v } : l)));
  const changed = JSON.stringify(lines) !== JSON.stringify(sc.lines);
  return (
    <section className="fx__card">
      <h3>{sc.title}</h3><p className="social__fine">Searched phrase: {sc.keyword} · {lines.length} lines · {chars.toLocaleString()} characters (about {(chars / 600).toFixed(1)} min) · comment question: {sc.question}</p>
      <table className="social__table sc__script"><thead><tr><th>#</th><th>Chapter</th><th>Hindi line (Viraj)</th><th>On screen</th></tr></thead><tbody>
        {lines.map((l, i) => <tr key={l.n}><td>{l.n}</td><td>{l.chapter}</td>
          <td>{editable ? <textarea className="text-input" rows={2} value={l.hindi} onChange={(e) => set(i, 'hindi', e.target.value)} /> : l.hindi}</td>
          <td>{editable ? <input className="text-input" value={l.onScreen} onChange={(e) => set(i, 'onScreen', e.target.value)} /> : l.onScreen}</td></tr>)}
      </tbody></table>
      {editable && changed && <div><button type="button" className="btn btn--secondary btn--sm" onClick={() => { setMsg(null); socialApi.showcaseEdit(ep.id, { lines }).then(() => setMsg('Saved; the checks ran again.'), (e) => setMsg((e as Error).message)); }}>Save my changes</button> {msg && <small>{msg}</small>}</div>}
    </section>
  );
}
function CaptionsView({ ep }: { ep: Episode }) {
  const c = ep.showcase!.captions!, editable = ep.stages.captions.status === 'needs_you';
  const [v, setV] = useState({ ...c, tagsText: c.tags.join(', ') });
  const [msg, setMsg] = useState<string | null>(null);
  useEffect(() => { setV({ ...c, tagsText: c.tags.join(', ') }); }, [c]);
  const field = (k: 'youtubeTitle' | 'youtubeDescription' | 'facebookTitle' | 'facebookCaption' | 'pinnedComment', label: string, rows = 1) => (
    <label className="sfield"><span>{label}{k === 'youtubeTitle' ? ` (${(v[k] ?? '').length} characters)` : ''}</span>{rows > 1 ? <textarea className="text-input" rows={rows} readOnly={!editable} value={v[k] ?? ''} onChange={(e) => setV({ ...v, [k]: e.target.value })} /> : <input className="text-input" readOnly={!editable} value={v[k] ?? ''} onChange={(e) => setV({ ...v, [k]: e.target.value })} />}</label>);
  return (
    <section className="fx__card">
      {field('youtubeTitle', 'YouTube title')}{field('youtubeDescription', 'YouTube description', 10)}
      <label className="sfield"><span>Tags ({v.tagsText.split(',').filter((t) => t.trim()).length})</span><input className="text-input" readOnly={!editable} value={v.tagsText} onChange={(e) => setV({ ...v, tagsText: e.target.value })} /></label>
      {field('facebookTitle', 'Facebook title')}{field('facebookCaption', 'Facebook caption', 8)}{field('pinnedComment', 'Pinned YouTube comment', 3)}
      <p className="social__fine">Keywords used: {c.keywords.join(', ')}</p>
      {editable && <div><button type="button" className="btn btn--secondary btn--sm" onClick={() => { setMsg(null); socialApi.showcaseEdit(ep.id, { captions: { youtubeTitle: v.youtubeTitle, youtubeDescription: v.youtubeDescription, facebookTitle: v.facebookTitle, facebookCaption: v.facebookCaption, pinnedComment: v.pinnedComment, tags: v.tagsText.split(',').map((t) => t.trim()).filter(Boolean) } }).then(() => setMsg('Saved; the checks ran again.'), (e) => setMsg((e as Error).message)); }}>Save my changes</button> {msg && <small>{msg}</small>}</div>}
    </section>
  );
}

/** The owner's decision at a gate, with what that gate needs. */
function Gate({ ep, s, slots, busy, act }: { ep: Episode; s: StageId; slots: Slot[]; busy: boolean; act: Act }) {
  const r = ep.showcase!;
  const [pick, setPick] = useState<number>(Math.max(0, r.candidates.findIndex((c) => c.recommended)));
  const [topic, setTopic] = useState<number>(r.plan?.recommended ?? 0);
  // the plan's estimate goes in the box only when it is a number; text estimates ("about 150 to 220") are shown as a hint
  const start = (v: unknown) => (typeof v === 'number' ? String(v) : '');
  const [kie, setKie] = useState(start(r.plan?.spend.kieCredits));
  const [chars, setChars] = useState(start(r.plan?.spend.elevenChars));
  const [slot, setSlot] = useState(r.slot ?? slots.find((x) => !x.taken)?.at ?? '');
  const [sure, setSure] = useState(false);
  const [words, setWords] = useState('');
  const hard = (r.checks[s] ?? []).some((c) => !c.ok && c.level === 'must');
  const go = (b: Record<string, unknown>) => void act(() => socialApi.approve(ep.id, s, { words, ...(hard ? { anyway: true } : {}), ...b }));
  let extra: ReactNode = null, label = hard ? 'Approve anyway' : 'Approve', body: Record<string, unknown> = {}, ok = true;
  if (s === 'channel') { extra = <label className="sfield"><span>Featured channel</span><select className="text-input" value={pick} onChange={(e) => setPick(Number(e.target.value))}>{r.candidates.map((c, i) => <option key={i} value={i}>{c.name}{c.recommended ? ' (recommended)' : ''}</option>)}</select></label>; body = { pick }; label = `Feature ${r.candidates[pick]?.name ?? ''}`; }
  if (s === 'plan') {
    extra = <><label className="sfield"><span>Test-video topic</span><select className="text-input" value={topic} onChange={(e) => setTopic(Number(e.target.value))}>{r.plan?.topics.map((t, i) => <option key={i} value={i}>{t.title}</option>)}</select></label>
      <div className="sc__caps"><label className="sfield"><span>kie credits this episode may spend</span><input className="text-input" inputMode="numeric" placeholder="a number, e.g. 220" value={kie} onChange={(e) => setKie(e.target.value)} />{typeof r.plan?.spend.kieCredits !== 'number' && <small>Estimate: {plain(r.plan?.spend.kieCredits)}</small>}</label><label className="sfield"><span>ElevenLabs characters it may use</span><input className="text-input" inputMode="numeric" placeholder="a number, e.g. 5400" value={chars} onChange={(e) => setChars(e.target.value)} />{typeof r.plan?.spend.elevenChars !== 'number' && <small>Estimate: {plain(r.plan?.spend.elevenChars)}</small>}</label></div>
      <p className="social__fine">Every job that spends gets what is left of these, shows the balance before and after, and never goes above them.</p></>;
    // "5,400" and "5 400" are numbers too
    const k = Number(kie.replace(/[,\s]/g, '')), c = Number(chars.replace(/[,\s]/g, ''));
    body = { topic, kieCredits: k, elevenChars: c }; ok = kie.trim() !== '' && chars.trim() !== '' && k >= 0 && c >= 0;
  }
  if (s === 'page') { label = 'Publish both'; body = { publish: true }; extra = <p className="social__fine">The PC publishes the plugin page and its hidden thank-you page, then checks them with curl (never a visit to the thank-you page).</p>; }
  if (s === 'schedule') {
    extra = <><label className="sfield"><span>Posting time</span><select className="text-input" value={slot} onChange={(e) => setSlot(e.target.value)}>{slots.map((x) => <option key={x.at} value={x.at} disabled={!!x.taken && x.at !== r.slot}>{x.label} · {x.us}{x.taken ? ` (${x.taken})` : ''}</option>)}</select></label>
      <label className="sc__sure"><input type="checkbox" checked={sure} onChange={(e) => setSure(e.target.checked)} /> I have read what will be posted (Captions) and approve {r.dry ? 'this dry run' : 'scheduling it on Facebook and YouTube'} at this time.</label></>;
    label = r.dry ? 'Schedule (dry)' : 'Schedule both'; body = { slot, confirm: true }; ok = sure && !!slot;
  }
  return (
    <section className="fx__card sc__gate"><h3>Your decision</h3>
      {extra}
      <label className="sfield"><span>In your words (optional)</span><input className="text-input" value={words} maxLength={300} onChange={(e) => setWords(e.target.value)} /></label>
      <div><button type="button" className="btn btn--primary btn--sm" disabled={busy || !ok} onClick={() => go(body)}>{busy ? <Loader2 size={13} className="spin" aria-hidden /> : <CheckIcon size={13} aria-hidden />} {label}</button></div>
    </section>
  );
}

/** Notes back to a stage: it runs again with them (the render's may go back to the build or the voice). */
function Notes({ ep, s, busy, act }: { ep: Episode; s: StageId; busy: boolean; act: Act }) {
  const [text, setText] = useState('');
  const l = stagesOf(ep), back = s === 'render' ? (['voice', 'build', 'render'] as StageId[]).filter((k) => l.includes(k)) : s === 'captions' ? (['covers', 'captions'] as StageId[]).filter((k) => l.includes(k)) : [s];
  const [to, setTo] = useState<StageId>(s);
  return (
    <section className="fx__card"><h3>Notes</h3>
      <textarea className="text-input" rows={3} value={text} maxLength={2000} placeholder={`What should change in ${STAGE_INFO[s].name.toLowerCase()}?`} onChange={(e) => setText(e.target.value)} />
      <div className="sc__notes">{back.length > 1 && <label>Send to <select className="text-input" value={to} onChange={(e) => setTo(e.target.value as StageId)}>{back.map((k) => <option key={k} value={k}>{STAGE_INFO[k].name}</option>)}</select></label>}
        <button type="button" className="btn btn--secondary btn--sm" disabled={busy || !text.trim()} onClick={() => void act(async () => { await socialApi.showcaseNotes(ep.id, { stage: s, text, to }); setText(''); })}><Send size={13} aria-hidden /> Send notes and run {STAGE_INFO[to].name} again</button></div>
      <small>What comes after it is out of date until it runs again.</small>
    </section>
  );
}
