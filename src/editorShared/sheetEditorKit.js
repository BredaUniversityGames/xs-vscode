/**
 * Shared webview kit for the xs sprite + animation editors.
 * Plain browser JS (no bundler): exposes everything on window.XsKit.
 */
(function () {
    'use strict';

    const vscode = acquireVsCodeApi();

    // ------------------------------------------------------------------ utils

    const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
    const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

    function isTyping(e) {
        const t = e.target;
        return !!t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable);
    }

    /** Golden-angle hues: colours stay stable when items are added. */
    function colorFor(index, alpha = 1) {
        const hue = (index * 137.508 + 190) % 360;
        return alpha >= 1 ? `hsl(${hue.toFixed(1)} 80% 62%)` : `hsl(${hue.toFixed(1)} 80% 62% / ${alpha})`;
    }

    /** h('div', { class: 'x', onClick: fn, dataset: {...}, style: {...} }, ...children) */
    function h(tag, props, ...children) {
        const el = document.createElement(tag);
        if (props) {
            for (const [k, v] of Object.entries(props)) {
                if (v === undefined || v === null || v === false) {
                    continue;
                }
                if (k === 'class') {
                    el.className = v;
                } else if (k === 'style' && typeof v === 'object') {
                    Object.assign(el.style, v);
                } else if (k === 'dataset') {
                    Object.assign(el.dataset, v);
                } else if (k.startsWith('on') && typeof v === 'function') {
                    el.addEventListener(k.slice(2).toLowerCase(), v);
                } else if (k in el && typeof v !== 'string') {
                    el[k] = v;
                } else {
                    el.setAttribute(k, v === true ? '' : v);
                }
            }
        }
        for (const c of children.flat()) {
            if (c === null || c === undefined || c === false) {
                continue;
            }
            el.append(c instanceof Node ? c : document.createTextNode(String(c)));
        }
        return el;
    }

    const icon = (name, cls = '') => h('span', { class: `codicon codicon-${name} ${cls}`.trim(), 'aria-hidden': 'true' });

    function iconButton({ icon: name, title, onClick, toggle = false, pressed = false, cls = '' }) {
        const b = h('button', {
            class: `icon-btn ${cls}`.trim(),
            title,
            'aria-label': title,
            type: 'button'
        }, icon(name));
        if (toggle) {
            b.setAttribute('aria-pressed', String(!!pressed));
        }
        if (onClick) {
            b.addEventListener('click', onClick);
        }
        return b;
    }

    function button(label, { primary = false, iconName, onClick, title, cls = '' } = {}) {
        return h('button', {
            class: `btn ${primary ? 'btn-primary' : 'btn-secondary'} ${cls}`.trim(),
            type: 'button',
            title,
            onClick
        }, iconName ? icon(iconName) : null, label);
    }

    // ------------------------------------------------------- messaging/state

    const post = (msg) => vscode.postMessage(msg);
    const onMessage = (fn) => window.addEventListener('message', (e) => fn(e.data));

    const ui = {
        get(key, fallback) {
            const s = vscode.getState() || {};
            return key in s ? s[key] : fallback;
        },
        set(key, value) {
            const s = vscode.getState() || {};
            s[key] = value;
            vscode.setState(s);
        }
    };

    // ---------------------------------------------------------------- toasts

    let toastHost = null;
    function toast(message, kind = 'info', ms = 2600) {
        if (!toastHost) {
            toastHost = h('div', { class: 'toast-host', role: 'status', 'aria-live': 'polite' });
            document.body.append(toastHost);
        }
        const t = h('div', { class: `toast toast-${kind}` },
            icon(kind === 'error' ? 'error' : kind === 'warning' ? 'warning' : 'info'), h('span', null, message));
        toastHost.append(t);
        setTimeout(() => t.classList.add('leaving'), ms);
        setTimeout(() => t.remove(), ms + 300);
    }

    // ---------------------------------------------------------------- images

    function loadImage(uri) {
        return new Promise((resolve, reject) => {
            const img = new Image();
            img.onload = () => resolve(img);
            img.onerror = () => reject(new Error('Failed to load image'));
            img.src = uri;
        });
    }

    const pixelCache = new WeakMap();
    /** Returns ImageData for the image, or null if the canvas is tainted. Cached per image. */
    function getImageData(img) {
        if (!img) {
            return null;
        }
        if (pixelCache.has(img)) {
            return pixelCache.get(img);
        }
        let data = null;
        try {
            const c = document.createElement('canvas');
            c.width = img.width;
            c.height = img.height;
            const ctx = c.getContext('2d', { willReadFrequently: true });
            ctx.drawImage(img, 0, 0);
            data = ctx.getImageData(0, 0, img.width, img.height);
        } catch {
            data = null;
        }
        pixelCache.set(img, data);
        return data;
    }

    function cssVar(name, fallback = '') {
        const v = getComputedStyle(document.body).getPropertyValue(name).trim();
        return v || fallback;
    }

    const CHECKERS = { dark: ['#3d3d3d', '#323232'], light: ['#ffffff', '#e3e3e3'] };
    /** Checkerboard behind sprites everywhere in the editor: 'auto' follows the theme, or 'dark' / 'light'. */
    let checkerMode = ui.get('canvasBg', 'auto');
    let checker = { key: '', pattern: null };
    function checkerPattern(ctx, size = 8, mode = checkerMode) {
        const [a, b] = CHECKERS[mode] || [cssVar('--xs-checker-a', '#3c3c3c'), cssVar('--xs-checker-b', '#303030')];
        const key = `${a}|${b}|${size}`;
        if (checker.key !== key || !checker.pattern) {
            const c = document.createElement('canvas');
            c.width = c.height = size * 2;
            const g = c.getContext('2d');
            g.fillStyle = a;
            g.fillRect(0, 0, size * 2, size * 2);
            g.fillStyle = b;
            g.fillRect(size, 0, size, size);
            g.fillRect(0, size, size, size);
            checker = { key, pattern: ctx.createPattern(c, 'repeat') };
        }
        return checker.pattern;
    }

    /** Draws a sub-rect of `img` into `canvas`, scaled to fit (integer scale when >= 1), on a checkerboard. */
    function drawThumb(canvas, img, sx, sy, sw, sh, { cssSize, background = true, maxScale = Infinity } = {}) {
        const dpr = window.devicePixelRatio || 1;
        const cw = cssSize ? cssSize.w : canvas.clientWidth;
        const ch = cssSize ? cssSize.h : canvas.clientHeight;
        if (canvas.width !== Math.round(cw * dpr) || canvas.height !== Math.round(ch * dpr)) {
            canvas.width = Math.round(cw * dpr);
            canvas.height = Math.round(ch * dpr);
        }
        const ctx = canvas.getContext('2d');
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        if (!img || sw <= 0 || sh <= 0) {
            return null;
        }
        let scale = Math.min(cw / sw, ch / sh, maxScale);
        if (scale >= 1) {
            scale = Math.floor(scale);
        }
        const w = sw * scale;
        const hgt = sh * scale;
        const x = Math.round((cw - w) / 2);
        const y = Math.round((ch - hgt) / 2);
        if (background) {
            ctx.fillStyle = checkerPattern(ctx, Math.max(4, Math.min(8, Math.round(Math.min(w, hgt) / 4))));
            ctx.fillRect(x, y, w, hgt);
        }
        ctx.imageSmoothingEnabled = scale < 1;
        ctx.drawImage(img, sx, sy, sw, sh, x, y, w, hgt);
        return { x, y, w, h: hgt, scale };
    }

    // ---------------------------------------------------------- PixelViewport

    const ZOOM_STEPS = [0.1, 0.125, 0.25, 0.33, 0.5, 0.67, 1, 1.5, 2, 3, 4, 5, 6, 8, 10, 12, 16, 20, 24, 32, 48, 64];

    /**
     * Pan/zoom canvas for pixel art. One canvas, redrawn on demand; editors draw overlays in
     * screen space through opts.onDraw(ctx, viewport).
     *
     *  - Ctrl/Cmd + wheel or pinch: zoom at cursor. Wheel: scroll. Shift + wheel: horizontal.
     *  - Middle drag, or hold Space + drag: pan. A Space tap (no drag) calls opts.onSpaceTap.
     */
    class PixelViewport {
        constructor(host, opts = {}) {
            this.opts = opts;
            this.el = h('div', { class: 'vp', tabIndex: 0 });
            this.canvas = h('canvas', { class: 'vp-canvas' });
            this.el.append(this.canvas);
            host.append(this.el);
            this.ctx = this.canvas.getContext('2d');

            this.image = null;
            this.zoom = 1;
            this.panX = 0;
            this.panY = 0;
            this.width = 0;
            this.height = 0;
            this.dpr = 1;
            this.pixelGrid = opts.pixelGrid !== undefined ? opts.pixelGrid : true;
            this.background = checkerMode;
            this.needsFit = true;
            this.pointer = null;
            this.cursor = 'default';
            this._raf = 0;
            this._pan = null;
            this._space = { down: false, used: false };
            this._capture = false;

            new ResizeObserver(() => this.resize()).observe(this.el);
            this._bindEvents();
        }

        get hasImage() {
            return !!this.image && this.width > 0;
        }

        // ---- coordinates
        local(e) {
            const r = this.el.getBoundingClientRect();
            return { sx: e.clientX - r.left, sy: e.clientY - r.top };
        }
        toImage(e) {
            const { sx, sy } = this.local(e);
            return { x: (sx - this.panX) / this.zoom, y: (sy - this.panY) / this.zoom, sx, sy };
        }
        toScreen(x, y) {
            return { x: this.panX + x * this.zoom, y: this.panY + y * this.zoom };
        }
        /** Image-space rect -> pixel-snapped screen rect */
        rectToScreen(r) {
            const x0 = Math.round(this.panX + r.x * this.zoom);
            const y0 = Math.round(this.panY + r.y * this.zoom);
            const x1 = Math.round(this.panX + (r.x + r.width) * this.zoom);
            const y1 = Math.round(this.panY + (r.y + r.height) * this.zoom);
            return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
        }
        isInsideImage(pt) {
            return !!this.image && pt.x >= 0 && pt.y >= 0 && pt.x < this.image.width && pt.y < this.image.height;
        }

        // ---- view
        setImage(img, keepView = false) {
            const sizeChanged = !this.image || !img || this.image.width !== img.width || this.image.height !== img.height;
            this.image = img;
            if (!keepView || sizeChanged) {
                this.needsFit = true;
            }
            if (this.needsFit && this.width > 0) {
                this.fit();
            }
            this.requestDraw();
        }

        fit() {
            if (!this.image || this.width <= 0) {
                return;
            }
            const pad = 32;
            let z = Math.min((this.width - pad * 2) / this.image.width, (this.height - pad * 2) / this.image.height);
            z = z >= 1 ? Math.min(Math.floor(z), 32) : Math.max(z, 0.05);
            this.zoom = z;
            this.center();
            this.needsFit = false;
            this._viewChanged();
        }

        center() {
            if (!this.image) {
                return;
            }
            this.panX = Math.round((this.width - this.image.width * this.zoom) / 2);
            this.panY = Math.round((this.height - this.image.height * this.zoom) / 2);
            this.requestDraw();
        }

        zoomTo(z, sx = this.width / 2, sy = this.height / 2) {
            z = clamp(z, 0.05, 128);
            const ix = (sx - this.panX) / this.zoom;
            const iy = (sy - this.panY) / this.zoom;
            this.zoom = z;
            this.panX = sx - ix * z;
            this.panY = sy - iy * z;
            this._clampPan();
            this._viewChanged();
        }

        zoomStep(dir, sx, sy) {
            const eps = 1e-6;
            let next = this.zoom;
            if (dir > 0) {
                next = ZOOM_STEPS.find(s => s > this.zoom + eps) ?? ZOOM_STEPS[ZOOM_STEPS.length - 1];
            } else {
                next = [...ZOOM_STEPS].reverse().find(s => s < this.zoom - eps) ?? ZOOM_STEPS[0];
            }
            this.zoomTo(next, sx, sy);
        }

        /** Pan so that an image-space rect is visible (centred if it was off-screen). */
        reveal(r) {
            if (!this.image) {
                return;
            }
            const s = this.rectToScreen(r);
            const m = 24;
            if (s.x >= m && s.y >= m && s.x + s.w <= this.width - m && s.y + s.h <= this.height - m) {
                return;
            }
            this.panX = Math.round(this.width / 2 - (r.x + r.width / 2) * this.zoom);
            this.panY = Math.round(this.height / 2 - (r.y + r.height / 2) * this.zoom);
            this._clampPan();
            this._viewChanged();
        }

        setCursor(c) {
            if (this._pan || this._space.down) {
                return;
            }
            if (c !== this.cursor) {
                this.cursor = c;
                this.el.style.cursor = c;
            }
        }

        _clampPan() {
            if (!this.image) {
                return;
            }
            const m = 48;
            const w = this.image.width * this.zoom;
            const hh = this.image.height * this.zoom;
            this.panX = clamp(this.panX, m - w, this.width - m);
            this.panY = clamp(this.panY, m - hh, this.height - m);
        }

        _viewChanged() {
            this.requestDraw();
            this.opts.onViewChange?.(this);
        }

        resize() {
            const r = this.el.getBoundingClientRect();
            const dpr = window.devicePixelRatio || 1;
            const cx = this.width / 2;
            const cy = this.height / 2;
            const hadSize = this.width > 0;
            this.width = r.width;
            this.height = r.height;
            this.dpr = dpr;
            this.canvas.width = Math.max(1, Math.round(r.width * dpr));
            this.canvas.height = Math.max(1, Math.round(r.height * dpr));
            if (this.image && (this.needsFit || !hadSize)) {
                this.fit();
            } else if (hadSize) {
                // keep the centre of the view stable while panels resize
                this.panX += this.width / 2 - cx;
                this.panY += this.height / 2 - cy;
                this._clampPan();
            }
            this.draw();
        }

        requestDraw() {
            if (!this._raf) {
                this._raf = requestAnimationFrame(() => {
                    this._raf = 0;
                    this.draw();
                });
            }
        }

        draw() {
            const ctx = this.ctx;
            const dpr = this.dpr;
            // clear in device pixels: with fractional DPR the CSS-sized rect misses the last row
            ctx.setTransform(1, 0, 0, 1, 0, 0);
            ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
            ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
            if (!this.image) {
                this.opts.onDraw?.(ctx, this);
                return;
            }
            const img = this.image;
            const px = Math.round(this.panX * dpr) / dpr;
            const py = Math.round(this.panY * dpr) / dpr;
            const w = img.width * this.zoom;
            const hh = img.height * this.zoom;

            ctx.save();
            ctx.shadowColor = 'rgba(0,0,0,0.35)';
            ctx.shadowBlur = 12;
            ctx.fillStyle = checkerPattern(ctx, 8, this.background);
            ctx.translate(px, py);
            ctx.fillRect(0, 0, w, hh);
            ctx.restore();

            ctx.imageSmoothingEnabled = this.zoom < 1;
            ctx.imageSmoothingQuality = 'high';
            ctx.drawImage(img, px, py, w, hh);

            if (this.pixelGrid && this.zoom >= 8) {
                const x0 = Math.max(0, Math.floor(-px / this.zoom));
                const y0 = Math.max(0, Math.floor(-py / this.zoom));
                const x1 = Math.min(img.width, Math.ceil((this.width - px) / this.zoom));
                const y1 = Math.min(img.height, Math.ceil((this.height - py) / this.zoom));
                ctx.beginPath();
                for (let x = x0; x <= x1; x++) {
                    const sx = Math.round(px + x * this.zoom) + 0.5 / dpr;
                    ctx.moveTo(sx, py + y0 * this.zoom);
                    ctx.lineTo(sx, py + y1 * this.zoom);
                }
                for (let y = y0; y <= y1; y++) {
                    const sy = Math.round(py + y * this.zoom) + 0.5 / dpr;
                    ctx.moveTo(px + x0 * this.zoom, sy);
                    ctx.lineTo(px + x1 * this.zoom, sy);
                }
                ctx.strokeStyle = cssVar('--xs-pixel-grid', 'rgba(128,128,128,0.22)');
                ctx.lineWidth = 1 / dpr;
                ctx.stroke();
            }

            this.opts.onDraw?.(ctx, this);
        }

        _bindEvents() {
            const el = this.el;

            el.addEventListener('pointerdown', (e) => {
                el.focus({ preventScroll: true });
                if (e.button === 1 || (e.button === 0 && this._space.down)) {
                    e.preventDefault();
                    this._pan = { x: e.clientX, y: e.clientY, panX: this.panX, panY: this.panY };
                    this._space.used = true;
                    el.setPointerCapture(e.pointerId);
                    el.style.cursor = 'grabbing';
                    return;
                }
                if (e.button !== 0 || !this.image) {
                    return;
                }
                el.setPointerCapture(e.pointerId);
                this._capture = true;
                this.opts.onPointerDown?.(e, this.toImage(e));
            });

            el.addEventListener('pointermove', (e) => {
                const pt = this.toImage(e);
                this.pointer = pt;
                if (this._pan) {
                    this.panX = this._pan.panX + (e.clientX - this._pan.x);
                    this.panY = this._pan.panY + (e.clientY - this._pan.y);
                    this._clampPan();
                    this._viewChanged();
                    return;
                }
                if (!this.image) {
                    return;
                }
                this.opts.onPointerMove?.(e, pt, this._capture);
                this.opts.onHover?.(pt);
            });

            const end = (e) => {
                if (this._pan) {
                    this._pan = null;
                    el.style.cursor = this._space.down ? 'grab' : this.cursor;
                    return;
                }
                if (this._capture) {
                    this._capture = false;
                    this.opts.onPointerUp?.(e, this.toImage(e), e.type === 'pointercancel');
                }
            };
            el.addEventListener('pointerup', end);
            el.addEventListener('pointercancel', end);
            el.addEventListener('lostpointercapture', (e) => {
                if (this._capture) {
                    end(e);
                }
            });

            el.addEventListener('pointerleave', () => {
                if (!this._capture && !this._pan) {
                    this.pointer = null;
                    this.opts.onHover?.(null);
                }
            });

            el.addEventListener('dblclick', (e) => {
                if (this.image) {
                    this.opts.onDoubleClick?.(e, this.toImage(e));
                }
            });

            el.addEventListener('wheel', (e) => {
                if (!this.image) {
                    return;
                }
                e.preventDefault();
                const { sx, sy } = this.local(e);
                const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? this.height : 1;
                if (e.ctrlKey || e.metaKey) {
                    const factor = Math.exp(-e.deltaY * unit * 0.0025);
                    this.zoomTo(this.zoom * factor, sx, sy);
                } else {
                    const dx = e.shiftKey && !e.deltaX ? e.deltaY : e.deltaX;
                    const dy = e.shiftKey && !e.deltaX ? 0 : e.deltaY;
                    this.panX -= dx * unit;
                    this.panY -= dy * unit;
                    this._clampPan();
                    this._viewChanged();
                }
            }, { passive: false });

            window.addEventListener('keydown', (e) => {
                if (e.key !== ' ' || isTyping(e)) {
                    return;
                }
                e.preventDefault();
                if (e.repeat || this._space.down) {
                    return;
                }
                this._space = { down: true, used: false };
                if (this.image) {
                    el.style.cursor = 'grab';
                }
            });
            window.addEventListener('keyup', (e) => {
                if (e.key !== ' ' || !this._space.down) {
                    return;
                }
                e.preventDefault();
                const tap = !this._space.used;
                this._space = { down: false, used: false };
                el.style.cursor = this.cursor;
                if (tap) {
                    this.opts.onSpaceTap?.();
                }
            });
            window.addEventListener('blur', () => {
                this._space = { down: false, used: false };
                el.style.cursor = this.cursor;
            });
        }
    }

    /** Toolbar button cycling the sheet's checkerboard: theme → dark → light. Persisted. */
    function canvasBackgroundButton(vp, onChange) {
        const modes = ['auto', 'dark', 'light'];
        const label = { auto: 'follows theme', dark: 'dark', light: 'light' };
        const btn = iconButton({ icon: 'color-mode', title: '', toggle: true });
        const sync = () => {
            btn.title = `Sheet background: ${label[vp.background]} (B to cycle)`;
            btn.setAttribute('aria-label', btn.title);
            btn.setAttribute('aria-pressed', String(vp.background !== 'auto'));
        };
        btn.cycle = () => {
            vp.background = checkerMode = modes[(modes.indexOf(vp.background) + 1) % modes.length];
            ui.set('canvasBg', vp.background);
            sync();
            vp.requestDraw();
            onChange?.();
        };
        btn.addEventListener('click', btn.cycle);
        sync();
        return btn;
    }

    // ------------------------------------------------------------- ListView

    /**
     * Keyboard-navigable list with inline rename.
     * items: [{ id, label, detail, color, thumb: true }]
     */
    class ListView {
        constructor(host, opts = {}) {
            this.opts = opts;
            this.items = [];
            this.selected = null;
            this.thumbs = new Map();
            this.filter = '';
            this.el = h('div', { class: 'list', tabIndex: 0, role: 'listbox', 'aria-label': opts.label || 'items' });
            host.append(this.el);

            this.el.addEventListener('click', (e) => {
                const row = e.target.closest('.list-row');
                if (row && !e.target.closest('input')) {
                    this.select(row.dataset.id, true);
                }
            });
            this.el.addEventListener('dblclick', (e) => {
                const row = e.target.closest('.list-row');
                if (row && !e.target.closest('input')) {
                    this.startRename(row.dataset.id);
                }
            });
            this.el.addEventListener('mouseover', (e) => {
                const row = e.target.closest('.list-row');
                this.opts.onHover?.(row ? row.dataset.id : null);
            });
            this.el.addEventListener('mouseleave', () => this.opts.onHover?.(null));
            this.el.addEventListener('keydown', (e) => this._onKey(e));
        }

        visibleItems() {
            const f = this.filter.trim().toLowerCase();
            return f ? this.items.filter(i => i.label.toLowerCase().includes(f)) : this.items;
        }

        setFilter(text) {
            this.filter = text;
            this.render();
        }

        setItems(items, selected = this.selected) {
            this.items = items;
            this.selected = selected;
            this.render();
        }

        render() {
            this.el.textContent = '';
            this.thumbs.clear();
            const items = this.visibleItems();
            if (items.length === 0) {
                this.el.append(h('div', { class: 'list-empty' },
                    this.items.length === 0 ? (this.opts.emptyContent?.() ?? 'Nothing here yet') : 'No matches'));
                return;
            }
            for (const item of items) {
                const thumb = item.thumb ? h('canvas', { class: 'thumb' }) : null;
                const row = h('div', {
                    class: `list-row${item.id === this.selected ? ' selected' : ''}${item.warning ? ' has-warning' : ''}`,
                    role: 'option',
                    'aria-selected': String(item.id === this.selected),
                    dataset: { id: item.id },
                    title: item.title || item.label
                },
                h('span', { class: 'swatch', style: { background: item.color || 'transparent' } }),
                thumb,
                h('span', { class: 'label' }, item.label),
                item.warning ? icon('warning', 'row-warning') : null,
                h('span', { class: 'detail' }, item.detail || ''));
                if (thumb) {
                    this.thumbs.set(item.id, thumb);
                }
                this.el.append(row);
            }
            this.opts.onRendered?.();
        }

        rowFor(id) {
            return this.el.querySelector(`.list-row[data-id="${CSS.escape(id)}"]`);
        }

        setSelected(id) {
            this.selected = id;
            this.el.querySelectorAll('.list-row').forEach(r => {
                const on = r.dataset.id === id;
                r.classList.toggle('selected', on);
                r.setAttribute('aria-selected', String(on));
            });
            this.rowFor(id)?.scrollIntoView({ block: 'nearest' });
        }

        select(id, user = false) {
            this.setSelected(id);
            this.opts.onSelect?.(id, user);
        }

        startRename(id) {
            const row = this.rowFor(id);
            if (!row || !this.opts.onRename) {
                return;
            }
            const label = row.querySelector('.label');
            const input = h('input', { class: 'rename-input', value: id, spellcheck: 'false', 'aria-label': 'Name' });
            label.replaceWith(input);
            input.focus();
            input.select();
            let done = false;
            const finish = (commit) => {
                if (done) {
                    return;
                }
                const value = input.value.trim();
                if (commit && value !== id) {
                    const error = this.opts.validateName?.(value, id);
                    if (error) {
                        input.classList.add('invalid');
                        input.title = error;
                        toast(error, 'warning');
                        return false;
                    }
                }
                done = true;
                if (commit && value !== id) {
                    this.opts.onRename(id, value);
                } else {
                    input.replaceWith(label);
                }
                this.el.focus({ preventScroll: true });
                return true;
            };
            input.addEventListener('keydown', (e) => {
                e.stopPropagation();
                if (e.key === 'Enter') {
                    e.preventDefault();
                    finish(true);
                } else if (e.key === 'Escape') {
                    e.preventDefault();
                    finish(false);
                }
            });
            input.addEventListener('input', () => {
                input.classList.remove('invalid');
                input.title = '';
            });
            input.addEventListener('blur', () => {
                if (finish(true) === false) {
                    finish(false);
                }
            });
        }

        _onKey(e) {
            if (isTyping(e)) {
                return;
            }
            const items = this.visibleItems();
            const idx = items.findIndex(i => i.id === this.selected);
            const go = (i) => {
                e.preventDefault();
                if (items[i]) {
                    this.select(items[i].id, true);
                }
            };
            switch (e.key) {
                case 'ArrowDown': go(Math.min(items.length - 1, idx + 1)); break;
                case 'ArrowUp': go(Math.max(0, idx - 1)); break;
                case 'Home': go(0); break;
                case 'End': go(items.length - 1); break;
                case 'F2':
                    if (this.selected) {
                        e.preventDefault();
                        this.startRename(this.selected);
                    }
                    break;
                case 'Delete':
                case 'Backspace':
                    if (this.selected) {
                        e.preventDefault();
                        e.stopPropagation();
                        this.opts.onDelete?.(this.selected);
                    }
                    break;
                case 'Enter':
                    if (this.selected) {
                        e.preventDefault();
                        this.opts.onActivate?.(this.selected);
                    }
                    break;
            }
        }
    }

    // ------------------------------------------------------------- splitter

    /** Drag handle that resizes `target` along one axis; size persisted in webview state. */
    function splitter({ target, axis = 'x', invert = false, min = 120, max = 600, key, initial, onResize }) {
        const handle = h('div', { class: `splitter splitter-${axis}`, role: 'separator', 'aria-orientation': axis === 'x' ? 'vertical' : 'horizontal' });
        const prop = axis === 'x' ? 'width' : 'height';
        const apply = (v) => {
            target.style[prop] = `${v}px`;
            target.style.flexBasis = `${v}px`;
            onResize?.(v);
        };
        apply(clamp(ui.get(key, initial), min, max));
        handle.addEventListener('pointerdown', (e) => {
            e.preventDefault();
            handle.setPointerCapture(e.pointerId);
            handle.classList.add('dragging');
            const start = axis === 'x' ? e.clientX : e.clientY;
            const startSize = target.getBoundingClientRect()[prop];
            const move = (ev) => {
                let d = (axis === 'x' ? ev.clientX : ev.clientY) - start;
                if (invert) {
                    d = -d;
                }
                const v = clamp(Math.round(startSize + d), min, max);
                apply(v);
                ui.set(key, v);
            };
            const up = () => {
                handle.classList.remove('dragging');
                handle.removeEventListener('pointermove', move);
                handle.removeEventListener('pointerup', up);
                handle.removeEventListener('pointercancel', up);
            };
            handle.addEventListener('pointermove', move);
            handle.addEventListener('pointerup', up);
            handle.addEventListener('pointercancel', up);
        });
        handle.addEventListener('dblclick', () => {
            apply(initial);
            ui.set(key, initial);
        });
        return handle;
    }

    // ----------------------------------------------------------- numberField

    /**
     * Compact numeric input. Drag the label left/right to scrub; ArrowUp/Down steps (Shift = x10).
     * onInput fires live (while scrubbing/typing), onCommit once the value settles.
     */
    function numberField({ label, title, min = -Infinity, max = Infinity, step = 1, value = 0, suffix = '', onInput, onCommit }) {
        let current = value;
        let committed = value;
        const input = h('input', { type: 'text', inputMode: 'numeric', spellcheck: 'false', value: String(value), 'aria-label': title || label });
        const lab = h('span', { class: 'num-label', title: title ? `${title} — drag to adjust` : 'Drag to adjust' }, label);
        const el = h('label', { class: 'num-field', title }, lab, input, suffix ? h('span', { class: 'num-suffix' }, suffix) : null);

        const set = (v, fire) => {
            v = clamp(Math.round(v / step) * step, min, max);
            current = v;
            if (document.activeElement !== input || fire) {
                input.value = String(v);
            }
            if (fire) {
                onInput?.(v);
            }
        };
        let idle = 0;
        const commit = () => {
            clearTimeout(idle);
            if (current !== committed) {
                committed = current;
                onCommit?.(current);
            }
        };

        input.addEventListener('input', () => {
            const v = Number(input.value);
            if (input.value.trim() !== '' && Number.isFinite(v)) {
                current = clamp(v, min, max);
                onInput?.(current);
                // typed values also save after a pause, not only on blur / Enter
                clearTimeout(idle);
                idle = setTimeout(commit, 800);
            }
        });
        input.addEventListener('keydown', (e) => {
            if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
                e.preventDefault();
                set(current + (e.key === 'ArrowUp' ? 1 : -1) * step * (e.shiftKey ? 10 : 1), true);
                commit();
            } else if (e.key === 'Enter') {
                input.blur();
            } else if (e.key === 'Escape') {
                set(committed, true);
                input.blur();
            }
            e.stopPropagation();
        });
        input.addEventListener('blur', () => {
            input.value = String(current);
            commit();
        });

        lab.addEventListener('pointerdown', (e) => {
            if (input.disabled) {
                return;
            }
            e.preventDefault();
            lab.setPointerCapture(e.pointerId);
            const startX = e.clientX;
            const startV = current;
            el.classList.add('scrubbing');
            const move = (ev) => {
                const d = Math.round((ev.clientX - startX) / (ev.shiftKey ? 1 : 4));
                set(startV + d * step * (ev.shiftKey ? 10 : 1), true);
            };
            const up = () => {
                el.classList.remove('scrubbing');
                lab.removeEventListener('pointermove', move);
                lab.removeEventListener('pointerup', up);
                lab.removeEventListener('pointercancel', up);
                commit();
            };
            lab.addEventListener('pointermove', move);
            lab.addEventListener('pointerup', up);
            lab.addEventListener('pointercancel', up);
        });

        return {
            el,
            input,
            get value() {
                return current;
            },
            /** External sync (e.g. undo). Re-renders that echo the live value must not reset `committed`. */
            set(v) {
                if (v === current) {
                    return;
                }
                current = committed = v;
                if (document.activeElement !== input) {
                    input.value = String(v);
                }
            },
            setDisabled(d) {
                input.disabled = d;
                el.classList.toggle('disabled', d);
            }
        };
    }

    // ---------------------------------------------------------------- section

    function section(title, { key, actions = [], collapsed = false } = {}) {
        const isCollapsed = key ? ui.get(`section:${key}`, collapsed) : collapsed;
        const chevron = icon('chevron-down', 'section-chevron');
        const header = h('div', { class: 'section-header', role: 'button', tabIndex: 0, 'aria-expanded': String(!isCollapsed) },
            chevron, h('span', { class: 'section-title' }, title), h('span', { class: 'section-actions' }, actions));
        const body = h('div', { class: 'section-body' });
        const el = h('section', { class: `section${isCollapsed ? ' collapsed' : ''}` }, header, body);
        const toggle = () => {
            const c = !el.classList.contains('collapsed');
            el.classList.toggle('collapsed', c);
            header.setAttribute('aria-expanded', String(!c));
            if (key) {
                ui.set(`section:${key}`, c);
            }
        };
        header.addEventListener('click', (e) => {
            if (!e.target.closest('.section-actions')) {
                toggle();
            }
        });
        header.addEventListener('keydown', (e) => {
            if ((e.key === 'Enter' || e.key === ' ') && e.target === header) {
                e.preventDefault();
                e.stopPropagation();
                toggle();
            }
        });
        return { el, body, header };
    }

    /** Debounces document writes so typing/scrubbing produces one undo step. */
    function debounce(fn, ms) {
        let t = 0;
        const d = (...args) => {
            clearTimeout(t);
            t = setTimeout(() => fn(...args), ms);
        };
        d.flush = (...args) => {
            clearTimeout(t);
            fn(...args);
        };
        return d;
    }

    function formatZoom(z) {
        const p = z * 100;
        return `${p >= 100 ? Math.round(p) : p.toFixed(p < 10 ? 1 : 0)}%`;
    }

    window.XsKit = {
        vscode, post, onMessage, ui,
        h, icon, iconButton, button, toast,
        clamp, plural, isTyping, colorFor, debounce, formatZoom, cssVar,
        loadImage, getImageData, checkerPattern, drawThumb,
        PixelViewport, ListView, splitter, numberField, section, canvasBackgroundButton,
        ZOOM_STEPS
    };
})();
