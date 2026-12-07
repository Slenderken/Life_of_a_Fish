import { ManorApi } from '../api/ManorApi';
import { ManorEngine } from '../engine/ManorEngine';
import { LightingMode, QualityLevel, RainLevel, RoofVisibilityMode, WorldSnapshot } from '../types/world';
import { REHEARSAL_LABELS, RehearsalPreset } from '../world/ManorRehearsal';
import { IconName, renderIconSvg } from './IconAtlas';
import { FurnishingMode } from './FurnishingMode';

export type PanelId =
  | 'diary'
  | 'mail'
  | 'chat'
  | 'gift'
  | 'decor'
  | 'bag'
  | 'pond'
  | 'social'
  | 'settings'
  | 'debug';

const WEATHER_LABELS: Record<RainLevel, string> = {
  clear: '晴朗',
  light_rain: '小雨',
  rain: '中雨',
  storm: '暴雨',
};

const ROOF_MODE_META: Record<RoofVisibilityMode, { icon: IconName; label: string; short: string; toast: string }> = {
  auto: { icon: 'roof_auto', label: '屋顶：自动', short: '自动', toast: '屋顶显示：自动（进屋隐藏，出门恢复）' },
  show: { icon: 'roof_show', label: '屋顶：显示', short: '显示', toast: '屋顶显示：始终显示完整屋顶' },
  hide: { icon: 'roof_hide', label: '屋顶：剖面', short: '剖面', toast: '屋顶显示：始终显示室内剖面' },
};

const NEED_LABELS: Record<string, string> = {
  hunger: '饱腹',
  energy: '精力',
  fatigue: '疲惫',
  mood: '心情',
  boredom: '无聊',
  hygiene: '整洁',
  comfort: '舒适',
  curiosity: '好奇',
  social: '社交',
  creativity: '创造',
};

const WINDOW_LABELS: Record<string, string> = {
  morning: '上午',
  noon: '正午',
  afternoon: '午后',
  evening: '傍晚',
  night: '夜间',
  awake: '白天',
  any: '全天',
};

const ORIGIN_LABELS: Record<string, string> = {
  routine: '日常',
  life: '日常',
  long_absence_merged: '离家期间',
  controlled: '排练',
  manor_demo: '演示',
  postcard: '明信片',
  gift: '礼物',
  social: '来访',
};

const STATUS_LABELS: Record<string, string> = {
  active: '进行中',
  completed: '已完成',
  paused: '已暂放',
  local: '自主规划',
  llm: 'AI 规划',
};

const PERSONALITY_OPTIONS = [
  { id: 'explorer', label: '好奇探索', hint: '爱去水边观察鱼群、钓鱼、查外界资料，对新鲜事物充满兴致。' },
  { id: 'craftsman', label: '专注匠心', hint: '做事有条理，偏爱组装火箭、劈柴、种菜和一步步把院子收拾扎实。' },
  { id: 'homebody', label: '慵懒居家', hint: '节奏舒缓，喜欢在屋里看书、认真做饭、荡秋千和晒太阳。' },
  { id: 'social', label: '热络社交', hint: '开朗爱分享，乐意聊天、写随笔、留意新鲜话题。' },
  { id: 'unique', label: '随机独立性格', hint: '为这条小鱼随机生成独一无二的性情、作息与心愿。' },
] as const;

const GIFT_STATUS_LABELS: Record<string, string> = {
  delivered: '已送达 · 还没拆',
  in_use: '已使用',
  collected: '已收藏',
  shelved: '已搁置',
};

function esc(raw: unknown): string {
  return String(raw ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatHkShortTime(unixSec?: number): string {
  if (!unixSec || !Number.isFinite(unixSec)) return '';
  const d = new Date((unixSec + 8 * 3600) * 1000);
  const m = d.getUTCMonth() + 1;
  const day = d.getUTCDate();
  const hh = String(d.getUTCHours()).padStart(2, '0');
  const mm = String(d.getUTCMinutes()).padStart(2, '0');
  return `${m}/${day} ${hh}:${mm}`;
}

export class HudController {
  private readonly root: HTMLElement;
  private readonly engine: ManorEngine;
  private readonly api: ManorApi;

  private hudHidden = false;
  private menuSuppressed = false;
  private activePanel: PanelId | null = null;
  private diaryTab: 'plan' | 'events' | 'web' = 'plan';
  private furnishing: FurnishingMode | null = null;
  private socialTab: 'adopt' | 'plaza' = 'adopt';

  // Form state preserved across background poll refreshes
  private adoptName = '阿探';
  private adoptPersonality: string = PERSONALITY_OPTIONS[0].id;
  private exploreTopic = '';
  private exploreBusy = false;

  private snapshot: WorldSnapshot | null = null;
  private clockText = '--:--';
  private phaseLabel = '午后';
  private hkHour = 14;
  private connected = false;
  private connectionText = '正在连接庄园…';
  private toastTimer: number | null = null;
  private openZhihuConnect?: (opts?: { notice?: string }) => void;

  // DOM refs
  private hudLayer!: HTMLDivElement;
  private restoreBtn!: HTMLButtonElement;
  private toastEl!: HTMLDivElement;
  private backdrop!: HTMLDivElement;
  private sheetTitle!: HTMLDivElement;
  private sheetTabs!: HTMLDivElement;
  private sheetBody!: HTMLDivElement;
  private rehearsalBanner!: HTMLDivElement;
  private rehearsalLabelEl!: HTMLSpanElement;

  private elFishName!: HTMLSpanElement;
  private elMoodTag!: HTMLSpanElement;
  private elClock!: HTMLSpanElement;
  private elWeatherIcon!: HTMLSpanElement;
  private elConnPill!: HTMLSpanElement;
  private elQuestMain!: HTMLSpanElement;
  private elQuestGoal!: HTMLDivElement;
  private elQuestThought!: HTMLDivElement;
  private btnFollow!: HTMLButtonElement;
  private btnRoof!: HTMLButtonElement;
  private badgeDiary!: HTMLSpanElement;
  private badgeMail!: HTMLSpanElement;

  constructor(root: HTMLElement, engine: ManorEngine, api: ManorApi) {
    this.root = root;
    this.engine = engine;
    this.api = api;
    this.mountBaseDom();
    this.bindGlobalShortcuts();

    const params = new URLSearchParams(window.location.search);
    if (params.get('hud') === '0') {
      this.setHudHidden(true);
    }
    const panelParam = params.get('panel') as PanelId | null;
    if (panelParam && ['diary', 'mail', 'chat', 'gift', 'bag', 'pond', 'social', 'settings'].includes(panelParam)) {
      window.setTimeout(() => void this.openPanel(panelParam), 600);
    }
  }

  private isDebugEnabled(): boolean {
    return Boolean(this.snapshot?.controlled_available);
  }

  private characterName(): string {
    return this.snapshot?.character?.name || '小深';
  }

  setZhihuConnectHandler(handler: (opts?: { notice?: string }) => void): void {
    this.openZhihuConnect = handler;
  }

  refreshCurrentPanel(): void {
    if (this.activePanel) {
      this.renderPanelBody();
    }
  }

  private mountBaseDom(): void {
    this.root.innerHTML = `
      <div class="hud-layer" id="hud-layer">
        <div class="hud-top-left">
          <div class="portrait-ring" id="btn-portrait" title="跟随小深">
            <img src="./ui/portrait.png" alt="小深头像" />
          </div>
          <div class="hud-identity">
            <div class="hud-name-row">
              <span class="hud-fish-name" id="hud-fish-name">小深</span>
              <span class="hud-mood-tag" id="hud-mood-tag">午后</span>
            </div>
            <div class="hud-meta-row">
              <span class="hud-weather-icon" id="hud-weather-icon">${renderIconSvg('sun', 17)}</span>
              <span id="hud-clock">连接中…</span>
            </div>
            <span class="hud-conn-pill" id="hud-conn-pill"></span>
          </div>
        </div>

        <div class="hud-top-right">
          <div class="quest-row">
            <span class="quest-main" id="hud-quest-main">在院里歇着</span>
            ${renderIconSvg('star_diamond', 17)}
          </div>
          <div class="quest-goal" id="hud-quest-goal" title="查看手账与心愿">想亲手造一枚小火箭</div>
          <div class="quest-thought" id="hud-quest-thought">先看看院子里的光影，慢慢过今天。</div>
        </div>

        <div class="hud-rail hud-rail-left">
          ${this.railBtn('diary', '手账与网络', 'diary', true)}
          ${this.railBtn('mail', '明信片', 'mail', true)}
          ${this.railBtn('chat', '闲聊', 'chat')}
          ${this.railBtn('gift', '赠礼', 'gift')}
          ${this.railBtn('decor', '布置庄园', 'decor')}
          ${this.railBtn('pond', '庄园鱼塘', 'pond')}
          ${this.railBtn('bag', '背包', 'bag')}
          ${this.railBtn('social', '我的小鱼', 'social')}
        </div>

        <div class="hud-rail hud-rail-right">
          ${this.railBtn('follow', '跟随视角', 'follow')}
          ${this.railBtn('reset', '回到全景', 'reset')}
          ${this.railBtn('roof', '屋顶：自动', 'roof_auto')}
          ${this.railBtn('photo', '拍照留念', 'photo')}
          ${this.railBtn('settings', '设置', 'settings')}
          ${this.railBtn('debug', '自主调试 (F12)', 'debug')}
          ${this.railBtn('hide', '纯净观赏', 'hide')}
        </div>
      </div>

      <div class="rehearsal-banner" id="rehearsal-banner">
        <span>排练展示中：</span>
        <strong id="rehearsal-label"></strong>
        <button class="rehearsal-exit" id="btn-rehearsal-exit" type="button">返回实时庄园</button>
      </div>

      <button class="hud-restore-btn" id="hud-restore-btn" type="button" title="显示界面">
        ${renderIconSvg('show', 20)}
      </button>

      <div class="hud-toast" id="hud-toast"></div>

      <div class="journal-backdrop" id="journal-backdrop">
        <div class="journal-sheet" role="dialog" aria-modal="true">
          <div class="journal-header">
            <div class="journal-title" id="journal-title"></div>
            <button class="journal-close" id="journal-close" type="button" title="关闭">
              ${renderIconSvg('close', 20)}
            </button>
          </div>
          <div class="journal-tabs" id="journal-tabs"></div>
          <div class="journal-body" id="journal-body"></div>
        </div>
      </div>
    `;

    this.hudLayer = this.root.querySelector('#hud-layer')!;
    this.restoreBtn = this.root.querySelector('#hud-restore-btn')!;
    this.toastEl = this.root.querySelector('#hud-toast')!;
    this.backdrop = this.root.querySelector('#journal-backdrop')!;
    this.sheetTitle = this.root.querySelector('#journal-title')!;
    this.sheetTabs = this.root.querySelector('#journal-tabs')!;
    this.sheetBody = this.root.querySelector('#journal-body')!;
    this.rehearsalBanner = this.root.querySelector('#rehearsal-banner')!;
    this.rehearsalLabelEl = this.root.querySelector('#rehearsal-label')!;

    this.elFishName = this.root.querySelector('#hud-fish-name')!;
    this.elMoodTag = this.root.querySelector('#hud-mood-tag')!;
    this.elClock = this.root.querySelector('#hud-clock')!;
    this.elWeatherIcon = this.root.querySelector('#hud-weather-icon')!;
    this.elConnPill = this.root.querySelector('#hud-conn-pill')!;
    this.elQuestMain = this.root.querySelector('#hud-quest-main')!;
    this.elQuestGoal = this.root.querySelector('#hud-quest-goal')!;
    this.elQuestThought = this.root.querySelector('#hud-quest-thought')!;
    this.btnFollow = this.root.querySelector('[data-action="follow"]')!;
    this.btnRoof = this.root.querySelector('[data-action="roof"]')!;
    this.badgeDiary = this.root.querySelector('[data-badge="diary"]')!;
    this.badgeMail = this.root.querySelector('[data-badge="mail"]')!;

    this.root.querySelector('#btn-portrait')!.addEventListener('click', () => {
      this.toggleFollow();
    });
    this.elQuestGoal.addEventListener('click', () => {
      void this.openPanel('diary');
    });
    this.root.querySelector('#btn-rehearsal-exit')!.addEventListener('click', () => {
      this.engine.stopRehearsal();
      this.showToast('已返回实时庄园');
    });
    this.restoreBtn.addEventListener('click', () => this.setHudHidden(false));
    this.root.querySelector('#journal-close')!.addEventListener('click', () => this.closePanel());
    this.backdrop.addEventListener('click', (e) => {
      if (e.target === this.backdrop) this.closePanel();
    });

    this.root.querySelectorAll<HTMLButtonElement>('[data-action]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const action = btn.dataset.action!;
        if (action === 'follow') this.toggleFollow();
        else if (action === 'roof') {
          this.cycleRoofMode();
        } else if (action === 'reset') {
          this.engine.stopRehearsal();
          this.engine.resetOverview();
          this.syncFollowButton();
          this.showToast('已回到庄园全景视角');
        } else if (action === 'photo') {
          this.takePhoto();
        } else if (action === 'hide') {
          this.setHudHidden(true);
        } else {
          void this.openPanel(action as PanelId);
        }
      });
    });
  }

  private railBtn(action: string, tip: string, icon: IconName, withBadge = false): string {
    return `
      <button class="hud-icon-btn" type="button" data-action="${action}" aria-label="${tip}"${action === 'debug' ? ' hidden' : ''}>
        ${renderIconSvg(icon, 23)}
        <span class="btn-tip">${tip}</span>
        ${withBadge ? `<span class="hud-badge-dot" data-badge="${action}" style="display:none"></span>` : ''}
      </button>
    `;
  }

  private bindGlobalShortcuts(): void {
    window.addEventListener('keydown', (e) => {
      if (this.activePanel === 'decor' && this.furnishing?.key(e)) {
        e.preventDefault();
        return;
      }
      if (e.key === 'Escape' && this.activePanel) {
        this.closePanel();
        return;
      }
      if (e.key === 'F12') {
        if (!this.isDebugEnabled()) return;
        e.preventDefault();
        if (this.activePanel === 'debug') this.closePanel();
        else void this.openPanel('debug');
      } else if (e.key === 'F10') {
        e.preventDefault();
        if (this.activePanel === 'social') this.closePanel();
        else void this.openPanel('social');
      }
    });
  }

  setHudHidden(hidden: boolean): void {
    this.hudHidden = hidden;
    this.syncHudVisibility();
    if (hidden) this.closePanel();
  }

  setMenuSuppressed(suppressed: boolean): void {
    this.menuSuppressed = suppressed;
    this.syncHudVisibility();
    if (suppressed) this.closePanel();
  }

  private syncHudVisibility(): void {
    const hideLayer = this.hudHidden || this.menuSuppressed;
    this.hudLayer.classList.toggle('hud-hidden', hideLayer);
    this.restoreBtn.classList.toggle('visible', this.hudHidden && !this.menuSuppressed);
    this.rehearsalBanner.style.visibility = this.menuSuppressed ? 'hidden' : '';
  }

  showToast(message: string): void {
    if (!message) return;
    this.toastEl.textContent = message;
    this.toastEl.classList.add('visible');
    if (this.toastTimer !== null) window.clearTimeout(this.toastTimer);
    this.toastTimer = window.setTimeout(() => {
      this.toastEl.classList.remove('visible');
    }, 2800);
  }

  /** 点击访客实体：显示名字与本次来访意图（来意取自当前活跃拜访的 reason）。 */
  /** 点击访客实体：显示名字与本次来访意图。真实来意优先取已授权的当前 active_visit.reason（按 visit_id 对齐），
      社交列表缓存缺时才回退 privateVisits。 */
  showVisitorCard(name: string): void {
    const active = this.snapshot?.active_visit;
    const cachedReason = active?.visit_id
      ? this.api.privateVisits.find((v) => v.id === active.visit_id)?.reason
      : undefined;
    const reason = active?.reason || cachedReason || '来院子里做客';
    this.showToast(`访客 ${name} · 来意：${reason}`);
  }

  onConnectionChange(connected: boolean, label: string): void {
    const changed = this.connected !== connected;
    this.connected = connected;
    if (changed) this.furnishing?.onSnapshot(this.snapshot);
    this.connectionText = label;
    this.elConnPill.textContent = connected ? '' : label;
  }

  onClockTick(hkHour: number, clockText: string, phaseLabel: string): void {
    this.hkHour = hkHour;
    this.clockText = clockText;
    this.phaseLabel = phaseLabel;
    this.updateTopHud();
  }

  onRehearsalChange(preset: RehearsalPreset | null): void {
    if (preset) {
      this.rehearsalLabelEl.textContent = preset.label;
      this.rehearsalBanner.classList.add('visible');
    } else {
      this.rehearsalBanner.classList.remove('visible');
    }
    this.syncFollowButton();
    if (this.activePanel === 'settings') this.renderPanelBody();
  }

  onSnapshot(snapshot: WorldSnapshot): void {
    this.snapshot = snapshot;
    this.furnishing?.onSnapshot(snapshot);
    this.root.querySelector('[data-action="debug"]')?.toggleAttribute('hidden', !snapshot.controlled_available);
    this.updateTopHud();

    // Update subtle unread/return badges
    const hasReturn = (snapshot.return_events?.length ?? 0) > 0;
    this.badgeDiary.style.display = hasReturn ? 'block' : 'none';
    const hasUnreadReply = (snapshot.postcards ?? []).some((p) => p.reply && p.status === 'replied');
    this.badgeMail.style.display = hasUnreadReply ? 'block' : 'none';

    // Refresh open panel ONLY if user is not currently typing in an input/textarea
    if (this.activePanel && this.activePanel !== 'decor') {
      const activeEl = document.activeElement;
      const isEditing =
        activeEl &&
        this.sheetBody.contains(activeEl) &&
        (activeEl.tagName === 'INPUT' || activeEl.tagName === 'TEXTAREA' || activeEl.tagName === 'SELECT');
      if (!isEditing) {
        this.renderPanelBody();
      }
    }
  }

  private updateTopHud(): void {
    const snap = this.snapshot;
    const name = snap?.character?.name || '小深';
    const personality = snap?.character?.personality_label || '';
    this.elFishName.textContent = name;
    this.root.querySelector('#btn-portrait')?.setAttribute('title', `跟随${name}`);
    this.elMoodTag.textContent = personality || this.phaseLabel;

    const weatherLevel = this.engine.weather ? this.engine.weather.targetLevel : 'clear';
    const isNightSky = this.engine.lighting ? this.engine.lighting.currentNightFactor > 0.5 : (this.hkHour < 6 || this.hkHour >= 19.3);
    const weatherIcon: IconName =
      weatherLevel === 'storm'
        ? 'storm'
        : weatherLevel === 'rain' || weatherLevel === 'light_rain'
          ? 'rain'
          : isNightSky
            ? 'moon'
            : 'sun';
    this.elWeatherIcon.innerHTML = renderIconSvg(weatherIcon, 17);
    this.elClock.textContent = `${this.clockText} · ${WEATHER_LABELS[weatherLevel]}`;
    this.elConnPill.textContent = this.connected ? '' : this.connectionText;

    // Top-right floating activity + long-term aspiration + inner thought
    const desc =
      this.engine.activeRehearsal
        ? `排练：${this.engine.activeRehearsal.label}`
        : this.engine.resident?.description || snap?.life?.activity?.label || '在院里歇着';
    this.elQuestMain.textContent = desc;

    const rocket = snap?.life?.manor?.rocket;
    const goals = snap?.life?.autonomy?.goals ?? [];
    const primaryGoal = goals[0];
    if (primaryGoal) {
      const prog =
        typeof primaryGoal.stage === 'number' && typeof primaryGoal.total === 'number'
          ? ` · ${primaryGoal.stage}/${primaryGoal.total}`
          : '';
      this.elQuestGoal.textContent = `${primaryGoal.title}${prog}`;
    } else if (rocket && rocket.status === 'ready') {
      this.elQuestGoal.textContent = '想亲眼看小火箭升空 · 4/4';
    } else if (rocket && rocket.status === 'building') {
      this.elQuestGoal.textContent = `想亲手造一枚小火箭 · ${rocket.stage}/4`;
    } else if (rocket?.status === 'displayed') {
      this.elQuestGoal.textContent = '小火箭已经摆上书架了';
    } else if (snap?.life?.goal?.title) {
      this.elQuestGoal.textContent = snap.life.goal.title;
    } else {
      this.elQuestGoal.textContent = '翻翻手账里的心愿';
    }

    const plan = snap?.life?.autonomy?.today_plan;
    const reason =
      snap?.life?.activity?.reason ||
      plan?.reason ||
      plan?.primary ||
      '先歇一会儿，看看院子里的风。';
    this.elQuestThought.textContent = reason;
  }

  private toggleFollow(): void {
    this.engine.setFollowResident(!this.engine.followResident);
    this.syncFollowButton();
    const name = this.characterName();
    this.showToast(this.engine.followResident ? `镜头已跟随${name}` : '已取消镜头跟随');
  }

  private syncFollowButton(): void {
    this.btnFollow.classList.toggle('active', this.engine.followResident);
  }

  private cycleRoofMode(): void {
    const next = this.engine.cycleRoofMode();
    this.syncRoofButton(next);
    this.showToast(ROOF_MODE_META[next].toast);
  }

  syncRoofButton(mode: RoofVisibilityMode = this.engine.getRoofMode()): void {
    if (!this.btnRoof) return;
    const meta = ROOF_MODE_META[mode];
    this.btnRoof.setAttribute('aria-label', meta.label);
    this.btnRoof.dataset.roofMode = mode;
    this.btnRoof.classList.toggle('active', mode !== 'auto');
    this.btnRoof.innerHTML = `
      ${renderIconSvg(meta.icon, 23)}
      <span class="roof-mode-tag">${meta.short}</span>
      <span class="btn-tip">${meta.label}</span>
    `;
  }

  private takePhoto(): void {
    try {
      const url = this.engine.captureScreenshotDataUrl();
      const a = document.createElement('a');
      a.href = url;
      a.download = `fish-manor-${Date.now()}.png`;
      a.click();
      this.showToast('已保存当前庄园留影');
    } catch {
      this.showToast('拍照失败，请稍后重试');
    }
  }

  async openPanel(id: PanelId): Promise<void> {
    if (id === 'debug' && !this.isDebugEnabled()) {
      return;
    }
    if (id === 'decor') {
      if (this.activePanel === 'decor' || !this.engine.ready) return;
      this.activePanel = id;
      this.backdrop.classList.remove('open');
      this.hudLayer.classList.add('furnishing-active');
      this.furnishing ??= new FurnishingMode(this.root, this.engine, this.api, () => this.closePanel());
      this.furnishing.open(this.snapshot);
      return;
    }
    if (this.activePanel === 'decor') {
      this.closePanel();
      if (this.activePanel === 'decor') return;
    }
    this.activePanel = id;
    this.backdrop.classList.add('open');
    this.highlightRailButton(id);
    if (id === 'social') {
      await this.api.refreshSocialAndWorlds();
    } else if (id === 'debug') {
      await this.api.fetchDebug();
    }
    this.renderPanel();
  }

  closePanel(): void {
    if (this.activePanel === 'decor') {
      if (!this.furnishing?.close()) return;
      this.hudLayer.classList.remove('furnishing-active');
      this.syncFollowButton();
      this.root.querySelector<HTMLButtonElement>('[data-action="decor"]')?.focus({ preventScroll: true });
    }
    this.activePanel = null;
    this.backdrop.classList.remove('open');
    this.highlightRailButton(null);
  }

  private highlightRailButton(id: PanelId | null): void {
    this.root.querySelectorAll<HTMLButtonElement>('[data-action]').forEach((btn) => {
      const act = btn.dataset.action;
      if (act === 'follow') return;
      btn.classList.toggle('active', act === id);
    });
  }

  private renderPanel(): void {
    if (!this.activePanel) return;

    const name = this.characterName();
    const meta: Record<PanelId, { title: string; icon: IconName }> = {
      diary: { title: '庄园手账与真实见闻', icon: 'diary' },
      mail: { title: `给${name}寄明信片`, icon: 'mail' },
      chat: { title: `和${name}闲聊`, icon: 'chat' },
      gift: { title: `给${name}送礼物`, icon: 'gift' },
      decor: { title: '庄园布置', icon: 'decor' },
      pond: { title: '柳泽鱼塘 · 生态养殖', icon: 'pond' },
      bag: { title: '庄园背包与火箭进度', icon: 'bag' },
      social: { title: '我的小鱼', icon: 'social' },
      settings: { title: this.isDebugEnabled() ? '画面、光影与排练展示' : '画面与设置', icon: 'settings' },
      debug: { title: '自主生活调试台 (F12)', icon: 'debug' },
    };

    const m = meta[this.activePanel];
    this.sheetTitle.innerHTML = `${renderIconSvg(m.icon, 21)}<span>${m.title}</span>`;
    this.renderPanelTabs();
    this.renderPanelBody();
  }

  private renderPanelTabs(): void {
    let tabs: Array<{ id: string; label: string; active: boolean; onClick: () => void }> = [];

    if (this.activePanel === 'diary') {
      tabs = [
        { id: 'plan', label: '今日计划与目标', active: this.diaryTab === 'plan', onClick: () => { this.diaryTab = 'plan'; this.renderPanel(); } },
        { id: 'events', label: '生活记录与离线回放', active: this.diaryTab === 'events', onClick: () => { this.diaryTab = 'events'; this.renderPanel(); } },
        { id: 'web', label: '真实互联网探索', active: this.diaryTab === 'web', onClick: () => { this.diaryTab = 'web'; this.renderPanel(); } },
      ];
    } else if (this.activePanel === 'social') {
      tabs = [
        { id: 'adopt', label: '我的小鱼', active: this.socialTab === 'adopt', onClick: () => { this.socialTab = 'adopt'; this.renderPanel(); } },
        { id: 'plaza', label: '社交与地图', active: this.socialTab === 'plaza', onClick: () => { this.socialTab = 'plaza'; this.renderPanel(); } },
      ];
    }

    if (tabs.length === 0) {
      this.sheetTabs.innerHTML = '';
      this.sheetTabs.style.display = 'none';
      return;
    }

    this.sheetTabs.style.display = 'flex';
    this.sheetTabs.innerHTML = tabs
      .map((t) => `<button class="journal-tab ${t.active ? 'active' : ''}" type="button" data-tab="${t.id}">${t.label}</button>`)
      .join('');
    tabs.forEach((t) => {
      this.sheetTabs.querySelector(`[data-tab="${t.id}"]`)?.addEventListener('click', t.onClick);
    });
  }

  private renderPanelBody(): void {
    switch (this.activePanel) {
      case 'diary':
        this.renderDiary();
        break;
      case 'mail':
        this.renderMail();
        break;
      case 'chat':
        this.renderChat();
        break;
      case 'gift':
        this.renderGift();
        break;
      case 'bag':
        this.renderBag();
        break;
      case 'pond':
        this.renderPond();
        break;
      case 'social':
        this.renderSocial();
        break;
      case 'settings':
        this.renderSettings();
        break;
      case 'debug':
        this.renderDebug();
        break;
    }
  }

  // ----------------- 1. Hand-Journal (Plan, Goals, Offline Return, Real Internet Exploration) -----------------

  private renderDiary(): void {
    const snap = this.snapshot;
    if (!snap) {
      this.sheetBody.innerHTML = `<div class="paper-card">正在等待庄园后端返回世界状态…</div>`;
      return;
    }

    if (this.diaryTab === 'plan') {
      const autonomy = snap.life?.autonomy;
      const plan = autonomy?.today_plan;
      const completed = new Set(plan?.completed ?? []);
      const goals = autonomy?.goals ?? [];
      const paused = autonomy?.paused;
      const crossGoal = snap.life?.goal;
      const needs = snap.life?.needs ?? {};

      const entriesHtml = (plan?.entries ?? [])
        .map((e) => {
          const done = completed.has(e.action);
          const winLabel = e.window ? (WINDOW_LABELS[e.window] ?? e.window) : '弹性时段';
          return `<div class="paper-body-text">${done ? '✓' : '·'} ${esc(e.label || e.action)} <span class="paper-meta">（${esc(winLabel)}）</span></div>`;
        })
        .join('');

      const goalsHtml =
        goals.length > 0
          ? goals
              .map((g) => {
                const pct =
                  typeof g.stage === 'number' && typeof g.total === 'number' && g.total > 0
                    ? Math.min(100, Math.round((g.stage / g.total) * 100))
                    : 0;
                const stText = STATUS_LABELS[g.status ?? ''] ?? g.status ?? '进行中';
                return `
                  <div class="paper-card">
                    <div class="paper-card-head">
                      <span class="paper-card-title">${esc(g.title)}</span>
                      <span class="paper-tag">${esc(stText)}${typeof g.stage === 'number' ? ` ${g.stage}/${g.total ?? 4}` : ''}</span>
                    </div>
                    ${typeof g.total === 'number' ? `<div class="progress-track"><div class="progress-fill amber" style="width:${pct}%"></div></div>` : ''}
                  </div>
                `;
              })
              .join('')
          : `<div class="paper-meta">暂无正在推进的长期目标。</div>`;

      const needsHtml = Object.entries(needs)
        .map(([k, v]) => {
          const pct = Math.round(Math.max(0, Math.min(1, Number(v))) * 100);
          return `
            <div>
              <div class="paper-card-head" style="margin-bottom:2px">
                <span class="paper-meta">${esc(NEED_LABELS[k] ?? k)}</span>
                <span class="paper-meta">${pct}%</span>
              </div>
              <div class="progress-track"><div class="progress-fill garden" style="width:${pct}%"></div></div>
            </div>
          `;
        })
        .join('');

      const identity = autonomy?.identity ?? snap.character?.identity_summary;
      const reflection = plan?.reflection;
      const carryover = autonomy?.carryover_intentions ?? [];
      const recentMemories = autonomy?.recent_memories ?? [];

      const identityHtml = identity
        ? `
          <div class="paper-card">
            <div class="paper-card-head">
              <span class="paper-card-title">性情与日常习惯</span>
              <span class="paper-tag">${esc(identity.label || snap.character?.personality_label || '独立个性')}${identity.social_style ? ` · ${esc(identity.social_style)}` : ''}</span>
            </div>
            ${identity.rhythm_label ? `<div class="paper-meta" style="margin-bottom:6px">${esc(identity.rhythm_label)}</div>` : ''}
            ${(identity.innate_tendencies ?? []).slice(0, 3).map((t) => `<div class="paper-body-text">· ${esc(t)}</div>`).join('')}
            ${(identity.learned_traits ?? []).length > 0 ? `<div class="paper-meta" style="margin-top:6px">后天养成：${esc((identity.learned_traits ?? []).join('；'))}</div>` : ''}
            ${(identity.habits ?? []).length > 0 ? `<div class="paper-meta" style="margin-top:4px">日常习惯：${esc((identity.habits ?? []).join('；'))}</div>` : ''}
          </div>
        `
        : '';

      const reflectionHtml = reflection?.reflection
        ? `
          <div class="paper-card">
            <div class="paper-card-head">
              <span class="paper-card-title">今日睡前复盘</span>
              <span class="paper-tag">${esc(reflection.source === 'llm' ? 'AI 复盘' : '自主复盘')}</span>
            </div>
            <div class="paper-quote">${esc(reflection.reflection)}</div>
            ${reflection.goal_assessment ? `<div class="paper-meta" style="margin-top:4px">心愿进展：${esc(reflection.goal_assessment)}</div>` : ''}
          </div>
        `
        : '';

      const memoriesHtml =
        recentMemories.length > 0
          ? `
            <div class="paper-card">
              <div class="paper-card-head">
                <span class="paper-card-title">近期记忆片段</span>
              </div>
              ${recentMemories.slice(0, 4).map((m) => `<div class="paper-body-text">· ${esc(m.summary)}</div>`).join('')}
            </div>
          `
          : '';

      this.sheetBody.innerHTML = `
        <div class="paper-card">
          <div class="paper-card-head">
            <span class="paper-card-title">今日生活计划 ${plan?.day ? `(${esc(plan.day)})` : ''}</span>
            <span class="paper-tag live">${esc(STATUS_LABELS[plan?.source ?? ''] ?? plan?.source ?? '自主规划')}</span>
          </div>
          ${plan?.primary ? `<div class="paper-body-text"><strong>主线：</strong>${esc(plan.primary)}</div>` : ''}
          ${plan?.secondary ? `<div class="paper-body-text"><strong>次线：</strong>${esc(plan.secondary)}</div>` : ''}
          ${plan?.reason ? `<div class="paper-quote">${esc(plan.reason)}</div>` : ''}
          ${plan?.last_replan?.reason ? `<div class="paper-meta" style="margin-top:6px">顺手微调：${esc(plan.last_replan.reason)}</div>` : ''}
          <div style="margin-top:8px">${entriesHtml || '<span class="paper-meta">还没想好今天要忙些什么…</span>'}</div>
          ${paused ? `<div class="paper-quote">先放手边：${esc(paused.label || paused.action)}（已忙过约 ${Math.max(1, Math.round(paused.worked_seconds / 60))} 分钟）</div>` : ''}
          ${carryover.length > 0 ? `<div class="paper-meta" style="margin-top:6px">延续意向：${esc(carryover.map((c) => c.label || c.action).join('、'))}</div>` : ''}
        </div>

        ${reflectionHtml}
        ${identityHtml}

        <div class="paper-card">
          <div class="paper-card-head">
            <span class="paper-card-title">长期目标与跨日心愿</span>
          </div>
          ${goalsHtml}
          ${crossGoal?.title ? `<div class="paper-quote">跨日心愿：${esc(crossGoal.title)} — ${esc(crossGoal.reason || crossGoal.status || '')}</div>` : ''}
        </div>

        ${memoriesHtml}

        <div class="paper-card">
          <div class="paper-card-head">
            <span class="paper-card-title">当前身心状态</span>
            <span class="paper-meta">实时状态</span>
          </div>
          <div class="needs-grid">${needsHtml || '<span class="paper-meta">暂无状态指标</span>'}</div>
        </div>
      `;
      return;
    }

    if (this.diaryTab === 'events') {
      const retEvents = snap.return_events ?? [];
      const lifeEvents = [...(snap.life_events ?? [])].reverse().slice(0, 18);

      const retHtml =
        retEvents.length > 0
          ? `
            <div class="paper-card">
              <div class="paper-card-head">
                <span class="paper-card-title">你不在的时候（离线生活推进）</span>
                <span class="paper-tag">${retEvents.length} 条</span>
              </div>
              ${retEvents
                .map(
                  (ev) => `
                <div class="paper-body-text" style="margin-bottom:6px">
                  · ${esc(ev.summary)} <span class="paper-meta">${formatHkShortTime(ev.occurred_at)}</span>
                </div>
              `
                )
                .join('')}
            </div>
          `
          : '';

      const listHtml =
        lifeEvents.length > 0
          ? lifeEvents
              .map(
                (ev) => `
              <div class="paper-card">
                <div class="paper-card-head">
                  <span class="paper-meta">${formatHkShortTime(ev.occurred_at)} · ${esc(ORIGIN_LABELS[ev.origin ?? ''] ?? ev.origin ?? '日常')}</span>
                </div>
                <div class="paper-body-text">${esc(ev.summary)}</div>
                ${
                  ev.source?.url
                    ? `<div style="margin-top:4px"><a class="link-anchor" href="${esc(ev.source.url)}" target="_blank" rel="noopener noreferrer">${esc(ev.source.title || ev.source.url)}</a></div>`
                    : ''
                }
              </div>
            `
              )
              .join('')
          : `<div class="paper-card"><span class="paper-meta">还没有记录到庄园生活事件。</span></div>`;

      this.sheetBody.innerHTML = retHtml + listHtml;
      return;
    }

    // Real Internet Exploration tab
    const charName = this.characterName();
    const memories = [...(snap.life?.memories ?? [])].reverse().slice(0, 12);
    const interests = snap.life?.interests ?? [];
    const zh = this.api.zhihuStatus;
    const zhConnected = Boolean(zh?.connected);
    const hotQuota = zh?.quota?.find((q) => q.api_id === 'hot_list');
    const searchQuota = zh?.quota?.find((q) => q.api_id === 'zhihu_search');
    const quotaWhisper = [
      hotQuota ? `热榜 ${hotQuota.remaining}/${hotQuota.total}` : '',
      searchQuota ? `搜索 ${searchQuota.remaining}/${searchQuota.total}` : '',
    ]
      .filter(Boolean)
      .join(' · ');

    this.sheetBody.innerHTML = `
      <div class="paper-card">
        <div class="paper-card-head">
          <span class="paper-card-title">知乎书灯 · 个人额度探索</span>
          <span class="paper-tag ${zhConnected ? 'live' : ''}">${zhConnected ? `已点亮 ${esc(zh?.masked_hint || '')}` : '尚未点亮'}</span>
        </div>
        <div class="paper-meta" style="margin-bottom:8px">
          ${
            zhConnected
              ? `${esc(charName)}将使用你的个人知乎开放平台额度直接读取真实知乎内容。${quotaWhisper ? `今日剩余：${esc(quotaWhisper)}` : ''}`
              : `尚未连接你的知乎 Access Secret；点亮知乎书灯后，${esc(charName)}即可用你的个人额度自由阅读知乎讨论。`
          }
        </div>
        <div class="journal-row" style="margin-bottom:8px">
          <input class="journal-input" id="explore-topic-input" style="flex:1" placeholder="输入想让${esc(charName)}去查的词条（留空按兴趣自动探索）" value="${esc(this.exploreTopic)}" />
          ${
            zhConnected
              ? `<button class="journal-btn" id="btn-explore-public" type="button" ${this.exploreBusy ? 'disabled' : ''}>
                  ${renderIconSvg('globe', 16)} ${this.exploreBusy ? '探索知乎中…' : '探索知乎'}
                </button>`
              : `<button class="journal-btn" id="btn-open-zhihu-connect" type="button">
                  点亮知乎书灯
                </button>
                <button class="journal-btn secondary" id="btn-explore-public" type="button" ${this.exploreBusy ? 'disabled' : ''}>
                  ${renderIconSvg('globe', 16)} ${this.exploreBusy ? '检索中…' : '公网百科'}
                </button>`
          }
          ${
            snap.live_available
              ? `<button class="journal-btn secondary" id="btn-explore-live" type="button">触发完整自主探索</button>`
              : ''
          }
        </div>
        ${interests.length > 0 ? `<div class="paper-meta">${esc(charName)}近期兴趣：${interests.map(esc).join(' · ')}</div>` : ''}
      </div>

      ${
        memories.length > 0
          ? memories
              .map(
                (m) => `
              <div class="paper-card">
                <div class="paper-card-head">
                  <span class="paper-card-title">${esc(m.title)}</span>
                  <span class="paper-meta">${formatHkShortTime(m.read_at)}</span>
                </div>
                ${m.excerpt ? `<div class="paper-body-text">${esc(m.excerpt)}</div>` : ''}
                ${m.interpretation ? `<div class="paper-quote">${esc(charName)}笔记：${esc(m.interpretation)}</div>` : ''}
                ${
                  m.url
                    ? `<div style="margin-top:6px"><a class="link-anchor" href="${esc(m.url)}" target="_blank" rel="noopener noreferrer">${esc(m.url)}</a></div>`
                    : ''
                }
              </div>
            `
              )
              .join('')
          : `<div class="paper-card"><span class="paper-meta">${esc(charName)}还没有上网带回新见闻，点上方按钮去看看吧。</span></div>`
      }
    `;

    this.sheetBody.querySelector('#btn-open-zhihu-connect')?.addEventListener('click', () => {
      this.closePanel();
      this.openZhihuConnect?.();
    });

    const topicInput = this.sheetBody.querySelector<HTMLInputElement>('#explore-topic-input');
    topicInput?.addEventListener('input', () => {
      this.exploreTopic = topicInput.value;
    });
    this.sheetBody.querySelector('#btn-explore-public')?.addEventListener('click', async () => {
      if (this.exploreBusy) return;
      this.exploreBusy = true;
      this.renderPanelBody();
      await this.api.explorePublic(this.exploreTopic);
      this.exploreBusy = false;
      this.renderPanelBody();
    });
    this.sheetBody.querySelector('#btn-explore-live')?.addEventListener('click', async () => {
      await this.api.exploreLive();
      this.renderPanelBody();
    });
  }

  // ----------------- 2. Postcards -----------------

  private renderMail(): void {
    const charName = this.characterName();
    const cards = [...(this.snapshot?.postcards ?? [])].reverse();
    this.sheetBody.innerHTML = `
      <div class="paper-card">
        <div class="paper-card-head">
          <span class="paper-card-title">写一张明信片</span>
          <span class="paper-meta">${esc(charName)}会在空闲或查信箱时读到并回信</span>
        </div>
        <textarea class="journal-textarea" id="postcard-input" placeholder="写给${esc(charName)}的一段话…"></textarea>
        <div class="journal-row" style="margin-top:8px; justify-content:flex-end">
          <button class="journal-btn" id="btn-send-postcard" type="button">
            ${renderIconSvg('send', 16)} 寄出明信片
          </button>
        </div>
      </div>

      ${
        cards.length > 0
          ? cards
              .map(
                (p) => `
              <div class="paper-card">
                <div class="paper-card-head">
                  <span class="paper-meta">${formatHkShortTime(p.sent_at)}</span>
                  <span class="paper-tag ${p.reply ? 'live' : ''}">${esc(p.reply ? '已回信' : p.waiting_reason || p.status)}</span>
                </div>
                <div class="paper-body-text">${esc(p.text)}</div>
                ${p.reply ? `<div class="paper-quote">${esc(charName)}回信：${esc(p.reply)}</div>` : ''}
              </div>
            `
              )
              .join('')
          : `<div class="paper-card"><span class="paper-meta">还没有寄出过明信片。</span></div>`
      }
    `;

    this.sheetBody.querySelector('#btn-send-postcard')?.addEventListener('click', async () => {
      const ta = this.sheetBody.querySelector<HTMLTextAreaElement>('#postcard-input');
      const text = ta?.value.trim() ?? '';
      if (!text) return;
      const ok = await this.api.sendPostcard(text);
      if (ok && ta) {
        ta.value = '';
        this.renderPanelBody();
      }
    });
  }

  // ----------------- 3. Server-Persisted Chat -----------------

  private renderChat(): void {
    const messages = this.snapshot?.chat_messages ?? [];
    const char = this.snapshot?.character;
    const name = char?.name || '小深';
    const ident = this.snapshot?.life?.autonomy?.identity ?? char?.identity_summary;
    const personaTag = [ident?.label || char?.personality_label, ident?.social_style].filter(Boolean).join(' · ');
    this.sheetBody.innerHTML = `
      <div class="paper-card">
        ${
          personaTag
            ? `<div class="paper-card-head" style="margin-bottom:8px">
                 <span class="paper-card-title">与 ${esc(name)} 对话</span>
                 <span class="paper-tag">${esc(personaTag)}</span>
               </div>`
            : ''
        }
        <div class="chat-stream" id="chat-stream">
          ${
            messages.length > 0
              ? messages
                  .map(
                    (m) => {
                      const decisionBadge =
                        m.suggestion_decision === 'accept'
                          ? ' · 已采纳建议'
                          : m.suggestion_decision === 'decline'
                            ? ' · 已婉拒建议'
                            : '';
                      return `
                  <div class="chat-bubble ${m.sender === 'player' ? 'player' : 'fish'}">
                    <div>${esc(m.text)}</div>
                    <span class="chat-time">${m.sender === 'player' ? '我' : esc(name)}${decisionBadge} · ${formatHkShortTime(m.at)}</span>
                  </div>
                `;
                    }
                  )
                  .join('')
              : `<div class="paper-meta">和${esc(name)}打个招呼吧，它会按自己的性格与记忆回应你。</div>`
          }
        </div>
        <div class="journal-row" style="margin-top:12px">
          <input class="journal-input" id="chat-input" style="flex:1" placeholder="和${esc(name)}聊聊近况、复盘，或提个活动建议…" />
          <button class="journal-btn" id="btn-send-chat" type="button">
            ${renderIconSvg('send', 16)} 发送
          </button>
        </div>
      </div>
    `;

    const stream = this.sheetBody.querySelector<HTMLDivElement>('#chat-stream');
    if (stream) stream.scrollTop = stream.scrollHeight;

    const submit = async () => {
      const input = this.sheetBody.querySelector<HTMLInputElement>('#chat-input');
      const text = input?.value.trim() ?? '';
      if (!text) return;
      const ok = await this.api.sendChat(text);
      if (ok && input) {
        input.value = '';
        this.renderPanelBody();
      }
    };

    this.sheetBody.querySelector('#btn-send-chat')?.addEventListener('click', () => void submit());
    this.sheetBody.querySelector('#chat-input')?.addEventListener('keydown', (e) => {
      if ((e as KeyboardEvent).key === 'Enter') {
        e.preventDefault();
        void submit();
      }
    });
  }

  // ----------------- 4. Gifts -----------------

  private renderGift(): void {
    const giftKinds = this.snapshot?.gift_kinds ?? {};
    const gifts = [...(this.snapshot?.gifts ?? [])].reverse();
    const charName = this.snapshot?.character?.name ?? '小深';
    const kindButtons = Object.entries(giftKinds)
      .map(
        ([k, label]) => `
        <button class="journal-btn secondary" type="button" data-gift-kind="${esc(k)}" ${this.api.giftSending ? 'disabled' : ''}>
          ${renderIconSvg('gift', 15)} 赠送「${esc(label)}」
        </button>
      `
      )
      .join('');

    this.sheetBody.innerHTML = `
      <div class="paper-card">
        <div class="paper-card-head">
          <span class="paper-card-title">挑选礼物送给${esc(charName)}</span>
          <span class="paper-meta">${esc(charName)}会自主决定如何摆放或珍藏</span>
        </div>
        <div class="journal-row">${kindButtons || '<span class="paper-meta">暂无可赠礼物</span>'}</div>
      </div>

      <div class="paper-card">
        <div class="paper-card-head">
          <span class="paper-card-title">已送出的礼物记录</span>
          <span class="paper-meta">${gifts.length} 件</span>
        </div>
        ${
          gifts.length > 0
            ? gifts
                .map(
                  (g) => {
                    const statusText = GIFT_STATUS_LABELS[g.status ?? ''] ?? g.status ?? '已送达';
                    const place = g.destination ? ` · ${g.destination}` : '';
                    return `
                <div class="setting-row">
                  <span class="setting-label">${esc(g.label)}</span>
                  <span class="paper-tag">${esc(statusText)}${esc(place)}</span>
                </div>
              `;
                  }
                )
                .join('')
            : `<div class="paper-meta">还没有送出礼物。</div>`
        }
      </div>
    `;

    this.sheetBody.querySelectorAll<HTMLButtonElement>('[data-gift-kind]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        // 立即禁用全部赠礼按钮，避免连点；完成后由 renderPanelBody 恢复。
        this.sheetBody.querySelectorAll<HTMLButtonElement>('[data-gift-kind]').forEach((b) => (b.disabled = true));
        await this.api.sendGift(btn.dataset.giftKind!);
        this.renderPanelBody();
      });
    });
  }

  // ----------------- 6. Bag & 5-Stage Rocket Progress -----------------

  private renderBag(): void {
    const snap = this.snapshot;
    const manor = snap?.life?.manor;
    const rocket = manor?.rocket;
    const stage = rocket?.stage ?? 0;
    const statusMap: Record<string, string> = {
      idle: '尚未动工',
      building: '建造中',
      ready: '等待点火发射',
      mailbox: '纪念手办已寄达信箱',
      displayed: '已发射并陈列于阁楼',
    };
    const stageNames = ['01 底座引擎', '02 箭体舱段', '03 尾翼稳定器', '04 观测舷窗', '05 锥形整流罩'];
    const rocketPct = rocket?.status === 'displayed' ? 100 : Math.min(100, Math.round((stage / 4) * 100));

    this.sheetBody.innerHTML = `
      <div class="paper-card">
        <div class="paper-card-head">
          <span class="paper-card-title">FISH-01 自制火箭工程</span>
          <span class="paper-tag live">${esc(statusMap[rocket?.status ?? 'idle'] ?? rocket?.status ?? '筹备中')}</span>
        </div>
        <div class="progress-track"><div class="progress-fill amber" style="width:${rocketPct}%"></div></div>
        <div class="journal-row" style="margin-top:8px">
          ${stageNames
            .map(
              (nm, idx) =>
                `<span class="paper-tag ${Math.min(idx + 1, 4) <= stage || rocket?.status === 'displayed' ? 'live' : ''}">${nm}</span>`
            )
            .join('')}
        </div>
      </div>

      <div class="paper-card">
        <div class="paper-card-head">
          <span class="paper-card-title">庄园物资</span>
        </div>
        <div class="setting-row">
          <span class="setting-label">院子鱼缸中的小鱼</span>
          <span class="paper-tag">${manor?.fish?.length ?? 0} 条</span>
        </div>
        <div class="setting-row">
          <span class="setting-label">壁炉旁劈好的柴火</span>
          <span class="paper-tag">${manor?.firewood ?? 0} 捆</span>
        </div>
        <div class="setting-row">
          <span class="setting-label">庭院菜地状态</span>
          <span class="paper-tag">${manor?.crop && Object.keys(manor.crop).length > 0 ? '已播种照料中' : '空地待耕'}</span>
        </div>
        <div class="setting-row">
          <span class="setting-label">收到的礼物总数</span>
          <span class="paper-tag">${snap?.gifts?.length ?? 0} 件</span>
        </div>
      </div>
    `;
  }

  // ----------------- 6.5 Willowmere Pond (On-Demand Aquaculture Sheet) -----------------

  private renderPond(): void {
    const pond = this.snapshot?.life?.pond;
    if (!pond) {
      this.sheetBody.innerHTML = `<div class="paper-card">正在同步庄园鱼塘状态…</div>`;
      return;
    }

    const total = pond.total ?? pond.fish?.length ?? 0;
    const cap = pond.capacity ?? 30;
    const fedToday = pond.fed_today ?? 0;
    const targetFed = pond.valid_feed_target ?? Math.ceil(total * 0.75);
    const fedPct = total > 0 ? Math.min(100, Math.round((fedToday / total) * 100)) : 0;

    let breedBadge = '';
    let breedDetail = '';
    if (pond.paused) {
      breedBadge = '时间已暂停';
      breedDetail = '世界时间暂停中，鱼塘成长与繁殖暂不推进。';
    } else if (pond.spawn) {
      breedBadge = `${pond.spawn.label}繁殖中`;
      breedDetail = `保持每日有效投喂（≥75% 鱼进食），预计 ${Math.max(1, pond.spawn.days_left)} 个游戏日后孵化新鱼苗。`;
    } else if (total >= cap) {
      breedBadge = '已达容量上限';
      breedDetail = `池塘已满（${total}/${cap} 条），达到上限后不再继续繁殖。`;
    } else if (pond.streak > 0) {
      breedBadge = `连续有效投喂 ${pond.streak} 天`;
      breedDetail = `连续 3 天有效投喂且同种成熟鱼 ≥2 条时，将自然开启繁殖周期。`;
    } else {
      breedBadge = '平稳生长中';
      breedDetail = `今日至少 ${targetFed} 条鱼进食（75%）即计为有效投喂日。`;
    }

    const speciesRows = (pond.species ?? [])
      .map(
        (sp) => `
          <div class="setting-row">
            <span class="setting-label" style="display:flex;align-items:center;gap:8px">
              <span class="pond-species-dot" style="background:${esc(sp.tag)}"></span>
              <strong>${esc(sp.label)}</strong>
              <span class="paper-meta">${esc(sp.name)}</span>
            </span>
            <span class="paper-tag">${sp.count} 条（成熟 ${sp.mature} · 幼鱼 ${sp.juvenile}）</span>
          </div>
        `
      )
      .join('');

    const currentEntry = {
      day: pond.day,
      fed: fedToday,
      total,
      good: pond.well_fed_today,
      isToday: true,
    };
    const recent = [...(pond.history ?? []).slice(-6).map((h) => ({ ...h, isToday: false })), currentEntry];
    const historyBadges = recent
      .map((h) => {
        const cls = h.good ? 'good' : h.fed > 0 ? 'some' : h.isToday ? 'today' : 'miss';
        const label = h.isToday ? '今日' : `第${h.day}日`;
        return `<span class="pond-day-pill ${cls}" title="${esc(label)}：${h.fed}/${h.total} 条进食">${esc(label)} ${h.good ? '✓' : `${h.fed}/${h.total}`}</span>`;
      })
      .join('');

    this.sheetBody.innerHTML = `
      <div class="paper-card">
        <div class="paper-card-head">
          <span class="paper-card-title">鱼群概况 · 第 ${pond.day} 日</span>
          <span class="paper-tag live">${total} / ${cap} 条</span>
        </div>
        <div class="journal-row" style="margin-bottom:8px">
          <span class="paper-tag">成熟鱼 ${pond.mature_count} 条</span>
          <span class="paper-tag">幼鱼 / 鱼苗 ${pond.juvenile_count} 条</span>
          <span class="paper-tag sim">${esc(breedBadge)}</span>
        </div>
        <div class="paper-body-text">${esc(breedDetail)}</div>
        ${pond.last_note ? `<div class="paper-quote">${esc(pond.last_note)}</div>` : ''}
      </div>

      <div class="paper-card">
        <div class="paper-card-head">
          <span class="paper-card-title">今日投喂进度</span>
          <span class="paper-tag ${pond.well_fed_today ? 'live' : ''}">${fedToday} / ${total} 条已进食（需 ≥${targetFed}）</span>
        </div>
        <div class="progress-track"><div class="progress-fill garden" style="width:${fedPct}%"></div></div>
        <div class="pond-history-row">${historyBadges}</div>
        <div class="journal-row" style="margin-top:10px;justify-content:space-between">
          <span class="paper-meta">也可以直接点击池塘水面定点投喂</span>
          <div class="journal-row">
            <button class="journal-btn secondary small" id="btn-pond-focus" type="button">镜头看鱼塘</button>
            <button class="journal-btn small" id="btn-pond-feed" type="button" ${total === 0 || pond.paused ? 'disabled' : ''}>从栈桥投喂</button>
          </div>
        </div>
      </div>

      <div class="paper-card">
        <div class="paper-card-head">
          <span class="paper-card-title">鱼种分布</span>
          <span class="paper-meta">已捕捞入池 ${pond.total_harvested ?? 0} 条</span>
        </div>
        ${speciesRows}
      </div>
    `;

    this.sheetBody.querySelector('#btn-pond-focus')?.addEventListener('click', () => {
      const handle = (window as unknown as Record<string, any>).__FISH_MANOR__;
      handle?.focusPond?.(0.45);
      this.closePanel();
    });

    this.sheetBody.querySelector('#btn-pond-feed')?.addEventListener('click', () => {
      this.engine.pond?.scatterFeed(null, 'player');
      void this.api.feedPond({ scatterOnly: true, source: 'player', silent: true });
      this.showToast('从木栈桥向鱼塘撒下了一份饲料');
      this.closePanel();
    });
  }

  // ----------------- 7. Multi-Fish Adoption, Social Plaza & PlayStyle (P3-P7) -----------------

  private renderSocial(): void {
    const snap = this.snapshot;

    if (this.socialTab === 'adopt') {
      const debugOn = this.isDebugEnabled();
      const worlds = this.api.worlds;
      const adopted = this.api.adoptedWorlds;
      const myFish = adopted[0] ?? null;
      const selectedSpec = PERSONALITY_OPTIONS.find((p) => p.id === this.adoptPersonality) ?? PERSONALITY_OPTIONS[0];
      const ident = snap?.life?.autonomy?.identity ?? snap?.character?.identity_summary;

      const debugIdentityCard = debugOn
        ? `
          <div class="paper-card">
            <div class="paper-card-head">
              <span class="paper-card-title">调试 · 玩家身份与多世界切换</span>
              <span class="paper-meta">当前世界：${esc(this.api.worldId)}</span>
            </div>
            <div class="journal-row" style="margin-bottom:8px">
              ${['local-player', 'alice', 'bob']
                .map(
                  (pid) =>
                    `<button class="journal-btn small ${this.api.playerId === pid ? '' : 'secondary'}" type="button" data-pid="${pid}">${pid}</button>`
                )
                .join('')}
            </div>
            <div class="journal-row">
              ${worlds
                .map(
                  (w) =>
                    `<button class="journal-btn small ${w.world_id === this.api.worldId ? '' : 'secondary'}" type="button" data-wid="${esc(w.world_id)}">${esc(w.name)} · ${esc(w.personality_label || w.personality)}</button>`
                )
                .join('')}
            </div>
          </div>
        `
        : '';

      const adoptOrOwnedCard =
        myFish && !debugOn
          ? `
            <div class="paper-card">
              <div class="paper-card-head">
                <span class="paper-card-title">我的小鱼 · ${esc(myFish.name)}</span>
                <span class="paper-tag live">${esc(myFish.personality_label || myFish.personality)}</span>
              </div>
              ${
                this.api.worldId === myFish.world_id && ident
                  ? `
                    ${ident.rhythm_label ? `<div class="paper-meta" style="margin-bottom:6px">${esc(ident.rhythm_label)}</div>` : ''}
                    ${(ident.innate_tendencies ?? []).slice(0, 3).map((t) => `<div class="paper-body-text">· ${esc(t)}</div>`).join('')}
                  `
                  : `<div class="journal-row" style="margin:8px 0">
                       <button class="journal-btn small" type="button" data-wid="${esc(myFish.world_id)}">回到 ${esc(myFish.name)} 的庄园</button>
                     </div>`
              }
              <div class="paper-quote" style="margin-top:8px">当前版本暂仅支持领养一只小鱼，多鱼领养与联机串门将在后续版本开放。</div>
            </div>
          `
          : `
            <div class="paper-card">
              <div class="paper-card-head">
                <span class="paper-card-title">领养我的小鱼</span>
                <span class="paper-tag">限领养 1 只</span>
              </div>
              <div class="paper-meta" style="margin-bottom:8px">每条小鱼在领养时都会生成独特的先天行为倾向、日常节律与长期心愿，并在生活中慢慢养成自己的习惯。</div>
              <div class="journal-row" style="margin-bottom:8px">
                <input class="journal-input" id="adopt-name-input" style="flex:1" value="${esc(this.adoptName)}" placeholder="给你的小鱼起个名字" />
              </div>
              <div class="journal-row" style="margin-bottom:8px">
                ${PERSONALITY_OPTIONS.map(
                  (p) =>
                    `<button class="journal-btn small ${this.adoptPersonality === p.id ? '' : 'secondary'}" type="button" data-pers="${p.id}">${p.label}</button>`
                ).join('')}
              </div>
              <div class="paper-quote" style="margin-bottom:10px">${esc(selectedSpec.hint)}</div>
              <button class="journal-btn" id="btn-adopt" type="button">确认领养并进入庄园</button>
            </div>
          `;

      this.sheetBody.innerHTML = debugIdentityCard + adoptOrOwnedCard;

      this.sheetBody.querySelectorAll<HTMLButtonElement>('[data-pid]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          await this.api.switchIdentity(btn.dataset.pid!);
          this.renderPanelBody();
        });
      });
      this.sheetBody.querySelectorAll<HTMLButtonElement>('[data-wid]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          await this.api.switchWorld(btn.dataset.wid!);
          this.renderPanelBody();
        });
      });
      const nameInput = this.sheetBody.querySelector<HTMLInputElement>('#adopt-name-input');
      nameInput?.addEventListener('input', () => (this.adoptName = nameInput.value));
      this.sheetBody.querySelectorAll<HTMLButtonElement>('[data-pers]').forEach((btn) => {
        btn.addEventListener('click', () => {
          this.adoptPersonality = btn.dataset.pers!;
          this.renderPanelBody();
        });
      });
      this.sheetBody.querySelector('#btn-adopt')?.addEventListener('click', async () => {
        const ok = await this.api.adoptFish(this.adoptName, this.adoptPersonality);
        if (ok) {
          this.renderPanel();
        }
      });
      return;
    }

    this.sheetBody.innerHTML = `
      <div class="paper-card">
        <div class="paper-card-head">
          <span class="paper-card-title">多鱼社交 · 湖畔广场与庭院拜访</span>
          <span class="paper-tag">暂未开放</span>
        </div>
        <div class="paper-body-text">多条小鱼外出偶遇、建立邻居关系与互相拜访私人庭院等功能正在打磨中，当前版本暂未开放。</div>
      </div>

      <div class="paper-card">
        <div class="paper-card-head">
          <span class="paper-card-title">庄园外部地图</span>
          <span class="paper-tag">暂未开放</span>
        </div>
        <div class="paper-body-text">更多外部景点与地图漫游功能正在筹备中，当前版本请先陪伴小鱼打理这座森林庄园。</div>
      </div>
    `;
  }

  // ----------------- 8. Settings & 6 Unity Rehearsal Presets -----------------

  private renderSettings(): void {
    const diag = this.engine.getDiagnostics();
    const lightModes: Array<{ id: LightingMode; label: string }> = [
      { id: 'live', label: '跟随实时' },
      { id: 'dawn', label: '清晨' },
      { id: 'day', label: '白天' },
      { id: 'dusk', label: '黄昏' },
      { id: 'night', label: '夜晚' },
    ];
    const weatherBtns: Array<{ id: RainLevel | 'sync'; label: string }> = [
      { id: 'sync', label: '同步后端' },
      { id: 'clear', label: '晴' },
      { id: 'light_rain', label: '小雨' },
      { id: 'rain', label: '中雨' },
      { id: 'storm', label: '暴雨' },
    ];
    const qualBtns: Array<{ id: QualityLevel; label: string }> = [
      { id: 'low', label: '低' },
      { id: 'medium', label: '中' },
      { id: 'high', label: '高' },
    ];

    const zh = this.api.zhihuStatus;
    const zhConnected = Boolean(zh?.connected);
    const zhHot = zh?.quota?.find((q) => q.api_id === 'hot_list');
    const zhSearch = zh?.quota?.find((q) => q.api_id === 'zhihu_search');
    const zhQuotaText = [
      zhHot ? `热榜 ${zhHot.remaining}/${zhHot.total}` : '',
      zhSearch ? `搜索 ${zhSearch.remaining}/${zhSearch.total}` : '',
    ]
      .filter(Boolean)
      .join(' · ');

    this.sheetBody.innerHTML = `
      <div class="paper-card">
        <div class="paper-card-head">
          <span class="paper-card-title">知乎书灯 · 个人 API 额度</span>
          <span class="paper-tag ${zhConnected ? 'live' : ''}">${zhConnected ? `已点亮 ${esc(zh?.masked_hint || '')}` : '未连接'}</span>
        </div>
        <div class="paper-meta" style="margin-bottom:8px">
          ${
            zhConnected
              ? `已绑定个人知乎 Access Secret，可直接使用你的开放平台额度探索知乎。${zhQuotaText ? `今日剩余：${esc(zhQuotaText)}` : ''}`
              : '尚未绑定个人知乎 Access Secret，点亮书灯后即可用你的额度自由阅读知乎讨论。'
          }
        </div>
        <div class="journal-row">
          <button class="journal-btn small" type="button" id="btn-settings-zhihu-connect">
            ${zhConnected ? '更换 Access Secret' : '点亮知乎书灯'}
          </button>
          ${
            zhConnected
              ? `<button class="journal-btn secondary small" type="button" id="btn-settings-zhihu-refresh">刷新额度</button>
                 <button class="journal-btn secondary small" type="button" id="btn-settings-zhihu-disconnect">熄灭书灯</button>`
              : ''
          }
        </div>
      </div>

      <div class="paper-card">
        <div class="setting-row">
          <span class="setting-label">画面品质</span>
          <div class="journal-row">
            ${qualBtns
              .map(
                (q) =>
                  `<button class="journal-btn small ${this.engine.quality === q.id ? '' : 'secondary'}" type="button" data-qual="${q.id}">${q.label}</button>`
              )
              .join('')}
          </div>
        </div>

        ${
          this.isDebugEnabled()
            ? `
        <div class="setting-row">
          <span class="setting-label">昼夜光照（调试预览）</span>
          <div class="journal-row">
            ${lightModes
              .map(
                (m) =>
                  `<button class="journal-btn small ${this.engine.lightingMode === m.id ? '' : 'secondary'}" type="button" data-light="${m.id}">${m.label}</button>`
              )
              .join('')}
          </div>
        </div>

        <div class="setting-row">
          <span class="setting-label">天气预览（调试预览）</span>
          <div class="journal-row">
            ${weatherBtns
              .map((w) => {
                const active = w.id === 'sync' ? this.engine.weatherOverride === null : this.engine.weatherOverride === w.id;
                return `<button class="journal-btn small ${active ? '' : 'secondary'}" type="button" data-wpreview="${w.id}">${w.label}</button>`;
              })
              .join('')}
          </div>
        </div>
            `
            : ''
        }

        <div class="setting-row">
          <span class="setting-label">HDR 辉光后处理</span>
          <div class="journal-row">
            <button class="journal-btn small ${diag.postEnabled ? '' : 'secondary'}" type="button" id="btn-toggle-post">
              ${diag.postEnabled ? '已开启' : '已关闭'}
            </button>
          </div>
        </div>
      </div>

      ${
        this.isDebugEnabled()
          ? `
      <div class="paper-card">
        <div class="paper-card-head">
          <span class="paper-card-title">调试 · 动作与场景排练展示</span>
          <span class="paper-meta">不影响服务端真实存档</span>
        </div>
        <div class="journal-row">
          ${REHEARSAL_LABELS.map(
            (label, idx) =>
              `<button class="journal-btn small ${this.engine.activeRehearsal?.index === idx ? '' : 'secondary'}" type="button" data-reh="${idx}">${label}</button>`
          ).join('')}
          ${
            this.engine.activeRehearsal
              ? `<button class="journal-btn small" type="button" id="btn-reh-stop">退出排练</button>`
              : ''
          }
        </div>
      </div>

      <div class="paper-card">
        <div class="paper-card-head">
          <span class="paper-card-title">调试 · 渲染性能诊断</span>
          <span class="paper-meta">${diag.fps} FPS · ${diag.drawCalls} DrawCalls · ${diag.triangles.toLocaleString()} Tris</span>
        </div>
        <div class="paper-meta">
          当前时钟 ${diag.hourOfDay}h · 局部光 ${diag.activeLocalLights} (室${diag.activeCabinLights}/外${diag.activeOutdoorLights}) · 几何体 ${diag.geometries} · 缩放 ${diag.cameraZoom}x
        </div>
      </div>
          `
          : ''
      }
    `;

    this.sheetBody.querySelector('#btn-settings-zhihu-connect')?.addEventListener('click', () => {
      this.closePanel();
      this.openZhihuConnect?.();
    });
    this.sheetBody.querySelector('#btn-settings-zhihu-refresh')?.addEventListener('click', async () => {
      const updated = await this.api.fetchZhihuStatus(true);
      if (updated?.needs_reconnect) {
        this.closePanel();
        this.openZhihuConnect?.({ notice: updated.auth_error || '密钥已失效，请重新连接。' });
        return;
      }
      this.showToast('已刷新知乎今日额度（不消耗业务额度）');
      this.renderPanelBody();
    });
    this.sheetBody.querySelector('#btn-settings-zhihu-disconnect')?.addEventListener('click', async () => {
      await this.api.disconnectZhihu();
      this.renderPanelBody();
    });

    this.sheetBody.querySelectorAll<HTMLButtonElement>('[data-qual]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.engine.setQuality(btn.dataset.qual as QualityLevel);
        this.renderPanelBody();
      });
    });
    this.sheetBody.querySelectorAll<HTMLButtonElement>('[data-light]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.engine.setLightingMode(btn.dataset.light as LightingMode);
        this.renderPanelBody();
      });
    });
    this.sheetBody.querySelectorAll<HTMLButtonElement>('[data-wpreview]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const val = btn.dataset.wpreview!;
        this.engine.setWeatherOverride(val === 'sync' ? null : (val as RainLevel));
        this.renderPanelBody();
      });
    });
    this.sheetBody.querySelector('#btn-toggle-post')?.addEventListener('click', () => {
      this.engine.setPostEnabled(!this.engine.lighting.postEnabled);
      this.renderPanelBody();
    });
    this.sheetBody.querySelectorAll<HTMLButtonElement>('[data-reh]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const idx = Number(btn.dataset.reh);
        this.engine.startRehearsal(idx);
        this.closePanel();
        this.showToast(`排练：${REHEARSAL_LABELS[idx]}`);
      });
    });
    this.sheetBody.querySelector('#btn-reh-stop')?.addEventListener('click', () => {
      this.engine.stopRehearsal();
      this.renderPanelBody();
    });
  }

  // ----------------- 9. F12 Autonomy Debug Drawer -----------------

  private renderDebug(): void {
    const dbg = this.api.debugState;
    const latestChoice = dbg?.choices && dbg.choices.length > 0 ? dbg.choices[dbg.choices.length - 1] : null;
    const candLines = (latestChoice?.candidates ?? [])
      .slice(0, 6)
      .map((c) => {
        const mark = c.action === latestChoice?.selected ? '★' : ' ';
        const attrSum = Object.values(c.attraction ?? {}).reduce((a, b) => a + b, 0);
        const pullSum = Object.values(c.pullback ?? {}).reduce((a, b) => a + b, 0);
        return `${mark} ${c.action.padEnd(18)} U=${c.utility.toFixed(2)}  (A=${attrSum.toFixed(2)} - P=${pullSum.toFixed(2)})`;
      })
      .join('\n');

    this.sheetBody.innerHTML = `
      <div class="paper-card">
        <div class="paper-card-head">
          <span class="paper-card-title">时间与活动控制（需 --controlled 启动后端）</span>
          <button class="journal-btn secondary small" id="btn-dbg-refresh" type="button">刷新</button>
        </div>
        <div class="journal-row" style="margin-bottom:8px">
          <button class="journal-btn small" id="btn-dbg-skip" type="button">跳过当前活动</button>
          <button class="journal-btn secondary small" type="button" data-dbg='{"kind":"advance","seconds":900}'>+15m</button>
          <button class="journal-btn secondary small" type="button" data-dbg='{"kind":"advance","seconds":3600}'>+1h</button>
          <button class="journal-btn secondary small" type="button" data-dbg='{"kind":"advance","seconds":21600}'>+6h（离线推进）</button>
          <button class="journal-btn secondary small" type="button" data-dbg='{"kind":"advance","seconds":86400}'>+1d（跨日）</button>
          ${dbg ? '<button class="journal-btn secondary small" type="button" data-reno="start">生成改造计划</button><button class="journal-btn secondary small" type="button" data-reno="step">推进改造一步</button>' : ''}
        </div>
        <div class="journal-row" style="margin-bottom:8px">
          <button class="journal-btn secondary small" type="button" data-dbg='{"kind":"weather","weather":"clear"}'>后端晴天</button>
          <button class="journal-btn secondary small" type="button" data-dbg='{"kind":"weather","weather":"rain"}'>后端中雨</button>
          <button class="journal-btn secondary small" type="button" data-dbg='{"kind":"weather","weather":"storm"}'>后端暴雨</button>
        </div>
        <div class="journal-row">
          <button class="journal-btn secondary small" type="button" data-dbg='{"kind":"visitor","name":"老友阿海","relationship":0.75}'>触发访客事件</button>
          <button class="journal-btn secondary small" type="button" data-dbg='{"kind":"invitation","name":"邻家小橘","relationship":0.75}'>触发外出邀请</button>
          <button class="journal-btn secondary small" type="button" data-dbg='{"kind":"needs","needs":{"hunger":0.88}}'>设饥饿</button>
          <button class="journal-btn secondary small" type="button" data-dbg='{"kind":"needs","needs":{"fatigue":0.92}}'>设困倦</button>
        </div>
      </div>

      <div class="paper-card">
        <div class="paper-card-head">
          <span class="paper-card-title">实时效用引擎读数 (U = A - P)</span>
          <span class="paper-meta">${esc(dbg?.local_time || '未连接受控调试接口')}</span>
        </div>
        <div class="debug-mono">天气：${esc(dbg?.weather ?? '-')} | 当前活动：${esc(dbg?.activity?.action ?? '-')} | 剩余 ${Math.round(dbg?.remaining_seconds ?? 0)}s
${candLines || '（点击“刷新”或执行一条控制指令查看候选效用排序）'}</div>
      </div>
    `;

    this.sheetBody.querySelectorAll<HTMLButtonElement>('[data-reno]').forEach((button) => {
      button.onclick = async () => {
        await this.api.runRenovation(button.dataset.reno === 'start' ? 'start' : 'step');
      };
    });
    this.sheetBody.querySelector('#btn-dbg-refresh')?.addEventListener('click', async () => {
      await this.api.fetchDebug();
      this.renderPanelBody();
    });
    this.sheetBody.querySelector('#btn-dbg-skip')?.addEventListener('click', async () => {
      const latest = (await this.api.fetchDebug()) ?? this.api.debugState;
      const secs = Math.max(5, Math.ceil(latest?.remaining_seconds ?? 120) + 2);
      await this.api.sendDebug({ kind: 'advance', seconds: secs });
      this.renderPanelBody();
    });
    this.sheetBody.querySelectorAll<HTMLButtonElement>('[data-dbg]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const payload = JSON.parse(btn.dataset.dbg!) as Record<string, unknown>;
        if (payload.kind === 'weather') {
          this.engine.setWeatherOverride(null);
        }
        await this.api.sendDebug(payload);
        this.renderPanelBody();
      });
    });
  }
}
