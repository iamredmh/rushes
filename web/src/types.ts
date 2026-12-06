// The server's data types, re-exported for the dashboard. Type-only, so nothing from src/ is bundled.
export type { Batch, Cue, Format, InUse, Lane, LaneStage, Mark, Note, PenColor, Picks, Proxy, Rule, Script, Section, Shot, Stage, Take, Variant, Visual, VisualImage, VisualPage, VisualVersion, VisualsFile } from "../../src/core/schema.js";
export type { LoudnessResult } from "../../src/server/loudness.js";
export type { TabState } from "../../src/core/tabs.js";
export type { Asset, AssetKind } from "../../src/server/assets.js";
export type { ProxyEvent, ProxyJob } from "../../src/server/proxy.js";
export type { FoundCounts, FoundSummary } from "../../src/server/found.js";
export type { FoundKind } from "../../src/core/found.js";
export type { Measured, Pin, Reference, Study } from "../../src/core/references.js";
export type { LogLine, UndatedLine } from "../../src/core/logText.js";
export type { LogView } from "../../src/core/log.js";
export type { LogHead } from "../../src/server/logbook.js";
export type { BriefSectionView, BriefView } from "../../src/server/brief.js";
export type { StoryboardShotView, StoryboardView } from "../../src/server/storyboard.js";
export type { BuildState } from "../../src/core/plan.js";
export type { AgentId, AgentRules, AlwaysRule } from "../../src/core/schema.js";
export type { AgentInfo } from "../../src/server/agent/detect.js";
export type { ActivityLine, AgentPhase, AgentStatus, SendResult } from "../../src/server/agent/runner.js";
export type { AskChoice, PendingAsk } from "../../src/server/agent/broker.js";
export type { SendHandOver } from "../../src/server/app.js";

import type { BatchesFile, NotesFile, Picks, Project as StoredProject, Rule, Script, Version as StoredVersion, Video as StoredVideo, VisualsFile } from "../../src/core/schema.js";
import type { BrandFill } from "../../src/core/brand.js";
import type { Reference } from "../../src/core/references.js";
import type { TabState } from "../../src/core/tabs.js";
import type { ProxyJob } from "../../src/server/proxy.js";
import type { FoundKind } from "../../src/core/found.js";
import type { FoundSummary } from "../../src/server/found.js";
import type { LogHead } from "../../src/server/logbook.js";
import type { BriefView } from "../../src/server/brief.js";
import type { StoryboardView } from "../../src/server/storyboard.js";
import type { BuildState } from "../../src/core/plan.js";

/** A cut as GET /api/state sends it: the stored version plus §19.5's `proxyNeed`, why it may play
 *  badly (e.g. "It's a 4K ProRes file (2.3 GB), which browsers struggle with"), or null. Optional
 *  only so a test can build a version by hand; the server always sends it. */
export type Version = StoredVersion & { proxyNeed?: string | null };
export type Video = Omit<StoredVideo, "versions"> & { versions: Version[] };
export type Project = Omit<StoredProject, "videos"> & { videos: Video[] };

/** GET /api/state */
export interface State {
  /** The Rushes version the server is running. Absent from a server older than this field. */
  version?: string;
  project: Project;
  script: Script;
  notes: NotesFile;
  picks: Picks;
  batches: BatchesFile;
  tabs: TabState[];
  /** §19.5: whether the server has ffmpeg and ffprobe, and the proxy jobs running right now. */
  proxies: { ffmpeg: boolean; jobs: ProxyJob[]; /** §36.3: the encoder proxies are made with; null without ffmpeg. */ encoder?: string | null };
  /** §20.6: what the last scan of the folder left, and what has been brought in this session. */
  found: FoundSummary;
  /** §24 step 2: brief.md as the dashboard shows it (`exists: false` when there is none). */
  brief: BriefView;
  /** §38.3: on a film that is not the first, the project brief it builds on (scopeState sets it). */
  projectBrief?: BriefView | null;
  /** §38.5: the film on screen's script versions, oldest first (scopeState sets it). */
  scriptVersions?: { id: string; at: string }[];
  /** §31.3: where the film on screen keeps its brief and storyboard (scopeState sets it). */
  planPaths?: { brief: string; storyboard: string };
  /** §24.12: storyboard.md as the dashboard shows it (`exists: false` when there is none). */
  storyboard: StoryboardView;
  /** §24.12: whether the plan (brief, script, storyboard) is approved. */
  build: BuildState;
  /** §25.3: the stills and carousels the agent registered. */
  visuals: VisualsFile;
  /** §22.8: the Change Log's newest line and size, for the header button's dot (null if it couldn't be read). */
  log?: LogHead | null;
  /** §31.5: each film's own plan, tabs and Activity head, keyed by video id (lib.ts scopeState picks the film on screen). */
  films?: Record<string, FilmPlan>;
  /** §41: the project's house rules, offers included. Absent from a server older than house rules. */
  rules?: Rule[];
  /** §46: the brand pack and style the project uses. Absent from an older server; null when brand.json can't be read. */
  brand?: BrandState | null;
  /** §47: every reference in the project. Absent from an older server; null when references.json can't be read. */
  references?: Reference[] | null;
}

/** §46.3: the project's brand as the desk shows it. `rev` is the pack's, so the Brand page knows to fetch it again. */
export interface BrandState {
  pack: string | null;
  style: string | null;
  setBy: "user" | "agent" | null;
  setAt: string | null;
  /** Named, but this computer hasn't got the pack or style. */
  missing: boolean;
  label: string | null;
  rev: number | null;
  /** §46.4: pieces the agent offers to save to the pack, waiting on Keep or No thanks (absent from an older server). */
  offers?: BrandOfferView[];
  /** §46.6: the agent's proposal of colours, type and a first style for the project's pack, waiting on the user. */
  fill?: BrandFill | null;
}

/** One save offer as the desk shows it. */
export interface BrandOfferView {
  id: string;
  at: string;
  pack: string;
  style: string;
  kind: "rule" | "motion" | "lowerThird" | "endCard" | "sound" | "example";
  text: string | null;
  file: string | null;
  name: string | null;
  db: number | null;
  when: string | null;
  holdSec: number | null;
  why: string | null;
  /** "an end card to Lumen · Demo video". */
  label: string;
}

/** §31.5: what one film's desk shows of Plan and Review. */
export interface FilmPlan {
  script: Script;
  brief: BriefView;
  /** §38.3: the project brief (the root brief.md) for a film that is not the first; null for the first. */
  projectBrief?: BriefView | null;
  /** §38.5: the film's script versions, oldest first. */
  scriptVersions?: { id: string; at: string }[];
  storyboard: StoryboardView;
  build: BuildState;
  tabs: TabState[];
  log?: LogHead | null;
  /** §31.3: where the agent finds this film's brief and storyboard. */
  paths?: { brief: string; storyboard: string };
}

/** One file in GET /api/found (§20.6): a candidate, or a hidden one (the server's `abs` stays on the server). */
export interface FoundItem {
  /** Manifest path, relative to the project folder. */
  path: string;
  kind: FoundKind;
  folder: string;
  size: number;
  /** Milliseconds since the epoch. */
  modified: number;
  duration: number | null;
  score: number | null;
  reasons: string[];
  suggested: boolean;
}

/** A hidden file in GET /api/found: the same facts, none of the scoring. */
export type HiddenItem = Pick<FoundItem, "path" | "kind" | "folder" | "size" | "modified" | "duration">;

/** What POST /api/found/bring-in answers. */
export interface BringInResult {
  added: { path: string; kind: string }[];
  /** `code` names the refusal (see BringInCode on the server); the words are for the user. */
  failed: { path: string; reason: string; code: string }[];
}
