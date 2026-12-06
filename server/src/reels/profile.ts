// How the series being worked in is made, read from its own files (series.json, formula.json). Every field is optional:
// a missing one means the way Leo's 24-Hour Fix is made, so Leo's episodes run exactly as before. The fields and their
// meaning are the series pack's (Bohratoons: reels-factory/series/README.md).
import fs from 'node:fs';
import path from 'node:path';
import { formula, series, seriesDir, type Series } from './store.js';
import { LEO_STAGES, STAGES, type Episode, type EpisodeKind, type StageId } from './types.js';

/** "english" (Leo) or the series' own ("hinglish"). */
export const language = (sr: Series = series()): string => String(sr.language || 'english').toLowerCase();
export const isEnglish = (sr: Series = series()) => language(sr) === 'english';
/** A Hinglish series writes each spoken line twice: Roman for the captions, Devanagari (tts) for the voices. */
export const wantsTts = (sr: Series = series()) => language(sr) === 'hinglish';

/** The stage list a new episode of this series gets; undefined = Leo's. Unknown names are left out, the order is the pipeline's. */
export function seriesStages(sr: Series = series()): StageId[] | undefined {
  if (!Array.isArray(sr.stages) || !sr.stages.length) return undefined;
  const want = new Set(sr.stages.map(String));
  const list = STAGES.filter((s) => want.has(s));
  // A list without its ends can't make an episode: the series' file is wrong, so it is made Leo's way and said so.
  if (!['story', 'script', 'render', 'edit', 'package', 'schedule'].every((s) => list.includes(s as StageId))) { console.warn('[reels] series.json "stages" lacks a needed stage; using the usual stages'); return undefined; }
  return list.join() === LEO_STAGES.join() ? undefined : list;
}
export const hasStage = (e: Pick<Episode, 'stageList'>, s: StageId) => (e.stageList?.length ? e.stageList : LEO_STAGES).includes(s);

/** Parts: how many, how long each may be, and whether each is approved before the next one is rendered. */
export function partsConf(sr: Series = series()): { count: number; min: number; max: number; gateEach: boolean } {
  const p = sr.parts, n = Math.round(Number(p?.count));
  const min = Number(p?.seconds?.[0]), max = Number(p?.seconds?.[1]);
  return { count: n >= 1 && n <= 6 ? n : 2, min: min > 0 ? min : 30, max: max > 0 ? max : 30, gateEach: !!p?.gateEach };
}
/** 1..N for an episode (its own parts, as made). */
export const partNums = (e: Pick<Episode, 'render'>) => e.render.parts.map((_, i) => i + 1);

/** The stages that stop for the owner (formula.json "gates"); null = each stage decides, as Leo's always have. */
export function gates(): StageId[] | null {
  let g: unknown;
  try { g = formula().gates; } catch { return null; }
  return Array.isArray(g) ? g.map(String).filter((s): s is StageId => (STAGES as readonly string[]).includes(s)) : null;
}
export const gated = (s: StageId) => gates()?.includes(s) ?? false;
/** The owner's note on what is decided at a gate (formula.json "gateNotes"). */
export const gateNote = (s: StageId): string => { try { return String(formula().gateNotes?.[s] ?? ''); } catch { return ''; } };

/** Whisper, the checker of spoken lines: Leo's is small.en in English. */
export function whisperOpts(sr: Series = series()): { model: string; language: string } {
  const w = sr.whisper;
  return { model: String(w?.model || 'small.en'), language: String(w?.language || 'en') };
}

/** Who the series writes for, in the writer's brief. */
export function audience(sr: Series = series()): string {
  return isEnglish(sr) ? 'You write for US small-business owners.' : `You write for the series' own viewers, in ${language(sr)} as the bible describes them.${sr.languageNote ? ` ${sr.languageNote}` : ''}`;
}
/** Where search suggestions come from: Leo's are US English. */
export const searchLocale = (sr: Series = series()): { hl: string; gl: string } => (isEnglish(sr) ? { hl: 'en', gl: 'us' } : { hl: 'en', gl: 'in' });

/** Where an episode goes: by its kind when the series has a platform rule, else the series' platforms (Leo's default list last). */
export function platformsFor(kind: EpisodeKind | undefined, sr: Series = series()): string[] {
  let rule: Record<string, string[]> | undefined = sr.platformRule;
  if (!rule) { try { rule = formula().platformRule; } catch { /* none */ } }
  if (kind && rule?.[kind]?.length) return [...rule[kind]];
  return sr.platforms ?? ['instagram', 'facebook', 'youtube', 'whatsapp'];
}
export const hasPlatformRule = (sr: Series = series()) => { if (sr.platformRule) return true; try { return !!formula().platformRule; } catch { return false; } };

/** The series' pronunciation guide as text ('' when it has none). */
export function pronunciationText(sr: Series = series()): string {
  if (!sr.pronunciation) return '';
  try { return fs.readFileSync(path.join(seriesDir(), path.basename(sr.pronunciation)), 'utf8'); } catch { return ''; }
}
