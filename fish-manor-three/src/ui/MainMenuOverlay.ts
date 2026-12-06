import { renderIconSvg } from './IconAtlas';

export interface MainMenuOverlayOptions {
  root: HTMLElement;
  onEnterManor: () => void;
  onAdoptFish?: () => void;
  onOpenZhihu?: () => void;
}

/**
 * Minimalist left-side main menu overlay styled to match the existing
 * borderless floating JRPG HUD (LXGW WenKai, warm ivory/amber typography,
 * delicate hairlines, zero opaque boxes obscuring the living manor).
 */
export class MainMenuOverlay {
  private readonly el: HTMLDivElement;
  private readonly metaEl: HTMLSpanElement;
  private readonly weatherIconEl: HTMLSpanElement;
  private readonly zhihuBtn: HTMLButtonElement;
  private readonly enterBtn: HTMLButtonElement;
  private readonly adoptBtn: HTMLButtonElement;
  private visible = true;
  private entering = false;

  constructor(opts: MainMenuOverlayOptions) {
    this.el = document.createElement('div');
    this.el.className = 'main-menu-overlay';
    this.el.id = 'main-menu-overlay';
    this.el.setAttribute('role', 'region');
    this.el.setAttribute('aria-label', '主菜单');

    this.el.innerHTML = `
      <div class="main-menu-scrim" aria-hidden="true"></div>
      <div class="main-menu-column">
        <header class="main-menu-header">
          <div class="main-menu-kicker">LIFE OF A FISH</div>
          <h1 class="main-menu-title">鱼生有事</h1>
          <div class="main-menu-rule" aria-hidden="true"></div>
          <div class="main-menu-meta">
            <span class="main-menu-weather-icon" id="main-menu-weather-icon">${renderIconSvg('sun', 15)}</span>
            <span id="main-menu-meta-text">森系庄园 · 正在醒来</span>
          </div>
        </header>

        <nav class="main-menu-nav" aria-label="主菜单操作">
          <button type="button" class="main-menu-item main-menu-item-primary" id="btn-main-menu-adopt">
            <span class="main-menu-item-marker" aria-hidden="true"></span>
            <span class="main-menu-item-label">领养我的小鱼</span>
          </button>
          <button type="button" class="main-menu-item main-menu-item-secondary" id="btn-main-menu-enter">
            <span class="main-menu-item-marker" aria-hidden="true"></span>
            <span class="main-menu-item-label">去看看鱼</span>
          </button>
          <button type="button" class="main-menu-item main-menu-item-secondary" id="btn-main-menu-zhihu">
            <span class="main-menu-item-marker" aria-hidden="true"></span>
            <span class="main-menu-item-label">点亮知乎书灯</span>
          </button>
        </nav>
      </div>
    `;

    opts.root.appendChild(this.el);

    this.metaEl = this.el.querySelector('#main-menu-meta-text')!;
    this.weatherIconEl = this.el.querySelector('#main-menu-weather-icon')!;
    this.enterBtn = this.el.querySelector('#btn-main-menu-enter')!;
    this.adoptBtn = this.el.querySelector('#btn-main-menu-adopt')!;
    this.zhihuBtn = this.el.querySelector('#btn-main-menu-zhihu')!;

    this.adoptBtn.addEventListener('click', () => {
      if (this.entering) return;
      this.entering = true;
      opts.onAdoptFish?.();
    });

    this.enterBtn.addEventListener('click', () => {
      if (this.entering) return;
      this.entering = true;
      opts.onEnterManor();
    });

    this.zhihuBtn.addEventListener('click', () => {
      if (this.entering) return;
      opts.onOpenZhihu?.();
    });
  }

  setVisible(show: boolean): void {
    this.visible = show;
    if (show) this.entering = false;
    this.el.classList.toggle('is-hidden', !show);
    this.el.setAttribute('aria-hidden', show ? 'false' : 'true');
  }

  get isVisible(): boolean {
    return this.visible;
  }

  setClock(hkHour: number, clockText: string, phaseLabel: string, weatherLabel = '晴朗'): void {
    const isNight = hkHour < 6 || hkHour >= 19.3;
    this.weatherIconEl.innerHTML = renderIconSvg(isNight ? 'moon' : 'sun', 15);
    this.metaEl.textContent = `${phaseLabel} · ${clockText} · ${weatherLabel}`;
  }

  setAdoptedFish(name: string | null): void {
    const enterLabel = this.enterBtn.querySelector('.main-menu-item-label');
    if (name) {
      this.adoptBtn.hidden = true;
      this.enterBtn.classList.add('main-menu-item-primary');
      this.enterBtn.classList.remove('main-menu-item-secondary');
      if (enterLabel) enterLabel.textContent = `去看看 ${name}`;
    } else {
      this.adoptBtn.hidden = false;
      this.enterBtn.classList.remove('main-menu-item-primary');
      this.enterBtn.classList.add('main-menu-item-secondary');
      if (enterLabel) enterLabel.textContent = '先逛逛默认庄园';
    }
  }

  setZhihuConnected(connected: boolean): void {
    const label = this.zhihuBtn.querySelector('.main-menu-item-label');
    if (label) {
      label.textContent = connected ? '知乎书灯 · 已点亮' : '点亮知乎书灯';
    }
    this.zhihuBtn.classList.toggle('is-connected', connected);
  }
}
