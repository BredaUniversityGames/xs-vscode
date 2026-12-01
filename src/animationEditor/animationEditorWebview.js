/**
 * xs animation editor (.xsanim) — webview side.
 * Data format: { image, columns, rows, fps, imagePadding?, padding?, animations: { [name]: number[] } }
 */
(function () {
    'use strict';

    const K = window.XsKit;
    const { h, icon, iconButton, button, ui, post, toast, clamp } = K;
    const MOD = /Mac|iPhone|iPad/.test(navigator.platform) ? 'Cmd' : 'Ctrl';

    // ------------------------------------------------------------------ state

    let data = { image: '', columns: 1, rows: 1, fps: 10, animations: {} };
    let img = null;
    let imageError = null;
    let loadedPath = null;

    let current = null;          // selected animation name
    let sel = [];                // selected sheet cells, in selection order
    let anchor = -1;             // shift-click anchor (sheet)
    let hoverCell = -1;
    let peekCell = -1;           // cell highlighted from timeline hover
    let sheetDrag = null;

    let tsel = new Set();        // selected timeline positions
    let tanchor = -1;
    let tdrag = null;

    let frame = 0;               // preview position within the animation
    let playing = false;
    let loop = ui.get('loop', true);
    let onion = ui.get('onion', false);
    let previewBg = ui.get('previewBg', 'checker');
    let previewScale = ui.get('previewScale', 'fit');
    let showNumbers = ui.get('numbers', true);
    let lastThumbStep = -1;      // list thumbnails: last drawn animation step
    let tlRaf = 0;               // pending timeline re-render
    let lastAdvance = 0;         // playback clock

    const names = () => Object.keys(data.animations);
    const frames = () => (current && data.animations[current]) || [];
    const total = () => Math.max(1, data.columns) * Math.max(1, data.rows);
    const colorOf = (name) => K.colorFor(Math.max(0, names().indexOf(name)));
    const save = () => post({ type: 'update', data });
    const saveSoon = K.debounce(save, 400);
    const fps = () => Math.max(1, data.fps || 1);

    function uniqueName(base) {
        base = (base || 'anim').replace(/\s+/g, '_');
        if (!data.animations[base]) {
            return base;
        }
        let n = 2;
        while (data.animations[`${base}_${n}`]) {
            n++;
        }
        return `${base}_${n}`;
    }

    function renameKey(oldName, newName) {
        const out = {};
        for (const [k, v] of Object.entries(data.animations)) {
            out[k === oldName ? newName : k] = v;
        }
        data.animations = out;
    }

    function validateName(value, oldName) {
        if (!value) {
            return 'Name cannot be empty';
        }
        if (value !== oldName && data.animations[value]) {
            return `An animation named "${value}" already exists`;
        }
        return null;
    }

    /** Sheet geometry in image pixels (mirrors the original editor's maths). */
    function geom() {
        if (!img) {
            return null;
        }
        const ip = data.imagePadding || 0;
        const p = data.padding || 0;
        const cols = Math.max(1, data.columns);
        const rows = Math.max(1, data.rows);
        const cellW = (img.width - 2 * ip) / cols;
        const cellH = (img.height - 2 * ip) / rows;
        return { ip, p, cols, rows, cellW, cellH, frameW: Math.max(1, cellW - 2 * p), frameH: Math.max(1, cellH - 2 * p) };
    }

    function cellRect(i, g = geom()) {
        const col = i % g.cols;
        const row = Math.floor(i / g.cols);
        return { x: g.ip + col * g.cellW, y: g.ip + row * g.cellH, width: g.cellW, height: g.cellH };
    }

    function frameSrc(i, g = geom()) {
        const r = cellRect(i, g);
        return { sx: r.x + g.p, sy: r.y + g.p, sw: g.frameW, sh: g.frameH };
    }

    function cellAt(pt, g = geom()) {
        if (!g) {
            return -1;
        }
        const col = Math.floor((pt.x - g.ip) / g.cellW);
        const row = Math.floor((pt.y - g.ip) / g.cellH);
        if (col < 0 || row < 0 || col >= g.cols || row >= g.rows) {
            return -1;
        }
        return row * g.cols + col;
    }

    function drawFrame(canvas, index, opts) {
        const g = geom();
        if (!g || index < 0 || index >= total()) {
            K.drawThumb(canvas, null, 0, 0, 0, 0, opts);
            return null;
        }
        const s = frameSrc(index, g);
        const box = opts && opts.box;
        if (box) {
            return K.drawThumb(canvas, img, s.sx + box.x, s.sy + box.y, box.w, box.h, opts);
        }
        return K.drawThumb(canvas, img, s.sx, s.sy, s.sw, s.sh, opts);
    }

    /**
     * Union of the opaque pixels across a set of frames, in frame-local coordinates. Thumbnails
     * crop to it so small characters in big cells stay readable without jittering between frames.
     */
    const boxCache = new Map();
    function contentBox(cells) {
        const g = geom();
        const id = K.getImageData(img);
        if (!g || !id || !cells.length) {
            return null;
        }
        const key = `${img.src}|${g.cellW}|${g.cellH}|${g.p}|${g.ip}|${cells.join(',')}`;
        if (boxCache.has(key)) {
            return boxCache.get(key);
        }
        if (boxCache.size > 300) {
            boxCache.clear();
        }
        let minX = Infinity, minY = Infinity, maxX = -1, maxY = -1;
        const fw = Math.floor(g.frameW);
        const fh = Math.floor(g.frameH);
        for (const c of new Set(cells)) {
            if (c < 0 || c >= total()) {
                continue;
            }
            const s = frameSrc(c, g);
            const ox = Math.floor(s.sx);
            const oy = Math.floor(s.sy);
            for (let y = 0; y < fh; y++) {
                const row = (oy + y) * id.width;
                for (let x = 0; x < fw; x++) {
                    if (id.data[(row + ox + x) * 4 + 3] > 0) {
                        if (x < minX) { minX = x; }
                        if (x > maxX) { maxX = x; }
                        if (y < minY) { minY = y; }
                        if (y > maxY) { maxY = y; }
                    }
                }
            }
        }
        let box = null;
        if (maxX >= 0) {
            const pad = 1;
            const x = Math.max(0, minX - pad);
            const y = Math.max(0, minY - pad);
            box = { x, y, w: Math.min(fw, maxX + 1 + pad) - x, h: Math.min(fh, maxY + 1 + pad) - y };
            if (box.w >= fw * 0.9 && box.h >= fh * 0.9) {
                box = null; // already fills the cell
            }
        }
        boxCache.set(key, box);
        return box;
    }

    const cellLabel = (i) => {
        const cols = Math.max(1, data.columns);
        return `#${i} · r${Math.floor(i / cols)} c${i % cols}`;
    };

    // -------------------------------------------------------------------- DOM

    const app = document.getElementById('app');

    // Toolbar
    const imageChip = h('button', { class: 'image-chip', type: 'button', onClick: () => post({ type: 'browse' }) });
    const colsField = K.numberField({ label: 'Cols', title: 'Columns in the sprite sheet', min: 1, max: 512, value: 1, onInput: v => setGrid({ columns: v }), onCommit: () => save() });
    const rowsField = K.numberField({ label: 'Rows', title: 'Rows in the sprite sheet', min: 1, max: 512, value: 1, onInput: v => setGrid({ rows: v }), onCommit: () => save() });
    colsField.el.classList.add('compact');
    rowsField.el.classList.add('compact');
    const cellReadout = h('span', { class: 'readout', title: 'Size of one frame' });
    const numbersBtn = iconButton({ icon: 'symbol-numeric', title: 'Show frame numbers (N)', toggle: true, pressed: showNumbers, onClick: () => toggleNumbers() });
    const gridBtn = iconButton({ icon: 'table', title: 'Show pixel grid when zoomed in (G)', toggle: true, pressed: ui.get('pixelGrid', true), onClick: () => togglePixelGrid() });
    const zoomLabel = h('button', { class: 'zoom-label', type: 'button', title: 'Fit to view (0)', onClick: () => vp.fit() }, '100%');
    const listToggle = iconButton({ icon: 'layout-sidebar-left', title: 'Toggle animation list', toggle: true, onClick: () => togglePane('showList') });
    const timelineToggle = iconButton({ icon: 'layout-panel', title: 'Toggle timeline', toggle: true, onClick: () => togglePane('showTimeline') });
    const inspectorToggle = iconButton({ icon: 'layout-sidebar-right', title: 'Toggle preview & settings', toggle: true, onClick: () => togglePane('showInspector') });

    const toolbar = h('div', { class: 'toolbar' },
        imageChip,
        h('div', { class: 'sep' }),
        colsField.el,
        h('span', { class: 'times' }, '×'),
        rowsField.el,
        cellReadout,
        h('div', { class: 'spacer' }),
        iconButton({ icon: 'zoom-out', title: 'Zoom out (-)', onClick: () => vp.zoomStep(-1) }),
        zoomLabel,
        iconButton({ icon: 'zoom-in', title: 'Zoom in (+)', onClick: () => vp.zoomStep(1) }),
        iconButton({ icon: 'screen-full', title: 'Fit to view (0)', onClick: () => vp.fit() }),
        numbersBtn,
        gridBtn,
        h('div', { class: 'sep' }),
        listToggle, timelineToggle, inspectorToggle);

    // Animation list
    const countBadge = h('span', { class: 'count' }, '0');
    const dupBtn = iconButton({ icon: 'copy', title: 'Duplicate animation', onClick: () => duplicateAnimation() });
    const delBtn = iconButton({ icon: 'trash', title: 'Delete animation (Del)', onClick: () => deleteAnimation(current) });
    const filterInput = h('input', { type: 'text', placeholder: 'Filter animations', spellcheck: 'false', 'aria-label': 'Filter animations' });
    const listPane = h('div', { class: 'pane sidebar' },
        h('div', { class: 'pane-header' }, 'Animations', countBadge,
            h('div', { class: 'actions' },
                iconButton({ icon: 'add', title: 'New animation (uses the selected cells)', onClick: () => addAnimation() }),
                dupBtn, delBtn)),
        h('div', { class: 'filter' }, icon('filter'), filterInput));
    const list = new K.ListView(listPane, {
        label: 'Animations',
        emptyContent: () => h('div', null,
            h('div', null, 'No animations yet.'),
            h('div', null, 'Select cells on the sheet, then'),
            h('div', null, 'click ', icon('add'), ' to make one.')),
        onSelect: (id) => selectAnimation(id, true),
        validateName,
        onRename: (o, n) => renameAnimation(o, n),
        onDelete: (id) => deleteAnimation(id),
        onActivate: () => togglePlay(),
        onRendered: () => drawListThumbs(true)
    });
    filterInput.addEventListener('input', () => list.setFilter(filterInput.value));
    filterInput.addEventListener('keydown', (e) => {
        if (e.key === 'ArrowDown') {
            e.preventDefault();
            list.el.focus();
        } else if (e.key === 'Escape') {
            filterInput.value = '';
            list.setFilter('');
        }
    });

    // Sheet viewport
    const center = h('div', { class: 'center' });
    const banner = h('div', { class: 'banner hidden' }, icon('info'),
        h('span', null, 'Tell the editor how the sheet is divided: set ', h('b', null, 'Cols'), ' and ', h('b', null, 'Rows'), ' in the toolbar.'),
        button('Set grid', { onClick: () => colsField.input.focus() }));
    const vpHost = h('div', { class: 'vp-host' });
    center.append(banner, vpHost);
    const vp = new K.PixelViewport(vpHost, {
        pixelGrid: ui.get('pixelGrid', true),
        onDraw: drawOverlay,
        onPointerDown: sheetDown,
        onPointerMove: sheetMove,
        onPointerUp: sheetUp,
        onHover: sheetHover,
        onDoubleClick: (e, pt) => {
            const c = cellAt(pt);
            if (c >= 0) {
                appendFrames([c]);
            }
        },
        onSpaceTap: () => togglePlay(),
        onViewChange: () => {
            zoomLabel.textContent = K.formatZoom(vp.zoom);
        }
    });
    const emptyState = h('div', { class: 'empty-state' });
    vpHost.append(emptyState);
    const bgBtn = K.canvasBackgroundButton(vp, () => {
        drawListThumbs(true);
        renderTimeline();
        drawPreview();
    });
    gridBtn.after(bgBtn);

    // Timeline
    const tlTitle = h('span', { class: 'tl-title' });
    const tlMeta = h('span', { class: 'tl-meta' });
    const addSelBtn = iconButton({ icon: 'diff-added', title: 'Append selected cells (Enter)', onClick: () => appendFrames(sel) });
    const insBtn = iconButton({ icon: 'insert', title: 'Insert selected cells before the selected frame', onClick: () => insertBeforeSelection() });
    const revBtn = iconButton({ icon: 'arrow-swap', title: 'Reverse (selected frames, or all)', onClick: () => reverseFrames() });
    const dupFramesBtn = iconButton({ icon: 'copy', title: 'Duplicate selected frames', onClick: () => duplicateFrames() });
    const delFramesBtn = iconButton({ icon: 'trash', title: 'Remove selected frames (Del)', onClick: () => removeFrames() });
    const strip = h('div', { class: 'strip', tabIndex: 0, 'aria-label': 'Timeline frames' });
    const dropMarker = h('div', { class: 'drop-marker' });
    const timelinePane = h('div', { class: 'pane timeline' },
        h('div', { class: 'pane-header tl-header' },
            h('span', null, 'Timeline'), tlTitle, tlMeta,
            h('div', { class: 'actions' }, addSelBtn, insBtn, revBtn, dupFramesBtn, delFramesBtn)),
        strip);

    // Inspector: preview + sheet
    const previewCanvas = h('canvas');
    const previewInfo = h('span', { class: 'preview-badge' });
    const previewBox = h('div', { class: 'preview-box anim-preview' }, previewCanvas, previewInfo);
    const playBtn = iconButton({ icon: 'play', title: 'Play / pause (Space)', onClick: () => togglePlay() });
    playBtn.classList.add('play-btn');
    const loopBtn = iconButton({ icon: 'sync', title: 'Loop', toggle: true, pressed: loop, onClick: () => toggleLoop() });
    const onionBtn = iconButton({ icon: 'layers', title: 'Onion skin: show the previous frame faintly', toggle: true, pressed: onion, onClick: () => toggleOnion() });
    const frameCounter = h('span', { class: 'frame-counter' }, '–');
    const scrubber = h('input', { type: 'range', class: 'scrubber', min: 0, max: 0, value: 0, 'aria-label': 'Frame' });
    scrubber.addEventListener('input', () => {
        stop();
        seek(Number(scrubber.value));
    });
    const fpsField = K.numberField({ label: 'FPS', title: 'Frames per second (all animations in this file)', min: 1, max: 120, value: 10, onInput: v => setFps(v), onCommit: () => save() });
    const durationReadout = h('span', { class: 'readout' });
    const bgSeg = segmented([['checker', 'Checker'], ['dark', 'Dark'], ['light', 'Light']], previewBg, v => {
        previewBg = v;
        ui.set('previewBg', v);
        drawPreview();
    });
    const scaleSeg = segmented([['fit', 'Fit'], ['1', '1×'], ['2', '2×'], ['4', '4×']], previewScale, v => {
        previewScale = v;
        ui.set('previewScale', v);
        drawPreview();
    });

    const previewSection = K.section('Preview', { key: 'preview' });
    previewSection.body.append(
        previewBox,
        h('div', { class: 'transport' },
            iconButton({ icon: 'debug-step-back', title: 'Previous frame (, or ←)', onClick: () => step(-1) }),
            playBtn,
            iconButton({ icon: 'debug-step-over', title: 'Next frame (. or →)', onClick: () => step(1) }),
            h('span', { class: 'transport-sep' }),
            loopBtn, onionBtn,
            frameCounter),
        scrubber,
        h('div', { class: 'field-grid' }, fpsField.el, durationReadout),
        h('div', { class: 'seg-row' }, bgSeg, scaleSeg));

    const sheetSection = K.section('Sheet', { key: 'sheet' });
    const sheetInfo = h('dl', { class: 'kv' });
    const imgPadField = K.numberField({ label: 'Edge', title: 'Image padding: pixels trimmed from every edge of the sheet', min: 0, max: 4096, value: 0, onInput: v => setPadding('imagePadding', v), onCommit: () => save() });
    const padField = K.numberField({ label: 'Cell', title: 'Sprite padding: pixels trimmed from every edge of each cell', min: 0, max: 4096, value: 0, onInput: v => setPadding('padding', v), onCommit: () => save() });
    sheetSection.body.append(
        sheetInfo,
        h('div', { class: 'subhead' }, 'Trim'),
        h('div', { class: 'field-grid' }, imgPadField.el, padField.el),
        h('div', { class: 'hint' }, 'Preview-only: AnimatedSprite in the engine splits the image evenly by columns and rows and does not read these values.'));

    const keysSection = K.section('Shortcuts', { key: 'keys', collapsed: true });
    keysSection.body.append(h('dl', { class: 'kv keys' },
        ...[
            ['Click / drag cells', 'Select'],
            [`${MOD} / Shift + click`, 'Add / range'],
            ['Double-click, Enter', 'Append to animation'],
            ['Drag selected cells', 'Drop into timeline'],
            ['Drag frames', 'Reorder timeline'],
            ['Del (timeline)', 'Remove frames'],
            ['Alt + ← / →', 'Move frames'],
            ['Space', 'Play / pause'],
            [', / .', 'Step frame'],
            ['Space + drag', 'Pan sheet'],
            ['N / G / B', 'Numbers / pixel grid / background'],
            [`${MOD} + wheel`, 'Zoom'],
            [`${MOD} + Z`, 'Undo']
        ].flatMap(([k, v]) => [h('dt', null, k), h('dd', null, v)])));

    const inspectorPane = h('div', { class: 'pane inspector' }, previewSection.el, sheetSection.el, keysSection.el);

    // Status bar
    const stHover = h('span', { class: 'item' });
    const stSel = h('span', { class: 'item' });
    const statusbar = h('div', { class: 'statusbar' }, stHover, stSel,
        h('span', { class: 'hints' }, 'Double-click or ', h('kbd', null, 'Enter'), ' to add frames · drag selection to the timeline · ', h('kbd', null, 'Space'), ' play'));

    // Layout
    const listSplit = K.splitter({ target: listPane, axis: 'x', min: 160, max: 420, key: 'listWidth', initial: 220 });
    const inspSplit = K.splitter({ target: inspectorPane, axis: 'x', invert: true, min: 220, max: 560, key: 'inspectorWidth', initial: 290, onResize: () => drawPreview() });
    const tlSplit = K.splitter({ target: timelinePane, axis: 'y', invert: true, min: 96, max: 480, key: 'timelineHeight', initial: 170, onResize: () => renderTimelineSoon() });
    const mainCol = h('div', { class: 'main-col' }, center, tlSplit, timelinePane);

    app.append(toolbar, h('div', { class: 'workspace' }, listPane, listSplit, mainCol, inspSplit, inspectorPane), statusbar);
    const ghost = h('div', { class: 'drag-ghost hidden' });
    document.body.append(ghost);
    applyPaneVisibility();

    function segmented(options, value, onChange) {
        const el = h('div', { class: 'segmented', role: 'group' });
        for (const [v, label] of options) {
            const b = h('button', { type: 'button', 'aria-pressed': String(v === value) }, label);
            b.addEventListener('click', () => {
                el.querySelectorAll('button').forEach(x => x.setAttribute('aria-pressed', String(x === b)));
                onChange(v);
            });
            el.append(b);
        }
        return el;
    }

    // ------------------------------------------------------------- rendering

    function renderAll() {
        renderToolbar();
        renderList();
        renderTimeline();
        renderInspector();
        renderEmptyState();
        renderStatus();
        vp.requestDraw();
    }

    function renderToolbar() {
        imageChip.textContent = '';
        const p = data.image || '';
        const slash = p.lastIndexOf('/');
        imageChip.className = `image-chip${!p ? ' empty' : imageError ? ' missing' : ''}`;
        imageChip.title = p ? `${p}\nClick to change the sprite sheet image` : 'Choose the sprite sheet image';
        imageChip.append(
            icon(imageError ? 'warning' : 'file-media'),
            h('span', { class: 'path' },
                p ? [h('span', { class: 'dir' }, slash >= 0 ? p.slice(0, slash + 1) : ''), slash >= 0 ? p.slice(slash + 1) : p] : 'Choose image…'),
            icon('chevron-down'));
        colsField.set(data.columns);
        rowsField.set(data.rows);
        renderReadouts();
    }

    function renderReadouts() {
        const g = geom();
        cellReadout.textContent = g ? `${fmt(g.frameW)} × ${fmt(g.frameH)} px` : '';
        const fractional = g && (!Number.isInteger(g.cellW) || !Number.isInteger(g.cellH));
        cellReadout.classList.toggle('warn', !!fractional);
        cellReadout.title = fractional
            ? 'The image does not divide evenly into this grid — cells are fractional. Check columns and rows.'
            : 'Size of one frame';
        banner.classList.toggle('hidden', !(img && data.columns * data.rows <= 1));
    }

    const fmt = (v) => (Number.isInteger(v) ? String(v) : v.toFixed(1));

    function renderList() {
        const all = names();
        countBadge.textContent = String(all.length);
        const n = total();
        list.setItems(all.map((name, i) => {
            const f = data.animations[name];
            const bad = f.some(x => x < 0 || x >= n);
            return {
                id: name,
                label: name,
                detail: `${f.length}f`,
                color: K.colorFor(i),
                thumb: true,
                warning: bad,
                title: `${name}\n${K.plural(f.length, 'frame')} · ${(f.length / fps()).toFixed(2)}s${bad ? '\nSome frames are outside the grid' : ''}`
            };
        }), current);
        dupBtn.disabled = !current;
        delBtn.disabled = !current;
    }

    function drawListThumbs(force = false) {
        const stepIdx = Math.floor(performance.now() / (1000 / fps()));
        if (!force && stepIdx === lastThumbStep) {
            return;
        }
        lastThumbStep = stepIdx;
        for (const [name, canvas] of list.thumbs) {
            const f = data.animations[name];
            if (!f) {
                continue;
            }
            drawFrame(canvas, f.length ? f[stepIdx % f.length] : -1, { cssSize: { w: 28, h: 28 }, box: contentBox(f) });
        }
    }

    function renderTimelineSoon() {
        if (!tlRaf) {
            tlRaf = requestAnimationFrame(() => {
                tlRaf = 0;
                renderTimeline();
            });
        }
    }

    function renderTimeline() {
        const f = frames();
        const n = total();
        tlTitle.textContent = current ? `· ${current}` : '';
        tlTitle.style.color = current ? colorOf(current) : '';
        tlMeta.textContent = current ? `${K.plural(f.length, 'frame')} · ${(f.length / fps()).toFixed(2)}s` : '';
        [...tsel].forEach(p => {
            if (p >= f.length) {
                tsel.delete(p);
            }
        });
        strip.textContent = '';
        strip.append(dropMarker);

        if (!current) {
            strip.append(h('div', { class: 'strip-empty' },
                names().length ? 'Select an animation to edit its frames.' : 'Create an animation to start: select cells on the sheet, then click + in the Animations list.'));
            updateTimelineButtons();
            return;
        }
        if (!f.length) {
            strip.append(h('div', { class: 'strip-empty' },
                icon('info'), ' No frames yet — double-click cells on the sheet, press ', h('kbd', null, 'Enter'), ' with cells selected, or drag them here.'));
            updateTimelineButtons();
            return;
        }

        const g = geom();
        const avail = Math.max(40, strip.clientHeight - 52);
        const thumbH = clamp(avail, 40, 320);
        const box = contentBox(f);
        const aspect = box ? box.w / box.h : g ? g.frameW / g.frameH : 1;
        const thumbW = clamp(Math.round(thumbH * aspect), 32, thumbH * 2);

        f.forEach((cell, pos) => {
            const canvas = h('canvas', { style: { width: `${thumbW}px`, height: `${thumbH}px` } });
            const bad = cell < 0 || cell >= n;
            const card = h('div', {
                class: `frame-card${tsel.has(pos) ? ' selected' : ''}${pos === frame ? ' current' : ''}${bad ? ' invalid' : ''}`,
                dataset: { pos: String(pos) },
                title: bad ? `Frame ${pos + 1}: cell #${cell} is outside the ${data.columns}×${data.rows} grid` : `Frame ${pos + 1}: ${cellLabel(cell)}`
            },
            canvas,
            h('div', { class: 'frame-meta' },
                h('span', { class: 'frame-pos' }, String(pos + 1)),
                h('span', { class: 'frame-cell' }, bad ? `#${cell} !` : `#${cell}`)));
            strip.append(card);
            drawFrame(canvas, bad ? -1 : cell, { cssSize: { w: thumbW, h: thumbH }, box });
        });
        strip.append(h('div', { class: 'frame-add', title: 'Append selected cells', style: { height: `${thumbH + 24}px` }, onClick: () => appendFrames(sel) }, icon('add')));
        updateTimelineButtons();
    }

    function updateTimelineButtons() {
        const f = frames();
        addSelBtn.disabled = !sel.length;
        insBtn.disabled = !sel.length || !tsel.size;
        revBtn.disabled = f.length < 2;
        dupFramesBtn.disabled = !tsel.size;
        delFramesBtn.disabled = !tsel.size;
    }

    function updatePlayhead() {
        strip.querySelectorAll('.frame-card').forEach(c => c.classList.toggle('current', Number(c.dataset.pos) === frame));
        const cur = strip.querySelector('.frame-card.current');
        if (cur && playing) {
            const sr = strip.getBoundingClientRect();
            const cr = cur.getBoundingClientRect();
            if (cr.left < sr.left || cr.right > sr.right) {
                strip.scrollLeft += cr.left - sr.left - sr.width / 2 + cr.width / 2;
            }
        }
    }

    function renderInspector() {
        fpsField.set(data.fps);
        imgPadField.set(data.imagePadding || 0);
        padField.set(data.padding || 0);
        const f = frames();
        durationReadout.textContent = current ? `${(f.length / fps()).toFixed(2)}s total` : '';
        scrubber.max = String(Math.max(0, f.length - 1));
        scrubber.disabled = f.length < 2;
        scrubber.value = String(frame);

        sheetInfo.textContent = '';
        const g = geom();
        const rows = [
            ['Image', data.image ? data.image.split('/').pop() : '—'],
            ['Size', img ? `${img.width} × ${img.height}px` : '—'],
            ['Grid', `${data.columns} × ${data.rows} (${total()} cells)`],
            ['Frame', g ? `${fmt(g.frameW)} × ${fmt(g.frameH)}px` : '—']
        ];
        for (const [k, v] of rows) {
            sheetInfo.append(h('dt', null, k), h('dd', { title: v }, v));
        }
        drawPreview();
    }

    function drawPreview() {
        const f = frames();
        const w = Math.max(80, previewBox.clientWidth - 2);
        const hh = clamp(Math.round(w * 0.8), 140, 360);
        previewBox.style.height = `${hh + 2}px`;
        previewBox.dataset.bg = previewBg;
        playBtn.querySelector('.codicon').className = `codicon codicon-${playing ? 'debug-pause' : 'play'}`;
        playBtn.disabled = f.length === 0;

        if (!current || !f.length || !img) {
            K.drawThumb(previewCanvas, null, 0, 0, 0, 0, { cssSize: { w, h: hh } });
            previewInfo.textContent = '';
            frameCounter.textContent = current ? '0 / 0' : '–';
            previewBox.dataset.empty = !current ? 'Select an animation' : !f.length ? 'No frames' : 'Loading…';
            return;
        }
        previewBox.dataset.empty = '';
        frame = clamp(frame, 0, f.length - 1);
        const cell = f[frame];
        const opts = { cssSize: { w, h: hh }, background: previewBg === 'checker', maxScale: previewScale === 'fit' ? 16 : Number(previewScale) };
        const info = drawFrame(previewCanvas, cell, opts);
        if (info && onion && f.length > 1) {
            const prevIndex = loop ? (frame - 1 + f.length) % f.length : frame - 1;
            if (prevIndex >= 0 && prevIndex !== frame) {
                const g = geom();
                const prev = f[prevIndex];
                if (g && prev >= 0 && prev < total()) {
                    const s = frameSrc(prev, g);
                    const ctx = previewCanvas.getContext('2d');
                    ctx.save();
                    ctx.globalAlpha = 0.3;
                    ctx.imageSmoothingEnabled = info.scale < 1;
                    ctx.drawImage(img, s.sx, s.sy, s.sw, s.sh, info.x, info.y, info.w, info.h);
                    ctx.restore();
                }
            }
        }
        previewInfo.textContent = info ? `${info.scale >= 1 ? info.scale : info.scale.toFixed(2)}× · #${cell}` : `#${cell} !`;
        frameCounter.textContent = `${frame + 1} / ${f.length}`;
        scrubber.value = String(frame);
    }

    function renderEmptyState() {
        emptyState.textContent = '';
        if (img) {
            emptyState.classList.add('hidden');
            return;
        }
        emptyState.classList.remove('hidden');
        if (!data.image) {
            emptyState.append(
                icon('file-media', 'big-icon'),
                h('h2', null, 'No sprite sheet yet'),
                h('p', null, 'Pick the image whose grid of frames these animations use.'),
                button('Choose image…', { primary: true, iconName: 'folder-opened', onClick: () => post({ type: 'browse' }) }));
        } else if (imageError) {
            emptyState.append(
                icon('warning', 'big-icon'),
                h('h2', null, 'Image not found'),
                h('p', null, imageError),
                button('Choose another image…', { primary: true, iconName: 'folder-opened', onClick: () => post({ type: 'browse' }) }));
        } else {
            emptyState.append(h('p', null, 'Loading image…'));
        }
    }

    function renderStatus() {
        stHover.textContent = '';
        if (hoverCell >= 0) {
            const users = names().filter(n => data.animations[n].includes(hoverCell));
            stHover.append(icon('location'), cellLabel(hoverCell), users.length ? `  ·  in ${users.join(', ')}` : '');
        } else if (img) {
            stHover.append(icon('file-media'), `${img.width} × ${img.height}`);
        }
        stSel.textContent = '';
        if (sel.length) {
            stSel.append(icon('selection'), sel.length === 1 ? `cell #${sel[0]} selected` : `${sel.length} cells selected`);
        }
        updateTimelineButtons();
    }

    // --------------------------------------------------------------- overlay

    function drawOverlay(ctx, v) {
        const g = geom();
        if (!g) {
            return;
        }
        const n = total();
        const dpr = v.dpr;
        const z = v.zoom;
        const font = K.cssVar('--vscode-font-family', 'sans-serif');

        // Image-edge trim
        if (g.ip > 0) {
            const outer = v.rectToScreen({ x: 0, y: 0, width: img.width, height: img.height });
            const inner = v.rectToScreen({ x: g.ip, y: g.ip, width: img.width - 2 * g.ip, height: img.height - 2 * g.ip });
            ctx.fillStyle = 'rgba(255, 70, 70, 0.22)';
            ctx.beginPath();
            ctx.rect(outer.x, outer.y, outer.w, outer.h);
            ctx.rect(inner.x, inner.y, inner.w, inner.h);
            ctx.fill('evenodd');
        }

        // Per-cell trim
        if (g.p > 0) {
            ctx.fillStyle = 'rgba(0, 0, 0, 0.35)';
            ctx.beginPath();
            for (let i = 0; i < n; i++) {
                const c = v.rectToScreen(cellRect(i, g));
                const s = v.rectToScreen({ x: cellRect(i, g).x + g.p, y: cellRect(i, g).y + g.p, width: g.frameW, height: g.frameH });
                ctx.rect(c.x, c.y, c.w, c.h);
                ctx.rect(s.x, s.y, s.w, s.h);
            }
            ctx.fill('evenodd');
        }

        // Grid lines
        const gx0 = v.panX + g.ip * z;
        const gy0 = v.panY + g.ip * z;
        const gw = g.cols * g.cellW * z;
        const gh = g.rows * g.cellH * z;
        ctx.beginPath();
        for (let c = 0; c <= g.cols; c++) {
            const x = Math.round(gx0 + c * g.cellW * z) + 0.5 / dpr;
            ctx.moveTo(x, gy0);
            ctx.lineTo(x, gy0 + gh);
        }
        for (let r = 0; r <= g.rows; r++) {
            const y = Math.round(gy0 + r * g.cellH * z) + 0.5 / dpr;
            ctx.moveTo(gx0, y);
            ctx.lineTo(gx0 + gw, y);
        }
        ctx.strokeStyle = K.cssVar('--xs-grid-line', 'rgba(120, 255, 140, 0.45)');
        ctx.lineWidth = 1;
        ctx.stroke();

        const cellScreenW = g.cellW * z;
        const cellScreenH = g.cellH * z;
        const roomy = cellScreenW >= 26 && cellScreenH >= 20;

        // Cells used by other animations: coloured ticks along the top edge
        const animList = names();
        if (roomy) {
            const usage = new Map();
            animList.forEach((name, ai) => {
                if (name === current) {
                    return;
                }
                for (const c of new Set(data.animations[name])) {
                    if (!usage.has(c)) {
                        usage.set(c, []);
                    }
                    usage.get(c).push(ai);
                }
            });
            for (const [c, ais] of usage) {
                if (c < 0 || c >= n) {
                    continue;
                }
                const s = v.rectToScreen(cellRect(c, g));
                ais.slice(0, 6).forEach((ai, k) => {
                    ctx.fillStyle = K.colorFor(ai);
                    ctx.beginPath();
                    ctx.arc(s.x + s.w - 6 - k * 7, s.y + 6, 2.5, 0, Math.PI * 2);
                    ctx.fill();
                });
            }
        }

        // Current animation: tint + order badges
        const f = frames();
        if (current && f.length) {
            const color = colorOf(current);
            const order = new Map();
            f.forEach((c, pos) => {
                if (!order.has(c)) {
                    order.set(c, []);
                }
                order.get(c).push(pos + 1);
            });
            ctx.font = `600 10px ${font}`;
            ctx.textBaseline = 'middle';
            for (const [c, positions] of order) {
                if (c < 0 || c >= n) {
                    continue;
                }
                const s = v.rectToScreen(cellRect(c, g));
                ctx.fillStyle = color.replace(')', ' / 0.20)');
                ctx.fillRect(s.x, s.y, s.w, s.h);
                ctx.strokeStyle = color;
                ctx.lineWidth = 1;
                ctx.strokeRect(s.x + 1.5, s.y + 1.5, s.w - 3, s.h - 3);
                if (roomy) {
                    let label = positions.join(',');
                    if (label.length > 9) {
                        label = `${positions[0]},…`;
                    }
                    const tw = Math.ceil(ctx.measureText(label).width) + 8;
                    const bx = s.x + s.w - tw - 3;
                    const by = s.y + s.h - 17;
                    ctx.fillStyle = color;
                    ctx.beginPath();
                    ctx.roundRect(bx, by, tw, 14, 7);
                    ctx.fill();
                    ctx.fillStyle = '#000';
                    ctx.fillText(label, bx + 4, by + 7.5);
                }
            }
        }

        // Frame numbers
        if (showNumbers && roomy) {
            ctx.font = `10px ${font}`;
            ctx.textBaseline = 'middle';
            const x0 = Math.max(0, Math.floor((-v.panX / z - g.ip) / g.cellW));
            const x1 = Math.min(g.cols - 1, Math.floor(((v.width - v.panX) / z - g.ip) / g.cellW));
            const y0 = Math.max(0, Math.floor((-v.panY / z - g.ip) / g.cellH));
            const y1 = Math.min(g.rows - 1, Math.floor(((v.height - v.panY) / z - g.ip) / g.cellH));
            for (let r = y0; r <= y1; r++) {
                for (let c = x0; c <= x1; c++) {
                    const i = r * g.cols + c;
                    const s = v.rectToScreen(cellRect(i, g));
                    const t = String(i);
                    const tw = Math.ceil(ctx.measureText(t).width) + 6;
                    ctx.fillStyle = 'rgba(0, 0, 0, 0.55)';
                    ctx.fillRect(s.x + 2, s.y + 2, tw, 13);
                    ctx.fillStyle = 'rgba(255, 255, 255, 0.85)';
                    ctx.fillText(t, s.x + 5, s.y + 9);
                }
            }
        }

        // Selection
        const accent = K.cssVar('--xs-selection', '#3794ff');
        const selRects = (sheetDrag && sheetDrag.mode === 'rect' && sheetDrag.preview) ? sheetDrag.preview : sel;
        for (const c of selRects) {
            const s = v.rectToScreen(cellRect(c, g));
            ctx.fillStyle = 'rgba(55, 148, 255, 0.28)';
            ctx.fillRect(s.x, s.y, s.w, s.h);
            ctx.strokeStyle = accent;
            ctx.lineWidth = 2;
            ctx.strokeRect(s.x + 1, s.y + 1, s.w - 2, s.h - 2);
        }

        // Hover / peek
        for (const c of [hoverCell, peekCell]) {
            if (c >= 0 && c < n) {
                const s = v.rectToScreen(cellRect(c, g));
                ctx.strokeStyle = 'rgba(255, 255, 255, 0.9)';
                ctx.lineWidth = 1;
                ctx.strokeRect(s.x + 0.5, s.y + 0.5, s.w - 1, s.h - 1);
            }
        }

        // Playhead
        if (current && f.length && (playing || frame > 0)) {
            const c = f[clamp(frame, 0, f.length - 1)];
            if (c >= 0 && c < n) {
                const s = v.rectToScreen(cellRect(c, g));
                ctx.strokeStyle = '#fff';
                ctx.lineWidth = 3;
                ctx.strokeRect(s.x - 1.5, s.y - 1.5, s.w + 3, s.h + 3);
                ctx.strokeStyle = colorOf(current);
                ctx.lineWidth = 1.5;
                ctx.strokeRect(s.x - 1.5, s.y - 1.5, s.w + 3, s.h + 3);
            }
        }
    }

    // ------------------------------------------------------- sheet selection

    function setSel(cells, newAnchor = anchor) {
        sel = cells;
        anchor = newAnchor;
        renderStatus();
        vp.requestDraw();
    }

    function rectCells(a, b) {
        const cols = Math.max(1, data.columns);
        const r0 = Math.min(Math.floor(a / cols), Math.floor(b / cols));
        const r1 = Math.max(Math.floor(a / cols), Math.floor(b / cols));
        const c0 = Math.min(a % cols, b % cols);
        const c1 = Math.max(a % cols, b % cols);
        const out = [];
        for (let r = r0; r <= r1; r++) {
            for (let c = c0; c <= c1; c++) {
                out.push(r * cols + c);
            }
        }
        return out;
    }

    function sheetDown(e, pt) {
        const c = cellAt(pt);
        if (c < 0) {
            sheetDrag = null;
            if (!e.shiftKey && !e.ctrlKey && !e.metaKey) {
                setSel([], -1);
            }
            return;
        }
        if (e.shiftKey && anchor >= 0) {
            const a = Math.min(anchor, c);
            const b = Math.max(anchor, c);
            const range = [];
            for (let i = a; i <= b; i++) {
                range.push(i);
            }
            setSel(anchor <= c ? range : range.reverse());
            sheetDrag = null;
            return;
        }
        if (e.ctrlKey || e.metaKey) {
            setSel(sel.includes(c) ? sel.filter(x => x !== c) : [...sel, c], c);
            sheetDrag = null;
            return;
        }
        if (sel.includes(c)) {
            sheetDrag = { mode: 'out', start: pt, cell: c, moved: false };
            return;
        }
        sheetDrag = { mode: 'rect', start: pt, cell: c, moved: false, preview: [c] };
        setSel([c], c);
    }

    function sheetMove(e, pt, captured) {
        if (!sheetDrag || !captured) {
            return;
        }
        if (!sheetDrag.moved && Math.hypot(pt.sx - sheetDrag.start.sx, pt.sy - sheetDrag.start.sy) < 4) {
            return;
        }
        sheetDrag.moved = true;
        if (sheetDrag.mode === 'rect') {
            const g = geom();
            const c = cellAt({ x: clamp(pt.x, g.ip, img.width - g.ip - 0.001), y: clamp(pt.y, g.ip, img.height - g.ip - 0.001) }, g);
            if (c >= 0) {
                sheetDrag.preview = rectCells(sheetDrag.cell, c);
                sel = sheetDrag.preview;
                renderStatus();
                vp.requestDraw();
            }
        } else if (sheetDrag.mode === 'out') {
            showGhost(e.clientX, e.clientY, `${sel.length > 1 ? `${sel.length} frames` : `#${sel[0]}`}`, 'add');
            const idx = dropIndexAt(e.clientX, e.clientY);
            showDropMarker(idx);
            vp.setCursor(idx >= 0 ? 'copy' : 'grabbing');
        }
    }

    function sheetUp(e, pt, cancelled) {
        const d = sheetDrag;
        sheetDrag = null;
        hideGhost();
        if (!d || cancelled) {
            hideDropMarker();
            vp.requestDraw();
            return;
        }
        if (d.mode === 'out') {
            const idx = d.moved ? dropIndexAt(e.clientX, e.clientY) : -1;
            hideDropMarker();
            if (idx >= 0) {
                insertFrames(idx, sel);
            } else if (!d.moved) {
                setSel([d.cell], d.cell);
            }
            vp.setCursor('default');
        }
        vp.requestDraw();
    }

    function sheetHover(pt) {
        const c = pt ? cellAt(pt) : -1;
        if (!sheetDrag || sheetDrag.mode !== 'out') {
            vp.setCursor(c >= 0 ? (sel.includes(c) ? 'grab' : 'pointer') : 'default');
        }
        if (c !== hoverCell) {
            hoverCell = c;
            renderStatus();
            vp.requestDraw();
        }
    }

    // ------------------------------------------------------- drag & drop UI

    function showGhost(x, y, text, iconName) {
        ghost.textContent = '';
        ghost.append(icon(iconName), text);
        ghost.style.transform = `translate(${x + 14}px, ${y + 10}px)`;
        ghost.classList.remove('hidden');
    }

    function hideGhost() {
        ghost.classList.add('hidden');
    }

    /** Timeline insertion index under the pointer, or -1 if the pointer is not over the timeline. */
    function dropIndexAt(x, y) {
        if (timelinePane.classList.contains('hidden')) {
            return -1;
        }
        const r = timelinePane.getBoundingClientRect();
        if (x < r.left || x > r.right || y < r.top || y > r.bottom) {
            return -1;
        }
        autoScroll(x);
        const cards = [...strip.querySelectorAll('.frame-card')];
        for (const card of cards) {
            const cr = card.getBoundingClientRect();
            if (x < cr.left + cr.width / 2) {
                return Number(card.dataset.pos);
            }
        }
        return cards.length;
    }

    function autoScroll(x) {
        const r = strip.getBoundingClientRect();
        if (x < r.left + 40) {
            strip.scrollLeft -= 12;
        } else if (x > r.right - 40) {
            strip.scrollLeft += 12;
        }
    }

    function showDropMarker(idx) {
        if (idx < 0 || !current) {
            hideDropMarker();
            return;
        }
        const cards = strip.querySelectorAll('.frame-card');
        let left;
        if (!cards.length) {
            left = 8;
        } else if (idx < cards.length) {
            left = cards[idx].offsetLeft - 4;
        } else {
            const last = cards[cards.length - 1];
            left = last.offsetLeft + last.offsetWidth + 2;
        }
        dropMarker.style.left = `${left}px`;
        dropMarker.classList.add('visible');
        timelinePane.classList.add('drop-target');
    }

    function hideDropMarker() {
        dropMarker.classList.remove('visible');
        timelinePane.classList.remove('drop-target');
    }

    // ------------------------------------------------------------- timeline

    strip.addEventListener('pointerdown', (e) => {
        const card = e.target.closest('.frame-card');
        if (!card || e.button !== 0) {
            return;
        }
        strip.focus({ preventScroll: true });
        const pos = Number(card.dataset.pos);
        let pendingSingle = false;
        if (e.shiftKey && tanchor >= 0) {
            tsel = new Set();
            for (let i = Math.min(tanchor, pos); i <= Math.max(tanchor, pos); i++) {
                tsel.add(i);
            }
        } else if (e.ctrlKey || e.metaKey) {
            if (tsel.has(pos)) {
                tsel.delete(pos);
            } else {
                tsel.add(pos);
            }
            tanchor = pos;
        } else if (tsel.has(pos)) {
            pendingSingle = tsel.size > 1;
            tanchor = pos;
        } else {
            tsel = new Set([pos]);
            tanchor = pos;
        }
        stop();
        frame = pos;
        refreshTimelineSelection();
        drawPreview();
        vp.requestDraw();
        if (tsel.has(pos)) {
            strip.setPointerCapture(e.pointerId);
            tdrag = { x: e.clientX, y: e.clientY, pos, moved: false, pendingSingle };
        }
    });

    strip.addEventListener('pointermove', (e) => {
        if (tdrag) {
            if (!tdrag.moved && Math.hypot(e.clientX - tdrag.x, e.clientY - tdrag.y) < 4) {
                return;
            }
            tdrag.moved = true;
            showGhost(e.clientX, e.clientY, tsel.size > 1 ? `Move ${tsel.size} frames` : 'Move frame', 'move');
            showDropMarker(dropIndexAt(e.clientX, e.clientY));
            return;
        }
        const card = e.target.closest('.frame-card');
        const c = card ? frames()[Number(card.dataset.pos)] : -1;
        if (c !== peekCell) {
            peekCell = c ?? -1;
            vp.requestDraw();
        }
    });

    const endTimelineDrag = (e, cancelled) => {
        const d = tdrag;
        tdrag = null;
        hideGhost();
        if (!d) {
            return;
        }
        const idx = d.moved && !cancelled ? dropIndexAt(e.clientX, e.clientY) : -1;
        hideDropMarker();
        if (idx >= 0) {
            moveFrames([...tsel].sort((a, b) => a - b), idx);
        } else if (!d.moved && d.pendingSingle) {
            tsel = new Set([d.pos]);
            refreshTimelineSelection();
        }
    };
    strip.addEventListener('pointerup', (e) => endTimelineDrag(e, false));
    strip.addEventListener('pointercancel', (e) => endTimelineDrag(e, true));
    strip.addEventListener('pointerleave', () => {
        if (!tdrag && peekCell !== -1) {
            peekCell = -1;
            vp.requestDraw();
        }
    });
    strip.addEventListener('dblclick', (e) => {
        const card = e.target.closest('.frame-card');
        if (card) {
            const c = frames()[Number(card.dataset.pos)];
            if (c >= 0 && c < total() && img) {
                setSel([c], c);
                vp.reveal(cellRect(c));
            }
        }
    });

    strip.addEventListener('keydown', (e) => {
        const f = frames();
        if (!f.length) {
            return;
        }
        const last = [...tsel].sort((a, b) => a - b);
        const focus = tsel.size ? (tanchor >= 0 && tsel.has(tanchor) ? tanchor : last[last.length - 1]) : frame;
        if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
            e.preventDefault();
            const dir = e.key === 'ArrowLeft' ? -1 : 1;
            if (e.altKey) {
                if (!tsel.size) {
                    return;
                }
                const target = dir < 0 ? last[0] - 1 : last[last.length - 1] + 2;
                if (target < 0 || target > f.length) {
                    return;
                }
                moveFrames(last, target);
                return;
            }
            const next = clamp(focus + dir, 0, f.length - 1);
            if (e.shiftKey) {
                tsel.add(next);
            } else {
                tsel = new Set([next]);
                tanchor = next;
            }
            stop();
            frame = next;
            refreshTimelineSelection();
            drawPreview();
            vp.requestDraw();
            strip.querySelector(`.frame-card[data-pos="${next}"]`)?.scrollIntoView({ inline: 'nearest', block: 'nearest' });
        } else if (e.key === 'Home' || e.key === 'End') {
            e.preventDefault();
            const next = e.key === 'Home' ? 0 : f.length - 1;
            tsel = new Set([next]);
            tanchor = next;
            stop();
            frame = next;
            refreshTimelineSelection();
            drawPreview();
            vp.requestDraw();
        } else if (e.key === 'Delete' || e.key === 'Backspace') {
            e.preventDefault();
            e.stopPropagation();
            removeFrames();
        } else if (e.key === 'Escape') {
            tsel.clear();
            refreshTimelineSelection();
        }
    });

    function refreshTimelineSelection() {
        strip.querySelectorAll('.frame-card').forEach(c => {
            const p = Number(c.dataset.pos);
            c.classList.toggle('selected', tsel.has(p));
            c.classList.toggle('current', p === frame);
        });
        updateTimelineButtons();
    }

    // ----------------------------------------------------------- operations

    /** Makes sure an animation is selected; returns the new name when one had to be created. */
    function ensureAnimation() {
        if (current) {
            return null;
        }
        const name = uniqueName('anim');
        data.animations[name] = [];
        current = name;
        ui.set('current', current);
        return name;
    }

    function commitFrames(nextSel) {
        if (nextSel) {
            tsel = new Set(nextSel);
        }
        save();
        renderList();
        renderTimeline();
        renderInspector();
        vp.requestDraw();
    }

    function appendFrames(cells) {
        if (!cells.length || !img) {
            return;
        }
        const created = ensureAnimation();
        const f = data.animations[current];
        const start = f.length;
        f.push(...cells);
        commitFrames(cells.map((_, i) => start + i));
        requestAnimationFrame(() => { strip.scrollLeft = strip.scrollWidth; });
        if (created) {
            list.startRename(created);
        }
    }

    function insertFrames(at, cells) {
        if (!cells.length) {
            return;
        }
        const created = ensureAnimation();
        const f = data.animations[current];
        at = clamp(at, 0, f.length);
        f.splice(at, 0, ...cells);
        commitFrames(cells.map((_, i) => at + i));
        if (created) {
            list.startRename(created);
        }
    }

    function insertBeforeSelection() {
        if (!tsel.size || !sel.length) {
            return;
        }
        insertFrames(Math.min(...tsel), sel);
    }

    function moveFrames(positions, to) {
        const f = data.animations[current];
        if (!f || !positions.length) {
            return;
        }
        const set = new Set(positions);
        const moving = positions.map(p => f[p]);
        const insertAt = to - positions.filter(p => p < to).length;
        const rest = f.filter((_, i) => !set.has(i));
        rest.splice(insertAt, 0, ...moving);
        if (rest.every((v, i) => v === f[i])) {
            return;
        }
        data.animations[current] = rest;
        frame = insertAt;
        commitFrames(moving.map((_, i) => insertAt + i));
    }

    function removeFrames() {
        const f = data.animations[current];
        if (!f || !tsel.size) {
            return;
        }
        const first = Math.min(...tsel);
        data.animations[current] = f.filter((_, i) => !tsel.has(i));
        const len = data.animations[current].length;
        frame = clamp(first, 0, Math.max(0, len - 1));
        commitFrames(len ? [Math.min(first, len - 1)] : []);
        strip.focus({ preventScroll: true });
    }

    function duplicateFrames() {
        const f = data.animations[current];
        if (!f || !tsel.size) {
            return;
        }
        const positions = [...tsel].sort((a, b) => a - b);
        const at = positions[positions.length - 1] + 1;
        const copies = positions.map(p => f[p]);
        f.splice(at, 0, ...copies);
        commitFrames(copies.map((_, i) => at + i));
    }

    function reverseFrames() {
        const f = data.animations[current];
        if (!f || f.length < 2) {
            return;
        }
        if (tsel.size > 1) {
            const positions = [...tsel].sort((a, b) => a - b);
            const vals = positions.map(p => f[p]).reverse();
            positions.forEach((p, i) => { f[p] = vals[i]; });
        } else {
            f.reverse();
        }
        commitFrames();
    }

    function selectAnimation(name, fromList = false) {
        current = name && data.animations[name] ? name : null;
        ui.set('current', current);
        if (!fromList) {
            list.setSelected(current);
        }
        tsel.clear();
        tanchor = -1;
        frame = 0;
        dupBtn.disabled = !current;
        delBtn.disabled = !current;
        renderTimeline();
        renderInspector();
        vp.requestDraw();
    }

    function addAnimation() {
        const name = uniqueName('anim');
        data.animations[name] = [...sel];
        current = name;
        tsel.clear();
        frame = 0;
        save();
        renderAll();
        list.startRename(name);
    }

    function duplicateAnimation() {
        if (!current) {
            return;
        }
        const name = uniqueName(`${current}_copy`);
        const out = {};
        for (const [k, v] of Object.entries(data.animations)) {
            out[k] = v;
            if (k === current) {
                out[name] = [...v];
            }
        }
        data.animations = out;
        current = name;
        save();
        renderAll();
        list.startRename(name);
    }

    function renameAnimation(oldName, newName) {
        if (validateName(newName, oldName) || oldName === newName) {
            return;
        }
        renameKey(oldName, newName);
        if (current === oldName) {
            current = newName;
        }
        save();
        renderAll();
    }

    function deleteAnimation(name) {
        if (!name || !data.animations[name]) {
            return;
        }
        const all = names();
        const idx = all.indexOf(name);
        delete data.animations[name];
        const rest = names();
        stop();
        selectAnimation(rest.length ? rest[Math.min(idx, rest.length - 1)] : null);
        save();
        renderAll();
        list.el.focus({ preventScroll: true });
        toast(`Deleted “${name}”. ${MOD}+Z to undo.`);
    }

    function setGrid(patch) {
        Object.assign(data, patch);
        const n = total();
        sel = sel.filter(c => c < n);
        renderReadouts();
        renderInspector();
        renderList();
        renderTimelineSoon();
        vp.requestDraw();
    }

    function setPadding(key, v) {
        if (v > 0) {
            data[key] = v;
        } else {
            delete data[key];
        }
        renderReadouts();
        renderInspector();
        renderTimelineSoon();
        drawListThumbs(true);
        vp.requestDraw();
    }

    function setFps(v) {
        data.fps = v;
        renderList();
        renderInspector();
        tlMeta.textContent = current ? `${K.plural(frames().length, 'frame')} · ${(frames().length / fps()).toFixed(2)}s` : '';
    }

    // ------------------------------------------------------------- playback

    function togglePlay() {
        if (playing) {
            stop();
        } else {
            play();
        }
    }

    function play() {
        const f = frames();
        if (!f.length) {
            return;
        }
        if (!loop && frame >= f.length - 1) {
            frame = 0;
        }
        playing = true;
        lastAdvance = performance.now();
        drawPreview();
    }

    function stop() {
        if (!playing) {
            return;
        }
        playing = false;
        drawPreview();
        vp.requestDraw();
    }

    function seek(pos) {
        const f = frames();
        if (!f.length) {
            return;
        }
        frame = clamp(pos, 0, f.length - 1);
        drawPreview();
        updatePlayhead();
        vp.requestDraw();
    }

    function step(dir) {
        const f = frames();
        if (!f.length) {
            return;
        }
        stop();
        let next = frame + dir;
        if (loop) {
            next = (next + f.length) % f.length;
        }
        seek(next);
    }

    function toggleLoop() {
        loop = !loop;
        ui.set('loop', loop);
        loopBtn.setAttribute('aria-pressed', String(loop));
    }

    function toggleOnion() {
        onion = !onion;
        ui.set('onion', onion);
        onionBtn.setAttribute('aria-pressed', String(onion));
        drawPreview();
    }

    function tick(now) {
        if (playing) {
            const f = frames();
            const dur = 1000 / fps();
            if (!f.length) {
                stop();
            } else if (now - lastAdvance >= dur) {
                let steps = Math.floor((now - lastAdvance) / dur);
                if (steps > 4) {
                    steps = 1;
                    lastAdvance = now;
                } else {
                    lastAdvance += steps * dur;
                }
                let next = frame + steps;
                if (next >= f.length) {
                    if (loop) {
                        next %= f.length;
                    } else {
                        next = f.length - 1;
                        playing = false;
                    }
                }
                frame = next;
                drawPreview();
                updatePlayhead();
                vp.requestDraw();
            }
        }
        drawListThumbs();
        requestAnimationFrame(tick);
    }
    requestAnimationFrame(tick);

    // ---------------------------------------------------------- view toggles

    function toggleNumbers() {
        showNumbers = !showNumbers;
        ui.set('numbers', showNumbers);
        numbersBtn.setAttribute('aria-pressed', String(showNumbers));
        vp.requestDraw();
    }

    function togglePixelGrid() {
        vp.pixelGrid = !vp.pixelGrid;
        ui.set('pixelGrid', vp.pixelGrid);
        gridBtn.setAttribute('aria-pressed', String(vp.pixelGrid));
        vp.requestDraw();
    }

    function togglePane(key) {
        ui.set(key, !ui.get(key, true));
        applyPaneVisibility();
    }

    function applyPaneVisibility() {
        const vis = { showList: [listPane, listSplit, listToggle], showInspector: [inspectorPane, inspSplit, inspectorToggle], showTimeline: [timelinePane, tlSplit, timelineToggle] };
        for (const [key, [pane, split, btn]] of Object.entries(vis)) {
            const on = ui.get(key, true);
            pane.classList.toggle('hidden', !on);
            split.classList.toggle('hidden', !on);
            btn.setAttribute('aria-pressed', String(on));
        }
        renderTimelineSoon();
    }

    new ResizeObserver(() => drawPreview()).observe(previewBox);

    // -------------------------------------------------------------- keyboard

    window.addEventListener('keydown', (e) => {
        if (K.isTyping(e) || e.ctrlKey || e.metaKey) {
            return;
        }
        const inList = e.target instanceof Node && list.el.contains(e.target);
        const inStrip = e.target instanceof Node && strip.contains(e.target);
        if (e.key === 'Escape') {
            if (sheetDrag || tdrag) {
                sheetDrag = null;
                tdrag = null;
                hideGhost();
                hideDropMarker();
                vp.requestDraw();
                return;
            }
            if (!inStrip) {
                setSel([], -1);
            }
            return;
        }
        if (inList || inStrip || e.altKey) {
            return;
        }
        switch (e.key) {
            case 'Enter':
                if (sel.length) {
                    e.preventDefault();
                    appendFrames(sel);
                }
                break;
            case ',':
            case 'ArrowLeft':
                e.preventDefault();
                step(-1);
                break;
            case '.':
            case 'ArrowRight':
                e.preventDefault();
                step(1);
                break;
            case '0':
                vp.fit();
                break;
            case '1':
                vp.zoomTo(1);
                break;
            case '+':
            case '=':
                vp.zoomStep(1);
                break;
            case '-':
                vp.zoomStep(-1);
                break;
            case 'g':
                togglePixelGrid();
                break;
            case 'n':
                toggleNumbers();
                break;
            case 'b':
                bgBtn.cycle();
                break;
        }
    });

    // -------------------------------------------------------------- messages

    function normalize(d) {
        return {
            ...d,
            image: d.image || '',
            columns: Math.max(1, Number(d.columns) || 1),
            rows: Math.max(1, Number(d.rows) || 1),
            fps: Math.max(1, Number(d.fps) || 10),
            animations: d.animations || {}
        };
    }

    function requestImage() {
        if (!data.image) {
            img = null;
            imageError = null;
            loadedPath = null;
            vp.setImage(null);
            renderAll();
            return;
        }
        post({ type: 'resolveImage', path: data.image });
    }

    K.onMessage(async (m) => {
        switch (m.type) {
            case 'init':
                data = normalize(m.data);
                current = ui.get('current', null);
                if (!current || !data.animations[current]) {
                    current = names()[0] || null;
                }
                renderAll();
                requestImage();
                break;
            case 'dataChanged': {
                const prevImage = data.image;
                data = normalize(m.data);
                if (current && !data.animations[current]) {
                    current = names()[0] || null;
                }
                frame = clamp(frame, 0, Math.max(0, frames().length - 1));
                sheetDrag = null;
                tdrag = null;
                renderAll();
                if (data.image !== prevImage) {
                    requestImage();
                }
                break;
            }
            case 'imageSelected':
                data.image = m.path;
                save();
                renderToolbar();
                requestImage();
                break;
            case 'imageUri':
                if (m.path !== data.image) {
                    return;
                }
                if (m.error) {
                    img = null;
                    imageError = m.error;
                    vp.setImage(null);
                    renderAll();
                    return;
                }
                try {
                    const next = await K.loadImage(m.uri);
                    const keepView = loadedPath === m.path;
                    img = next;
                    imageError = null;
                    loadedPath = m.path;
                    vp.setImage(img, keepView);
                    zoomLabel.textContent = K.formatZoom(vp.zoom);
                } catch {
                    img = null;
                    imageError = `Could not load ${data.image}`;
                }
                renderAll();
                break;
        }
    });

    renderAll();
    post({ type: 'ready' });
})();
