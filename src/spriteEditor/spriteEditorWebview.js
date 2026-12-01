/**
 * xs sprite editor (.xssprite) — webview side.
 * Data format: { image: string, sprites: { [name]: { x, y, width, height } } }
 */
(function () {
    'use strict';

    const K = window.XsKit;
    const { h, icon, iconButton, button, ui, post, toast, clamp } = K;
    const MOD = /Mac|iPhone|iPad/.test(navigator.platform) ? 'Cmd' : 'Ctrl';

    // ------------------------------------------------------------------ state

    let data = { image: '', sprites: {} };
    let img = null;
    let imageError = null;
    let loadedPath = null;
    let selected = null;
    let hovered = null;
    let drag = null;
    let hoverPixel = null;
    let snap = ui.get('snap', 1);
    let showLabels = ui.get('labels', true);
    let showCenter = ui.get('showCenter', true);

    const names = () => Object.keys(data.sprites);
    const colorOf = (name, a = 1) => K.colorFor(Math.max(0, names().indexOf(name)), a);
    const save = () => post({ type: 'update', data });

    function uniqueName(base) {
        base = (base || 'sprite').replace(/\s+/g, '_');
        let n = 0;
        while (data.sprites[`${base}_${n}`]) {
            n++;
        }
        return `${base}_${n}`;
    }

    function imageStem() {
        const file = (data.image || '').split(/[\\/]/).pop() || 'sprite';
        return file.replace(/\.[^.]+$/, '').replace(/[^A-Za-z0-9_-]+/g, '_') || 'sprite';
    }

    function renameKey(oldName, newName) {
        const out = {};
        for (const [k, v] of Object.entries(data.sprites)) {
            out[k === oldName ? newName : k] = v;
        }
        data.sprites = out;
    }

    function validateName(value, oldName) {
        if (!value) {
            return 'Name cannot be empty';
        }
        if (value !== oldName && data.sprites[value]) {
            return `A sprite named "${value}" already exists`;
        }
        return null;
    }

    const snapV = (v) => Math.round(v / snap) * snap;
    const sameRect = (a, b) => a && b && a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
    const outOfBounds = (r) => !!img && (r.x < 0 || r.y < 0 || r.x + r.width > img.width || r.y + r.height > img.height);

    // -------------------------------------------------------------------- DOM

    const app = document.getElementById('app');

    // Toolbar
    const imageChip = h('button', { class: 'image-chip', type: 'button', title: 'Change sprite sheet image', onClick: () => post({ type: 'browse' }) });
    const snapSelect = h('select', { class: 'input', title: 'Snap drawing, moving and resizing to a pixel grid', style: { width: '74px' } },
        [1, 2, 4, 8, 16, 32].map(v => h('option', { value: String(v) }, v === 1 ? 'Snap: 1px' : `Snap: ${v}`)));
    snapSelect.value = String(snap);
    snapSelect.addEventListener('change', () => {
        snap = Number(snapSelect.value) || 1;
        ui.set('snap', snap);
    });
    const labelsBtn = iconButton({ icon: 'tag', title: 'Show sprite names on the sheet (L)', toggle: true, pressed: showLabels, onClick: () => toggleLabels() });
    const gridBtn = iconButton({ icon: 'table', title: 'Show pixel grid when zoomed in (G)', toggle: true, pressed: ui.get('pixelGrid', true), onClick: () => togglePixelGrid() });
    const zoomLabel = h('button', { class: 'zoom-label', type: 'button', title: 'Fit to view (0)', onClick: () => vp.fit() }, '100%');
    const listToggle = iconButton({ icon: 'layout-sidebar-left', title: 'Toggle sprite list', toggle: true, pressed: ui.get('showList', true), onClick: () => togglePane('showList') });
    const inspectorToggle = iconButton({ icon: 'layout-sidebar-right', title: 'Toggle inspector', toggle: true, pressed: ui.get('showInspector', true), onClick: () => togglePane('showInspector') });

    const toolbar = h('div', { class: 'toolbar' },
        imageChip,
        h('div', { class: 'sep' }),
        snapSelect,
        labelsBtn,
        gridBtn,
        h('div', { class: 'spacer' }),
        iconButton({ icon: 'zoom-out', title: 'Zoom out (-)', onClick: () => vp.zoomStep(-1) }),
        zoomLabel,
        iconButton({ icon: 'zoom-in', title: 'Zoom in (+)', onClick: () => vp.zoomStep(1) }),
        iconButton({ icon: 'screen-full', title: 'Fit to view (0)', onClick: () => vp.fit() }),
        h('div', { class: 'sep' }),
        listToggle,
        inspectorToggle
    );

    // Sprite list pane
    const countBadge = h('span', { class: 'count' }, '0');
    const dupBtn = iconButton({ icon: 'copy', title: 'Duplicate sprite', onClick: () => duplicateSelected() });
    const delBtn = iconButton({ icon: 'trash', title: 'Delete sprite (Del)', onClick: () => deleteSprite(selected) });
    const filterInput = h('input', { type: 'text', placeholder: 'Filter sprites', spellcheck: 'false', 'aria-label': 'Filter sprites' });
    const listPane = h('div', { class: 'pane sidebar' },
        h('div', { class: 'pane-header' }, 'Sprites', countBadge,
            h('div', { class: 'actions' },
                iconButton({ icon: 'add', title: 'New sprite (or drag on the sheet)', onClick: () => addSprite() }),
                dupBtn, delBtn)),
        h('div', { class: 'filter' }, icon('filter'), filterInput));

    const list = new K.ListView(listPane, {
        label: 'Sprites',
        emptyContent: () => h('div', null,
            h('div', null, 'No sprites yet.'),
            h('div', null, 'Drag a rectangle on the sheet,'),
            h('div', null, 'or use ', h('b', null, 'Detect sprites'), ' in the inspector.')),
        onSelect: (id) => select(id, { reveal: true, fromList: true }),
        onHover: (id) => {
            hovered = id;
            vp.requestDraw();
        },
        validateName,
        onRename: (oldName, newName) => rename(oldName, newName),
        onDelete: (id) => deleteSprite(id),
        onActivate: (id) => {
            const r = data.sprites[id];
            if (r) {
                vp.reveal(r);
            }
        },
        onRendered: () => drawListThumbs()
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

    // Viewport
    const center = h('div', { class: 'center' });
    const vp = new K.PixelViewport(center, {
        pixelGrid: ui.get('pixelGrid', true),
        onDraw: drawOverlay,
        onPointerDown,
        onPointerMove,
        onPointerUp,
        onHover,
        onDoubleClick: (e, pt) => {
            const hit = spriteAt(pt);
            if (hit) {
                select(hit);
                list.startRename(hit);
            }
        },
        onViewChange: () => {
            zoomLabel.textContent = K.formatZoom(vp.zoom);
        }
    });
    const emptyState = h('div', { class: 'empty-state' });
    center.append(emptyState);
    const bgBtn = K.canvasBackgroundButton(vp, () => {
        drawListThumbs();
        renderPreview();
    });
    gridBtn.after(bgBtn);

    // Inspector pane
    const nameInput = h('input', { class: 'input', type: 'text', spellcheck: 'false', 'aria-label': 'Sprite name' });
    const fx = K.numberField({ label: 'X', title: 'Left edge in pixels', min: -99999, onInput: v => editRect({ x: v }, false), onCommit: () => save() });
    const fy = K.numberField({ label: 'Y', title: 'Top edge in pixels', min: -99999, onInput: v => editRect({ y: v }, false), onCommit: () => save() });
    const fw = K.numberField({ label: 'W', title: 'Width in pixels', min: 1, onInput: v => editRect({ width: v }, false), onCommit: () => save() });
    const fh = K.numberField({ label: 'H', title: 'Height in pixels', min: 1, onInput: v => editRect({ height: v }, false), onCommit: () => save() });
    const previewCanvas = h('canvas');
    const previewScale = h('span', { class: 'preview-badge' });
    const previewBox = h('div', { class: 'preview-box sprite-preview' }, previewCanvas, previewScale);
    const centerCheck = h('input', { type: 'checkbox', checked: showCenter });
    centerCheck.addEventListener('change', () => {
        showCenter = centerCheck.checked;
        ui.set('showCenter', showCenter);
        renderPreview();
    });
    const oobWarning = h('div', { class: 'hint warning-hint' }, icon('warning'), ' Extends past the image edge.');

    const spriteSection = K.section('Sprite', { key: 'sprite' });
    const spriteFields = h('div', { class: 'sprite-fields' },
        h('label', { class: 'field' }, h('span', { class: 'field-label' }, 'Name'), nameInput),
        h('div', { class: 'field-grid' }, fx.el, fy.el, fw.el, fh.el),
        oobWarning,
        previewBox,
        h('label', { class: 'check' }, centerCheck, 'Show center'),
        h('div', { class: 'btn-row' },
            button('Fit to content', { iconName: 'wand', title: 'Snap the rectangle to the opaque pixels it touches', onClick: () => fitSelectedToContent() }),
            button('Duplicate', { iconName: 'copy', onClick: () => duplicateSelected() })));
    const spriteEmpty = h('div', { class: 'hint' }, 'Select a sprite, or drag on the sheet to draw a new one.');
    spriteSection.body.append(spriteFields, spriteEmpty);

    const sheetSection = K.section('Sheet', { key: 'sheet' });
    const sheetInfo = h('dl', { class: 'kv' });
    const cellW = K.numberField({ label: 'W', title: 'Cell width', min: 1, value: ui.get('sliceW', 16), onCommit: v => ui.set('sliceW', v) });
    const cellH = K.numberField({ label: 'H', title: 'Cell height', min: 1, value: ui.get('sliceH', 16), onCommit: v => ui.set('sliceH', v) });
    const skipEmpty = h('input', { type: 'checkbox', checked: ui.get('skipEmpty', true) });
    skipEmpty.addEventListener('change', () => ui.set('skipEmpty', skipEmpty.checked));
    sheetSection.body.append(
        sheetInfo,
        h('div', { class: 'subhead' }, 'Auto slice'),
        h('div', { class: 'hint' }, 'Detect finds every separate shape on transparent background. Grid cuts the sheet into equal cells.'),
        button('Detect sprites', { primary: true, iconName: 'sparkle', onClick: () => detectSprites() }),
        h('div', { class: 'field-grid' }, cellW.el, cellH.el),
        h('label', { class: 'check' }, skipEmpty, 'Skip empty cells'),
        button('Slice into grid', { iconName: 'table', onClick: () => sliceGrid() })
    );

    const keysSection = K.section('Shortcuts', { key: 'keys', collapsed: true });
    keysSection.body.append(h('dl', { class: 'kv keys' },
        ...[
            ['Drag on empty area', 'Draw sprite'],
            ['Drag sprite / handles', 'Move / resize'],
            ['Arrows', 'Nudge (Shift: ×10)'],
            ['Alt + Arrows', 'Resize'],
            ['[ and ]', 'Previous / next sprite'],
            ['F2 / double-click', 'Rename'],
            ['Del', 'Delete'],
            ['Space + drag', 'Pan'],
            [`${MOD} + wheel`, 'Zoom'],
            ['0 / 1', 'Fit / 100%'],
            ['G / L / B', 'Pixel grid / labels / background'],
            [`${MOD} + Z`, 'Undo']
        ].flatMap(([k, v]) => [h('dt', null, k), h('dd', null, v)])));

    const inspectorPane = h('div', { class: 'pane inspector' }, spriteSection.el, sheetSection.el, keysSection.el);

    // Status bar
    const stCursor = h('span', { class: 'item' });
    const stColor = h('span', { class: 'item' });
    const stSel = h('span', { class: 'item' });
    const statusbar = h('div', { class: 'statusbar' }, stCursor, stColor, stSel,
        h('span', { class: 'hints' }, 'Drag to draw · ', h('kbd', null, 'Space'), ' drag to pan · ', h('kbd', null, MOD), ' + wheel to zoom'));

    const listSplit = K.splitter({ target: listPane, axis: 'x', min: 160, max: 480, key: 'listWidth', initial: 230 });
    const inspSplit = K.splitter({ target: inspectorPane, axis: 'x', invert: true, min: 220, max: 520, key: 'inspectorWidth', initial: 280 });

    app.append(toolbar, h('div', { class: 'workspace' }, listPane, listSplit, center, inspSplit, inspectorPane), statusbar);

    applyPaneVisibility();

    // ------------------------------------------------------------- rendering

    function renderAll() {
        renderImageChip();
        renderList();
        renderInspector();
        renderEmptyState();
        renderStatus();
        vp.requestDraw();
    }

    function renderImageChip() {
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
    }

    function renderList() {
        const all = names();
        countBadge.textContent = String(all.length);
        list.setItems(all.map((n, i) => {
            const r = data.sprites[n];
            const oob = outOfBounds(r);
            return {
                id: n,
                label: n,
                detail: `${r.width}×${r.height}`,
                color: K.colorFor(i),
                thumb: true,
                warning: oob,
                title: `${n}\n${r.x}, ${r.y} — ${r.width}×${r.height}${oob ? '\nExtends past the image edge' : ''}`
            };
        }), selected);
        dupBtn.disabled = !selected;
        delBtn.disabled = !selected;
    }

    function drawListThumbs() {
        for (const [name, canvas] of list.thumbs) {
            const r = data.sprites[name];
            if (r) {
                K.drawThumb(canvas, img, r.x, r.y, r.width, r.height, { cssSize: { w: 28, h: 28 } });
            }
        }
    }

    function updateListRow(name) {
        const row = list.rowFor(name);
        const r = data.sprites[name];
        if (!row || !r) {
            return;
        }
        row.querySelector('.detail').textContent = `${r.width}×${r.height}`;
        const c = list.thumbs.get(name);
        if (c) {
            K.drawThumb(c, img, r.x, r.y, r.width, r.height, { cssSize: { w: 28, h: 28 } });
        }
    }

    function renderInspector() {
        const r = selected ? currentRect(selected) : null;
        spriteFields.style.display = r ? '' : 'none';
        spriteEmpty.style.display = r ? 'none' : '';
        spriteSection.header.querySelector('.section-title').textContent = r ? `Sprite · ${selected}` : 'Sprite';
        if (r) {
            if (document.activeElement !== nameInput) {
                nameInput.value = selected;
            }
            fx.set(r.x);
            fy.set(r.y);
            fw.set(r.width);
            fh.set(r.height);
            oobWarning.style.display = outOfBounds(r) ? '' : 'none';
            renderPreview();
        }

        sheetInfo.textContent = '';
        const rows = [
            ['Image', data.image ? data.image.split('/').pop() : '—'],
            ['Size', img ? `${img.width} × ${img.height}px` : '—'],
            ['Sprites', String(names().length)]
        ];
        for (const [k, v] of rows) {
            sheetInfo.append(h('dt', null, k), h('dd', { title: v }, v));
        }
    }

    function renderPreview() {
        const r = selected ? currentRect(selected) : null;
        if (!r) {
            return;
        }
        const w = previewBox.clientWidth || 240;
        const hgt = clamp(Math.round(w * 0.75), 120, 260);
        previewBox.style.height = `${hgt}px`;
        const info = K.drawThumb(previewCanvas, img, r.x, r.y, r.width, r.height, { cssSize: { w: w - 2, h: hgt - 2 }, maxScale: 16 });
        previewScale.textContent = info ? `${info.scale >= 1 ? info.scale : info.scale.toFixed(2)}×` : '';
        if (info && showCenter) {
            const ctx = previewCanvas.getContext('2d');
            const cx = Math.round(info.x + info.w / 2) + 0.5;
            const cy = Math.round(info.y + info.h / 2) + 0.5;
            ctx.strokeStyle = 'rgba(255, 64, 64, 0.9)';
            ctx.lineWidth = 1;
            ctx.beginPath();
            ctx.moveTo(cx - 8, cy);
            ctx.lineTo(cx + 8, cy);
            ctx.moveTo(cx, cy - 8);
            ctx.lineTo(cx, cy + 8);
            ctx.stroke();
        }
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
                h('p', null, 'Pick the image this file cuts sprites from. Then drag rectangles on it, or let the editor detect sprites for you.'),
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
        stCursor.textContent = '';
        stColor.textContent = '';
        if (hoverPixel && img) {
            stCursor.append(icon('location'), `${hoverPixel.x}, ${hoverPixel.y}`);
            const id = K.getImageData(img);
            if (id) {
                const i = (hoverPixel.y * img.width + hoverPixel.x) * 4;
                const [r, g, b, a] = [id.data[i], id.data[i + 1], id.data[i + 2], id.data[i + 3]];
                const hex = '#' + [r, g, b].map(v => v.toString(16).padStart(2, '0')).join('') + (a < 255 ? a.toString(16).padStart(2, '0') : '');
                stColor.append(h('span', { class: 'swatch-chip', style: { background: `rgba(${r},${g},${b},${a / 255})` } }), hex);
            }
        } else if (img) {
            stCursor.append(icon('file-media'), `${img.width} × ${img.height}`);
        }
        stSel.textContent = '';
        const r = drag?.rect || (selected && data.sprites[selected]);
        if (r) {
            stSel.append(icon('primitive-square'), `${drag?.mode === 'create' ? 'new' : selected}: ${r.x}, ${r.y} · ${r.width}×${r.height}`);
        }
    }

    // --------------------------------------------------------------- overlay

    function currentRect(name) {
        if (drag && drag.rect && drag.name === name) {
            return drag.rect;
        }
        return data.sprites[name];
    }

    function drawOverlay(ctx, v) {
        if (!img) {
            return;
        }
        const all = names();
        ctx.font = `11px ${K.cssVar('--vscode-font-family', 'sans-serif')}`;
        ctx.textBaseline = 'middle';

        // hover pixel
        if (hoverPixel && v.zoom >= 4 && !drag) {
            const s = v.rectToScreen({ x: hoverPixel.x, y: hoverPixel.y, width: 1, height: 1 });
            ctx.strokeStyle = 'rgba(255,255,255,0.8)';
            ctx.lineWidth = 1;
            ctx.strokeRect(s.x + 0.5, s.y + 0.5, s.w - 1, s.h - 1);
        }

        all.forEach((name, i) => {
            if (name === selected) {
                return; // drawn last, on top
            }
            drawSprite(ctx, v, name, currentRect(name), K.colorFor(i), false, name === hovered);
        });
        if (selected && data.sprites[selected]) {
            drawSprite(ctx, v, selected, currentRect(selected), colorOf(selected), true, false);
        }

        if (drag && drag.mode === 'create' && drag.rect) {
            const s = v.rectToScreen(drag.rect);
            ctx.fillStyle = 'rgba(55, 148, 255, 0.15)';
            ctx.fillRect(s.x, s.y, s.w, s.h);
            ctx.setLineDash([4, 3]);
            ctx.strokeStyle = K.cssVar('--xs-selection', '#3794ff');
            ctx.lineWidth = 1;
            ctx.strokeRect(s.x + 0.5, s.y + 0.5, s.w - 1, s.h - 1);
            ctx.setLineDash([]);
            sizePill(ctx, s, `${drag.rect.width} × ${drag.rect.height}`);
        }
    }

    function drawSprite(ctx, v, name, r, color, isSel, isHover) {
        const s = v.rectToScreen(r);
        const tint = (a) => color.replace(')', ` / ${a})`);
        ctx.fillStyle = tint(isSel ? 0.16 : isHover ? 0.14 : 0.05);
        ctx.fillRect(s.x, s.y, s.w, s.h);
        ctx.strokeStyle = color;
        ctx.lineWidth = isSel ? 2 : 1;
        if (isSel) {
            ctx.strokeRect(s.x, s.y, s.w, s.h);
        } else {
            ctx.strokeRect(s.x + 0.5, s.y + 0.5, s.w - 1, s.h - 1);
        }

        if (showLabels && (isSel || isHover || s.w >= 28)) {
            const text = name;
            const tw = Math.ceil(ctx.measureText(text).width) + 10;
            const lh = 16;
            let ly = s.y - lh - 2;
            if (ly < 0) {
                ly = s.y + 2;
            }
            const lw = isSel || isHover ? tw : Math.min(tw, Math.max(s.w, 20));
            ctx.save();
            ctx.beginPath();
            ctx.rect(s.x, ly, lw, lh);
            ctx.clip();
            ctx.fillStyle = isSel ? color : 'rgba(0,0,0,0.72)';
            ctx.fillRect(s.x, ly, lw, lh);
            ctx.fillStyle = isSel ? '#000' : color;
            ctx.fillText(text, s.x + 5, ly + lh / 2 + 0.5);
            ctx.restore();
        }

        if (isSel) {
            for (const hd of handlesFor(s)) {
                ctx.fillStyle = '#fff';
                ctx.strokeStyle = color;
                ctx.lineWidth = 1.5;
                ctx.fillRect(hd.x - 4, hd.y - 4, 8, 8);
                ctx.strokeRect(hd.x - 4, hd.y - 4, 8, 8);
            }
            if (drag && drag.name === name) {
                sizePill(ctx, s, drag.mode === 'move' ? `${r.x}, ${r.y}` : `${r.width} × ${r.height}`);
            }
        }
    }

    function sizePill(ctx, s, text) {
        const tw = Math.ceil(ctx.measureText(text).width) + 12;
        const x = Math.round(s.x + s.w / 2 - tw / 2);
        const y = s.y + s.h + 8;
        ctx.fillStyle = K.cssVar('--xs-selection', '#3794ff');
        ctx.beginPath();
        ctx.roundRect(x, y, tw, 18, 9);
        ctx.fill();
        ctx.fillStyle = '#fff';
        ctx.fillText(text, x + 6, y + 9.5);
    }

    function handlesFor(s) {
        const x0 = s.x;
        const y0 = s.y;
        const x1 = s.x + s.w;
        const y1 = s.y + s.h;
        const mx = (x0 + x1) / 2;
        const my = (y0 + y1) / 2;
        const out = [
            { id: 'nw', x: x0, y: y0 }, { id: 'ne', x: x1, y: y0 },
            { id: 'se', x: x1, y: y1 }, { id: 'sw', x: x0, y: y1 }
        ];
        if (s.w >= 24) {
            out.push({ id: 'n', x: mx, y: y0 }, { id: 's', x: mx, y: y1 });
        }
        if (s.h >= 24) {
            out.push({ id: 'e', x: x1, y: my }, { id: 'w', x: x0, y: my });
        }
        return out;
    }

    // ------------------------------------------------------------ hit-testing

    function handleAt(pt) {
        if (!selected || !data.sprites[selected]) {
            return null;
        }
        const s = vp.rectToScreen(data.sprites[selected]);
        for (const hd of handlesFor(s)) {
            if (Math.abs(pt.sx - hd.x) <= 6 && Math.abs(pt.sy - hd.y) <= 6) {
                return hd.id;
            }
        }
        // edges (anywhere along them)
        const tol = 4;
        const inX = pt.sx >= s.x - tol && pt.sx <= s.x + s.w + tol;
        const inY = pt.sy >= s.y - tol && pt.sy <= s.y + s.h + tol;
        if (inX && Math.abs(pt.sy - s.y) <= tol) {
            return 'n';
        }
        if (inX && Math.abs(pt.sy - (s.y + s.h)) <= tol) {
            return 's';
        }
        if (inY && Math.abs(pt.sx - s.x) <= tol) {
            return 'w';
        }
        if (inY && Math.abs(pt.sx - (s.x + s.w)) <= tol) {
            return 'e';
        }
        return null;
    }

    function spriteAt(pt) {
        const inside = (r) => pt.x >= r.x && pt.x < r.x + r.width && pt.y >= r.y && pt.y < r.y + r.height;
        if (selected && data.sprites[selected] && inside(data.sprites[selected])) {
            return selected;
        }
        let best = null;
        let bestArea = Infinity;
        for (const [n, r] of Object.entries(data.sprites)) {
            if (inside(r) && r.width * r.height < bestArea) {
                best = n;
                bestArea = r.width * r.height;
            }
        }
        return best;
    }

    const CURSORS = { n: 'ns-resize', s: 'ns-resize', e: 'ew-resize', w: 'ew-resize', nw: 'nwse-resize', se: 'nwse-resize', ne: 'nesw-resize', sw: 'nesw-resize' };

    // ------------------------------------------------------------ interaction

    function clampEdgeX(v) {
        return img ? clamp(v, 0, img.width) : v;
    }
    function clampEdgeY(v) {
        return img ? clamp(v, 0, img.height) : v;
    }

    function onPointerDown(e, pt) {
        const handle = handleAt(pt);
        if (handle) {
            drag = { mode: 'resize', handle, name: selected, orig: { ...data.sprites[selected] }, start: pt, rect: { ...data.sprites[selected] }, moved: false };
            return;
        }
        const hit = spriteAt(pt);
        if (hit) {
            if (hit !== selected) {
                select(hit);
            }
            drag = { mode: 'move', name: hit, orig: { ...data.sprites[hit] }, start: pt, rect: { ...data.sprites[hit] }, moved: false };
            return;
        }
        const sx = clampEdgeX(snapV(pt.x));
        const sy = clampEdgeY(snapV(pt.y));
        drag = { mode: 'create', name: null, start: { ...pt, x: sx, y: sy }, rect: null, moved: false };
    }

    function onPointerMove(e, pt, captured) {
        if (!drag || !captured) {
            return;
        }
        if (!drag.moved && Math.hypot(pt.sx - drag.start.sx, pt.sy - drag.start.sy) < 3) {
            return;
        }
        drag.moved = true;
        if (drag.mode === 'create') {
            const x = clampEdgeX(snapV(pt.x));
            const y = clampEdgeY(snapV(pt.y));
            drag.rect = {
                x: Math.min(drag.start.x, x),
                y: Math.min(drag.start.y, y),
                width: Math.abs(x - drag.start.x),
                height: Math.abs(y - drag.start.y)
            };
        } else if (drag.mode === 'move') {
            const o = drag.orig;
            let nx = snapV(o.x + (pt.x - drag.start.x));
            let ny = snapV(o.y + (pt.y - drag.start.y));
            if (img && !e.altKey) {
                nx = clamp(nx, 0, Math.max(0, img.width - o.width));
                ny = clamp(ny, 0, Math.max(0, img.height - o.height));
            }
            drag.rect = { ...o, x: nx, y: ny };
        } else if (drag.mode === 'resize') {
            const o = drag.orig;
            let x0 = o.x;
            let y0 = o.y;
            let x1 = o.x + o.width;
            let y1 = o.y + o.height;
            const hd = drag.handle;
            const px = clampEdgeX(snapV(pt.x));
            const py = clampEdgeY(snapV(pt.y));
            if (hd.includes('w')) {
                x0 = Math.min(px, x1 - 1);
            }
            if (hd.includes('e')) {
                x1 = Math.max(px, x0 + 1);
            }
            if (hd.includes('n')) {
                y0 = Math.min(py, y1 - 1);
            }
            if (hd.includes('s')) {
                y1 = Math.max(py, y0 + 1);
            }
            drag.rect = { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
        }
        vp.requestDraw();
        renderStatus();
        if (drag.mode !== 'create') {
            renderInspector();
            updateListRowLive(drag.name, drag.rect);
        }
    }

    function updateListRowLive(name, r) {
        const row = list.rowFor(name);
        if (row) {
            row.querySelector('.detail').textContent = `${r.width}×${r.height}`;
        }
    }

    function onPointerUp(e, pt, cancelled) {
        const d = drag;
        drag = null;
        if (!d) {
            return;
        }
        if (cancelled) {
            renderAll();
            return;
        }
        if (d.mode === 'create') {
            if (d.moved && d.rect && d.rect.width >= 1 && d.rect.height >= 1) {
                const name = uniqueName('sprite');
                data.sprites[name] = d.rect;
                selected = name;
                save();
                renderAll();
                list.startRename(name);
            } else {
                select(null);
            }
            return;
        }
        if (d.moved && d.rect && !sameRect(d.rect, d.orig)) {
            data.sprites[d.name] = d.rect;
            save();
            updateListRow(d.name);
        }
        renderInspector();
        renderStatus();
        vp.requestDraw();
    }

    function onHover(pt) {
        let next = null;
        if (pt && img && vp.isInsideImage(pt)) {
            next = { x: Math.floor(pt.x), y: Math.floor(pt.y) };
        }
        const changed = (next?.x !== hoverPixel?.x) || (next?.y !== hoverPixel?.y);
        hoverPixel = next;

        if (!drag) {
            const h0 = pt ? handleAt(pt) : null;
            const hit = pt ? spriteAt(pt) : null;
            vp.setCursor(h0 ? CURSORS[h0] : hit ? (hit === selected ? 'move' : 'pointer') : 'crosshair');
            if (hit !== hovered) {
                hovered = hit;
                list.el.querySelectorAll('.list-row.peek').forEach(r => r.classList.remove('peek'));
                if (hit) {
                    list.rowFor(hit)?.classList.add('peek');
                }
                vp.requestDraw();
            }
        }
        if (changed) {
            renderStatus();
            if (vp.zoom >= 4) {
                vp.requestDraw();
            }
        }
    }

    // ----------------------------------------------------------- operations

    function select(name, { reveal = false, fromList = false } = {}) {
        selected = name && data.sprites[name] ? name : null;
        if (!fromList) {
            list.setSelected(selected);
        }
        dupBtn.disabled = !selected;
        delBtn.disabled = !selected;
        if (reveal && selected) {
            vp.reveal(data.sprites[selected]);
        }
        renderInspector();
        renderStatus();
        vp.requestDraw();
    }

    function rename(oldName, newName) {
        if (validateName(newName, oldName) || oldName === newName) {
            return;
        }
        renameKey(oldName, newName);
        if (selected === oldName) {
            selected = newName;
        }
        save();
        renderAll();
    }

    function deleteSprite(name) {
        if (!name || !data.sprites[name]) {
            return;
        }
        const all = names();
        const idx = all.indexOf(name);
        delete data.sprites[name];
        const rest = names();
        selected = rest.length ? rest[Math.min(idx, rest.length - 1)] : null;
        save();
        renderAll();
        list.el.focus({ preventScroll: true });
        toast(`Deleted “${name}”. ${MOD}+Z to undo.`);
    }

    function addSprite() {
        if (!img) {
            post({ type: 'browse' });
            return;
        }
        const size = Math.min(Math.max(16, snap), img.width, img.height);
        const c = vp.toImage({ clientX: vp.el.getBoundingClientRect().left + vp.width / 2, clientY: vp.el.getBoundingClientRect().top + vp.height / 2 });
        const x = clamp(snapV(c.x - size / 2), 0, img.width - size);
        const y = clamp(snapV(c.y - size / 2), 0, img.height - size);
        const name = uniqueName('sprite');
        data.sprites[name] = { x, y, width: size, height: size };
        selected = name;
        save();
        renderAll();
        list.startRename(name);
    }

    function duplicateSelected() {
        if (!selected) {
            return;
        }
        const r = data.sprites[selected];
        const base = selected.replace(/_\d+$/, '');
        const name = uniqueName(base);
        let x = r.x + r.width;
        let y = r.y;
        if (img && x + r.width > img.width) {
            x = r.x;
            y = Math.min(r.y + r.height, Math.max(0, img.height - r.height));
        }
        data.sprites[name] = { x, y, width: r.width, height: r.height };
        selected = name;
        save();
        renderAll();
        list.startRename(name);
    }

    function editRect(patch, commit) {
        if (!selected) {
            return;
        }
        data.sprites[selected] = { ...data.sprites[selected], ...patch };
        updateListRow(selected);
        renderPreview();
        renderStatus();
        oobWarning.style.display = outOfBounds(data.sprites[selected]) ? '' : 'none';
        vp.requestDraw();
        if (commit) {
            save();
        }
    }

    function nudge(dx, dy, resize) {
        if (!selected) {
            return;
        }
        const r = { ...data.sprites[selected] };
        if (resize) {
            r.width = Math.max(1, r.width + dx);
            r.height = Math.max(1, r.height + dy);
        } else {
            r.x += dx;
            r.y += dy;
        }
        data.sprites[selected] = r;
        saveSoon();
        updateListRow(selected);
        renderInspector();
        renderStatus();
        vp.requestDraw();
    }
    const saveSoon = K.debounce(save, 350);

    function cycle(dir) {
        const all = list.visibleItems().map(i => i.id);
        if (!all.length) {
            return;
        }
        const i = all.indexOf(selected);
        select(all[(i + dir + all.length) % all.length], { reveal: true });
    }

    // ---- pixel ops

    function pixels() {
        const id = K.getImageData(img);
        if (!id) {
            toast('Cannot read this image’s pixels.', 'error');
        }
        return id;
    }

    /**
     * Bounding box of the shapes a rough rectangle is "about": every 8-connected island of opaque
     * pixels that lies mostly inside `seed` (or, failing that, the island with the most pixels inside).
     * Islands the rectangle merely clips are ignored.
     */
    function islandBounds(id, seed) {
        const { width: w, height: hh, data: d } = id;
        const x0 = clamp(Math.floor(seed.x), 0, w);
        const y0 = clamp(Math.floor(seed.y), 0, hh);
        const x1 = clamp(Math.ceil(seed.x + seed.width), 0, w);
        const y1 = clamp(Math.ceil(seed.y + seed.height), 0, hh);
        const inside = (x, y) => x >= x0 && x < x1 && y >= y0 && y < y1;
        const seen = new Uint8Array(w * hh);
        const islands = [];
        for (let sy = y0; sy < y1; sy++) {
            for (let sx = x0; sx < x1; sx++) {
                const start = sy * w + sx;
                if (seen[start] || d[start * 4 + 3] === 0) {
                    continue;
                }
                seen[start] = 1;
                const stack = [start];
                const isl = { minX: w, minY: hh, maxX: -1, maxY: -1, count: 0, inside: 0 };
                while (stack.length) {
                    const i = stack.pop();
                    const x = i % w;
                    const y = (i / w) | 0;
                    isl.count++;
                    if (inside(x, y)) { isl.inside++; }
                    if (x < isl.minX) { isl.minX = x; }
                    if (x > isl.maxX) { isl.maxX = x; }
                    if (y < isl.minY) { isl.minY = y; }
                    if (y > isl.maxY) { isl.maxY = y; }
                    for (let dy = -1; dy <= 1; dy++) {
                        for (let dx = -1; dx <= 1; dx++) {
                            const nx = x + dx;
                            const ny = y + dy;
                            if (nx < 0 || ny < 0 || nx >= w || ny >= hh) {
                                continue;
                            }
                            const j = ny * w + nx;
                            if (!seen[j] && d[j * 4 + 3] > 0) {
                                seen[j] = 1;
                                stack.push(j);
                            }
                        }
                    }
                }
                islands.push(isl);
            }
        }
        if (!islands.length) {
            return null;
        }
        let keep = islands.filter(i => i.inside / i.count >= 0.5);
        if (!keep.length) {
            keep = [islands.reduce((a, b) => (b.inside > a.inside ? b : a))];
        }
        const minX = Math.min(...keep.map(i => i.minX));
        const minY = Math.min(...keep.map(i => i.minY));
        const maxX = Math.max(...keep.map(i => i.maxX));
        const maxY = Math.max(...keep.map(i => i.maxY));
        return { x: minX, y: minY, width: maxX - minX + 1, height: maxY - minY + 1 };
    }

    function fitSelectedToContent() {
        if (!selected || !img) {
            return;
        }
        const id = pixels();
        if (!id) {
            return;
        }
        const b = islandBounds(id, data.sprites[selected]);
        if (!b) {
            toast('No opaque pixels inside this sprite.', 'warning');
            return;
        }
        if (sameRect(b, data.sprites[selected])) {
            toast('Already fits its content.');
            return;
        }
        data.sprites[selected] = b;
        save();
        renderAll();
    }

    function detectSprites() {
        if (!img) {
            return;
        }
        const id = pixels();
        if (!id) {
            return;
        }
        const { width: w, height: hh, data: d } = id;
        const seen = new Uint8Array(w * hh);
        const found = [];
        const stack = [];
        for (let start = 0; start < w * hh; start++) {
            if (seen[start] || d[start * 4 + 3] === 0) {
                continue;
            }
            seen[start] = 1;
            stack.push(start);
            let minX = w, minY = hh, maxX = -1, maxY = -1, count = 0;
            while (stack.length) {
                const i = stack.pop();
                const x = i % w;
                const y = (i / w) | 0;
                count++;
                if (x < minX) { minX = x; }
                if (x > maxX) { maxX = x; }
                if (y < minY) { minY = y; }
                if (y > maxY) { maxY = y; }
                for (let dy = -1; dy <= 1; dy++) {
                    for (let dx = -1; dx <= 1; dx++) {
                        const nx = x + dx;
                        const ny = y + dy;
                        if (nx < 0 || ny < 0 || nx >= w || ny >= hh) {
                            continue;
                        }
                        const j = ny * w + nx;
                        if (!seen[j] && d[j * 4 + 3] > 0) {
                            seen[j] = 1;
                            stack.push(j);
                        }
                    }
                }
            }
            if (count >= 4) {
                found.push({ x: minX, y: minY, width: maxX - minX + 1, height: maxY - minY + 1 });
            }
        }
        if (found.length === w * hh || (found.length === 1 && found[0].width === w && found[0].height === hh)) {
            toast('The image has no transparent gaps between sprites. Try “Slice into grid”.', 'warning', 4000);
            return;
        }
        const existing = Object.values(data.sprites);
        const covered = (r) => existing.some(e => r.x >= e.x && r.y >= e.y && r.x + r.width <= e.x + e.width && r.y + r.height <= e.y + e.height);
        const fresh = found.filter(r => !covered(r));
        if (!fresh.length) {
            toast('Every shape already has a sprite.');
            return;
        }
        if (fresh.length > 2000) {
            toast(`Found ${fresh.length} separate shapes — too many to add. If sprites sit on a regular grid, use “Slice into grid”.`, 'warning', 5000);
            return;
        }
        // reading order: rows (by top, with tolerance) then left to right
        const tol = Math.max(2, Math.round(Math.min(...fresh.map(r => r.height)) / 2));
        fresh.sort((a, b) => (Math.abs(a.y - b.y) <= tol ? a.x - b.x : a.y - b.y));
        const base = imageStem();
        let first = null;
        for (const r of fresh) {
            const name = uniqueName(base);
            data.sprites[name] = r;
            first = first || name;
        }
        selected = first;
        save();
        renderAll();
        toast(`Added ${K.plural(fresh.length, 'sprite')}.`);
    }

    function sliceGrid() {
        if (!img) {
            return;
        }
        const cw = cellW.value;
        const ch = cellH.value;
        const cols = Math.floor(img.width / cw);
        const rows = Math.floor(img.height / ch);
        if (cols < 1 || rows < 1) {
            toast('Cells are larger than the image.', 'warning');
            return;
        }
        const id = skipEmpty.checked ? pixels() : null;
        if (skipEmpty.checked && !id) {
            return;
        }
        const existing = Object.values(data.sprites);
        const base = imageStem();
        let added = 0;
        let first = null;
        for (let r = 0; r < rows; r++) {
            for (let c = 0; c < cols; c++) {
                const rect = { x: c * cw, y: r * ch, width: cw, height: ch };
                if (existing.some(e => sameRect(e, rect))) {
                    continue;
                }
                if (id && !hasOpaque(id, rect)) {
                    continue;
                }
                let name = `${base}_${r * cols + c}`;
                if (data.sprites[name]) {
                    name = uniqueName(base);
                }
                data.sprites[name] = rect;
                first = first || name;
                added++;
            }
        }
        if (!added) {
            toast('No new cells to add.');
            return;
        }
        selected = first;
        save();
        renderAll();
        toast(`Added ${K.plural(added, 'sprite')} (${cols} × ${rows} grid).`);
    }

    function hasOpaque(id, r) {
        for (let y = r.y; y < r.y + r.height; y++) {
            for (let x = r.x; x < r.x + r.width; x++) {
                if (id.data[(y * id.width + x) * 4 + 3] > 0) {
                    return true;
                }
            }
        }
        return false;
    }

    // ---- view toggles

    function toggleLabels() {
        showLabels = !showLabels;
        ui.set('labels', showLabels);
        labelsBtn.setAttribute('aria-pressed', String(showLabels));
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
        const showList = ui.get('showList', true);
        const showInsp = ui.get('showInspector', true);
        listPane.classList.toggle('hidden', !showList);
        listSplit.classList.toggle('hidden', !showList);
        inspectorPane.classList.toggle('hidden', !showInsp);
        inspSplit.classList.toggle('hidden', !showInsp);
        listToggle.setAttribute('aria-pressed', String(showList));
        inspectorToggle.setAttribute('aria-pressed', String(showInsp));
    }

    // ------------------------------------------------------------- inspector

    nameInput.addEventListener('keydown', (e) => {
        e.stopPropagation();
        if (e.key === 'Enter') {
            nameInput.blur();
        } else if (e.key === 'Escape') {
            nameInput.value = selected || '';
            nameInput.blur();
        }
    });
    nameInput.addEventListener('blur', () => {
        const v = nameInput.value.trim();
        if (!selected || v === selected) {
            nameInput.value = selected || '';
            return;
        }
        const err = validateName(v, selected);
        if (err) {
            toast(err, 'warning');
            nameInput.value = selected;
            return;
        }
        rename(selected, v);
    });

    new ResizeObserver(() => renderPreview()).observe(previewBox);

    // -------------------------------------------------------------- keyboard

    window.addEventListener('keydown', (e) => {
        if (K.isTyping(e)) {
            return;
        }
        if (e.key === 'Escape' && drag) {
            drag = null;
            renderAll();
            return;
        }
        const inList = e.target instanceof Node && list.el.contains(e.target);
        const step = e.shiftKey ? 10 : snap;
        const arrows = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] };
        if (arrows[e.key] && !inList && selected) {
            e.preventDefault();
            nudge(arrows[e.key][0], arrows[e.key][1], e.altKey);
            return;
        }
        if (e.ctrlKey || e.metaKey || e.altKey) {
            return;
        }
        switch (e.key) {
            case 'Delete':
            case 'Backspace':
                if (!inList && selected) {
                    e.preventDefault();
                    deleteSprite(selected);
                }
                break;
            case 'F2':
                if (!inList && selected) {
                    e.preventDefault();
                    list.startRename(selected);
                }
                break;
            case 'Escape':
                select(null);
                break;
            case '[':
                cycle(-1);
                break;
            case ']':
                cycle(1);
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
            case 'l':
                toggleLabels();
                break;
            case 'b':
                bgBtn.cycle();
                break;
            case 'n':
                addSprite();
                break;
        }
    });

    // -------------------------------------------------------------- messages

    function normalize(d) {
        return { ...d, image: d.image || '', sprites: d.sprites || {} };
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
                selected = names()[0] || null;
                renderAll();
                requestImage();
                break;
            case 'dataChanged': {
                const prevImage = data.image;
                data = normalize(m.data);
                if (selected && !data.sprites[selected]) {
                    selected = null;
                }
                drag = null;
                renderAll();
                if (data.image !== prevImage) {
                    requestImage();
                }
                break;
            }
            case 'imageSelected':
                data.image = m.path;
                save();
                renderImageChip();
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
