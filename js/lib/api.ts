// Typed client for the Tiles API (api/). Every call goes through `request`,
// which adds the identity header, sends and parses JSON, and turns any
// failure into an ApiError that is also passed to `onError` (the app shows
// it as a toast). Pure apart from `fetch`, which tests replace.

import { apiFieldErrors, type FieldError } from './forms.ts';
import { t, tKnown, type Params } from './i18n.ts';
import { sseParser, type SseEvent } from './sse.ts';
import type { ApiPreferences } from './preferences.ts';
import type { RoiReport, RoiRequest } from './roi.ts';
import type { Commit, DiffStats, Graph, HealthReport, Op } from './types.ts';

export interface Site {
  id: string;
  slug: string;
  name: string;
  org: string;
  timezone?: string; // IANA (Europe/Berlin): its times are shown in it (U6.02)
}

export interface ApiHealth {
  status: 'ok';
  version: string;
  env: string;
}

export type GraphView = 'head' | 'working';

export interface AuthConfig {
  enabled: boolean;
  issuer: string | null;
  client_id: string;
  // What to ask the provider for (an organisation's own may need its API's scope, T5.05).
  scope?: string;
  // The organisation whose own provider this is, or null for the deployment's.
  org?: string | null;
  // Outside production, requests without a token act as the development user.
  dev_identity: boolean;
}

// An organisation's own identity provider (T5.05), e.g. its Entra ID tenant.
export type OrgRole = 'viewer' | 'engineer' | 'admin';
export interface IdentityProviderIn {
  issuer: string;
  client_id: string;
  audience: string;
  scope: string;
  jwks_url: string | null;
  group_roles: Record<string, OrgRole>;
  enforced: boolean;
}
export interface IdentityProvider extends IdentityProviderIn {
  updated_at: string;
  // Confirmed: the admin who saved it signed in through it. Until then it takes no one else.
  verified: boolean;
}

// App Studio (T6.10): templates, and apps configured from them on a site.
export type AppParamKind = 'signal' | 'number' | 'integer' | 'choice' | 'choices';
export interface AppParam {
  name: string;
  label: string;
  kind: AppParamKind;
  default: unknown;
  minimum: number | null;
  maximum: number | null;
  choices: [string, string][]; // [value, label]
  optional: boolean;
  help: string;
}
export interface AppTemplate {
  id: string;
  version: number;
  title: string;
  summary: string;
  params: AppParam[];
}
export type AppConfig = Record<string, unknown>;
export interface StudioApp {
  number: number;
  name: string;
  template: string;
  template_version: number;
  template_title: string;
  config: AppConfig;
  signal_tag: string | null;
  created_by: string;
  created_at: string;
  updated_at: string;
}
export interface AppResult {
  app: StudioApp;
  status: 'ok' | 'alert' | 'no_data';
  headline: string;
  text: string;
  signal_id: string;
  tag: string;
  unit: string | null;
  start: string;
  end: string;
  gap_seconds: number;
  points: { at: string; value: number }[];
  levels: { label: string; value: number }[];
  spans: { from: string; to: string; label: string }[];
  facts: { label: string; value: number; format: 'number' | 'percent' }[];
}

// Document search (T4.08): a site's SOPs and manuals, and the passages that match a query.
export interface SiteDocument {
  number: number;
  title: string;
  filename: string;
  content_type: string;
  language: string;
  pages: number;
  size: number;
  sha256: string;
  uploaded_by: string;
  created_at: string;
}
// What site search finds (U4.01): groups of a kind, best first, each with its records.
export type SearchKind = 'signal' | 'node' | 'warning' | 'insight' | 'document' | 'app';
export interface SearchResult {
  kind: SearchKind;
  id: string; // the record's id or number, as its page links it
  title: string;
  detail: string;
  score: number;
  page: number | null; // a document: the page its words were found on
  snippet: string | null; // a document: the words found, between \u0002 and \u0003
}
export interface SiteSearch {
  query: string;
  groups: { kind: SearchKind; label: string; results: SearchResult[]; more: boolean }[];
}
export interface DocumentMatch {
  document: number;
  title: string;
  page: number;
  snippet: string; // by words: each match between \u0002 and \u0003; by meaning: the passage
  found_by: 'words' | 'meaning';
  rank: number;
}

// A token an identity provider's SCIM client provisions users with (never shown again).
export interface ScimToken {
  id: string;
  name: string;
  created_at: string;
  last_used_at: string | null;
  revoked_at: string | null;
}

export interface Membership {
  user_id: string;
  email: string;
  name: string;
  role: 'viewer' | 'engineer' | 'admin';
  site_role: 'viewer' | 'engineer' | 'admin';
  org_admin: boolean;
}

export type ReviewStatus = 'open' | 'approved' | 'rejected' | 'withdrawn';

// A change request (T2.12): staged ontology changes waiting for another engineer's review.
export interface ReviewSummary {
  number: number;
  message: string;
  author: string;
  author_id: string | null;
  reviewer: string | null; // the engineer asked to review it; null: anyone
  reviewer_id: string | null;
  status: ReviewStatus;
  stats: DiffStats;
  reverts: string | null; // the commit it reverts
  source: 'person' | 'copilot'; // who wrote the ops: its author, or the copilot for them (T4.09)
  created_at: string;
  decided_by: string | null;
  decided_at: string | null;
  commit_id: string | null; // the commit its approval made
  comments: number;
}

export interface ReviewComment {
  id: number;
  author: string;
  body: string;
  verdict: 'approved' | 'rejected' | 'withdrawn' | null; // the decision this entry records
  created_at: string;
}

export interface Review extends ReviewSummary {
  ops: Op[];
  thread: ReviewComment[];
  conflict: string | null; // why an open request no longer applies to the committed ontology
}

// A file turned into the ops that bring the committed ontology to it (T2.13).
export interface OntologyImport {
  counts: {
    add_nodes: number;
    remove_nodes: number;
    set_props: number;
    remove_props: number;
    add_edges: number;
    remove_edges: number;
  };
  total: number; // ops planned
  ops: Op[]; // the first 500
  duplicates: string[]; // relationships already there under another id: skipped
  staged: boolean;
  commit: string | null; // the latest commit it was planned against
}

export interface AuditEntry {
  id: number;
  at: string;
  actor_id: string | null;
  actor_name: string;
  action: string;
  entity_type: string;
  entity_id: string;
  before: unknown;
  after: unknown;
  request_id: string | null;
}

export interface NewSite {
  name: string;
  slug: string; // lower case, digits and dashes; new in the organisation
  timezone: string; // IANA, e.g. Europe/Berlin
}

// A tag of readings not mapped yet, and what the suggestions offer for it (#545).
export interface LeftTag {
  tag: string;
  last_at: string | null; // its latest reading
  stopped: boolean; // no reading for a week before the site's latest: renamed, or no longer sent
  suggestion: 'link' | 'create';
  node_label: string; // the node to link, or the one to create
}

// How far a site is set up (T6.06), worked out by the API from the site's data.
export interface Onboarding {
  steps: { key: 'site' | 'outline' | 'agent' | 'mapping' | 'dashboard'; done: boolean; detail: string }[];
  next: 'site' | 'outline' | 'agent' | 'mapping' | 'dashboard' | null; // null: set up
  machines: number;
  agents: number;
  agents_seen: number;
  tags: number; // tags of readings
  mapped: number;
  event_streams?: number; // tags that are event streams (downtime, scrap codes): not to map
  event_like?: number; // tags that read as event streams (mes.dc01.downtime) whose kind isn't set: not to map
  event_like_signals?: { id: string; tag: string }[]; // the first of them, each to set a kind for or mark as a sensor
  left?: LeftTag[]; // the first tags of readings not mapped yet, in tag order
  dashboard: { id: string; label: string } | null; // the machine to open first
}

export interface EdgeAgent {
  id: string;
  name: string;
  created_at: string;
  last_seen_at: string | null;
  status: 'online' | 'offline' | 'never seen';
  version: string | null;
  hostname: string | null;
  connectors: { name: string; kind: string; status: 'ok' | 'degraded' | 'down'; detail: string }[];
  // The agent's store-and-forward buffer; null when it hasn't reported one.
  buffer: {
    queued: number;
    oldest_at: string | null;
    sent: number;
    dropped: number;
    rejected: number;
    problem: string;
  } | null;
}

export type QualityBadge = 'good' | 'warn' | 'bad' | 'unknown';

// A signal's latest data-quality check (T2.09), over the hours up to its latest reading.
export interface QualityReport {
  badge: QualityBadge;
  checked_at: string;
  window_hours: number;
  first_at: string | null;
  last_at: string | null;
  readings: number;
  period_s: number | null;
  coverage: number | null;
  gaps: number;
  longest_gap_s: number | null;
  stuck_runs: number;
  longest_stuck_s: number | null;
  out_of_range: number;
  source_flagged: number;
  issues: {
    check: 'gaps' | 'stuck' | 'range' | 'source' | 'unit' | 'silent';
    severity: 'warn' | 'bad';
    message: string;
  }[];
}

// A signal in the catalogue (T2.08): a tag, what is known about it, and its latest reading.
export interface SignalInfo {
  id: string;
  tag: string;
  unit: string | null;
  source_unit?: string | null; // the last unit its source stated (T2.11)
  sample_rate_hz: number | null;
  source: string; // edge:<agent>, import:<file> or manual
  description: string;
  node_id: string | null;
  node_label: string | null; // null when unlinked, or when the ontology no longer has it as a Signal node
  range_min: number | null; // the values expected
  range_max: number | null;
  stuck_after_s: number | null; // how long one value may repeat (null: an hour)
  event_kind: 'downtime' | 'scrap' | 'other' | null; // an event stream (T3.10): each reading is an event
  asset: string | null; // the machine it belongs to, as the MES names it
  wear_limit: number | null; // the level at which the component it measures is worn out (T9.01)
  wear_direction: 'up' | 'down' | null; // which way wear moves it: set with a wear limit
  sensor?: boolean; // marked as a reading, though its name reads as an event stream (#545)
  created_at: string;
  last_at: string | null;
  last_value: number | string | boolean | null;
  quality: QualityReport | null; // null until checked
}

// The values a signal search's filters take (the Signals page's address carries them too, U3.05).
export const SIGNAL_SOURCES = ['edge', 'import', 'manual'] as const;
export const LINKED = ['yes', 'no'] as const;
export const QUALITY_FILTERS = ['good', 'warn', 'bad', 'unknown', 'unchecked'] as const;

export interface SignalQuery {
  q?: string;
  source?: '' | (typeof SIGNAL_SOURCES)[number];
  linked?: '' | (typeof LINKED)[number];
  quality?: '' | (typeof QUALITY_FILTERS)[number];
  limit?: number;
  offset?: number;
}

export type SignalChange = Partial<
  Pick<
    SignalInfo,
    | 'unit'
    | 'sample_rate_hz'
    | 'description'
    | 'node_id'
    | 'range_min'
    | 'range_max'
    | 'stuck_after_s'
    | 'event_kind'
    | 'asset'
    | 'wear_limit'
    | 'wear_direction'
  >
>;

// Remaining life (T9.01): each component's time to its wear limit, with Sen's interval.
export interface ComponentLife {
  machine: string;
  machine_label: string;
  node_id: string;
  component: string;
  signal_id: string;
  tag: string;
  unit: string | null;
  limit: number;
  direction: 'up' | 'down';
  verdict: 'wearing' | 'stable' | 'not_enough_data';
  level: number | null;
  slope_per_day: number | null;
  hours_to_limit: number | null; // 0: there already; null: not getting there at this pace
  hours_earliest: number | null;
  hours_latest: number | null; // null with an earliest: it may never get there
  end: string;
  window: { id: string; asset: string | null; starts_at: string; ends_at: string; reason: string } | null; // T9.03
  window_needed: boolean; // heading for its limit: null window means none in time
  window_safe: boolean | null; // it starts before the earliest the limit may come
}
export interface RemainingLife {
  place: string | null;
  components: ComponentLife[];
  more: boolean;
}

// Work orders out (T9.02): drafted from a warning or a component, approved, exported for the CMMS.
export type WorkOrderStatus = 'draft' | 'approved' | 'exported' | 'done' | 'cancelled';
export interface WorkOrder {
  number: number;
  source: 'warning' | 'remaining_life' | 'manual';
  warning_id: string | null;
  warning_tag: string | null;
  warning_started_at: string | null;
  signal_id: string | null;
  signal_tag: string | null;
  asset: string | null;
  title: string;
  description: string;
  priority: 'low' | 'medium' | 'high';
  due_at: string | null;
  status: WorkOrderStatus;
  drafted_by: string;
  drafted_at: string;
  approved_by: string | null;
  approved_at: string | null;
  exported_at: string | null;
  export_ref: string | null;
  outcome: 'done' | 'not_needed' | null;
  outcome_note: string;
  closed_at: string | null;
  mine: boolean; // drafted by me: someone else approves it (or an admin)
}
export interface WorkOrderIn {
  source: WorkOrder['source'];
  warning_id?: string | null;
  signal_id?: string | null;
  asset?: string | null;
  title: string;
  description?: string;
  priority?: WorkOrder['priority'];
  due_at?: string | null;
}

// Similar past warnings (T10.02): the earlier warnings most like one, and batch tables to correlate.
export interface SimilarWarning {
  id: string;
  detector: string;
  signal_tag: string;
  asset: string | null;
  started_at: string;
  ended_at: string | null;
  status: 'raised' | 'acknowledged' | 'resolved';
  outcome: WarningOutcome | null;
  resolution_note: string;
  resolved_at: string | null;
  score: number; // 0 to 1
  shared: ('signal' | 'detector' | 'asset' | 'side')[];
  severity: number;
  hours: number;
  followed: { kind: 'downtime' | 'scrap' | 'other'; code: string; at: string; hours_after: number } | null;
}
export interface SimilarWarnings {
  warning_id: string;
  asset: string | null;
  severity: number;
  hours: number;
  compared: number;
  similar: SimilarWarning[];
  outcomes: { true_alarm: number; false_alarm: number; unknown: number; open: number };
  followed: number;
  datasets: { id: string; name: string; why: 'name' | 'column' | 'value'; matched: string }[];
}

// A machine's timeline (T10.01): its warnings, events, planned stops, changes and readings over one range.
export interface MachineTimeline {
  machine: string;
  label: string;
  asset: string;
  start: string;
  end: string;
  signals: SignalSeries[];
  more_signals: boolean;
  warnings: {
    id: string;
    detector: string;
    tag: string;
    started_at: string;
    ended_at: string | null; // null: still out
    status: 'open' | 'acknowledged' | 'resolved';
    outcome: 'true_alarm' | 'false_alarm' | 'unknown' | null;
  }[];
  events: { at: string; kind: 'downtime' | 'scrap' | 'other'; code: string; tag: string; planned: boolean }[];
  planned: { id: string; asset: string | null; starts_at: string; ends_at: string; reason: string }[];
  changes: {
    at: string;
    kind: 'ontology' | 'signal' | 'detector';
    action: string;
    subject: string;
    author: string | null; // null: a viewer doesn't see who changed a signal or detector
  }[];
  more: boolean; // a kind had more than the API gives: its older ones are left out
  given_from: Partial<Record<'warnings' | 'events' | 'planned' | 'changes', string>>; // of each such kind, from when it is given
}

// A signal's readings over a range (T2.10): as they are (bucket_s null), or bucketed.
export interface SignalSeries {
  signal_id: string;
  tag: string;
  unit: string | null;
  start: string;
  end: string;
  bucket_s: number | null;
  points: {
    at: string; // the reading's time, or the bucket's start
    value: number | null; // null for text
    min: number | null;
    max: number | null;
    n: number;
    text: string | null;
  }[];
}

// The wear check (T3.13): has a signal's level moved from its baseline, how fast, and when does it
// reach a limit.
export interface WearCheckQuery {
  end?: string; // excluded; default: just after the latest reading
  recent_hours?: number;
  baseline_hours?: number;
  bucket_minutes?: number;
  direction?: 'up' | 'down' | 'either';
  threshold?: number; // a fraction of the baseline
  limit?: number | null;
  last?: number;
}

export interface WearCheckResult {
  signal_id: string;
  tag: string;
  unit: string | null;
  start: string;
  recent_from: string;
  end: string;
  verdict: 'wearing' | 'stable' | 'not_enough_data';
  baseline: number | null;
  last: number | null;
  change: number | null;
  slope_per_day: number | null;
  hours_to_limit: number | null;
  hours_to_limit_earliest?: number | null; // by Sen's 95% interval of the slope
  hours_to_limit_latest?: number | null; // null with an earliest: perhaps never
  baseline_buckets: number;
  recent_buckets: number;
  text: string;
  buckets: { at: string; value: number; n: number }[];
}

// An item of your inbox (U5.07): something waiting for you, with the page that shows it.
export interface InboxItem {
  key: string;
  kind: 'warning' | 'review' | 'insight' | 'import';
  title: string;
  detail: string;
  href: string;
  at: string;
  read: boolean;
}
export interface Inbox {
  items: InboxItem[];
  unread: number;
}

// A saved view (U5.06): a page's filters (its address's query) and its table's sort, hidden
// columns and density, kept under a name; shared ones show for everyone on the site.
export type ViewPage = 'warnings' | 'signals' | 'documents';
export interface SavedViewTable {
  sort: { key: string; dir: 'asc' | 'desc' } | null;
  hidden: string[];
  density: 'comfortable' | 'compact';
}
export interface SavedViewIn {
  page: ViewPage;
  name: string;
  query: Record<string, string>;
  table: SavedViewTable | null;
  shared: boolean;
}
export interface SavedView extends SavedViewIn {
  id: string;
  mine: boolean;
  owner: string;
  updated_at: string;
}

// A suggested ontology node for an unmapped tag (T2.11): link an existing node, or create one by
// staging `ops`.
export interface MappingSuggestion {
  signal_id: string;
  tag: string;
  kind: 'link' | 'create';
  score: number;
  node_id: string;
  node_label: string;
  reasons: string[];
  ops: Op[];
}

// One bulk import from a file: readings (T2.07) or past maintenance jobs (T13.06).
export interface ImportRun {
  id: string;
  name: string;
  kind: 'readings' | 'maintenance';
  created_by: string | null;
  created_at: string;
  received: number;
  stored: number; // new; the rest were already there
  updated: number; // maintenance: there already, and changed
  finished_at: string | null;
}

// A past job as the plant's maintenance system exported it (T13.06). A field left out keeps what Tiles has.
export interface MaintenanceJobIn {
  work_order: string; // the maintenance system's own number
  type: string;
  asset: string;
  reported_at: string;
  started_at?: string | null;
  finished_at?: string | null;
  component?: string | null;
  code?: string | null;
  labour_hours?: number | null;
  parts?: string | null;
  parts_cost?: number | null;
  description?: string | null;
}

// A past job as the history gives it: what isn't known is null, and so is the machine of an asset the
// plant model doesn't have.
export interface MaintenanceJob extends Required<MaintenanceJobIn> {
  machine: string | null;
  machine_label: string | null;
  currency: string | null; // of parts_cost
}

export interface MaintenanceQuery {
  q?: string;
  asset?: string;
  type?: string;
  component?: string;
  code?: string;
  from?: string; // reported at or after, and before `to`
  to?: string;
  limit?: number;
  offset?: number;
}

export interface MaintenanceChoices {
  assets: { asset: string; machine: string | null; machine_label: string | null }[];
  types: string[];
  components: string[];
  codes: string[];
}

// Warnings a detector raised, and people's work on them (T3.07).
export type WarningStatus = 'raised' | 'acknowledged' | 'resolved';
export type WarningOutcome = 'true_alarm' | 'false_alarm' | 'unknown';

export interface WarningInfo {
  id: string;
  detector_id: string;
  detector: string;
  signal_id: string;
  signal_tag: string;
  signal_source?: string; // as the catalogue has them (#687; an older API gives neither)
  signal_description?: string;
  asset: string | null; // the machine it is on, as the MES names it: its detector's asset, else its signal's
  started_at: string;
  last_at: string;
  ended_at: string | null; // when the signal came back; null while it is still out
  side: 'above' | 'below';
  peak: number;
  baseline: number;
  threshold: number;
  readings: number;
  status: WarningStatus;
  acknowledged_at: string | null;
  acknowledged_by: string | null;
  assignee_id: string | null;
  assignee: string | null;
  resolved_at: string | null;
  resolved_by: string | null;
  outcome: WarningOutcome | null;
  resolution_note: string;
}

export interface WarningActivity {
  at: string;
  action: 'raised' | 'acknowledged' | 'assigned' | 'unassigned' | 'resolved' | 'reopened' | 'commented';
  actor: string | null;
  assignee: string | null;
  outcome: WarningOutcome | null;
  note: string;
}

export interface WarningDetail extends WarningInfo {
  detector_config: Record<string, unknown>;
  activity: WarningActivity[];
}

export interface WarningQuery {
  state?: 'open' | 'ended' | 'all'; // the signal still out, or back
  status?: WarningStatus | 'unresolved' | 'all';
  assignee?: string; // me, none, or a user's id
  outcome?: WarningOutcome;
  signal_id?: string;
  limit?: number;
  offset?: number;
}

export interface CopilotStatus {
  configured: boolean;
  enabled: boolean;
}

// Notifications (T3.09): your email preferences, the site's Teams channel, and what was sent.
export interface NotificationPrefs {
  on_raised: boolean; // every new warning on the site
  on_assigned: boolean; // a warning someone assigns you
  email: string;
}

export interface TeamsChannel {
  configured: boolean;
  host: string | null; // the webhook's host; the URL itself is never sent back
  on_raised: boolean;
}

export interface Delivery {
  id: number;
  kind: 'warning_raised' | 'warning_assigned';
  channel: 'email' | 'teams';
  recipient: string;
  signal_tag: string;
  warning_id: string;
  created_at: string;
  sent_at: string | null;
  failed_at: string | null; // given up
  attempts: number;
  last_error: string | null;
}

// How the warnings did (T3.10): real warnings against the MES's events, per detector and in total.
export interface Distribution {
  count: number;
  min: number;
  p10: number;
  median: number;
  p90: number;
  max: number;
}

export interface Scores {
  warnings: number;
  true_warnings: number; // an event followed within the horizon
  false_warnings: number;
  pending_warnings: number; // the horizon runs past now
  events: number;
  caught: number;
  recall: number | null;
  precision: number | null;
  false_per_day: number | null;
  warning_seconds: Distribution | null;
  confirmed: { true_alarm: number; false_alarm: number; unknown: number; unresolved: number };
}

export interface DetectorScores extends Scores {
  id: string;
  name: string;
  signal_tag: string;
  asset: string | null;
  matched: boolean; // false: no asset, so its warnings can't be matched to events
}

export interface PerformanceReport {
  start: string;
  end: string;
  horizon_seconds: number;
  totals: Scores;
  detectors: DetectorScores[];
  unwatched: { asset: string; events: number }[]; // events of assets no detector watches
  events: {
    at: string;
    asset: string;
    kind: 'downtime' | 'scrap' | 'other';
    signal_tag: string;
    code: string;
    warned_at: string | null;
    warning_seconds: number | null;
    detector: string | null;
    cause_seconds: number | null; // from the stop to its warning resolved as a true alarm (T10.04)
  }[];
  time_to_cause: { month: string; stops: number; median_seconds: number }[]; // YYYY-MM, oldest first
}

// Planned stops (T7.03): entered per asset (null: the whole site), and the MES's planned codes.
export interface PlannedStop {
  id: string;
  asset: string | null;
  starts_at: string;
  ends_at: string;
  reason: string;
  created_by: string | null;
  created_at: string;
}
export interface PlannedStops {
  stops: PlannedStop[];
  more: boolean; // more than these 500: the oldest aren't listed
  codes: string[];
}

// A detector, for what the floor reads of it: whose machine it watches (`on_asset`: its asset, else its signal's).
export interface DetectorInfo {
  id: string;
  name: string;
  signal_tag: string;
  on_asset: string | null;
  enabled: boolean;
}

// Line coverage (T7.01): per machine, what Tiles watches and what is missing, in the order to do it.
export type CoverageGap = 'signal_nodes' | 'linked_tags' | 'detector' | 'event_stream';
export interface MachineCoverage {
  id: string;
  label: string;
  asset: string; // the name its events are matched by
  signal_nodes: number;
  signals: number; // of the signal nodes, linked to a catalogue tag
  detectors: number;
  models: number;
  event_streams: { tag: string; kind: 'downtime' | 'scrap' | 'other' }[];
  missing: CoverageGap[];
}
export interface Coverage {
  place: string | null;
  machines: MachineCoverage[];
  totals: { machines: number; covered: number; with_signals: number; with_detectors: number; with_events: number };
}

// Detector templates (T7.02): a machine type's detector, applied to every machine of the kind.
export interface TemplateGrid {
  window: number[];
  k: number[];
  persist: number[];
  direction: ('above' | 'below' | 'both')[];
  cooldown: number[];
  flat_spread: number[];
}
// The registry's models (T3.01), as GET /sites/{id}/models lists them.
export interface ModelPort {
  name: string;
  unit: string;
  description: string;
  per: 'sample' | 'window';
}
export interface ModelParam {
  name: string;
  unit: string;
  default: number;
  min: number | null;
  max: number | null;
  description: string;
}
export interface ModelInfo {
  key: string;
  version: string;
  name: string;
  kind: 'virtual-sensor' | 'design';
  domain: string;
  source: string;
  description: string;
  inputs: ModelPort[];
  outputs: ModelPort[];
  params: ModelParam[];
}
// Setpoint recommendations (T11.02) and their limits (T11.04).
export interface RecommendationLimit {
  model: string;
  param: string;
  unit: string;
  min: number;
  max: number;
  set_by: string;
  set_at: string;
}
export type RecommendationStatus = 'proposed' | 'approved' | 'rejected' | 'applied';
export interface RecommendIn {
  model: string;
  objective: string;
  settable: string[];
  state?: Record<string, number>;
  signals?: Record<string, string>; // {param: signal id}: the live state
  at?: string;
  steps?: number;
  asset?: string;
  outcome_signal?: string; // what measures the outcome (T11.03)
  outcome_days?: number;
}
export interface RecommendationOutcome {
  number: number;
  status: RecommendationStatus;
  applied_at: string | null;
  days: number;
  state: 'not_applied' | 'collecting' | 'complete';
  objective: string;
  expected_now: number | null;
  expected_proposed: number | null;
  expected_change: number | null; // relative: (proposed - now) / now
  signal_tag: string | null;
  before: { mean: number | null; readings: number } | null;
  after: { mean: number | null; readings: number } | null;
  measured_change: number | null;
  asset: string | null;
  events_before: { scrap: number; downtime: number; days: number } | null;
  events_after: { scrap: number; downtime: number; days: number } | null;
}
export interface Recommendation {
  number: number;
  model: string;
  version: string;
  objective: string;
  asset: string | null;
  state: Record<string, number>;
  sources: Record<string, { signal_id: string; tag: string; at: string; readings: number }>;
  proposal: Record<string, number>;
  limits: Record<string, { min: number; max: number }>;
  expected: { now: Record<string, number | null>; proposed: Record<string, number | null> };
  status: RecommendationStatus;
  proposed_by: string;
  proposed_at: string;
  decided_by: string | null;
  decided_at: string | null;
  decision_note: string;
  applied_by: string | null;
  applied_at: string | null;
  applied_note: string;
  outcome_signal_id: string | null;
  outcome_signal_tag: string | null;
  outcome_days: number;
  mine: boolean;
}
export interface DetectorTemplateIn {
  name: string;
  machine_kind: string;
  measure: string;
  unit?: string | null; // the watched signal's unit; none: any (T13.02)
  grid: Partial<TemplateGrid>;
  horizon_seconds: number;
  codes: string[];
}
export interface DetectorTemplate extends DetectorTemplateIn {
  id: string;
  grid: TemplateGrid;
  lateness_seconds: number;
  created_by: string | null;
  created_at: string;
}
export type AppliedResult = 'created' | 'exists' | 'no_signal' | 'no_tag' | 'no_history';
export interface AppliedMachine {
  machine: string;
  label: string;
  asset: string;
  result: AppliedResult;
  signal_tag: string | null;
  detector_id: string | null;
  detector: string | null;
  config: Record<string, unknown> | null;
  readings: number | null;
  events: number | null;
  recall: number | null;
  precision: number | null;
  false_per_day: number | null;
}
export interface TemplateApplied {
  template: string;
  place: string | null;
  machines: AppliedMachine[];
}
export interface DetectorBacktest {
  detector_id: string;
  template: string | null;
  config: Record<string, unknown>;
  readings: number;
  events: number;
  recall: number | null;
  precision: number | null;
  false_per_day: number | null;
  report: string;
  created_by: string | null;
  created_at: string;
}

// Batch tables and the correlation finder (T3.11).
export interface DatasetColumn {
  name: string;
  kind: 'number' | 'text' | 'bool';
}
export type DatasetValue = number | string | boolean | null;

export interface Dataset {
  id: string;
  name: string;
  description: string;
  columns: DatasetColumn[];
  row_count: number;
  created_by: string | null;
  created_at: string;
}

export interface CorrelationFinding {
  segment: string;
  variable: string;
  ng_mean: number | null;
  ok_mean: number | null;
  ng_count: number;
  ok_count: number;
  effect: number; // Cohen's d, failed minus good
  ci_low: number | null; // its 95% confidence interval
  ci_high: number | null;
  clear: boolean; // the interval leaves out 0
  r: number;
}

// A batch table with its first rows and the columns worth splitting by (few values; review H-11).
export type DatasetDetail = Dataset & { preview: Record<string, DatasetValue>[]; splits: string[] };

export interface CorrelationResult {
  rows: number;
  ng: number;
  ok: number;
  findings: CorrelationFinding[];
  explanations: { segment: string; variable: string; text: string }[];
  // A pooled run with no explanation: the splits that show some (review H-11). Not in older evidence.
  hints?: { split: string; explanations: { segment: string; variable: string; text: string }[] }[];
}

// The copilot (T4.01–T4.04): a user's conversations, their stored messages (Messages API content
// blocks) and an answer's grounding report.
export interface CopilotConversation {
  id: string;
  title: string;
  created_at: string;
  updated_at: string;
  messages: number;
  input_tokens: number;
  output_tokens: number;
}

export interface CopilotGrounding {
  grounded: boolean;
  declined: boolean;
  cited: number[];
  unknown_citations: number[];
  unsupported_numbers: string[];
  unsupported_names: string[];
  uncited: boolean;
}

export interface CopilotMessage {
  seq: number;
  role: 'user' | 'assistant';
  content: Record<string, unknown>[];
  meta: { grounding?: CopilotGrounding; withdrawn?: string[] }; // why drafts were withdrawn
  created_at: string;
  feedback?: { rating: 'up' | 'down'; comment: string } | null;
}

// The copilot's usage on a site (T4.07): per UTC day (latest first) and per user, with the limits
// and how much of today's organisation budget is used. Tokens are billed tokens (weighted by price,
// in input tokens) unless named otherwise; times are milliseconds from the question.
export interface CopilotUsageDay {
  day: string;
  questions: number;
  answered: number;
  failed: number;
  over_budget: number;
  ungrounded: number; // answered, but the grounding check found what no result supports
  model_calls: number;
  input_tokens: number;
  output_tokens: number;
  cache_write_tokens: number;
  cache_read_tokens: number;
  billed_tokens: number;
  first_text_p50_ms: number | null;
  first_text_p95_ms: number | null;
  total_p50_ms: number | null;
  total_p95_ms: number | null;
}

export interface CopilotUsage {
  days: CopilotUsageDay[];
  users: { user: string; email: string; questions: number; billed_tokens: number }[];
  today: { org_billed_tokens: number; site_billed_tokens: number };
  limits: {
    question_tokens: number;
    org_daily_tokens: number;
    org_questions_per_minute: number;
    user_questions_per_minute: number;
    max_tokens_per_call: number;
    max_rounds: number;
  };
}

// A stored design run (T4.11): a design model version, its parameters and the output the API
// computed, its parent and the run it restored (by number on the site), and what changed from its parent.
export interface RunChange {
  key: string; // a parameter, or 'version'
  before: number | string | null;
  after: number | string | null;
}

export interface DesignRun {
  number: number;
  model: string; // the registry's key, e.g. 'cell-swelling'
  version: string; // e.g. '2.0.0'
  model_name: string;
  params: Record<string, number>;
  output: Record<string, number | null>;
  units: Record<string, string>;
  parent: number | null;
  restored_from: number | null;
  project: string | null; // its design project (T4.14)
  note: string;
  author: { name: string; email: string };
  created_at: string;
  changes: RunChange[];
  lineage?: number[]; // one run's: its parent, that run's parent, … back to the first
  lineage_complete?: boolean; // false when the lineage was cut (it is long)
}

// A parameter sweep run in the background on the API (T4.12): its progress (`done` of `total`
// points) and, once done, its grid (rows by y, nulls where the model couldn't run).
export interface SweepAxis {
  param: string;
  from: number;
  to: number;
  steps: number;
}

export interface SweepResult {
  output: string;
  unit: string;
  x: { param: string; values: number[] };
  y: { param: string; values: number[] } | null;
  grid: (number | null)[][];
  min: number | null;
  max: number | null;
}

export interface ApiSweep {
  id: string;
  model: string;
  version: string;
  params: Record<string, number>;
  x: SweepAxis;
  y: SweepAxis | null;
  project: string | null;
  status: 'queued' | 'running' | 'done' | 'cancelled' | 'failed';
  total: number;
  done: number;
  error: string | null;
  cancel_requested: boolean;
  created_by: string;
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
  cached: boolean;
  result: SweepResult | null;
}

// A site's shared design project (T4.14): runs belong to one.
export interface DesignProject {
  id: string;
  name: string;
  description: string;
  created_by: string;
  created_at: string;
  runs: number;
  last_run_at: string | null;
}

export interface RunComparison {
  a: DesignRun;
  b: DesignRun;
  changes: RunChange[];
  outputs: {
    name: string;
    unit: string;
    a: number | null;
    b: number | null;
    delta: number | null;
    percent: number | null;
  }[];
}

// A saved insight (T3.12): a finding with what produced it and the evidence it gave when saved.
export type InsightStatus = 'proposed' | 'accepted' | 'rejected';

export type InsightSource =
  | {
      kind: 'correlation';
      dataset_id: string;
      outcome: string;
      ng_values?: DatasetValue[] | null;
      variables?: string[] | null;
      split?: string | null;
      min_effect?: number;
    }
  | { kind: 'series'; signals: string[]; start: string; end: string; points?: number };

export interface InsightSummary {
  number: number;
  title: string;
  summary: string;
  actions: string[];
  kind: InsightSource['kind'];
  status: InsightStatus;
  author: string;
  author_id: string | null;
  created_at: string;
  updated_at: string;
  reviewer: string | null;
  reviewed_at: string | null;
  review_note: string;
}

export interface InsightEvidence {
  dataset?: { id: string; name: string; row_count: number }; // correlation
  result?: CorrelationResult; // its largest findings
  findings_total?: number;
  series?: SignalSeries[]; // series
}

export interface Insight extends InsightSummary {
  query: InsightSource;
  evidence: InsightEvidence;
}

export interface InsightDraft {
  title: string;
  summary: string;
  actions: string[];
}

export interface Me {
  email: string;
  name: string;
  org: string | null;
  via: 'oidc' | 'dev';
}

export interface UxSummary {
  enabled: boolean;
  days: number;
  sessions: number;
  counts: { kind: 'page' | 'task' | 'palette' | 'help' | 'error'; name: string; events: number; sessions: number }[];
}

// In-app feedback (U4.09): what is sent, and what admins list.
export type Mood = 'unhappy' | 'neutral' | 'happy';

export interface FeedbackIn {
  mood: Mood;
  text: string;
  page: string; // the page's id, never its address
  version: string;
  browser: string;
  named: boolean; // keep who sent it; anonymous otherwise
  screenshot: string | null; // a PNG or JPEG data URL
}

export interface FeedbackRow {
  id: number;
  created_at: string;
  mood: Mood;
  text: string;
  page: string;
  version: string;
  browser: string;
  user: string | null;
  screenshot: boolean;
}

export class ApiError extends Error {
  readonly status: number;
  readonly requestId: string | null;
  readonly fields: FieldError[]; // the fields the API refused (U2.07), shown on the form sent
  // What went wrong, whatever the language (U6.01): the API's code (errors.py), or the client's own
  // (OFFLINE_WRITE, STREAM_CUT, UNREACHABLE, NOT_JSON); null when the API gave none.
  readonly code: string | null;
  readonly params: Params; // what the answer says it with
  constructor(
    message: string,
    status: number,
    requestId: string | null = null,
    fields: FieldError[] = [],
    code: string | null = null,
    params: Params = {},
  ) {
    super(message);
    this.name = 'ApiError';
    this.params = params;
    this.status = status;
    this.requestId = requestId;
    this.fields = fields;
    this.code = code;
  }
}

// Whether a record asked for isn't there (its id unknown here, or no id at all), as opposed to the API
// failing: that one is kept, to be asked for again.
export const isGone = (e: unknown): boolean => e instanceof ApiError && (e.status === 404 || e.status === 422);

export interface ApiOptions {
  baseUrl: string;
  // Until single sign-on (T1.16) the API identifies users by this header.
  userEmail?: string;
  // Bearer token, fixed or fetched per request (refreshed when near expiry).
  token?: string;
  getToken?: () => Promise<string | null>;
  onError?: (error: ApiError) => void;
  // A request answered, with its status: below 500, the API is reachable again (a 502 or 503 is
  // often a proxy in front of an API that is down).
  onAnswer?: (status: number) => void;
  // Offline (U2.06): a change isn't sent, and says why, rather than fail on the way.
  isOffline?: () => boolean;
  fetch?: typeof fetch;
}

const BEARER = 'Bearer '; // i18n-ok: the Authorization scheme
// The client's own failures, by code.
export const OFFLINE_WRITE = 'client.offline';
// A stream that began and then stopped: the API did answer, so this isn't "unreachable".
export const STREAM_CUT = 'client.stream_cut';
export const UNREACHABLE = 'client.unreachable';
export const NOT_JSON = 'client.not_json';
// A batch table's name already used on the site (409): the page offers a free one.
export const NAME_TAKEN = 'dataset.name_taken';
const offline = () => new ApiError(t('apiClient.offline'), 0, null, [], OFFLINE_WRITE);
// The "can't reach" words said, in whatever language, with the address each names: pages keep an
// error's words, and apiUnreachable() knows these by them (U6.01), without reading the words.
const saidUnreachable = new Map<string, string>();
export const unreachableAddress = (message: string): string | null => saidUnreachable.get(message) ?? null;
const unreachable = (base: string) => {
  const message = t('apiClient.unreachable', { base });
  saidUnreachable.set(message, base);
  return new ApiError(message, 0, null, [], UNREACHABLE);
};

type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

// FastAPI errors are {"detail": "...", "code", "params"}, with "field" when about one field (U2.07),
// or, for validation, {"detail": [{loc, msg, type, ctx}, ...]}. Each carries a code (U6.01, the API's errors.py) that the catalogue may have
// words for, in this language, as `api.<code>` (a field's as `api.field.<type>`); the English the
// API sent is the fallback.
interface ErrorBody {
  detail?: unknown;
  code?: unknown;
  params?: unknown;
  field?: unknown;
}
const paramsOf = (raw: unknown): Params =>
  Object.fromEntries(
    Object.entries(raw && typeof raw === 'object' ? raw : {}).filter(
      (e): e is [string, string | number] => typeof e[1] === 'string' || typeof e[1] === 'number',
    ),
  );
const translated = (d: unknown): unknown => {
  const item = d as { type?: unknown; ctx?: unknown; msg?: unknown } | null;
  if (!item || typeof item.type !== 'string') return d;
  const said = tKnown(`api.field.${item.type}`, paramsOf(item.ctx));
  return said === null ? d : { ...item, msg: said };
};
const detailOf = (body: unknown): unknown => {
  const detail = (body as ErrorBody | null)?.detail;
  return Array.isArray(detail) ? detail.map(translated) : detail;
};
export const errorCode = (body: unknown): string | null => {
  const code = (body as ErrorBody | null)?.code;
  return typeof code === 'string' ? code : null;
};

// An error's words: the catalogue's for its code, else the English it came with (null without).
// Also what a stream's `error` event says (the copilot's).
export function saidError(body: unknown): string | null {
  const code = errorCode(body);
  const said = code ? tKnown(`api.${code}`, paramsOf((body as ErrorBody).params)) : null;
  if (said !== null) return said;
  const detail = (body as ErrorBody | null)?.detail;
  return typeof detail === 'string' && detail ? detail : null;
}

export function errorMessage(body: unknown, status: number): string {
  const said = saidError(body);
  if (said !== null) return said;
  const detail = detailOf(body);
  if (Array.isArray(detail) && detail.length) {
    return detail
      .map((d: { loc?: unknown[]; msg?: string }) => {
        const where = (d.loc ?? []).filter((p) => p !== 'body').join('.');
        return where ? `${where}: ${d.msg ?? t('apiClient.invalid')}` : (d.msg ?? t('apiClient.invalid'));
      })
      .join('; ');
  }
  return t('apiClient.answered', { status });
}

// A request the API refused, as an ApiError with the fields it names: one of the API's own checks its
// `field`, a validation error each `loc`.
async function refusal(res: Response): Promise<ApiError> {
  const body: unknown = await res.json().catch(() => null); // null: no details
  const message = errorMessage(body, res.status);
  const field = (body as ErrorBody | null)?.field;
  return new ApiError(
    message,
    res.status,
    res.headers.get('x-request-id'),
    typeof field === 'string' ? [{ name: field, message }] : apiFieldErrors(detailOf(body)),
    errorCode(body),
    paramsOf((body as ErrorBody | null)?.params),
  );
}

export const isHttpUrl = (url: string): boolean => /^https?:\/\/[^\s/]+/i.test(url);

// A /health answer really from the Tiles API (another service may answer too).
export function isTilesHealth(body: unknown): body is ApiHealth {
  const h = body as Partial<ApiHealth> | null;
  return h?.status === 'ok' && typeof h.version === 'string' && typeof h.env === 'string';
}

export function normalizeBaseUrl(url: string): string {
  return url.trim().replace(/\/+$/, '');
}

// Told as a change is sent and again as it is answered (never of what is sent in the background): what was read
// before either may not have it. For what is read ahead of a visit (floor-data.ts, #654).
const onWrites: (() => void)[] = [];
export const onWrite = (told: () => void): void => void onWrites.push(told);
const wrote = (): void => onWrites.forEach((told) => told());

export function createApiClient(options: ApiOptions) {
  const base = normalizeBaseUrl(options.baseUrl);
  const doFetch = options.fetch ?? ((...args: Parameters<typeof fetch>) => fetch(...args));

  // `anonymous` requests carry no credentials (e.g. the public /auth/config).
  // `text` answers with the body as it is (a file to download), not parsed as JSON.
  async function headersFor(body: unknown, anonymous: boolean, accept = 'application/json', type?: string) {
    const headers: Record<string, string> = { Accept: accept };
    if (type) headers['Content-Type'] = type;
    else if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (!anonymous && options.userEmail) headers['X-Tiles-User'] = options.userEmail;
    const token = anonymous ? null : (options.token ?? (await options.getToken?.()));
    if (token) headers.Authorization = BEARER + token;
    return headers;
  }

  async function request<T>(
    method: Method,
    path: string,
    body?: unknown,
    {
      anonymous = false,
      text = false,
      blob = false,
      quiet = false,
      gone = false,
      silent = false,
      file,
    }: {
      anonymous?: boolean;
      text?: boolean;
      blob?: boolean;
      quiet?: boolean; // the caller shows the error
      gone?: boolean; // the page says itself that there is no such record
      // Nothing said at all, success or failure (no toast, no offline banner): UX analytics (U1.09).
      silent?: boolean;
      file?: { body: Blob; type: string };
    } = {},
  ): Promise<T> {
    const failed = silent ? raise : fail;
    if (method !== 'GET' && options.isOffline?.()) return failed(offline());
    // `file`: sent as it is, with its own type (a document upload), instead of JSON.
    const headers = await headersFor(body, anonymous, 'application/json', file?.type);
    const writes = method !== 'GET' && !silent;
    if (writes) wrote();
    let res: Response;
    try {
      res = await doFetch(base + path, {
        method,
        headers,
        body: file ? file.body : body === undefined ? undefined : JSON.stringify(body),
      });
    } catch {
      return failed(unreachable(base));
    } finally {
      if (writes) wrote();
    }
    if (!silent) options.onAnswer?.(res.status);
    // With `quiet`, the caller shows it (e.g. a 403 that only means "not for you").
    if (!res.ok) return (silent || quiet || (gone && res.status === 404) ? raise : fail)(await refusal(res));
    if (res.status === 204) return undefined as T;
    if (text) return (await res.text()) as T;
    if (blob) return (await res.blob()) as T;
    try {
      return (await res.json()) as T;
    } catch {
      return failed(new ApiError(t('apiClient.notJson'), res.status, res.headers.get('x-request-id'), [], NOT_JSON));
    }
  }

  function raise(error: ApiError): never {
    throw error;
  }

  function fail(error: ApiError): never {
    options.onError?.(error);
    throw error;
  }

  // A POST whose answer streams back as server-sent events (the copilot's, T4.04): each event
  // reaches `onEvent` as it arrives; resolves when the stream ends.
  async function streamEvents(path: string, body: unknown, onEvent: (e: SseEvent) => void): Promise<void> {
    if (options.isOffline?.()) return fail(offline());
    const headers = await headersFor(body, false, 'text/event-stream');
    let res: Response;
    try {
      res = await doFetch(base + path, { method: 'POST', headers, body: JSON.stringify(body) });
    } catch {
      return fail(unreachable(base));
    }
    options.onAnswer?.(res.status);
    if (!res.ok || !res.body) return fail(await refusal(res));
    const parser = sseParser(onEvent);
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    for (;;) {
      let chunk: ReadableStreamReadResult<Uint8Array>;
      try {
        chunk = await reader.read();
      } catch {
        return fail(new ApiError(t('apiClient.streamCut'), 0, null, [], STREAM_CUT));
      }
      if (chunk.done) break;
      parser.feed(decoder.decode(chunk.value, { stream: true }));
    }
    parser.feed(decoder.decode());
    parser.end();
  }

  const site = (id: string) => `/sites/${encodeURIComponent(id)}/ontology`;
  const warning = (siteId: string, id = '') =>
    `/sites/${encodeURIComponent(siteId)}/warnings${id ? `/${encodeURIComponent(id)}` : ''}`;
  // A query string from the set fields, or nothing.
  const query = (fields: object): string => {
    const params = new URLSearchParams();
    for (const [k, v] of Object.entries(fields)) if (v !== undefined && v !== '') params.set(k, String(v));
    const qs = params.toString();
    return qs ? `?${qs}` : '';
  };

  return {
    baseUrl: base,
    request,
    health: () => request<ApiHealth>('GET', '/health'),
    // With `org`, that organisation's own sign-in (404 when it has none: the caller says so).
    authConfig: (org?: string) =>
      request<AuthConfig>('GET', org ? `/auth/config?org=${encodeURIComponent(org)}` : '/auth/config', undefined, {
        anonymous: true,
        quiet: !!org,
      }),
    me: () => request<Me>('GET', '/me'),
    sites: () => request<Site[]>('GET', '/sites'),
    // Setting up a site (T6.06): organisation admins create one; its progress, step by step.
    createSite: (site: NewSite) => request<Site>('POST', '/sites', site),
    onboarding: (siteId: string) => request<Onboarding>('GET', `/sites/${encodeURIComponent(siteId)}/onboarding`),
    // Document search (T4.08).
    documents: {
      list: (siteId: string) => request<SiteDocument[]>('GET', `/sites/${encodeURIComponent(siteId)}/documents`),
      upload: (siteId: string, file: Blob, type: string, meta: { title: string; filename: string; language: string }) =>
        request<SiteDocument>(
          'POST',
          `/sites/${encodeURIComponent(siteId)}/documents?${new URLSearchParams(meta)}`,
          undefined,
          { file: { body: file, type } },
        ),
      search: (siteId: string, q: string, limit = 20) =>
        request<{ query: string; matches: DocumentMatch[] }>(
          'GET',
          `/sites/${encodeURIComponent(siteId)}/documents/search?${new URLSearchParams({ q, limit: String(limit) })}`,
        ),
      file: (siteId: string, n: number) =>
        request<Blob>('GET', `/sites/${encodeURIComponent(siteId)}/documents/${n}/file`, undefined, { blob: true }),
      archive: (siteId: string, n: number) =>
        request<void>('DELETE', `/sites/${encodeURIComponent(siteId)}/documents/${n}`),
      restore: (siteId: string, n: number) =>
        request<SiteDocument>('POST', `/sites/${encodeURIComponent(siteId)}/documents/${n}/restore`),
    },
    // App Studio (T6.10): templates, and the site's apps made from them.
    appTemplates: () => request<AppTemplate[]>('GET', '/app-templates'),
    apps: {
      list: (siteId: string) => request<StudioApp[]>('GET', `/sites/${encodeURIComponent(siteId)}/apps`),
      create: (siteId: string, app: { name: string; template: string; config: AppConfig }) =>
        request<StudioApp>('POST', `/sites/${encodeURIComponent(siteId)}/apps`, app),
      update: (siteId: string, n: number, app: { name: string; config: AppConfig }) =>
        request<StudioApp>('PUT', `/sites/${encodeURIComponent(siteId)}/apps/${n}`, app),
      archive: (siteId: string, n: number) => request<void>('DELETE', `/sites/${encodeURIComponent(siteId)}/apps/${n}`),
      restore: (siteId: string, n: number) =>
        request<StudioApp>('POST', `/sites/${encodeURIComponent(siteId)}/apps/${n}/restore`),
      result: (siteId: string, n: number) =>
        request<AppResult>('GET', `/sites/${encodeURIComponent(siteId)}/apps/${n}/result`),
    },
    // Your organisation's own sign-in and SCIM provisioning (T5.05; organisation admins).
    org: {
      // Your organisation, and whether you manage it.
      me: () => request<{ slug: string | null; name: string | null; admin: boolean }>('GET', '/org'),
      identityProvider: () => request<IdentityProvider | null>('GET', '/org/identity-provider'),
      setIdentityProvider: (p: IdentityProviderIn) => request<IdentityProvider>('PUT', '/org/identity-provider', p),
      removeIdentityProvider: () => request<void>('DELETE', '/org/identity-provider'),
      scimTokens: () => request<ScimToken[]>('GET', '/org/scim-tokens'),
      createScimToken: (name: string) => request<ScimToken & { token: string }>('POST', '/org/scim-tokens', { name }),
      revokeScimToken: (id: string) => request<void>('DELETE', `/org/scim-tokens/${encodeURIComponent(id)}`),
      uxAnalytics: () => request<{ enabled: boolean }>('GET', '/org/ux-analytics'),
      setUxAnalytics: (enabled: boolean) => request<{ enabled: boolean }>('PUT', '/org/ux-analytics', { enabled }),
    },
    // Search across a site (U4.01): its records of every kind, ranked and grouped by kind.
    search: (siteId: string, q: string, o: { limit?: number; kinds?: readonly SearchKind[] } = {}) => {
      const params = new URLSearchParams({ q });
      if (o.limit) params.set('limit', String(o.limit));
      for (const k of o.kinds ?? []) params.append('kind', k);
      return request<SiteSearch>('GET', `/sites/${encodeURIComponent(siteId)}/search?${params}`, undefined, {
        silent: true,
      });
    },
    // The menu's counts (U3.06): read quietly (a failure leaves them as they were, with no toast).
    menu: {
      counts: (siteId: string) =>
        request<{ open_warnings: number; reviews_waiting: number }>(
          'GET',
          `/sites/${encodeURIComponent(siteId)}/menu-counts`,
          undefined,
          {
            silent: true,
          },
        ),
    },
    // The notification centre (U5.07): what waits for you on a site, and marking it read.
    inbox: {
      get: (siteId: string) =>
        request<Inbox>('GET', `/sites/${encodeURIComponent(siteId)}/inbox`, undefined, { silent: true }),
      read: (siteId: string, keys: string[]) =>
        request<Inbox>('POST', `/sites/${encodeURIComponent(siteId)}/inbox/read`, { keys }),
    },
    // Saved views (U5.06): a page's filters and table settings under a name, yours or shared.
    views: {
      list: (siteId: string, opts: { silent?: boolean } = {}) =>
        request<SavedView[]>('GET', `/sites/${encodeURIComponent(siteId)}/views`, undefined, opts),
      create: (siteId: string, view: SavedViewIn) =>
        request<SavedView>('POST', `/sites/${encodeURIComponent(siteId)}/views`, view),
      update: (siteId: string, id: string, change: Partial<SavedViewIn>) =>
        request<SavedView>('PATCH', `/sites/${encodeURIComponent(siteId)}/views/${encodeURIComponent(id)}`, change),
      remove: (siteId: string, id: string) =>
        request<void>('DELETE', `/sites/${encodeURIComponent(siteId)}/views/${encodeURIComponent(id)}`),
    },
    // Home by role (U5.01): the cards you keep on your home on a site; null: your role's.
    home: {
      get: (siteId: string) =>
        request<{ cards: string[] | null; updated_at: string | null }>(
          'GET',
          `/sites/${encodeURIComponent(siteId)}/me/home`,
        ),
      set: (siteId: string, cards: readonly string[]) =>
        request<{ cards: string[] | null; updated_at: string | null }>(
          'PUT',
          `/sites/${encodeURIComponent(siteId)}/me/home`,
          { cards },
        ),
      reset: (siteId: string) => request<void>('DELETE', `/sites/${encodeURIComponent(siteId)}/me/home`),
    },
    // Preferences (U6.06): yours, the same on every site; null until you keep some.
    preferences: {
      get: (siteId: string) =>
        request<{ preferences: ApiPreferences | null; updated_at: string | null }>(
          'GET',
          `/sites/${encodeURIComponent(siteId)}/me/preferences`,
          undefined,
          { silent: true },
        ),
      set: (siteId: string, preferences: ApiPreferences) =>
        request<{ preferences: ApiPreferences | null; updated_at: string | null }>(
          'PUT',
          `/sites/${encodeURIComponent(siteId)}/me/preferences`,
          preferences,
        ),
    },
    // UX analytics (U1.09): whether a site records them, the events, and their counts (admins).
    ux: {
      enabled: (siteId: string) =>
        request<{ enabled: boolean }>('GET', `/sites/${encodeURIComponent(siteId)}/ux-analytics`, undefined, {
          silent: true,
        }),
      send: (siteId: string, session: string, events: { kind: string; name: string }[]) =>
        request<{ stored: number }>(
          'POST',
          `/sites/${encodeURIComponent(siteId)}/ux-events`,
          { session, events },
          { silent: true },
        ),
      summary: (siteId: string, days = 30) =>
        request<UxSummary>('GET', `/sites/${encodeURIComponent(siteId)}/ux-events/summary?days=${days}`),
    },
    // In-app feedback (U4.09): any member sends it; admins list it, see its screenshot, delete it.
    feedback: {
      send: (siteId: string, body: FeedbackIn) =>
        request<{ id: number }>('POST', `/sites/${encodeURIComponent(siteId)}/feedback`, body),
      list: (siteId: string) => request<FeedbackRow[]>('GET', `/sites/${encodeURIComponent(siteId)}/feedback`),
      screenshot: (siteId: string, id: number) =>
        request<Blob>('GET', `/sites/${encodeURIComponent(siteId)}/feedback/${id}/screenshot`, undefined, {
          blob: true,
        }),
      remove: (siteId: string, id: number) =>
        request<void>('DELETE', `/sites/${encodeURIComponent(siteId)}/feedback/${id}`),
    },
    // Your membership (and role) on a site; joins it on first visit.
    membership: (siteId: string) => request<Membership>('GET', `/sites/${encodeURIComponent(siteId)}/me`),
    members: (siteId: string) => request<Membership[]>('GET', `/sites/${encodeURIComponent(siteId)}/members`),
    // Every change on a site, newest first (site admins only).
    audit: (siteId: string, { limit = 100, offset = 0 } = {}) =>
      request<AuditEntry[]>('GET', `/sites/${encodeURIComponent(siteId)}/audit?limit=${limit}&offset=${offset}`),
    // The site's edge agents (T2.01); admins register and revoke them.
    agents: {
      list: (siteId: string) => request<EdgeAgent[]>('GET', `/sites/${encodeURIComponent(siteId)}/agents`),
      // The token is in this answer only: Tiles keeps just its hash.
      register: (siteId: string, name: string) =>
        request<{ agent: EdgeAgent; token: string }>('POST', `/sites/${encodeURIComponent(siteId)}/agents`, { name }),
      revoke: (siteId: string, agentId: string) =>
        request<void>('DELETE', `/sites/${encodeURIComponent(siteId)}/agents/${encodeURIComponent(agentId)}`),
    },
    // The signal catalogue (T2.08): search it, describe or link a signal, check its quality (engineers).
    signals: {
      // `silent`: a read in the background (the warnings' machines), failing without a word.
      list: (siteId: string, q: SignalQuery = {}, opts: { silent?: boolean } = {}) =>
        request<{ total: number; signals: SignalInfo[] }>(
          'GET',
          `/sites/${encodeURIComponent(siteId)}/signals${query(q)}`,
          undefined,
          { silent: opts.silent ?? false },
        ),
      update: (siteId: string, signalId: string, change: SignalChange) =>
        request<SignalInfo>(
          'PATCH',
          `/sites/${encodeURIComponent(siteId)}/signals/${encodeURIComponent(signalId)}`,
          change,
        ),
      // Marks a signal whose name reads as an event stream as a sensor: a reading, mapped like any other (#545).
      markSensor: (siteId: string, signalId: string) =>
        request<SignalInfo>(
          'POST',
          `/sites/${encodeURIComponent(siteId)}/signals/${encodeURIComponent(signalId)}/sensor`,
        ),
      // Checks the quality of the listed signals (or all) and stores each report (T2.09).
      checkQuality: (siteId: string, signalIds?: string[], hours?: number) =>
        request<{ checked: number; badges: Record<QualityBadge, number> }>(
          'POST',
          `/sites/${encodeURIComponent(siteId)}/signals/quality`,
          { ...(signalIds ? { signal_ids: signalIds } : {}), ...(hours ? { hours } : {}) },
        ),
      // For each tag no node is linked to: the node to link, or the Signal node to create (T2.11).
      suggestions: (siteId: string, limit = 100) =>
        request<{ unmapped: number; staged: string[]; suggestions: MappingSuggestion[] }>(
          'GET',
          `/sites/${encodeURIComponent(siteId)}/signals/suggestions?limit=${limit}`,
        ),
      get: (siteId: string, signalId: string) =>
        request<SignalInfo>('GET', `/sites/${encodeURIComponent(siteId)}/signals/${encodeURIComponent(signalId)}`),
      // Readings from `from` (included) to `to` (excluded), in at most `points` buckets (T2.10).
      series: (siteId: string, signalId: string, from: string, to: string, points: number) =>
        request<SignalSeries>(
          'GET',
          `/sites/${encodeURIComponent(siteId)}/signals/${encodeURIComponent(signalId)}/series?${new URLSearchParams({ from, to, points: String(points) }).toString()}`,
        ),
      wearCheck: (siteId: string, signalId: string, q: WearCheckQuery) =>
        request<WearCheckResult>(
          'POST',
          `/sites/${encodeURIComponent(siteId)}/signals/${encodeURIComponent(signalId)}/wear-check`,
          q,
        ),
    },
    // Bulk imports (T2.07): start one, send its readings (or past maintenance jobs) in batches, finish it.
    maintenance: {
      list: (siteId: string, q: MaintenanceQuery) =>
        request<{ total: number; jobs: MaintenanceJob[] }>(
          'GET',
          `/sites/${encodeURIComponent(siteId)}/maintenance-jobs${query(q)}`,
        ),
      choices: (siteId: string) =>
        request<MaintenanceChoices>('GET', `/sites/${encodeURIComponent(siteId)}/maintenance-jobs/choices`),
    },
    imports: {
      list: (siteId: string) => request<ImportRun[]>('GET', `/sites/${encodeURIComponent(siteId)}/imports`),
      start: (siteId: string, name: string, kind: ImportRun['kind'] = 'readings') =>
        request<ImportRun>('POST', `/sites/${encodeURIComponent(siteId)}/imports`, { name, kind }),
      send: (siteId: string, importId: string, samples: { signal: string; at: string; value: number | string }[]) =>
        request<{ received: number; stored: number }>(
          'POST',
          `/sites/${encodeURIComponent(siteId)}/imports/${encodeURIComponent(importId)}/samples`,
          { samples },
        ),
      jobs: (siteId: string, importId: string, jobs: MaintenanceJobIn[], currency: string | null) =>
        request<{ received: number; stored: number; updated: number }>(
          'POST',
          `/sites/${encodeURIComponent(siteId)}/imports/${encodeURIComponent(importId)}/maintenance-jobs`,
          { jobs, currency },
        ),
      // After the readings: a unit fills in a signal that has none, and never changes one (T2.11).
      units: (siteId: string, importId: string, units: Record<string, string>) =>
        request<{ received: number; filled: number; unknown: string[] }>(
          'POST',
          `/sites/${encodeURIComponent(siteId)}/imports/${encodeURIComponent(importId)}/units`,
          { units },
        ),
      finish: (siteId: string, importId: string) =>
        request<ImportRun>(
          'POST',
          `/sites/${encodeURIComponent(siteId)}/imports/${encodeURIComponent(importId)}/finish`,
        ),
    },
    ontology: {
      graph: (siteId: string, view: GraphView = 'working') =>
        request<Graph>('GET', `${site(siteId)}/graph?view=${view}`),
      staged: (siteId: string) => request<Op[]>('GET', `${site(siteId)}/staged`),
      stage: (siteId: string, op: Op) => request<Op[]>('POST', `${site(siteId)}/staged`, op),
      // All or none: the API stages every op or, if one doesn't fit, none.
      stageMany: (siteId: string, ops: Op[]) => request<Op[]>('POST', `${site(siteId)}/staged/batch`, ops),
      discard: (siteId: string) => request<void>('DELETE', `${site(siteId)}/staged`),
      // Undo (U5.05): drops the last `count` of the `of` ops staged; refused if that is no longer what is staged.
      unstage: (siteId: string, count: number, of: number) =>
        request<Op[]>('POST', `${site(siteId)}/staged/undo`, { count, of }),
      commit: (siteId: string, message: string) => request<Commit>('POST', `${site(siteId)}/commits`, { message }),
      history: (siteId: string, { limit = 50, offset = 0 } = {}) =>
        request<Commit[]>('GET', `${site(siteId)}/commits?limit=${limit}&offset=${offset}`),
      revert: (siteId: string, commitId: string) =>
        request<Commit>('POST', `${site(siteId)}/commits/${encodeURIComponent(commitId)}/revert`),
      health: (siteId: string, view: GraphView = 'head') =>
        request<HealthReport>('GET', `${site(siteId)}/health?view=${view}`),
      // The committed ontology as a JSON or CSV file (T2.13).
      exportFile: (siteId: string, format: 'json' | 'csv') =>
        request<string>('GET', `${site(siteId)}/export?format=${format}`, undefined, { text: true }),
      // Plans the ops that bring the committed ontology to the file's and stages them, or only plans (dryRun).
      importFile: (
        siteId: string,
        file: {
          format: 'json' | 'csv';
          content: string;
          name: string;
          mode: 'merge' | 'replace';
          dryRun: boolean;
          // Stage only if the latest commit is still this one (a preview's `commit`).
          expectCommit?: string | null;
        },
      ) =>
        request<OntologyImport>('POST', `${site(siteId)}/import`, {
          format: file.format,
          content: file.content,
          name: file.name,
          mode: file.mode,
          dry_run: file.dryRun,
          ...(file.expectCommit !== undefined ? { expect_commit: file.expectCommit } : {}),
        }),
      // Whether every change needs a review (T2.12); admins set it.
      reviewPolicy: (siteId: string) => request<{ required: boolean }>('GET', `${site(siteId)}/review-policy`),
      setReviewPolicy: (siteId: string, required: boolean) =>
        request<{ required: boolean }>('PUT', `${site(siteId)}/review-policy`, { required }),
    },
    // Warnings and their workflow (T3.07): acknowledge, assign, resolve with an outcome, reopen, comment.
    warnings: {
      // `silent`: asked for ahead of a visit, failing without a word (here and the detectors').
      list: (siteId: string, q: WarningQuery = {}, opts: { silent?: boolean } = {}) =>
        request<WarningInfo[]>('GET', `${warning(siteId)}${query(q)}`, undefined, { silent: opts.silent ?? false }),
      get: (siteId: string, id: string) => request<WarningDetail>('GET', warning(siteId, id)),
      similar: (siteId: string, id: string) => request<SimilarWarnings>('GET', `${warning(siteId, id)}/similar`),
      acknowledge: (siteId: string, id: string, note = '') =>
        request<WarningDetail>('POST', `${warning(siteId, id)}/acknowledge`, { note }),
      // null unassigns.
      assign: (siteId: string, id: string, userId: string | null, note = '') =>
        request<WarningDetail>('PUT', `${warning(siteId, id)}/assignee`, { user_id: userId, note }),
      resolve: (siteId: string, id: string, outcome: WarningOutcome, note = '') =>
        request<WarningDetail>('POST', `${warning(siteId, id)}/resolve`, { outcome, note }),
      reopen: (siteId: string, id: string, note = '') =>
        request<WarningDetail>('POST', `${warning(siteId, id)}/reopen`, { note }),
      comment: (siteId: string, id: string, note: string) =>
        request<WarningDetail>('POST', `${warning(siteId, id)}/comments`, { note }),
    },
    // The last `days`: each detector's warnings scored against its asset's events (T3.10).
    performance: (siteId: string, q: { days?: number; horizonHours?: number; codes?: string[] } = {}) => {
      const params = new URLSearchParams();
      if (q.days !== undefined) params.set('days', String(q.days));
      if (q.horizonHours !== undefined) params.set('horizon_hours', String(q.horizonHours));
      for (const c of q.codes ?? []) params.append('codes', c);
      const qs = params.toString();
      return request<PerformanceReport>('GET', `/sites/${encodeURIComponent(siteId)}/performance${qs ? `?${qs}` : ''}`);
    },
    // Planned downtime (T7.03), left out of Warning performance and the ROI report.
    plannedStops: (siteId: string) =>
      request<PlannedStops>('GET', `/sites/${encodeURIComponent(siteId)}/planned-stops`),
    addPlannedStop: (
      siteId: string,
      body: { asset: string | null; starts_at: string; ends_at: string; reason: string },
    ) => request<PlannedStop>('POST', `/sites/${encodeURIComponent(siteId)}/planned-stops`, body),
    removePlannedStop: (siteId: string, id: string) =>
      request<void>('DELETE', `/sites/${encodeURIComponent(siteId)}/planned-stops/${encodeURIComponent(id)}`),
    setPlannedCodes: (siteId: string, codes: string[]) =>
      request<PlannedStops>('PUT', `/sites/${encodeURIComponent(siteId)}/planned-codes`, { codes }),
    // What is watched on each machine at or under a place, and what is missing (T7.01).
    remainingLife: (siteId: string, place: string) =>
      request<RemainingLife>(
        'GET',
        `/sites/${encodeURIComponent(siteId)}/remaining-life?place=${encodeURIComponent(place)}`,
      ),
    workOrders: {
      list: (siteId: string, show = 'open') =>
        request<WorkOrder[]>(
          'GET',
          `/sites/${encodeURIComponent(siteId)}/work-orders?show=${encodeURIComponent(show)}`,
        ),
      draft: (siteId: string, body: WorkOrderIn) =>
        request<WorkOrder>('POST', `/sites/${encodeURIComponent(siteId)}/work-orders`, body),
      approve: (siteId: string, n: number) =>
        request<WorkOrder>('POST', `/sites/${encodeURIComponent(siteId)}/work-orders/${n}/approve`, { note: '' }),
      cancel: (siteId: string, n: number, note = '') =>
        request<WorkOrder>('POST', `/sites/${encodeURIComponent(siteId)}/work-orders/${n}/cancel`, { note }),
      outcome: (siteId: string, n: number, outcome: 'done' | 'not_needed', note = '') =>
        request<WorkOrder>('POST', `/sites/${encodeURIComponent(siteId)}/work-orders/${n}/outcome`, { outcome, note }),
      // How many days before a component's predicted wear limit Tiles drafts one (null: it doesn't).
      policy: (siteId: string) =>
        request<{ lead_days: number | null }>('GET', `/sites/${encodeURIComponent(siteId)}/work-orders/policy`),
      setPolicy: (siteId: string, leadDays: number | null) =>
        request<{ lead_days: number | null }>('PUT', `/sites/${encodeURIComponent(siteId)}/work-orders/policy`, {
          lead_days: leadDays,
        }),
      // Every approved one, or `again` an earlier export's file once more.
      export: (siteId: string, again?: string) =>
        request<{ name: string; numbers: number[]; csv: string }>(
          'POST',
          `/sites/${encodeURIComponent(siteId)}/work-orders/export`,
          again ? { again } : {},
        ),
    },
    timeline: (siteId: string, machine: string, from: string, to: string) =>
      request<MachineTimeline>(
        'GET',
        `/sites/${encodeURIComponent(siteId)}/timeline?${new URLSearchParams({ machine, from, to }).toString()}`,
      ),
    models: (siteId: string) => request<ModelInfo[]>('GET', `/sites/${encodeURIComponent(siteId)}/models`),
    recommendationLimits: (siteId: string, model: string) =>
      request<RecommendationLimit[]>(
        'GET',
        `/sites/${encodeURIComponent(siteId)}/recommendation-limits?model=${encodeURIComponent(model)}`,
      ),
    setRecommendationLimit: (siteId: string, model: string, param: string, min: number, max: number) =>
      request<RecommendationLimit>(
        'PUT',
        `/sites/${encodeURIComponent(siteId)}/recommendation-limits/${encodeURIComponent(model)}/${encodeURIComponent(param)}`,
        { min, max },
      ),
    removeRecommendationLimit: (siteId: string, model: string, param: string) =>
      request<void>(
        'DELETE',
        `/sites/${encodeURIComponent(siteId)}/recommendation-limits/${encodeURIComponent(model)}/${encodeURIComponent(param)}`,
      ),
    recommendations: (siteId: string, asset: string, show: 'open' | 'all' = 'all') =>
      request<Recommendation[]>(
        'GET',
        `/sites/${encodeURIComponent(siteId)}/recommendations?${new URLSearchParams({ show, asset }).toString()}`,
      ),
    recommend: (siteId: string, body: RecommendIn) =>
      request<Recommendation>('POST', `/sites/${encodeURIComponent(siteId)}/recommendations`, body),
    decideRecommendation: (siteId: string, number: number, decision: 'approve' | 'reject', note = '') =>
      request<Recommendation>('POST', `/sites/${encodeURIComponent(siteId)}/recommendations/${number}/${decision}`, {
        note,
      }),
    recommendationOutcome: (siteId: string, number: number) =>
      request<RecommendationOutcome>('GET', `/sites/${encodeURIComponent(siteId)}/recommendations/${number}/outcome`),
    recommendationApplied: (siteId: string, number: number, note = '') =>
      request<Recommendation>('POST', `/sites/${encodeURIComponent(siteId)}/recommendations/${number}/applied`, {
        note,
      }),
    detectorTemplates: (siteId: string) =>
      request<DetectorTemplate[]>('GET', `/sites/${encodeURIComponent(siteId)}/detector-templates`),
    addDetectorTemplate: (siteId: string, body: DetectorTemplateIn) =>
      request<DetectorTemplate>('POST', `/sites/${encodeURIComponent(siteId)}/detector-templates`, body),
    removeDetectorTemplate: (siteId: string, id: string) =>
      request<void>('DELETE', `/sites/${encodeURIComponent(siteId)}/detector-templates/${encodeURIComponent(id)}`),
    applyDetectorTemplate: (siteId: string, id: string, place: string | null) =>
      request<TemplateApplied>(
        'POST',
        `/sites/${encodeURIComponent(siteId)}/detector-templates/${encodeURIComponent(id)}/apply`,
        { place },
      ),
    detectors: (siteId: string, opts: { silent?: boolean } = {}) =>
      request<DetectorInfo[]>('GET', `/sites/${encodeURIComponent(siteId)}/detectors`, undefined, {
        silent: opts.silent ?? false,
      }),
    detectorBacktest: (siteId: string, detectorId: string) =>
      request<DetectorBacktest>(
        'GET',
        `/sites/${encodeURIComponent(siteId)}/detectors/${encodeURIComponent(detectorId)}/backtest`,
      ),
    coverage: (siteId: string, place: string) =>
      request<Coverage>('GET', `/sites/${encodeURIComponent(siteId)}/coverage?place=${encodeURIComponent(place)}`),
    // The pilot period against the baseline (T6.01): stops, scrap and warnings, what was avoided, a digest.
    roi: (siteId: string, body: RoiRequest) =>
      request<RoiReport>('POST', `/sites/${encodeURIComponent(siteId)}/roi`, body),
    // Sets (or clears) the asset a detector watches, which matches its warnings to that asset's events.
    setDetectorAsset: (siteId: string, detectorId: string, asset: string | null) =>
      request<{ id: string; asset: string | null }>(
        'PATCH',
        `/sites/${encodeURIComponent(siteId)}/detectors/${encodeURIComponent(detectorId)}`,
        { asset },
      ),
    datasets: {
      list: (siteId: string) => request<Dataset[]>('GET', `/sites/${encodeURIComponent(siteId)}/datasets`),
      get: (siteId: string, id: string) =>
        request<DatasetDetail>('GET', `/sites/${encodeURIComponent(siteId)}/datasets/${encodeURIComponent(id)}`),
      create: (siteId: string, name: string, columns: DatasetColumn[]) =>
        request<Dataset>('POST', `/sites/${encodeURIComponent(siteId)}/datasets`, { name, columns }),
      // At most 5,000 rows a call, appended in order.
      addRows: (siteId: string, id: string, rows: Record<string, DatasetValue>[]) =>
        request<{ received: number; row_count: number }>(
          'POST',
          `/sites/${encodeURIComponent(siteId)}/datasets/${encodeURIComponent(id)}/rows`,
          { rows },
        ),
      remove: (siteId: string, id: string) =>
        request<void>('DELETE', `/sites/${encodeURIComponent(siteId)}/datasets/${encodeURIComponent(id)}`),
      correlate: (
        siteId: string,
        id: string,
        q: { outcome: string; ng_values?: DatasetValue[]; variables?: string[]; split?: string | null },
      ) =>
        request<CorrelationResult>(
          'POST',
          `/sites/${encodeURIComponent(siteId)}/datasets/${encodeURIComponent(id)}/correlate`,
          q,
        ),
    },
    copilot: (() => {
      const base = (siteId: string) => `/sites/${encodeURIComponent(siteId)}/copilot`;
      const conv = (siteId: string, id: string) => `${base(siteId)}/conversations/${encodeURIComponent(id)}`;
      return {
        // configured: the API has a key and a model; enabled: this site's admins turned it on (G-A4).
        status: (siteId: string) => request<CopilotStatus>('GET', base(siteId)),
        setEnabled: (siteId: string, enabled: boolean) =>
          request<CopilotStatus>('PUT', `${base(siteId)}/policy`, { enabled }),
        conversations: (siteId: string) => request<CopilotConversation[]>('GET', `${base(siteId)}/conversations`),
        create: (siteId: string, title = '') =>
          request<CopilotConversation>('POST', `${base(siteId)}/conversations`, { title }),
        get: (siteId: string, id: string) =>
          request<CopilotConversation & { history: CopilotMessage[] }>('GET', conv(siteId, id)),
        remove: (siteId: string, id: string) => request<void>('DELETE', conv(siteId, id)),
        ask: (siteId: string, id: string, text: string, onEvent: (e: SseEvent) => void) =>
          streamEvents(`${conv(siteId, id)}/messages`, { text }, onEvent),
        rate: (siteId: string, id: string, seq: number, rating: 'up' | 'down', comment = '') =>
          request<{ rating: 'up' | 'down'; comment: string }>('PUT', `${conv(siteId, id)}/messages/${seq}/feedback`, {
            rating,
            comment,
          }),
        unrate: (siteId: string, id: string, seq: number) =>
          request<void>('DELETE', `${conv(siteId, id)}/messages/${seq}/feedback`),
        usage: (siteId: string, days = 30) => request<CopilotUsage>('GET', `${base(siteId)}/usage${query({ days })}`),
      };
    })(),
    runs: (() => {
      const base = (siteId: string) => `/sites/${encodeURIComponent(siteId)}/runs`;
      return {
        list: (siteId: string, q: { model?: string; project?: string; limit?: number; offset?: number } = {}) =>
          request<{ runs: DesignRun[]; total: number }>('GET', `${base(siteId)}${query(q)}`),
        get: (siteId: string, n: number) => request<DesignRun>('GET', `${base(siteId)}/${n}`),
        create: (
          siteId: string,
          run: {
            model: string;
            version?: string;
            params?: Record<string, number>;
            note?: string;
            parent?: number | null;
            project?: string | null;
          },
        ) => request<DesignRun>('POST', base(siteId), run),
        restore: (siteId: string, n: number, note = '') =>
          request<DesignRun>('POST', `${base(siteId)}/${n}/restore`, { note }),
        compare: (siteId: string, a: number, b: number) =>
          request<RunComparison>('GET', `${base(siteId)}/compare${query({ a, b })}`),
        // A run's audit record with its whole lineage (T4.13): the JSON file as it is, or a PDF report.
        audit: (siteId: string, n: number) =>
          request<string>('GET', `${base(siteId)}/${n}/audit`, undefined, { text: true }),
        auditPdf: (siteId: string, n: number) =>
          request<Blob>('GET', `${base(siteId)}/${n}/audit.pdf`, undefined, { blob: true }),
      };
    })(),
    sweeps: (() => {
      const base = (siteId: string) => `/sites/${encodeURIComponent(siteId)}/sweeps`;
      return {
        start: (
          siteId: string,
          sweep: {
            model: string;
            version?: string;
            params?: Record<string, number>;
            x: SweepAxis;
            y?: SweepAxis | null;
            project?: string | null;
          },
        ) => request<ApiSweep>('POST', base(siteId), sweep),
        get: (siteId: string, id: string) => request<ApiSweep>('GET', `${base(siteId)}/${encodeURIComponent(id)}`),
        list: (siteId: string) => request<ApiSweep[]>('GET', base(siteId)),
        cancel: (siteId: string, id: string) =>
          request<ApiSweep>('POST', `${base(siteId)}/${encodeURIComponent(id)}/cancel`),
      };
    })(),
    designProjects: {
      list: (siteId: string) => request<DesignProject[]>('GET', `/sites/${encodeURIComponent(siteId)}/design-projects`),
      create: (siteId: string, name: string, description = '') =>
        request<DesignProject>('POST', `/sites/${encodeURIComponent(siteId)}/design-projects`, { name, description }),
    },
    insights: (() => {
      const base = (siteId: string) => `/sites/${encodeURIComponent(siteId)}/insights`;
      const one = (siteId: string, n: number) => `${base(siteId)}/${n}`;
      return {
        list: (siteId: string, q: { status?: InsightStatus; limit?: number; offset?: number } = {}) =>
          request<{ insights: InsightSummary[]; total: number }>('GET', `${base(siteId)}${query(q)}`),
        get: (siteId: string, n: number) => request<Insight>('GET', one(siteId, n), undefined, { gone: true }),
        create: (siteId: string, draft: InsightDraft, source: InsightSource) =>
          request<Insight>('POST', base(siteId), { ...draft, source }),
        edit: (siteId: string, n: number, changes: Partial<InsightDraft>) =>
          request<Insight>('PATCH', one(siteId, n), changes),
        review: (siteId: string, n: number, decision: 'accepted' | 'rejected', note: string) =>
          request<Insight>('POST', `${one(siteId, n)}/review`, { decision, note }),
        reopen: (siteId: string, n: number) => request<Insight>('POST', `${one(siteId, n)}/reopen`),
        remove: (siteId: string, n: number) => request<void>('DELETE', one(siteId, n)),
      };
    })(),
    notifications: {
      preferences: (siteId: string) =>
        request<NotificationPrefs>('GET', `/sites/${encodeURIComponent(siteId)}/notifications/preferences`),
      setPreferences: (siteId: string, prefs: Pick<NotificationPrefs, 'on_raised' | 'on_assigned'>) =>
        request<NotificationPrefs>('PUT', `/sites/${encodeURIComponent(siteId)}/notifications/preferences`, prefs),
      // Admins: the site's Teams channel; a null URL removes it.
      teams: (siteId: string) =>
        request<TeamsChannel>('GET', `/sites/${encodeURIComponent(siteId)}/notifications/teams`),
      // `undefined` keeps the channel and changes only whether it hears of new warnings.
      setTeams: (siteId: string, webhookUrl: string | null | undefined, onRaised = true) =>
        request<TeamsChannel>('PUT', `/sites/${encodeURIComponent(siteId)}/notifications/teams`, {
          ...(webhookUrl === undefined ? {} : { webhook_url: webhookUrl }),
          on_raised: onRaised,
        }),
      deliveries: (siteId: string, q: { state?: 'all' | 'pending' | 'sent' | 'failed'; limit?: number } = {}) =>
        request<Delivery[]>('GET', `/sites/${encodeURIComponent(siteId)}/notifications${query(q)}`),
    },
    // Change requests (T2.12): your staged changes (or a revert) for another engineer to approve or reject.
    reviews: {
      // `silent`: a read in the background (the ontology's waiting line), failing without a word.
      list: (
        siteId: string,
        state: 'open' | 'closed' | 'all' = 'open',
        { limit = 50, offset = 0, silent = false } = {},
      ) =>
        request<ReviewSummary[]>(
          'GET',
          `${site(siteId)}/reviews?state=${state}&limit=${limit}&offset=${offset}`,
          undefined,
          { silent },
        ),
      get: (siteId: string, n: number) =>
        request<Review>('GET', `${site(siteId)}/reviews/${n}`, undefined, { gone: true }),
      request: (siteId: string, body: { message?: string; reviewer_id?: string; reverts?: string }) =>
        request<Review>('POST', `${site(siteId)}/reviews`, body),
      comment: (siteId: string, n: number, body: string) =>
        request<Review>('POST', `${site(siteId)}/reviews/${n}/comments`, { body }),
      approve: (siteId: string, n: number, comment = '') =>
        request<Review>('POST', `${site(siteId)}/reviews/${n}/approve`, { comment }),
      reject: (siteId: string, n: number, comment: string) =>
        request<Review>('POST', `${site(siteId)}/reviews/${n}/reject`, { comment }),
      // Back into your staged changes; an open request is withdrawn.
      rework: (siteId: string, n: number) => request<Review>('POST', `${site(siteId)}/reviews/${n}/rework`),
    },
  };
}

export type ApiClient = ReturnType<typeof createApiClient>;

// ---- data source flag ------------------------------------------------------
// Where the app reads and writes shared data. "local" keeps everything in this
// browser (the default, and what works from file://); "api" uses the Tiles
// API. Pages switch over one at a time (the ontology first, T1.15).

export interface DataSource {
  mode: 'local' | 'api';
  apiUrl: string;
  // Site to open in API mode; the first one the API lists if unset or gone.
  siteId?: string;
}

export const DEFAULT_DATA_SOURCE: DataSource = { mode: 'local', apiUrl: 'http://localhost:8000' };

// A `?api=<url>` query parameter switches to API mode for this visit, which
// is handy for demos and tests; `?api=local` forces local mode. `deployed` is
// the API a deployment serves the app with (the `tiles-api` meta tag, T5.09):
// the default until this browser chooses otherwise in Settings.
export function resolveDataSource(saved: Partial<DataSource> | null, search: string, deployed = ''): DataSource {
  const fallback: DataSource = isHttpUrl(deployed)
    ? { mode: 'api', apiUrl: normalizeBaseUrl(deployed) }
    : DEFAULT_DATA_SOURCE;
  const source: DataSource = { ...fallback, ...(saved ?? {}) };
  if (source.mode !== 'local' && source.mode !== 'api') source.mode = 'local';
  const param = new URLSearchParams(search).get('api');
  if (param === 'local') return { ...source, mode: 'local' };
  if (param && isHttpUrl(param)) return { mode: 'api', apiUrl: normalizeBaseUrl(param) };
  return source;
}
