export type QualityLevel = 'low' | 'medium' | 'high';
export type LightingMode = 'live' | 'dawn' | 'day' | 'dusk' | 'night';
export type RainLevel = 'clear' | 'light_rain' | 'rain' | 'storm';
export type RoofVisibilityMode = 'auto' | 'show' | 'hide';

export interface MaterialRecord {
  name: string;
  original: string;
  color: [number, number, number, number];
  texture: string;
  smoothness: number;
  metallic: number;
  cutoff: number;
}

export interface ClipRecord {
  name: string;
  start: number;
  end: number;
}

export interface AssetManifestEntry {
  materials: MaterialRecord[];
  meshes: number;
  actions?: string[];
  clips?: ClipRecord[];
}

export type ModelsManifest = Record<string, AssetManifestEntry>;

export interface AnchorDef {
  position: [number, number, number];
  facing: [number, number, number];
  leg: [number, number, number][];
}

export interface CameraDef {
  position: [number, number, number];
  forward: [number, number, number];
  up: [number, number, number];
  height: number;
}

export interface LightDef {
  position: [number, number, number];
  color: [number, number, number];
  range: number;
}

export interface LayoutData {
  anchors: Record<string, AnchorDef>;
  camera: CameraDef;
  lights: LightDef[];
  placements: Record<string, [number, number, number]>;
}

// Chores.json: each track has `actor: [pos, fwd, up, alpha][]`, `props: Record<string, PropSample>[]`, `seconds: number`
export type ActorFrame = [
  [number, number, number],
  [number, number, number],
  [number, number, number],
  number
];

export type SubPartSample = [] | [boolean] | [boolean, number];

export type PropSample = [
  [number, number, number],
  [number, number, number],
  [number, number, number],
  SubPartSample,
  SubPartSample,
  SubPartSample,
  SubPartSample
];

export interface ChoreTrack {
  actor: ActorFrame[];
  props: Record<string, PropSample>[];
  seconds: number;
}

export type ChoresData = Record<string, ChoreTrack>;

// ----------------- Authoritative Backend API Types -----------------

export interface OutdoorMotion {
  points: [number, number, number][];
  at: number;
  speed: number;
  offset: number;
  heading?: [number, number, number];
}

export interface PhaseState {
  kind: string;
  from?: string;
  to?: string;
  prop?: string;
  label?: string;
  start_at: number;
  end_at: number;
  motion?: OutdoorMotion;
}

export interface ActivityState {
  id: string;
  action: string;
  label?: string;
  reason?: string;
  status?: string;
  lifecycle?: string;
  exit?: string;
  resumes?: string;
  start_at: number;
  act_at?: number;
  leave_at?: number;
  end_at: number;
  approach?: [number, number][];
  phases?: PhaseState[];
  gift_id?: string;
  gift_intent?: string;
}

export interface RocketState {
  stage: number;
  status: string; // 'idle' | 'building' | 'ready' | 'mailbox' | 'displayed'
  box_at_site?: boolean;
  delivery_at?: number;
}

export interface FlowerPotState {
  planted_at: number | null;
  watered_at: number | null;
  development: number;
  moisture: number;
}

export interface ManorLifeState {
  at?: string;
  fish: string[];
  empty_basket_at_pool?: boolean;
  firewood: number;
  crop?: { sown_at?: number; sprouts_at?: number };
  rocket?: RocketState;
  flowerpots?: Record<string, FlowerPotState>;
}

export interface TodayPlanEntry {
  action: string;
  label?: string;
  window?: string;
  priority?: number;
}

export interface DailyReflection {
  reflection: string;
  fact_ids?: string[];
  source?: string;
  at?: number;
  goal_assessment?: string;
  carryover?: string[];
}

export interface TodayPlan {
  day?: string;
  primary?: string;
  secondary?: string;
  reason?: string;
  source?: string;
  revision?: number;
  entries?: TodayPlanEntry[];
  completed?: string[];
  last_replan?: { reason?: string; at?: number; mode?: string } | null;
  reflection?: DailyReflection | null;
}

export interface IdentityAspiration {
  id: string;
  title: string;
  status?: string;
  progress?: number;
  target?: number;
  motivation?: string;
}

export interface IdentitySummary {
  archetype?: string;
  label?: string;
  rhythm?: string;
  rhythm_label?: string;
  voice?: string;
  social_style?: string;
  social_style_summary?: string;
  innate_tendencies?: string[];
  signature_likes?: string[];
  learned_traits?: string[];
  habits?: string[];
  aspirations?: IdentityAspiration[];
}

export interface MemoryStreamItem {
  id: string;
  kind: string;
  day?: string;
  summary: string;
  importance?: number;
}

export interface AutonomyGoal {
  id?: string;
  title: string;
  status?: string;
  stage?: number;
  total?: number;
}

export interface AutonomyPublicView {
  weather?: string;
  clock_offset?: number;
  today_plan?: TodayPlan | null;
  goals?: AutonomyGoal[];
  paused?: { action: string; label?: string; worked_seconds: number } | null;
  active_events?: Array<{ kind?: string; reason?: string }>;
  carryover_intentions?: Array<{ action: string; label?: string; reason?: string }>;
  recent_memories?: MemoryStreamItem[];
  identity?: IdentitySummary | null;
}

export interface CrossDayGoal {
  title: string;
  status?: string;
  reason?: string;
  source_event_id?: string;
  last_decision?: { day?: string; decision?: string } | null;
}

export interface MemoryItem {
  id: string;
  title: string;
  url?: string;
  excerpt?: string;
  interpretation?: string;
  read_at?: number;
}

export interface RenovationStep {
  op: string;
  kind?: string;
  label: string;
  category: string;
  status: string;
  blocked_reason?: string;
}

export interface RenovationPlan {
  id?: string;
  status?: string;
  origin_reason?: string;
  steps?: RenovationStep[];
}

export interface PondFishData {
  id: number;
  kind: 0 | 1 | 2;
  age: number;
  growth: number;
  born: number;
  ate: number;
  streak: number;
  build: number;
  mature?: boolean;
  scale?: number;
}

export interface PondSpeciesSummary {
  kind: 0 | 1 | 2;
  key: string;
  name: string;
  label: string;
  tag: string;
  count: number;
  mature: number;
  juvenile: number;
}

export interface PondHistoryEntry {
  day: number;
  day_key?: string;
  fed: number;
  total: number;
  good: boolean;
}

export interface PondSpawnStatus {
  kind: 0 | 1 | 2;
  label: string;
  name: string;
  hatch_day: number;
  days_left: number;
}

export interface PondLastFeed {
  id: string;
  source: 'player' | 'ai';
  at: number;
  target?: [number, number] | null;
  ration_count?: number;
  newly_fed_count?: number;
}

export interface PondSnapshot {
  version: number;
  day: number;
  day_key: string;
  paused: boolean;
  capacity: number;
  total: number;
  mature_count: number;
  juvenile_count: number;
  fed_today: number;
  valid_feed_target: number;
  well_fed_today: boolean;
  streak: number;
  spawn: PondSpawnStatus | null;
  last_hatch: number;
  species: PondSpeciesSummary[];
  history: PondHistoryEntry[];
  fish: PondFishData[];
  last_feed: PondLastFeed | null;
  last_note: string;
  total_harvested: number;
  rules?: {
    valid_feed_ratio: number;
    spawn_required_streak: number;
    spawn_incubation_days: number;
    spawn_batch_size: number;
    maturity_min_age: number;
    maturity_min_growth: number;
  };
}

export interface LifeState {
  node?: string;
  activity?: ActivityState | null;
  manor?: ManorLifeState;
  pond?: PondSnapshot | null;
  needs?: Record<string, number>;
  interests?: string[];
  memories?: MemoryItem[];
  objects?: Record<string, { state?: string; at?: string }>;
  venues?: Array<{ id: string; kind: string; seeds?: number }>;
  goal?: CrossDayGoal | null;
  autonomy?: AutonomyPublicView;
  renovation?: RenovationPlan | null;
}

export interface EventSource {
  title?: string;
  url?: string;
}

export interface WorldEventRecord {
  id: string;
  summary?: string;
  occurred_at?: number;
  origin?: string;
  source?: EventSource | null;
}

export interface PostcardRecord {
  id: string;
  text: string;
  status: string;
  reply?: string;
  sent_at?: number;
  read_at?: number;
  waiting_reason?: string;
}

export interface ChatMessage {
  id: string;
  sender: 'player' | 'character';
  text: string;
  at: number;
  reply_to?: string;
  kind?: string;
  suggestion_decision?: 'accept' | 'decline';
  suggestion_action?: string;
}

export interface GiftRecord {
  id: string;
  kind: string;
  label: string;
  status?: string;
  destination?: string | null;
}

export interface LandObject {
  id: string;
  type: string;
  anchor: string;
  origin?: string;
  label?: string;
  stored?: boolean;
  grid?: [number, number];
  turns?: number;
  request_id?: string;
  event_id?: string;
}

export type FurnishingTarget = { grid: [number, number] } | { anchor: string };

export interface FurnishingEdit {
  action: 'place' | 'store';
  kind: string;
  object_id?: string;
  revision?: string;
  target?: FurnishingTarget;
  turns?: number;
}

export interface CourtyardLayoutItem {
  id: string;
  kind?: string;
  type?: string;
  label: string;
  category: string;
  grid: [number, number];
  z_order?: number;
  origin?: string;
  turns?: number;
}

export interface PlacementCatalog {
  anchors: Record<string, string>;
  kinds: Record<string, { label: string; anchors: string[]; preferred?: string }>;
}

export interface RelationshipRecord {
  other_world_id: string;
  other_name: string;
  familiarity: number;
  next_intent?: string;
}

export interface ActiveVisitState {
  status?: string;
  visit_id?: string;
  scheduled_at?: number;
  end_at?: number;
  reason?: string;
  guest?: { world_id?: string; id?: string; name?: string; personality?: string };
}

export interface PlayStyleView {
  mode: 'observe' | 'nurture' | 'interact';
  label: string;
  summary: string;
  available_modes?: Array<{ id: string; label: string; summary: string }>;
  focus_items?: Array<{ title: string; detail: string }>;
}

export interface CourtyardCatalogItem {
  label: string;
  category: string;
  asset_key?: string;
  z_order?: number;
  default_cell?: [number, number];
  zone?: string;
  free_grid?: boolean;
}

export interface CourtyardCatalog {
  grid_size?: [number, number];
  anchor_cells?: Record<string, [number, number]>;
  ground?: {
    outline: [number, number][];
    bounds: [number, number, number, number];
    dynamic_navigation?: boolean;
    cells: { grid: [number, number]; reason: string }[];
  };
  items?: Record<string, CourtyardCatalogItem>;
}

export interface WorldSnapshot {
  world_id: string;
  owner_id?: string;
  access_role?: string;
  character: {
    id: string;
    name: string;
    goal?: string;
    traits?: string[];
    personality?: string;
    personality_label?: string;
    identity_summary?: IdentitySummary;
  };
  land: {
    id: string;
    objects: LandObject[];
    layout?: { items?: CourtyardLayoutItem[] };
  };
  postcards: PostcardRecord[];
  chat_messages?: ChatMessage[];
  gifts: GiftRecord[];
  gift_kinds: Record<string, string>;
  placements: unknown[];
  placement_catalog: PlacementCatalog;
  courtyard_catalog?: CourtyardCatalog;
  events: WorldEventRecord[];
  life: LifeState;
  life_events: WorldEventRecord[];
  return_events: WorldEventRecord[];
  visit_cursor?: { at: number; ids: string[] };
  relationships?: RelationshipRecord[];
  active_visit?: ActiveVisitState | null;
  play_style?: PlayStyleView;
  live_available?: boolean;
  controlled_available?: boolean;
  game_time?: number;
  status?: string;
  error?: string | null;
}

export interface WorldSummary {
  world_id: string;
  owner_id: string;
  name: string;
  personality: string;
  personality_label: string;
}

/** `POST /api/worlds` 的领养响应：外层是归属元数据，内层 `world` 才是可消费的快照。 */
export interface AdoptWorldResponse {
  world_id: string;
  owner_id: string;
  world: WorldSnapshot;
}

export interface PublicPlaceState {
  place?: { id: string; name: string };
  present_fish: Array<{ world_id: string; name: string; personality: string }>;
  encounters: Array<{ id?: string; kind: string; summary: string; at?: number }>;
}

export interface PrivateVisitRecord {
  id: string;
  status: string;
  host_world_id: string;
  guest_world_id: string;
  host_name: string;
  guest_name: string;
  responder_world_id: string;
  reason?: string;
  scheduled_at?: number;
  end_at?: number;
}

export interface DebugAutonomyState {
  game_time?: number;
  local_time?: string;
  remaining_seconds?: number;
  weather?: string;
  activity?: ActivityState | null;
  needs?: Record<string, number>;
  plan?: TodayPlan | null;
  last_replan?: { reason?: string } | null;
  llm_calls_today?: unknown[];
  choices?: Array<{
    selected: string;
    candidates: Array<{
      action: string;
      utility: number;
      attraction: Record<string, number>;
      pullback: Record<string, number>;
    }>;
  }>;
}

export interface ZhihuQuotaItem {
  api_id: string;
  api_name: string;
  total: number;
  used: number;
  remaining: number;
}

export interface ZhihuConnectionStatus {
  connected: boolean;
  player_id?: string;
  masked_hint: string | null;
  connected_at: string | null;
  last_verified_at: string | null;
  quota: ZhihuQuotaItem[];
  api_mode?: string;
  needs_reconnect?: boolean;
  auth_error?: string;
}
