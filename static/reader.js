/* 閉じた恋の瞳 · 本子在线阅读页（连续加载 / 下滑自动加载更多 / 适应屏幕 / 缩放 / 原尺寸 / 缩略图 / 页码跳转） */
(function () {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const match = String(location.pathname || '').match(/^\/reader\/(\d+)\/?$/);
  const itemId = match ? Number(match[1]) : 0;
  const reduceMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  const els = {
    bar: $('readerBar'),
    title: $('readerTitle'),
    meta: $('readerMeta'),
    pageInput: $('pageInput'),
    pageTotal: $('pageTotal'),
    scrollBar: $('scrollBar'),
    boot: $('boot'),
    errorBox: $('errorBox'),
    errorTitle: $('errorTitle'),
    errorText: $('errorText'),
    pages: $('pages'),
    sentinel: $('sentinel'),
    moreSpin: $('moreSpin'),
    sentinelText: $('sentinelText'),
    endLink: $('endLink'),
    zoomOut: $('zoomOut'),
    zoomIn: $('zoomIn'),
    zoomLabel: $('zoomLabel'),
    fitBtn: $('fitBtn'),
    actualBtn: $('actualBtn'),
    thumbsBtn: $('thumbsBtn'),
    thumbsPanel: $('thumbsPanel'),
    thumbsClose: $('thumbsClose'),
    thumbsScroll: $('thumbsScroll'),
    thumbsGrid: $('thumbsGrid'),
    thumbsCount: $('thumbsCount'),
    thumbsMore: $('thumbsMore'),
    thumbsMoreText: $('thumbsMoreText'),
  };

  const state = {
    title: '',
    pages: [],
    total: 0,
    loaded: 0,
    initialBatch: 4,
    batch: 4,
    manual: false,
    zoom: 1,
    barH: 46,
    barHidden: false,
    lastY: 0,
    scrollAccum: 0,
    progressRaf: 0,
    pumpRaf: 0,
    pageObserver: null,
    currentPage: 1,
    thumbsOpen: false,
    thumbRendered: 0,
    thumbsBatch: 60,
    pageCommitting: false,
    jumpIndex: -1,
    jumpUntil: 0,
    jumpRaf: 0,
  };

  const MIN_ZOOM = 0.1;
  const MAX_ZOOM = 5;
  const NEAR_BOTTOM = 900;
  const THUMB_BATCH = 60;

  function fmt(n) {
    return Number(n || 0).toLocaleString('zh-CN');
  }

  function isNarrow() {
    return window.innerWidth <= 760;
  }

  function getBarH() {
    return state.barH || 46;
  }

  function setBarHidden(hidden) {
    hidden = !!hidden;
    if (state.barHidden === hidden) return;
    state.barHidden = hidden;
    document.body.classList.toggle('bar-hidden', hidden);
    if (els.bar) els.bar.inert = hidden;
  }

  function handleScrollDirection() {
    const y = window.scrollY || 0;
    const dy = y - state.lastY;
    if (Math.abs(dy) < 0.5) return;
    state.lastY = y;
    if (y <= 8) {
      state.scrollAccum = 0;
      setBarHidden(false);
      return;
    }
    if (dy > 0) {
      state.scrollAccum = Math.max(0, state.scrollAccum) + dy;
      if (state.scrollAccum > 18) {
        setBarHidden(true);
        state.scrollAccum = 0;
      }
    } else {
      state.scrollAccum = Math.min(0, state.scrollAccum) + dy;
      if (state.scrollAccum < -14) {
        setBarHidden(false);
        state.scrollAccum = 0;
      }
    }
  }

  function setBarHeight() {
    if (!els.bar) return;
    const h = Math.ceil(els.bar.getBoundingClientRect().height);
    if (h > 0 && h !== state.barH) {
      state.barH = h;
      document.documentElement.style.setProperty('--bar-h', `${h}px`);
      scheduleProgress();
    }
  }

  function pageUrl(index, bust) {
    return `/api/items/${itemId}/page/${index}${bust ? `?r=${Date.now()}` : ''}`;
  }

  function thumbUrl(index) {
    return `/api/items/${itemId}/thumb/${index}?s=144`;
  }

  function showError(message, hint) {
    if (state.thumbsOpen) closeThumbs();
    if (els.boot) els.boot.hidden = true;
    if (els.pages) els.pages.hidden = true;
    if (els.sentinel) els.sentinel.hidden = true;
    if (els.errorBox) els.errorBox.hidden = false;
    const title = state.title ? `无法打开《${state.title}》` : '无法打开这本本子';
    if (els.errorTitle) els.errorTitle.textContent = title;
    if (els.errorText) els.errorText.textContent = `${message}${hint ? ` ${hint}` : ''}`;
    if (els.title) els.title.textContent = title;
    if (els.meta) els.meta.textContent = '';
    if (els.pageInput) {
      els.pageInput.value = '–';
      els.pageInput.disabled = true;
    }
    if (els.pageTotal) els.pageTotal.textContent = '–';
    if (els.thumbsBtn) els.thumbsBtn.disabled = true;
    if (els.scrollBar) els.scrollBar.style.width = '0%';
    document.title = `${title} · 閉じた恋の瞳阅读`;
  }

  // ------------------------------------------------------------------ images
  function applyZoomToImg(img) {
    if (!img) return;
    if (!state.manual) {
      img.style.width = '';
      return;
    }
    const w = img.naturalWidth || 0;
    if (w > 0) img.style.width = `${Math.max(1, Math.round(w * state.zoom))}px`;
  }

  function applyZoomAll() {
    if (!els.pages) return;
    els.pages.querySelectorAll('img').forEach((img) => applyZoomToImg(img));
  }

  function retryPage(fig, img, index) {
    const box = fig.querySelector('.page-error');
    if (box) box.remove();
    fig.classList.remove('error', 'loaded');
    fig.classList.add('loading');
    bindImage(fig, img, index);
    img.src = pageUrl(index, true);
  }

  function onImageLoad(fig, img) {
    if (!img.naturalWidth) {
      onImageError(fig, img, Number(fig.dataset.index || 0));
      return;
    }
    fig.classList.remove('loading', 'error', 'loaded');
    const old = fig.querySelector('.page-error');
    if (old) old.remove();
    void fig.offsetWidth;
    fig.classList.add('loaded');
    applyZoomToImg(img);
    scheduleProgress();
    scheduleJumpAlign();
    pump();
  }

  function onImageError(fig, img, index) {
    fig.classList.remove('loading', 'loaded');
    fig.classList.add('error');
    if (!fig.querySelector('.page-error')) {
      const box = document.createElement('div');
      box.className = 'page-error';
      const label = document.createElement('span');
      label.textContent = `第 ${index + 1} 页加载失败`;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = '重新加载';
      btn.addEventListener('click', () => retryPage(fig, img, index));
      box.appendChild(label);
      box.appendChild(btn);
      fig.appendChild(box);
    }
    scheduleProgress();
    scheduleJumpAlign();
    pump();
  }

  function bindImage(fig, img, index) {
    img.onload = () => onImageLoad(fig, img);
    img.onerror = () => onImageError(fig, img, index);
  }

  function loadPageImage(fig) {
    if (!fig || fig.dataset.started === '1') return;
    fig.dataset.started = '1';
    const img = fig.querySelector('img');
    const index = Number(fig.dataset.index || 0);
    if (!img) return;
    bindImage(fig, img, index);
    img.src = pageUrl(index, false);
  }

  function createPage(index) {
    const fig = document.createElement('figure');
    fig.className = 'reader-page loading';
    fig.dataset.index = String(index);
    const img = document.createElement('img');
    img.alt = `第 ${index + 1} 页`;
    img.decoding = 'async';
    img.draggable = false;
    fig.appendChild(img);
    // Images are only requested when the page gets near the viewport, so a
    // 1000+ page comic stays light even after jumping far into it.
    if (state.pageObserver) state.pageObserver.observe(fig);
    else loadPageImage(fig);
    return fig;
  }

  function appendBatch(count) {
    if (!state.total || state.loaded >= state.total) return 0;
    const start = state.loaded;
    const end = Math.min(state.total, state.loaded + Math.max(1, count | 0));
    const frag = document.createDocumentFragment();
    while (state.loaded < end) {
      frag.appendChild(createPage(state.loaded));
      state.loaded += 1;
    }
    els.pages.appendChild(frag);
    updateSentinel();
    scheduleProgress();
    return end - start;
  }

  function updateSentinel() {
    if (!els.sentinel) return;
    if (!state.total) {
      els.sentinel.hidden = true;
      return;
    }
    els.sentinel.hidden = false;
    if (state.loaded >= state.total) {
      els.sentinel.classList.add('done');
      if (els.moreSpin) els.moreSpin.hidden = true;
      els.sentinelText.textContent = `已加载全部 ${fmt(state.total)} 页`;
      if (els.endLink) els.endLink.hidden = false;
    } else {
      els.sentinel.classList.remove('done');
      if (els.moreSpin) els.moreSpin.hidden = false;
      els.sentinelText.textContent = `已显示 ${fmt(state.loaded)} / ${fmt(state.total)} 页 · 继续下滑自动加载更多`;
      if (els.endLink) els.endLink.hidden = true;
    }
  }

  function nearBottom() {
    const doc = document.documentElement;
    return doc.scrollHeight - (window.scrollY + window.innerHeight) <= NEAR_BOTTOM;
  }

  function pump() {
    if (state.pumpRaf) return;
    state.pumpRaf = requestAnimationFrame(() => {
      state.pumpRaf = 0;
      if (!state.total || state.loaded >= state.total) {
        updateSentinel();
        return;
      }
      if (nearBottom()) {
        appendBatch(state.batch);
        pump();
      }
    });
  }

  // ------------------------------------------------------------------ pages
  function syncPageInput() {
    if (!els.pageInput || els.pageInput.disabled) return;
    if (document.activeElement === els.pageInput) return;
    const text = String(state.currentPage || 1);
    if (els.pageInput.value !== text) els.pageInput.value = text;
  }

  function updateProgress() {
    const doc = document.documentElement;
    const max = Math.max(1, doc.scrollHeight - window.innerHeight);
    const ratio = Math.min(1, Math.max(0, window.scrollY / max));
    if (els.scrollBar) els.scrollBar.style.width = `${(ratio * 100).toFixed(2)}%`;
    if (!state.total || !els.pages) return;
    const ref = getBarH() + 34;
    // Binary search: pages are stacked top-to-bottom, so 1000+ figures stay O(log n).
    let current = 1;
    const nodes = els.pages.children;
    if (nodes.length) {
      let lo = 0;
      let hi = nodes.length - 1;
      let idx = 0;
      while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        const rect = nodes[mid].getBoundingClientRect();
        if (rect.top <= ref) {
          idx = mid;
          lo = mid + 1;
        } else {
          hi = mid - 1;
        }
      }
      current = idx + 1;
    }
    current = Math.min(state.total, Math.max(1, current));
    if (current !== state.currentPage) {
      state.currentPage = current;
      syncPageInput();
      if (state.thumbsOpen) updateThumbCurrent();
    }
  }

  function scheduleProgress() {
    if (state.progressRaf) return;
    state.progressRaf = requestAnimationFrame(() => {
      state.progressRaf = 0;
      updateProgress();
    });
  }

  // ----------------------------------------------------------- page jumping
  function clampPage(n) {
    return Math.min(state.total, Math.max(1, Math.round(n)));
  }

  function cancelJumpAlign() {
    state.jumpIndex = -1;
    state.jumpUntil = 0;
  }

  function alignJump() {
    if (state.jumpIndex < 0) return;
    if (performance.now() > state.jumpUntil) {
      cancelJumpAlign();
      return;
    }
    const fig = els.pages.querySelector(`.reader-page[data-index="${state.jumpIndex}"]`);
    if (!fig) return;
    const want = getBarH() + 8;
    const diff = fig.getBoundingClientRect().top - want;
    if (Math.abs(diff) > 1.5) {
      window.scrollTo(0, Math.max(0, (window.scrollY || 0) + diff));
      state.lastY = window.scrollY || 0;
      state.scrollAccum = 0;
    }
    const page = state.jumpIndex + 1;
    state.currentPage = page;
    if (els.pageInput && !els.pageInput.disabled && document.activeElement !== els.pageInput) {
      els.pageInput.value = String(page);
    }
    if (state.thumbsOpen) updateThumbCurrent();
    scheduleProgress();
  }

  function scheduleJumpAlign() {
    if (state.jumpIndex < 0 || state.jumpRaf) return;
    state.jumpRaf = requestAnimationFrame(() => {
      state.jumpRaf = 0;
      alignJump();
    });
  }

  function goToPage(page) {
    if (!state.total) return;
    const target = clampPage(page);
    if (target > state.loaded) appendBatch(target - state.loaded);
    setBarHidden(false);
    state.currentPage = target;
    state.jumpIndex = target - 1;
    state.jumpUntil = performance.now() + 4000;
    if (els.pageInput && !els.pageInput.disabled) els.pageInput.value = String(target);
    updateThumbCurrent();
    requestAnimationFrame(() => {
      const fig = els.pages.querySelector(`.reader-page[data-index="${target - 1}"]`);
      if (fig) {
        const top = fig.getBoundingClientRect().top + window.scrollY - getBarH() - 8;
        window.scrollTo(0, Math.max(0, top));
      }
      state.lastY = window.scrollY || 0;
      state.scrollAccum = 0;
      setBarHidden(false);
      scheduleProgress();
      scheduleJumpAlign();
      pump();
    });
  }

  function commitPageInput(blur) {
    if (!state.total || !els.pageInput || els.pageInput.disabled) return;
    if (state.pageCommitting) return;
    const raw = String(els.pageInput.value || '').replace(/[^\d]/g, '');
    if (!raw) {
      els.pageInput.value = String(state.currentPage || 1);
      if (blur) els.pageInput.blur();
      return;
    }
    const n = clampPage(parseInt(raw, 10));
    state.pageCommitting = true;
    goToPage(n);
    els.pageInput.value = String(n);
    if (blur) els.pageInput.blur();
    setTimeout(() => { state.pageCommitting = false; }, 0);
  }

  // ------------------------------------------------------------- thumbnails
  function createThumbTile(index) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'thumb-tile';
    btn.dataset.index = String(index);
    btn.title = `跳到第 ${fmt(index + 1)} 页`;
    btn.setAttribute('aria-label', `跳到第 ${fmt(index + 1)} 页`);
    const img = document.createElement('img');
    img.loading = 'lazy';
    img.decoding = 'async';
    img.alt = '';
    img.draggable = false;
    img.addEventListener('error', () => btn.classList.add('error'), { once: true });
    img.src = thumbUrl(index);
    const num = document.createElement('span');
    num.className = 'thumb-num';
    num.textContent = String(index + 1);
    btn.appendChild(img);
    btn.appendChild(num);
    return btn;
  }

  function updateThumbsStatus() {
    if (els.thumbsCount) els.thumbsCount.textContent = `${fmt(state.total)} 页`;
    if (!els.thumbsMore) return;
    if (!state.total) {
      els.thumbsMore.hidden = true;
      return;
    }
    els.thumbsMore.hidden = false;
    if (state.thumbRendered >= state.total) {
      els.thumbsMoreText.textContent = `已显示全部 ${fmt(state.total)} 页缩略图`;
    } else {
      els.thumbsMoreText.textContent = `已显示 ${fmt(state.thumbRendered)} / ${fmt(state.total)} 张 · 继续下滑加载更多`;
    }
  }

  function renderThumbBatch(count) {
    if (!els.thumbsGrid || state.thumbRendered >= state.total) {
      updateThumbsStatus();
      return 0;
    }
    const start = state.thumbRendered;
    const end = Math.min(state.total, start + Math.max(1, count | 0));
    const frag = document.createDocumentFragment();
    for (let i = start; i < end; i += 1) frag.appendChild(createThumbTile(i));
    els.thumbsGrid.appendChild(frag);
    state.thumbRendered = end;
    updateThumbsStatus();
    return end - start;
  }

  function ensureThumbsUpTo(index) {
    while (state.thumbRendered <= index && state.thumbRendered < state.total) {
      if (!renderThumbBatch(THUMB_BATCH)) break;
    }
  }

  function fillThumbsViewport() {
    if (!state.thumbsOpen || !els.thumbsScroll) return;
    const sc = els.thumbsScroll;
    let guard = 0;
    // 宽屏（例如 1920×1080 / 2560×1440）下 60 张缩略图可能正好填满面板、
    // 没有滚动条，用户无法下滑触底加载；这里主动补批，直到出现可滚动区域
    // 或全部页面都已渲染。
    while (state.thumbRendered < state.total && sc.scrollHeight <= sc.clientHeight + 1 && guard < 64) {
      if (!renderThumbBatch(THUMB_BATCH)) break;
      guard += 1;
    }
  }

  function updateThumbCurrent() {
    if (!els.thumbsGrid) return;
    const prev = els.thumbsGrid.querySelector('.thumb-tile.current');
    const index = (state.currentPage || 1) - 1;
    let next = null;
    if (index >= 0 && index < state.total) {
      next = els.thumbsGrid.querySelector(`.thumb-tile[data-index="${index}"]`);
    }
    if (prev && prev !== next) prev.classList.remove('current');
    if (next) next.classList.add('current');
  }

  function scrollCurrentThumbIntoView() {
    if (!els.thumbsScroll || !els.thumbsGrid) return;
    const index = (state.currentPage || 1) - 1;
    const tile = els.thumbsGrid.querySelector(`.thumb-tile[data-index="${index}"]`);
    if (!tile) return;
    const target = tile.offsetTop - Math.max(0, (els.thumbsScroll.clientHeight - tile.offsetHeight) / 2);
    els.thumbsScroll.scrollTop = Math.max(0, target);
  }

  function openThumbs() {
    if (!state.total || !els.thumbsPanel || state.thumbsOpen) return;
    state.thumbsOpen = true;
    setBarHidden(false);
    document.body.classList.add('thumbs-open');
    els.thumbsPanel.hidden = false;
    if (els.thumbsBtn) {
      els.thumbsBtn.classList.add('is-active');
      els.thumbsBtn.setAttribute('aria-pressed', 'true');
    }
    updateThumbsStatus();
    if (!state.thumbRendered) renderThumbBatch(THUMB_BATCH);
    ensureThumbsUpTo((state.currentPage || 1) - 1);
    fillThumbsViewport();
    updateThumbCurrent();
    if (els.thumbsScroll) els.thumbsScroll.scrollTop = 0;
    requestAnimationFrame(() => {
      scrollCurrentThumbIntoView();
      if (els.thumbsScroll) els.thumbsScroll.focus({ preventScroll: true });
    });
  }

  function closeThumbs() {
    if (!state.thumbsOpen) return;
    state.thumbsOpen = false;
    document.body.classList.remove('thumbs-open');
    if (els.thumbsPanel) els.thumbsPanel.hidden = true;
    if (els.thumbsBtn) {
      els.thumbsBtn.classList.remove('is-active');
      els.thumbsBtn.setAttribute('aria-pressed', 'false');
    }
  }

  function toggleThumbs() {
    if (state.thumbsOpen) closeThumbs();
    else openThumbs();
  }

  function onThumbsScroll() {
    if (!state.thumbsOpen || !els.thumbsScroll) return;
    const sc = els.thumbsScroll;
    if (sc.scrollHeight - sc.scrollTop - sc.clientHeight < 600) renderThumbBatch(THUMB_BATCH);
  }

  // -------------------------------------------------------------------- zoom
  function clampZoom(zoom) {
    return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, Math.round(zoom * 100) / 100));
  }

  function updateZoomUI() {
    const manual = state.manual;
    const actual = manual && Math.abs(state.zoom - 1) < 0.005;
    document.body.classList.toggle('manual-zoom', manual);
    document.body.classList.toggle('fit-mode', !manual);
    if (els.zoomLabel) els.zoomLabel.textContent = manual ? `${Math.round(state.zoom * 100)}%` : '适应屏幕';
    if (els.fitBtn) {
      els.fitBtn.classList.toggle('is-active', !manual);
      els.fitBtn.setAttribute('aria-pressed', manual ? 'false' : 'true');
    }
    if (els.actualBtn) {
      els.actualBtn.classList.toggle('is-active', actual);
      els.actualBtn.setAttribute('aria-pressed', actual ? 'true' : 'false');
    }
  }

  function estimateFitScale() {
    const narrow = isNarrow();
    const maxW = Math.max(120, window.innerWidth - (narrow ? 20 : 32));
    const maxH = Math.max(160, window.innerHeight - getBarH() - (narrow ? 34 : 48));
    let target = null;
    let best = Infinity;
    const mid = window.innerHeight / 2;
    const nodes = els.pages.children;
    if (nodes.length) {
      // Find the first page that could be visible, then only scan the viewport.
      let lo = 0;
      let hi = nodes.length - 1;
      let start = 0;
      while (lo <= hi) {
        const m = (lo + hi) >> 1;
        const r = nodes[m].getBoundingClientRect();
        if (r.bottom >= getBarH()) {
          start = m;
          hi = m - 1;
        } else {
          lo = m + 1;
        }
      }
      for (let i = start; i < nodes.length; i += 1) {
        const fig = nodes[i];
        const rect = fig.getBoundingClientRect();
        if (rect.top > window.innerHeight) break;
        if (rect.bottom < getBarH()) continue;
        const dist = Math.abs((rect.top + rect.bottom) / 2 - mid);
        if (dist < best) {
          best = dist;
          target = fig.querySelector('img');
        }
      }
    }
    if (!target || !target.naturalWidth) {
      for (const img of els.pages.querySelectorAll('img')) {
        if (img.naturalWidth) {
          target = img;
          break;
        }
      }
    }
    if (!target || !target.naturalWidth) return 1;
    return Math.min(1, maxW / target.naturalWidth, maxH / target.naturalHeight);
  }

  function setManualZoom(zoom) {
    state.manual = true;
    state.zoom = clampZoom(zoom);
    setBarHidden(false);
    updateZoomUI();
    applyZoomAll();
    scheduleProgress();
    pump();
  }

  function zoomBy(factor) {
    const base = state.manual ? state.zoom : estimateFitScale();
    const next = clampZoom(base * factor);
    if (state.manual && Math.abs(next - state.zoom) < 0.001) return;
    setManualZoom(next);
  }

  function fitMode() {
    state.manual = false;
    state.zoom = 1;
    setBarHidden(false);
    updateZoomUI();
    applyZoomAll();
    scheduleProgress();
    pump();
  }

  function actualSize() {
    setManualZoom(1);
  }

  // -------------------------------------------------------------------- boot
  function bindEvents() {
    if (els.zoomOut) els.zoomOut.addEventListener('click', () => zoomBy(0.8));
    if (els.zoomIn) els.zoomIn.addEventListener('click', () => zoomBy(1.25));
    if (els.fitBtn) els.fitBtn.addEventListener('click', fitMode);
    if (els.actualBtn) els.actualBtn.addEventListener('click', actualSize);

    if (els.thumbsBtn) els.thumbsBtn.addEventListener('click', toggleThumbs);
    if (els.thumbsClose) els.thumbsClose.addEventListener('click', closeThumbs);
    if (els.thumbsScroll) els.thumbsScroll.addEventListener('scroll', onThumbsScroll, { passive: true });
    if (els.thumbsGrid) {
      els.thumbsGrid.addEventListener('click', (e) => {
        const tile = e.target && e.target.closest ? e.target.closest('.thumb-tile') : null;
        if (!tile) return;
        const idx = Number(tile.dataset.index || 0);
        closeThumbs();
        goToPage(idx + 1);
      });
    }
    if (els.pageInput) {
      els.pageInput.addEventListener('focus', () => {
        els.pageInput.select();
      });
      els.pageInput.addEventListener('input', () => {
        const cleaned = String(els.pageInput.value || '').replace(/[^\d]/g, '');
        if (cleaned !== els.pageInput.value) els.pageInput.value = cleaned;
      });
      els.pageInput.addEventListener('keydown', (e) => {
        if (e.isComposing || e.keyCode === 229) return;
        if (e.key === 'Enter') {
          e.preventDefault();
          commitPageInput(false);
          els.pageInput.select();
        } else if (e.key === 'Escape') {
          e.preventDefault();
          els.pageInput.value = String(state.currentPage || 1);
          els.pageInput.blur();
        }
      });
      els.pageInput.addEventListener('blur', () => {
        if (state.pageCommitting) return;
        const raw = String(els.pageInput.value || '').replace(/[^\d]/g, '');
        if (!raw || parseInt(raw, 10) === state.currentPage) {
          els.pageInput.value = String(state.currentPage || 1);
        } else {
          commitPageInput(false);
        }
      });
    }

    const stopJumpOnUser = () => cancelJumpAlign();
    window.addEventListener('wheel', stopJumpOnUser, { passive: true });
    window.addEventListener('touchmove', stopJumpOnUser, { passive: true });
    window.addEventListener('keydown', (e) => {
      if (['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' '].includes(e.key)) cancelJumpAlign();
    });
    window.addEventListener('scroll', () => {
      handleScrollDirection();
      scheduleProgress();
      pump();
    }, { passive: true });

    window.addEventListener('resize', () => {
      setBarHeight();
      scheduleProgress();
      pump();
      fillThumbsViewport();
    }, { passive: true });

    window.addEventListener('load', () => {
      setBarHeight();
      scheduleProgress();
      pump();
    });

    if (typeof ResizeObserver === 'function' && els.bar) {
      try {
        const ro = new ResizeObserver(() => {
          setBarHeight();
          scheduleProgress();
        });
        ro.observe(els.bar);
      } catch (_err) { /* ignore */ }
    }

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && state.thumbsOpen) {
        e.preventDefault();
        closeThumbs();
        return;
      }
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const tag = e.target && e.target.tagName ? e.target.tagName.toLowerCase() : '';
      if (tag === 'input' || tag === 'textarea' || tag === 'select') return;
      if (e.key === '+' || e.key === '=') {
        e.preventDefault();
        zoomBy(1.25);
      } else if (e.key === '-' || e.key === '_') {
        e.preventDefault();
        zoomBy(0.8);
      } else if (e.key === '0') {
        e.preventDefault();
        fitMode();
      } else if (e.key === '1') {
        e.preventDefault();
        actualSize();
      }
    });

    // Ctrl + 滚轮 / 触控板捏合：像 Chrome PDF 查看器一样缩放图片，而不是缩放整个界面。
    window.addEventListener('wheel', (e) => {
      if (!e.ctrlKey) return;
      if (e.target && e.target.closest && e.target.closest('.thumbs-panel')) return;
      e.preventDefault();
      if (e.deltaY < 0) zoomBy(1.25);
      else if (e.deltaY > 0) zoomBy(0.8);
    }, { passive: false });
  }

  async function boot() {
    if (els.pageInput) {
      els.pageInput.disabled = true;
      els.pageInput.value = '1';
    }
    if (els.thumbsBtn) els.thumbsBtn.disabled = true;
    if (typeof IntersectionObserver === 'function') {
      state.pageObserver = new IntersectionObserver((entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          const fig = entry.target;
          state.pageObserver.unobserve(fig);
          loadPageImage(fig);
        }
      }, { rootMargin: '1200px 0px 1200px 0px' });
    }
    bindEvents();
    setBarHeight();
    if (!itemId) {
      showError('阅读地址里缺少本子编号。', '请回到收藏柜，点击本子卡片重新打开。');
      return;
    }
    if (els.boot) els.boot.hidden = false;
    try {
      const res = await fetch(`/api/items/${itemId}/pages`, { cache: 'no-store' });
      let data = null;
      try {
        data = await res.json();
      } catch (_err) {
        data = null;
      }
      if (!res.ok) {
        throw new Error((data && data.error) || `载入本子失败（${res.status}）`);
      }
      if (!data || !Array.isArray(data.pages) || !data.pages.length) {
        throw new Error('这部本子里没有可显示的图片');
      }
      state.pages = data.pages;
      state.total = Number(data.count) || data.pages.length;
      state.title = data.title || '本子';
      state.currentPage = 1;
      document.title = `${state.title} · 閉じた恋の瞳阅读`;
      if (els.title) els.title.textContent = state.title;
      if (els.meta) {
        els.meta.textContent = `${fmt(state.total)} 页 · ${data.kind === 'comic_archive' ? '本子包' : '图片文件夹'}`;
      }
      if (els.pageTotal) els.pageTotal.textContent = fmt(state.total);
      if (els.pageInput) {
        els.pageInput.disabled = false;
        els.pageInput.value = '1';
      }
      if (els.thumbsBtn) els.thumbsBtn.disabled = false;
      if (els.boot) els.boot.hidden = true;
      if (els.pages) els.pages.hidden = false;
      updateZoomUI();
      appendBatch(Math.min(state.initialBatch, state.total));
      pump();
      updateProgress();
      setBarHeight();
      setTimeout(() => {
        setBarHeight();
        scheduleProgress();
        pump();
      }, reduceMotion ? 0 : 80);
    } catch (err) {
      const msg = err && err.message ? err.message : '载入失败';
      if (/Failed to fetch|NetworkError|Load failed/i.test(msg)) {
        showError('无法连接本地服务。', '请确认閉じた恋の瞳本地服务仍在运行，然后刷新本页。');
      } else {
        showError(msg, '可以关闭本页回到收藏柜重新尝试。');
      }
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot, { once: true });
  } else {
    boot();
  }
})();
