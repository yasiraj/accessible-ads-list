// ==UserScript==
// @name         Accessible Ads list
// @description  Makes Meta Ads Manager's campaign list and ad set editor usable with VoiceOver. Runs only in your browser. Sends nothing anywhere.
// @version      0.4.1
// @match        https://adsmanager.facebook.com/*
// @match        https://business.facebook.com/adsmanager/*
// @match        https://www.facebook.com/adsmanager/*
// @updateURL    https://yasiraj.github.io/accessible-ads-list/accessible-ads-list.user.js
// @downloadURL  https://yasiraj.github.io/accessible-ads-list/accessible-ads-list.user.js
// @grant        none
// @run-at       document-idle
// @noframes
// ==/UserScript==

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

/*
 * Accessible editor helper (part of Accessible Ads list)
 * ------------------------------------------------------
 * On Ads Manager's edit pages (/edit/), some controls are hard or impossible
 * to use with VoiceOver: age, gender, the location radius, and the two search
 * boxes (locations, detailed targeting) whose suggestions can't be reached.
 *
 * This does two things:
 *  1. A label pass on the real page: names for unlabeled inputs and buttons,
 *     "Age: 18 - 65+" instead of "Age18 - 65+", checked states on the radius
 *     menu, and no broken aria-controls.
 *  2. A small helper box (top right) with plain native controls: buttons that
 *     open each setting, select menus, radio buttons, a checkbox, text fields
 *     and lists of normal buttons. Each one drives the REAL Ads Manager
 *     control, then reads the result back and says it.
 *
 * Everything that knows how Ads Manager builds its editor is in ADAPTER.
 * It is based on the real page capture (REAL-EDITOR-STRUCTURE.md) and matches
 * structure and roles, not words, so any UI language works.
 *
 * Privacy: no network requests, nothing stored. Never presses Publish.
 * Shortcut: Control + Shift + E jumps to the helper.
 */
(function () {
  'use strict';
  if (window.__accessibleEditorHelper) return;

  var HELPER_ID = 'aal-editor';

  // ---------------------------------------------------------------- helpers --

  function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
  function clean(s) { return String(s || '').replace(/[\u200b-\u200d\u2060\ufeff]/g, '').replace(/\s+/g, ' ').trim(); }
  function text(el) { return el ? clean(el.innerText || el.textContent) : ''; }
  function mine(el) { return !!(el && el.closest && el.closest('#' + HELPER_ID + ', #aal-panel, #aal-live')); }
  function $$(sel, root) { return Array.prototype.filter.call((root || document).querySelectorAll(sel), function (e) { return !mine(e); }); }
  function shown(el) {
    if (!el || !el.isConnected) return false;
    var r = el.getBoundingClientRect();
    if (r.width > 0 || r.height > 0) return getComputedStyle(el).visibility !== 'hidden';
    for (var i = 0; i < el.children.length; i++) if (shown(el.children[i])) return true;
    return false;
  }
  function isEditPage() { return /\/edit(\/|\b)/.test(location.pathname + (location.hash || '').split('?')[0]); }
  /** Set an attribute only when it changes (so our own observer stays quiet). */
  function setAttr(el, k, v) { if (el.getAttribute(k) !== v) el.setAttribute(k, v); }
  /** The text of the elements an aria-labelledby points to, one entry per id. */
  function labelledby(el) {
    return (el.getAttribute('aria-labelledby') || '').split(/\s+/).filter(Boolean).map(function (id) {
      return text(document.getElementById(id));
    });
  }
  /** The separate text pieces inside an element, in order ("Age", "18 - 65+"). */
  function textChunks(el) {
    var out = [], w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT), n;
    while ((n = w.nextNode())) { var t = clean(n.nodeValue); if (t) out.push(t); }
    return out;
  }

  /** Speak through the list's polite live region (made by ads-list.js), or our own. */
  var ownLive = null;
  function say(msg) {
    var api = window.__accessibleAdsList;
    if (api && api.say) return api.say(msg);
    if (!ownLive) {
      ownLive = document.createElement('div');
      ownLive.setAttribute('role', 'status'); ownLive.setAttribute('aria-live', 'polite');
      ownLive.id = 'aal-live';
      ownLive.style.cssText = 'position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap';
      document.body.appendChild(ownLive);
    }
    ownLive.textContent = '';
    setTimeout(function () { ownLive.textContent = msg; }, 60);
  }

  /** A full mouse press with hover first. Many React menus choose on mousedown, not click. */
  var PUBLISH_RE = /\b(publish|publiser|publisere|publicar|publier|publicer|publiceer|publicera|pubblica|publikuj|opublikuj|terbitkan|publikasikan|ver[oö]ffentlich\w*)\b/i;
  function publishes(el) {
    var ctl = el && el.closest ? (el.closest('button, [role="button"], a, input[type="submit"]') || el) : null;
    if (!ctl) return false;
    return PUBLISH_RE.test(text(ctl)) || PUBLISH_RE.test(ctl.getAttribute('aria-label') || '') || PUBLISH_RE.test(ctl.value || '');
  }
  function press(el) {
    // Safety: never press anything that publishes. Whole words only: "publikum" (audience) and "public" are fine.
    // A whole publish word anywhere in the control's name ("Gjennomgå og publiser"); "Publishing" and "publikum" are fine.
    if (publishes(el)) {
      say('The helper stopped itself from pressing a Publish button. Nothing was changed.');
      return;
    }
    var r = el.getBoundingClientRect();
    var o = { bubbles: true, cancelable: true, view: window, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2, button: 0 };
    ['pointerover', 'pointerenter'].forEach(function (t) { try { el.dispatchEvent(new PointerEvent(t, o)); } catch (e) { /* old browser */ } });
    el.dispatchEvent(new MouseEvent('mouseover', o));
    try { el.dispatchEvent(new PointerEvent('pointerdown', o)); } catch (e) { /* old browser */ }
    el.dispatchEvent(new MouseEvent('mousedown', o));
    try { el.dispatchEvent(new PointerEvent('pointerup', o)); } catch (e) { /* old browser */ }
    el.dispatchEvent(new MouseEvent('mouseup', o));
    el.click();
  }

  var KEYS = { Enter: 13, ' ': 32, Escape: 27, ArrowDown: 40, ArrowUp: 38 };
  /** Send one key press (keydown + keyup) to an element. */
  function key(el, k) {
    if ((k === 'Enter' || k === ' ') && publishes(el)) { say('The helper stopped itself from pressing a Publish button. Nothing was changed.'); return; }
    var o = { key: k, code: k === ' ' ? 'Space' : k, keyCode: KEYS[k] || 0, which: KEYS[k] || 0, bubbles: true, cancelable: true };
    el.dispatchEvent(new KeyboardEvent('keydown', o));
    el.dispatchEvent(new KeyboardEvent('keyup', o));
  }

  /** Type into a React-controlled input so React notices (native setter + input event). */
  function typeInto(input, value) {
    var proto = input.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
  }

  /** Wait until fn() returns something truthy, up to ms. */
  async function waitFor(fn, ms) {
    var end = Date.now() + (ms || 3000), v;
    while (Date.now() < end) { v = fn(); if (v) return v; await sleep(100); }
    return fn();
  }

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

  // ---------------------------------------------------------------- ADAPTER --
  // Everything that knows how Ads Manager builds its editor lives here.
  // Source: REAL-EDITOR-STRUCTURE.md (live capture, 2 Dec 2026).

  /** The audience section (by its surface). null when it is not there: then the helper does nothing. */
  // The real page splits the audience section into many sibling pieces that all carry
  // an "adset_targeting" data-surface (and sub-surfaces like age_editor_wrapper), so
  // membership is checked per element, not by one root.
  var AUD = '[data-surface*="adset_targeting"]';
  function inAudience(el) { return !!(el && el.closest && el.closest(AUD)); }
  function audienceRoot() {
    return $$(AUD).filter(shown)[0] || null;
  }
  /** Elements inside the audience section only. */
  function inRoot(sel) { return $$(sel).filter(inAudience); }

  // Setting rows: div[role=button][aria-expanded][tabindex=0] with "<Label><value>".
  var rows = {
    all: function () {
      // tabindex is 0 when closed and -1 when open (real page).
      return inRoot('[role="button"][aria-expanded][tabindex="0"], [role="button"][aria-expanded][tabindex="-1"]').filter(function (b) {
        return shown(b) && textChunks(b).length >= (b.getAttribute('aria-expanded') === 'true' ? 1 : 2) && !b.closest('[role="dialog"], [role="menu"], [role="listbox"]');
      });
    },
    split: function (b) {
      var c = textChunks(b);
      return { label: c[0] || '', value: c.slice(1).join(' ') };
    }
  };

  // Age: two div[role=combobox][aria-haspopup=listbox]; the list opens in a portal.
  var ageCache = {};   // which -> [{value,label}] read from the real list
  var age = {
    // The two age boxes share their first aria-labelledby id (the "Age" heading).
    boxes: function () {
      var groups = {};
      inRoot('[role="combobox"][aria-haspopup="listbox"]').forEach(function (c) {
        var ids = (c.getAttribute('aria-labelledby') || '').split(/\s+/).filter(Boolean);
        if (c.tagName === 'INPUT' || ids.length < 2 || !shown(c)) return;
        (groups[ids[0]] = groups[ids[0]] || []).push(c);
      });
      var pair = Object.keys(groups).map(function (k) { return groups[k]; }).filter(function (g) { return g.length === 2; })[0];
      return pair || [];
    },
    present: function () { return age.boxes().length > 0; },
    box: function (which) { return age.boxes()[which === 'max' ? 1 : 0] || null; },
    name: function (which) {
      var b = age.box(which), parts = b ? labelledby(b) : [];
      return parts.length >= 3 ? parts[1] : (which === 'max' ? 'Maximum age' : 'Minimum age');
    },
    // The value is the last thing the box's aria-labelledby points to ("Age, Minimum age, 18");
    // the box's own text can also hold its label, so it is only a fallback.
    get: function (which) {
      var b = age.box(which); if (!b) return '';
      var parts = labelledby(b);
      return parts.length >= 3 && parts[parts.length - 1] ? parts[parts.length - 1] : text(b);
    },
    /** The open listbox that belongs to this combobox (shares a labelledby id), if any. */
    listFor: function (b) {
      // The real box points to its open list with aria-owns.
      var owned = document.getElementById(b.getAttribute('aria-owns') || '');
      if (owned && owned.getAttribute('role') === 'listbox' && shown(owned)) return owned;
      // Otherwise: a list labelled by this box's own label ("Minimum age"), not the shared "Age" heading.
      var ids = (b.getAttribute('aria-labelledby') || '').split(/\s+/).filter(Boolean).slice(1);
      var lists = $$('[role="listbox"]').filter(shown);
      return lists.filter(function (l) {
        return (l.getAttribute('aria-labelledby') || '').split(/\s+/).slice(1).some(function (id) { return ids.indexOf(id) >= 0; });
      })[0] || null;
    },
    read: function (list) {
      return $$('[role="option"]', list).map(function (o) { return { value: text(o), label: text(o), el: o }; });
    },
    /** Open the real list. A synthetic click doesn't open it on the real page; Down Arrow does. */
    open: async function (b) {
      var l = age.listFor(b); if (l) return l;
      // Only Down Arrow: Enter, Space or a click could reach the setting row around it and close it.
      var tries = [function () { key(b, 'ArrowDown'); }, function () { key(b, 'ArrowDown'); }];
      for (var i = 0; i < tries.length; i++) {
        b.focus(); tries[i]();
        l = await waitFor(function () { return age.listFor(b); }, 700);
        if (l) return l;
      }
      return null;
    },
    close: async function (b) {
      var l = age.listFor(b); if (!l) return;
      key(document.activeElement && l.contains(document.activeElement) ? document.activeElement : l, 'Escape');
      if (await waitFor(function () { return !age.listFor(b); }, 600)) return;
      key(b, 'Escape');
    },
    /** Read the choices (opens and closes the real list once). */
    load: async function (which) {
      var b = age.box(which); if (!b) return null;
      var l = await age.open(b); if (!l) return null;
      ageCache[which] = age.read(l).map(function (o) { return { value: o.value, label: o.label }; });
      await age.close(b);
      return ageCache[which];
    },
    options: function (which) { return ageCache[which] || [{ value: age.get(which), label: age.get(which) }]; },
    set: async function (which, value) {
      var b = age.box(which); if (!b) return false;
      if (age.get(which) === value) return true;
      var l = await age.open(b); if (!l) return false;
      var opt = age.read(l).filter(function (o) { return o.value === value; })[0];
      if (!opt) { await age.close(b); return false; }
      press(opt.el);
      if (!(await waitFor(function () { return age.get(which) === value; }, 800))) {
        opt.el.focus(); key(opt.el, 'Enter');
        await waitFor(function () { return age.get(which) === value; }, 800);
      }
      await age.close(b);
      return !!(await waitFor(function () { return age.get(which) === value; }, 4000));
    }
  };

  // Gender: a radiogroup with three hidden input[type=radio], values 0, 1, 2.
  var GENDER_FALLBACK = ['All', 'Men', 'Women'];
  var gender = {
    inputs: function () {
      var byName = {};
      $$('input[type="radio"]').forEach(function (i) {
        if (!inAudience(i) && !i.closest('[data-surface*="gender"]')) return;
        (byName[i.name || '?'] = byName[i.name || '?'] || []).push(i);
      });
      var named = Object.keys(byName).map(function (k) { return byName[k]; }).filter(function (list) {
        return list.map(function (i) { return i.value; }).join(',') === '0,1,2' && list.some(function (i) { return shown(i.closest('label') || i.parentElement); });
      });
      if (named[0]) return named[0];
      var groups = $$('[role="radiogroup"]').filter(function (g) {
        if (!inAudience(g) && !g.querySelector('[data-surface*="gender"]')) return false;
        var v = $$('input[type="radio"]', g).map(function (i) { return i.value; }).join(',');
        return v === '0,1,2' && shown(g);
      });
      return groups[0] ? $$('input[type="radio"]', groups[0]) : [];
    },
    present: function () { return gender.inputs().length === 3; },
    /** The visible words for one radio: its labelledby text, or the nearest text around it. */
    nameOf: function (input) {
      var n = clean(labelledby(input).join(' ')) || clean(input.getAttribute('aria-label') === input.getAttribute('data-aal-label') ? '' : input.getAttribute('aria-label'));
      for (var p = input.parentElement, i = 0; !n && p && i < 4; p = p.parentElement, i++) {
        if ($$('input[type="radio"]', p).length > 1) break;
        n = text(p);
      }
      return n || GENDER_FALLBACK[+input.value] || input.value;
    },
    options: function () { return gender.inputs().map(function (i) { return { value: i.value, label: gender.nameOf(i) }; }); },
    get: function () { var c = gender.inputs().filter(function (i) { return i.checked; })[0]; return c ? c.value : null; },
    set: async function (value) {
      var input = gender.inputs().filter(function (i) { return i.value === value; })[0];
      if (!input) return false;
      input.click();
      if (await waitFor(function () { return gender.get() === value; }, 600)) return true;
      var lab = input.closest('label'); press(lab || input.parentElement);
      return !!(await waitFor(function () { return gender.get() === value; }, 800));
    }
  };

  // Location chips: div[role=button] followed by "…" and "×" buttons. A city chip
  // reads "Oslo, Oslo + 40 km" and opens the radius menu (ul[role=menu]).
  var RADIUS_RE = /\+\s*(\d+)\s*(\S*)\s*$/;
  var knownPlaces = [];  // places seen with a radius; "only this place" hides the "+ 40 km", so remember them
  var radius = {
    /** The location chips now on the page (the page may redraw them, so always look them up again). */
    chips: function () {
      var all = inRoot('[role="button"]').filter(function (b) { return !b.hasAttribute('aria-expanded') && shown(b); });
      all.forEach(function (b) {
        var p = radius.parse(b);
        if (p.within && knownPlaces.indexOf(p.place) < 0) knownPlaces.push(p.place);
      });
      return all.filter(function (b) { return knownPlaces.indexOf(radius.parse(b).place) >= 0; });
    },
    chip: function (place) { return radius.chips().filter(function (c) { return radius.parse(c).place === place; })[0] || null; },
    places: function () { return radius.chips().map(function (c) { return radius.parse(c).place; }); },
    present: function () { return radius.chips().length > 0; },
    parse: function (chip) {
      var t = text(chip), m = t.match(RADIUS_RE);
      return { place: clean(m ? t.slice(0, m.index) : t), value: m ? m[1] : '', unit: m ? m[2] : '', within: !!m };
    },
    info: function (place) { var c = radius.chip(place); return c ? radius.parse(c) : { place: place, value: '', unit: '', within: false }; },
    menu: function () {
      // The radius menu, not any other menu: it holds the km box or the slider pieces.
      return $$('ul[role="menu"]').filter(function (m) {
        return shown(m) && $$('[role="menuitem"], [role="menuitemradio"]', m).length === 2 && !!m.querySelector('input, [role="presentation"]');
      })[0] || null;
    },
    open: async function (place) {
      var m = radius.menu(); if (m) return m;
      var chip = radius.chip(place); if (!chip) return null;
      press(chip);
      m = await waitFor(radius.menu, 1200);
      if (!m && chip.isConnected) { chip.focus(); key(chip, 'Enter'); m = await waitFor(radius.menu, 1000); }
      return m;
    },
    close: async function () {
      var m = radius.menu(); if (!m) return;
      var a = document.activeElement && m.contains(document.activeElement) ? document.activeElement : m;
      key(a, 'Escape');
      if (await waitFor(function () { return !radius.menu(); }, 500)) return;
      key(m, 'Escape');   // never on the page body: Escape there could close the editor
    },
    items: function (m) { return $$('[role="menuitem"], [role="menuitemradio"]', m); },
    /** Which menu item is chosen: the real page marks it with an svg check icon only. -1 = can't tell. */
    checkedIndex: function (m) {
      var marks = radius.items(m).slice(0, 2).map(function (it) { return !!it.querySelector('svg, img') || /✓|✔/.test(text(it)); });
      return marks.length === 2 && marks[0] !== marks[1] ? (marks[0] ? 0 : 1) : -1;
    },
    /** Choose "only this place" (within=false) or "places within the radius" (within=true). Items are in that order. */
    setWithin: async function (place, within) {
      if (radius.info(place).within === within) return true;
      var m = await radius.open(place); if (!m) return false;
      var it = radius.items(m)[within ? 1 : 0]; if (!it) { await radius.close(); return false; }
      press(it);
      var ok = await waitFor(function () { return radius.info(place).within === within; }, 1500);
      await radius.close();
      return !!ok;
    },
    /** Type the number into the menu's km box (native setter, input, Enter, change, blur: tested on the real page). */
    set: async function (place, value) {
      if (!(await radius.setWithin(place, true))) return false;
      var m = await radius.open(place); if (!m) return false;
      var box = $$('input[type="text"], input:not([type])', m)[0];
      if (!box) { await radius.close(); return false; }
      box.focus();
      typeInto(box, String(value));
      key(box, 'Enter');
      box.blur();
      box.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
      await waitFor(function () { return radius.info(place).value === String(value); }, 1500);
      await radius.close();
      return radius.info(place).value !== '';
    }
  };

  // Search boxes (locations, detailed targeting): input[role=combobox] whose
  // suggestions are a plain ul > li list in a portal, with no roles.
  var search = {
    inputs: function () {
      return inRoot('input[role="combobox"]').filter(function (i) { return (i.type === 'text' || !i.type) && shown(i); });
    },
    name: function (input) {
      return clean(input.getAttribute('placeholder')) || clean(labelledby(input).join(' ')) || 'Search';
    },
    /**
     * The suggestions list: a shown ul in a portal (outside the form section),
     * closest under (or over) the input. Chosen items are also ul/li, but they
     * sit inside the section and each has a remove button, so they don't count.
     */
    list: function (input) {
      var ir = input.getBoundingClientRect(), best = null, bestD = 1e9;
      $$('ul').forEach(function (u) {
        if (u.contains(input) || u.closest('nav, [role="menu"], [role="listbox"], [role="tree"]') || u.getAttribute('role') || !shown(u)) return;
        if (inAudience(u)) return;                                         // not a portal
        if ($$('li [role="button"]', u).some(shown)) return;              // a list of chosen items
        var r = u.getBoundingClientRect();
        if (r.right < ir.left || r.left > ir.right) return;                // no side-by-side overlap
        var d = r.top >= ir.bottom - 4 ? r.top - ir.bottom : (r.bottom <= ir.top + 4 ? ir.top - r.bottom : 1e9);
        if (d < 200 && d <= bestD && search.items(u).length) { bestD = d; best = u; }
      });
      if (best) return best;
      var SIZE = /st(ø|o)rrelse|size|gr(ö|o)(ß|ss)e|tamaño|taille|dimensioni|ukuran|rozmiar/i;
      var sized = $$('ul').filter(function (u) {
        var r = u.getBoundingClientRect(), ir = input.getBoundingClientRect();
        if (r.right < ir.left || r.left > ir.right) return false;
        return shown(u) && !inAudience(u) && !u.contains(input) && !u.closest('nav, [role="menu"], [role="tree"]') &&
          search.items(u).some(function (li) { return SIZE.test(li.textContent || ''); });
      });
      return sized[sized.length - 1] || null;   // the newest portal is last in the page
    },
    /** The suggestion rows in a list: visible li at any depth that hold no other li and no controls. */
    items: function (u) {
      return $$('li', u).filter(function (li) {
        return !li.querySelector('li, [role="tab"], [role="button"], button, a[href], input') && shown(li) && text(li);
      });
    },
    suggestions: function (input) {
      var u = search.list(input); if (!u) return [];
      return search.items(u).map(function (li) {
        var lines = (li.innerText || li.textContent || '').split('\n').map(clean).filter(Boolean);
        // Kind (Interests, City…) before the long size line with numbers.
        var rest = lines.slice(1), words = rest.filter(function (l) { return !/\d/.test(l); }), nums = rest.filter(function (l) { return /\d/.test(l); });
        return { label: lines[0] || text(li), detail: words.concat(nums).join(', '), el: li };
      });
    },
    choose: async function (input, item) {
      var li = item.el, before = input.value;
      if (!li.isConnected) return false;
      // One press on li > div (tested on the real page). Never a second press: it could add the item twice.
      press(li.firstElementChild || li);
      return !!(await waitFor(function () { return !li.isConnected || !shown(li) || (before && input.value === ''); }, 2500));
    }
  };

  /**
   * The label pass: small fixes on the real page, never overwriting a real label.
   * Our labels are marked with data-aal-label so we can keep them up to date.
   */
  function ourLabel(e, v) {
    var cur = e.getAttribute('aria-label');
    if (cur && cur !== e.getAttribute('data-aal-label')) return;   // the page's own label wins
    if (!cur && e.hasAttribute('aria-labelledby') && clean(labelledby(e).join(''))) return;
    setAttr(e, 'aria-label', v); setAttr(e, 'data-aal-label', v);
  }
  function labelPass() {
    // Setting rows: "Age: 18 - 65+" instead of "Age18 - 65+".
    rows.all().forEach(function (b) {
      // Not if the open setting's controls sit inside the row: a label would hide them.
      if (b.querySelector('input, select, textarea, [role="combobox"], [role="radiogroup"], [tabindex="0"]')) return;
      var s = rows.split(b); if (s.label && s.value) ourLabel(b, s.label + ': ' + s.value);
    });
    // Search inputs: a name from the placeholder; drop aria-controls that point nowhere.
    search.inputs().forEach(function (i) {
      ourLabel(i, search.name(i));
      var c = i.getAttribute('aria-controls');
      if (c && !c.split(/\s+/).some(function (id) { return document.getElementById(id); })) {
        i.setAttribute('data-aal-controls', c); i.removeAttribute('aria-controls');
      }
    });
    // Gender radios: the visible word as the name.
    gender.inputs().forEach(function (i) {
      if (!clean(labelledby(i).join(''))) {
        i.removeAttribute('aria-labelledby');
        ourLabel(i, gender.nameOf(i));
      }
    });
    // Location chips: say they open a menu; name the "…" and "×" buttons next to them.
    radius.chips().forEach(function (chip) {
      setAttr(chip, 'aria-haspopup', 'menu');
      var place = radius.parse(chip).place;
      var near = $$('[role="button"]', chip.parentElement).filter(function (b) { return b !== chip; });
      if (near.length > 2) return;   // only the chip's own "…" and "×" buttons (in that order)
      near.forEach(function (b, i) {
        var t = text(b);
        var remove = /^[×✕✖xX]$/.test(t) || (!/^(…|\.\.\.|⋯)$/.test(t) && i === 1);
        ourLabel(b, (remove ? 'Remove ' : 'More options for ') + place);
      });
    });
    // Radius menu: radio states on the two choices (the page shows a check icon only), a name for the number box.
    var m = radius.menu();
    if (m) {
      var idx = radius.checkedIndex(m), unit = (radius.chips().map(radius.parse).filter(function (p) { return p.unit; })[0] || {}).unit;
      radius.items(m).slice(0, 2).forEach(function (it, i) {
        setAttr(it, 'role', 'menuitemradio');
        if (idx >= 0) setAttr(it, 'aria-checked', String(i === idx));
      });
      $$('input[type="text"], input:not([type])', m).forEach(function (i) {
        ourLabel(i, 'Radius in ' + (unit || 'km') + '. Type a number, then press Return.');
      });
    }
    // Chosen items' remove buttons: the page shows only "Close" (no item name).
    // The only button in a list item, with an icon, after the item's name: call it "Remove <name>".
    // The name is the text of the li's first child that doesn't hold the button.
    inRoot('li [role="button"]:not([aria-expanded])').forEach(function (b) {
      var li = b.closest('li');
      if ($$('[role="button"]', li).length !== 1 || li.closest('[role="menu"]') || !(b.querySelector('svg') || /^(lukk|close|fjern|remove|x|×)$/i.test(text(b)))) return;
      var others = Array.prototype.filter.call(li.children, function (c) { return !c.contains(b); });
      var name = text(others[0]);
      var all = clean(others.map(text).join(' '));
      if (/>/.test(all) && !li.querySelector('li')) name = 'the whole group ' + all;
      if (name && textChunks(b).length <= 1) ourLabel(b, 'Remove ' + name);
    });
  }

  var ADAPTER = { rows: rows, age: age, gender: gender, radius: radius, search: search, labelPass: labelPass };

  /**
   * A masked report of how the edit page is built, for remote fixing.
   * Values (places, interests, numbers) become x and 0. Setting names and roles stay.
   */
  function mask(s) { return String(s || '').replace(/[^\s\d.,:;+\-–—()/%|]/g, 'x').replace(/\d/g, '0'); }
  function report() {
    function outline(node, depth) {
      if (!node || depth > 9 || mine(node)) return null;
      var o = { tag: node.tagName.toLowerCase() };
      ['role', 'aria-label', 'aria-labelledby', 'aria-expanded', 'aria-checked', 'aria-selected', 'aria-haspopup', 'aria-owns', 'aria-controls', 'aria-autocomplete', 'data-surface', 'type', 'tabindex', 'placeholder'].forEach(function (a) {
        if (!node.hasAttribute(a)) return;
        var v = node.getAttribute(a);
        o[a] = a === 'data-surface' ? v.replace(/[0-9]/g, '0') : /label|placeholder/.test(a) && a !== 'aria-labelledby' ? mask(v) : v.replace(/[0-9]/g, '0');
      });
      if (node.children.length === 0 && text(node)) o.text = mask(text(node));
      var kids = Array.prototype.slice.call(node.children, 0, 15).map(function (c) { return outline(c, depth + 1); }).filter(Boolean);
      if (kids.length) o.kids = kids;
      return o;
    }
    var root = audienceRoot();
    return {
      tool: 'Accessible editor helper ' + ((window.__accessibleAdsList && window.__accessibleAdsList.version) || ''),
      page: location.hostname + location.pathname,
      browser: navigator.userAgent,
      audienceSectionFound: !!root,
      settingRows: rows.all().map(function (b) { var s = rows.split(b); return s.label + ': ' + mask(s.value); }),
      ageBoxes: age.boxes().length,
      genderRadios: gender.inputs().length,
      radiusPlaces: radius.places().length,
      radiusMenuOpen: !!radius.menu(),
      searchBoxes: search.inputs().map(function (i) { return { name: search.name(i), suggestions: search.suggestions(i).length }; }),
      helperSections: Object.keys(sections),
      audienceOutline: root ? outline(root, 0) : null,
      portals: $$('ul, [role="listbox"], [role="menu"]').filter(function (u) { return shown(u) && !inAudience(u); }).slice(0, 4).map(function (u) { return outline(u, 3); })
    };
  }
  async function copyReport() {
    var json = JSON.stringify(report(), null, 1);
    try { await navigator.clipboard.writeText(json); say('Editor report copied. Paste it into an email or the forum with Command V.'); }
    catch (e) {
      var ta = el('textarea', { 'aria-label': 'Editor report. Press Command A then Command C to copy.', rows: '6', style: 'width:100%' });
      ta.value = json; body.appendChild(ta); ta.focus();
      say('Could not copy by itself. The report is in a text box. Press Command A, then Command C.');
    }
  }

  // ------------------------------------------------------------- the helper --

  var box, heading, body, sections = {};
  var ORDER = { find: 0.5, rows: 1, age: 2, gender: 3, radius: 4, search0: 5, search1: 5.1, search2: 5.2, search3: 5.3, search4: 5.4, search5: 5.5, added: 8, report: 99 };

  var CSS = [
    '#' + HELPER_ID + '{position:fixed;top:8px;right:8px;width:380px;max-width:calc(100vw - 16px);max-height:60vh;overflow:auto;z-index:2147483000;background:#fff;color:#000;border:3px solid #1d4ed8;border-radius:8px;font:15px/1.4 -apple-system,system-ui,sans-serif;padding:8px 12px;box-shadow:0 2px 10px rgba(0,0,0,.25)}',
    '#' + HELPER_ID + '[hidden]{display:none}',
    '#' + HELPER_ID + '.aal-min .aal-ebody{display:none}',
    '#' + HELPER_ID + ' h1{font-size:17px;margin:0 0 6px;display:inline-block}',
    '#' + HELPER_ID + ' h2{font-size:15px;margin:4px 0 0}',
    '#' + HELPER_ID + ' fieldset{border:1px solid #bbb;border-radius:6px;margin:6px 0;padding:4px 8px}',
    '#' + HELPER_ID + ' legend{font-weight:600}',
    '#' + HELPER_ID + ' select,#' + HELPER_ID + ' input[type=text],#' + HELPER_ID + ' input[type=number]{font:inherit;margin:2px 0;max-width:100%}',
    '#' + HELPER_ID + ' button{font:inherit;margin:2px 4px 2px 0;padding:2px 8px;border:1px solid #555;border-radius:6px;background:#f3f4f6;color:#000;text-align:left}',
    '#' + HELPER_ID + ' ul{margin:4px 0;padding-left:18px}',
    '#' + HELPER_ID + ' :focus{outline:3px solid #f59e0b;outline-offset:1px}'
  ].join('\n');

  function buildBox() {
    if (!document.getElementById('aal-editor-style')) {
      var st = el('style', { id: 'aal-editor-style', text: CSS });
      (document.head || document.documentElement).appendChild(st);
    }
    heading = el('h1', { id: 'aal-eh', tabindex: '-1', text: 'Accessible editor helper' });
    var minBtn = el('button', { type: 'button', class: 'aal-minbtn', text: 'Hide helper', on: { click: function () {
      var min = box.classList.toggle('aal-min');
      minBtn.textContent = min ? 'Show helper' : 'Hide helper';
    } } });
    var note = el('p', { id: 'aal-e-note', style: 'margin:2px 0', text: 'These controls change the same settings on the page. Nothing is published until you publish it yourself.' });
    var rep = el('button', { type: 'button', text: 'Copy editor report', on: { click: copyReport } });
    // The report button stays at the end of the helper.
    body = el('div', { class: 'aal-ebody' }, [note, el('div', { 'data-aal-key': 'report' }, [rep])]);
    box = el('section', { id: HELPER_ID, 'aria-labelledby': 'aal-eh' }, [heading, minBtn, body]);
    box.hidden = true;
    document.body.insertBefore(box, document.body.firstChild);
  }

  // A section is built when its control appears, removed when it goes, and
  // updated in place otherwise, so VoiceOver keeps its position.
  function section(key, present, build, update) {
    var s = sections[key];
    if (!present) { if (s) { s.root.remove(); delete sections[key]; } return; }
    if (!s) {
      s = sections[key] = build();
      s.root.setAttribute('data-aal-key', key);
      var after = Array.prototype.filter.call(body.children, function (c) {
        return (ORDER[c.getAttribute('data-aal-key')] || 0) > (ORDER[key] || 99);
      })[0];
      body.insertBefore(s.root, after || null);
    }
    if (update) update(s);
  }

  /** Fill a native <select> with options, keeping the current choice. */
  function fillSelect(sel, options, current) {
    var sig = options.map(function (o) { return o.value + '=' + o.label; }).join('|');
    var rebuilt = sel.getAttribute("data-sig") !== sig;
    if (rebuilt) {
      sel.innerHTML = '';
      options.forEach(function (o) { sel.appendChild(el('option', { value: o.value, text: o.label })); });
      sel.setAttribute('data-sig', sig);
    }
    // Keep the user's choice while they're on it, but after a rebuild always show the page's value.
    if ((rebuilt || document.activeElement !== sel) && current != null) sel.value = String(current);
  }

  /**
   * Run one action on the real page, then put focus back on our control (the page may have taken it).
   * Never throws: a problem is said out loud and counts as a failure, so no control stays disabled.
   */
  async function keepFocus(ctrl, fn) {
    try { return await fn(); }
    catch (e) { say('The editor helper hit a problem: ' + (e && e.message || e)); if (window.console) console.warn('[Accessible editor helper]', e); return false; }
    finally { if (ctrl.isConnected) ctrl.focus(); }
  }

  // 0. The real editor builds the audience part only once it is scrolled into view (scrollIntoView is not
  //    enough). Step the editor's own scroll box down until the audience rows exist.
  var finding = false, autoFound = false;
  function editorScroller() {
    var best = null;
    $$('div, main, section').forEach(function (e) {
      if (e.scrollHeight <= e.clientHeight + 40 || e.clientHeight < 100) return;
      var oy = getComputedStyle(e).overflowY;
      if (oy !== 'auto' && oy !== 'scroll') return;
      if (!e.querySelector('[data-surface*="editor:ad_set"], [data-surface*="editor_drawer"]')) return;
      if (!best || e.scrollHeight > best.scrollHeight) best = e;
    });
    return best;
  }
  async function findAudience(quiet) {
    if (finding) return rows.all().length > 0;
    finding = true;
    try {
      if (rows.all().length) return true;
      if (!quiet) say('Scrolling to the audience settings…');
      var sc = editorScroller(), last = null;
      for (var i = 0; sc && i < 30 && !rows.all().length; i++) {
        var before = sc.scrollTop;
        if (last !== null && before !== last) break;   // the user scrolled: stop
        sc.scrollTop = before + Math.max(200, Math.round(sc.clientHeight * 0.7));
        last = sc.scrollTop;
        sc.dispatchEvent(new Event('scroll'));
        sc.dispatchEvent(new WheelEvent('wheel', { deltaY: 400, bubbles: true }));
        await waitFor(function () { return rows.all().length; }, 400);
        if (sc.scrollTop === before) break;   // at the bottom
      }
      var ok = rows.all().length > 0;
      var hadFocus = sections.find && sections.find.root.contains(document.activeElement);
      refresh();
      if (hadFocus) { var fb = box.querySelector('[data-aal-key=rows] button') || heading; if (fb) fb.focus(); }
      if (!quiet || ok) say(ok ? 'Found the audience settings. They are listed in the helper.' : 'Could not find the audience settings. Scroll down in the editor to Audience, then try again.');
      return ok;
    } finally { finding = false; }
  }
  function renderFind() {
    // Only on the ad set step (its editor parts carry editor:ad_set surfaces).
    var none = rows.all().length === 0 && !!document.querySelector('[data-surface*="editor:ad_set"]');
    section('find', none, function () {
      var b = el('button', { type: 'button', text: 'Find audience settings' });
      b.addEventListener('click', function () { findAudience(false); });
      return { root: el('div', {}, [el('p', { text: 'The audience settings are not loaded yet.' }), b]) };
    });
    // Once per page: look for them by ourselves.
    if (none && !autoFound && !finding) { autoFound = true; setTimeout(function () { if (!rows.all().length) findAudience(true); }, 2500); }
    if (!none) autoFound = true;
  }

  // 1. The setting rows, as plain buttons that open them.
  function renderRows() {
    var list = rows.all();
    section('rows', list.length > 0, function () {
      var ul = el('ul', { 'aria-labelledby': 'aal-rows-h' });
      return { root: el('div', {}, [el('h2', { id: 'aal-rows-h', text: 'Settings on this page' }), ul]), ul: ul, sig: '' };
    }, function (s) {
      var data = list.map(function (b) { var x = rows.split(b); x.open = b.getAttribute('aria-expanded') === 'true'; return x; });
      var sig = data.map(function (d) { return d.label + '=' + d.value + '=' + d.open; }).join('|');
      if (sig === s.sig) return;
      var focusIdx = Array.prototype.indexOf.call(s.ul.querySelectorAll('button'), document.activeElement);
      s.sig = sig; s.ul.innerHTML = '';
      data.forEach(function (d, i) {
        var b = el('button', { type: 'button', 'aria-expanded': String(d.open), text: d.value ? d.label + ': ' + d.value : d.label });
        b.addEventListener('click', function () { openRow(i, d.label, b).catch(function (e) { say('The editor helper hit a problem: ' + e.message); }); });
        s.ul.appendChild(el('li', {}, [b]));
      });
      if (focusIdx >= 0) { var bs = s.ul.querySelectorAll('button'); if (bs[focusIdx]) bs[focusIdx].focus(); }
    });
  }

  async function openRow(i, name, btn) {
    // Find the row by its label again (the page may have redrawn it); never fall back to a position.
    var b = rows.all().filter(function (r) { return rows.split(r).label === name; })[0];
    if (!b) { say('Could not find ' + name + ' on the page.'); return; }
    var was = b.getAttribute('aria-expanded') === 'true';
    // Remember the section boxes themselves: a new search box can reuse an old one's slot.
    var before = Object.keys(sections).map(function (k) { return sections[k].root; });
    press(b);
    var now = await waitFor(function () { return (b.getAttribute('aria-expanded') === 'true') !== was; }, 1500);
    if (!now) { b.focus(); key(b, 'Enter'); await waitFor(function () { return (b.getAttribute('aria-expanded') === 'true') !== was; }, 1000); }
    var open = b.getAttribute('aria-expanded') === 'true';
    if (!open) { await sleep(300); refresh(); say(name + ' is closed.'); return; }
    // Some controls arrive late on the real page (detailed targeting: about 2.5 s), so look for up to 3 s.
    var mineNow = function () {
      refresh();
      var f = Object.keys(sections).filter(function (k) { return before.indexOf(sections[k].root) < 0 && k !== 'rows' && k !== 'added'; });
      if (!f.length) f = Object.keys(sections).filter(function (k) { return /^search/.test(k) && searchRow[sections[k].name] === name && search.inputs().length; });
      return f.length ? f : null;
    };
    await sleep(300);
    var fresh = (await waitFor(mineNow, 3000)) || [];
    if (fresh.length) {
      var first = sections[fresh[0]].root.querySelector('select, input, button');
      if (first) first.focus();
      say(name + ' is open. Its controls are here in the helper.');
    } else {
      if (btn && btn.isConnected) btn.focus();
      say(name + ' is open on the page. The helper has no extra controls for it. You can use it on the page with VoiceOver.');
    }
  }

  // 2. Age: two native selects.
  function renderAge() {
    section('age', age.present(), function () {
      var tried = {};
      var mk = function (which) {
        var lab = el('label', { for: 'aal-age-' + which });
        var s = el('select', { id: 'aal-age-' + which });
        // The choices are only in the page while its list is open, so read them on first use.
        s.addEventListener('focus', async function () {
          if (ageCache[which] || tried[which]) return;
          tried[which] = true;
          var got = await keepFocus(s, function () { return age.load(which); });
          if (got) fillSelect(s, got, age.get(which));
          else { setTimeout(function () { tried[which] = false; }, 4000); /* retry later, not on our own refocus */ say('Could not open the age list from here. Use the button "Go to age on the page", then press VO Space.'); }
        });
        s.addEventListener('change', async function () {
          var v = s.value; s.disabled = true;
          var ok = await keepFocus(s, function () { return age.set(which, v); });
          if (!ok) ok = !!(await waitFor(function () { return age.get(which) === v; }, 3000));   // never "Could not" when it did change
          s.disabled = false; s.focus();
          var n = age.name(which);
          say(ok ? n + ' is now ' + v + '.' : 'Could not change ' + n + '. Use the button "Go to age on the page".');
          refreshSoon();
        });
        return { lab: lab, sel: s };
      };
      var min = mk('min'), max = mk('max');
      var go = el('button', { type: 'button', text: 'Go to age on the page', on: { click: function () {
        var b = age.box('min'); if (b) { b.focus(); say('Press VO Space to open the list, arrows to choose, then Return.'); }
      } } });
      var fs = el('fieldset', {}, [el('legend', { text: 'Age' }), min.lab, min.sel, el('br'), max.lab, max.sel, el('br'), go]);
      return { root: fs, min: min, max: max };
    }, function (s) {
      [['min', s.min], ['max', s.max]].forEach(function (p) {
        var which = p[0], part = p[1], has = !!age.box(which);
        part.lab.hidden = part.sel.hidden = !has;
        if (!has) return;
        part.lab.textContent = age.name(which) + ' ';
        fillSelect(part.sel, age.options(which), age.get(which));
      });
    });
  }

  // 3. Gender: native radio buttons.
  function renderGender() {
    section('gender', gender.present(), function () {
      var fs = el('fieldset', {}, [el('legend', { text: 'Gender' })]);
      return { root: fs, radios: {} };
    }, function (s) {
      var cur = gender.get();
      gender.options().forEach(function (o) {
        var r = s.radios[o.value];
        if (!r) {
          var lab = el('label', { for: 'aal-g-' + o.value });
          r = el('input', { type: 'radio', name: 'aal-gender', id: 'aal-g-' + o.value, value: o.value, on: { change: async function () {
            var ok = await keepFocus(r, function () { return gender.set(o.value); });
            say(ok ? 'Gender: ' + lab.textContent.trim() + '.' : 'Could not change gender. Try again, or use the page.');
            refreshSoon();
          } } });
          s.radios[o.value] = r; r._lab = lab;
          s.root.appendChild(el('div', {}, [r, lab]));
        }
        r._lab.textContent = ' ' + o.label;
        if (document.activeElement !== r) r.checked = o.value === cur;
      });
    });
  }

  // 4. Location radius: for each place, a number box and a checkbox.
  var placeRow = '';   // label of the row the location chips live in
  function renderRadius() {
    var chips = radius.chips();
    if (chips.length) {
      var open = rows.all().filter(function (b) { return b.getAttribute('aria-expanded') === 'true'; });
      if (open.length === 1 && !placeRow && open[0].parentElement && open[0].parentElement.contains(chips[0])) placeRow = rows.split(open[0]).label;
    }
    section('radius', chips.length > 0 || (knownPlaces.length > 0 && !!placeRow), function () {
      return { root: el('fieldset', {}, [el('legend', { text: 'Location radius' })]), parts: [] };
    }, function (s) {
      // Rebuild the parts only when the places change (and not while Locations is closed).
      var sig = radius.places().join("|");
      if (sig && s.sig !== sig) {
        s.sig = sig;
        s.parts.forEach(function (p) { p.root.remove(); });
        s.parts = radius.places().map(function (place, i) {
          var p = { place: place, unit: "" };
          var id = 'aal-r' + i;
          p.num = el('input', { type: 'number', id: id + '-n', inputmode: 'numeric', 'aria-describedby': id + '-h' });
          p.unit = el('span', { text: '' });
          p.lab = el('label', { for: id + '-n' });
          p.apply = el('button', { type: 'button', text: 'Set radius' });
          p.within = el('input', { type: 'checkbox', id: id + '-w' });
          p.root = el('div', {}, [p.lab, p.num, p.unit, p.apply,
            el('p', { id: id + '-h', style: 'margin:0;font-size:13px', text: 'Type a number, then press Return or the Set radius button. Ads Manager keeps it within its own limits.' }),
            p.within, el('label', { for: id + '-w', text: ' Include places within the radius' })]);
          async function apply() {
            var v = parseInt(p.num.value, 10);
            if (!(v > 0)) { say('Type a number first.'); return; }
            p.apply.disabled = true;
            var ok = await keepFocus(p.num, async function () {
              var c = await openAndFind(placeRow, function () { return radius.chip(p.place); });
              if (c === false) placeRow = '';   // wrong guess: learn it again
              if (!c) return false;
              return radius.set(p.place, v);
            });
            if (!ok) ok = !!(await waitFor(function () { return radius.info(p.place).value === String(v); }, 3000));
            p.apply.disabled = false;
            var r = radius.info(p.place); r.unit = r.unit || p.unitText;
            say(ok ? 'Radius around ' + r.place + ' is now ' + r.value + ' ' + r.unit + '.' : 'Could not change the radius. Open the place on the page and use its menu.');
            refreshSoon();
          }
          p.apply.addEventListener('click', apply);
          p.num.addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); apply(); } });
          p.within.addEventListener('change', async function () {
            var want = p.within.checked;
            var ok = await keepFocus(p.within, async function () {
              var c = await openAndFind(placeRow, function () { return radius.chip(p.place); });
              if (c === false) placeRow = '';
              if (!c) return false;
              return radius.setWithin(p.place, want);
            });
            var r = radius.info(p.place); r.unit = r.unit || p.unitText;
            say(ok ? (want ? 'Now includes places within ' + r.value + ' ' + r.unit + ' of ' + r.place + '.' : 'Now only ' + r.place + ' itself.') : 'Could not change this. Open the place on the page and use its menu.');
            refreshSoon();
          });
          s.root.appendChild(p.root);
          return p;
        });
      }
      s.parts.forEach(function (p) {
        var r = radius.info(p.place); r.unit = r.unit || p.unitText;
        p.lab.textContent = 'Radius around ' + r.place + ' ';
        if (r.unit) { p.unitText = r.unit; p.unit.textContent = " " + r.unit + " "; }
        if (document.activeElement !== p.num && r.value) p.num.value = r.value;
        if (document.activeElement !== p.within) p.within.checked = r.within;
      });
    });
  }

  // 6. Added items (places, interests) of the open setting, each with a Remove button.
  //    These are the page's own remove buttons that the label pass named "Remove <name>".
  function removable() {
    return $$('[role="button"][data-aal-label^="Remove "]').filter(function (b) {
      // The real page hides the button until hover, so check the item (li), not the button.
      var li = b.closest('li');
      return shown(li || b) && b.getAttribute('aria-label') === b.getAttribute('data-aal-label');
    });
  }
  function renderAdded() {
    var list = removable();
    section('added', list.length > 0, function () {
      var ul = el('ul', { 'aria-labelledby': 'aal-added-h' });
      return { root: el('div', {}, [el('h2', { id: 'aal-added-h', text: 'Already added' }), ul]), ul: ul, sig: '' };
    }, function (s) {
      var names = list.map(function (b) { return b.getAttribute('data-aal-label').slice(7); });
      var sig = names.join('|');
      if (sig === s.sig) return;
      var focusIdx = Array.prototype.indexOf.call(s.ul.querySelectorAll('button'), document.activeElement);
      s.sig = sig; s.ul.innerHTML = '';
      names.forEach(function (n) {
        var b = el('button', { type: 'button', text: 'Remove ' + n });
        b.addEventListener('click', async function () {
          // The page may have just redrawn its list: name the new buttons first, then look (twice).
          var find = function () { labelPass(); return removable().filter(function (r) { return r.getAttribute('data-aal-label') === 'Remove ' + n; })[0]; };
          var real = find() || await waitFor(find, 1500);
          if (!real) { say('Could not find ' + n + ' on the page.'); return; }
          press(real);
          var gone = await waitFor(function () { labelPass(); return !removable().some(function (r) { return r.getAttribute('data-aal-label') === 'Remove ' + n; }); }, 2000);
          say(gone ? 'Removed ' + n + '.' : 'Could not remove ' + n + '. Try it on the page.');
          refreshSoon();
        });
        s.ul.appendChild(el('li', {}, [b]));
      });
      var bs = s.ul.querySelectorAll('button');
      if (focusIdx >= 0 && bs.length) bs[Math.min(focusIdx, bs.length - 1)].focus();
    });
  }

  // 5. Search boxes: our own text field, a status line, and the suggestions as buttons.
  var searchSeq = 0;
  // name -> label of the setting row the real box lives in. The real box exists only while that row is open.
  var knownSearches = [], searchRow = {};
  function renderSearches() {
    var openRows = rows.all().filter(function (b) { return b.getAttribute('aria-expanded') === 'true'; });
    var open = openRows.map(function (b) { return rows.split(b).label; });
    search.inputs().forEach(function (i) {
      if (!clean(i.getAttribute('placeholder')) && !labelledby(i).length) return;   // no real name: never a slot
      var n = search.name(i);
      if (knownSearches.indexOf(n) < 0 && knownSearches.length < 6) knownSearches.push(n);
      if (open.length === 1 && !searchRow[n] && openRows[0].parentElement && openRows[0].parentElement.contains(i)) searchRow[n] = open[0];
    });
    for (var k = 0; k < 6; k++) renderSearch(k, knownSearches[k]);
  }
  /** Find the real search box by its name; if its row is closed, open that row and wait for the box (up to 4 s). */
  /** Open the setting row with this label (if closed) and wait up to 4 s for find() to return something. */
  async function openAndFind(label, find) {
    var got = find(); if (got) return got;
    var b = label && rows.all().filter(function (x) { return rows.split(x).label === label; })[0];
    if (!b) return null;
    if (b.getAttribute('aria-expanded') !== 'true') {
      say('Opening ' + label + ' on the page first…');
      press(b);
      if (!(await waitFor(function () { return b.getAttribute('aria-expanded') === 'true' || find(); }, 3000)) && b.getAttribute('aria-expanded') !== 'true') { b.focus(); key(b, 'Enter'); }
    }
    got = await waitFor(find, 4000);
    return got || (b.getAttribute('aria-expanded') === 'true' ? false : null);   // false: open, but not there
  }
  async function realSearch(name) {
    var find = function () { return search.inputs().filter(function (i) { return search.name(i) === name; })[0]; };
    var got = await openAndFind(searchRow[name], find);
    if (got === false) delete searchRow[name];   // wrong guess: learn it again next time
    return got || null;
  }
  function renderSearch(k, name) {
    var key = 'search' + k;
    section(key, !!name, function () {
      var id = 'aal-s' + k;
      var input = el('input', { type: 'text', id: id + '-in', autocomplete: 'off', 'aria-describedby': id + '-help', 'aria-label': 'Search: ' + name });
      var help = el('p', { id: id + '-help', style: 'margin:2px 0;font-size:13px', text: 'Type a word, then press Return. Then press Down Arrow to go to the suggestions. If its setting is closed on the page, the helper opens it for you.' });
      var go = el('button', { type: 'button', text: 'Search' });
      var list = el('ul', { 'aria-labelledby': id + '-h' });
      var fs = el('fieldset', {}, [el('legend', { text: name }),
        el('label', { for: id + '-in', text: 'Search: ' + name + ' ' }), input, go, help,
        el('h2', { id: id + '-h', text: 'Suggestions' }), list]);
      var s = { root: fs, input: input, list: list, name: name };
      function real() { return search.inputs().filter(function (i) { return search.name(i) === name; })[0]; }
      async function run() {
        var q = input.value.trim(); if (!q) { say('Type a word first.'); return; }
        s.query = q;
        var my = ++searchSeq, r = await realSearch(name);
        input.focus();
        if (!r) { say('Could not find the box "' + name + '" on the page. Open ' + (searchRow[name] || 'its setting') + ' on the page and try again.'); return; }
        say('Searching for ' + q + '…');
        r.focus(); typeInto(r, q);
        await waitFor(function () { return search.suggestions(r).length; }, 5000);
        await sleep(400);
        input.focus();
        if (my !== searchSeq) return; // a newer search started
        var items = search.suggestions(r);
        showSuggestions(s, real, items);
        if (!items.length) say('No suggestions for ' + q + '.');
        else say(items.length + (items.length === 1 ? ' suggestion' : ' suggestions') + '. First: ' + items[0].label + (items[0].detail ? ', ' + items[0].detail : '') + '. Press Down Arrow to go to them.');
      }
      go.addEventListener('click', run);
      input.addEventListener('keydown', function (e) {
        if (e.key === 'Enter') { e.preventDefault(); run(); }
        if (e.key === 'ArrowDown') { var b = list.querySelector('button'); if (b) { e.preventDefault(); b.focus(); } }
      });
      list.addEventListener('keydown', function (e) {
        var bs = Array.prototype.slice.call(list.querySelectorAll('button')), i = bs.indexOf(document.activeElement);
        if (i < 0) return;
        if (e.key === 'ArrowDown' && bs[i + 1]) { e.preventDefault(); bs[i + 1].focus(); }
        if (e.key === 'ArrowUp') { e.preventDefault(); (bs[i - 1] || input).focus(); }
        if (e.key === 'Escape') { e.preventDefault(); input.focus(); }
      });
      return s;
    });
  }

  function showSuggestions(s, real, items) {
    s.list.innerHTML = '';
    items.forEach(function (it, i) {
      var b = el('button', { type: 'button', text: it.label + (it.detail ? ', ' + it.detail : ''), 'aria-label': 'Add ' + it.label + (it.detail ? ', ' + it.detail : '') + ', ' + (i + 1) + ' of ' + items.length });
      b.addEventListener('click', async function () {
        // Sizes change between searches (527 M, then 524 M), so match on name and kind only, never numbers.
        var kind = function (d) { return (d || '').split(', ').filter(function (w) { return !/\d/.test(w); }).join(', '); };
        var same = function (x) { return x.label === it.label && kind(x.detail) === kind(it.detail); };
        var ok = await keepFocus(s.input, async function () {
          var r = await realSearch(s.name);
          var fresh = r && search.suggestions(r).filter(same)[0];
          if (!fresh && r && s.query) {
            r.focus();
            typeInto(r, ''); await sleep(300);
            typeInto(r, s.query);
            fresh = await waitFor(function () { return search.suggestions(r).filter(same)[0]; }, 5000);
          }
          if (!fresh) return null;
          return search.choose(r, fresh);
        });
        if (ok === null) { say(it.label + ' is no longer in the list. Search again.'); return; }
        if (ok) { s.list.innerHTML = ''; s.input.value = ''; }
        say(ok ? 'Added ' + it.label + '.' : 'Could not add ' + it.label + '. Search again and retry.');
        refreshSoon();
      });
      s.list.appendChild(el('li', {}, [b]));
    });
  }

  // --------------------------------------------------------------- refresh --

  var timer = null, announced = false, lastErr = '';
  function refreshSoon() { clearTimeout(timer); timer = setTimeout(refresh, 300); }

  function refresh() {
    if (!box) return;
    if (!document.getElementById(HELPER_ID)) document.body.insertBefore(box, document.body.firstChild);
    var on = isEditPage();
    if (box.hidden === on) box.hidden = !on;
    if (!on) { announced = false; autoFound = false; return; }
    var steps = [labelPass, renderFind, renderRows, renderAge, renderGender, renderRadius, renderSearches, renderAdded];
    steps.forEach(function (fn) {
      try { fn(); } catch (e) {
        // Never break the page; say what went wrong in plain words, once.
        var m = String(e && e.message || e);
        if (m !== lastErr) { lastErr = m; say('The editor helper hit a problem: ' + m); }
        if (window.console) console.warn('[Accessible editor helper]', e);
      }
    });
    if (!announced && Object.keys(sections).length) {
      announced = true;
      setTimeout(function () { say('Editor helper ready. Press Control Shift E to jump to it.'); }, 4000);
    }
  }

  var api = {
    focus: function () {
      if (!box || box.hidden) { say('The editor helper is only on the edit page.'); return; }
      box.classList.remove('aal-min');
      var mb = box.querySelector('.aal-minbtn'); if (mb) mb.textContent = 'Hide helper';
      heading.focus();
      if (!Object.keys(sections).length) say('No settings found yet on this part of the edit page. Go to the ad set step, then try again.');
    },
    findAudience: function () { return findAudience(false); },
    hasControls: function () { return !!box && !box.hidden && Object.keys(sections).length > 0; },   // the Find button counts: it is what to press first
    adapter: ADAPTER,
    refresh: refresh
  };
  window.__accessibleEditorHelper = api;

  document.addEventListener('keydown', function (e) {
    if (e.ctrlKey && e.shiftKey && !e.altKey && !e.metaKey && (e.code === 'KeyE' || e.key === 'E' || e.key === 'e')) {
      e.preventDefault(); e.stopPropagation(); api.focus();
    }
  }, true);

  function start() {
    buildBox();
    new MutationObserver(function (muts) {
      for (var i = 0; i < muts.length; i++) if (!mine(muts[i].target)) { refreshSoon(); return; }
    }).observe(document.body, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['aria-checked', 'aria-selected', 'aria-expanded', 'checked', 'value'] });
    // A slow safety net only; the observer does the real work.
    setInterval(function () { if (!document.hidden) refreshSoon(); }, 10000);
    refresh();
  }
  if (document.body) start(); else document.addEventListener('DOMContentLoaded', start);
})();
