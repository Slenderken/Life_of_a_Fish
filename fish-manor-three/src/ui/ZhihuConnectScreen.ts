import { ManorApi } from '../api/ManorApi';
import { ZhihuConnectionStatus } from '../types/world';

const ZHIHU_PROFILE_URL = 'https://developer.zhihu.com/profile';

export interface ZhihuConnectScreenOptions {
  api: ManorApi;
  onConnected: (status: ZhihuConnectionStatus) => void;
  onSkip?: () => void;
}

function esc(raw: unknown): string {
  return String(raw ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatQuotaSummary(status: ZhihuConnectionStatus): string {
  const list = status.quota ?? [];
  if (list.length === 0) return '个人额度已就绪';
  const hot = list.find((q) => q.api_id === 'hot_list');
  const search = list.find((q) => q.api_id === 'zhihu_search');
  const parts: string[] = [];
  if (hot) parts.push(`热榜 ${hot.remaining}/${hot.total}`);
  if (search) parts.push(`搜索 ${search.remaining}/${search.total}`);
  if (parts.length > 0) return `今日剩余额度 · ${parts.join(' · ')}`;
  const first = list[0];
  return `今日 ${first.api_name} 剩余 ${first.remaining}/${first.total}`;
}

/**
 * Woodland manor gateway screen for connecting a player's own Zhihu Open Platform
 * Access Secret. Never stores secrets in browser storage, URLs, or logs.
 */
export class ZhihuConnectScreen {
  private readonly api: ManorApi;
  private readonly onConnected: (status: ZhihuConnectionStatus) => void;
  private readonly onSkip?: () => void;

  private overlay: HTMLDivElement | null = null;
  private inputEl: HTMLInputElement | null = null;
  private submitBtn: HTMLButtonElement | null = null;
  private feedbackEl: HTMLDivElement | null = null;
  private cardEl: HTMLDivElement | null = null;
  private awaitingReturn = false;
  private busy = false;
  private isOpen = false;
  private allowClose = false;

  private readonly handleWindowFocus = (): void => {
    if (!this.isOpen || !this.awaitingReturn || this.busy) return;
    this.awaitingReturn = false;
    if (this.inputEl) {
      this.inputEl.focus();
      this.inputEl.classList.add('zhihu-input-welcome');
      window.setTimeout(() => this.inputEl?.classList.remove('zhihu-input-welcome'), 1400);
    }
    this.setFeedback('欢迎回到庄园，直接粘贴（⌘V / Ctrl+V）密钥即可点亮书灯。', 'hint');
  };

  constructor(opts: ZhihuConnectScreenOptions) {
    this.api = opts.api;
    this.onConnected = opts.onConnected;
    this.onSkip = opts.onSkip;
  }

  get visible(): boolean {
    return this.isOpen;
  }

  open(options?: { allowClose?: boolean; notice?: string }): void {
    this.allowClose = Boolean(options?.allowClose);
    if (this.isOpen && this.overlay) {
      if (options?.notice) this.setFeedback(options.notice, 'error');
      this.inputEl?.focus();
      return;
    }

    const overlay = document.createElement('div');
    overlay.className = 'zhihu-gate-overlay';
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-modal', 'true');
    overlay.setAttribute('aria-label', '连接知乎书灯');

    const skipLabel = this.allowClose ? '返回庄园' : '暂不连接，先逛逛庄园';

    overlay.innerHTML = `
      <div class="zhihu-gate-card" id="zhihu-gate-card">
        <div class="zhihu-gate-corner zhihu-gate-corner-tl" aria-hidden="true"></div>
        <div class="zhihu-gate-corner zhihu-gate-corner-tr" aria-hidden="true"></div>
        <div class="zhihu-gate-corner zhihu-gate-corner-bl" aria-hidden="true"></div>
        <div class="zhihu-gate-corner zhihu-gate-corner-br" aria-hidden="true"></div>

        <div class="zhihu-gate-crest" aria-hidden="true">
          <div class="zhihu-lantern-glow"></div>
          <svg viewBox="0 0 64 64" width="52" height="52" fill="none">
            <circle cx="32" cy="32" r="29" stroke="#73513c" stroke-opacity="0.28" stroke-width="1.2" stroke-dasharray="3 3"/>
            <path d="M32 10v6" stroke="#73513c" stroke-width="2" stroke-linecap="round"/>
            <path d="M23 19c0-2 4-3.5 9-3.5s9 1.5 9 3.5v17c0 4.5-4 8-9 8s-9-3.5-9-8V19z" fill="#f7e3b5" stroke="#73513c" stroke-width="1.8"/>
            <path d="M26 28c2.2-2.6 6.2-3.2 9.4-0.8l2.6-1.8v5.4l-2.6-1.8c-3.2 2.4-7.2 1.8-9.4-1z" fill="#354d39"/>
            <circle cx="29.4" cy="27.7" r="0.9" fill="#fffdf5"/>
            <path d="M24 44h16" stroke="#73513c" stroke-width="1.8" stroke-linecap="round"/>
            <path d="M28 48h8" stroke="#8da67d" stroke-width="1.8" stroke-linecap="round"/>
          </svg>
        </div>

        <div class="zhihu-gate-kicker">LIFE OF A FISH · 森系庄园</div>
        <h1 class="zhihu-gate-title">为小深点亮知乎书灯</h1>
        <p class="zhihu-gate-desc">
          接入你自己的知乎开放平台 Access Secret，小深便能用你的个人额度探索真实知乎讨论，并把读到的见闻写进庄园手记。
        </p>

        <div class="zhihu-step-block">
          <button type="button" class="zhihu-open-btn" id="zhihu-open-profile">
            <span class="zhihu-open-btn-icon" aria-hidden="true">
              <svg viewBox="0 0 20 20" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
                <path d="M11 3h6v6"/>
                <path d="M9 11l8-8"/>
                <path d="M16 12v4a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1h4"/>
              </svg>
            </span>
            <span>打开知乎开放平台 · 获取密钥</span>
          </button>
          <div class="zhihu-steps-guide">
            <span><strong>①</strong> 登录知乎</span>
            <span class="zhihu-step-sep">›</span>
            <span><strong>②</strong> 点击「申请新 Access Secret」</span>
            <span class="zhihu-step-sep">›</span>
            <span><strong>③</strong> 复制密钥回到此处</span>
          </div>
        </div>

        <form class="zhihu-secret-form" id="zhihu-secret-form" autocomplete="off">
          <label class="zhihu-input-label" for="zhihu-secret-input">
            粘贴你的 Access Secret
          </label>
          <div class="zhihu-input-wrap">
            <input
              id="zhihu-secret-input"
              class="zhihu-secret-input"
              type="password"
              name="zhihu_access_secret"
              placeholder="在此粘贴你的个人 Access Secret…"
              autocomplete="off"
              autocapitalize="off"
              autocorrect="off"
              spellcheck="false"
              maxlength="512"
            />
            <button type="button" class="zhihu-eye-btn" id="zhihu-eye-toggle" aria-label="显示或隐藏密钥" title="显示/隐藏">
              <svg viewBox="0 0 20 20" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">
                <path d="M1.8 10s3.1-5.5 8.2-5.5S18.2 10 18.2 10s-3.1 5.5-8.2 5.5S1.8 10 1.8 10z"/>
                <circle cx="10" cy="10" r="2.4"/>
              </svg>
            </button>
          </div>

          <div class="zhihu-feedback" id="zhihu-feedback" aria-live="polite"></div>

          <button type="submit" class="zhihu-submit-btn" id="zhihu-submit-btn" disabled>
            <span class="zhihu-submit-label">点亮书灯 · 进入庄园</span>
          </button>
        </form>

        <div class="zhihu-gate-footer">
          <span class="zhihu-privacy-note">密钥仅加密保存于本机服务端，不写入浏览器存储；验证通过官方额度接口，不消耗业务额度。</span>
          <button type="button" class="zhihu-skip-link" id="zhihu-skip-btn">${esc(skipLabel)}</button>
        </div>
      </div>
    `;

    document.body.appendChild(overlay);
    this.overlay = overlay;
    this.cardEl = overlay.querySelector<HTMLDivElement>('#zhihu-gate-card');
    this.inputEl = overlay.querySelector<HTMLInputElement>('#zhihu-secret-input');
    this.submitBtn = overlay.querySelector<HTMLButtonElement>('#zhihu-submit-btn');
    this.feedbackEl = overlay.querySelector<HTMLDivElement>('#zhihu-feedback');
    this.isOpen = true;
    this.busy = false;
    this.awaitingReturn = false;

    const openBtn = overlay.querySelector<HTMLButtonElement>('#zhihu-open-profile');
    const eyeBtn = overlay.querySelector<HTMLButtonElement>('#zhihu-eye-toggle');
    const formEl = overlay.querySelector<HTMLFormElement>('#zhihu-secret-form');
    const skipBtn = overlay.querySelector<HTMLButtonElement>('#zhihu-skip-btn');

    openBtn?.addEventListener('click', () => {
      this.awaitingReturn = true;
      window.open(ZHIHU_PROFILE_URL, '_blank', 'noopener,noreferrer');
      this.setFeedback('已在新标签页打开知乎开放平台，复制 Access Secret 后切回此窗口即可。', 'hint');
    });

    eyeBtn?.addEventListener('click', () => {
      if (!this.inputEl) return;
      const isHidden = this.inputEl.type === 'password';
      this.inputEl.type = isHidden ? 'text' : 'password';
      eyeBtn.classList.toggle('revealed', isHidden);
    });

    this.inputEl?.addEventListener('input', () => {
      const hasValue = Boolean(this.inputEl?.value.trim());
      if (this.submitBtn && !this.busy) {
        this.submitBtn.disabled = !hasValue;
      }
      if (hasValue && this.feedbackEl?.dataset.tone === 'error') {
        this.setFeedback('', 'neutral');
      }
    });

    formEl?.addEventListener('submit', (ev) => {
      ev.preventDefault();
      void this.handleSubmit();
    });

    skipBtn?.addEventListener('click', () => {
      if (this.busy) return;
      this.close();
      this.onSkip?.();
    });

    if (options?.notice) {
      this.setFeedback(options.notice, 'error');
    }

    window.addEventListener('focus', this.handleWindowFocus);
    requestAnimationFrame(() => {
      overlay.classList.add('visible');
    });
  }

  close(): void {
    if (!this.overlay) return;
    window.removeEventListener('focus', this.handleWindowFocus);
    if (this.inputEl) {
      this.inputEl.value = '';
    }
    const target = this.overlay;
    this.overlay = null;
    this.cardEl = null;
    this.inputEl = null;
    this.submitBtn = null;
    this.feedbackEl = null;
    this.isOpen = false;
    this.awaitingReturn = false;
    target.classList.remove('visible');
    window.setTimeout(() => target.remove(), 360);
  }

  private setFeedback(message: string, tone: 'neutral' | 'hint' | 'loading' | 'success' | 'error'): void {
    if (!this.feedbackEl) return;
    this.feedbackEl.textContent = message;
    this.feedbackEl.dataset.tone = tone;
    this.feedbackEl.classList.toggle('visible', Boolean(message));
  }

  private async handleSubmit(): Promise<void> {
    if (this.busy || !this.inputEl || !this.submitBtn) return;
    const raw = this.inputEl.value.trim();
    if (!raw) {
      this.setFeedback('请先粘贴你的知乎 Access Secret。', 'error');
      this.inputEl.focus();
      return;
    }

    this.busy = true;
    this.submitBtn.disabled = true;
    this.inputEl.disabled = true;
    this.cardEl?.classList.add('validating');
    this.submitBtn.innerHTML = `<span class="zhihu-spinner" aria-hidden="true"></span><span>正在轻触额度接口验证…</span>`;
    this.setFeedback('正在通过知乎官方额度接口校验凭证（不消耗业务额度）…', 'loading');

    try {
      const result = await this.api.connectZhihu(raw);
      if (!result.ok || !result.status) {
        this.cardEl?.classList.remove('validating');
        this.busy = false;
        this.inputEl.disabled = false;
        this.submitBtn.disabled = false;
        this.submitBtn.innerHTML = `<span class="zhihu-submit-label">点亮书灯 · 进入庄园</span>`;
        this.setFeedback(result.error || '密钥校验未通过，请核对后重试。', 'error');
        this.inputEl.focus();
        this.inputEl.select();
        return;
      }

      // Immediately wipe secret from DOM input upon successful validation.
      this.inputEl.value = '';
      this.cardEl?.classList.remove('validating');
      this.cardEl?.classList.add('lit');
      this.submitBtn.innerHTML = `<span class="zhihu-submit-label">书灯已点亮 · 正在进入庄园…</span>`;
      this.setFeedback(`连接成功 · ${formatQuotaSummary(result.status)}`, 'success');

      const connectedStatus = result.status;
      window.setTimeout(() => {
        this.close();
        this.onConnected(connectedStatus);
      }, 880);
    } catch {
      this.cardEl?.classList.remove('validating');
      this.busy = false;
      this.inputEl.disabled = false;
      this.submitBtn.disabled = false;
      this.submitBtn.innerHTML = `<span class="zhihu-submit-label">点亮书灯 · 进入庄园</span>`;
      this.setFeedback('网络请求中断，请稍后再试。', 'error');
    }
  }
}
