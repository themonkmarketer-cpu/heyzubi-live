// Reels Factory: one cartoon reel (an episode) and the stages it goes through. The stages, their order, the gates
// and the rules are the ones the series was made with by hand; docs in the series' private folder (see store.ts).

/** Every stage any series can have, in pipeline order. A series runs its own list (series.json "stages"); Leo's is LEO_STAGES. */
export const STAGES = ['story', 'script', 'cast', 'screens', 'keyframes', 'storyboard', 'render', 'review', 'lipsync', 'edit', 'cover', 'package', 'schedule',
  // a showcase series (series.json kind "showcase": a featured channel, a Claude plugin and a long explainer); script, render and schedule are shared names
  'reference', 'channel', 'plan', 'plugin', 'testrun', 'voice', 'build', 'covers', 'captions', 'page', 'file', 'followup'] as const;
export type StageId = (typeof STAGES)[number];
/** Leo's 24-Hour Fix, and every episode made before a series could choose its own stages. */
export const LEO_STAGES: StageId[] = ['story', 'script', 'cast', 'screens', 'storyboard', 'render', 'review', 'edit', 'cover', 'package', 'schedule'];
/** The stages this episode runs, in order (fixed when it was made). */
export const stagesOf = (e: { stageList?: StageId[] }): StageId[] => (e.stageList?.length ? e.stageList : LEO_STAGES);
/** A showcase episode's stages, in the order the series runs them (series.json "stages" may leave some out, never reorder). */
export const SHOWCASE_STAGES: StageId[] = ['reference', 'channel', 'plan', 'plugin', 'testrun', 'script', 'voice', 'build', 'render', 'covers', 'captions', 'page', 'file', 'schedule', 'followup'];
export const isShowcase = (e: { format?: string } | null | undefined): boolean => e?.format === 'showcase';

/**
 * idle: something before it isn't finished · ready: can run · running · needs_you: waiting for the owner's decision ·
 * done: finished and approved · failed · stale: something before it changed since it ran.
 */
export type StageStatus = 'idle' | 'ready' | 'running' | 'needs_you' | 'done' | 'failed' | 'stale';

export interface StageState {
  status: StageStatus;
  progress?: string;
  error?: string;
  startedAt?: number;
  endedAt?: number;
  /** The owner's approval: when, and what was approved in their words or the button's. */
  approvedAt?: number;
  approval?: string;
}

export interface StoryOption { title: string; who: string; trade: string; aiEmployee: string; problem: string; hookSpeaker: string; hookLine: string; secondSpeaker: string; secondLine: string; unexpected: string; why: string;
  /** A series with a platform rule (Bohratoons): work goes to Instagram and WhatsApp, family to Instagram only. */ kind?: EpisodeKind; /** The series' format id (F1, F2, F3) and its 3x3 box. */ format?: string; box?: string }
export type EpisodeKind = 'work' | 'family';

export interface Shot {
  n: number; start: number; end: number;
  /** Camera: "Medium close-up, 50mm, eye-level, static". */
  camera: string;
  picture: string;
  speaker?: string; delivery?: string; line?: string; offscreen?: boolean;
  /** The caption wording when it differs from how the line is spoken ("no-shows"). */
  caption?: string;
  /** Screen shown in this shot (s1..s5). */
  screen?: string;
  clock?: string;
  sound?: string;
  /** The line as the voice engine reads it (Devanagari for a Hinglish series, with [emotion tags] where the voice allows them). */
  tts?: string;
  /** The keyframe this shot is staged from ("k1"). */
  scene?: string;
}
export interface PartScript { light: string; audio: string; props: string; time: string; shots: Shot[] }

export interface CastMember {
  key: string; name: string;
  /** series = already made (sheet and voice in the series), sheet = new character sheet, ref = one reference image, described = words only. */
  kind: 'series' | 'sheet' | 'ref' | 'described';
  castLine: string; lock: string; imagePrompt?: string;
  /** The series' own character this new person's picture still looks like (after one redrawing). */
  lookalike?: string;
  /** What the picture still gets wrong against its own lock (a beard where it says clean-shaven), after one redrawing. */
  offLock?: string;
  voice?: { voiceId: string; voiceName: string; stability: number; similarity: number; sample: string; engine?: VoiceEngine; model?: string; speed?: number; pace?: number; tags?: boolean; languageCode?: string };
  parts: number[];
  /** Filled while making it. */
  image?: string; imageAsset?: string; voiceFile?: string; voiceAsset?: string; voiceSeconds?: number; imageUsd?: number; approved?: boolean; task?: string; /** Who that picture job went to. */ taskBy?: 'topview' | 'kie' | 'higgsfield';
}

export interface Script {
  title: string; slug: string; trade: string; logline: string;
  aiEmployee: { name: string; icon: string; color: string; does: string[]; howItWorks: string };
  honesty: string; tip: string; forward: string; unexpected: string; runningGag: string; tradePhysics: string;
  keywords: { primary: string; ownerSide: string; secondary: string[]; evidence: string[]; facebookTags: string[]; youtubeTitle: string };
  location: string; cast: CastMember[]; parts: PartScript[];
  screens: Record<string, any>;
  caption: { line1: string; story: string };
  question: string; altText: string;
  /** A series with a platform rule: work or family (picked with the story, changeable here). */
  kind?: EpisodeKind; format?: string;
  /** One keyframe still per scene (series with a keyframes stage). */
  scenes?: Scene[];
  /** The edit's graphics (series.json edit "bohratoons"): times are seconds into the named shot. */
  graphics?: { hook?: string[]; counter?: { n: number; word?: string; doneWord?: string; part: number; shot: number; at: number } | null; popups?: { screen: string; part: number; shot: number; in: number; out: number }[]; details?: { screen: string; part: number; shot: number; at: number } | null; end?: string };
}
export type VoiceEngine = 'elevenlabs' | 'sarvam';
/** A keyframe: where everyone is, the set state, what is happening; the shots that use it say scene: id. */
export interface Scene { id: string; name: string; part: number; picture: string; cast: string[] }

export interface Check { id: string; label: string; ok: boolean; level: 'must' | 'should'; detail?: string }

export interface RenderVersion { v: number; kind: 'part' | 'shot' | 'import' | 'voice'; provider: 'topview' | 'kie' | 'higgsfield' | 'import' | 'elevenlabs'; task?: string; key?: string; state: 'quoted' | 'submitted' | 'completed' | 'failed' | 'payment_required'; file?: string; usd?: number; estimate?: number; note?: string; at: number; shot?: number; error?: string; /** kie: the part's last frame, kept for the next part's continuity. */ last?: string }
export interface LineCheck { speaker: string; text: string; heard: string; score: number; start: number; end: number; shot: number; pitch?: number; refPitch?: number; /** false: the line is heard but the speaker's mouth doesn't move. */ lips?: boolean }
export interface PartReview { cuts: number[]; frames: number; fps: number; lines: LineCheck[]; sheet: string; words: [number, number, string][]; notes: string[]; hookAt: number; secondVoiceAt: number; shotStarts: number[]; asl: number;
  /** A new character drawn as someone else in three or more shots: the cast is wrong, so retaking those shots is refused. */
  recast?: { key: string; name: string; like: string; shots: number[] } }
/** The 4 s test shot made before a part is paid for: is every new character still themselves next to the series' own? */
export interface Probe { part: number; sig: string; shot: number; state: 'submitted' | 'passed' | 'failed'; at: number; provider: 'topview' | 'kie' | 'higgsfield'; task?: string; file?: string; sheet?: string; usd?: number; estimate?: number; seen?: string }

export interface Comment { id: string; at: number; text: string; part?: number; shot?: number; t?: number; x?: number; y?: number; done?: boolean }
export interface LedgerRow { at: number; what: string; provider: string; model?: string; task?: string; usd: number; estimate?: number; state: string; credits?: number }

export interface Episode {
  /** "showcase": a showcase series' episode (showcase.ts); none = a cartoon reel, as every episode before it. */
  format?: 'showcase';
  /** The showcase episode's own record (only when format is "showcase"). */
  showcase?: ShowcaseRecord;
  /** The series it belongs to; none = Leo's 24-Hour Fix (every episode made before there were more). */
  series?: string;
  /** The stages it runs, from its series when it was made; none = Leo's (LEO_STAGES). */
  stageList?: StageId[];
  /** Work or family, for a series with a platform rule: it decides where the episode goes. */
  kind?: EpisodeKind;
  /** Every spoken line recorded on its own (series that record lines at the cast stage). */
  lines?: LineTake[];
  /** The keyframe stills, one per scene (series with a keyframes stage). */
  keyframes?: Keyframe[];
  /** The lip sync of each speaking shot (series with a lipsync stage). */
  lipsync?: { shots: LipShot[]; parts?: string[] };
  /** Autopilot: inside this range of steps Zubi answers every question itself, and stops only at the end or at a blocker. */
  autopilot?: { on: boolean; from: string; to: string; dry: boolean; startedAt: number; endedAt?: number; result?: string; tries: Record<string, number>; scheduled?: boolean };
  /** The posting slot the owner picked ("2026-12-05T05:30", IST), kept before the captions exist; the autopilot waits at the captions until there is one. */
  wantSlot?: string | null;
  id: string; num: number; title: string; createdAt: number; updatedAt: number;
  capUsd: number; auto: boolean; archived?: boolean;
  stages: Record<StageId, StageState>;
  ledger: LedgerRow[];
  story: { brief: string; hookStyle: string; options: StoryOption[]; picked: StoryOption | null };
  script: Script | null; checks: Check[]; scriptNote?: string;
  /** Does one of the owner's AI Employees really do this? Asked with the script. */
  aiConfirmed?: 'yes' | 'later';
  /** Standing notes the owner gave in the session window. */
  notes?: string[];
  /** The owner's notes: on the whole video, on a shot, or pinned to a point of a still. */
  comments?: Comment[];
  cast: CastMember[];
  screens: { id: string; kind: string; title: string; png: string; html: string }[];
  storyboard: { prompts: string[]; chars: number[]; checks: Check[]; refs: { images: string[]; audio: string[]; video: string }[]; quoteUsd: number | null; usualUsd?: number; quotedAt?: number; refData?: { images: { name: string; asset: string }[]; audio: { name: string; asset: string; seconds: number }[] }[] } | null;
  render: { parts: { versions: RenderVersion[]; picked: number | null; /** The owner approved this part (series that approve each part before the next). */ approvedAt?: number }[]; provider: 'topview' | 'kie' | 'higgsfield'; /** The owner's clip cut from Part 2: the reference video of Part 1. */ lead?: { v: number; key: string; file: string; asset: string; doubt?: string }; probes?: Probe[] };
  review: (PartReview | null)[];
  edit: {
    options: { musicDb: number; trimStart: number; trimEnd: number; dropShots: { part: number; shot: number }[]; /** Dark shots lifted a little. */ brighten?: { part: number; shot: number }[]; /** Seconds taken off the start and end of a shot. */ trims?: { part: number; shot: number; in: number; out: number }[]; /** A screen on another shot's device ("part-shot": screen), or "" for none. */ screenOn?: Record<string, string>; screens: Record<string, { on: boolean; f0?: number; f1?: number; motion?: 'track' | 'static' }>; captionFixes: [string, string][] };
    /** What the project was when this cut was made (HyperFrames editor). */ studioSig?: string; /** Each part as it is in this cut. */ partFiles?: string[]; final: string | null; seconds?: number; lufs?: number; peak?: number; version: number; checks: Check[]; screenStats?: Record<string, any>; previews?: string[];
  };
  cover: { candidates: { t: number; file: string; note?: string }[]; picked: string | null };
  pack: { instagram: string; facebook: string; commentInstagram: string; commentFacebook: string; /** The line for WhatsApp Status, and YouTube's pinned comment. */ whatsapp?: string; youtubeComment?: string; altText: string; keywords: string[]; facebookTags: string[]; youtubeTitle: string; youtubeDescription: string; youtubeTags: string[]; keywordPlaces: string[]; slot: string | null; platforms: string[]; checks: Check[]; folder: string | null } | null;
  schedule: { method: 'heyzubi' | 'zubi' | 'self' | null; results: Record<string, { status: 'asked' | 'scheduled' | 'live' | 'failed'; link?: string; note?: string; at: number; /** WhatsApp Status: HeyZubi posts it at the slot's time. */ due?: string; sending?: boolean }>; askedAt?: number;
    /** The approved WhatsApp chats (a series' posting.json whatsappChats): when they are due (IST), and each chat's state. */
    chatsDue?: string; chats?: Record<string, { status: 'sending' | 'sent' | 'failed'; at: number; note?: string }> };
}

/** One recorded line: the best of several takes by how closely Whisper hears the script. */
export interface LineTake { id: string; part: number; shot: number; speaker: string; text: string; tts: string; file?: string; seconds?: number; score?: number; heard?: string; takes?: number[]; engine?: string; error?: string; at?: number }
export interface Keyframe { id: string; name: string; part: number; v: number; prompt: string; refs: string[]; state: 'submitted' | 'completed' | 'failed'; task?: string; file?: string; usd?: number; estimate?: number; note?: string; error?: string; at: number }
/** A speaking shot cut from its part and lip-synced to its recorded line. */
export interface LipShot { part: number; shot: number; a: number; b: number; line: string; mode: 'lite' | 'basic'; state: 'cut' | 'submitted' | 'completed' | 'failed' | 'skipped'; clip?: string; audio?: string; task?: string; file?: string; usd?: number; estimate?: number; error?: string; tries?: number }

export interface Slot { at: string; label: string; us: string; taken?: string }

// ---------- a showcase episode (series.json kind "showcase"; CODE-SPEC of the series) ----------
/** A featured-channel candidate, with its numbers as yt-dlp read them on the day. */
export interface Candidate { name: string; handle?: string; url?: string; firstUpload?: string; videos?: number; views?: number; subscribers?: number | null; viewsPerDay?: number; top?: { title: string; views: number; url?: string }[]; format?: string; why?: string; recommended?: boolean; numbersAsOf?: string }
export interface ShowcaseLine { n: number; chapter: string; hindi: string; onScreen: string; seconds?: number }
/** A job the PC worker does for one stage (showcase_bridge.py pulls it, runs it with Claude Code, pushes the result). */
export interface PcJob { id: string; stage: StageId; attempt: number; phase?: string; task?: string; state: 'pending' | 'taken' | 'done' | 'failed' | 'cancelled'; writtenAt: number; takenAt?: number; doneAt?: number; dry?: boolean; note?: string }
export interface ShowcaseTask { kind: 'pin' | 'perf' | 'perf7' | 'unshare' | 'studio' | 'publishguard'; due: number; state: 'waiting' | 'sent' | 'done' | 'failed'; job?: string; note?: string; at?: number }
/** A Content Suite gallery thumbnail a cover follows: creator, the reference's YouTube id, a short name of the layout, our file. */
export interface CoverStyle { creator: string; ref?: string; name?: string; file?: string; ep?: number; /** the words on our thumbnail */ headline?: string }
/** One performance read of an episode: YouTube Studio's numbers, Facebook's, and the changes they point to. */
export interface PerfRead {
  at: string;
  youtube?: { impressions?: number; ctr?: number; views?: number; avd?: string; avgPct?: number; traffic?: Record<string, number>; searchTerms?: string[]; suggestedBy?: string[]; dropAt?: string; dropLine?: number; ranking?: string; abTest?: string };
  facebook?: { plays?: number; avgWatch?: string };
  next: string[];
}
export interface ShowcaseRecord {
  reference: { url: string; youPick?: boolean; transcript?: string; blueprint?: string; contactSheet?: string };
  /** Text, or what the PC found out about it (channel, niche, format, the numbers Mahesh shows). */
  caseStudy?: string | Record<string, unknown>; candidates: Candidate[]; featured?: string; formatDoc?: string;
  plan?: { pluginName: string; command: string; slug: string; mapping: Record<string, string>; topics: { title: string; why: string }[]; recommended: number; topic?: string; spend: { kieCredits: number; elevenChars: number; note: string } };
  plugin?: { name: string; command: string; folder?: string; zip?: string; validated?: boolean };
  testrun?: { video?: string; preview?: string; report?: string; credits?: { kie?: number; elevenChars?: number } };
  /** intro: the line numbers of the first 30 s (the viewer's goal, the problem, the solution), the end reward teased there and paid off late (DecodingYT, 7 Dec 2026). */
  script?: { title: string; keyword: string; question: string; lines: ShowcaseLine[]; approvedAt?: number; intro?: { goal: number; problem: number; solution: number; reward: number; payoff: number } };
  voice?: { chars?: number; balanceBefore?: number | null; balanceAfter?: number | null; timeline?: string; files?: string[] };
  render?: { final?: string; preview?: string; contactSheet?: string; seconds?: number; rounds: { at: number; notes: string; to: string }[] };
  /** youtube: the main thumbnail (one of variants); variants: the 3 A/B-test thumbnails, one Content Suite gallery style each;
   *  styles: which gallery reference each follows (never one an earlier episode used); compare: the sheet of each next to its reference. */
  covers?: { youtube?: string; facebook?: string; variants?: string[]; styles?: CoverStyle[]; compare?: string };
  /** curiosity: the question the YouTube title and the main thumbnail open together, in one sentence (packaging rule, 7 Dec 2026). */
  captions?: { youtubeTitle: string; youtubeDescription: string; tags: string[]; facebookTitle: string; facebookCaption: string; keywords: string[]; pinnedComment?: string; curiosity?: string };
  page?: { url?: string; slug?: string; systemeId?: string; thankYouId?: string; paypal?: string; published?: boolean };
  /** Where the file stage put things; the three links are temporary (anyone with the link) for the schedule, taken back by the unshare follow-up. */
  records?: { drive?: string; videoUrl?: string; coverYoutubeUrl?: string; coverFacebookUrl?: string; sheetRow?: number; notion?: string };
  posts?: { facebook?: { video?: string; post?: string; at?: string }; youtube?: { id?: string; at?: string; unlisted?: boolean; playlist?: string; set?: boolean } };
  tasks: ShowcaseTask[];
  /** The 24 h and 7-day reads (perf, perf7): Studio's numbers and what to change next (DecodingYT audit, 7 Dec 2026). */
  perf?: Partial<Record<'perf' | 'perf7', PerfRead>>;
  /** The posting time the owner approved ("2026-12-08T19:00", IST). */
  slot?: string | null;
  /** The owner's decisions at each gate and the notes they sent back: the next job's inputs. */
  decisions: Partial<Record<StageId, { at: number; words: string; pick?: string }>>;
  notes: Partial<Record<StageId, string[]>>;
  /** What the owner allows this episode to spend (kie credits, ElevenLabs characters); jobs carry it and never go above it. */
  caps: { kieCredits: number; elevenChars: number };
  spend: { kieCredits: number; elevenChars: number };
  /** Each stage's files (inside the episode folder), its short report and its checks. */
  files: Partial<Record<StageId, string[]>>;
  reports: Partial<Record<StageId, string>>;
  checks: Partial<Record<StageId, Check[]>>;
  /** The PC job of each stage now (one at a time per episode). */
  jobs: Partial<Record<StageId, PcJob>>;
  /** Dry: PC jobs return a stand-in result, the writer isn't asked, nothing is voiced, posted or scheduled. For testing the flow. */
  dry?: boolean;
}
