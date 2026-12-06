import type { ManorApi } from '../api/ManorApi';
import type { ManorEngine } from '../engine/ManorEngine';
import type { FurnishingEdit, FurnishingTarget, LandObject, WorldSnapshot } from '../types/world';
import { FurnishingPreview } from '../world/FurnishingPreview';
import { outdoorFootprintCells, outdoorGridFootprint } from '../world/OutdoorGardenAssets';
import { renderIconSvg } from './IconAtlas';

interface CatalogItem {
  kind: string;
  label: string;
  category?: string;
  cell?: [number, number];
}

const YARD_SUBFILTERS: { id: string; label: string }[] = [
  { id: 'all', label: '全部' },
  { id: 'seating', label: '家具' },
  { id: 'plant', label: '绿植' },
  { id: 'lighting', label: '灯饰' },
  { id: 'decor', label: '造景' },
  { id: 'props', label: '器物' },
];

interface HeldItem {
  item: CatalogItem;
  object?: LandObject;
  turns: number;
  target: FurnishingTarget | null;
}

const sameTarget = (a: FurnishingTarget | null, b: FurnishingTarget | null): boolean =>
  a === b || Boolean(a && b && ('anchor' in a
    ? 'anchor' in b && a.anchor === b.anchor
    : 'grid' in b && a.grid[0] === b.grid[0] && a.grid[1] === b.grid[1]));

const revision = (object: LandObject): string => object.request_id || object.event_id || object.id;
const description = (object: LandObject): FurnishingTarget => object.grid ? { grid: object.grid } : { anchor: object.anchor };

export class FurnishingMode {
  private readonly layer = document.createElement('section');
  private readonly cards: HTMLDivElement;
  private readonly tray: HTMLElement;
  private readonly context: HTMLDivElement;
  private readonly status: HTMLDivElement;
  private readonly controls: HTMLDivElement;
  private readonly undoButton: HTMLButtonElement;
  private readonly placeButton: HTMLButtonElement;
  private readonly subfilterBar: HTMLDivElement;
  private readonly preview: FurnishingPreview;
  private snapshot: WorldSnapshot | null = null;
  private catalog = new Map<string, CatalogItem>();
  private ground = new Map<string, string>();
  private parcelKey = '';
  private occupiedKey = '';
  private previewKey = '';
  private previewTimer: number | undefined;
  private readonly previewReasons = new Map<string, string>();
  private navigationReason = '';
  private yardFilter = 'all';
  private selected: LandObject | null = null;
  private held: HeldItem | null = null;
  private undo: FurnishingEdit | null = null;
  private busy = false;
  private active = false;
  private message = '';
  private catalogKey = '';
  private pointer: { x: number; y: number } | null = null;
  private lastRequest: { key: string; id: string } | null = null;

  constructor(root: HTMLElement, private readonly engine: ManorEngine, private readonly api: ManorApi, close: () => void) {
    this.preview = new FurnishingPreview(engine);
    this.layer.className = 'furnish-mode';
    this.layer.hidden = true;
    this.layer.setAttribute('aria-label', '庄园布置');
    this.layer.innerHTML = `
      <header class="furnish-top">
        <div class="furnish-title">${renderIconSvg('decor')}<h1 class="hud-fish-name">庄园布置</h1></div>
        <div class="furnish-top-actions">
          <div class="furnish-touch-camera">
            <button type="button" class="hud-icon-btn" data-furnish="zoom-in" aria-label="拉近">${renderIconSvg('plus', 20)}</button>
            <button type="button" class="hud-icon-btn" data-furnish="zoom-out" aria-label="拉远">${renderIconSvg('minus', 20)}</button>
          </div>
          <button type="button" class="hud-icon-btn" data-furnish="frame" aria-label="对准当前区域" title="对准当前区域">${renderIconSvg('follow')}</button>
          <button type="button" class="hud-icon-btn" data-furnish="undo" aria-label="撤销上一次布置" title="撤销上一次布置（Ctrl / ⌘ Z）" disabled>${renderIconSvg('reset')}</button>
          <button type="button" class="hud-icon-btn furnish-done" data-furnish="done">${renderIconSvg('check', 21)}<span>完成</span></button>
        </div>
      </header>
      <div class="furnish-context" hidden>
        <strong></strong>
        <button type="button" data-furnish="move">挪动</button>
        <button type="button" data-furnish="turn">旋转</button>
        <button type="button" data-furnish="store">收起</button>
      </div>
      <footer class="furnish-tray">
        <div class="furnish-status-line">
          <div class="furnish-status" role="status" aria-live="polite"></div>
          <div class="furnish-controls" hidden>
            <button type="button" data-furnish="cancel">${renderIconSvg('close', 17)}取消 <kbd>Esc</kbd></button>
            <button type="button" data-furnish="rotate">${renderIconSvg('reset', 17)}旋转 <kbd>R</kbd></button>
            <button type="button" data-furnish="place" class="furnish-place">${renderIconSvg('check', 17)}放下</button>
          </div>
        </div>
        <div class="furnish-shelf">
          <div class="furnish-subfilters" role="group" aria-label="院中家具筛选"></div>
          <div class="furnish-cards-row">
            <button type="button" class="furnish-scroll-btn" data-furnish="scroll-left" aria-label="向左滑动家具栏">&lsaquo;</button>
            <div class="furnish-cards" aria-label="可用家具"></div>
            <button type="button" class="furnish-scroll-btn" data-furnish="scroll-right" aria-label="向右滑动家具栏">&rsaquo;</button>
          </div>
        </div>
      </footer>`;
    root.append(this.layer);
    const button = (action: string) => this.layer.querySelector<HTMLButtonElement>(`[data-furnish="${action}"]`)!;
    this.cards = this.layer.querySelector('.furnish-cards')!;
    this.tray = this.layer.querySelector('.furnish-tray')!;
    this.status = this.layer.querySelector('.furnish-status')!;
    this.controls = this.layer.querySelector('.furnish-controls')!;
    this.context = this.layer.querySelector('.furnish-context')!;
    this.undoButton = button('undo');
    this.placeButton = button('place');
    this.subfilterBar = this.layer.querySelector('.furnish-subfilters')!;
    this.subfilterBar.replaceChildren(...YARD_SUBFILTERS.map((sf) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.dataset.yardFilter = sf.id;
      btn.textContent = sf.label;
      btn.setAttribute('aria-pressed', String(sf.id === this.yardFilter));
      btn.onclick = () => {
        if (this.busy || this.yardFilter === sf.id) return;
        this.yardFilter = sf.id;
        this.cards.scrollLeft = 0;
        this.renderCards();
      };
      return btn;
    }));
    button('done').onclick = close;
    button('frame').onclick = () => this.frameArea();
    button('zoom-in').onclick = () => this.engine.zoomBy(.83);
    button('zoom-out').onclick = () => this.engine.zoomBy(1.2);
    this.undoButton.onclick = () => { if (this.undo) void this.save(this.undo, null, true); };
    button('cancel').onclick = () => this.cancel();
    button('place').onclick = () => this.commit();
    button('move').onclick = () => this.moveSelected();
    button('turn').onclick = () => {
      this.moveSelected();
      this.rotate();
    };
    button('store').onclick = () => this.storeSelected();
    button('rotate').onclick = () => this.rotate();
    button('scroll-left').onclick = () => this.cards.scrollBy({ left: -270, behavior: 'smooth' });
    button('scroll-right').onclick = () => this.cards.scrollBy({ left: 270, behavior: 'smooth' });

    // Translate vertical mouse wheel to smooth horizontal scrolling over the furniture bar
    this.cards.addEventListener('wheel', (e) => {
      if (this.cards.scrollWidth <= this.cards.clientWidth) return;
      e.preventDefault();
      e.stopPropagation();
      const delta = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
      this.cards.scrollLeft += delta;
    }, { passive: false });

    // Click-and-drag horizontal scrolling on the furniture strip
    let stripDragStartX = 0;
    let stripDragStartScroll = 0;
    let stripDragging = false;
    let suppressCardClick = false;
    this.cards.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || this.cards.scrollWidth <= this.cards.clientWidth) return;
      stripDragStartX = e.clientX;
      stripDragStartScroll = this.cards.scrollLeft;
      stripDragging = true;
      suppressCardClick = false;
    });
    window.addEventListener('pointermove', (e) => {
      if (!stripDragging) return;
      const dx = e.clientX - stripDragStartX;
      if (Math.abs(dx) > 6) {
        suppressCardClick = true;
        this.cards.scrollLeft = stripDragStartScroll - dx;
      }
    });
    window.addEventListener('pointerup', () => { stripDragging = false; });
    this.cards.addEventListener('click', (e) => {
      if (suppressCardClick) {
        e.preventDefault();
        e.stopPropagation();
        suppressCardClick = false;
      }
    }, true);
  }

  open(snapshot: WorldSnapshot | null): void {
    this.active = true;
    this.layer.hidden = false;
    this.engine.renderer.domElement.classList.add('furnishing-canvas');
    this.engine.furnishingInput = {
      carrying: () => Boolean(this.held),
      pointer: (e, click) => this.onPointer(e, click),
      leave: () => { this.pointer = null; },
      frame: () => this.onFrame(),
    };
    this.onSnapshot(snapshot);
    this.frameArea();
    this.layer.querySelector<HTMLButtonElement>('[data-furnish="done"]')?.focus({ preventScroll: true });
  }

  close(): boolean {
    if (this.busy) return false;
    this.active = false;
    this.layer.hidden = true;
    this.engine.renderer.domElement.classList.remove('furnishing-canvas', 'furnishing-carry');
    this.engine.furnishingInput = null;
    this.cancel();
    this.select(null);
    this.pointer = null;
    this.undo = null;
    this.message = '';
    this.engine.resetOverview();
    return true;
  }

  onSnapshot(snapshot: WorldSnapshot | null): void {
    if (!this.active) return;
    if (this.snapshot && snapshot?.world_id !== this.snapshot.world_id) {
      this.undo = null;
      this.cancel();
      this.select(null);
    }
    this.snapshot = snapshot;
    const ground = snapshot?.courtyard_catalog?.ground;
    const parcelKey = ground ? JSON.stringify([ground.outline, ground.dynamic_navigation]) : '';
    if (parcelKey !== this.parcelKey) {
      this.parcelKey = parcelKey;
      this.ground = new Map(ground?.cells.map(({ grid, reason }) => [grid.join(','), reason]));
      const blocked = ground?.cells.filter(({ reason }) => reason && !reason.includes('庭院边缘'))
        .map(({ grid }) => grid) ?? [];
      this.preview.setParcel(ground?.outline ?? [], ground?.bounds ?? [0, 0, 7, 5], blocked);
    }
    const occupiedKey = JSON.stringify([snapshot?.world_id, this.objects
      .filter((obj) => obj.grid && !obj.stored).map((obj) => [obj.id, obj.type, obj.grid, obj.turns])]);
    if (occupiedKey !== this.occupiedKey) {
      this.occupiedKey = occupiedKey;
      this.previewReasons.clear();
      this.clearNavigationPreview();
    }
    const garden = snapshot?.courtyard_catalog?.items ?? {};
    const catalog = Object.entries(garden).filter(([, spec]) => spec.free_grid).map(([kind, spec]) => ({
      kind, label: spec.label, category: spec.category, cell: spec.default_cell,
    }));
    this.catalog = new Map(catalog.map((item) => [item.kind, item]));
    if (this.selected) {
      this.selected = this.objects.find((o) => o.id === this.selected?.id && !o.stored) ?? null;
      this.preview.mark(
        this.selected ? this.engine.scenery.furnishingNode(this.selected.id) : undefined,
        this.selected?.type,
        this.selected?.turns ?? 0
      );
    }
    this.renderCards();
    if (this.held) this.updatePreview();
    this.renderContext();
  }

  private get objects(): LandObject[] { return this.snapshot?.land.objects ?? []; }
  private get writable(): boolean {
    return this.api.connected && Boolean(this.snapshot) &&
      (!this.snapshot?.access_role || this.snapshot.access_role === 'owner');
  }

  private renderCards(): void {
    const items = [...this.catalog.values()].filter((item) =>
      this.yardFilter === 'all' || item.category === this.yardFilter
    );
    for (const btn of this.subfilterBar.querySelectorAll<HTMLButtonElement>('button')) {
      btn.setAttribute('aria-pressed', String(btn.dataset.yardFilter === this.yardFilter));
    }
    const key = JSON.stringify([items, this.yardFilter, this.writable, this.selected?.id, this.held?.item.kind,
      items.map((i) => this.objects.find((o) => o.type === i.kind && o.origin === 'player' && !o.stored)?.id)]);
    if (key === this.catalogKey) return;
    this.catalogKey = key;
    const thumbs = this.preview.thumbnails(items.map((item) => item.kind));
    const scroll = this.cards.scrollLeft;
    const focused = (document.activeElement as HTMLElement)?.dataset.furniture;
    this.cards.replaceChildren(...items.map((item) => {
      const onDisplay = this.objects.some((o) => o.type === item.kind && o.origin === 'player' && !o.stored);
      const card = document.createElement('button');
      card.type = 'button';
      card.className = 'furnish-card';
      card.dataset.furniture = item.kind;
      card.ariaLabel = onDisplay ? `${item.label}，已摆放` : item.label;
      card.setAttribute('aria-pressed', String(this.held?.item.kind === item.kind || this.selected?.type === item.kind));
      card.disabled = !this.writable;
      const img = document.createElement('img');
      img.src = thumbs.get(item.kind)!;
      img.alt = '';
      const label = document.createElement('span');
      label.textContent = item.label;
      card.append(img, label);
      if (onDisplay) {
        const badge = document.createElement('span');
        badge.className = 'furnish-on-display';
        badge.innerHTML = renderIconSvg('check', 15);
        badge.title = '已摆放';
        badge.setAttribute('aria-hidden', 'true');
        card.append(badge);
      }
      card.onclick = () => this.choose(item);
      return card;
    }));
    this.cards.scrollLeft = scroll;
    const replacement = [...this.cards.children].find((c) => (c as HTMLElement).dataset.furniture === focused);
    (replacement as HTMLElement | undefined)?.focus({ preventScroll: true });
  }

  private frameArea(): void {
    const outline = this.snapshot?.courtyard_catalog?.ground?.outline ?? [[0, 0], [0, 5], [7, 0], [7, 5]] as [number, number][];
    const points = outline.map((grid) => this.preview.point({ grid }));
    if (this.selected) points.push(this.preview.point(description(this.selected)));
    this.engine.frameFurnishings(points, { top: 80, bottom: this.tray.offsetHeight + 28 });
  }

  private choose(item: CatalogItem): void {
    if (this.busy || !this.writable) return;
    const placed = this.objects.find((o) => o.type === item.kind && o.origin === 'player' && !o.stored);
    if (placed) {
      this.cancel();
      this.select(placed);
      this.frameArea();
    } else {
      this.begin(item);
    }
  }

  private begin(item: CatalogItem, object?: LandObject): void {
    this.message = '';
    this.pointer = null;
    this.selected = null;
    this.preview.mark();
    this.held = { item, object, turns: object?.turns ?? 0, target: object ? description(object) : null };
    this.preview.begin(item.kind, object?.id);
    this.updatePreview();
    this.renderCards();
    this.renderContext();
    this.frameArea();
  }

  private select(object: LandObject | null): void {
    this.selected = object;
    this.message = '';
    this.preview.mark(
      object ? this.engine.scenery.furnishingNode(object.id) : undefined,
      object?.type,
      object?.turns ?? 0
    );
    this.renderCards();
    this.renderContext();
  }

  private moveSelected(): void {
    if (!this.selected || this.busy) return;
    const item = this.catalog.get(this.selected.type);
    if (item) this.begin(item, this.selected);
  }

  private storeSelected(): void {
    const object = this.selected;
    if (!object) return;
    void this.save({ action: 'store', kind: object.type, object_id: object.id, revision: revision(object) }, object);
  }

  private cancel(): void {
    if (this.busy) return;
    const last = this.held?.object;
    this.message = '';
    this.held = null;
    this.pointer = null;
    this.lastRequest = null;
    this.clearNavigationPreview();
    this.preview.clear();
    if (last) this.select(this.objects.find((o) => o.id === last.id && !o.stored) ?? null);
    this.renderCards();
    this.renderContext();
  }

  private rotate(): void {
    if (!this.held || this.busy) return;
    this.held.turns = (this.held.turns + 1) % 4;
    this.message = '';
    this.updatePreview();
  }

  key(e: KeyboardEvent): boolean {
    if (!this.active) return false;
    if (e.key === 'Escape' && (this.held || this.selected)) {
      if (this.held) this.cancel();
      else this.select(null);
      return true;
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z' && this.undo && !this.held) {
      void this.save(this.undo, null, true);
      return true;
    }
    if (!this.held) return false;
    if (e.key.toLowerCase() === 'r') {
      this.rotate();
      return true;
    }
    if (e.key === 'Enter' && !(document.activeElement instanceof HTMLButtonElement)) {
      this.commit();
      return true;
    }
    if (e.key.startsWith('Arrow') && !this.busy) {
      const last = this.held.target;
      const [x, y] = last && 'grid' in last ? last.grid : this.held.item.cell ?? [4, 2];
      const offsets: Record<string, [number, number]> = { ArrowUp: [-1, -1], ArrowDown: [1, 1],
        ArrowLeft: [-1, 1], ArrowRight: [1, -1] };
      const [dx, dy] = last ? offsets[e.key] : [0, 0];
      const [x0, y0, x1, y1] = this.snapshot?.courtyard_catalog?.ground?.bounds ?? [0, 0, 7, 5];
      this.pointer = null;
      this.setTarget({ grid: [Math.max(x0, Math.min(x1, x + dx)), Math.max(y0, Math.min(y1, y + dy))] });
      return true;
    }
    return false;
  }

  private onPointer(event: PointerEvent, click: boolean): void {
    if (this.busy || !this.writable) return;
    if (this.held) {
      const { clientX: x, clientY: y } = event;
      this.pointer = event.pointerType === 'touch' ? null : { x, y };
      this.setTarget(this.preview.gridAt(x, y));
      if (click && event.pointerType !== 'touch') this.commit();
      return;
    }
    if (!click) return;
    const ids = this.objects.filter((o) => !o.stored && this.catalog.has(o.type) &&
      (o.origin === 'player' || o.origin === 'resident_renovation')).map((o) => o.id);
    const id = this.preview.pick(event.clientX, event.clientY, ids);
    this.select(this.objects.find((o) => o.id === id) ?? null);
  }

  private setTarget(target: FurnishingTarget | null): void {
    if (!this.held || sameTarget(target, this.held.target)) return;
    this.held.target = target;
    this.message = '';
    this.updatePreview();
  }

  private blocked(target: FurnishingTarget): string {
    const original = this.held?.object;
    if ('grid' in target) {
      const kind = this.held?.item.kind ?? '';
      const turns = this.held?.turns ?? 0;
      const cells = outdoorFootprintCells(kind, target.grid, turns);
      const origCells = original?.grid
        ? new Set(outdoorFootprintCells(original.type, original.grid, original.turns ?? 0).map((c) => c.join(',')))
        : new Set<string>();
      for (const cell of cells) {
        const key = cell.join(',');
        const reason = this.ground.size ? this.ground.get(key) ?? '这里在庭院边界外' : '';
        if (reason && (reason.includes('石板路') || !origCells.has(key))) return reason;
      }
      const wanted = new Set(cells.map((c) => c.join(',')));
      const occupant = this.objects.find((object) => {
        if (object.stored || object.id === original?.id || !object.grid) return false;
        return outdoorFootprintCells(object.type, object.grid, object.turns ?? 0).some((c) => wanted.has(c.join(',')));
      });
      return occupant ? `这里已有${occupant.label || '一件摆设'}` : '';
    }
    const occupant = this.objects.find((object) => !object.stored && object.id !== original?.id
      && sameTarget(target, description(object)));
    return occupant ? `这里已有${occupant.label || '一件摆设'}` : '';
  }

  private clearNavigationPreview(): void {
    this.previewKey = '';
    this.navigationReason = '';
    window.clearTimeout(this.previewTimer);
    this.previewTimer = undefined;
  }

  private queueNavigationPreview(): void {
    const held = this.held;
    if (!this.writable || !this.snapshot?.courtyard_catalog?.ground?.dynamic_navigation
      || !held?.target || !('grid' in held.target) || this.blocked(held.target)) {
      this.clearNavigationPreview();
      return;
    }
    const { grid } = held.target;
    const actor = this.engine.assets.toLayout(this.engine.resident.position);
    const near = Math.hypot(actor.x - 640 - grid[0] * 56, actor.z + 195 - grid[1] * 48) < 90;
    const key = JSON.stringify([this.occupiedKey, held.item.kind, grid, held.turns, held.object?.id,
      near ? [Math.floor(actor.x / 16), Math.floor(actor.z / 16)] : null]);
    if (key === this.previewKey) return;
    this.clearNavigationPreview();
    this.previewKey = key;
    const cached = this.previewReasons.get(key);
    if (cached !== undefined) {
      this.navigationReason = cached;
      return;
    }
    this.previewTimer = window.setTimeout(async () => {
      this.previewTimer = undefined;
      const reason = await this.api.previewFurnishing(held.item.kind, grid, held.turns, held.object?.id);
      if (reason === undefined || !this.held || this.previewKey !== key) return;
      if (this.previewReasons.size >= 128) this.previewReasons.clear();
      this.previewReasons.set(key, reason);
      this.navigationReason = reason;
      this.updatePreview();
    }, 85);
  }

  private updatePreview(): void {
    if (!this.held) return;
    const { target, turns } = this.held;
    this.queueNavigationPreview();
    this.preview.update(target, turns, Boolean(target && !this.blocked(target) && !this.navigationReason));
    this.renderContext();
  }

  private onFrame(): void {
    if (this.held && this.pointer && !this.busy) {
      this.setTarget(this.preview.gridAt(this.pointer.x, this.pointer.y));
    }
    if (!this.selected || this.held) return;
    const point = this.preview.point(description(this.selected));
    point.y += this.selected.type === 'string_lights' ? .45 : .27;
    const screen = this.preview.screen(point);
    this.context.hidden = !screen.visible;
    if (screen.visible) {
      const halfWidth = this.context.offsetWidth / 2 + 6;
      const x = Math.max(halfWidth, Math.min(innerWidth - halfWidth, screen.x));
      const y = Math.max(94, Math.min(innerHeight - this.tray.offsetHeight - 35, screen.y));
      this.context.style.transform = `translate(${x}px,${y}px) translate(-50%,-100%)`;
    }
  }

  private renderContext(): void {
    const target = this.held?.target;
    const blocked = target ? this.blocked(target) || this.navigationReason : '';
    const span = this.held
      ? outdoorGridFootprint(this.held.item.kind, this.held.turns)
      : [1, 1] as [number, number];
    this.preview.showGrid(this.active, target ?? null, Boolean(blocked), span);
    this.engine.renderer.domElement.classList.toggle('furnishing-carry', Boolean(this.held));
    this.context.hidden = !this.selected || Boolean(this.held);
    this.context.querySelector('strong')!.textContent = this.selected?.label ?? '';
    this.controls.hidden = !this.held;
    this.placeButton.disabled = !target || Boolean(blocked) || this.busy;
    this.undoButton.disabled = !this.undo || Boolean(this.held) || this.busy;
    const text = this.busy ? '正在保存布置…'
      : this.message ? this.message
      : !this.writable ? (this.api.connected ? '正在做客，可以看看这里的布置' : '等待庄园连接…')
      : this.held ? blocked || (target ? this.held.item.label : '把家具移到院里的空地')
      : '';
    this.status.classList.toggle('blocked', Boolean(blocked));
    if (this.status.textContent !== text) this.status.textContent = text;
  }

  private commit(): void {
    if (!this.held || this.busy) return;
    const { target, object, item, turns } = this.held;
    if (!target || this.blocked(target) || this.navigationReason) {
      this.message = target ? this.blocked(target) || this.navigationReason : '这里放不下，试试院里的空地';
      this.renderContext();
      return;
    }
    if (object && sameTarget(target, description(object)) && (object.turns ?? 0) === turns) {
      this.cancel();
      return;
    }
    void this.save({ action: 'place', kind: item.kind, target, turns, object_id: object?.id,
      revision: object ? revision(object) : undefined }, object ?? null);
  }

  private async save(edit: FurnishingEdit, before: LandObject | null, undoing = false): Promise<void> {
    if (this.busy || !this.writable) return;
    const key = JSON.stringify(edit);
    if (this.lastRequest?.key !== key) this.lastRequest = { key, id: globalThis.crypto?.randomUUID?.()
      ?? `${Date.now()}-${Math.random().toString(36).slice(2)}` };
    const request = this.lastRequest;
    this.busy = true;
    this.renderContext();
    const result = await this.api.editFurnishing(edit, request.id);
    this.busy = false;
    if (!result.retry) this.lastRequest = null;
    if (!result.snapshot) {
      this.message = result.error ?? '这次布置还没有保存';
      this.renderContext();
      return;
    }
    const changed = result.snapshot.land.objects.find((o) => o.id === edit.object_id || o.request_id === request.id);
    this.held = null;
    this.pointer = null;
    this.clearNavigationPreview();
    this.preview.clear();
    this.select(null);
    if (changed && !undoing) {
      this.undo = before && !before.stored
        ? { action: 'place', kind: edit.kind, object_id: changed.id, revision: revision(changed),
          target: description(before), turns: before.turns ?? 0 }
        : { action: 'store', kind: edit.kind, object_id: changed.id, revision: revision(changed) };
    } else this.undo = null;
    this.message = undoing ? '已撤销上一次布置' : edit.action === 'store' ? '已收起' : '摆好了';
    this.renderCards();
    this.renderContext();
  }
}
