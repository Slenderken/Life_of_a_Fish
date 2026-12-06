import './styles/main.css';
import { ManorApi } from './api/ManorApi';
import { CameraExperienceMode, ManorEngine } from './engine/ManorEngine';
import { HudController } from './ui/HudController';
import { MainMenuOverlay } from './ui/MainMenuOverlay';
import { ZhihuConnectScreen } from './ui/ZhihuConnectScreen';

async function bootstrap(): Promise<void> {
  const viewport = document.getElementById('viewport');
  const hudRoot = document.getElementById('hud-root');
  if (!viewport || !hudRoot) {
    throw new Error('Missing #viewport or #hud-root mount elements');
  }

  // Lightweight loading curtain
  const curtain = document.createElement('div');
  curtain.className = 'loading-curtain';
  curtain.innerHTML = `
    <div class="loading-title">鱼生有事</div>
    <div class="loading-sub" id="loading-sub">正在唤醒森系庄园…</div>
    <div class="loading-bar-track"><div class="loading-bar-fill" id="loading-bar"></div></div>
  `;
  document.body.appendChild(curtain);
  const loadingSub = curtain.querySelector<HTMLDivElement>('#loading-sub')!;
  const loadingBar = curtain.querySelector<HTMLDivElement>('#loading-bar')!;

  let hud: HudController | null = null;
  let mainMenu: MainMenuOverlay | null = null;
  let apiRef: ManorApi | null = null;

  const WEATHER_SHORT_LABELS: Record<string, string> = {
    clear: '晴朗',
    light_rain: '小雨',
    rain: '中雨',
    storm: '暴雨',
  };

  const syncCameraModeUi = (mode: CameraExperienceMode): void => {
    const inMenu = mode === 'menu';
    const inGameplay = mode === 'gameplay';
    document.body.classList.toggle('menu-camera-active', !inGameplay);
    mainMenu?.setVisible(inMenu);
    hud?.setMenuSuppressed(!inGameplay);
  };

  const engine = new ManorEngine(viewport, {
    onLoadProgress: (pct, label) => {
      loadingBar.style.width = `${Math.max(6, Math.min(100, pct))}%`;
      loadingSub.textContent = label;
    },
    onClockTick: (hkHour, clockText, phaseLabel) => {
      hud?.onClockTick(hkHour, clockText, phaseLabel);
      const weatherCode = engine.weather?.targetLevel ?? 'clear';
      mainMenu?.setClock(hkHour, clockText, phaseLabel, WEATHER_SHORT_LABELS[weatherCode] ?? '晴朗');
    },
    onRehearsalChange: (preset) => {
      hud?.onRehearsalChange(preset);
    },
    onPondFishAte: (fishIds, source) => {
      void apiRef?.feedPond({ fedFishIds: fishIds, source, silent: true });
    },
    onPondPierClicked: () => {
      void hud?.openPanel('pond');
    },
    onPondWaterFed: () => {
      hud?.showToast('向鱼塘水面撒下了一把饲料');
    },
    onVisitorClicked: (name) => {
      hud?.showVisitorCard(name);
    },
    onCameraModeChange: (mode) => {
      syncCameraModeUi(mode);
    },
    onRoofModeChange: (mode) => {
      hud?.syncRoofButton(mode);
    },
  });

  const api = new ManorApi({
    onSnapshot: (snapshot, isNewVisit) => {
      engine.applySnapshot(snapshot, isNewVisit);
      hud?.onSnapshot(snapshot);
      if (snapshot.world_id !== 'default') {
        mainMenu?.setAdoptedFish(snapshot.character?.name || null);
      }
    },
    onConnectionChange: (connected, label) => {
      hud?.onConnectionChange(connected, label);
    },
    onNotice: (msg) => {
      hud?.showToast(msg);
    },
  });
  apiRef = api;

  hud = new HudController(hudRoot, engine, api);
  const zhihuGate = new ZhihuConnectScreen({
    api,
    onConnected: () => {
      mainMenu?.setZhihuConnected(true);
      hud?.showToast(`知乎书灯已点亮，${api.currentCharacterName}现在可以用你的额度探索知乎啦`);
      hud?.refreshCurrentPanel();
      void api.pollOnce();
    },
    onSkip: () => {
      hud?.showToast('已进入庄园，随时可在「设置」或「手记」中点亮知乎书灯');
    },
  });
  hud.setZhihuConnectHandler((opts) => zhihuGate.open({ allowClose: true, notice: opts?.notice }));

  mainMenu = new MainMenuOverlay({
    root: hudRoot,
    onEnterManor: () => {
      engine.enterGameplayFromMenu(2.6);
    },
    onAdoptFish: () => {
      engine.enterGameplayFromMenu(2.2);
      window.setTimeout(() => void hud?.openPanel('social'), 2300);
    },
    onOpenZhihu: () => {
      zhihuGate.open({ allowClose: true });
    },
  });

  try {
    await engine.init();
    hud.syncRoofButton(engine.getRoofMode());
    syncCameraModeUi(engine.cameraMode);
    // Load player's worlds first so returning players auto-enter their adopted fish.
    await api.refreshSocialAndWorlds();
    if (api.worldId === 'default' && api.adoptedWorlds.length > 0) {
      await api.switchWorld(api.adoptedWorlds[0].world_id);
    }
    const [, zhihuStatus] = await Promise.all([api.pollOnce(), api.fetchZhihuStatus()]);
    mainMenu.setAdoptedFish(api.adoptedWorlds[0]?.name ?? null);
    if (zhihuStatus) {
      mainMenu.setZhihuConnected(Boolean(zhihuStatus.connected));
    }
    api.startPolling(800);
    const params = new URLSearchParams(location.search);
    if (params.get('panel') === 'decor') void hud.openPanel('decor');

    // Expose API reference for QA diagnostics alongside engine
    const handle = (window as unknown as Record<string, any>).__FISH_MANOR__;
    if (handle) {
      handle.api = api;
      handle.hud = hud;
      handle.mainMenu = mainMenu;
      handle.zhihuGate = zhihuGate;
    }

    curtain.classList.add('hidden');
    window.setTimeout(() => curtain.remove(), 500);

    // Only auto-open the Zhihu gateway immediately when bypassing the main menu or explicitly requested via ?connect=1
    const forceConnect = params.get('connect') === '1';
    const suppressGate = params.get('hud') === '0' && !forceConnect;
    if (!suppressGate && (forceConnect || (engine.cameraMode === 'gameplay' && zhihuStatus && !zhihuStatus.connected))) {
      zhihuGate.open({ allowClose: false });
    }
  } catch (err) {
    console.error('[Life of a Fish] Bootstrap failed:', err);
    loadingSub.textContent = `庄园加载遇到问题：${err instanceof Error ? err.message : String(err)}`;
  }
}

void bootstrap();
