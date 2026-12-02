/*
 * Accessible Ads List
 * -------------------
 * Adds a screen-reader-friendly copy of the Meta Ads Manager table to the page.
 *
 * Why: Ads Manager draws its table with <div>s. The header row sits inside the
 * element marked role="table", but the campaign rows sit in a separate scroll
 * box, and only the rows on screen exist at all ("virtualized"). VoiceOver then
 * says "table, 13 columns, 1 row" and never reaches the campaigns.
 *
 * What this does:
 *   1. Finds the header cells and the row elements by their ARIA roles
 *      (Facebook's class names are random and change, so we never use them).
 *   2. Scrolls the real table once, quietly, to collect every row.
 *   3. Builds a normal HTML <table> with real checkboxes, switches and buttons.
 *   4. Each control acts on the REAL Ads Manager control for that row
 *      (scrolls it into view, then clicks it), then reads back the result.
 *   5. Watches the page and keeps the copy in sync.
 *
 * Privacy: this file makes NO network requests. It does not store anything.
 * The only thing that ever leaves the page is the optional "Copy page report",
 * which goes to the clipboard when the user presses that button, and has all
 * campaign names and numbers masked out.
 *
 * Shortcut: Control + Shift + L jumps to the list from anywhere on the page.
 */
(function () {
  'use strict';

  // Run once per page. Running the bookmarklet again just jumps to the list.
  if (window.__accessibleAdsList) { window.__accessibleAdsList.focus(); return; }

  var VERSION = '0.4.1';
  var PANEL_ID = 'aal-panel';

  // ---------------------------------------------------------------- helpers --

  function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }

  /** Visible text of an element, whitespace collapsed. */
  function text(el) {
    if (!el) return '';
    return (el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim();
  }

  /** Accessible-ish name: aria-label, else text. */
  function label(el) {
    if (!el) return '';
    return (el.getAttribute('aria-label') || text(el) || el.getAttribute('title') || '').trim();
  }

  function inPanel(el) { return !!(el && el.closest && el.closest('#' + PANEL_ID + ', #aal-live, #aal-editor')); }

  /**
   * Where an element is drawn. Some Ads Manager wrappers have no box of their
   * own (display: contents, size 0), so we use the area their children cover.
   */
  function box(el) {
    var r = el.getBoundingClientRect();
    if (r.width > 0 || r.height > 0) return r;
    var L = Infinity, T = Infinity, R = -Infinity, B = -Infinity, found = false;
    for (var i = 0; i < el.children.length; i++) {
      var c = box(el.children[i]);
      if (c.width > 0 || c.height > 0) { found = true; L = Math.min(L, c.left); T = Math.min(T, c.top); R = Math.max(R, c.right); B = Math.max(B, c.bottom); }
    }
    return found ? { left: L, top: T, right: R, bottom: B, width: R - L, height: B - T } : r;
  }

  /** All elements matching selector, outside our own panel. */
  function $$(sel, root) {
    return Array.prototype.filter.call((root || document).querySelectorAll(sel), function (e) { return !inPanel(e); });
  }

  /** Is the element drawn on screen (has a size)? */
  function shown(el) {
    var r = box(el);
    return r.width > 0 && r.height > 0;
  }

  /**
   * Click an element the way a real mouse does. Ads Manager is a React app;
   * React listens for these events, so a plain el.click() is not always enough
   * for div-based buttons.
   */
  // Never press anything that publishes (whole words only: "publikum" and "Publishing" are fine).
  var PUBLISH_WORDS = /\b(publish|publiser|publisere|publicar|publier|publicer|publiceer|publicera|pubblica|publikuj|opublikuj|terbitkan|publikasikan|ver[oö]ffentlich\w*)\b/i;
  function isPublish(el) { var t = el ? text(el) : ''; return !!el && ((t.length <= 40 && PUBLISH_WORDS.test(t)) || PUBLISH_WORDS.test(label(el) || '')); }   // short names only: a campaign called "Publish week" is not a button
  function realClick(el) {
    if (isPublish(el)) { if (typeof say === 'function') say('The tool stopped itself from pressing a Publish button. Nothing was changed.'); return; }
    var r = box(el);
    var opts = { bubbles: true, cancelable: true, view: window, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2, button: 0 };
    try { el.dispatchEvent(new PointerEvent('pointerdown', opts)); } catch (e) { /* old browser */ }
    el.dispatchEvent(new MouseEvent('mousedown', opts));
    try { el.dispatchEvent(new PointerEvent('pointerup', opts)); } catch (e) { /* old browser */ }
    el.dispatchEvent(new MouseEvent('mouseup', opts));
    el.click(); // fires the "click" event (and toggles real checkboxes)
  }

  /** Pretend the mouse moved over an element, so hover-only buttons appear. */
  function hover(el) {
    var r = box(el);
    var opts = { bubbles: true, cancelable: true, view: window, clientX: r.left + 10, clientY: r.top + r.height / 2, relatedTarget: document.body };
    ['pointerover', 'pointerenter', 'mouseover', 'mouseenter', 'pointermove', 'mousemove'].forEach(function (type) {
      try {
        var Ctor = type.indexOf('pointer') === 0 && window.PointerEvent ? PointerEvent : MouseEvent;
        var o = Object.assign({}, opts, { bubbles: type.indexOf('enter') < 0 });
        el.dispatchEvent(new Ctor(type, o));
      } catch (e) { /* ignore */ }
    });
  }

  /** Mask text for the privacy-safe report: letters -> x, digits -> 0. */
  function mask(s) { return String(s || '').replace(/[A-Za-z\u00C0-\uFFFF]/g, 'x').replace(/[0-9]/g, '0').slice(0, 60); }

  // ------------------------------------------------- reading Ads Manager --
  //
  // The real page (checked live, 2026-11-28):
  //   - ONE div[role=table] with ONE role=row: the header, 13 columnheaders.
  //   - Data rows are plain elements with no roles. Each is marked
  //     data-surface="/am/table/table_row:<ID>unit". Cells are marked
  //     "…table_cell:<kind>", e.g. row_selector, forObjectType(toggle,CAMPAIGN_GROUP),
  //     forObjectType(name,CAMPAIGN_GROUP), spend.
  //   - The UI language changes the words, so we use these marks and positions,
  //     never visible words. (A few words are used only as a first guess for
  //     buttons that have no mark, with a position-based fallback.)
  //   - Rows are virtualized and the page scrolls them itself on mouse-wheel
  //     events. There is no normal scroll box.
  // If those marks ever disappear we fall back to ARIA roles, then to guessing.

  var ROW_SEL = '[data-surface*="/am/table/table_row:"]';
  var CELL_SEL = '[data-surface*="table_cell:"]';

  // Object type in the cell marks -> level. (Meta's old names: a campaign is a
  // "campaign group", an ad set is a "campaign", an ad is an "ad group".)
  var LEVELS = [
    { key: 'campaigns', type: 'CAMPAIGN_GROUP', one: 'campaign', many: 'campaigns', tab: /^(campaigns?|kampanjer)\b/i },
    { key: 'adsets', type: 'CAMPAIGN', one: 'ad set', many: 'ad sets', tab: /^(ad ?sets?|annonsesett)\b/i },
    { key: 'ads', type: 'ADGROUP', one: 'ad', many: 'ads', tab: /^(ads|annonser)\b/i }
  ];
  function levelByKey(k) { return LEVELS.filter(function (l) { return l.key === k; })[0]; }

  // "Edit" in a few languages. Only a first guess; see editButton().
  var EDIT_WORDS = /^(edit|rediger|redigera|redigér|bearbeiten|modifier|editar|modifica|edytuj|bewerken|düzenle|muokkaa|szerkesztés|upravit|editează|επεξεργασία|редактировать|редагувати|تعديل|ویرایش|編輯|编辑|編集|편집|sửa|แก้ไข|sunting|ubah)$/i;

  function surfaceOf(el) { return (el && el.getAttribute && el.getAttribute('data-surface')) || ''; }
  /** "…/table_cell:forObjectType(name,CAMPAIGN_GROUP)/maiba:x" -> "forObjectType(name,CAMPAIGN_GROUP)" */
  function cellKind(c) { var s = surfaceOf(c), i = s.lastIndexOf('table_cell:'); return i < 0 ? '' : s.slice(i + 11).split('/')[0]; }
  function kindIs(c, what) { var k = cellKind(c); return k === what || k.indexOf('forObjectType(' + what + ',') === 0; }

  /** Which level is showing: the address (…/manage/adsets), else the rows' own type marks. */
  function currentLevel() {
    var m = location.href.match(/\/manage\/(campaigns|adsets|ads)\b/);
    if (m) return levelByKey(m[1]);
    var rows = surfaceRows();
    for (var i = 0; i < rows.length; i++) {
      var cells = cellsOf(rows[i]);
      for (var j = 0; j < cells.length; j++) {
        var t = (cellKind(cells[j]).match(/forObjectType\(\w+,(\w+)\)/) || [])[1];
        if (t) { var l = LEVELS.filter(function (x) { return x.type === t; })[0]; if (l) return l; }
      }
    }
    var tabs = levelControls();
    for (var k = 0; k < LEVELS.length; k++) {
      var tb = tabs[LEVELS[k].key];
      if (tb && (tb.getAttribute('aria-selected') === 'true' || tb.getAttribute('aria-current'))) return LEVELS[k];
    }
    return LEVELS[0];
  }

  /** The page's own Campaigns / Ad sets / Ads tabs, found by their words (English or Norwegian). */
  function levelControls() {
    var found = {};
    var candidates = $$('[role="tab"], [role="link"], [role="button"], a, button, div, span').filter(function (el) {
      if (el.closest(ROW_SEL) || el.closest('[role="row"]') || el.closest('[role="table"]')) return false;
      var t = text(el);
      return t && t.length < 40 && el.children.length < 6;
    });
    candidates.sort(function (a, b) { return (b.getAttribute('role') === 'tab') - (a.getAttribute('role') === 'tab'); });
    candidates.forEach(function (el) {
      var t = label(el);
      LEVELS.forEach(function (l) {
        if (found[l.key] || !l.tab.test(t)) return;
        if (l.key === 'ads' && /^ad ?sets?/i.test(t)) return; // "Ads" must not match "Ad sets"
        found[l.key] = el;
      });
    });
    return found;
  }

  /** Header cells (role=columnheader) of the biggest table, left to right. */
  function headerCells() {
    var heads = $$('[role="columnheader"]').filter(shown);
    if (!heads.length) return [];
    var groups = new Map();
    heads.forEach(function (h) {
      var row = h.closest('[role="row"]') || h.parentElement;
      if (!groups.has(row)) groups.set(row, []);
      groups.get(row).push(h);
    });
    var best = [];
    groups.forEach(function (g) { if (g.length > best.length) best = g; });
    return best.sort(function (a, b) { return box(a).left - box(b).left; });
  }

  /** Data rows marked by Ads Manager (outermost mark only; summary row left out). */
  function surfaceRows() {
    return $$(ROW_SEL).filter(function (r) {
      return !(r.parentElement && r.parentElement.closest(ROW_SEL)) && !isSummary(r);
    });
  }
  /** The "Results from N campaigns" row has no select box and no name link. */
  function isSummary(r) {
    var ctl = rowControls(r);
    return !ctl.select && !ctl.link;
  }

  /** Real data rows on the page right now. */
  function bodyRows() {
    var rows = surfaceRows();
    if (rows.length) return rows;
    rows = roleRows();
    return rows.length ? rows : guessedRows();
  }

  /** Real data rows that can be listed: each has a select box or a name link behind it. */
  function realRowsNow() {
    return bodyRows().filter(function (r) { var c = rowControls(r); return !!(c.select || c.link); });
  }

  function roleRows() {
    return $$('[role="row"]').filter(function (r) {
      if (r.querySelector('[role="columnheader"]') || !shown(r)) return false;
      return cellsOf(r).length >= 3 || r.querySelector('input[type="checkbox"], [role="checkbox"], [role="switch"]');
    });
  }

  /** Last resort: the nearest one-line wrapper around each row checkbox. */
  function guessedRows() {
    var seen = new Set(), out = [];
    $$('input[type="checkbox"], [role="checkbox"]').filter(shown).forEach(function (b) {
      if (b.closest('[role="columnheader"], [role="dialog"]') || b.getAttribute('role') === 'switch') return;
      for (var el = b.parentElement, i = 0; el && el !== document.body && i < 8; el = el.parentElement, i++) {
        if (el.children.length >= 5 && box(el).height < 150) {
          if (el.querySelector('[role="columnheader"]')) return; // header, not a row
          if (!seen.has(el)) { seen.add(el); el.__aalGuessed = true; out.push(el); }
          return;
        }
      }
    });
    return out;
  }

  /** Cells of a row, left to right. */
  function cellsOf(row) {
    var cells;
    if (surfaceOf(row).indexOf('table_row:') >= 0) {
      cells = $$(CELL_SEL, row).filter(function (c) {
        var p = c.parentElement && c.parentElement.closest(CELL_SEL);
        return !(p && row.contains(p)); // outermost cell marks only
      });
    } else {
      cells = Array.prototype.filter.call(row.querySelectorAll('[role="gridcell"], [role="cell"], [role="rowheader"]'), function (c) {
        return c.closest('[role="row"]') === row;
      });
      if (!cells.length && row.__aalGuessed) cells = Array.prototype.slice.call(row.children);
    }
    return cells.sort(function (a, b) { return box(a).left - box(b).left; });
  }

  /** Which header is above each cell: by position; by order only if positions are unknown. */
  function mapCells(cells, heads) {
    var hb = heads.map(box);
    var out = cells.map(function (c) {
      var r = box(c);
      if (!(r.width > 0)) return null;
      var mid = r.left + Math.min(r.width / 2, 20);
      for (var i = 0; i < heads.length; i++) if (mid >= hb[i].left - 1 && mid <= hb[i].right + 1) return heads[i];
      return null;
    });
    if (out.every(function (h) { return !h; }) && cells.length === heads.length) return cells.map(function (c, i) { return heads[i]; });
    return out;
  }

  /** A row's controls: select box, on/off switch, name cell, name link. Each may be missing. */
  function rowControls(row) {
    var cells = cellsOf(row), out = { select: null, toggle: null, nameCell: null, link: null };
    if (surfaceOf(row).indexOf('table_row:') >= 0) {
      cells.forEach(function (c) {
        if (cellKind(c) === 'row_selector') out.select = c.querySelector('input[type="checkbox"], [role="checkbox"]');
        else if (kindIs(c, 'toggle')) out.toggle = c.querySelector('[role="switch"], input[type="checkbox"]');
        else if (kindIs(c, 'name')) out.nameCell = c;
      });
    } else {
      var boxes = $$('input[type="checkbox"], [role="checkbox"]', row).filter(function (b) { return b.getAttribute('role') !== 'switch'; });
      out.toggle = row.querySelector('[role="switch"]');
      out.select = boxes[0] || null;
      if (!out.toggle && boxes.length >= 2) out.toggle = boxes[1];
    }
    var scope = out.nameCell || row;
    out.link = Array.prototype.filter.call(scope.querySelectorAll('a[href], [role="link"]'), function (a) {
      return !a.closest('[role="button"]') && text(a);
    })[0] || null;
    if (!out.nameCell && out.link) out.nameCell = cells.filter(function (c) { return c.contains(out.link); })[0] || null;
    return out;
  }

  function isOn(el) {
    if (!el) return null;
    if (el.tagName === 'INPUT') return !!el.checked;
    if (el.hasAttribute('aria-checked')) return el.getAttribute('aria-checked') === 'true';
    if (el.hasAttribute('aria-pressed')) return el.getAttribute('aria-pressed') === 'true';
    return null;
  }

  /** Stable key for a row: the object ID in its mark, or in its link, or its name. */
  function rowKey(row, ctl) {
    var m = surfaceOf(row).match(/table_row:([^/]+?)(unit)?(\/|$)/);
    if (m) return m[1];
    var href = ctl.link && (ctl.link.getAttribute('href') || '');
    var idm = href && href.match(/(\d{8,})/);
    return idm ? idm[1] : (row.getAttribute('aria-rowindex') || '') + '|' + (ctl.link ? text(ctl.link) : text(row).slice(0, 40));
  }

  /** Read one row into a plain object. */
  function readRow(row, heads, level) {
    var cells = cellsOf(row), ctl = rowControls(row);
    // The select box has no header of its own, so match headers to the other cells.
    var dataCells = cells.filter(function (c) { return !(ctl.select && c.contains(ctl.select)); });
    var map = mapCells(dataCells, heads);
    var name = ctl.link ? text(ctl.link) : '';
    if (!name && ctl.nameCell) name = text(ctl.nameCell);
    var nameHeader = '';
    var cols = [];
    // When columns scroll sideways, a cell can slide under the fixed name column
    // and seem to sit below another header. For each header keep only the cell
    // that lines up best with it; never reuse the name or on/off headers.
    var best = new Map();
    dataCells.forEach(function (c, i) {
      var h = map[i]; if (!h) return;
      var d = Math.abs(box(c).left - box(h).left);
      if (c === ctl.nameCell || (ctl.toggle && c.contains(ctl.toggle))) d = -1; // these always win
      if (!best.has(h) || d < best.get(h).d) best.set(h, { c: c, d: d });
    });
    dataCells.forEach(function (c, i) {
      if (map[i] && best.get(map[i]).c !== c) map[i] = null;
    });
    dataCells.forEach(function (c, i) {
      var h = map[i] ? label(map[i]) : '';
      if (c === ctl.nameCell) { nameHeader = h; return; }
      if (ctl.toggle && c.contains(ctl.toggle)) return;
      if (!h && heads.length) return; // a cell we cannot name: leave it out rather than guess
      // Column identity: the cell's mark (unique), else its header word.
      cols.push({ key: cellKind(c) || h || 'Column ' + (i + 1), header: h || 'Column ' + (i + 1), value: text(c) || '—' });
    });
    if (!name) name = cols.length ? cols[0].value : 'Row';
    return {
      key: rowKey(row, ctl), name: name, nameHeader: nameHeader,
      selected: isOn(ctl.select), on: isOn(ctl.toggle),
      hasSelect: !!ctl.select, hasToggle: !!ctl.toggle, hasOpen: !!ctl.link && level.key !== 'ads',
      cols: cols,
      top: box(row).top
    };
  }

  /** Find the live row element for a key, if it is drawn right now. */
  function liveRow(key) {
    var rows = bodyRows();
    for (var i = 0; i < rows.length; i++) if (rowKey(rows[i], rowControls(rows[i])) === key) return rows[i];
    return null;
  }

  /**
   * Small extra fix on the real page: give its unlabeled controls a name, so
   * the real table is a little better too. Only adds labels; changes nothing else.
   */
  function labelRealControls(row, r) {
    var ctl = rowControls(row);
    var b = ctl.select, want = 'Select ' + r.name;
    // Only boxes with no label of their own (or one we gave earlier).
    if (b && (!(b.getAttribute('aria-label') || '').trim() || b.hasAttribute('data-aal-label')) && b.getAttribute('aria-label') !== want) {
      b.setAttribute('aria-label', want); b.setAttribute('data-aal-label', '');
    }
  }

  // ------------------------------------------------------------ scrolling --
  //
  // The rows can scroll with a normal scroll box (scrollTop / scrollLeft) or
  // with the page's own wheel handler (the real Ads Manager). We support both.
  // The real table is virtualized both ways: only the rows AND the columns in
  // view exist. We try to scroll sideways too, but on the real page (checked
  // 2026-11-28) that does not draw more columns, so the list has the columns
  // that fit on screen. The panel tells the user how to bring others in.

  function findScroller(row, axis) {
    for (var el = row && row.parentElement; el && el !== document.body; el = el.parentElement) {
      var s = getComputedStyle(el);
      if (axis === 'x') { if (/(auto|scroll)/.test(s.overflowX) && el.scrollWidth > el.clientWidth + 4) return el; }
      else if (/(auto|scroll)/.test(s.overflowY) && el.scrollHeight > el.clientHeight + 4) return el;
    }
    return null;
  }

  /** How far one step moves: about 70% of the visible rows' height. */
  function stepSize(rows) {
    if (!rows.length) return 200;
    var top = Infinity, bottom = -Infinity;
    rows.forEach(function (r) { var b = box(r); top = Math.min(top, b.top); bottom = Math.max(bottom, b.bottom); });
    return Math.max(80, Math.floor((bottom - top) * 0.7));
  }

  function wheel(target, dy, dx) {
    var b = box(target);
    target.dispatchEvent(new WheelEvent('wheel', { deltaY: dy || 0, deltaX: dx || 0, deltaMode: 0, bubbles: true, cancelable: true, view: window, clientX: b.left + 20, clientY: b.top + Math.min(b.height / 2, 15) }));
  }

  function snapshotKeys() { return bodyRows().map(function (r) { return rowKey(r, rowControls(r)); }).join(','); }
  function snapshotHeads() { return headerCells().map(label).join('|'); }
  function midRow(rows) { return rows[Math.floor(rows.length / 2)]; }

  /** Scroll the rows to the very top. */
  async function scrollTop() {
    var rows = bodyRows(); if (!rows.length) return;
    var sc = findScroller(rows[0]);
    if (sc) sc.scrollTop = 0;
    else for (var i = 0; i < 3; i++) { wheel(midRow(bodyRows()) || rows[0], -1e7); await sleep(40); }
    await sleep(150);
  }

  /** Scroll the columns all the way to the left. */
  async function scrollLeftEdge() {
    var rows = bodyRows(); if (!rows.length) return;
    var sc = findScroller(rows[0], 'x');
    if (sc) sc.scrollLeft = 0;
    else for (var i = 0; i < 3; i++) { wheel(midRow(bodyRows()) || rows[0], 0, -1e7); await sleep(40); }
    await sleep(150);
  }

  /** Scroll one step down. Returns false at the end. */
  async function stepDown() {
    var rows = bodyRows(); if (!rows.length) return false;
    var sc = findScroller(rows[0]), d = stepSize(rows), before = snapshotKeys();
    if (sc) {
      var t = sc.scrollTop; sc.scrollTop = t + d; await sleep(150);
      return sc.scrollTop !== t;
    }
    wheel(midRow(rows), d); await sleep(150);
    if (snapshotKeys() !== before) return true;
    await sleep(500); // maybe more rows are loading
    return snapshotKeys() !== before;
  }

  /** Scroll one step right. Returns false when no new columns appear. */
  async function stepRight() {
    var rows = bodyRows(); if (!rows.length) return false;
    var sc = findScroller(rows[0], 'x'), before = snapshotHeads();
    var heads = headerCells(), w = 600;
    if (heads.length) w = Math.max(150, Math.floor((box(heads[heads.length - 1]).right - box(heads[0]).left) * 0.35));
    if (sc) {
      var l = sc.scrollLeft; sc.scrollLeft = l + w; await sleep(150);
      return sc.scrollLeft !== l;
    }
    wheel(midRow(rows), 0, w); await sleep(200);
    if (snapshotHeads() !== before) return true;
    // The page can be slow to draw new columns, above all right after loading.
    // Wait, and try once more, before deciding we reached the right edge.
    await sleep(500);
    return snapshotHeads() !== before;
  }

  // --------------------------------------------------------------- state --

  var state = {
    level: null, pageKey: null,
    rows: new Map(),       // key -> row object
    order: [],             // row keys in page order
    headers: [],           // column keys in page order (collected while scrolling sideways)
    headerLabels: {},      // column key -> the page's own header word
    busy: false,           // true while we scroll the real table
    built: false
  };

  /** The address without the ?query part: ticking a box changes only the query. */
  function pageKey() { return location.pathname + (location.hash || '').split('?')[0]; }

  /** Is this the list (not the full-page editor or something else)? */
  function onListPage() {
    var k = pageKey();
    if (/\/edit(\/|\b)/.test(k)) return false;
    return /\/manage\/(campaigns|adsets|ads)\b/.test(k) || !/\/manage\//.test(k);
  }

  /** Put new items into a list right after the item seen before them. */
  function mergeOrder(list, seen) {
    var changed = false, prev = null;
    // Nothing in common with what we had: this batch comes after it.
    if (list.length && !seen.some(function (k) { return list.indexOf(k) >= 0; })) {
      seen.forEach(function (k) { list.push(k); });
      return seen.length > 0;
    }
    seen.forEach(function (k) {
      if (list.indexOf(k) < 0) { list.splice(prev === null ? 0 : list.indexOf(prev) + 1, 0, k); changed = true; }
      prev = k;
    });
    return changed;
  }

  /** Merge the rows (and columns) drawn now into our list. */
  function harvestVisible(step) {
    var heads = headerCells(), level = state.level || currentLevel();
    var changed = false;
    var els = realRowsNow();
    var pairs = els.map(function (e) { return [readRow(e, heads, level), e]; }).filter(function (p) { return p[0].name && p[0].name !== 'Row'; }).sort(function (a, b) { return a[0].top - b[0].top; });
    if (!pairs.length) return false;
    // Column order: the headers we see now, merged into all headers seen so far.
    var hs = [];
    pairs.forEach(function (p) { p[0].cols.forEach(function (c) { if (hs.indexOf(c.key) < 0) hs.push(c.key); state.headerLabels[c.key] = c.header; }); });
    if (mergeOrder(state.headers, hs)) changed = true;
    // Row order: new rows go right after the row drawn above them.
    var keys = pairs.map(function (p) { return p[0].key; });
    if (step != null && step > 0 && state.order.length && state.order.indexOf(keys[0]) < 0) {
      keys.forEach(function (k) { if (state.order.indexOf(k) < 0) state.order.push(k); }); changed = true;
    } else if (mergeOrder(state.order, keys)) changed = true;
    pairs.forEach(function (p) {
      var r = p[0], old = state.rows.get(r.key);
      labelRealControls(p[1], r);
      // Keep column values we saw earlier (they may be scrolled out of view now).
      var map = old ? Object.assign({}, old.colMap) : {};
      r.cols.forEach(function (c) { map[c.key] = c.value; });
      r.colMap = map;
      r.step = step != null ? (old && old.step != null ? Math.min(old.step, step) : step) : (old ? old.step : null);
      r.cols = state.headers.map(function (k) { return { key: k, header: state.headerLabels[k], value: k in map ? map[k] : '—' }; });
      if (old && JSON.stringify([old.name, old.selected, old.on, old.cols]) !== JSON.stringify([r.name, r.selected, r.on, r.cols])) changed = true;
      state.rows.set(r.key, r);
    });
    return changed;
  }

  /** Scroll the real table through every row once (and sideways, where the page allows it). */
  async function harvestAll() {
    if (state.busy) return;
    state.busy = true;
    try {
      state.rows = new Map(); state.order = []; state.headers = []; state.headerLabels = {};
      await scrollLeftEdge();
      for (var h = 0; h < 30; h++) {
        await scrollTop();
        for (var step = 0; step < 500; step++) {
          harvestVisible(h === 0 ? step : null);
          if (!(await stepDown())) break;
        }
        if (!(await stepRight())) break;
      }
      // Leave the page as the user expects it: top left.
      await scrollLeftEdge(); await scrollTop();
      harvestVisible(0);
    } finally { state.busy = false; }
  }

  /** Get the real row on screen for a key: scroll to where we saw it, or search. */
  async function bringIntoView(key) {
    var el = liveRow(key);
    if (el) return el;
    var rec = state.rows.get(key);
    state.busy = true;
    try {
      await scrollLeftEdge();
      await scrollTop();
      for (var i = 0; i < 500; i++) {
        el = liveRow(key); if (el) return el;
        if (rec && rec.step != null && i > rec.step + 3) break; // went past where it was
        if (!(await stepDown())) break;
      }
      if (rec && rec.step != null) { // the list may have changed: search all
        await scrollTop();
        for (var j = 0; j < 500; j++) { el = liveRow(key); if (el) return el; if (!(await stepDown())) break; }
      }
      return null;
    } finally { state.busy = false; }
  }

  // ------------------------------------------------------------- the panel --

  var panel, live, statusEl, tbody, thead, levelBtns = {}, editSelBtn, heading;

  function el(tag, attrs, kids) {
    var e = document.createElement(tag);
    Object.keys(attrs || {}).forEach(function (k) {
      if (k === 'text') e.textContent = attrs[k];
      else if (k === 'on') Object.keys(attrs.on).forEach(function (ev) { e.addEventListener(ev, attrs.on[ev]); });
      else e.setAttribute(k, attrs[k]);
    });
    (kids || []).forEach(function (k) { if (k) e.appendChild(k); });
    return e;
  }

  /** Say something through VoiceOver (polite, does not interrupt). */
  var lastSaid = '';
  function say(msg) {
    if (!live) return;
    // Clear first so the same message twice is still read.
    live.textContent = '';
    setTimeout(function () { live.textContent = msg; lastSaid = msg; }, 60);
  }

  var CSS = [
    '#' + PANEL_ID + '{position:fixed;left:0;right:0;bottom:0;max-height:40vh;overflow:auto;z-index:100;background:#fff;color:#000;border-top:3px solid #1d4ed8;font:15px/1.4 -apple-system,system-ui,sans-serif;padding:8px 12px;box-shadow:0 -2px 8px rgba(0,0,0,.2)}',
    '#' + PANEL_ID + '.aal-min{max-height:none}',
    '#' + PANEL_ID + '[hidden]{display:none}',
    '#' + PANEL_ID + '.aal-min .aal-body{display:none}',
    '#' + PANEL_ID + ' h1{font-size:17px;margin:0 0 6px;display:inline-block}',
    '#' + PANEL_ID + ' button{font:inherit;margin:2px 4px 2px 0;padding:3px 10px;border:1px solid #555;border-radius:6px;background:#f3f4f6;color:#000;cursor:pointer}',
    '#' + PANEL_ID + ' button[aria-pressed=true]{background:#1d4ed8;color:#fff}',
    '#' + PANEL_ID + ' table{border-collapse:collapse;margin-top:6px;width:100%}',
    '#' + PANEL_ID + ' th,#' + PANEL_ID + ' td{border:1px solid #ccc;padding:3px 6px;text-align:left;vertical-align:top}',
    '#' + PANEL_ID + ' caption{text-align:left;font-weight:bold}',
    '#' + PANEL_ID + ' :focus{outline:3px solid #f59e0b;outline-offset:1px}',
    '.aal-sr{position:absolute!important;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap}'
  ].join('\n');

  function buildPanel() {
    var style = el('style', { id: 'aal-style', text: CSS });
    (document.head || document.documentElement).appendChild(style);

    heading = el('h1', { id: 'aal-h', tabindex: '-1', text: 'Accessible Ads list' });
    live = el('div', { role: 'status', 'aria-live': 'polite', 'aria-atomic': 'true', class: 'aal-sr' });
    statusEl = el('p', { id: 'aal-status', style: 'margin:2px 0', text: 'Waiting for the Ads Manager table to load…' });
    var colsNote = el('p', { id: 'aal-cols-note', style: 'margin:2px 0', text: "Some columns are off screen. To see a column in the list, move it further left with Ads Manager's Columns menu (Columns, then Customize columns)." });

    var levelBar = el('div', { role: 'group', 'aria-label': 'Show' });
    LEVELS.forEach(function (l) {
      var b = el('button', { type: 'button', 'aria-pressed': 'false', text: l.many.charAt(0).toUpperCase() + l.many.slice(1), on: { click: function () { switchLevel(l); } } });
      levelBtns[l.key] = b; levelBar.appendChild(b);
    });

    editSelBtn = el('button', { type: 'button', text: 'Edit selected', on: { click: editSelected } });
    var refresh = el('button', { type: 'button', text: 'Refresh list', on: { click: function () { rebuild('Refreshing…'); } } });
    var report = el('button', { type: 'button', text: 'Copy page report', 'aria-describedby': 'aal-report-d', on: { click: copyReport } });
    var reportD = el('span', { id: 'aal-report-d', class: 'aal-sr', text: 'Copies the page layout, with all names and numbers hidden, so you can send it to the helper who made this tool.' });
    var minBtn = el('button', { type: 'button', 'aria-expanded': 'true', text: 'Hide list', on: { click: function () {
      var min = panel.classList.toggle('aal-min');
      minBtn.setAttribute('aria-expanded', String(!min)); minBtn.textContent = min ? 'Show list' : 'Hide list';
    } } });

    thead = el('thead');
    tbody = el('tbody');
    var table = el('table', { id: 'aal-table' }, [el('caption', { id: 'aal-caption', text: 'Campaigns' }), thead, tbody]);

    panel = el('section', { id: PANEL_ID, 'aria-labelledby': 'aal-h', 'data-version': VERSION }, [
      heading, minBtn,
      el('div', { class: 'aal-body' }, [statusEl, colsNote, levelBar, el('div', {}, [editSelBtn, refresh, report, reportD]), table])
    ]);
    // First thing in the page, so VoiceOver reaches it first.
    document.body.insertBefore(panel, document.body.firstChild);
    live.id = 'aal-live';
    document.body.appendChild(live);
  }

  function ensurePanel() {
    if (!panel) return;
    if (!document.getElementById(PANEL_ID)) document.body.insertBefore(panel, document.body.firstChild);
    if (!document.getElementById('aal-live')) document.body.appendChild(live);
    updateVisibility();
  }

  /**
   * Show the list only on the list pages. Hide it on the full-page editor
   * (it would cover Close and Next) and while the page shows a pop-up question.
   */
  function updateVisibility() {
    var modal = $$('[aria-modal="true"], [role="alertdialog"]').some(shown);
    var hide = !onListPage() || modal;
    if (panel.hidden !== hide) panel.hidden = hide;
  }

  /** Draw the header of our table. Columns come from the page's own headers. */
  function renderHead(sample) {
    var lv = state.level || currentLevel();
    // The name column uses the page's own header word when we have it.
    var nameH = (sample && sample.nameHeader) || cap(lv.one) + ' name';
    var names = ['Select', nameH, 'On or off', 'Edit or open'];
    (sample ? sample.cols : []).forEach(function (c) { names.push(c.header); });
    var sig = names.join('|');
    if (thead.getAttribute('data-sig') === sig) return;
    thead.setAttribute('data-sig', sig);
    thead.innerHTML = '';
    thead.appendChild(el('tr', {}, names.map(function (n) { return el('th', { scope: 'col', text: n }); })));
  }

  /** Make or update one <tr>. Updates in place so VoiceOver keeps its place. */
  function renderRow(r) {
    var tr = tbody.querySelector('tr[data-key="' + CSS_escape(r.key) + '"]');
    var lv = state.level || currentLevel();
    if (!tr) {
      tr = el('tr', { 'data-key': r.key });
      var sel = el('input', { type: 'checkbox', on: { change: function (e) { doSelect(r.key, e.target); } } });
      var nameTh = el('th', { scope: 'row' });
      var sw = el('input', { type: 'checkbox', role: 'switch', on: { change: function (e) { doToggle(r.key, e.target); } } });
      var open = el('button', { type: 'button', on: { click: function () { doOpen(r.key); } } });
      var edit = el('button', { type: 'button', text: 'Edit', on: { click: function () { doEdit(r.key); } } });
      tr.appendChild(el('td', {}, [sel]));
      tr.appendChild(nameTh);
      tr.appendChild(el('td', {}, [sw]));
      tr.appendChild(el('td', {}, [edit, open]));
      tr._aal = { sel: sel, name: nameTh, sw: sw, open: open, edit: edit, cells: [] };
    }
    var p = tr._aal;
    if (p.name.textContent !== r.name) p.name.textContent = r.name;
    p.sel.setAttribute('aria-label', 'Select ' + r.name);
    p.sel.checked = !!r.selected; p.sel.disabled = !r.hasSelect;
    p.sw.setAttribute('aria-label', r.name + ' on');
    p.sw.checked = !!r.on; p.sw.disabled = !r.hasToggle;
    p.edit.setAttribute('aria-label', 'Edit ' + r.name);
    var child = lv.key === 'campaigns' ? 'ad sets' : 'ads';
    p.open.hidden = !r.hasOpen;
    p.open.textContent = 'Open';
    p.open.setAttribute('aria-label', 'Open ' + r.name + ', shows its ' + child);
    // data columns
    r.cols.forEach(function (c, i) {
      if (!p.cells[i]) { p.cells[i] = el('td'); tr.appendChild(p.cells[i]); }
      if (p.cells[i].textContent !== c.value) p.cells[i].textContent = c.value;
    });
    while (p.cells.length > r.cols.length) tr.removeChild(p.cells.pop());
    return tr;
  }

  function CSS_escape(s) { return (window.CSS && CSS.escape) ? CSS.escape(s) : String(s).replace(/["\\]/g, '\\$&'); }

  /** Put all rows into our table, in page order, touching as little as possible. */
  function renderAll() {
    ensurePanel();
    var lv = state.level || currentLevel();
    var list = state.order.map(function (k) { return state.rows.get(k); }).filter(Boolean);
    renderHead(list[0]);
    var keep = new Set(list.map(function (r) { return r.key; }));
    Array.prototype.slice.call(tbody.children).forEach(function (tr) { if (!keep.has(tr.getAttribute('data-key'))) tbody.removeChild(tr); });
    list.forEach(function (r, i) {
      var tr = renderRow(r);
      if (tbody.children[i] !== tr) tbody.insertBefore(tr, tbody.children[i] || null);
    });
    var n = list.length, sel = list.filter(function (r) { return r.selected; }).length;
    var word = n === 1 ? lv.one : lv.many;
    document.getElementById('aal-caption').textContent = cap(lv.many) + ', ' + n + ' ' + (n === 1 ? 'row' : 'rows');
    statusEl.textContent = n + ' ' + word + '. ' + sel + ' selected.';
    editSelBtn.textContent = 'Edit selected (' + sel + ')';
    editSelBtn.disabled = sel === 0;
    LEVELS.forEach(function (l) { levelBtns[l.key].setAttribute('aria-pressed', String(l.key === lv.key)); });
  }

  function cap(s) { return s.charAt(0).toUpperCase() + s.slice(1); }

  // -------------------------------------------------------------- actions --

  async function doSelect(key, box) {
    var want = box.checked;
    var row = await bringIntoView(key);
    var ctl = row && rowControls(row).select;
    if (!ctl) { box.checked = !want; say('Could not find the checkbox for this row in Ads Manager.'); return; }
    if (isOn(ctl) !== want) realClick(ctl);
    await sleep(150);
    harvestVisible(null); renderAll();
    var r = state.rows.get(key);
    say((r && r.selected ? 'Selected ' : 'Not selected ') + (r ? r.name : ''));
  }

  async function doToggle(key, box) {
    var want = box.checked;
    var row = await bringIntoView(key);
    var ctl = row && rowControls(row).toggle;
    var name = (state.rows.get(key) || {}).name || '';
    if (!ctl) { box.checked = !want; say('Could not find the on or off switch for ' + name + '.'); return; }
    if (isOn(ctl) !== want) realClick(ctl);
    // The real switch can take a moment (it talks to Facebook). Wait up to 4 seconds.
    for (var i = 0; i < 20; i++) {
      await sleep(200);
      var live2 = liveRow(key), c2 = live2 && rowControls(live2).toggle;
      if (c2 && isOn(c2) === want) break;
    }
    harvestVisible(null); renderAll();
    var r = state.rows.get(key);
    if (r && r.on === want) say(name + ' is now ' + (want ? 'on' : 'off') + '.');
    else say('Ads Manager did not change ' + name + '. It may have opened a message; check the page.');
  }

  async function doOpen(key) {
    var row = await bringIntoView(key);
    var link = row && rowControls(row).link;
    if (!link) { say('Could not find the link for this row.'); return; }
    say('Opening ' + label(link) + '…');
    realClick(link);
  }

  /** Edit one row: hover it so Ads Manager shows its "Edit" button, then press it. */
  async function doEdit(key) {
    var row = await bringIntoView(key);
    if (!row) { say('Could not find this row in Ads Manager.'); return; }
    var name = (state.rows.get(key) || {}).name || '';
    var btn = null;
    for (var i = 0; i < 6 && !btn; i++) {
      hover(row);
      cellsOf(row).forEach(hover);
      await sleep(120);
      row = liveRow(key) || row; // the page may have re-drawn the row on hover
      btn = editButton(row);
    }
    if (btn) { realClick(btn); return afterEditOpened('Editing ' + name + '.'); }
    // Fallback: select only this row and use the toolbar's Edit button.
    var ctl = rowControls(row).select;
    if (ctl && !isOn(ctl)) realClick(ctl);
    await sleep(200);
    var tb = toolbarEdit();
    if (tb) { realClick(tb); return afterEditOpened('Editing ' + name + '.'); }
    say('Could not find an Edit button for ' + name + '.');
  }

  /** Edit every selected row together, using the page's toolbar Edit button. */
  async function editSelected() {
    var tb = toolbarEdit();
    if (!tb) { say('Could not find the Edit button in Ads Manager.'); return; }
    realClick(tb);
    afterEditOpened('Editing selected items.');
  }

  /**
   * The row's own Edit button. It sits in the name cell and is hidden until the
   * mouse is over the row. It has no label, only a word ("Edit", "Rediger"…).
   * Real order: [Publish], Edit, Duplicate, then a "more" menu (marked
   * …overflow_menu…). Publish only shows for drafts.
   */
  function editButton(row) {
    var ctl = rowControls(row);
    var scope = ctl.nameCell || row;
    var btns = $$('[role="button"], button', scope).filter(function (b) { return !/overflow_menu/.test(surfaceOf(b)) && !isPublish(b); });
    for (var i = 0; i < btns.length; i++) if (EDIT_WORDS.test(text(btns[i]) || label(btns[i]))) return btns[i];
    // No known word: use position. Known Publish words are left out above, so 2 buttons = Edit, Duplicate.
    // 3 buttons = a Publish in a language we do not know, then Edit, Duplicate: the 2nd is Edit.
    if (btns.length === 3) return btns[1];
    if (btns.length === 2) return btns[0];
    return null;
  }

  /** The "Edit" button above the table (not inside any row). */
  function toolbarEdit() {
    var rows = bodyRows();
    var list = $$('[role="button"], button').filter(function (b) {
      return !b.closest('[role="row"]') && !rows.some(function (r) { return r.contains(b); }) && EDIT_WORDS.test(text(b) || label(b)) && b.getAttribute('aria-disabled') !== 'true' && !b.disabled && shown(b);
    });
    return list[0] || null;
  }

  /** After Edit: move VoiceOver into the edit panel when it appears. */
  async function afterEditOpened(msg) {
    for (var i = 0; i < 40; i++) {
      await sleep(200);
      if (/\/edit(\/|\b)/.test(pageKey())) { // Ads Manager opened its full edit page
        await sleep(600);
        updateVisibility();
        var main = $$('h1, h2, [role="heading"]').filter(shown)[0] || $$('input:not([type=hidden]), textarea').filter(shown)[0];
        if (main) {
          if (!main.hasAttribute('tabindex') && !/^(INPUT|TEXTAREA)$/.test(main.tagName)) main.setAttribute('tabindex', '-1');
          main.focus();
        }
        say(msg + ' The edit page is open. For age, gender, radius and the search boxes, press Control Shift E to jump to the editor helper. Close and Next are at the end of the page.');
        return;
      }
      var dlgs = $$('[role="dialog"], [aria-modal="true"]').filter(shown);
      var d = dlgs[dlgs.length - 1];
      if (d) {
        var target = d.querySelector('[role="heading"], h1, h2, h3') || d.querySelector('input, textarea, select, [contenteditable="true"], [tabindex]') || d;
        if (!target.hasAttribute('tabindex') && !/^(INPUT|TEXTAREA|SELECT|BUTTON|A)$/.test(target.tagName)) target.setAttribute('tabindex', '-1');
        target.focus();
        say(msg + ' The edit panel is open.');
        return;
      }
    }
    say(msg + ' The edit panel may be open on the page.');
  }

  async function switchLevel(l) {
    var ctl = levelControls()[l.key];
    say('Loading ' + l.many + '…');
    if (ctl) realClick(ctl);
    else if (/\/manage\/(campaigns|adsets|ads)\b/.test(location.href)) {
      // Tab not found (other language?): change the address instead. Same page, other level.
      location.assign(location.href.replace(/\/manage\/(campaigns|adsets|ads)\b/, '/manage/' + l.key));
    } else { say('Could not find the ' + l.many + ' tab in Ads Manager.'); return; }
    // The address may not change in every version; force a rebuild.
    await sleep(300);
    waitAndBuild(true, l);
  }

  // ------------------------------------------------------ build and sync --

  var building = false;
  /** Wait for rows to appear, then collect them all and announce. */
  async function waitAndBuild(announce, forcedLevel) {
    if (building) return; building = true;
    try {
      // wait until we are on a list page with rows (up to ~30 s)
      for (var i = 0; i < 150 && !(onListPage() && bodyRows().length); i++) await sleep(200);
      if (!onListPage()) return;
      // After switching level, wait (up to 10 s) until the page shows the new level.
      for (var j = 0; forcedLevel && j < 50 && currentLevel().key !== forcedLevel.key; j++) await sleep(200);
      await sleep(300); // let the page settle
      state.level = forcedLevel || currentLevel();
      await harvestAll();
      state.pageKey = pageKey();
      thead.removeAttribute('data-sig');
      tbody.innerHTML = '';
      renderAll();
      state.built = true;
      var n = state.order.length, lv = state.level;
      if (announce) say('Accessible list ready: ' + n + ' ' + (n === 1 ? lv.one : lv.many) + '. Press Control Shift L to jump to it.');
    } finally { building = false; }
  }

  function rebuild(msg) { if (msg) say(msg); waitAndBuild(true); }

  // Watch the page. Debounced so we do not re-read on every tiny change.
  var timer = null;
  var observer = new MutationObserver(function (muts) {
    if (state.busy || building) return;
    for (var i = 0; i < muts.length; i++) if (!inPanel(muts[i].target)) { schedule(); return; }
  });
  function schedule() {
    clearTimeout(timer);
    timer = setTimeout(function () {
      if (state.busy || building) return;
      ensurePanel();
      if (!onListPage()) return; // editor or other page: nothing to read
      if (pageKey() !== state.pageKey) { state.pageKey = pageKey(); return rebuild(); }
      if (!state.built) return;
      if (!realRowsNow().length) { if (state.order.length) confirmEmpty(); return; }
      state.emptySaid = false;
      if (harvestVisible(null)) renderAll();
    }, 400);
  }
  var emptyTimer = null;
  function confirmEmpty() {
    clearTimeout(emptyTimer);
    // Wait a moment: while the page reloads its table there can be no rows for an instant.
    emptyTimer = setTimeout(function () {
      if (state.busy || building || realRowsNow().length || !state.order.length) return;
      state.rows = new Map(); state.order = [];
      renderAll();
      var lv = state.level || currentLevel();
      statusEl.textContent = 'No ' + lv.many + ' in this view.';
      if (!state.emptySaid) { state.emptySaid = true; say('No ' + lv.many + ' in this view.'); }
    }, 1500);
  }

  // Control + Shift + L: jump to the list from anywhere.
  document.addEventListener('keydown', function (e) {
    if (e.ctrlKey && e.shiftKey && !e.altKey && !e.metaKey && (e.key === 'L' || e.key === 'l' || e.code === 'KeyL')) {
      e.preventDefault(); e.stopPropagation(); api.focus();
    }
  }, true);

  // ---------------------------------------------------- page report --------

  /** A privacy-safe outline of the table, for fixing the tool remotely. */
  function pageReport() {
    var heads = headerCells(), rows = bodyRows(), lv = currentLevel();
    var tables = $$('[role="table"], [role="grid"], [role="treegrid"], table');
    var first = rows[0], sc = findScroller(first);
    function outline(node, depth) {
      if (!node || depth > 7) return null;
      var o = { tag: node.tagName.toLowerCase() };
      ['role', 'aria-label', 'aria-checked', 'aria-rowindex', 'aria-colindex', 'aria-rowcount', 'aria-hidden', 'data-testid', 'data-surface', 'type', 'tabindex', 'aria-owns'].forEach(function (a) {
        if (!(node.hasAttribute && node.hasAttribute(a))) return;
        var v = node.getAttribute(a);
        // Marks are layout names; only the IDs inside them are hidden.
        o[a] = a === 'data-surface' ? v.replace(/[0-9]/g, '0') : /label/.test(a) ? mask(v) : v;
      });
      if (node.children.length === 0 && text(node)) o.text = mask(text(node));
      var kids = Array.prototype.slice.call(node.children, 0, 20).map(function (c) { return outline(c, depth + 1); }).filter(Boolean);
      if (kids.length) o.kids = kids;
      return o;
    }
    return {
      tool: 'Accessible Ads list ' + VERSION,
      page: location.hostname + location.pathname,
      browser: navigator.userAgent,
      level: lv.key,
      tablesFound: tables.map(function (t) { return { tag: t.tagName.toLowerCase(), role: t.getAttribute('role'), rowsInside: t.querySelectorAll('[role=row],tr').length }; }),
      headers: heads.map(function (h) { return label(h); }), // column names are not private
      bodyRowsFound: rows.length,
      scrollBoxFound: !!sc,
      levelTabsFound: Object.keys(levelControls()),
      toolbarEditFound: !!toolbarEdit(),
      rowsInList: state.order.length,
      rowMarksFound: $$(ROW_SEL).length,
      firstRowCellKinds: first ? cellsOf(first).map(cellKind) : null,
      firstRowControls: first ? (function (c) { return { select: !!c.select, toggle: !!c.toggle, link: !!c.link, nameCell: !!c.nameCell, editButton: !!editButton(first) }; })(rowControls(first)) : null,
      firstRowOutline: outline(first, 0),
      headerRowOutline: heads[0] ? outline(heads[0].closest('[role=row]') || heads[0].parentElement, 0) : null
    };
  }

  async function copyReport() {
    var json = JSON.stringify(pageReport(), null, 1);
    try { await navigator.clipboard.writeText(json); say('Page report copied. Paste it into an email or the forum with Command V.'); }
    catch (e) {
      // Fallback: show it in a text box he can select with Command A, Command C.
      var ta = el('textarea', { 'aria-label': 'Page report. Press Command A then Command C to copy.', rows: '6', style: 'width:100%' });
      ta.value = json; panel.querySelector('.aal-body').appendChild(ta); ta.focus();
      say('Could not copy by itself. The report is in a text box. Press Command A, then Command C.');
    }
  }

  // ---------------------------------------------------------------- start --

  var api = {
    version: VERSION,
    focus: function () {
      ensurePanel();
      if (panel.hidden && !onListPage() && window.__accessibleEditorHelper && window.__accessibleEditorHelper.hasControls()) { window.__accessibleEditorHelper.focus(); return; }
      if (panel.hidden) { say(onListPage() ? 'Ads Manager is asking a question on the page. Answer it first.' : 'The list is hidden on this page. Close the editor to get back to it.'); return; }
      panel.classList.remove('aal-min'); heading.focus(); say(statusEl.textContent);
    },
    report: pageReport,
    say: say,
    state: state
  };
  window.__accessibleAdsList = api;

  function start() {
    buildPanel();
    observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['aria-checked', 'aria-selected', 'aria-pressed'] });
    // Some changes (checkbox ticks) do not change attributes; also check now and then.
    setInterval(function () { if (!state.busy && !building && !document.hidden) schedule(); }, 3000);
    say('Accessible Ads list is starting. Press Control Shift L to jump to it.');
    waitAndBuild(true);
  }

  if (document.body) start(); else document.addEventListener('DOMContentLoaded', start);
})();
