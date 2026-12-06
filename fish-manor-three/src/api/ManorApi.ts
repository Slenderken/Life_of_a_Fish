import {
  AdoptWorldResponse,
  DebugAutonomyState,
  FurnishingEdit,
  PrivateVisitRecord,
  PublicPlaceState,
  WorldSnapshot,
  WorldSummary,
  ZhihuConnectionStatus,
} from '../types/world';

export interface ApiListeners {
  onSnapshot?: (snapshot: WorldSnapshot, isNewVisit: boolean) => void;
  onConnectionChange?: (connected: boolean, label: string) => void;
  onNotice?: (message: string) => void;
}

function makeRequestId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID().replace(/-/g, '');
  }
  return `${Date.now().toString(16)}${Math.random().toString(16).slice(2, 14)}`;
}

/**
 * Authoritative client for `backend/server.py`.
 * Mirrors Unity's ManorApi.cs + ManorConceptHub.cs with zero mock/hardcoded state:
 * - Polls authoritative server snapshot every 800ms
 * - Supports `?server=` override or same-origin `/api/*`
 * - Preserves `X-Player-Id`, `world_id`, idempotent `request_id`, and `visit_cursor` ack
 * - Exposes postcards, chat, gifts, placements, real internet exploration, P3-P7 multi-world/social/courtyard/playstyle, and F12 debug API
 */
const STORAGE_WORLD_KEY = 'fish_manor_world_id';
const STORAGE_PLAYER_KEY = 'fish_manor_player_id';

export class ManorApi {
  readonly baseUrl: string;
  playerId = 'local-player';
  worldId = 'default';

  connected = false;
  connectionLabel = '正在连接庄园…';
  lastSnapshot: WorldSnapshot | null = null;
  worlds: WorldSummary[] = [];
  publicPlace: PublicPlaceState | null = null;
  privateVisits: PrivateVisitRecord[] = [];
  debugState: DebugAutonomyState | null = null;
  zhihuStatus: ZhihuConnectionStatus | null = null;

  private readonly listeners: ApiListeners;
  private pollTimer: number | null = null;
  private pollingInFlight = false;
  private newVisit = true;
  private acknowledgedCursor = '';
  // 每次切换身份/世界/领养都递增；在途请求完成后比对，丢弃迟到的旧世界响应。
  private worldEpoch = 0;
  private furnishingRevision = 0;
  // 送礼进行中守卫：防止连点重复提交；未知结果（网络中断）保留 request_id 供重试。
  private giftInFlight = false;
  private lastGiftRequest: { kind: string; requestId: string; worldId: string; unresolved: boolean } | null = null;

  constructor(listeners: ApiListeners = {}) {
    this.listeners = listeners;
    const params = new URLSearchParams(window.location.search);
    const supplied = params.get('server')?.trim();
    if (supplied) {
      this.baseUrl = supplied.replace(/\/+$/, '');
    } else if (window.location.protocol === 'file:') {
      this.baseUrl = 'http://127.0.0.1:8774';
    } else {
      this.baseUrl = '';
    }
    try {
      const savedPlayer = window.localStorage.getItem(STORAGE_PLAYER_KEY)?.trim();
      const savedWorld = window.localStorage.getItem(STORAGE_WORLD_KEY)?.trim();
      if (savedPlayer) this.playerId = savedPlayer;
      if (savedWorld) this.worldId = savedWorld;
    } catch {
      // Ignore storage access errors in restricted environments.
    }
  }

  private persistSelection(): void {
    try {
      window.localStorage.setItem(STORAGE_PLAYER_KEY, this.playerId);
      window.localStorage.setItem(STORAGE_WORLD_KEY, this.worldId);
    } catch {
      // Ignore storage write errors.
    }
  }

  get currentCharacterName(): string {
    return this.lastSnapshot?.character?.name || '小深';
  }

  get adoptedWorlds(): WorldSummary[] {
    return this.worlds.filter((w) => w.world_id !== 'default');
  }

  startPolling(intervalMs = 800): void {
    this.stopPolling();
    void this.pollOnce();
    this.pollTimer = window.setInterval(() => {
      void this.pollOnce();
    }, intervalMs);
  }

  stopPolling(): void {
    if (this.pollTimer !== null) {
      window.clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
  }

  private headers(hasJsonBody = false): Record<string, string> {
    const h: Record<string, string> = { 'X-Player-Id': this.playerId };
    if (hasJsonBody) h['Content-Type'] = 'application/json';
    return h;
  }

  private withWorld(path: string): string {
    if (!this.worldId || this.worldId === 'default') return `${this.baseUrl}${path}`;
    const sep = path.includes('?') ? '&' : '?';
    return `${this.baseUrl}${path}${sep}world_id=${encodeURIComponent(this.worldId)}`;
  }

  private bumpWorldEpoch(): void {
    this.worldEpoch += 1;
  }

  private async requestJson<T>(url: string, init?: RequestInit): Promise<{ ok: boolean; status: number; data: T | null; error?: string }> {
    try {
      const res = await fetch(url, init);
      const text = await res.text();
      let parsed: any = null;
      try {
        parsed = text ? JSON.parse(text) : null;
      } catch {
        return { ok: false, status: res.status, data: null, error: '庄园返回了无法读取的数据' };
      }
      if (!res.ok) {
        return {
          ok: false,
          status: res.status,
          data: parsed as T,
          error: parsed?.error || `请求失败 (${res.status})`,
        };
      }
      return { ok: true, status: res.status, data: parsed as T };
    } catch {
      return { ok: false, status: 0, data: null, error: '连接中断 · 正在重连' };
    }
  }

  async pollOnce(): Promise<WorldSnapshot | null> {
    if (this.pollingInFlight) return this.lastSnapshot;
    this.pollingInFlight = true;
    const epoch = this.worldEpoch;
    const requestWorldId = this.worldId;
    const furnishingRevision = this.furnishingRevision;
    try {
      const url =
        requestWorldId === 'default'
          ? `${this.baseUrl}/api/world`
          : `${this.baseUrl}/api/worlds/${encodeURIComponent(requestWorldId)}`;
      const res = await this.requestJson<WorldSnapshot>(url, { headers: this.headers(false) });
      // 切换世界/身份期间旧请求迟到：不覆盖当前界面、不确认错误院子的 visit_cursor。
      if (epoch !== this.worldEpoch || furnishingRevision !== this.furnishingRevision) {
        return this.lastSnapshot;
      }
      if (!res.ok || !res.data || !res.data.character || !res.data.life) {
        // If a saved adopted world no longer exists (e.g. fresh DB), fall back cleanly to default.
        if (requestWorldId !== 'default' && (res.status === 404 || res.status === 403)) {
          this.worldId = 'default';
          this.persistSelection();
          this.bumpWorldEpoch();
          this.pollingInFlight = false;
          return this.pollOnce();
        }
        if (this.connected) {
          this.connected = false;
          this.newVisit = true;
        }
        this.connectionLabel = res.error || '无法连接庄园后端';
        this.listeners.onConnectionChange?.(false, this.connectionLabel);
        return null;
      }

      const snap = res.data;
      this.connected = true;
      this.connectionLabel = '';
      this.lastSnapshot = snap;
      const isNew = this.newVisit;
      this.newVisit = false;
      this.listeners.onConnectionChange?.(true, '');
      this.listeners.onSnapshot?.(snap, isNew);

      // Acknowledge return_events visit cursor identically to Unity's ManorApi.cs
      const ids = (snap.visit_cursor?.ids ?? []).filter((id) => id.length > 0).slice(-256);
      if (ids.length > 0) {
        const body = JSON.stringify({ seen_ids: ids });
        if (body !== this.acknowledgedCursor) {
          const ack = await this.requestJson<WorldSnapshot>(this.withWorld('/api/visits'), {
            method: 'POST',
            headers: this.headers(true),
            body,
          });
          if (ack.ok) {
            this.acknowledgedCursor = body;
          }
        }
      }
      return snap;
    } finally {
      this.pollingInFlight = false;
    }
  }

  private handleMutationResult(
    res: { ok: boolean; data: WorldSnapshot | null; error?: string },
    successNotice: string,
    epoch = this.worldEpoch
  ): boolean {
    if (!res.ok) {
      this.listeners.onNotice?.(res.error || '操作失败');
      return false;
    }
    // 切换世界/身份期间旧请求迟到：操作已在服务端成功，但不再把旧世界快照写进当前界面。
    if (epoch !== this.worldEpoch || (res.data && res.data.world_id && res.data.world_id !== this.worldId)) {
      if (successNotice) this.listeners.onNotice?.(successNotice);
      return true;
    }
    if (res.data && res.data.character && res.data.life) {
      this.lastSnapshot = res.data;
      this.connected = true;
      this.listeners.onSnapshot?.(res.data, false);
    } else {
      void this.pollOnce();
    }
    if (successNotice) this.listeners.onNotice?.(successNotice);
    return true;
  }

  async sendPostcard(text: string): Promise<boolean> {
    const clean = text.trim();
    if (!clean) return false;
    const epoch = this.worldEpoch;
    const res = await this.requestJson<WorldSnapshot>(this.withWorld('/api/postcards'), {
      method: 'POST',
      headers: this.headers(true),
      body: JSON.stringify({ text: clean, request_id: makeRequestId() }),
    });
    return this.handleMutationResult(res, `明信片已寄出，${this.currentCharacterName}稍后会读到`, epoch);
  }

  async sendChat(text: string): Promise<boolean> {
    const clean = text.trim();
    if (!clean) return false;
    const epoch = this.worldEpoch;
    const res = await this.requestJson<WorldSnapshot>(this.withWorld('/api/chat'), {
      method: 'POST',
      headers: this.headers(true),
      body: JSON.stringify({ text: clean, request_id: makeRequestId() }),
    });
    return this.handleMutationResult(res, '', epoch);
  }

  async sendGift(kind: string): Promise<boolean> {
    const clean = kind.trim();
    if (!clean) return false;
    // 禁连点：进行中的送礼请求未结束时不发起第二笔。
    if (this.giftInFlight) {
      this.listeners.onNotice?.('礼物正在送出，请稍候。');
      return false;
    }
    // 网络未知结果重试：上一笔同世界同 kind 且未确认时复用同一 request_id（服务端幂等）。
    let requestId: string;
    if (
      this.lastGiftRequest &&
      this.lastGiftRequest.worldId === this.worldId &&
      this.lastGiftRequest.kind === clean &&
      this.lastGiftRequest.unresolved
    ) {
      requestId = this.lastGiftRequest.requestId;
    } else {
      requestId = makeRequestId();
    }
    this.lastGiftRequest = { kind: clean, requestId, worldId: this.worldId, unresolved: true };
    this.giftInFlight = true;
    const epoch = this.worldEpoch;
    try {
      const res = await this.requestJson<WorldSnapshot>(this.withWorld('/api/gifts'), {
        method: 'POST',
        headers: this.headers(true),
        body: JSON.stringify({ kind: clean, request_id: requestId }),
      });
      if (res.status === 0) {
        // 连接中断：结果未知，保留同 request_id 供重试（服务端按 ID 幂等，不会重复入档）。
        this.listeners.onNotice?.('连接中断 · 正在重连，礼物会按原请求编号重试。');
        return false;
      }
      // 服务器已明确响应（成功或失败），清空未确认标记；下一次明确赠送用新 ID。
      this.lastGiftRequest!.unresolved = false;
      return this.handleMutationResult(res, '礼物已放到院子里', epoch);
    } finally {
      this.giftInFlight = false;
    }
  }

  /** 是否有进行中的送礼请求（供界面禁用赠礼按钮）。 */
  get giftSending(): boolean {
    return this.giftInFlight;
  }



  async feedPond(opts: {
    fedFishIds?: number[];
    rationCount?: number;
    target?: [number, number];
    scatterOnly?: boolean;
    source?: 'player' | 'ai';
    silent?: boolean;
  }): Promise<boolean> {
    const payload: Record<string, unknown> = {
      request_id: makeRequestId(),
      source: opts.source ?? 'player',
    };
    if (opts.fedFishIds !== undefined) payload.fed_fish_ids = opts.fedFishIds;
    if (opts.rationCount !== undefined) payload.ration_count = opts.rationCount;
    if (opts.target !== undefined) payload.target = opts.target;
    if (opts.scatterOnly) payload.scatter_only = true;

    const res = await this.requestJson<WorldSnapshot>(this.withWorld('/api/pond/feed'), {
      method: 'POST',
      headers: this.headers(true),
      body: JSON.stringify(payload),
    });
    return this.handleMutationResult(res, opts.silent ? '' : '已向鱼塘投放饲料');
  }

  async exploreLive(): Promise<boolean> {
    const res = await this.requestJson<WorldSnapshot>(this.withWorld('/api/start'), {
      method: 'POST',
      headers: this.headers(true),
      body: '{}',
    });
    return this.handleMutationResult(res, `${this.currentCharacterName}正在出发探索…`);
  }

  async explorePublic(query?: string): Promise<{ ok: boolean; error?: string }> {
    const res = await this.requestJson<WorldSnapshot>(this.withWorld('/api/explore/public'), {
      method: 'POST',
      headers: this.headers(true),
      body: JSON.stringify({ query: (query ?? '').trim(), request_id: makeRequestId() }),
    });
    if (!res.ok) {
      this.listeners.onNotice?.(res.error || '公开网络探索暂时不可用');
      return { ok: false, error: res.error };
    }
    this.handleMutationResult(res, `${this.currentCharacterName}刚从真实网络带回一条见闻`);
    return { ok: true };
  }

  // ----------------- Zhihu Personal API Connection (Direct Server HTTP) -----------------

  async fetchZhihuStatus(refreshQuota = false): Promise<ZhihuConnectionStatus | null> {
    const suffix = refreshQuota ? '?refresh=1' : '';
    const res = await this.requestJson<ZhihuConnectionStatus>(`${this.baseUrl}/api/zhihu/status${suffix}`, {
      headers: this.headers(false),
    });
    if (res.ok && res.data) {
      this.zhihuStatus = res.data;
      return res.data;
    }
    return null;
  }

  async connectZhihu(accessSecret: string): Promise<{ ok: boolean; status?: ZhihuConnectionStatus; error?: string; kind?: string }> {
    const clean = accessSecret.trim();
    if (!clean) {
      return { ok: false, error: '请先粘贴你的知乎 Access Secret。', kind: 'auth' };
    }
    const res = await this.requestJson<ZhihuConnectionStatus & { error?: string; kind?: string }>(
      `${this.baseUrl}/api/zhihu/connect`,
      {
        method: 'POST',
        headers: this.headers(true),
        body: JSON.stringify({ access_secret: clean }),
      }
    );
    if (!res.ok || !res.data || !res.data.connected) {
      return {
        ok: false,
        error: res.error || res.data?.error || '校验未通过，请核对 Access Secret 后重试。',
        kind: res.data?.kind,
      };
    }
    this.zhihuStatus = res.data;
    return { ok: true, status: res.data };
  }

  async disconnectZhihu(): Promise<boolean> {
    const res = await this.requestJson<ZhihuConnectionStatus>(`${this.baseUrl}/api/zhihu/disconnect`, {
      method: 'POST',
      headers: this.headers(true),
      body: '{}',
    });
    if (!res.ok) {
      this.listeners.onNotice?.(res.error || '断开知乎连接失败');
      return false;
    }
    if (res.data) this.zhihuStatus = res.data;
    this.listeners.onNotice?.('已熄灭知乎书灯并移除本档密钥');
    return true;
  }

  async exploreZhihu(query?: string): Promise<{ ok: boolean; error?: string }> {
    const epoch = this.worldEpoch;
    const res = await this.requestJson<WorldSnapshot>(this.withWorld('/api/zhihu/explore'), {
      method: 'POST',
      headers: this.headers(true),
      body: JSON.stringify({ query: (query ?? '').trim(), request_id: makeRequestId() }),
    });
    if (!res.ok) {
      this.listeners.onNotice?.(res.error || '知乎探索暂时不可用');
      return { ok: false, error: res.error };
    }
    this.handleMutationResult(res, `${this.currentCharacterName}用你的知乎额度带回了一条新见闻`, epoch);
    return { ok: true };
  }

  // ----------------- P3–P7 Multi-World, Social, Courtyard Grid & PlayStyle -----------------

  async refreshSocialAndWorlds(): Promise<void> {
    const epoch = this.worldEpoch;
    const [wRes, pRes, vRes] = await Promise.all([
      this.requestJson<{ worlds?: WorldSummary[] }>(`${this.baseUrl}/api/worlds`, {
        headers: this.headers(false),
      }),
      this.requestJson<PublicPlaceState>(`${this.baseUrl}/api/public/place`, {
        headers: this.headers(false),
      }),
      this.requestJson<{ visits?: PrivateVisitRecord[] }>(this.withWorld('/api/social/visits'), {
        headers: this.headers(false),
      }),
    ]);

    // 切换身份/世界期间旧请求迟到：丢弃旧世界的社交列表，避免列表串到当前界面。
    if (epoch !== this.worldEpoch) return;
    if (wRes.ok && wRes.data?.worlds) this.worlds = wRes.data.worlds;
    if (pRes.ok && pRes.data) this.publicPlace = pRes.data;
    if (vRes.ok && vRes.data?.visits) this.privateVisits = vRes.data.visits;
  }

  async switchIdentity(playerId: string): Promise<void> {
    this.playerId = playerId;
    this.bumpWorldEpoch();
    this.newVisit = true;
    this.acknowledgedCursor = '';
    await this.refreshSocialAndWorlds();
    if (playerId === 'local-player') {
      this.worldId = this.adoptedWorlds[0]?.world_id ?? 'default';
    } else if (this.worlds.length > 0) {
      this.worldId = this.worlds[0].world_id;
    }
    this.persistSelection();
    await this.pollOnce();
    await Promise.all([this.refreshSocialAndWorlds(), this.fetchZhihuStatus()]);
  }

  async switchWorld(worldId: string): Promise<void> {
    this.worldId = worldId;
    this.persistSelection();
    this.bumpWorldEpoch();
    this.newVisit = true;
    this.acknowledgedCursor = '';
    await this.pollOnce();
    await Promise.all([this.refreshSocialAndWorlds(), this.fetchZhihuStatus()]);
  }

  async adoptFish(name: string, personality: string): Promise<boolean> {
    const clean = name.trim();
    if (!clean) return false;
    const epoch = this.worldEpoch;
    const requestPlayerId = this.playerId;
    const res = await this.requestJson<AdoptWorldResponse>(`${this.baseUrl}/api/worlds`, {
      method: 'POST',
      headers: this.headers(true),
      body: JSON.stringify({ name: clean, personality, request_id: makeRequestId() }),
    });
    if (!res.ok || !res.data) {
      this.listeners.onNotice?.(res.error || '领养失败');
      return false;
    }
    // 切换身份或世界期间旧领养响应迟到：不把旧身份下的院子切到当前界面。
    if (epoch !== this.worldEpoch || requestPlayerId !== this.playerId) {
      this.listeners.onNotice?.(`「${clean}」已在原身份下完成领养`);
      return true;
    }
    // 领养响应是 { world_id, owner_id, world }：直接消费内层快照，而不是把外层当裸快照。
    const created = res.data;
    this.worldId = created.world_id || this.worldId;
    this.persistSelection();
    this.bumpWorldEpoch();
    this.newVisit = true;
    this.acknowledgedCursor = '';
    const snap = created.world;
    if (snap && snap.character && snap.life) {
      this.lastSnapshot = snap;
      this.connected = true;
      this.connectionLabel = '';
      this.listeners.onConnectionChange?.(true, '');
      this.listeners.onSnapshot?.(snap, true);
    } else {
      await this.pollOnce();
    }
    this.listeners.onNotice?.(`已领养「${clean}」并进入私人庭院`);
    await this.refreshSocialAndWorlds();
    return true;
  }

  async schedulePublicOuting(worldId?: string): Promise<boolean> {
    const now = Math.floor(this.lastSnapshot?.game_time ?? Date.now() / 1000);
    const res = await this.requestJson<unknown>(this.withWorld('/api/social/outings'), {
      method: 'POST',
      headers: this.headers(true),
      body: JSON.stringify({
        world_id: worldId ?? this.worldId,
        place_id: 'lakeside_plaza',
        start_at: now,
        end_at: now + 1800,
        reason: '去湖畔茶亭散步',
        request_id: makeRequestId(),
      }),
    });
    if (!res.ok) {
      this.listeners.onNotice?.(res.error || '安排外出失败');
      return false;
    }
    this.listeners.onNotice?.('已记录去湖畔茶亭广场的外出意向');
    await Promise.all([this.pollOnce(), this.refreshSocialAndWorlds()]);
    return true;
  }

  async proposeVisit(guestWorldId: string): Promise<boolean> {
    const now = Math.floor(this.lastSnapshot?.game_time ?? Date.now() / 1000);
    const res = await this.requestJson<unknown>(this.withWorld('/api/social/visits/propose'), {
      method: 'POST',
      headers: this.headers(true),
      body: JSON.stringify({
        host_world_id: this.worldId,
        guest_world_id: guestWorldId,
        scheduled_at: now + 5,
        duration: 1800,
        reason: '邀请来院子喝茶',
        request_id: makeRequestId(),
      }),
    });
    if (!res.ok) {
      this.listeners.onNotice?.(res.error || '发出拜访邀约失败');
      return false;
    }
    this.listeners.onNotice?.('已发出私人庭院拜访邀约');
    await Promise.all([this.pollOnce(), this.refreshSocialAndWorlds()]);
    return true;
  }

  async decideVisit(visitId: string, decision: 'accept' | 'decline', reason = ''): Promise<boolean> {
    const res = await this.requestJson<unknown>(this.withWorld('/api/social/visits/decide'), {
      method: 'POST',
      headers: this.headers(true),
      body: JSON.stringify({ visit_id: visitId, decision, reason }),
    });
    if (!res.ok) {
      this.listeners.onNotice?.(res.error || '处理拜访失败');
      return false;
    }
    this.listeners.onNotice?.(decision === 'accept' ? '已同意拜访' : '已婉拒拜访');
    await Promise.all([this.pollOnce(), this.refreshSocialAndWorlds()]);
    return true;
  }

  async revokeVisit(visitId: string): Promise<boolean> {
    const res = await this.requestJson<unknown>(this.withWorld('/api/social/visits/revoke'), {
      method: 'POST',
      headers: this.headers(true),
      body: JSON.stringify({ visit_id: visitId, reason: '临时有事改天再约' }),
    });
    if (!res.ok) {
      this.listeners.onNotice?.(res.error || '撤销拜访失败');
      return false;
    }
    this.listeners.onNotice?.('已撤销拜访同意');
    await Promise.all([this.pollOnce(), this.refreshSocialAndWorlds()]);
    return true;
  }

  async previewFurnishing(kind: string, grid: [number, number], turns: number, objectId?: string): Promise<string | undefined> {
    const epoch = this.worldEpoch;
    const res = await this.requestJson<{ reason: string }>(this.withWorld('/api/furnishings/preview'), {
      method: 'POST',
      headers: this.headers(true),
      body: JSON.stringify({ kind, grid, turns, object_id: objectId }),
    });
    if (res.ok && epoch === this.worldEpoch) return res.data?.reason;
  }

  async editFurnishing(edit: FurnishingEdit, requestId: string): Promise<{ snapshot?: WorldSnapshot; error?: string; retry?: boolean }> {
    const epoch = this.worldEpoch;
    const res = await this.requestJson<WorldSnapshot>(this.withWorld('/api/furnishings'), {
      method: 'POST',
      headers: this.headers(true),
      body: JSON.stringify({ ...edit, request_id: requestId }),
    });
    if (epoch !== this.worldEpoch) return { error: '已经离开当时的庄园' };
    if (!res.ok || !res.data) {
      void this.pollOnce();
      return { error: res.error || '这次布置没有保存', retry: res.status === 0 };
    }
    this.furnishingRevision += 1;
    this.handleMutationResult(res, '', epoch);
    return { snapshot: res.data };
  }

  async runRenovation(action: 'start' | 'step'): Promise<boolean> {
    const epoch = this.worldEpoch;
    const res = await this.requestJson<WorldSnapshot>(this.withWorld('/api/courtyard/renovation'), {
      method: 'POST',
      headers: this.headers(true),
      body: JSON.stringify({ action }),
    });
    return this.handleMutationResult(
      res,
      action === 'start' ? '已生成鱼的自主庭院改造计划' : '已推进下一步庭院改造',
      epoch
    );
  }

  async setPlayStyle(mode: 'observe' | 'nurture' | 'interact'): Promise<boolean> {
    const epoch = this.worldEpoch;
    const res = await this.requestJson<WorldSnapshot>(this.withWorld('/api/playstyle'), {
      method: 'POST',
      headers: this.headers(true),
      body: JSON.stringify({ mode, request_id: makeRequestId() }),
    });
    const labels = { observe: '观察', nurture: '养成', interact: '互动' };
    return this.handleMutationResult(res, `已切换为「${labels[mode]}」偏好`, epoch);
  }

  // ----------------- F12 Autonomy Debug API -----------------

  async fetchDebug(): Promise<DebugAutonomyState | null> {
    const res = await this.requestJson<DebugAutonomyState>(this.withWorld('/api/test/autonomy'), {
      headers: this.headers(false),
    });
    if (res.ok && res.data) {
      this.debugState = res.data;
      return res.data;
    }
    return null;
  }

  async sendDebug(payload: Record<string, unknown>): Promise<DebugAutonomyState | null> {
    const withId = payload.request_id ? payload : { ...payload, request_id: makeRequestId() };
    const res = await this.requestJson<DebugAutonomyState>(this.withWorld('/api/test/autonomy'), {
      method: 'POST',
      headers: this.headers(true),
      body: JSON.stringify(withId),
    });
    if (!res.ok) {
      this.listeners.onNotice?.(res.error || '调试接口不可用（需 --controlled 启动后端）');
      return null;
    }
    this.debugState = res.data;
    await this.pollOnce();
    return res.data;
  }
}
