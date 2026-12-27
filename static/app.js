/* ==========================================================================
   閉じた恋の瞳 · MediaShelf — front-end application
   Vanilla JS single-page app served by the local Flask backend.
   ========================================================================== */
(() => {
  'use strict';

  // ------------------------------------------------------------------ constants
  const CATEGORY_META = {
    all: {
      label: '全部收藏', eyebrow: 'MY COLLECTION', icon: 'i-grid', tintClass: 'tint-all',
      emptyHint: '点击左侧标签，可按标签叠加筛选',
    },
    video: {
      label: '视频', eyebrow: 'VIDEO ARCHIVE', icon: 'i-video', tintClass: 'tint-video',
      emptyHint: '点击卡片即可用系统默认播放器播放',
    },
    comic: {
      label: '本子', eyebrow: 'DOUJIN GALLERY', icon: 'i-book', tintClass: 'tint-comic',
      emptyHint: '点击卡片即可在浏览器阅读本子，连续加载全部图片',
    },
    game: {
      label: '黄油', eyebrow: 'GALGAME CABINET', icon: 'i-gamepad', tintClass: 'tint-game',
      emptyHint: '点击卡片即可打开黄油所在的文件夹',
    },
    novel: {
      label: '小说', eyebrow: 'NOVEL LIBRARY', icon: 'i-novel', tintClass: 'tint-novel',
      emptyHint: '点击列表里的书名，即可在新标签页打开阅读',
    },
  };
  const CAT_LABEL = { video: '视频', comic: '本子', game: '黄油', novel: '小说' };
  const CAT_ICON = { video: 'i-video', comic: 'i-book', game: 'i-gamepad', novel: 'i-novel' };
  const TAG_COLORS = ['#f02d5f', '#ff7a9c', '#f5b04c', '#8fd694', '#5fd6a8', '#79a9ff', '#b98cff', '#ff9f6b', '#e6e6ee', '#98a2b5'];
  const TAG_GROUPS = ['author', 'character', 'act', 'parody', 'group'];
  const TAG_GROUP_LABEL = { author: '作者', character: '角色', act: '行为', parody: '原作', group: '社团' };
  const TAG_GROUP_LEVEL = { author: 1, character: 2, act: 3, parody: 4, group: 5 };
  const TAG_GROUP_PALETTE = {
    author: ['#f5b04c', '#ff9f6b', '#e8c170', '#f2a65a'],
    character: ['#79a9ff', '#b98cff', '#5fd6a8', '#8fd694', '#6fd0e8', '#a5b4fc'],
    act: ['#f02d5f', '#ff7a9c', '#ff6588', '#e6e6ee', '#c9a7ff', '#ff8a65'],
    parody: ['#5fd6a8', '#8fd694', '#6fd0e8', '#a7e3c6'],
    group: ['#b98cff', '#c9a7ff', '#9d9bff', '#a5b4fc'],
  };
  const TAG_NAME_MAX = 120;
  const FALLBACK_PALETTES = {
    video: [['#24406b', '#121b2e'], ['#3a2448', '#1a1324'], ['#1f4542', '#112220'], ['#4a2c22', '#211410']],
    comic: [['#641731', '#240f19'], ['#45203f', '#1c1225'], ['#1f3962', '#111b2e'], ['#3c2757', '#171124']],
    game: [['#3a1d5c', '#7a3d8f'], ['#173f4a', '#1b6f7a'], ['#4a2230', '#8a3352'], ['#1b2f55', '#3e62a8'], ['#4a3515', '#8a652a'], ['#311b4a', '#5a3a8a'], ['#4a1728', '#8a2c4a']],
    novel: [['#2f6b4f', '#1d4634'], ['#3d6b5a', '#22453a'], ['#4f6b3a', '#2c3d21'], ['#35625f', '#1e3a39']],
  };
  const PAGE_SIZE = 120;
  const OPEN_TOAST = {
    video: '已用系统默认播放器打开',
    comic_folder: '已在新标签页打开本子在线阅读',
    comic_archive: '已在新标签页打开本子在线阅读',
    game_folder: '已打开黄油文件夹',
    novel_txt: '已在新标签页打开小说阅读',
  };
  const ADD_HELP = {
    video: '递归扫描该文件夹下的所有视频（MP4 / MKV / AVI / MOV / WMV / WebM 等），自动截取一张画面作为缩略图。',
    comic: '每个直接包含图片的子文件夹视为一部本子；也支持 .cbz / .zip 本子包，自动取第一页作为竖向书封。',
    game: '若文件夹内直接含有 .exe，整体视为一个黄油；否则每个一级子文件夹视为一个黄油。封面由你手动添加。',
    novel: '递归扫描该文件夹及子文件夹里的 .txt 小说（其他格式自动忽略）。不需要封面，以文件列表展示；点击书名在新标签页阅读。',
  };

  // ------------------------------------------------------------------ state
  const state = {
    loaded: false,
    items: [],
    tags: [],
    sources: [],
    counts: { all: 0, video: 0, comic: 0, game: 0, novel: 0 },
    scan: { running: false },
    revision: 0,
    loadedRevision: -1,
    category: 'all',
    activeTags: new Set(),
    selectedIds: new Set(),
    search: '',
    sort: 'added_desc',
    visibleLimit: PAGE_SIZE,
    randomIds: null,
  };

  const ui = {
    modal: { type: null, id: null, className: '', onClose: null },
    modalReturn: null,
    tagModal: null,
    tagPageOpen: false,
    tagGroupExpanded: new Set(),
    tagGroupCollapsed: new Set(),
    tagMultiMode: false,
    tagAnyMode: false,
    selectMode: false,
    topbarHidden: false,
    mainScrollLastY: 0,
    mainScrollAccum: 0,
    composing: false,
    bulkTagModal: null,
    folderTagModal: null,
    tagLibrary: null,
    tagLibraryModal: null,
    detailNewGroup: 'act',
    detailTagPicker: null,
    pendingCoverItemId: null,
    openingIds: new Set(),
    regeneratingCoverId: null,
    scrollLockUntil: 0,
    pollTimer: null,
    pollBusy: false,
    lastPollRefresh: 0,
    lastNotifiedJob: null,
    searchTimer: null,
  };

  const popoverState = { itemId: null, rect: null, newGroup: 'act', query: '' };

  // ------------------------------------------------------------------ dom refs
  const $ = (id) => document.getElementById(id);
  const els = {
    categoryNav: $('categoryNav'),
    randomPageBtn: $('randomPageBtn'),
    tagNav: $('tagNav'),
    tagHint: $('tagHint'),
    tagMultiBtn: $('tagMultiBtn'),
    tagAnyBtn: $('tagAnyBtn'),
    tagSection: $('tagSection'),
    tagPageBtn: $('tagPageBtn'),
    tagPage: $('tagPage'),
    tagPageBody: $('tagPageBody'),
    tagPageSub: $('tagPageSub'),
    tagPageScroll: $('tagPageScroll'),
    tagPageBack: $('tagPageBack'),
    sideScroll: document.querySelector('.side-scroll'),
    jumpTagsBtn: $('jumpTagsBtn'),
    sourceCount: $('sourceCount'),
    sourcesBtn: $('sourcesBtn'),
    manageTagsBtn: $('manageTagsBtn'),
    scanMini: $('scanMini'),
    scanMiniText: $('scanMiniText'),
    main: $('main'),
    eyebrow: $('eyebrow'),
    pageTitle: $('pageTitle'),
    pageSubtitle: $('pageSubtitle'),
    searchInput: $('searchInput'),
    addFolderBtn: $('addFolderBtn'),
    activeFilters: $('activeFilters'),
    resultCount: $('resultCount'),
    sortSelect: $('sortSelect'),
    scanBanner: $('scanBanner'),
    scanTitle: $('scanTitle'),
    scanQueue: $('scanQueue'),
    scanCurrent: $('scanCurrent'),
    scanPct: $('scanPct'),
    scanBar: $('scanBar'),
    grid: $('grid'),
    moreWrap: $('moreWrap'),
    topbar: document.querySelector('.topbar'),
    toolbar: document.querySelector('.toolbar'),
    batchSelectBtn: $('batchSelectBtn'),
    folderTagBtn: $('folderTagBtn'),
    selectBar: $('selectBar'),
    selectSummary: $('selectSummary'),
    selectAllResultsBtn: $('selectAllResultsBtn'),
    selectClearBtn: $('selectClearBtn'),
    batchTagBtn: $('batchTagBtn'),
    selectExitBtn: $('selectExitBtn'),
    emptyState: $('emptyState'),
    loadingState: $('loadingState'),
    modalRoot: $('modalRoot'),
    confirmRoot: $('confirmRoot'),
    popoverRoot: $('popoverRoot'),
    toastRoot: $('toastRoot'),
    coverFileInput: $('coverFileInput'),
  };

  // ------------------------------------------------------------------ helpers
  function icon(name, cls = '') {
    return `<svg class="icon ${cls}" aria-hidden="true"><use href="#${name}"></use></svg>`;
  }

  function esc(value) {
    return String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  function hashString(str) {
    let h = 2166136261;
    for (let i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return h >>> 0;
  }

  function firstChar(title) {
    const chars = Array.from(String(title || '').trim());
    return chars.length ? chars[0].toUpperCase() : '?';
  }

  function normalizeTagName(raw) {
    let s = String(raw || '').trim().replace(/\s+/g, ' ');
    s = s.replace(/^#+/, '').trim();
    return s.slice(0, TAG_NAME_MAX);
  }

  function tagGroupOf(tag) {
    return tag && TAG_GROUP_LABEL[tag.group] ? tag.group : 'act';
  }

  function tagGroupColor(group, index = 0) {
    const pal = TAG_GROUP_PALETTE[group] || TAG_COLORS;
    return pal[((index % pal.length) + pal.length) % pal.length];
  }

  function tagLevelBadge(group, { small = false } = {}) {
    const g = TAG_GROUP_LABEL[group] ? group : 'act';
    return `<span class="tag-level ${small ? 'sm' : ''}" style="--gc:${TAG_GROUP_PALETTE[g][0]}">${TAG_GROUP_LEVEL[g]}</span>`;
  }

  function sortTagsByLevel(tags) {
    return [...tags].sort((a, b) => {
      const ga = TAG_GROUPS.indexOf(tagGroupOf(a));
      const gb = TAG_GROUPS.indexOf(tagGroupOf(b));
      if (ga !== gb) return ga - gb;
      return (b.item_count || 0) - (a.item_count || 0) || b.id - a.id;
    });
  }

  function groupTags(tags) {
    const map = {};
    for (const g of TAG_GROUPS) map[g] = [];
    for (const t of tags) map[tagGroupOf(t)].push(t);
    for (const g of TAG_GROUPS) {
      map[g].sort((a, b) => (b.item_count || 0) - (a.item_count || 0) || b.id - a.id);
    }
    return map;
  }

  function existingTagKeys() {
    return new Set(state.tags.map((t) => `${tagGroupOf(t)}::${t.name.toLowerCase()}`));
  }

  function pickTagSuggestions(tags, limit = 9) {
    const grouped = groupTags(tags);
    const picked = [];
    const taken = new Set();
    for (let round = 0; round < 3 && picked.length < limit; round += 1) {
      for (const g of TAG_GROUPS) {
        const t = grouped[g][round];
        if (t && !taken.has(t.id) && picked.length < limit) {
          picked.push(t);
          taken.add(t.id);
        }
      }
    }
    for (const t of sortTagsByLevel(tags)) {
      if (picked.length >= limit) break;
      if (!taken.has(t.id)) {
        picked.push(t);
        taken.add(t.id);
      }
    }
    return picked;
  }

  function formatBytes(n) {
    const v0 = Number(n) || 0;
    if (v0 <= 0) return '—';
    const units = ['B', 'KB', 'MB', 'GB', 'TB'];
    let i = 0;
    let v = v0;
    while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
    return `${v >= 100 || i === 0 ? Math.round(v) : v.toFixed(1)} ${units[i]}`;
  }

  function formatDuration(sec) {
    if (sec == null || Number.isNaN(Number(sec))) return '';
    const total = Math.max(0, Math.round(Number(sec)));
    const h = Math.floor(total / 3600);
    const m = Math.floor((total % 3600) / 60);
    const s = total % 60;
    return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}` : `${m}:${String(s).padStart(2, '0')}`;
  }

  function formatDate(iso) {
    if (!iso) return '—';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return String(iso);
    const p = (x) => String(x).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
  }

  function formatShortDate(iso) {
    if (!iso) return '';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '';
    const p = (x) => String(x).padStart(2, '0');
    return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
  }

  function isEditable(target) {
    if (!target) return false;
    const tag = target.tagName;
    return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable;
  }

  async function api(path, options = {}) {
    const opts = { ...options };
    if (opts.body && !(opts.body instanceof FormData) && typeof opts.body !== 'string') {
      opts.headers = { 'Content-Type': 'application/json', ...(opts.headers || {}) };
      opts.body = JSON.stringify(opts.body);
    }
    let res;
    try {
      res = await fetch(path, opts);
    } catch (_err) {
      throw new Error('无法连接本地服务，请确认閉じた恋の瞳仍在运行');
    }
    let data = null;
    const ct = res.headers.get('content-type') || '';
    if (ct.includes('application/json')) {
      data = await res.json().catch(() => null);
    }
    if (!res.ok) {
      throw new Error((data && data.error) || `操作失败（${res.status}）`);
    }
    return data;
  }

  // ------------------------------------------------------------------ toasts
  function showToast(message, type = 'info', duration = 3200) {
    while (els.toastRoot.children.length >= 4) els.toastRoot.firstElementChild.remove();
    const iconName = type === 'success' ? 'i-check' : type === 'error' || type === 'warn' ? 'i-alert' : 'i-sparkles';
    const el = document.createElement('div');
    el.className = `toast toast-${type}`;
    el.innerHTML = `<span class="toast-icon">${icon(iconName)}</span><span>${esc(message)}</span>`;
    els.toastRoot.appendChild(el);
    requestAnimationFrame(() => el.classList.add('show'));
    setTimeout(() => {
      el.classList.remove('show');
      setTimeout(() => el.remove(), 280);
    }, duration);
  }

  // ==========================================================================
  // Rendering — sidebar / header / filters / grid
  // ==========================================================================
  function recomputeTagCounts() {
    const counts = new Map();
    for (const item of state.items) {
      for (const tid of item.tag_ids || []) counts.set(tid, (counts.get(tid) || 0) + 1);
    }
    for (const tag of state.tags) tag.item_count = counts.get(tag.id) || 0;
  }

  function renderSidebar() {
    const cats = [
      { key: 'all', label: '全部收藏', icon: 'i-grid', count: state.counts.all, tint: 'tint-all' },
      { key: 'video', label: '视频', icon: 'i-video', count: state.counts.video, tint: 'tint-video' },
      { key: 'comic', label: '本子', icon: 'i-book', count: state.counts.comic, tint: 'tint-comic' },
      { key: 'game', label: '黄油', icon: 'i-gamepad', count: state.counts.game, tint: 'tint-game' },
      { key: 'novel', label: '小说', icon: 'i-novel', count: state.counts.novel, tint: 'tint-novel' },
    ];
    els.categoryNav.innerHTML = cats.map((c) => `
      <button type="button" class="nav-item ${c.tint} ${state.category === c.key ? 'active' : ''}" data-cat="${c.key}" aria-pressed="${state.category === c.key}">
        ${icon(c.icon)}<span class="nav-label">${c.label}</span><span class="nav-count">${c.count || 0}</span>
      </button>`).join('');

    let usedTotal = 0;
    if (!state.tags.length) {
      els.tagNav.innerHTML = `<div class="tag-empty">还没有标签。<br>可在藏品上点击标签按钮新建，或<button type="button" class="text-btn inline-link" data-open-tag-library>从 nhentai 标签库导入</button>。</div>`;
    } else {
      const grouped = groupTags(state.tags);
      const SHOW_LIMIT = 8;
      els.tagNav.innerHTML = TAG_GROUPS.map((g) => {
        const list = grouped[g] || [];
        if (!list.length) return '';
        const total = list.length;
        // Always hide tags with zero works: only tags present on at least one
        // item can appear in the sidebar.
        const used = list.filter((t) => (t.item_count || 0) > 0);
        usedTotal += used.length;
        const collapsed = ui.tagGroupCollapsed.has(g);
        const expanded = ui.tagGroupExpanded.has(g);
        const hasActive = used.some((t) => state.activeTags.has(t.id));
        const visible = (expanded || used.length <= SHOW_LIMIT)
          ? used
          : [...used.slice(0, SHOW_LIMIT), ...used.slice(SHOW_LIMIT).filter((t) => state.activeTags.has(t.id))];
        const items = visible.map((t) => `
          <button type="button" class="tag-item ${state.activeTags.has(t.id) ? 'active' : ''}" data-tag-filter="${t.id}" style="--tc:${t.color}" aria-pressed="${state.activeTags.has(t.id)}" title="${TAG_GROUP_LABEL[g]} · ${esc(t.name)}">
            <span class="tag-dot"></span><span class="tag-name">${esc(t.name)}</span><span class="tag-count">${t.item_count || 0}</span>
          </button>`).join('');
        let moreBtn = '';
        if (used.length > SHOW_LIMIT) {
          if (!expanded) {
            moreBtn = `<button type="button" class="tag-group-more" data-tag-group-more="${g}" title="显示这个分类里全部有作品的${TAG_GROUP_LABEL[g]}标签">显示全部有作品的标签（${used.length}）</button>`;
          } else {
            moreBtn = `<button type="button" class="tag-group-more" data-tag-group-more="${g}" title="收起到前 ${SHOW_LIMIT} 个">收起，只显示前 ${SHOW_LIMIT} 个</button>`;
          }
        }
        const headHtml = `<button type="button" class="tag-group-head" data-tag-group-toggle="${g}" aria-expanded="${collapsed ? 'false' : 'true'}" title="${collapsed ? '展开' : '折叠'}「${TAG_GROUP_LABEL[g]}」标签（有作品 ${used.length} / 共 ${total}）">
          ${tagLevelBadge(g)}<span class="tag-group-name">${TAG_GROUP_LABEL[g]}</span><span class="tag-group-count" title="有作品的标签 ${used.length} 个（该分类共 ${total} 个）">${used.length}</span><span class="tag-group-caret" aria-hidden="true">${icon('i-chevron-down')}</span>
        </button>`;
        const body = used.length
          ? `<div class="tag-group-list">${items}</div>${moreBtn}`
          : `<div class="tag-group-empty">暂无有作品的标签</div>`;
        return `<div class="tag-group ${collapsed ? 'collapsed' : ''} ${hasActive ? 'has-active' : ''}" data-group="${g}">
          ${headHtml}
          <div class="tag-group-body">${body}</div>
        </div>`;
      }).join('');
    }
    els.tagHint.hidden = !state.tags.length;
    els.tagHint.textContent = state.tags.length
      ? (usedTotal
          ? (ui.tagMultiMode
              ? `多选（交集）：点标签叠加筛选，显示同时包含所选标签的作品 · 共 ${usedTotal} 个有作品的标签`
              : ui.tagAnyMode
                ? `复选（并集）：点标签叠加筛选，显示包含任一标签的作品 · 共 ${usedTotal} 个有作品的标签`
                : `共 ${usedTotal} 个有作品的标签 · 点击标签查看该标签下的内容`)
          : '暂无有作品的标签 · 可在「管理」中查看或导入标签')
      : '作者 / 角色 / 行为等五类标签 · 点「多选」取交集或「复选」取并集';
    if (els.tagMultiBtn) {
      els.tagMultiBtn.classList.toggle('active', ui.tagMultiMode);
      els.tagMultiBtn.setAttribute('aria-pressed', ui.tagMultiMode ? 'true' : 'false');
      els.tagMultiBtn.textContent = ui.tagMultiMode ? '多选中' : '多选';
      els.tagMultiBtn.title = ui.tagMultiMode
        ? '正在多选（交集）：点击标签可叠加筛选，显示同时包含全部所选标签的作品；再点一次退出'
        : '多选（交集）：开启后点击标签可叠加筛选，显示同时包含多个标签的作品';
    }
    if (els.tagAnyBtn) {
      els.tagAnyBtn.classList.toggle('active', ui.tagAnyMode);
      els.tagAnyBtn.setAttribute('aria-pressed', ui.tagAnyMode ? 'true' : 'false');
      els.tagAnyBtn.textContent = ui.tagAnyMode ? '复选中' : '复选';
      els.tagAnyBtn.title = ui.tagAnyMode
        ? '正在复选（并集）：点击标签可叠加筛选，显示包含所选任意一个标签的作品；再点一次退出'
        : '复选（并集）：开启后点击标签可叠加筛选，显示包含其中任意一个标签的作品';
    }
    els.sourceCount.textContent = String(state.sources.length);
    if (els.sourcesBtn) {
      els.sourcesBtn.title = `管理来源文件夹（${state.sources.length} 个来源）`;
      els.sourcesBtn.setAttribute('aria-label', `管理来源文件夹（${state.sources.length} 个来源）`);
    }
  }

  function renderHeader() {
    const meta = CATEGORY_META[state.category];
    els.eyebrow.textContent = meta.eyebrow;
    els.pageTitle.textContent = meta.label;
    const c = state.counts;
    let sub;
    if (state.category === 'all') {
      sub = c.all
        ? `共 ${c.all} 件藏品 · 视频 ${c.video} · 本子 ${c.comic} · 黄油 ${c.game} · 小说 ${c.novel || 0}`
        : '视频、本子、黄油、小说，一个柜子全部收好';
    } else if (state.category === 'video') {
      sub = c.video ? `共 ${c.video} 部视频，点击卡片即可用系统默认播放器播放` : '添加视频文件夹，自动截取画面生成缩略图';
    } else if (state.category === 'comic') {
      sub = c.comic ? `共 ${c.comic} 部本子，点击竖向书封即可在浏览器中连续阅读` : '支持图片文件夹与 CBZ / ZIP 本子包，自动取第一页作为竖向书封';
    } else if (state.category === 'novel') {
      sub = c.novel ? `共 ${c.novel} 本小说，点击书名即可在新标签页阅读` : '添加小说文件夹，只识别 .txt，以列表展示，不需要封面';
    } else {
      sub = c.game ? `共 ${c.game} 个黄油，点击卡片即可打开黄油文件夹` : '把黄油目录收进来，再为它配上喜欢的封面';
    }
    els.pageSubtitle.textContent = sub;
  }

  function renderFilters() {
    const chips = [];
    if (Array.isArray(state.randomIds)) {
      chips.push(`<button type="button" class="chip random-chip" data-random-exit title="当前为随机一页；再点左上角图标换一批，点这里退出随机并恢复正常排序">${icon('i-sparkles')}<span>随机一页</span>${icon('i-x')}</button>`);
    }
    for (const tid of state.activeTags) {
      const tag = state.tags.find((t) => t.id === tid);
      if (!tag) continue;
      const g = tagGroupOf(tag);
      chips.push(`<button type="button" class="chip tag-chip" data-remove-tag="${tid}" style="--tc:${tag.color}" title="${TAG_GROUP_LABEL[g]} · ${esc(tag.name)}（点击移除筛选）"><span class="chip-level" style="--gc:${TAG_GROUP_PALETTE[g][0]}" title="${TAG_GROUP_LABEL[g]}">${TAG_GROUP_LEVEL[g]}</span><span>${esc(tag.name)}</span>${icon('i-x')}</button>`);
    }
    const q = state.search.trim();
    if (q) {
      chips.push(`<button type="button" class="chip search-chip" data-clear-search title="清除搜索">${icon('i-search')}<span>${esc(q)}</span>${icon('i-x')}</button>`);
    }
    if (!chips.length) {
      els.activeFilters.innerHTML = `<span class="filter-hint">${icon('i-tag')}${state.tags.length ? (ui.tagMultiMode ? '多选（交集）：点击左侧标签叠加筛选，显示同时包含所选标签的作品' : ui.tagAnyMode ? '复选（并集）：点击左侧标签叠加筛选，显示包含任一标签的作品' : '点击左侧标签筛选内容；点标签栏「多选」取交集、「复选」取并集') : '给藏品加上标签，按 作者 / 角色 / 行为 等分类'}</span>`;
      return;
    }
    if (state.activeTags.size > 0) {
      chips.push(`<button type="button" class="chip clear-chip" data-clear-filters>${icon('i-x')}清除筛选</button>`);
    }
    els.activeFilters.innerHTML = chips.join('');
  }

  function getFilteredItems() {
    const q = state.search.trim().toLowerCase();
    const terms = q ? q.split(/\s+/).filter(Boolean) : [];
    const activeIds = [...state.activeTags];
    const anyTagMode = ui.tagAnyMode;
    const list = state.items.filter((it) => {
      if (state.category !== 'all' && it.category !== state.category) return false;
      if (activeIds.length) {
        const own = it.tag_ids || [];
        const matched = anyTagMode
          ? activeIds.some((id) => own.includes(id))
          : activeIds.every((id) => own.includes(id));
        if (!matched) return false;
      }
      if (terms.length) {
        const hay = [it.title, it.base_title || '', CAT_LABEL[it.category] || '', ...(it.tags || []).map((t) => t.name), it.path || ''].join(' ').toLowerCase();
        if (!terms.every((term) => hay.includes(term))) return false;
      }
      return true;
    });
    const sorters = {
      added_desc: (a, b) => String(b.added_at || '').localeCompare(String(a.added_at || '')) || b.id - a.id,
      title_asc: (a, b) => String(a.title || '').localeCompare(String(b.title || ''), 'zh-Hans-CN', { numeric: true, sensitivity: 'base' }),
      size_desc: (a, b) => (Number(b.size_bytes) || 0) - (Number(a.size_bytes) || 0),
      duration_desc: (a, b) => (b.duration_sec ?? -1) - (a.duration_sec ?? -1),
      pages_desc: (a, b) => (b.page_count ?? -1) - (a.page_count ?? -1),
    };
    list.sort(sorters[state.sort] || sorters.added_desc);
    return list;
  }

  function fallbackHtml(item, { hideTag = false } = {}) {
    const palettes = FALLBACK_PALETTES[item.category] || FALLBACK_PALETTES.video;
    const pal = palettes[hashString(String(item.title || '')) % palettes.length];
    const label = item.category === 'video' ? 'VIDEO' : item.category === 'comic' ? 'DOUJIN' : 'GAME';
    return `<div class="cover-fallback" style="background:linear-gradient(150deg, ${pal[0]}, ${pal[1]})">
      <span class="fallback-letter">${esc(firstChar(item.title))}</span>
      <svg class="icon fallback-icon" aria-hidden="true"><use href="#${CAT_ICON[item.category]}"></use></svg>
      ${hideTag ? '' : `<span class="fallback-tag">${label}</span>`}
    </div>`;
  }

  function coverImageHtml(item, { className = '', fit = false } = {}) {
    if (!item.has_cover) return '';
    const src = `/api/items/${item.id}/cover?v=${item.cover_version}`;
    const blur = fit ? `<span class="cover-blur" style="background-image:url('${src}')" aria-hidden="true"></span>` : '';
    const cls = `${className} ${fit ? 'fit-cover' : ''}`.trim();
    return `${blur}<img class="${cls}" src="${src}" alt="" loading="lazy" decoding="async" onerror="this.remove()">`;
  }

  function isAbove1080p(item) {
    const w = Number(item.width) || 0;
    const h = Number(item.height) || 0;
    if (!w || !h) return false;
    const longSide = Math.max(w, h);
    const shortSide = Math.min(w, h);
    // Strictly greater than 1080p (1920×1080); equal or below is excluded.
    return longSide > 1920 || shortSide > 1080;
  }

  function cardBadgeMeta(item) {
    if (item.category === 'video') {
      return item.duration_sec != null ? `<span class="badge badge-meta">${icon('i-clock')}${formatDuration(item.duration_sec)}</span>` : '';
    }
    if (item.category === 'comic') {
      return item.page_count != null ? `<span class="badge badge-meta">${icon('i-book')}${item.page_count} 页</span>` : `<span class="badge badge-meta">${icon('i-archive')}本子包</span>`;
    }
    return item.has_cover && item.size_bytes > 0 ? `<span class="badge badge-meta">${formatBytes(item.size_bytes)}</span>` : '';
  }

  function cardSubHtml(item) {
    const meta = item.meta || {};
    if (item.category === 'video') {
      const res = item.width && item.height ? ` · ${item.width}×${item.height}` : '';
      return `<span class="sub-text">${formatBytes(item.size_bytes)}${res}</span>`;
    }
    if (item.category === 'comic') {
      let kind = '图片文件夹';
      if (item.kind === 'comic_archive') {
        const ext = String(item.path || '').split('.').pop().toUpperCase();
        kind = `${['CBZ', 'ZIP'].includes(ext) ? ext : '本子'} 压缩包`;
      }
      return `<span class="sub-text">${kind}</span><span class="sep"></span><span class="sub-text">${formatBytes(item.size_bytes)}</span>`;
    }
    const hint = meta.exe_hint ? `含 ${esc(meta.exe_hint)}` : (meta.exe_count ? `含 ${meta.exe_count} 个程序` : '黄油目录');
    return `<span class="sub-text">${formatBytes(item.size_bytes)}</span><span class="sep"></span><span class="sub-text">${hint}</span>`;
  }

  function cardHtml(item, index) {
    const tags = sortTagsByLevel(item.tags || []);
    const totalTags = tags.length;
    let tagsHtml = tags.slice(0, 3).map((t) => `<button type="button" class="tag-pill" data-tag-id="${t.id}" style="--tc:${t.color}" title="${TAG_GROUP_LABEL[tagGroupOf(t)]} · ${esc(t.name)}（按标签筛选）">${esc(t.name)}</button>`).join('');
    if (totalTags > 3) tagsHtml += `<span class="tag-more">+${totalTags - 3}</span>`;
    if (!totalTags) tagsHtml = `<span class="no-tags">${icon('i-tag')}添加标签</span>`;

    const isGame = item.category === 'game';
    const noCoverGame = isGame && !item.has_cover;
    const ctaLabel = item.category === 'video' ? '播放' : item.category === 'comic' ? '在线阅读' : '打开文件夹';
    const ctaIcon = item.category === 'video' ? 'i-play' : item.category === 'comic' ? 'i-book' : 'i-folder-open';
    const ctaHtml = noCoverGame ? '' : `<span class="cover-cta ${isGame ? 'accent' : ''}">${icon(ctaIcon)}${ctaLabel}</span>`;
    const placeholderUpload = noCoverGame
      ? `<button type="button" class="placeholder-upload" data-action="upload-cover" title="为这个黄油添加封面">${icon('i-upload')}添加封面</button>`
      : '';
    const quickUpload = isGame && item.has_cover
      ? `<button type="button" class="icon-btn" data-action="upload-cover" title="更换封面" aria-label="更换封面">${icon('i-camera')}</button>`
      : '';
    const hasTags = totalTags > 0;
    // Uploaded (custom) covers keep the whole picture visible with a blurred
    // copy filling the frame; auto-generated thumbnails still crop to fill.
    const fitCover = !!item.has_custom_cover && !!item.has_cover;
    const selecting = ui.selectMode;
    const selected = selecting && state.selectedIds.has(item.id);
    const hdBadge = item.category === 'video' && isAbove1080p(item)
      ? `<span class="badge badge-hd" title="分辨率高于 1920×1080">HD</span>`
      : '';

    return `<article class="card ${noCoverGame ? 'no-cover-game' : ''} ${selecting ? 'selecting' : ''} ${selected ? 'selected' : ''}" data-id="${item.id}" tabindex="0" role="button" aria-label="${esc(item.title)}，${CAT_LABEL[item.category]}，${selecting ? '点击选择' : '点击打开'}"${selecting ? ` aria-pressed="${selected}"` : ''}>
      ${selecting ? `<span class="select-check ${selected ? 'on' : ''}" aria-hidden="true">${selected ? icon('i-check') : ''}</span>` : ''}
      <div class="card-cover ${item.category === 'comic' ? 'comic-cover' : item.category === 'game' ? 'game-cover' : ''}">
        ${fallbackHtml(item, { hideTag: noCoverGame })}
        ${coverImageHtml(item, { fit: fitCover })}
        <div class="cover-scrim"></div>
        <span class="badge badge-cat badge-pos tint-${item.category}">${icon(CAT_ICON[item.category])}${CAT_LABEL[item.category]}</span>
        ${hdBadge}
        ${cardBadgeMeta(item)}
        <div class="cover-actions">
          ${quickUpload}
          <button type="button" class="icon-btn ${hasTags ? 'is-on' : ''}" data-action="quick-tag" title="${hasTags ? '编辑标签' : '添加标签'}" aria-label="编辑标签">${icon('i-tag')}</button>
          <button type="button" class="icon-btn" data-action="detail" title="查看详情" aria-label="查看详情">${icon('i-info')}</button>
        </div>
        ${ctaHtml}
        ${placeholderUpload}
      </div>
      <div class="card-body">
        <h3 class="card-title" title="${esc(item.title)}">${esc(item.title)}</h3>
        <div class="card-sub">${cardSubHtml(item)}</div>
        <div class="card-tags">${tagsHtml}</div>
      </div>
    </article>`;
  }

  function novelRowHtml(item, index) {
    const tags = sortTagsByLevel(item.tags || []);
    const totalTags = tags.length;
    const MAX_TAGS = 10;
    let tagsHtml = tags.slice(0, MAX_TAGS).map((t) => `<button type="button" class="tag-pill" data-tag-id="${t.id}" style="--tc:${t.color}" title="${TAG_GROUP_LABEL[tagGroupOf(t)]} · ${esc(t.name)}（按标签筛选）">${esc(t.name)}</button>`).join('');
    if (totalTags > MAX_TAGS) tagsHtml += `<span class="tag-more">+${totalTags - MAX_TAGS}</span>`;
    if (!totalTags) tagsHtml = `<span class="no-tags">${icon('i-tag')}还没有标签，点右侧标签按钮添加</span>`;
    const selecting = ui.selectMode;
    const selected = selecting && state.selectedIds.has(item.id);
    return `<article class="card novel-row ${selecting ? 'selecting' : ''} ${selected ? 'selected' : ''}" data-id="${item.id}" tabindex="0" role="button" aria-label="${esc(item.title)}，小说，${selecting ? '点击选择' : '点击阅读'}"${selecting ? ` aria-pressed="${selected}"` : ''}>
      ${selecting ? `<span class="select-check ${selected ? 'on' : ''}" aria-hidden="true">${selected ? icon('i-check') : ''}</span>` : ''}
      <span class="novel-glyph" aria-hidden="true">${icon('i-novel')}</span>
      <div class="novel-main">
        <h3 class="novel-title" title="${esc(item.title)}">${esc(item.title)}</h3>
        <div class="novel-tags">${tagsHtml}</div>
      </div>
      <div class="novel-side">
        <span class="novel-format">TXT</span>
        <span class="novel-size">${formatBytes(item.size_bytes)}</span>
      </div>
      <div class="novel-actions">
        <button type="button" class="icon-btn ${totalTags ? 'is-on' : ''}" data-action="quick-tag" title="${totalTags ? '编辑标签' : '添加标签'}" aria-label="编辑标签">${icon('i-tag')}</button>
        <button type="button" class="icon-btn" data-action="detail" title="查看详情" aria-label="查看详情">${icon('i-info')}</button>
      </div>
      <span class="novel-cta" aria-hidden="true">阅读 ${icon('i-arrow-right')}</span>
    </article>`;
  }

  function emptyLibraryHtml() {
    return `<div class="empty-inner">
      <svg class="empty-art" viewBox="0 0 320 200" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
        <defs>
          <linearGradient id="eg1" x1="0" y1="0" x2="1" y2="1"><stop stop-color="#ff6b96"/><stop offset="1" stop-color="#e11d54"/></linearGradient>
          <linearGradient id="eg2" x1="0" y1="0" x2="1" y2="1"><stop stop-color="#f9c977"/><stop offset="1" stop-color="#d79a3d"/></linearGradient>
          <linearGradient id="eg3" x1="0" y1="0" x2="1" y2="1"><stop stop-color="#9d9bff"/><stop offset="1" stop-color="#5f5fe0"/></linearGradient>
        </defs>
        <ellipse cx="160" cy="184" rx="112" ry="9" fill="rgba(0,0,0,.38)"/>
        <rect x="44" y="36" width="232" height="138" rx="18" fill="#18181f" stroke="rgba(255,255,255,.12)" stroke-width="1.5"/>
        <rect x="58" y="50" width="204" height="10" rx="5" fill="rgba(255,255,255,.07)"/>
        <g transform="rotate(-6 97 112)">
          <rect x="58" y="72" width="78" height="82" rx="12" fill="url(#eg1)"/>
          <circle cx="97" cy="111" r="17" fill="rgba(20,23,31,.52)"/>
          <path d="M91.5 103.2v15.6l13-7.8-13-7.8Z" fill="#fff"/>
          <rect x="68" y="138" width="34" height="5" rx="2.5" fill="rgba(20,23,31,.4)"/>
        </g>
        <g>
          <rect x="121" y="56" width="84" height="104" rx="12" fill="url(#eg2)"/>
          <path d="M121 78h84" stroke="rgba(20,23,31,.22)" stroke-width="2"/>
          <rect x="133" y="88" width="16" height="42" rx="4" fill="rgba(20,23,31,.42)"/>
          <rect x="155" y="88" width="16" height="42" rx="4" fill="rgba(20,23,31,.23)"/>
          <circle cx="184" cy="73" r="4" fill="rgba(20,23,31,.42)"/>
          <rect x="143" y="137" width="40" height="8" rx="4" fill="rgba(20,23,31,.34)"/>
        </g>
        <g transform="rotate(7 228 112)">
          <rect x="186" y="72" width="80" height="82" rx="12" fill="url(#eg3)"/>
          <path d="M204 103h14M211 96v14" stroke="#10201e" stroke-width="4" stroke-linecap="round"/>
          <circle cx="241" cy="103" r="4" fill="#10201e"/>
          <circle cx="252" cy="111" r="4" fill="#10201e"/>
          <rect x="197" y="138" width="34" height="5" rx="2.5" fill="rgba(10,30,28,.35)"/>
        </g>
        <rect x="58" y="159" width="204" height="4" rx="2" fill="rgba(255,255,255,.14)"/>
        <path d="M278 30l3.5 9 9 3.5-9 3.5-3.5 9-3.5-9-9-3.5 9-3.5 3.5-9Z" fill="#f5b04c"/>
        <path d="M38 58l2.5 6.5 6.5 2.5-6.5 2.5L38 76l-2.5-6.5L29 67l6.5-2.5L38 58Z" fill="#ff6b96"/>
        <circle cx="294" cy="134" r="4" fill="rgba(121,169,255,.82)"/>
        <circle cx="26" cy="126" r="3" fill="rgba(255,255,255,.35)"/>
      </svg>
      <h2 class="empty-title">把散落的珍藏，收进一个柜子</h2>
      <p class="empty-text">添加视频、本子、黄油或小说文件夹，閉じた恋の瞳会自动整理缩略图与列表；再用标签按你的方式重新分类，想找什么，一点就到。</p>
      <div class="empty-actions">
        <button type="button" class="btn btn-primary" data-empty-add="video">${icon('i-video')}添加视频文件夹</button>
        <button type="button" class="btn btn-ghost" data-empty-add="comic">${icon('i-book')}添加本子文件夹</button>
        <button type="button" class="btn btn-ghost" data-empty-add="game">${icon('i-gamepad')}添加黄油文件夹</button>
        <button type="button" class="btn btn-ghost" data-empty-add="novel">${icon('i-novel')}添加小说文件夹</button>
      </div>
      <p class="empty-foot">支持 MP4 / MKV / AVI 等视频 · 图片文件夹与 CBZ / ZIP 本子 · 任意黄油目录 · TXT 小说</p>
    </div>`;
  }

  function emptyFilterHtml() {
    const q = state.search.trim();
    let text;
    if (q && state.activeTags.size === 0) {
      text = `没有找到包含“${esc(q)}”的藏品。换个关键词，或者清空搜索再看看。`;
    } else if (state.activeTags.size > 1) {
      text = ui.tagAnyMode
        ? '包含所选任意一个标签的藏品在当前条件下暂时没有。减少一个标签，或者清空筛选再看看。'
        : '同时包含所选标签的藏品暂时没有。减少一个标签，或者清空筛选再看看。';
    } else {
      text = '当前筛选条件下没有藏品。清除筛选条件，回到完整的收藏柜。';
    }
    return `<div class="empty-inner">
      <div class="empty-icon">${icon('i-search')}</div>
      <h2 class="empty-title">没有符合条件的藏品</h2>
      <p class="empty-text">${text}</p>
      <div class="empty-actions">
        <button type="button" class="btn btn-primary" data-clear-filters>${icon('i-refresh')}清空筛选条件</button>
      </div>
    </div>`;
  }

  function getDisplayItems(pool) {
    const source = pool || getFilteredItems();
    if (!Array.isArray(state.randomIds) || !state.randomIds.length) return source;
    const byId = new Map(source.map((it) => [it.id, it]));
    return state.randomIds.map((id) => byId.get(id)).filter(Boolean);
  }

  function renderGrid() {
    if (!state.loaded) return;
    const total = state.items.length;
    const pool = getFilteredItems();
    let list = getDisplayItems(pool);
    let randomMode = Array.isArray(state.randomIds);
    if (randomMode && !list.length) {
      state.randomIds = null;
      randomMode = false;
      list = pool;
    }
    const hasFilter = state.activeTags.size > 0 || !!state.search.trim();
    if (total === 0) {
      els.resultCount.textContent = '';
    } else if (randomMode) {
      els.resultCount.textContent = `随机一页 · ${list.length} / ${pool.length} 件`;
    } else {
      els.resultCount.textContent = hasFilter ? `显示 ${list.length} / ${total} 件` : `共 ${list.length} 件`;
    }
    els.moreWrap.hidden = true;
    els.moreWrap.innerHTML = '';
    els.loadingState.hidden = true;
    els.grid.dataset.category = state.category;
    els.grid.classList.toggle('select-mode', ui.selectMode);
    els.grid.classList.toggle('novel-mode', state.category === 'novel');
    updateSelectUI();

    if (total === 0) {
      els.grid.innerHTML = '';
      els.grid.hidden = true;
      els.emptyState.hidden = false;
      els.emptyState.className = 'empty-state';
      els.emptyState.innerHTML = emptyLibraryHtml();
      return;
    }
    if (list.length === 0) {
      els.grid.innerHTML = '';
      els.grid.hidden = true;
      els.emptyState.hidden = false;
      els.emptyState.className = 'empty-state compact';
      els.emptyState.innerHTML = emptyFilterHtml();
      return;
    }
    els.emptyState.hidden = true;
    els.emptyState.innerHTML = '';
    els.grid.hidden = false;
    const shown = randomMode ? list : list.slice(0, state.visibleLimit);
    els.grid.innerHTML = shown.map((item, index) => (
      item.category === 'novel' ? novelRowHtml(item, index) : cardHtml(item, index)
    )).join('');
    if (!randomMode && list.length > shown.length) {
      els.moreWrap.innerHTML = `<button type="button" class="btn btn-ghost" data-more>${icon('i-chevron-down')}显示更多藏品（还有 ${list.length - shown.length} 件）</button>`;
      els.moreWrap.hidden = false;
    }
  }

  function renderAll() {
    if (!state.loaded) return;
    renderSidebar();
    renderHeader();
    renderFilters();
    renderGrid();
    updateScanUI();
  }

  // ==========================================================================
  // Scan state & polling
  // ==========================================================================
  function updateScanUI() {
    const s = state.scan || {};
    const running = !!s.running;
    els.scanBanner.hidden = !running;
    els.scanMini.hidden = !running;
    if (!running) {
      document.title = '閉じた恋の瞳 · 我的收藏柜';
      return;
    }
    const total = Number(s.total) || 0;
    const done = Number(s.done) || 0;
    const pct = total > 0 ? Math.min(100, Math.round((done / total) * 100)) : 0;
    const label = s.label || '正在扫描';
    let title = label;
    if (s.phase === 'queued') title = `${label} · 排队中`;
    else if (s.phase === 'starting') title = `${label} · 准备扫描`;
    else if (s.phase === 'discovering') title = `${label} · 正在查找文件`;
    else if (total > 0) title = `${label} · ${done} / ${total}`;
    els.scanTitle.textContent = title;
    els.scanQueue.textContent = s.queue > 0 ? `队列中还有 ${s.queue} 个任务` : '';
    els.scanCurrent.textContent = s.current || (s.phase === 'discovering' ? '正在查找文件…' : '');
    const known = s.phase === 'scanning' && total > 0;
    els.scanPct.textContent = known ? `${pct}%` : '准备中';
    els.scanBar.classList.toggle('indeterminate', !known);
    els.scanBar.firstElementChild.style.width = known ? `${pct}%` : '';
    els.scanMiniText.textContent = known ? `扫描中 ${done}/${total}` : '正在扫描…';
    document.title = known ? `扫描中 ${pct}% · 閉じた恋の瞳` : '扫描中… · 閉じた恋の瞳';
  }

  function handleScanFinished(result) {
    if (!result || result.skipped) return;
    const jobKey = result.job_id ?? result.finished_at;
    if (jobKey == null || ui.lastNotifiedJob === jobKey) return;
    ui.lastNotifiedJob = jobKey;
    if (!result.ok) {
      showToast(`扫描失败：${result.error || '未知错误'}`, 'error', 5200);
      return;
    }
    const added = result.added || 0;
    const updated = result.updated || 0;
    const removed = result.removed || 0;
    const errors = result.errors || 0;
    const label = result.category ? `${CAT_LABEL[result.category]}扫描` : '扫描';
    let msg;
    if (added === 0 && updated === 0 && removed === 0) {
      msg = `${label}完成：没有发现新内容`;
    } else {
      const parts = [`新增 ${added} 件`];
      if (updated) parts.push(`更新 ${updated} 件`);
      if (removed) parts.push(`移除 ${removed} 件`);
      msg = `${label}完成：${parts.join('，')}`;
    }
    const autoTags = result.auto_tags_added || 0;
    if (autoTags) msg += `；按文件名自动补了 ${autoTags} 个角色 / 作品标签`;
    if (errors) msg += `（${errors} 个封面未生成）`;
    showToast(msg, errors ? 'warn' : 'success', autoTags ? 4800 : 3800);
  }

  function stopPolling() {
    if (ui.pollTimer) {
      clearInterval(ui.pollTimer);
      ui.pollTimer = null;
    }
  }

  function startPolling() {
    if (ui.pollTimer) return;
    ui.pollTimer = setInterval(pollScan, 700);
    setTimeout(pollScan, 150);
  }

  async function pollScan() {
    if (ui.pollBusy) return;
    ui.pollBusy = true;
    try {
      const data = await api('/api/scan/status');
      const next = data.scan || { running: false };
      const prevRunning = !!(state.scan && state.scan.running);
      const stillRunning = !!next.running;
      const serverRevision = next.revision ?? state.revision;
      state.scan = next;
      state.revision = serverRevision;
      updateScanUI();
      if (stillRunning) {
        const idleUi = !els.modalRoot.firstElementChild && !popoverState.itemId;
        const snapshotChanged = serverRevision !== state.loadedRevision;
        if (idleUi && snapshotChanged && Date.now() - ui.lastPollRefresh > 1300) {
          ui.lastPollRefresh = Date.now();
          await loadLibrary({ silent: true });
        }
      } else {
        stopPolling();
        if (prevRunning) {
          await loadLibrary({ silent: true });
          handleScanFinished(next.last_result);
        }
      }
    } catch (_err) {
      // Transient polling errors are ignored; the next tick tries again.
    } finally {
      ui.pollBusy = false;
    }
  }

  function applyScanAfterAction(nextScan) {
    const prevRunning = !!(state.scan && state.scan.running);
    state.scan = nextScan || state.scan;
    updateScanUI();
    if (state.scan && state.scan.running) startPolling();
    if (prevRunning && state.scan && !state.scan.running) {
      stopPolling();
      handleScanFinished(state.scan.last_result);
    }
  }

  async function loadLibrary({ silent = false } = {}) {
    try {
      const data = await api('/api/library');
      const prevRunning = !!(state.scan && state.scan.running);
      state.items = data.items || [];
      state.tags = data.tags || [];
      state.sources = data.sources || [];
      state.counts = data.counts || { all: 0, video: 0, comic: 0, game: 0, novel: 0 };
      state.revision = data.revision ?? 0;
      state.loadedRevision = state.revision;
      state.scan = data.scan || { running: false };
      state.loaded = true;

      const validTagIds = new Set(state.tags.map((t) => t.id));
      for (const tid of [...state.activeTags]) if (!validTagIds.has(tid)) state.activeTags.delete(tid);
      if (!state.tags.some((t) => t.id) && state.activeTags.size) state.activeTags.clear();
      if (state.selectedIds.size) {
        const validItemIds = new Set(state.items.map((i) => i.id));
        for (const sid of [...state.selectedIds]) if (!validItemIds.has(sid)) state.selectedIds.delete(sid);
      }

      if (ui.modal.type === 'detail') {
        const item = state.items.find((i) => i.id === ui.modal.id);
        if (!item) closeModal(true);
        else if (!isEditable(document.activeElement)) refreshDetailModal();
      } else if (ui.modal.type === 'sources') {
        renderSourcesModalContent();
      }

      if (popoverState.itemId) {
        const item = state.items.find((i) => i.id === popoverState.itemId);
        if (item) renderPopoverContent(item);
        else closePopover();
      }

      renderAll();
      if (state.scan.running) {
        startPolling();
      } else {
        stopPolling();
        if (prevRunning) handleScanFinished(state.scan.last_result);
      }
    } catch (err) {
      if (!silent) {
        els.loadingState.hidden = true;
        showToast(err.message || '加载失败', 'error', 5000);
        if (!state.loaded) renderLoadError(err.message || '读取失败');
      }
    }
  }

  function renderLoadError(message) {
    els.grid.hidden = true;
    els.emptyState.hidden = true;
    els.loadingState.hidden = false;
    els.loadingState.innerHTML = `<div class="empty-icon" style="width:52px;height:52px;border-radius:16px;display:flex;align-items:center;justify-content:center;background:rgba(255,100,80,.1);border:1px solid rgba(255,110,90,.25);color:var(--danger)">${icon('i-alert')}</div>
      <div class="loading-title" style="margin-top:14px">无法读取收藏柜</div>
      <div class="loading-sub" style="margin-top:4px">${esc(message)}</div>
      <button type="button" class="btn btn-ghost btn-sm" data-retry-load style="margin-top:16px">${icon('i-refresh')}重试</button>`;
  }

  // ==========================================================================
  // Modals — generic helpers
  // ==========================================================================
  function openModal(html, { type = 'generic', id = null, className = '', onClose = null } = {}) {
    closePopover();
    ui.modal = { type, id, className, onClose };
    els.modalRoot.innerHTML = `<div class="modal-backdrop" data-modal-backdrop><div class="modal ${className}" role="dialog" aria-modal="true" tabindex="-1">${html}</div></div>`;
    document.body.classList.add('modal-open');
  }

  function setModalContent(html, className = '') {
    const backdrop = els.modalRoot.querySelector('.modal-backdrop');
    if (!backdrop) return;
    const modal = backdrop.querySelector('.modal');
    modal.className = `modal ${className}`.trim();
    modal.innerHTML = html;
  }

  function closeModal(force = false) {
    if (!els.modalRoot.firstElementChild) return;
    const cb = ui.modal.onClose;
    const prevType = ui.modal.type;
    const backTo = ui.modalReturn;
    els.modalRoot.innerHTML = '';
    ui.modal = { type: null, id: null, className: '', onClose: null };
    ui.modalReturn = null;
    if (prevType === 'bulk-tags') ui.bulkTagModal = null;
    if (prevType === 'folder-tags') ui.folderTagModal = null;
    if (prevType === 'tag-library') ui.tagLibraryModal = null;
    if (!els.confirmRoot.firstElementChild) document.body.classList.remove('modal-open');
    if (cb) cb();
    if (prevType === 'detail') popoverState.itemId = null;
    if (prevType === 'tag-library' && backTo === 'tags') {
      if (ui.tagPageOpen) renderTagManagerModal({ focusSearch: true });
      else openTagPage();
    }
  }

  function modalHeader(title, desc, { close = true } = {}) {
    return `<div class="modal-head">
      <div><h2>${esc(title)}</h2>${desc ? `<p class="modal-desc">${desc}</p>` : ''}</div>
      ${close ? `<button type="button" class="modal-close" data-action="close-modal" title="关闭" aria-label="关闭">${icon('i-x')}</button>` : ''}
    </div>`;
  }

  function askConfirm({ title, message, confirmText = '确认', cancelText = '取消', danger = true }) {
    return new Promise((resolve) => {
      let settled = false;
      const finish = (value) => {
        if (settled) return;
        settled = true;
        els.confirmRoot.innerHTML = '';
        els.confirmRoot._cancel = null;
        if (!els.modalRoot.firstElementChild) document.body.classList.remove('modal-open');
        resolve(value);
      };
      els.confirmRoot._cancel = () => finish(false);
      els.confirmRoot.innerHTML = `<div class="modal-backdrop confirm-backdrop" data-confirm-backdrop>
        <div class="modal modal-sm confirm-modal" role="alertdialog" aria-modal="true">
          <div class="confirm-icon">${icon(danger ? 'i-alert' : 'i-info')}</div>
          <h3>${esc(title)}</h3>
          <p>${message}</p>
          <div class="confirm-actions">
            <button type="button" class="btn btn-ghost btn-sm" data-confirm-cancel>${esc(cancelText)}</button>
            <button type="button" class="btn ${danger ? 'btn-danger' : 'btn-primary'} btn-sm" data-confirm-ok>${esc(confirmText)}</button>
          </div>
        </div>
      </div>`;
      els.confirmRoot.querySelector('[data-confirm-cancel]').addEventListener('click', () => finish(false));
      els.confirmRoot.querySelector('[data-confirm-ok]').addEventListener('click', () => finish(true));
      els.confirmRoot.querySelector('[data-confirm-backdrop]').addEventListener('click', (e) => {
        if (e.target === e.currentTarget) finish(false);
      });
      setTimeout(() => els.confirmRoot.querySelector('[data-confirm-ok]')?.focus(), 30);
    });
  }

  // ==========================================================================
  // Modal — add folder
  // ==========================================================================
  function addModalHtml(selectedCat) {
    const cats = [
      { key: 'video', desc: '自动截取画面做缩略图' },
      { key: 'comic', desc: '图片文件夹 / CBZ / ZIP 本子包' },
      { key: 'game', desc: '自己配封面的黄油目录' },
      { key: 'novel', desc: '只识别 TXT，列表展示' },
    ];
    return `${modalHeader('添加文件夹', '选择一个分类，把硬盘里的收藏收进柜子。')}
      <div class="modal-body">
        <div class="cat-grid" role="radiogroup" aria-label="收藏分类">
          ${cats.map((c) => `
            <button type="button" class="cat-option tint-${c.key} ${c.key === selectedCat ? 'active' : ''}" data-cat-option="${c.key}" data-action="pick-cat" role="radio" aria-checked="${c.key === selectedCat}">
              <span class="cat-check">${icon('i-check')}</span>
              <span class="cat-icon">${icon(CAT_ICON[c.key])}</span>
              <span class="cat-name">${CAT_LABEL[c.key]}</span>
              <span class="cat-desc">${c.desc}</span>
            </button>`).join('')}
        </div>
        <label class="field-label" for="sourcePathInput">文件夹路径</label>
        <div class="path-row">
          <div class="input-wrap">
            ${icon('i-folder')}
            <input id="sourcePathInput" class="text-input" type="text" placeholder="例如 D:\\Videos\\电影" autocomplete="off" spellcheck="false">
          </div>
          <button type="button" class="btn btn-ghost" data-action="browse-folder">${icon('i-folder-open')}浏览…</button>
        </div>
        <div class="helper-tip">${icon('i-sparkles')}<span id="addHelperText">${esc(ADD_HELP[selectedCat])}</span></div>
        <div class="form-error" id="modalError" role="alert">${icon('i-alert')}<span id="modalErrorText"></span></div>
        <div class="modal-foot">
          <button type="button" class="btn btn-ghost" data-action="close-modal">取消</button>
          <button type="button" class="btn btn-primary" id="addSourceSubmit" data-action="submit-source">${icon('i-plus')}<span>添加并扫描</span></button>
        </div>
      </div>`;
  }

  function openAddModal(category) {
    let cat = category;
    if (!cat || !CAT_LABEL[cat]) cat = state.category !== 'all' ? state.category : 'video';
    openModal(addModalHtml(cat), { type: 'add', className: 'modal-add' });
    setTimeout(() => els.modalRoot.querySelector('#sourcePathInput')?.focus(), 80);
  }

  function setFormError(message) {
    const box = els.modalRoot.querySelector('#modalError');
    const text = els.modalRoot.querySelector('#modalErrorText');
    if (!box || !text) return;
    text.textContent = message || '';
    box.classList.toggle('show', !!message);
  }

  function selectAddCategory(cat) {
    if (!CAT_LABEL[cat]) return;
    els.modalRoot.querySelectorAll('.cat-option').forEach((btn) => {
      const on = btn.dataset.catOption === cat;
      btn.classList.toggle('active', on);
      btn.setAttribute('aria-checked', on ? 'true' : 'false');
    });
    const helper = els.modalRoot.querySelector('#addHelperText');
    if (helper) helper.textContent = ADD_HELP[cat];
    setFormError('');
  }

  async function browseFolder() {
    const btn = els.modalRoot.querySelector('[data-action="browse-folder"]');
    const input = els.modalRoot.querySelector('#sourcePathInput');
    if (!btn) return;
    const original = btn.innerHTML;
    btn.disabled = true;
    btn.innerHTML = `<span class="spinner spinner-sm"></span><span>选择中…</span>`;
    let picked = '';
    let failed = '';
    try {
      if (window.pywebview && window.pywebview.api && typeof window.pywebview.api.pick_folder === 'function') {
        picked = await window.pywebview.api.pick_folder();
      } else {
        const res = await api('/api/pick-folder', { method: 'POST' });
        picked = res.path || '';
      }
    } catch (err) {
      failed = err.message || '无法打开系统文件夹选择框，请直接粘贴路径';
    }
    if (btn.isConnected) {
      btn.disabled = false;
      btn.innerHTML = original;
    }
    if (failed) {
      setFormError(failed);
      return;
    }
    if (picked && input) {
      input.value = picked;
      setFormError('');
      input.focus();
      input.setSelectionRange(input.value.length, input.value.length);
    }
  }

  async function submitAddSource() {
    const input = els.modalRoot.querySelector('#sourcePathInput');
    const catBtn = els.modalRoot.querySelector('.cat-option.active');
    const category = catBtn ? catBtn.dataset.catOption : 'video';
    const path = (input?.value || '').trim();
    if (!path) {
      setFormError('请填写文件夹路径，或点击“浏览…”选择');
      input?.focus();
      return;
    }
    const submitBtn = els.modalRoot.querySelector('#addSourceSubmit');
    if (!submitBtn || submitBtn.disabled) return;
    const original = submitBtn.innerHTML;
    submitBtn.disabled = true;
    submitBtn.classList.add('is-busy');
    submitBtn.innerHTML = `<span class="spinner spinner-sm"></span><span>正在添加…</span>`;
    setFormError('');
    try {
      const res = await api('/api/sources', { method: 'POST', body: { path, category } });
      closeModal(true);
      state.scan = res.scan || state.scan;
      updateScanUI();
      startPolling();
      await loadLibrary({ silent: true });
      showToast(`已添加${CAT_LABEL[category]}文件夹，开始扫描…`, 'info', 2600);
    } catch (err) {
      if (submitBtn.isConnected) {
        submitBtn.disabled = false;
        submitBtn.classList.remove('is-busy');
        submitBtn.innerHTML = original;
      }
      setFormError(err.message || '添加失败，请检查路径');
      input?.focus();
    }
  }

  // ==========================================================================
  // Modal — detail
  // ==========================================================================
  function detailMetaCells(item) {
    const meta = item.meta || {};
    const cells = [];
    if (item.category === 'video') {
      const ext = String(item.path || '').split('.').pop().toUpperCase();
      cells.push(['时长', item.duration_sec != null ? formatDuration(item.duration_sec) : '未知']);
      cells.push(['大小', formatBytes(item.size_bytes)]);
      cells.push(['画面', item.width && item.height ? `${item.width} × ${item.height}` : (ext || '视频')]);
      cells.push(['添加时间', formatDate(item.added_at)]);
    } else if (item.category === 'comic') {
      const isArchive = item.kind === 'comic_archive';
      const ext = String(item.path || '').split('.').pop().toUpperCase();
      cells.push(['形态', isArchive ? `${['CBZ', 'ZIP'].includes(ext) ? ext : '本子'} 压缩包` : '图片文件夹']);
      cells.push(['页数', item.page_count != null ? `${item.page_count} 页` : '未知']);
      cells.push(['大小', formatBytes(item.size_bytes)]);
      cells.push(['添加时间', formatDate(item.added_at)]);
    } else if (item.category === 'novel') {
      const src = state.sources.find((x) => x.id === item.source_id);
      cells.push(['格式', 'TXT 文本文件']);
      cells.push(['大小', formatBytes(item.size_bytes)]);
      cells.push(['来源', src ? src.name : '—']);
      cells.push(['添加时间', formatDate(item.added_at)]);
    } else {
      let exe = '未检测到 .exe';
      if (meta.exe_hint) exe = meta.exe_hint;
      else if (meta.exe_count) exe = `${meta.exe_count} 个可执行文件`;
      cells.push(['大小', formatBytes(item.size_bytes)]);
      cells.push(['启动程序', exe]);
      cells.push(['文件数量', meta.files != null ? `${meta.files} 个` : '—']);
      cells.push(['添加时间', formatDate(item.added_at)]);
    }
    return cells.map(([k, v]) => `<div class="meta-cell"><div class="k">${esc(k)}</div><div class="v">${esc(v)}</div></div>`).join('');
  }

  function novelDetailHtml(item) {
    const selected = sortTagsByLevel(item.tags || []);
    const tagsHtml = selected.length
      ? selected.map((t) => {
          const g = tagGroupOf(t);
          return `<span class="detail-tag" style="--tc:${t.color}"><em class="detail-tag-group" style="--gc:${TAG_GROUP_PALETTE[g][0]}" title="${TAG_GROUP_LABEL[g]}">${TAG_GROUP_LABEL[g]}</em><span>${esc(t.name)}</span><button type="button" data-action="detail-tag-remove" data-tag-id="${t.id}" title="移除标签" aria-label="移除标签 ${esc(t.name)}">${icon('i-x')}</button></span>`;
        }).join('')
      : '<span class="detail-tag-empty">还没有标签，在下面添加一个吧</span>';
    const suggestions = pickTagSuggestions(state.tags.filter((t) => !(item.tag_ids || []).includes(t.id)), 9);
    const suggestHtml = suggestions.length
      ? `<div class="suggest-tags"><span class="suggest-label">快速添加</span>${suggestions.map((t) => `<button type="button" class="suggest-tag" style="--tc:${t.color}" data-action="detail-tag-add" data-tag-id="${t.id}" title="${TAG_GROUP_LABEL[tagGroupOf(t)]} · ${esc(t.name)}"><i class="suggest-group">${TAG_GROUP_LABEL[tagGroupOf(t)]}</i>${icon('i-plus')}${esc(t.name)}</button>`).join('')}</div>`
      : '';
    const detailGroup = TAG_GROUP_LABEL[ui.detailNewGroup] ? ui.detailNewGroup : 'act';
    return `<div class="detail-head">
        <div class="detail-head-left">${icon('i-novel')}<span class="detail-head-title">小说详情</span></div>
        <button type="button" class="modal-close" data-action="close-modal" title="关闭" aria-label="关闭">${icon('i-x')}</button>
      </div>
      <div class="detail-grid novel-detail-grid">
        <div class="detail-info">
          <div class="novel-detail-hero">
            <span class="novel-detail-glyph">${icon('i-novel')}</span>
            <div class="novel-detail-hero-text">
              <div class="detail-title-row">
                <h2 class="detail-title">${esc(item.title)}</h2>
                <button type="button" class="icon-btn" data-action="detail-title-edit" title="修改标题" aria-label="修改标题">${icon('i-edit')}</button>
              </div>
              ${item.custom_title ? `<p class="detail-base-title">原名称：${esc(item.base_title)}</p>` : ''}
              <p class="novel-detail-sub">TXT 小说 · 列表展示，不需要封面</p>
            </div>
          </div>
          <div class="meta-list">${detailMetaCells(item)}</div>
          <div class="detail-section-title">${icon('i-tag')}标签</div>
          <div class="detail-tags">${tagsHtml}</div>
          <div class="detail-tag-editor" id="detailTagEditor">
            <div class="detail-tag-add">
              <select id="detailTagGroup" class="tag-group-select" aria-label="新建标签的分类">
                ${TAG_GROUPS.map((g) => `<option value="${g}" ${detailGroup === g ? 'selected' : ''}>${TAG_GROUP_LABEL[g]}</option>`).join('')}
              </select>
              <div class="dtp-search">
                <input id="detailTagInput" class="text-input" type="text" maxlength="120" placeholder="检索 ${state.tags.length.toLocaleString()} 个 nhentai 标签（名称或分类），可多选…" value="${esc(detailTagState().query)}" autocomplete="off" spellcheck="false" aria-label="检索并选择标签" role="combobox" aria-expanded="false" aria-autocomplete="list" aria-controls="detailTagResults">
              </div>
            </div>
            <div class="dtp-results" id="detailTagResults" role="listbox" hidden></div>
            <div class="detail-tag-staged" id="detailTagStaged" hidden></div>
            <div class="detail-tag-actions">
              <span class="dtp-hint" id="detailTagHint">输入名称或分类检索 nhentai 标签，点选可多选，再点右侧按钮一次添加</span>
              <button type="button" class="btn btn-primary btn-sm" id="detailTagAddBtn" data-action="detail-tag-input-add" disabled>${icon('i-tag')}添加</button>
            </div>
          </div>
          ${suggestHtml}
          <div class="detail-actions">
            <button type="button" class="btn btn-primary" data-action="open-item" data-id="${item.id}">${icon('i-novel')}开始阅读</button>
            <button type="button" class="btn btn-ghost" data-action="reveal-item" data-id="${item.id}">${icon('i-external')}在文件夹中显示</button>
          </div>
        </div>
      </div>
      <div class="novel-detail-path"><span>${icon('i-folder')}位置</span><code>${esc(item.path)}</code><button type="button" class="icon-btn" data-action="copy-path" title="复制文件路径" aria-label="复制文件路径">${icon('i-copy')}</button></div>`;
  }

  function detailHtml(item) {
    if (item.category === 'novel') return novelDetailHtml(item);
    const isGame = item.category === 'game';
    const meta = item.meta || {};
    const selected = sortTagsByLevel(item.tags || []);
    const tagsHtml = selected.length
      ? selected.map((rawTag) => {
          const t = rawTag;
          const g = tagGroupOf(t);
          return `<span class="detail-tag" style="--tc:${t.color}"><em class="detail-tag-group" style="--gc:${TAG_GROUP_PALETTE[g][0]}" title="${TAG_GROUP_LABEL[g]}">${TAG_GROUP_LABEL[g]}</em><span>${esc(t.name)}</span><button type="button" data-action="detail-tag-remove" data-tag-id="${t.id}" title="移除标签" aria-label="移除标签 ${esc(t.name)}">${icon('i-x')}</button></span>`;
        }).join('')
      : '<span class="detail-tag-empty">还没有标签，在下面添加一个吧</span>';
    const suggestions = pickTagSuggestions(state.tags.filter((t) => !(item.tag_ids || []).includes(t.id)), 9);
    const suggestHtml = suggestions.length
      ? `<div class="suggest-tags"><span class="suggest-label">快速添加</span>${suggestions.map((t) => `<button type="button" class="suggest-tag" style="--tc:${t.color}" data-action="detail-tag-add" data-tag-id="${t.id}" title="${TAG_GROUP_LABEL[tagGroupOf(t)]} · ${esc(t.name)}"><i class="suggest-group">${TAG_GROUP_LABEL[tagGroupOf(t)]}</i>${icon('i-plus')}${esc(t.name)}</button>`).join('')}</div>`
      : '';
    const detailGroup = TAG_GROUP_LABEL[ui.detailNewGroup] ? ui.detailNewGroup : 'act';
    const primaryLabel = item.category === 'video' ? '播放视频' : item.category === 'comic' ? '在线阅读' : '打开黄油文件夹';
    const primaryIcon = item.category === 'video' ? 'i-play' : item.category === 'comic' ? 'i-book' : 'i-folder-open';
    const revealBtn = isGame ? '' : `<button type="button" class="btn btn-ghost" data-action="reveal-item" data-id="${item.id}">${icon('i-external')}在文件夹中显示</button>`;
    const coverLabel = item.has_cover ? '更换封面' : '添加封面';
    const canRegenerateCover = item.category === 'video' && !item.has_custom_cover;
    const regenerateBusy = ui.regeneratingCoverId === item.id;
    const regenerateBtn = canRegenerateCover
      ? `<button type="button" class="btn btn-ghost btn-sm" data-action="detail-cover-regenerate" ${regenerateBusy ? 'disabled' : ''} title="从视频其他时间点重新截取一帧，避开黑屏画面">${icon('i-refresh')}${regenerateBusy ? '正在重新生成…' : '重新生成封面'}</button>`
      : '';
    const fitCover = !!item.has_custom_cover && !!item.has_cover;
    const detailCoverSrc = `/api/items/${item.id}/cover?v=${item.cover_version}`;

    return `<div class="detail-head">
        <div class="detail-head-left">${icon('i-layers')}<span class="detail-head-title">藏品详情</span></div>
        <button type="button" class="modal-close" data-action="close-modal" title="关闭" aria-label="关闭">${icon('i-x')}</button>
      </div>
      <div class="detail-grid">
        <div class="detail-visual">
          <div class="detail-cover ${item.category === 'comic' ? 'comic-cover' : item.category === 'game' ? 'game-cover' : ''}">
            ${fallbackHtml(item)}
            ${fitCover ? `<span class="detail-cover-blur" style="background-image:url('${detailCoverSrc}')" aria-hidden="true"></span>` : ''}
            ${item.has_cover ? `<img class="${fitCover ? 'fit-cover' : ''}" src="${detailCoverSrc}" alt="${esc(item.title)} 的封面" onerror="this.remove()">` : ''}
            <span class="badge badge-cat badge-pos tint-${item.category}">${icon(CAT_ICON[item.category])}${CAT_LABEL[item.category]}</span>
            ${item.has_custom_cover ? `<span class="detail-custom-chip">${icon(isGame ? 'i-camera' : 'i-image')}自定义封面</span>` : ''}
          </div>
          <div class="detail-cover-actions">
            <button type="button" class="btn btn-soft btn-sm" data-action="detail-cover-upload">${icon('i-upload')}${coverLabel}</button>
            ${regenerateBtn}
            ${item.has_custom_cover ? `<button type="button" class="btn btn-ghost btn-sm" data-action="detail-cover-reset">${icon('i-refresh')}${isGame ? '移除封面' : '恢复自动封面'}</button>` : ''}
          </div>
          <div class="detail-section-title">${icon('i-folder')}位置</div>
          <div class="detail-path-box">
            <code>${esc(item.folder_path || item.path)}</code>
            <button type="button" class="icon-btn" data-action="copy-path" title="复制文件夹路径" aria-label="复制文件夹路径">${icon('i-copy')}</button>
          </div>
        </div>
        <div class="detail-info">
          <div class="detail-title-row">
            <h2 class="detail-title">${esc(item.title)}</h2>
            <button type="button" class="icon-btn" data-action="detail-title-edit" title="修改标题" aria-label="修改标题">${icon('i-edit')}</button>
          </div>
          ${item.custom_title ? `<p class="detail-base-title">原名称：${esc(item.base_title)}</p>` : ''}
          <div class="meta-list">${detailMetaCells(item)}</div>
          <div class="detail-section-title">${icon('i-tag')}标签</div>
          <div class="detail-tags">${tagsHtml}</div>
          <div class="detail-tag-editor" id="detailTagEditor">
            <div class="detail-tag-add">
              <select id="detailTagGroup" class="tag-group-select" aria-label="新建标签的分类">
                ${TAG_GROUPS.map((g) => `<option value="${g}" ${detailGroup === g ? 'selected' : ''}>${TAG_GROUP_LABEL[g]}</option>`).join('')}
              </select>
              <div class="dtp-search">
                <input id="detailTagInput" class="text-input" type="text" maxlength="120" placeholder="检索 ${state.tags.length.toLocaleString()} 个 nhentai 标签（名称或分类），可多选…" value="${esc(detailTagState().query)}" autocomplete="off" spellcheck="false" aria-label="检索并选择标签" role="combobox" aria-expanded="false" aria-autocomplete="list" aria-controls="detailTagResults">
              </div>
            </div>
            <div class="dtp-results" id="detailTagResults" role="listbox" hidden></div>
            <div class="detail-tag-staged" id="detailTagStaged" hidden></div>
            <div class="detail-tag-actions">
              <span class="dtp-hint" id="detailTagHint">输入名称或分类检索 nhentai 标签，点选可多选，再点右侧按钮一次添加</span>
              <button type="button" class="btn btn-primary btn-sm" id="detailTagAddBtn" data-action="detail-tag-input-add" disabled>${icon('i-tag')}添加</button>
            </div>
          </div>
          ${suggestHtml}
          <div class="detail-actions">
            <button type="button" class="btn btn-primary" data-action="open-item" data-id="${item.id}">${icon(primaryIcon)}${primaryLabel}</button>
            ${revealBtn}
          </div>
        </div>
      </div>`;
  }

  function openDetail(id) {
    const item = state.items.find((i) => i.id === id);
    if (!item) return;
    resetDetailTagPicker();
    openModal(detailHtml(item), { type: 'detail', id, className: 'modal-xl modal-detail' });
    syncDetailTagEditor();
  }

  function refreshDetailModal() {
    if (ui.modal.type !== 'detail') return;
    const item = state.items.find((i) => i.id === ui.modal.id);
    if (!item) {
      closeModal(true);
      return;
    }
    setModalContent(detailHtml(item), 'modal-xl modal-detail');
    syncDetailTagEditor();
  }

  function startTitleEdit() {
    const item = state.items.find((i) => i.id === ui.modal.id);
    const row = els.modalRoot.querySelector('.detail-title-row');
    if (!item || !row) return;
    const value = item.custom_title || item.base_title || item.title || '';
    row.outerHTML = `<div class="title-edit-row" id="titleEditRow">
      <input id="titleEditInput" class="text-input" type="text" maxlength="150" value="${esc(value)}" aria-label="编辑标题">
      <button type="button" class="icon-btn ok" data-action="detail-title-save" title="保存" aria-label="保存">${icon('i-check')}</button>
      <button type="button" class="icon-btn" data-action="detail-title-cancel" title="取消" aria-label="取消">${icon('i-x')}</button>
    </div>`;
    const input = els.modalRoot.querySelector('#titleEditInput');
    if (input) {
      input.focus();
      input.select();
    }
  }

  async function saveTitleEdit() {
    const input = els.modalRoot.querySelector('#titleEditInput');
    if (!input) return;
    const title = input.value.trim();
    try {
      const res = await api(`/api/items/${ui.modal.id}`, { method: 'PATCH', body: { title } });
      applyItemUpdate(res.item);
      showToast('标题已更新', 'success', 2000);
    } catch (err) {
      showToast(err.message || '修改标题失败', 'error');
      input.focus();
    }
  }

  function detailTagState() {
    if (!ui.detailTagPicker) {
      ui.detailTagPicker = { query: '', open: false, staged: new Set(), active: 0 };
    }
    return ui.detailTagPicker;
  }

  function resetDetailTagPicker() {
    ui.detailTagPicker = { query: '', open: false, staged: new Set(), active: 0 };
  }

  function detailTagGroupValue() {
    const sel = els.modalRoot.querySelector('#detailTagGroup');
    if (sel && TAG_GROUP_LABEL[sel.value]) return sel.value;
    return TAG_GROUP_LABEL[ui.detailNewGroup] ? ui.detailNewGroup : 'act';
  }

  function computeDetailTagResults(dp, item) {
    const q = String(dp.query || '').trim().toLowerCase();
    const hasIds = new Set(item.tag_ids || []);
    if (!q) {
      const suggestions = pickTagSuggestions(state.tags.filter((t) => !hasIds.has(t.id)), 8);
      return { results: suggestions, total: suggestions.length, query: '', isSuggest: true, showCreate: false };
    }
    const exact = [];
    const prefix = [];
    const rest = [];
    let total = 0;
    for (const t of state.tags) {
      const low = t._searchName || (t._searchName = t.name.toLowerCase());
      if (!low.includes(q) && !TAG_GROUP_LABEL[tagGroupOf(t)].includes(q)) continue;
      total += 1;
      if (low === q) exact.push(t);
      else if (low.startsWith(q)) prefix.push(t);
      else rest.push(t);
    }
    const byName = (a, b) => a.name.length - b.name.length || a.name.localeCompare(b.name, 'zh-Hans-CN');
    exact.sort(byName);
    prefix.sort(byName);
    rest.sort(byName);
    const results = [...exact, ...prefix, ...rest].slice(0, 12);
    const group = detailTagGroupValue();
    const hasExactInGroup = exact.some((t) => tagGroupOf(t) === group);
    return {
      results,
      total,
      query: q,
      isSuggest: false,
      showCreate: !hasExactInGroup,
      group,
    };
  }

  function renderDetailTagResults() {
    if (ui.modal.type !== 'detail') return;
    const dp = detailTagState();
    const item = state.items.find((i) => i.id === ui.modal.id);
    const box = els.modalRoot.querySelector('#detailTagResults');
    const input = els.modalRoot.querySelector('#detailTagInput');
    if (!box || !item) return;
    if (!dp.open) {
      box.hidden = true;
      box.innerHTML = '';
      if (input) input.setAttribute('aria-expanded', 'false');
      return;
    }
    const data = computeDetailTagResults(dp, item);
    const hasIds = new Set(item.tag_ids || []);
    const rows = data.results.map((t, idx) => {
      const has = hasIds.has(t.id);
      const picked = dp.staged.has(t.id);
      const g = tagGroupOf(t);
      const stateHtml = has
        ? `${icon('i-check')}已在藏品中`
        : picked
          ? `${icon('i-check')}已选`
          : `${icon('i-plus')}选择`;
      return `<button type="button" class="dtp-result ${has ? 'is-has' : ''} ${picked ? 'is-picked' : ''} ${idx === dp.active ? 'active' : ''}" data-action="detail-tag-pick" data-tag-id="${t.id}" style="--tc:${t.color}" role="option" aria-selected="${picked ? 'true' : 'false'}" title="${TAG_GROUP_LABEL[g]} · ${esc(t.name)}">
        <span class="tag-dot"></span>
        <span class="dtp-name">${esc(t.name)}</span>
        <em class="dtp-group" style="--gc:${TAG_GROUP_PALETTE[g][0]}">${TAG_GROUP_LABEL[g]}</em>
        <span class="dtp-state">${stateHtml}</span>
      </button>`;
    }).join('');
    const head = data.isSuggest
      ? `<div class="dtp-results-head">${icon('i-sparkles')}推荐标签 · 也可输入名称或分类检索 nhentai 全部标签</div>`
      : `<div class="dtp-results-head">${icon('i-search')}${data.total ? `找到 ${data.total.toLocaleString()} 个 nhentai 标签${data.total > data.results.length ? `，显示前 ${data.results.length} 个` : ''}` : '没有找到匹配的 nhentai 标签'}</div>`;
    const empty = !data.results.length
      ? `<div class="dtp-empty">${data.isSuggest ? '暂无可用标签，输入关键词或直接新建标签' : '换个关键词试试，或新建这个标签'}</div>`
      : '';
    const createHtml = data.showCreate && data.query
      ? `<button type="button" class="dtp-create" data-action="detail-tag-create-new">${icon('i-plus')}<span>新建「${esc(dp.query.trim())}」</span><small>${TAG_GROUP_LABEL[data.group || detailTagGroupValue()]}</small></button>`
      : '';
    box.innerHTML = `${head}${rows}${empty}${createHtml}`;
    box.hidden = false;
    if (input) input.setAttribute('aria-expanded', 'true');
  }

  function renderDetailTagStaged() {
    if (ui.modal.type !== 'detail') return;
    const dp = detailTagState();
    const item = state.items.find((i) => i.id === ui.modal.id);
    const box = els.modalRoot.querySelector('#detailTagStaged');
    const btn = els.modalRoot.querySelector('#detailTagAddBtn');
    if (!box || !item) return;
    const current = new Set(item.tag_ids || []);
    const tags = [...dp.staged]
      .filter((id) => !current.has(id))
      .map((id) => state.tags.find((t) => t.id === id))
      .filter(Boolean);
    if (!tags.length) {
      box.hidden = true;
      box.innerHTML = '';
      if (btn) {
        btn.disabled = true;
        btn.innerHTML = `${icon('i-tag')}添加`;
      }
      return;
    }
    box.hidden = false;
    box.innerHTML = `<div class="dtp-staged-head"><span>${icon('i-layers')}待添加 <b id="detailStagedCount">${tags.length}</b> 个标签</span><button type="button" class="text-btn" data-action="detail-tag-clear-staged">清空已选</button></div>
      <div class="dtp-staged-chips">${tags.map((t) => {
        const g = tagGroupOf(t);
        return `<span class="dtp-staged-chip" style="--tc:${t.color}"><span class="tag-dot"></span><em>${TAG_GROUP_LABEL[g]}</em><span class="dtp-chip-name">${esc(t.name)}</span><button type="button" data-action="detail-staged-remove" data-tag-id="${t.id}" title="移出待添加" aria-label="移出待添加 ${esc(t.name)}">${icon('i-x')}</button></span>`;
      }).join('')}</div>`;
    if (btn) {
      btn.disabled = false;
      btn.innerHTML = `${icon('i-tag')}添加 ${tags.length} 个标签`;
    }
  }

  function syncDetailTagEditor() {
    if (ui.modal.type !== 'detail') return;
    renderDetailTagStaged();
    renderDetailTagResults();
  }

  function focusDetailTagInput() {
    const input = els.modalRoot.querySelector('#detailTagInput');
    if (!input) return;
    ui.detailTagFocusGuard = true;
    input.focus({ preventScroll: true });
    try { input.setSelectionRange(input.value.length, input.value.length); } catch (_err) { /* ignore */ }
    setTimeout(() => { ui.detailTagFocusGuard = false; }, 0);
  }

  async function createDetailStagedTag(rawName) {
    const dp = detailTagState();
    const item = state.items.find((i) => i.id === ui.modal.id);
    if (!item) return;
    const name = normalizeTagName(rawName != null ? rawName : dp.query);
    if (!name) {
      showToast('先输入要新建的标签名称', 'info', 1800);
      return;
    }
    const group = detailTagGroupValue();
    const existing = state.tags.find((t) => tagGroupOf(t) === group && t.name.toLowerCase() === name.toLowerCase());
    let tag = existing;
    if (!tag) {
      try {
        const gCount = state.tags.filter((t) => tagGroupOf(t) === group).length;
        const res = await api('/api/tags', { method: 'POST', body: { name, group, color: tagGroupColor(group, gCount) } });
        tag = { ...res.tag, item_count: 0 };
        state.tags.push(tag);
      } catch (err) {
        showToast(err.message || '创建标签失败', 'error', 2600);
        return;
      }
    }
    if ((item.tag_ids || []).includes(tag.id)) {
      showToast(`「${tag.name}」已经在藏品里了`, 'info', 2000);
    } else {
      dp.staged.add(tag.id);
      showToast(existing ? `已在标签库中找到「${tag.name}」，已加入待添加` : `已新建「${tag.name}」并加入待添加`, 'success', 2200);
    }
    dp.query = '';
    dp.active = 0;
    dp.open = false;
    const input = els.modalRoot.querySelector('#detailTagInput');
    if (input) input.value = '';
    renderDetailTagStaged();
    renderDetailTagResults();
    focusDetailTagInput();
  }

  async function commitDetailStagedTags() {
    const dp = detailTagState();
    const item = state.items.find((i) => i.id === ui.modal.id);
    if (!item) return;
    const current = item.tag_ids || [];
    const addIds = [...dp.staged].filter((id) => !current.includes(id) && state.tags.some((t) => t.id === id));
    if (!addIds.length) {
      showToast(dp.staged.size ? '所选标签都已经在这件藏品上了' : '先搜索并选择要添加的标签', 'info', 2000);
      return;
    }
    const names = addIds.map((id) => state.tags.find((t) => t.id === id)?.name).filter(Boolean);
    const prevQuery = dp.query;
    const prevOpen = dp.open;
    dp.staged.clear();
    dp.query = '';
    dp.open = false;
    dp.active = 0;
    const ok = await setItemTagsDirect(item.id, [...current, ...addIds]);
    if (!ok) {
      dp.staged = new Set(addIds);
      dp.query = prevQuery;
      dp.open = prevOpen;
      refreshDetailModal();
      return;
    }
    const preview = names.slice(0, 3).join('、') + (names.length > 3 ? ' 等' : '');
    showToast(`已添加 ${addIds.length} 个标签：${preview}`, 'success', 2800);
  }

  async function handleDetailTagEnter() {
    const dp = detailTagState();
    const item = state.items.find((i) => i.id === ui.modal.id);
    if (!item) return;
    const q = String(dp.query || '').trim();
    if (!q) {
      if (dp.staged.size) await commitDetailStagedTags();
      return;
    }
    const data = computeDetailTagResults(dp, item);
    if (!data.results.length) {
      await createDetailStagedTag(q);
      return;
    }
    const active = data.results[Math.min(dp.active, data.results.length - 1)] || data.results[0];
    if ((item.tag_ids || []).includes(active.id)) {
      showToast(`「${active.name}」已经在藏品里了`, 'info', 1800);
    } else if (!dp.staged.has(active.id)) {
      dp.staged.add(active.id);
    }
    dp.query = '';
    dp.active = 0;
    dp.open = false;
    const input = els.modalRoot.querySelector('#detailTagInput');
    if (input) input.value = '';
    renderDetailTagStaged();
    renderDetailTagResults();
    focusDetailTagInput();
  }

  async function setItemTagsDirect(itemId, tagIds) {
    try {
      const res = await api(`/api/items/${itemId}/tags`, { method: 'PUT', body: { tag_ids: tagIds } });
      applyItemUpdate(res.item);
      return true;
    } catch (err) {
      showToast(err.message || '更新标签失败', 'error');
      return false;
    }
  }

  async function toggleItemTag(itemId, tagId) {
    const item = state.items.find((i) => i.id === itemId);
    if (!item) return false;
    const ids = (item.tag_ids || []).includes(tagId) ? item.tag_ids.filter((x) => x !== tagId) : [...(item.tag_ids || []), tagId];
    return setItemTagsDirect(itemId, ids);
  }

  async function copyCurrentPath() {
    const item = state.items.find((i) => i.id === ui.modal.id);
    if (!item) return;
    const text = (item.category === 'novel' ? item.path : (item.folder_path || item.path)) || '';
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(text);
      } else {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0';
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        ta.remove();
      }
      showToast(item.category === 'novel' ? '文件路径已复制' : '文件夹路径已复制', 'success', 1800);
    } catch (_err) {
      showToast('复制失败，请手动选择路径复制', 'error');
    }
  }

  // ==========================================================================
  // Modal — tag manager
  // ==========================================================================
  function newTagModalState() {
    return {
      newColor: tagGroupColor('act', state.tags.filter((t) => tagGroupOf(t) === 'act').length),
      newGroup: 'act',
      newNameDraft: '',
      filterGroup: 'all',
      query: '',
      visibleLimit: 80,
      usage: 'all',
      editingId: null,
      editingName: '',
      paletteFor: null,
    };
  }

  function swatchButtons(colors, opts = {}) {
    const { active = null, action = '', dataName = '', large = false, tagId = '' } = opts;
    return colors.map((c) => `<button type="button" class="swatch ${large ? 'lg' : ''} ${active === c ? 'active' : ''}" style="--sw:${c}" data-action="${action}" data-color="${c}" ${tagId ? `data-tag-id="${tagId}"` : ''} ${dataName ? `data-${dataName}` : ''} title="${c}" aria-label="颜色 ${c}"></button>`).join('');
  }

  function tagManagerHtml() {
    const tm = ui.tagModal;
    const grouped = groupTags(state.tags);
    const filter = tm.filterGroup || 'all';
    const usage = tm.usage || 'all';
    const q = (tm.query || '').trim().toLowerCase();
    const limit = tm.visibleLimit || 80;
    const tabs = ['all', ...TAG_GROUPS].map((g) => {
      const label = g === 'all' ? '全部' : TAG_GROUP_LABEL[g];
      const count = g === 'all' ? state.tags.length : grouped[g].length;
      return `<button type="button" class="level-tab ${filter === g ? 'active' : ''}" data-action="tag-filter-group" data-group="${g}">${g === 'all' ? label : `${tagLevelBadge(g, { small: true })}${label}`}<span class="level-tab-count">${count.toLocaleString()}</span></button>`;
    }).join('');

    const groupsToShow = filter === 'all' ? TAG_GROUPS : [filter];
    const baseByGroup = {};
    let baseTotal = 0;
    let usedTotal = 0;
    for (const g of groupsToShow) {
      let list = grouped[g];
      if (q) list = list.filter((t) => t.name.toLowerCase().includes(q) || TAG_GROUP_LABEL[g].includes(q));
      baseByGroup[g] = list;
      baseTotal += list.length;
      for (const t of list) if ((t.item_count || 0) > 0) usedTotal += 1;
    }
    const unusedTotal = baseTotal - usedTotal;
    const usageBtn = (key, label, count) => `<button type="button" class="usage-pill ${usage === key ? 'active' : ''}" data-action="tag-usage-filter" data-usage="${key}" aria-pressed="${usage === key}">${label}<span>${count.toLocaleString()}</span></button>`;
    const usageHtml = `<div class="tag-usage-row">
      <span class="tag-usage-label">使用情况</span>
      <div class="tag-usage-pills" role="group" aria-label="按使用情况筛选">${usageBtn('all', '全部', baseTotal)}${usageBtn('used', '有作品', usedTotal)}${usageBtn('unused', '未使用', unusedTotal)}</div>
      <span class="tag-usage-note">未使用的标签删除时无需确认</span>
    </div>`;

    let remaining = limit;
    let matchedTotal = 0;
    let shownTotal = 0;
    const sections = groupsToShow.map((g) => {
      let list = baseByGroup[g];
      if (usage === 'used') list = list.filter((t) => (t.item_count || 0) > 0);
      else if (usage === 'unused') list = list.filter((t) => !(t.item_count || 0));
      const groupTotal = list.length;
      matchedTotal += groupTotal;
      if (!groupTotal) return '';
      const take = list.slice(0, Math.max(0, remaining));
      remaining -= take.length;
      if (!take.length) return '';
      shownTotal += take.length;
      const rows = take.map((t) => {
        const editing = tm.editingId === t.id;
        const paletteOpen = tm.paletteFor === t.id;
        return `<div class="tag-row-wrap">
          <div class="tag-row">
            <button type="button" class="tag-color-btn" style="--tc:${t.color}" data-action="toggle-tag-palette" data-tag-id="${t.id}" title="更换颜色" aria-label="更换颜色"><span class="dot"></span></button>
            ${editing
              ? `<div class="tag-row-edit"><input class="text-input tag-edit-input" data-tag-id="${t.id}" type="text" maxlength="120" value="${esc(tm.editingName)}" aria-label="标签名称"><button type="button" class="icon-btn ok" data-action="save-tag-edit" title="保存" aria-label="保存">${icon('i-check')}</button><button type="button" class="icon-btn" data-action="cancel-tag-edit" title="取消" aria-label="取消">${icon('i-x')}</button></div>`
              : `<span class="tag-row-name">${esc(t.name)}</span>`}
            <select class="tag-group-select" data-action="set-tag-group" data-tag-id="${t.id}" aria-label="标签层级：${esc(t.name)}" title="切换标签层级">
              ${TAG_GROUPS.map((gk) => `<option value="${gk}" ${tagGroupOf(t) === gk ? 'selected' : ''}>${TAG_GROUP_LABEL[gk]}</option>`).join('')}
            </select>
            <span class="tag-row-count">${t.item_count || 0} 件</span>
            ${editing ? '' : `<button type="button" class="icon-btn" data-action="edit-tag" data-tag-id="${t.id}" title="重命名" aria-label="重命名 ${esc(t.name)}">${icon('i-edit')}</button>`}
            <button type="button" class="icon-btn danger" data-action="delete-tag" data-tag-id="${t.id}" title="${(t.item_count || 0) ? '删除标签' : '删除未使用标签（无需确认）'}" aria-label="删除标签 ${esc(t.name)}">${icon('i-trash')}</button>
          </div>
          ${paletteOpen ? `<div class="tag-palette-row"><span class="tag-palette-label">标签颜色</span>${swatchButtons(TAG_COLORS, { active: t.color, action: 'set-tag-color', large: true, tagId: t.id })}</div>` : ''}
        </div>`;
      }).join('');
      const shownNote = groupTotal > take.length ? `（已显示 ${take.length}）` : '';
      return `<div class="tag-manager-group">
        <div class="tag-manager-group-head">${tagLevelBadge(g)}<span class="tm-group-name">${TAG_GROUP_LABEL[g]}</span><span class="tm-group-sub">第 ${TAG_GROUP_LEVEL[g]} 类 · ${groupTotal.toLocaleString()} 个匹配${shownNote}</span></div>
        <div class="tag-section-list">${rows}</div>
      </div>`;
    }).join('');
    const moreHtml = matchedTotal > shownTotal
      ? `<div class="tag-list-more"><span>已显示 ${shownTotal.toLocaleString()} / ${matchedTotal.toLocaleString()} 个标签</span><button type="button" class="btn btn-ghost btn-sm" data-action="tag-manager-more">再显示 ${Math.min(80, matchedTotal - shownTotal).toLocaleString()} 个</button></div>`
      : '';

    const groupBtns = TAG_GROUPS.map((g) => `<button type="button" class="group-pill ${tm.newGroup === g ? 'active' : ''}" style="--gc:${TAG_GROUP_PALETTE[g][0]}" data-action="new-tag-group" data-group="${g}" role="radio" aria-checked="${tm.newGroup === g}">${tagLevelBadge(g, { small: true })}${TAG_GROUP_LABEL[g]}</button>`).join('');
    const placeholders = {
      author: '例如：朝凪 / crimson', character: '例如：初音未来 / 提督', act: '例如：纯爱 / 女仆',
      parody: '例如：东方Project / Fate', group: '例如：Crimson Comics',
    };

    let listHtml;
    if (!state.tags.length) {
      listHtml = `<div class="tags-empty">还没有标签。<br>可在上方新建，或点击右上角「nhentai 标签库」导入全量标签。</div>`;
    } else if (!matchedTotal) {
      let empty = `没有匹配「${esc(tm.query || '')}」的标签。`;
      if (!q) {
        if (usage === 'used') empty = '当前分类下还没有被使用的标签。';
        else if (usage === 'unused') empty = '当前分类下没有未使用的标签。';
        else empty = '没有符合条件的标签。';
      }
      listHtml = `<div class="tags-empty">${empty}</div>`;
    } else {
      listHtml = `<div class="tag-list">${sections}${moreHtml}</div>`;
    }

    return `
        <div class="tag-manager-bar">
          <div class="level-tabs" role="tablist" aria-label="按分类筛选标签">${tabs}</div>
          <button type="button" class="btn btn-soft btn-sm" data-action="open-tag-library">${icon('i-archive')}nhentai 标签库</button>
        </div>
        <label class="lib-search tm-search">${icon('i-search')}<input id="tagManagerSearch" type="search" placeholder="搜索全部 ${state.tags.length.toLocaleString()} 个标签（名称或分类）…" value="${esc(tm.query || '')}" autocomplete="off" spellcheck="false" aria-label="搜索标签"></label>
        ${usageHtml}
        <div class="tag-create-box">
          <div class="tag-create-groups" role="radiogroup" aria-label="新标签分类">${groupBtns}</div>
          <div class="tag-create-row">
            <div class="swatches" aria-label="新标签颜色">${swatchButtons(TAG_COLORS, { active: tm.newColor, action: 'new-tag-color' })}</div>
            <input id="newTagNameInput" class="text-input" type="text" maxlength="120" placeholder="${placeholders[tm.newGroup] || placeholders.act}" value="${esc(tm.newNameDraft)}" autocomplete="off" aria-label="新标签名称">
            <button type="button" class="btn btn-primary btn-sm" data-action="create-tag">${icon('i-plus')}新建</button>
          </div>
        </div>
        ${listHtml}`;
  }

  function tagPageRoot() {
    return ui.tagPageOpen && els.tagPageBody ? els.tagPageBody : els.modalRoot;
  }

  function updateTagPageSub() {
    if (!els.tagPageSub) return;
    const total = state.tags.length;
    const used = state.tags.reduce((n, t) => n + ((t.item_count || 0) > 0 ? 1 : 0), 0);
    els.tagPageSub.textContent = `共 ${total.toLocaleString()} 个标签 · 有作品 ${used.toLocaleString()} · 未使用 ${(total - used).toLocaleString()} · 未使用的标签删除时无需确认`;
  }

  function renderTagManagerModal({ focusNew = false, focusSearch = false } = {}) {
    if (!ui.tagModal || !ui.tagPageOpen || !els.tagPageBody) return;
    els.tagPageBody.innerHTML = tagManagerHtml();
    updateTagPageSub();
    let focusSel = null;
    if (ui.tagModal.editingId != null) focusSel = '.tag-edit-input';
    else if (focusNew) focusSel = '#newTagNameInput';
    else if (focusSearch) focusSel = '#tagManagerSearch';
    if (focusSel) {
      const input = els.tagPageBody.querySelector(focusSel);
      if (input) {
        input.focus();
        input.setSelectionRange(input.value.length, input.value.length);
      }
    }
  }

  function openTagPage({ focusSearch = true } = {}) {
    if (!els.tagPage) return;
    const wasOpen = ui.tagPageOpen;
    if (!ui.tagModal) ui.tagModal = newTagModalState();
    ui.tagPageOpen = true;
    els.tagPage.hidden = false;
    document.body.classList.add('tag-page-open');
    if (els.tagPageScroll && !wasOpen) els.tagPageScroll.scrollTop = 0;
    renderTagManagerModal({ focusSearch: !wasOpen && focusSearch });
    if (!wasOpen && focusSearch) {
      setTimeout(() => {
        if (!ui.tagPageOpen) return;
        const input = els.tagPageBody.querySelector('#tagManagerSearch');
        if (input) input.focus();
      }, 70);
    }
  }

  function closeTagPage() {
    if (!ui.tagPageOpen) return;
    ui.tagPageOpen = false;
    ui.tagModal = null;
    if (els.tagPage) els.tagPage.hidden = true;
    document.body.classList.remove('tag-page-open');
  }

  function openTagManager() {
    openTagPage();
  }

  async function createTagFromManager() {
    const tm = ui.tagModal;
    const input = tagPageRoot().querySelector('#newTagNameInput');
    if (!tm || !input) return;
    tm.newNameDraft = input.value;
    const name = normalizeTagName(input.value);
    if (!name) {
      showToast('先输入标签名称', 'info', 2000);
      input.focus();
      return;
    }
    const group = TAG_GROUP_LABEL[tm.newGroup] ? tm.newGroup : 'act';
    const color = tm.newColor || tagGroupColor(group, 0);
    try {
      const res = await api('/api/tags', { method: 'POST', body: { name, color, group } });
      tm.newNameDraft = '';
      tm.filterGroup = group;
      tm.query = '';
      tm.visibleLimit = 80;
      const gCount = state.tags.filter((t) => tagGroupOf(t) === group).length + 1;
      tm.newColor = tagGroupColor(group, gCount);
      await loadLibrary({ silent: true });
      if (ui.tagPageScroll) ui.tagPageScroll.scrollTop = 0;
      renderTagManagerModal({ focusNew: true });
      showToast(`已在「${TAG_GROUP_LABEL[group]}」创建标签「${res.tag.name}」`, 'success', 2300);
    } catch (err) {
      showToast(err.message || '创建标签失败', 'error');
      input.focus();
    }
  }

  async function saveTagEdit() {
    const tm = ui.tagModal;
    if (!tm || tm.editingId == null) return;
    const input = tagPageRoot().querySelector('.tag-edit-input');
    const name = normalizeTagName(input ? input.value : tm.editingName);
    if (!name) {
      showToast('标签名称不能为空', 'info', 2000);
      input?.focus();
      return;
    }
    try {
      await api(`/api/tags/${tm.editingId}`, { method: 'PATCH', body: { name } });
      tm.editingId = null;
      tm.editingName = '';
      await loadLibrary({ silent: true });
      renderTagManagerModal();
      showToast('标签已重命名', 'success', 2000);
    } catch (err) {
      showToast(err.message || '重命名失败', 'error');
      input?.focus();
    }
  }

  async function deleteTag(tagId) {
    const tag = state.tags.find((t) => t.id === tagId);
    if (!tag) return;
    const used = Number(tag.item_count) || 0;
    if (used > 0) {
      const confirmed = await askConfirm({
        title: `删除标签「${tag.name}」？`,
        message: `有 ${used} 件藏品使用了这个标签。删除后只会解除这些标记，藏品和文件都不会受影响。`,
        confirmText: '删除标签',
        danger: true,
      });
      if (!confirmed) return;
    }
    try {
      await api(`/api/tags/${tagId}`, { method: 'DELETE' });
      state.activeTags.delete(tagId);
      if (ui.tagModal) {
        if (ui.tagModal.editingId === tagId) ui.tagModal.editingId = null;
        if (ui.tagModal.paletteFor === tagId) ui.tagModal.paletteFor = null;
      }
      await loadLibrary({ silent: true });
      if (ui.tagPageOpen) renderTagManagerModal();
      showToast(
        used > 0
          ? `已删除标签「${tag.name}」，藏品不受影响`
          : `已删除未使用的标签「${tag.name}」`,
        'success',
        2600
      );
    } catch (err) {
      showToast(err.message || '删除标签失败', 'error');
    }
  }

  // ==========================================================================
  // Modal — nhentai tag library
  // ==========================================================================
  function tagLibraryKey(group, name) {
    return `${group}::${name}`;
  }

  function tagLibraryModalHtml() {
    const lm = ui.tagLibraryModal;
    if (!lm) return '';
    if (lm.loading) {
      return `${modalHeader('nhentai 标签库', '正在读取内置标签库…')}
        <div class="modal-body"><div class="lib-loading"><span class="spinner"></span><span>正在加载 nhentai 全量标签…</span></div></div>`;
    }
    const data = lm.data;
    if (lm.error || !data || !data.groups) {
      return `${modalHeader('nhentai 标签库', '')}
        <div class="modal-body"><div class="lib-loading error">${icon('i-alert')}<span>${esc(lm.error || '标签库为空')}</span><button type="button" class="btn btn-ghost btn-sm" data-action="lib-retry">${icon('i-refresh')}重试</button></div></div>`;
    }
    const existing = existingTagKeys();
    const active = TAG_GROUP_LABEL[lm.group] ? lm.group : 'author';
    const totals = {};
    let packTotal = 0;
    for (const g of TAG_GROUPS) {
      totals[g] = (data.groups[g] || []).length;
      packTotal += totals[g];
    }
    const tabs = TAG_GROUPS.map((g) => `<button type="button" class="level-tab ${active === g ? 'active' : ''}" data-action="lib-tab" data-group="${g}">${tagLevelBadge(g, { small: true })}${TAG_GROUP_LABEL[g]}<span class="level-tab-count">${totals[g]}</span></button>`).join('');
    const entries = data.groups[active] || [];
    const q = (lm.query || '').trim().toLowerCase();
    const filtered = q ? entries.filter((e) => e.name.toLowerCase().includes(q)) : entries;
    const limit = lm.visibleLimit || 120;
    const shown = filtered.slice(0, limit);
    const list = shown.map((e) => {
      const key = tagLibraryKey(active, e.name);
      const on = lm.selected.has(key);
      const exists = existing.has(tagLibraryKey(active, e.name.toLowerCase()));
      const heat = e.count >= 10000 ? `${Math.round(e.count / 1000)}k` : e.count >= 1000 ? `${(e.count / 1000).toFixed(1)}k` : String(e.count);
      return `<button type="button" class="lib-tag ${on ? 'on' : ''} ${exists ? 'exists' : ''}" style="--gc:${TAG_GROUP_PALETTE[active][0]}" data-action="lib-toggle" data-key="${esc(key)}" data-name="${esc(e.name)}" data-group="${active}" aria-pressed="${on}" title="${esc(e.name)} · 热度 ${e.count}${exists ? ' · 已在标签里' : ''}">
        <span class="lib-check">${exists || on ? icon('i-check') : ''}</span>
        <span class="lib-name">${esc(e.name)}</span>
        ${exists ? '<span class="lib-exists">已有</span>' : ''}
        <span class="lib-heat">${heat}</span>
      </button>`;
    }).join('');
    const moreHtml = filtered.length > shown.length
      ? `<div class="tag-list-more lib-more"><span>已显示 ${shown.length} / ${filtered.length} 个</span><button type="button" class="btn btn-ghost btn-sm" data-action="lib-more">再显示 ${Math.min(120, filtered.length - shown.length)} 个</button></div>`
      : '';
    const count = lm.selected.size;
    return `${modalHeader('nhentai 标签库', `内置 l2studio/nhentai-tags 全量离线快照 ${packTotal.toLocaleString()} 条（作者 ${totals.author.toLocaleString()} / 角色 ${totals.character.toLocaleString()} / 行为 ${totals.act.toLocaleString()} / 原作 ${totals.parody.toLocaleString()} / 社团 ${totals.group.toLocaleString()}），未过滤任何条目；同名同分类已存在的标签会自动跳过。`)}
      <div class="modal-body">
        <div class="level-tabs lib-tabs">${tabs}</div>
        <div class="lib-toolbar">
          <label class="lib-search">${icon('i-search')}<input id="tagLibSearch" type="search" placeholder="在「${TAG_GROUP_LABEL[active]}」里搜索标签…" value="${esc(lm.query)}" autocomplete="off" spellcheck="false" aria-label="搜索标签库"></label>
          <button type="button" class="btn btn-ghost btn-sm" data-action="lib-select-group">${icon('i-check')}全选本组</button>
          <button type="button" class="btn btn-ghost btn-sm" data-action="lib-select-all">${icon('i-check')}全选全部</button>
        </div>
        <div class="lib-grid" id="libGrid">${list || `<div class="lib-empty">${q ? '没有匹配的标签。' : '这个分类暂时没有标签。'}</div>`}</div>
        ${moreHtml}
        <div class="lib-footnote">${icon('i-info')}数据来源：l2studio/nhentai-tags（nhentai.net 2022-08 全量快照，Apache-2.0；中文译名 CC BY-SA 3.0），完整保留全部条目，仅供本地收藏分类。</div>
        <div class="modal-foot">
          <span class="lib-selected-count" id="libSelectedCount">${count ? `已选 ${count} 个标签` : '还未选择标签'}</span>
          <button type="button" class="btn btn-ghost" data-action="close-modal">关闭</button>
          <button type="button" class="btn btn-primary" data-action="lib-import" id="libImportBtn" ${count ? '' : 'disabled'}>${icon('i-upload')}导入所选${count ? `（${count.toLocaleString()}）` : ''}</button>
        </div>
      </div>`;
  }

  function renderTagLibraryModal({ focusSearch = false } = {}) {
    if (!ui.tagLibraryModal || ui.modal.type !== 'tag-library') return;
    setModalContent(tagLibraryModalHtml(), 'modal-wide');
    if (focusSearch) {
      const input = els.modalRoot.querySelector('#tagLibSearch');
      if (input) {
        input.focus();
        input.setSelectionRange(input.value.length, input.value.length);
      }
    }
  }

  function updateLibSelectionUI() {
    const lm = ui.tagLibraryModal;
    if (!lm) return;
    const count = lm.selected.size;
    const foot = els.modalRoot.querySelector('#libSelectedCount');
    if (foot) foot.textContent = count ? `已选 ${count.toLocaleString()} 个标签` : '还未选择标签';
    const btn = els.modalRoot.querySelector('#libImportBtn');
    if (btn) {
      btn.disabled = !count;
      btn.innerHTML = `${icon('i-upload')}导入所选${count ? `（${count.toLocaleString()}）` : ''}`;
    }
    els.modalRoot.querySelectorAll('.lib-tag').forEach((el) => {
      const on = lm.selected.has(el.dataset.key);
      el.classList.toggle('on', on);
      el.setAttribute('aria-pressed', on ? 'true' : 'false');
      if (!el.classList.contains('exists')) {
        const check = el.querySelector('.lib-check');
        if (check) check.innerHTML = on ? icon('i-check') : '';
      }
    });
  }

  async function fetchTagLibrary() {
    const lm = ui.tagLibraryModal;
    if (!lm) return;
    lm.loading = true;
    lm.error = '';
    renderTagLibraryModal();
    try {
      const data = await api('/api/tag-library');
      ui.tagLibrary = data;
      if (ui.tagLibraryModal && ui.modal.type === 'tag-library') {
        ui.tagLibraryModal.data = data;
        ui.tagLibraryModal.loading = false;
        renderTagLibraryModal();
      }
    } catch (err) {
      if (ui.tagLibraryModal && ui.modal.type === 'tag-library') {
        ui.tagLibraryModal.loading = false;
        ui.tagLibraryModal.error = err.message || '标签库加载失败';
        renderTagLibraryModal();
      }
    }
  }

  function openTagLibraryModal({ fromManager = false } = {}) {
    const cached = ui.tagLibrary && ui.tagLibrary.groups ? ui.tagLibrary : null;
    ui.tagLibraryModal = { data: cached, loading: !cached, error: '', selected: new Set(), query: '', group: 'author', visibleLimit: 120 };
    openModal(tagLibraryModalHtml(), { type: 'tag-library', className: 'modal-wide' });
    ui.modalReturn = fromManager ? 'tags' : null;
    if (!cached) fetchTagLibrary();
  }

  function libKeysForGroup(lm, group) {
    const active = TAG_GROUP_LABEL[group] ? group : 'author';
    const q = (lm.query || '').trim().toLowerCase();
    const existing = existingTagKeys();
    return (lm.data.groups[active] || [])
      .filter((e) => !q || e.name.toLowerCase().includes(q))
      .filter((e) => !existing.has(tagLibraryKey(active, e.name.toLowerCase())))
      .map((e) => tagLibraryKey(active, e.name));
  }

  function toggleLibGroupAll() {
    const lm = ui.tagLibraryModal;
    if (!lm || !lm.data) return;
    const keys = libKeysForGroup(lm, lm.group);
    if (!keys.length) {
      showToast('这个列表里没有可导入的新标签', 'info', 2200);
      return;
    }
    const allOn = keys.every((k) => lm.selected.has(k));
    for (const k of keys) {
      if (allOn) lm.selected.delete(k);
      else lm.selected.add(k);
    }
    renderTagLibraryModal();
  }

  function toggleLibSelectAll() {
    const lm = ui.tagLibraryModal;
    if (!lm || !lm.data) return;
    const keys = [];
    for (const g of TAG_GROUPS) keys.push(...libKeysForGroup(lm, g));
    if (!keys.length) {
      showToast('标签库里没有尚未导入的标签', 'info', 2400);
      return;
    }
    const allOn = keys.every((k) => lm.selected.has(k));
    for (const k of keys) {
      if (allOn) lm.selected.delete(k);
      else lm.selected.add(k);
    }
    renderTagLibraryModal();
    showToast(allOn ? '已取消全选' : `已选中全部 ${keys.length.toLocaleString()} 个未导入标签`, 'info', 2600);
  }

  async function importLibraryTags() {
    const lm = ui.tagLibraryModal;
    if (!lm || !lm.data || !lm.selected.size) return;
    const payload = [];
    for (const key of lm.selected) {
      const idx = key.indexOf('::');
      const g = key.slice(0, idx);
      const name = key.slice(idx + 2);
      if (TAG_GROUP_LABEL[g] && name) payload.push({ name, group: g });
    }
    const btn = els.modalRoot.querySelector('#libImportBtn');
    if (btn) {
      btn.disabled = true;
      btn.innerHTML = `<span class="spinner spinner-sm"></span><span>正在导入…</span>`;
    }
    try {
      const res = await api('/api/tags/import', { method: 'POST', body: { tags: payload } });
      lm.selected.clear();
      await loadLibrary({ silent: true });
      if (ui.modal.type === 'tag-library') renderTagLibraryModal();
      const skipped = res.skipped || 0;
      showToast(`已导入 ${(res.created_count || 0).toLocaleString()} 个标签${skipped ? `，跳过 ${skipped.toLocaleString()} 个已存在` : ''}`, 'success', 3600);
    } catch (err) {
      showToast(err.message || '导入标签失败', 'error');
      if (ui.modal.type === 'tag-library') renderTagLibraryModal();
    }
  }

  // ==========================================================================
  // Multi-select + batch add tags
  // ==========================================================================
  function updateSelectUI() {
    if (!els.selectBar) return;
    const n = state.selectedIds.size;
    const resultIds = state.loaded ? getDisplayItems().map((it) => it.id) : [];
    const allSelected = resultIds.length > 0 && resultIds.every((id) => state.selectedIds.has(id));
    els.selectSummary.innerHTML = n
      ? `已选 <strong>${n}</strong> 件藏品，可一次批量添加或移除标签`
      : '点击卡片多选藏品，可跨分类、跨筛选批量加减标签';
    els.batchTagBtn.disabled = n === 0;
    els.batchTagBtn.innerHTML = `${icon('i-tag')}<span>${n ? `为 ${n} 件加/减标签` : '加/减标签'}</span>`;
    els.selectAllResultsBtn.textContent = allSelected ? '取消全选当前结果' : `全选当前结果（${resultIds.length}）`;
    els.selectAllResultsBtn.disabled = resultIds.length === 0;
    if (els.batchSelectBtn) els.batchSelectBtn.classList.toggle('active', ui.selectMode);
  }

  function setSelectMode(on) {
    const next = !!on;
    if (next === ui.selectMode) return;
    // Showing / hiding the sticky select bar inserts / removes ~66px above the
    // grid. Browsers compensate with scroll anchoring, so we lock the scroll
    // tracker briefly to keep the header state and avoid any jump to the top.
    ui.scrollLockUntil = performance.now() + 350;
    ui.selectMode = next;
    if (!next) state.selectedIds.clear();
    els.grid.classList.toggle('select-mode', next);
    els.selectBar.hidden = !next;
    els.batchSelectBtn.classList.toggle('active', next);
    els.batchSelectBtn.setAttribute('aria-pressed', next ? 'true' : 'false');
    els.batchSelectBtn.innerHTML = `${icon(next ? 'i-x' : 'i-check')}<span>${next ? '退出多选' : '批量加/减标签'}</span>`;
    updateSelectUI();
    renderGrid();
    // Keep the current scroll position so browsing a long grid does not jump
    // back to the top when entering multi-select mode.
    const settleScroll = () => {
      ui.mainScrollLastY = els.main.scrollTop || 0;
      ui.mainScrollAccum = 0;
    };
    requestAnimationFrame(settleScroll);
    setTimeout(settleScroll, 120);
  }

  function toggleSelectId(id) {
    if (state.selectedIds.has(id)) state.selectedIds.delete(id);
    else state.selectedIds.add(id);
    const on = state.selectedIds.has(id);
    for (const card of els.grid.querySelectorAll('.card')) {
      if (Number(card.dataset.id) !== id) continue;
      card.classList.toggle('selected', on);
      card.setAttribute('aria-pressed', on ? 'true' : 'false');
      const check = card.querySelector('.select-check');
      if (check) {
        check.classList.toggle('on', on);
        check.innerHTML = on ? icon('i-check') : '';
      }
    }
    updateSelectUI();
  }

  function toggleSelectAllResults() {
    const ids = getDisplayItems().map((it) => it.id);
    if (!ids.length) return;
    const allSelected = ids.every((id) => state.selectedIds.has(id));
    for (const id of ids) {
      if (allSelected) state.selectedIds.delete(id);
      else state.selectedIds.add(id);
    }
    renderGrid();
    updateSelectUI();
  }

  function collectBulkExisting() {
    const counts = new Map();
    let total = 0;
    for (const it of state.items) {
      if (!state.selectedIds.has(it.id)) continue;
      total += 1;
      for (const tid of it.tag_ids || []) counts.set(tid, (counts.get(tid) || 0) + 1);
    }
    const wanted = new Set(counts.keys());
    const found = new Map();
    if (wanted.size) {
      for (const t of state.tags) {
        if (!wanted.has(t.id)) continue;
        found.set(t.id, t);
        if (found.size === wanted.size) break;
      }
    }
    const list = [];
    for (const [tid, count] of counts) {
      const tag = found.get(tid);
      if (tag) list.push({ tag, count });
    }
    list.sort((a, b) => b.count - a.count
      || TAG_GROUPS.indexOf(tagGroupOf(a.tag)) - TAG_GROUPS.indexOf(tagGroupOf(b.tag))
      || (b.tag.item_count || 0) - (a.tag.item_count || 0)
      || a.tag.name.localeCompare(b.tag.name, 'zh-Hans-CN'));
    return { counts, list, total };
  }

  function lookupTagsByIds(ids) {
    const wanted = new Set(ids);
    const out = new Map();
    if (!wanted.size) return out;
    for (const t of state.tags) {
      if (!wanted.has(t.id)) continue;
      out.set(t.id, t);
      if (out.size === wanted.size) break;
    }
    return out;
  }

  function bulkStagedPanelHtml(bm) {
    const tags = sortTagsByLevel([...lookupTagsByIds(bm.selected).values()]);
    const chips = tags.map((t) => {
      const g = tagGroupOf(t);
      return `<button type="button" class="bulk-chip staged" data-action="bulk-unselect" data-tag-id="${t.id}" style="--tc:${t.color}" title="点击移出待添加 / 待移除"><span class="tag-dot"></span><em>${TAG_GROUP_LABEL[g]}</em><span class="bulk-chip-name">${esc(t.name)}</span>${icon('i-x')}</button>`;
    }).join('');
    return `<div class="bulk-panel bulk-staged ${tags.length ? '' : 'is-empty'}" id="bulkStagedPanel">
      <div class="bulk-panel-head">
        <span class="bulk-panel-title">待添加 / 待移除 <b id="bulkStagedCount">${tags.length}</b></span>
        <span class="bulk-panel-hint">点选下方标签后先列在这里</span>
        ${tags.length ? `<button type="button" class="text-btn" data-action="bulk-clear-selected">清空</button>` : ''}
      </div>
      <div class="bulk-chip-list">${chips || '<span class="bulk-panel-empty">还没有待处理的标签：在下面搜索并点选，会先列在这里</span>'}</div>
    </div>`;
  }

  function bulkBoardHtml(bm, existing) {
    const existingChips = existing.list.map(({ tag: t, count }) => {
      const g = tagGroupOf(t);
      const on = bm.selected.has(t.id);
      return `<button type="button" class="bulk-chip existing ${on ? 'on' : ''}" data-action="bulk-toggle" data-tag-id="${t.id}" style="--tc:${t.color}" aria-pressed="${on}" title="${esc(t.name)}（所选藏品已有 ${count}/${existing.total} 件，点击${on ? '移出待处理' : '加入待处理'}）"><span class="tag-dot"></span><em>${TAG_GROUP_LABEL[g]}</em><span class="bulk-chip-name">${esc(t.name)}</span><span class="bulk-chip-count">${count}/${existing.total}</span><span class="bulk-chip-check">${on ? icon('i-check') : ''}</span></button>`;
    }).join('');
    const last = bm.lastResult;
    const lastNote = last
      ? `<span class="bulk-last-note ${last.mode}">${icon(last.mode === 'remove' ? 'i-x' : 'i-check')} 刚刚已为 ${last.itemCount} 件${last.mode === 'remove' ? '移除' : '添加'} ${last.tagCount} 个标签</span>`
      : '<span class="bulk-panel-hint">点标签可加入待处理</span>';
    return `<div class="bulk-board" id="bulkBoard">
      ${bulkStagedPanelHtml(bm)}
      <div class="bulk-panel bulk-existing ${existingChips ? '' : 'is-empty'}" id="bulkExistingPanel">
        <div class="bulk-panel-head">
          <span class="bulk-panel-title">已添加的标签 <small>所选 ${bm.itemCount} 件藏品已有</small> <b id="bulkExistingCount">${existing.list.length}</b></span>
          ${lastNote}
        </div>
        <div class="bulk-chip-list">${existingChips || `<span class="bulk-panel-empty">所选 ${bm.itemCount} 件藏品目前还没有任何标签</span>`}</div>
      </div>
    </div>`;
  }

  function bulkTagModalHtml() {
    const bm = ui.bulkTagModal;
    if (!bm) return '';
    if (!bm.existing) bm.existing = collectBulkExisting();
    const existing = bm.existing;
    const grouped = groupTags(state.tags);
    const tabs = ['all', ...TAG_GROUPS].map((g) => {
      const count = g === 'all' ? state.tags.length : grouped[g].length;
      return `<button type="button" class="level-tab ${bm.group === g ? 'active' : ''}" data-action="bulk-tab" data-group="${g}">${g === 'all' ? '全部' : `${tagLevelBadge(g, { small: true })}${TAG_GROUP_LABEL[g]}`}<span class="level-tab-count">${count}</span></button>`;
    }).join('');
    const q = (bm.query || '').trim().toLowerCase();
    const matched = state.tags.filter((t) => {
      if (bm.group !== 'all' && tagGroupOf(t) !== bm.group) return false;
      if (!q) return true;
      return t.name.toLowerCase().includes(q) || TAG_GROUP_LABEL[tagGroupOf(t)].includes(q);
    });
    // Tags already present on the chosen items are marked and listed first,
    // so they are easy to pick when removing labels in bulk.
    const existingCounts = existing.counts;
    const existingTotal = existing.total;
    let sorted;
    if (bm.group === 'all') {
      const base = sortTagsForPicker(matched);
      if (existingCounts.size) {
        const order = new Map(base.map((t, i) => [t.id, i]));
        sorted = [...matched].sort((a, b) => {
          const ea = existingCounts.get(a.id) || 0;
          const eb = existingCounts.get(b.id) || 0;
          if (!!eb !== !!ea) return eb ? 1 : -1;
          if (ea !== eb) return eb - ea;
          return (order.get(a.id) || 0) - (order.get(b.id) || 0);
        });
      } else {
        sorted = base;
      }
    } else {
      sorted = sortTagsByLevel(matched);
    }
    const limit = bm.limit || 120;
    const shown = sorted.slice(0, limit);
    const tagsHtml = shown.map((t) => {
      const g = tagGroupOf(t);
      const on = bm.selected.has(t.id);
      const have = existingCounts.get(t.id) || 0;
      return `<button type="button" class="pick-tag ${on ? 'on' : ''} ${have ? 'has-tag' : ''}" data-action="bulk-toggle" data-tag-id="${t.id}" data-group="${g}" style="--tc:${t.color}" aria-pressed="${on}" title="${esc(t.name)}${have ? `（所选藏品中有 ${have}/${existingTotal} 件带此标签）` : ''}"><span class="tag-dot"></span><span class="pick-name" title="${esc(t.name)}">${esc(t.name)}</span>${have ? '<span class="pick-have" title="所选藏品已有此标签"></span>' : ''}<span class="pick-level">${TAG_GROUP_LABEL[g]}</span><span class="pick-check">${on ? icon('i-check') : ''}</span></button>`;
    }).join('');
    const moreHtml = sorted.length > shown.length
      ? `<div class="tag-list-more pick-more"><span>已显示 ${shown.length.toLocaleString()} / ${sorted.length.toLocaleString()} 个匹配标签</span><button type="button" class="btn btn-ghost btn-sm" data-action="bulk-more">再显示 ${Math.min(120, sorted.length - shown.length).toLocaleString()} 个</button></div>`
      : '';
    const groupBtns = TAG_GROUPS.map((g) => `<button type="button" class="group-pill ${bm.newGroup === g ? 'active' : ''}" style="--gc:${TAG_GROUP_PALETTE[g][0]}" data-action="bulk-new-group" data-group="${g}" role="radio" aria-checked="${bm.newGroup === g}">${tagLevelBadge(g, { small: true })}${TAG_GROUP_LABEL[g]}</button>`).join('');
    const count = bm.selected.size;
    const emptyText = state.tags.length && q ? '没有匹配的标签，可在下方直接新建。' : '暂无标签，可在下方直接新建。';
    return `${modalHeader('批量添加 / 移除标签', `已选择 <strong>${bm.itemCount}</strong> 件藏品。在下方搜索并点选标签，会先列在搜索框下面的「待添加 / 待移除」；「已添加的标签」是所选藏品目前已有的标签。点底部按钮提交后窗口不会关闭，可继续操作，完成后手动关闭。`)}
      <div class="modal-body">
        ${state.tags.length ? `
          <div class="level-tabs bulk-tabs">${tabs}</div>
          <label class="lib-search bulk-search">${icon('i-search')}<input id="bulkTagSearch" type="search" placeholder="在 ${state.tags.length.toLocaleString()} 个标签里搜索（名称或分类）…" value="${esc(bm.query)}" autocomplete="off" spellcheck="false" aria-label="搜索已有标签"></label>
          ${bulkBoardHtml(bm, existing)}
          <div class="bulk-pick-label"><span>全部标签</span><small>点选加入「待添加 / 待移除」；带玫红圆点的是所选藏品已有的</small></div>
          <div class="pick-grid" id="bulkPickGrid">${tagsHtml || `<div class="pick-empty">${emptyText}</div>`}</div>
          ${moreHtml}
        ` : `<div class="bulk-no-tags">还没有标签。可以在下方新建，或先到「标签管理 → nhentai 标签库」导入标签。</div>`}
        <div class="bulk-new">
          <span class="bulk-new-label">新建并选中</span>
          <div class="tag-create-groups">${groupBtns}</div>
          <div class="bulk-new-row">
            <input id="bulkNewTagName" class="text-input" type="text" maxlength="120" placeholder="输入新${TAG_GROUP_LABEL[bm.newGroup]}标签名称，回车创建…" value="${esc(bm.newName)}" autocomplete="off" aria-label="新建标签名称">
            <button type="button" class="btn btn-ghost btn-sm" data-action="bulk-create">${icon('i-plus')}创建</button>
          </div>
        </div>
        <div class="modal-foot bulk-foot">
          <span class="bulk-selected-count" id="bulkSelectedCount">${count ? `已选 ${count} 个标签` : '还未选择标签'}</span>
          <button type="button" class="btn btn-ghost" data-action="close-modal">关闭</button>
          <button type="button" class="btn btn-danger-ghost" data-action="bulk-remove" id="bulkRemoveBtn" ${count ? '' : 'disabled'}>${icon('i-x')}为 ${bm.itemCount} 件移除标签${count ? `（${count} 标签）` : ''}</button>
          <button type="button" class="btn btn-primary" data-action="bulk-confirm" id="bulkConfirmBtn" ${count ? '' : 'disabled'}>${icon('i-tag')}添加到 ${bm.itemCount} 件${count ? `（${count} 标签）` : ''}</button>
        </div>
      </div>`;
  }

  function renderBulkTagModal({ focusSearch = false, focusNew = false } = {}) {
    if (!ui.bulkTagModal || ui.modal.type !== 'bulk-tags') return;
    setModalContent(bulkTagModalHtml(), 'modal-wide');
    const selector = focusSearch ? '#bulkTagSearch' : focusNew ? '#bulkNewTagName' : null;
    if (selector) {
      const input = els.modalRoot.querySelector(selector);
      if (input) {
        input.focus();
        input.setSelectionRange(input.value.length, input.value.length);
      }
    }
  }

  function updateBulkSelectionUI() {
    const bm = ui.bulkTagModal;
    if (!bm) return;
    const n = bm.selected.size;
    const count = els.modalRoot.querySelector('#bulkSelectedCount');
    if (count) count.textContent = n ? `已选 ${n} 个标签` : '还未选择标签';
    const addBtn = els.modalRoot.querySelector('#bulkConfirmBtn');
    if (addBtn) {
      addBtn.disabled = !n || !!bm.busy;
      addBtn.innerHTML = `${icon('i-tag')}添加到 ${bm.itemCount} 件${n ? `（${n} 标签）` : ''}`;
    }
    const removeBtn = els.modalRoot.querySelector('#bulkRemoveBtn');
    if (removeBtn) {
      removeBtn.disabled = !n || !!bm.busy;
      removeBtn.innerHTML = `${icon('i-x')}为 ${bm.itemCount} 件移除标签${n ? `（${n} 标签）` : ''}`;
    }
  }

  function openBulkTagModal() {
    const ids = [...state.selectedIds];
    if (!ids.length) {
      showToast('请先选择要加减标签的藏品', 'info', 2200);
      return;
    }
    ui.bulkTagModal = { itemCount: ids.length, selected: new Set(), query: '', group: 'all', limit: 120, newGroup: 'act', newName: '', busy: false, existing: null, lastResult: null };
    ui.bulkTagModal.existing = collectBulkExisting();
    openModal(bulkTagModalHtml(), { type: 'bulk-tags', className: 'modal-wide' });
    setTimeout(() => els.modalRoot.querySelector('#bulkTagSearch')?.focus(), 60);
  }

  function toggleBulkTag(tagId) {
    const bm = ui.bulkTagModal;
    if (!bm) return;
    if (bm.selected.has(tagId)) bm.selected.delete(tagId);
    else bm.selected.add(tagId);
    const on = bm.selected.has(tagId);
    const el = els.modalRoot.querySelector(`.pick-tag[data-tag-id="${tagId}"]`);
    if (el) {
      el.classList.toggle('on', on);
      el.setAttribute('aria-pressed', on ? 'true' : 'false');
      const check = el.querySelector('.pick-check');
      if (check) check.innerHTML = on ? icon('i-check') : '';
    }
    const chip = els.modalRoot.querySelector(`#bulkExistingPanel .bulk-chip[data-tag-id="${tagId}"]`);
    if (chip) {
      chip.classList.toggle('on', on);
      chip.setAttribute('aria-pressed', on ? 'true' : 'false');
      const mark = chip.querySelector('.bulk-chip-check');
      if (mark) mark.innerHTML = on ? icon('i-check') : '';
      const info = bm.existing && bm.existing.list.find((x) => x.tag.id === tagId);
      if (info) chip.title = `${info.tag.name}（所选藏品已有 ${info.count}/${bm.existing.total} 件，点击${on ? '移出待处理' : '加入待处理'}）`;
    }
    const stagedPanel = els.modalRoot.querySelector('#bulkStagedPanel');
    if (stagedPanel) stagedPanel.outerHTML = bulkStagedPanelHtml(bm);
    updateBulkSelectionUI();
  }

  async function createTagInBulkModal() {
    const bm = ui.bulkTagModal;
    if (!bm) return;
    const input = els.modalRoot.querySelector('#bulkNewTagName');
    const name = normalizeTagName(input ? input.value : bm.newName);
    if (!name) {
      showToast('先输入标签名称', 'info', 2000);
      input?.focus();
      return;
    }
    bm.newName = '';
    const group = TAG_GROUP_LABEL[bm.newGroup] ? bm.newGroup : 'act';
    const existing = state.tags.find((t) => tagGroupOf(t) === group && t.name.toLowerCase() === name.toLowerCase());
    if (existing) {
      bm.selected.add(existing.id);
      bm.group = group;
      bm.query = '';
      bm.limit = 120;
      renderBulkTagModal({ focusNew: true });
      showToast(`「${TAG_GROUP_LABEL[group]}」里已有「${existing.name}」，已为你选中`, 'info', 2600);
      return;
    }
    const gCount = state.tags.filter((t) => tagGroupOf(t) === group).length;
    try {
      const res = await api('/api/tags', { method: 'POST', body: { name, group, color: tagGroupColor(group, gCount) } });
      state.tags.push({ ...res.tag, item_count: 0 });
      bm.selected.add(res.tag.id);
      bm.group = group;
      bm.query = '';
      bm.limit = 120;
      renderSidebar();
      renderBulkTagModal({ focusNew: true });
      showToast(`已新建「${TAG_GROUP_LABEL[group]}」标签「${res.tag.name}」并选中`, 'success', 2400);
    } catch (err) {
      showToast(err.message || '创建标签失败', 'error');
      input?.focus();
    }
  }

  async function confirmBulkTags(mode = 'add') {
    const bm = ui.bulkTagModal;
    if (!bm || !bm.selected.size || bm.busy) return;
    const removing = mode === 'remove';
    const itemIds = [...state.selectedIds];
    const validTagIds = new Set(state.tags.map((t) => t.id));
    const tagIds = [...bm.selected].filter((id) => validTagIds.has(id));
    if (!itemIds.length) {
      showToast('请先选择藏品', 'info', 2200);
      return;
    }
    if (!tagIds.length) {
      showToast('所选标签已不存在，请重新选择', 'error', 2400);
      return;
    }
    const addBtn = els.modalRoot.querySelector('#bulkConfirmBtn');
    const removeBtn = els.modalRoot.querySelector('#bulkRemoveBtn');
    const activeBtn = removing ? removeBtn : addBtn;
    bm.busy = true;
    if (addBtn) addBtn.disabled = true;
    if (removeBtn) removeBtn.disabled = true;
    if (activeBtn) activeBtn.innerHTML = `<span class="spinner spinner-sm"></span><span>${removing ? '正在移除…' : '正在添加…'}</span>`;
    try {
      const res = await api(removing ? '/api/items/tags/bulk-remove' : '/api/items/tags/bulk', {
        method: 'POST',
        body: { item_ids: itemIds, tag_ids: tagIds },
      });
      const map = new Map((res.items || []).map((it) => [it.id, it]));
      state.items = state.items.map((it) => (map.has(it.id) ? { ...it, ...map.get(it.id) } : it));
      recomputeTagCounts();
      const names = tagIds.map((id) => state.tags.find((t) => t.id === id)?.name).filter(Boolean);
      const affected = (removing ? res.removed : res.added) || 0;
      const tagCount = res.tag_count || tagIds.length;
      const itemCount = res.item_count || bm.itemCount;
      const stillOpen = ui.bulkTagModal === bm && ui.modal.type === 'bulk-tags';
      bm.busy = false;
      if (affected > 0) {
        bm.selected.clear();
        bm.lastResult = { mode: removing ? 'remove' : 'add', affected, tagCount, itemCount };
      } else {
        bm.lastResult = null;
      }
      bm.existing = collectBulkExisting();
      // Keep the batch-tag modal and the item selection open: refresh the
      // page behind it, then re-render the modal with updated 已添加 tags.
      renderAll();
      if (stillOpen) renderBulkTagModal({ focusSearch: true });
      const preview = names.slice(0, 3).join('、') + (names.length > 3 ? ' 等' : '');
      if (affected === 0) {
        showToast(
          removing
            ? `这 ${itemCount} 件藏品本来就没有这些标签`
            : `这 ${itemCount} 件藏品都已经有这些标签了`,
          'info', 3000
        );
      } else if (removing) {
        showToast(`已从 ${itemCount} 件藏品移除 ${tagCount} 个标签：${preview}（窗口保留，可继续操作）`, 'success', 3600);
      } else {
        showToast(`已为 ${itemCount} 件藏品添加 ${tagCount} 个标签：${preview}（窗口保留，可继续操作）`, 'success', 3600);
      }
    } catch (err) {
      bm.busy = false;
      showToast(err.message || (removing ? '批量移除标签失败' : '批量添加标签失败'), 'error', 3200);
      if (ui.bulkTagModal && ui.modal.type === 'bulk-tags') updateBulkSelectionUI();
    }
  }

  // ==========================================================================
  // Modal — tag by folder
  // ==========================================================================
  const folderTreeCache = { itemsKey: null, sourcesKey: null, roots: [], nodeByKey: new Map(), totalNodes: 0 };
  const FOLDER_CAT_ORDER = { video: 0, comic: 1, game: 2, novel: 3 };

  function sortTagsForPicker(tags) {
    const used = [];
    const unused = [];
    for (const t of tags) {
      if ((t.item_count || 0) > 0) used.push(t);
      else unused.push(t);
    }
    used.sort((a, b) => (b.item_count || 0) - (a.item_count || 0)
      || TAG_GROUPS.indexOf(tagGroupOf(a)) - TAG_GROUPS.indexOf(tagGroupOf(b))
      || b.id - a.id);
    return used.concat(sortTagsByLevel(unused));
  }

  function splitFolderSegments(path) {
    return String(path || '').replace(/\//g, '\\').replace(/\\+$/g, '').split('\\').filter(Boolean);
  }

  function baseFolderName(path) {
    const parts = splitFolderSegments(path);
    return parts.length ? parts[parts.length - 1] : String(path || '');
  }

  function normFolderKey(path) {
    return String(path || '').replace(/\//g, '\\').replace(/\\+$/g, '').toLowerCase();
  }

  function buildFolderTree() {
    if (folderTreeCache.itemsKey === state.items && folderTreeCache.sourcesKey === state.sources) {
      return folderTreeCache;
    }
    const roots = [];
    const rootMap = new Map();
    const nodeByKey = new Map();
    const sourceById = new Map(state.sources.map((src) => [src.id, src]));

    function makeNode(key, name, path, depth, source, category, parent) {
      const node = {
        key, name, path, depth, category, parent,
        sourceId: source ? source.id : null,
        childrenMap: new Map(),
        directIds: [],
        children: [],
        allIds: [],
      };
      nodeByKey.set(key, node);
      if (parent) parent.childrenMap.set(key, node);
      return node;
    }

    function ensureChild(parent, segment) {
      const segKey = `${parent.key}\\${segment.toLowerCase()}`;
      let child = parent.childrenMap.get(segKey);
      if (!child) {
        const parentPath = String(parent.path || '').replace(/[\\/]+$/, '');
        child = makeNode(segKey, segment, `${parentPath}\\${segment}`, parent.depth + 1, null, parent.category, parent);
      }
      return child;
    }

    for (const item of state.items) {
      const source = sourceById.get(item.source_id) || null;
      const folderRaw = String(
        item.folder_path || (item.path ? item.path.replace(/[\\/][^\\/]*$/, '') : '') || ''
      ).replace(/[\\/]+$/, '');
      const folderClean = folderRaw.replace(/\//g, '\\').replace(/\\+$/g, '');
      let root;
      if (source) {
        const rootKey = `src:${source.id}`;
        root = rootMap.get(rootKey);
        if (!root) {
          const sourcePath = String(source.path || '').replace(/[\\/]+$/, '');
          root = makeNode(rootKey, source.name || baseFolderName(sourcePath), sourcePath, 0, source, source.category, null);
          rootMap.set(rootKey, root);
          roots.push(root);
        }
      } else {
        const rootKey = `orphan:${normFolderKey(folderClean)}`;
        root = rootMap.get(rootKey);
        if (!root) {
          root = makeNode(rootKey, baseFolderName(folderClean) || '未归属文件夹', folderClean, 0, null, item.category || 'video', null);
          rootMap.set(rootKey, root);
          roots.push(root);
        }
      }
      let node = root;
      const rootClean = String(root.path || '').replace(/[\\/]+$/, '');
      const rootLow = rootClean.toLowerCase();
      const folderLow = folderClean.toLowerCase();
      if (folderClean && folderLow !== rootLow) {
        if (folderLow.startsWith(`${rootLow}\\`)) {
          const segments = folderClean.slice(rootClean.length + 1).split('\\').filter(Boolean);
          for (const seg of segments) node = ensureChild(node, seg);
        } else {
          // Folder lives outside its source root (rare, e.g. via a junction): keep one child node.
          const seg = baseFolderName(folderClean) || folderClean;
          const pseudo = ensureChild(node, seg);
          pseudo.path = folderClean;
          node = pseudo;
        }
      }
      node.directIds.push(item.id);
    }

    for (const root of roots) {
      const finalize = (node) => {
        const ids = [...node.directIds];
        const kids = [...node.childrenMap.values()].sort((a, b) =>
          String(a.name).localeCompare(String(b.name), 'zh-Hans-CN', { numeric: true, sensitivity: 'base' })
        );
        node.children = kids;
        for (const kid of kids) {
          finalize(kid);
          for (const id of kid.allIds) ids.push(id);
        }
        node.allIds = ids;
      };
      finalize(root);
    }
    roots.sort((a, b) => (FOLDER_CAT_ORDER[a.category] ?? 9) - (FOLDER_CAT_ORDER[b.category] ?? 9)
      || String(a.name).localeCompare(String(b.name), 'zh-Hans-CN', { numeric: true, sensitivity: 'base' }));
    folderTreeCache.itemsKey = state.items;
    folderTreeCache.sourcesKey = state.sources;
    folderTreeCache.roots = roots;
    folderTreeCache.nodeByKey = nodeByKey;
    folderTreeCache.totalNodes = nodeByKey.size;
    return folderTreeCache;
  }

  function folderCatTabsHtml(fm) {
    const cats = [
      { key: 'all', label: '全部', count: state.counts.all || state.items.length },
      { key: 'video', label: CAT_LABEL.video, count: state.counts.video || 0 },
      { key: 'comic', label: CAT_LABEL.comic, count: state.counts.comic || 0 },
      { key: 'game', label: CAT_LABEL.game, count: state.counts.game || 0 },
      { key: 'novel', label: CAT_LABEL.novel, count: state.counts.novel || 0 },
    ];
    return cats.map((c) => `<button type="button" class="level-tab ${fm.category === c.key ? 'active' : ''}" data-action="folder-cat-tab" data-cat="${c.key}" role="tab" aria-selected="${fm.category === c.key}">${esc(c.label)}<span class="level-tab-count">${c.count}</span></button>`).join('');
  }

  function folderTagTabsHtml(fm) {
    const grouped = groupTags(state.tags);
    return ['all', ...TAG_GROUPS].map((g) => {
      const count = g === 'all' ? state.tags.length : grouped[g].length;
      const label = g === 'all' ? '全部' : `${tagLevelBadge(g, { small: true })}${TAG_GROUP_LABEL[g]}`;
      return `<button type="button" class="level-tab ${fm.tagGroup === g ? 'active' : ''}" data-action="folder-tag-tab" data-group="${g}" role="tab" aria-selected="${fm.tagGroup === g}">${label}<span class="level-tab-count">${count}</span></button>`;
    }).join('');
  }

  function folderTreeHtml(fm) {
    const tree = buildFolderTree();
    const q = (fm.query || '').trim().toLowerCase();
    const cat = fm.category || 'all';
    const selCounts = new Map();
    const computeSel = (node) => {
      let c = 0;
      for (const id of node.directIds) if (fm.selectedItemIds.has(id)) c += 1;
      for (const kid of node.children) c += computeSel(kid);
      selCounts.set(node, c);
      return c;
    };
    for (const root of tree.roots) computeSel(root);

    const matches = (node) => !q || node.name.toLowerCase().includes(q) || node.path.toLowerCase().includes(q);
    const matchMemo = new Map();
    const subtreeHasMatch = (node) => {
      if (matchMemo.has(node)) return matchMemo.get(node);
      let hit = matches(node);
      if (!hit) {
        for (const kid of node.children) {
          if (subtreeHasMatch(kid)) { hit = true; break; }
        }
      }
      matchMemo.set(node, hit);
      return hit;
    };

    const rows = [];
    const MAX_ROWS = 400;
    const walk = (node) => {
      if (rows.length >= MAX_ROWS) return;
      if (q && !subtreeHasMatch(node)) return;
      const sel = selCounts.get(node) || 0;
      const total = node.allIds.length;
      const stateCls = sel <= 0 ? '' : sel >= total ? 'checked' : 'partial';
      const hasKids = node.children.length > 0;
      const expanded = hasKids && (q ? true : fm.expanded.has(node.key));
      const isRoot = node.depth === 0;
      const iconName = isRoot ? (CAT_ICON[node.category] || 'i-folder') : 'i-folder';
      const catChip = isRoot && node.sourceId ? `<span class="folder-cat tint-${node.category}">${CAT_LABEL[node.category] || ''}</span>` : '';
      const indent = 8 + node.depth * 16;
      rows.push(`<div class="folder-row ${stateCls}" data-folder-key="${esc(node.key)}" style="padding-left:${indent}px" role="treeitem" aria-checked="${sel <= 0 ? 'false' : (sel >= total ? 'true' : 'mixed')}">
        <button type="button" class="folder-caret ${hasKids ? '' : 'leaf'} ${expanded ? 'open' : ''}" tabindex="-1" data-action="folder-toggle-expand" data-key="${esc(node.key)}" aria-label="${expanded ? '收起' : '展开'} ${esc(node.name)}" ${hasKids ? '' : 'disabled'}>${icon('i-chevron-down')}</button>
        <button type="button" class="folder-main" data-action="folder-toggle-select" data-key="${esc(node.key)}" title="${esc(node.path)}（共 ${total} 件藏品）">
          <span class="folder-check">${stateCls === 'checked' ? icon('i-check') : (stateCls === 'partial' ? '<i></i>' : '')}</span>
          <span class="folder-node-icon tint-${node.category}">${icon(iconName)}</span>
          <span class="folder-name">${esc(node.name)}</span>
          ${catChip}
          <span class="folder-count" title="共 ${total} 件藏品">${total}</span>
        </button>
      </div>`);
      if (expanded) {
        for (const kid of node.children) {
          if (rows.length >= MAX_ROWS) break;
          walk(kid);
        }
      }
    };

    const visibleRoots = tree.roots.filter((r) => cat === 'all' || r.category === cat);
    for (const root of visibleRoots) {
      if (rows.length >= MAX_ROWS) break;
      walk(root);
    }
    if (!rows.length) {
      return `<div class="folder-empty">${q ? `没有包含「${esc(fm.query.trim())}」的文件夹。` : '当前分类下没有可整理的文件夹。'}</div>`;
    }
    if (rows.length >= MAX_ROWS) {
      rows.push(`<div class="folder-note">结果较多，仅显示前 ${MAX_ROWS} 个文件夹，请输入更准确的关键词缩小范围。</div>`);
    }
    return rows.join('');
  }

  function renderFolderTree() {
    const fm = ui.folderTagModal;
    if (!fm) return;
    const box = els.modalRoot.querySelector('#folderTree');
    if (box) {
      const oldTop = box.scrollTop;
      box.innerHTML = folderTreeHtml(fm);
      box.scrollTop = oldTop;
    }
    const summary = els.modalRoot.querySelector('#folderTreeSummary');
    if (summary) {
      summary.textContent = fm.selectedItemIds.size
        ? `已选 ${fm.selectedItemIds.size.toLocaleString()} 件藏品`
        : '点击文件夹整目录选中';
    }
    const clearItems = els.modalRoot.querySelector('#folderClearItemsBtn');
    if (clearItems) clearItems.hidden = fm.selectedItemIds.size === 0;
    renderFolderExistingTags();
    renderFolderTagPicker();
    updateFolderApplyUI();
  }

  function getFolderExistingTagInfo(fm) {
    const counts = new Map();
    let total = 0;
    if (!fm || !fm.selectedItemIds.size) return { list: [], total: 0, counts };
    const tagById = new Map(state.tags.map((t) => [t.id, t]));
    for (const it of state.items) {
      if (!fm.selectedItemIds.has(it.id)) continue;
      total += 1;
      if (it.tag_ids) {
        for (const tid of it.tag_ids) {
          if (tagById.has(tid)) counts.set(tid, (counts.get(tid) || 0) + 1);
        }
      }
    }
    const list = [...counts.entries()]
      .map(([id, count]) => ({ tag: tagById.get(id), count }))
      .sort((a, b) => b.count - a.count || a.tag.name.localeCompare(b.tag.name, 'zh-Hans-CN'));
    return { list, total, counts };
  }

  function renderFolderExistingTags() {
    const fm = ui.folderTagModal;
    if (!fm) return;
    const box = els.modalRoot.querySelector('#folderExisting');
    if (!box) return;
    const info = getFolderExistingTagInfo(fm);
    let bodyHtml;
    if (!fm.selectedItemIds.size) {
      bodyHtml = '<div class="fx-empty">勾选左侧文件夹后，这里会显示这些藏品已经添加过的标签，点一下即可选中用于移除。</div>';
    } else if (!info.list.length) {
      bodyHtml = `<div class="fx-empty">所选 ${info.total.toLocaleString()} 件藏品还没有任何标签。</div>`;
    } else {
      const limit = fm.existingLimit || 30;
      const shown = fm.existingExpanded ? info.list : info.list.slice(0, limit);
      bodyHtml = `<div class="fx-chips">${shown.map(({ tag, count }) => {
        const on = fm.selectedTagIds.has(tag.id);
        return `<button type="button" class="fx-chip ${on ? 'on' : ''}" data-action="folder-existing-toggle" data-tag-id="${tag.id}" style="--tc:${tag.color}" aria-pressed="${on}" title="${esc(TAG_GROUP_LABEL[tagGroupOf(tag)])} · ${esc(tag.name)}（${count}/${info.total} 件藏品已有此标签，点击${on ? '取消选中' : '选中'}）"><span class="tag-dot"></span><span class="fx-name">${esc(tag.name)}</span><span class="fx-count">${count === info.total ? `${count}` : `${count}/${info.total}`}</span><span class="fx-check">${on ? icon('i-check') : ''}</span></button>`;
      }).join('')}</div>`;
    }
    const hiddenCount = info.list.length - (fm.existingExpanded ? info.list.length : Math.min(info.list.length, fm.existingLimit || 30));
    const moreBtn = info.list.length > (fm.existingLimit || 30)
      ? `<button type="button" class="text-btn fx-more" data-action="folder-existing-more">${fm.existingExpanded ? '收起' : `展开全部 ${info.list.length} 个`}</button>`
      : '';
    box.innerHTML = `<div class="fx-head"><span class="fx-title">${icon('i-tag')} 所选文件夹已有标签</span><span class="fx-meta">${fm.selectedItemIds.size && info.list.length ? `${info.list.length} 个 · 已选中的会高亮` : ''}</span>${moreBtn}</div>${bodyHtml}`;
  }

  function renderFolderTagPicker() {
    const fm = ui.folderTagModal;
    if (!fm) return;
    const grid = els.modalRoot.querySelector('#folderPickGrid');
    if (!grid) return;
    const more = els.modalRoot.querySelector('#folderTagMore');
    if (!state.tags.length) {
      grid.innerHTML = '<div class="pick-empty">还没有标签，可在下方新建。</div>';
      if (more) more.innerHTML = '';
      updateFolderApplyUI();
      return;
    }
    const q = (fm.tagQuery || '').trim().toLowerCase();
    const matched = state.tags.filter((t) => {
      if (fm.tagGroup !== 'all' && tagGroupOf(t) !== fm.tagGroup) return false;
      if (!q) return true;
      return t.name.toLowerCase().includes(q) || TAG_GROUP_LABEL[tagGroupOf(t)].includes(q);
    });
    const existing = getFolderExistingTagInfo(fm);
    let sorted;
    if (fm.tagGroup === 'all') {
      const base = sortTagsForPicker(matched);
      if (existing.counts.size) {
        const order = new Map(base.map((t, i) => [t.id, i]));
        sorted = [...matched].sort((a, b) => {
          const ea = existing.counts.get(a.id) || 0;
          const eb = existing.counts.get(b.id) || 0;
          if (!!eb !== !!ea) return eb ? 1 : -1;
          if (ea !== eb) return eb - ea;
          return (order.get(a.id) || 0) - (order.get(b.id) || 0);
        });
      } else {
        sorted = base;
      }
    } else {
      sorted = sortTagsByLevel(matched);
    }
    const limit = fm.tagLimit || 60;
    const shown = sorted.slice(0, limit);
    grid.innerHTML = shown.map((t) => {
      const g = tagGroupOf(t);
      const on = fm.selectedTagIds.has(t.id);
      const have = existing.counts.get(t.id) || 0;
      return `<button type="button" class="pick-tag ${on ? 'on' : ''} ${have ? 'has-tag' : ''}" data-action="folder-tag-toggle" data-tag-id="${t.id}" data-group="${g}" style="--tc:${t.color}" aria-pressed="${on}" title="${esc(t.name)}${have ? `（已选文件夹中有 ${have}/${existing.total} 件藏品带此标签）` : ''}"><span class="tag-dot"></span><span class="pick-name" title="${esc(t.name)}">${esc(t.name)}</span>${have ? `<span class="pick-have" title="所选文件夹已有 ${have}/${existing.total} 件藏品带此标签"></span>` : ''}<span class="pick-level">${TAG_GROUP_LABEL[g]}</span><span class="pick-check">${on ? icon('i-check') : ''}</span></button>`;
    }).join('') || `<div class="pick-empty">${q ? '没有匹配的标签，可在下方新建。' : '这个分类下还没有标签。'}</div>`;
    if (more) {
      more.innerHTML = sorted.length > shown.length
        ? `<span>已显示 ${shown.length} / ${sorted.length.toLocaleString()} 个</span><button type="button" class="btn btn-ghost btn-sm" data-action="folder-tag-more">再显示 ${Math.min(60, sorted.length - shown.length)} 个</button>`
        : '';
    }
    updateFolderApplyUI();
  }

  function updateFolderApplyUI() {
    const fm = ui.folderTagModal;
    if (!fm) return;
    const itemN = fm.selectedItemIds.size;
    const tagN = fm.selectedTagIds.size;
    const tagCount = els.modalRoot.querySelector('#folderTagCount');
    if (tagCount) tagCount.textContent = String(tagN);
    const clearTags = els.modalRoot.querySelector('#folderClearTagsBtn');
    if (clearTags) clearTags.hidden = tagN === 0;
    const summary = els.modalRoot.querySelector('#folderApplySummary');
    if (summary) {
      summary.textContent = itemN || tagN
        ? `已选 ${itemN.toLocaleString()} 件藏品 · ${tagN} 个标签`
        : '勾选文件夹并选择标签后，即可批量添加或移除';
    }
    const canApply = !fm.busy && !!(itemN && tagN);
    const addBtn = els.modalRoot.querySelector('#folderApplyBtn');
    if (addBtn) {
      addBtn.disabled = !canApply;
      addBtn.innerHTML = `${icon('i-tag')}${itemN ? `为 ${itemN.toLocaleString()} 件添加标签` : '添加标签'}`;
    }
    const removeBtn = els.modalRoot.querySelector('#folderRemoveBtn');
    if (removeBtn) {
      removeBtn.disabled = !canApply;
      removeBtn.innerHTML = `${icon('i-x')}${itemN ? `为 ${itemN.toLocaleString()} 件移除标签` : '移除标签'}`;
    }
  }

  function updateFolderTagSelectionUI() {
    const fm = ui.folderTagModal;
    if (!fm) return;
    els.modalRoot.querySelectorAll('#folderPickGrid .pick-tag').forEach((el) => {
      const on = fm.selectedTagIds.has(Number(el.dataset.tagId));
      el.classList.toggle('on', on);
      el.setAttribute('aria-pressed', on ? 'true' : 'false');
      const check = el.querySelector('.pick-check');
      if (check) check.innerHTML = on ? icon('i-check') : '';
    });
    els.modalRoot.querySelectorAll('#folderExisting .fx-chip').forEach((el) => {
      const on = fm.selectedTagIds.has(Number(el.dataset.tagId));
      el.classList.toggle('on', on);
      el.setAttribute('aria-pressed', on ? 'true' : 'false');
      const check = el.querySelector('.fx-check');
      if (check) check.innerHTML = on ? icon('i-check') : '';
    });
    updateFolderApplyUI();
  }

  function toggleFolderNode(key) {
    const fm = ui.folderTagModal;
    if (!fm) return;
    const tree = buildFolderTree();
    const node = tree.nodeByKey.get(key);
    if (!node) return;
    const ids = node.allIds;
    const allOn = ids.length > 0 && ids.every((id) => fm.selectedItemIds.has(id));
    if (allOn) for (const id of ids) fm.selectedItemIds.delete(id);
    else for (const id of ids) fm.selectedItemIds.add(id);
    renderFolderTree();
  }

  function toggleFolderTag(tagId) {
    const fm = ui.folderTagModal;
    if (!fm) return;
    if (!state.tags.some((t) => t.id === tagId)) return;
    if (fm.selectedTagIds.has(tagId)) fm.selectedTagIds.delete(tagId);
    else fm.selectedTagIds.add(tagId);
    updateFolderTagSelectionUI();
  }

  async function createFolderTagInline() {
    const fm = ui.folderTagModal;
    if (!fm) return;
    const input = els.modalRoot.querySelector('#folderNewTagName');
    const name = normalizeTagName(input ? input.value : fm.newName);
    if (!name) {
      showToast('先输入标签名称', 'info', 2000);
      input?.focus();
      return;
    }
    fm.newName = '';
    const group = TAG_GROUP_LABEL[fm.newGroup] ? fm.newGroup : 'act';
    const existing = state.tags.find((t) => tagGroupOf(t) === group && t.name.toLowerCase() === name.toLowerCase());
    if (existing) {
      fm.selectedTagIds.add(existing.id);
      fm.tagGroup = group;
      fm.tagQuery = '';
      fm.tagLimit = 60;
      const tabs = els.modalRoot.querySelector('#folderTagTabs');
      if (tabs) tabs.innerHTML = folderTagTabsHtml(fm);
      const search = els.modalRoot.querySelector('#folderTagSearch');
      if (search) search.value = '';
      if (input) input.value = '';
      renderFolderTagPicker();
      updateFolderTagSelectionUI();
      const nextInput = els.modalRoot.querySelector('#folderNewTagName');
      if (nextInput) nextInput.focus();
      showToast(`「${TAG_GROUP_LABEL[group]}」里已有「${existing.name}」，已为你选中`, 'info', 2400);
      return;
    }
    const gCount = state.tags.filter((t) => tagGroupOf(t) === group).length;
    try {
      const res = await api('/api/tags', { method: 'POST', body: { name, group, color: tagGroupColor(group, gCount) } });
      state.tags.push({ ...res.tag, item_count: 0 });
      fm.selectedTagIds.add(res.tag.id);
      fm.tagGroup = group;
      fm.tagQuery = '';
      fm.tagLimit = 60;
      const tabs = els.modalRoot.querySelector('#folderTagTabs');
      if (tabs) tabs.innerHTML = folderTagTabsHtml(fm);
      const search = els.modalRoot.querySelector('#folderTagSearch');
      if (search) search.value = '';
      const inp = els.modalRoot.querySelector('#folderNewTagName');
      if (inp) {
        inp.value = '';
        inp.placeholder = `输入新${TAG_GROUP_LABEL[group]}标签名称，回车创建…`;
      }
      renderSidebar();
      renderFolderTagPicker();
      updateFolderTagSelectionUI();
      const nextInput = els.modalRoot.querySelector('#folderNewTagName');
      if (nextInput) nextInput.focus();
      showToast(`已新建「${TAG_GROUP_LABEL[group]}」标签「${res.tag.name}」并选中`, 'success', 2400);
    } catch (err) {
      showToast(err.message || '创建标签失败', 'error');
      input?.focus();
    }
  }

  async function applyFolderTagging(mode = 'add') {
    const fm = ui.folderTagModal;
    if (!fm || fm.busy) return;
    const removing = mode === 'remove';
    const validItemIds = new Set(state.items.map((it) => it.id));
    const validTagIds = new Set(state.tags.map((t) => t.id));
    const itemIds = [...fm.selectedItemIds].filter((id) => validItemIds.has(id));
    const tagIds = [...fm.selectedTagIds].filter((id) => validTagIds.has(id));
    if (!itemIds.length) {
      showToast('请先勾选文件夹', 'info', 2200);
      return;
    }
    if (!tagIds.length) {
      showToast(removing ? '请先选择要移除的标签' : '请先选择要添加的标签', 'info', 2200);
      return;
    }
    const addBtn = els.modalRoot.querySelector('#folderApplyBtn');
    const removeBtn = els.modalRoot.querySelector('#folderRemoveBtn');
    const activeBtn = removing ? removeBtn : addBtn;
    fm.busy = true;
    if (addBtn) addBtn.disabled = true;
    if (removeBtn) removeBtn.disabled = true;
    if (activeBtn) {
      activeBtn.innerHTML = `<span class="spinner spinner-sm"></span><span>${removing ? '正在移除…' : '正在添加…'}</span>`;
    }
    try {
      const updated = new Map();
      let totalAffected = 0;
      for (let i = 0; i < itemIds.length; i += 1000) {
        const chunk = itemIds.slice(i, i + 1000);
        const res = await api(removing ? '/api/items/tags/bulk-remove' : '/api/items/tags/bulk', {
          method: 'POST',
          body: { item_ids: chunk, tag_ids: tagIds },
        });
        for (const it of res.items || []) updated.set(it.id, it);
        totalAffected += (removing ? res.removed : res.added) || 0;
      }
      if (updated.size) {
        state.items = state.items.map((it) => (updated.has(it.id) ? { ...it, ...updated.get(it.id) } : it));
      }
      recomputeTagCounts();
      const names = tagIds.map((id) => state.tags.find((t) => t.id === id)?.name).filter(Boolean);
      fm.selectedItemIds.clear();
      fm.busy = false;
      renderAll();
      if (ui.folderTagModal === fm && ui.modal.type === 'folder-tags') {
        renderFolderTree();
        updateFolderTagSelectionUI();
      }
      const preview = names.slice(0, 3).join('、') + (names.length > 3 ? ' 等' : '');
      if (totalAffected === 0) {
        showToast(
          removing
            ? `这 ${itemIds.length} 件藏品本来就没有这些标签`
            : `这 ${itemIds.length} 件藏品都已经有这些标签了`,
          'info', 3000
        );
      } else if (removing) {
        showToast(`已从 ${itemIds.length} 件藏品移除 ${tagIds.length} 个标签：${preview}`, 'success', 3600);
      } else {
        showToast(`已为 ${itemIds.length} 件藏品添加 ${tagIds.length} 个标签：${preview}`, 'success', 3600);
      }
    } catch (err) {
      fm.busy = false;
      showToast(err.message || (removing ? '移除标签失败' : '添加标签失败'), 'error', 3200);
      if (ui.folderTagModal === fm) updateFolderApplyUI();
    }
  }

  function folderTagModalHtml() {
    const fm = ui.folderTagModal;
    if (!fm) return '';
    const tree = buildFolderTree();
    return `${modalHeader('按文件夹加标签 / 移除标签', `按已经整理好的文件夹结构勾选：选中文件夹会包含它的全部子文件夹和内容（共 ${state.items.length.toLocaleString()} 件藏品、${tree.roots.length} 个来源文件夹）。勾选文件夹和标签后，可批量添加或移除所选标签；操作完成后自动清空文件夹选择、保留标签，方便连续处理多个文件夹。`)}
      <div class="modal-body">
        <div class="folder-tag-body">
          <div class="folder-pane folder-tree-pane">
            <div class="folder-pane-head"><span class="fp-title">${icon('i-folder-open')} 文件夹</span><span class="fp-head-right"><span class="fp-hint" id="folderTreeSummary">点击文件夹整目录选中</span><button type="button" class="text-btn fp-clear" id="folderClearItemsBtn" data-action="folder-clear-items" hidden>清空</button></span></div>
            <div class="level-tabs folder-cat-tabs" role="tablist" aria-label="按分类筛选文件夹">${folderCatTabsHtml(fm)}</div>
            <label class="lib-search folder-search">${icon('i-search')}<input id="folderSearch" type="search" placeholder="搜索文件夹名称或路径…" value="${esc(fm.query)}" autocomplete="off" spellcheck="false" aria-label="搜索文件夹"></label>
            <div class="folder-tree" id="folderTree" role="tree" aria-label="文件夹列表"></div>
          </div>
          <div class="folder-pane folder-tags-pane">
            <div class="folder-pane-head"><span class="fp-title">${icon('i-tag')} 选择要添加或移除的标签</span><span class="fp-head-right"><span class="fp-hint">可多选 · 已选 <b id="folderTagCount">${fm.selectedTagIds.size}</b></span><button type="button" class="text-btn fp-clear" id="folderClearTagsBtn" data-action="folder-clear-tags" hidden>清空</button></span></div>
            <div class="folder-existing" id="folderExisting" aria-live="polite"></div>
            <div class="level-tabs folder-tag-tabs" id="folderTagTabs" role="tablist" aria-label="按分类筛选标签">${folderTagTabsHtml(fm)}</div>
            <label class="lib-search folder-search">${icon('i-search')}<input id="folderTagSearch" type="search" placeholder="搜索 ${state.tags.length.toLocaleString()} 个标签（名称或分类）…" value="${esc(fm.tagQuery)}" autocomplete="off" spellcheck="false" aria-label="搜索标签"></label>
            <div class="pick-grid folder-pick-grid" id="folderPickGrid"></div>
            <div class="tag-list-more pick-more" id="folderTagMore"></div>
            <div class="bulk-new folder-new">
              <span class="bulk-new-label">新建并选中</span>
              <div class="tag-create-groups" id="folderNewGroups">${TAG_GROUPS.map((g) => `<button type="button" class="group-pill ${fm.newGroup === g ? 'active' : ''}" style="--gc:${TAG_GROUP_PALETTE[g][0]}" data-action="folder-new-group" data-group="${g}" role="radio" aria-checked="${fm.newGroup === g}">${tagLevelBadge(g, { small: true })}${TAG_GROUP_LABEL[g]}</button>`).join('')}</div>
              <div class="bulk-new-row">
                <input id="folderNewTagName" class="text-input" type="text" maxlength="120" placeholder="输入新${TAG_GROUP_LABEL[fm.newGroup]}标签名称，回车创建…" value="${esc(fm.newName)}" autocomplete="off" aria-label="新建标签名称">
                <button type="button" class="btn btn-ghost btn-sm" data-action="folder-create-tag">${icon('i-plus')}创建</button>
              </div>
            </div>
          </div>
        </div>
        <div class="modal-foot folder-foot">
          <span class="bulk-selected-count" id="folderApplySummary">勾选文件夹并选择标签后，即可批量添加或移除</span>
          <button type="button" class="btn btn-ghost" data-action="close-modal">取消</button>
          <button type="button" class="btn btn-danger-ghost" data-action="folder-remove" id="folderRemoveBtn" disabled>${icon('i-x')}移除标签</button>
          <button type="button" class="btn btn-primary" data-action="folder-apply" id="folderApplyBtn" disabled>${icon('i-tag')}添加标签</button>
        </div>
      </div>`;
  }

  function openFolderTagModal() {
    if (!state.loaded || !state.items.length) {
      showToast('收藏柜里还没有藏品', 'info', 2200);
      return;
    }
    const tree = buildFolderTree();
    const expanded = new Set();
    if (tree.totalNodes <= 80) {
      for (const key of tree.nodeByKey.keys()) expanded.add(key);
    } else {
      // Keep the tree compact: open a source only when it has a handful of
      // first-level folders (e.g. a video category list); big lists stay folded.
      for (const root of tree.roots) {
        if (root.children.length > 0 && root.children.length <= 16) expanded.add(root.key);
      }
    }
    ui.folderTagModal = {
      selectedItemIds: new Set(),
      expanded,
      query: '',
      category: 'all',
      tagQuery: '',
      tagGroup: 'all',
      tagLimit: 60,
      selectedTagIds: new Set(),
      existingLimit: 30,
      existingExpanded: false,
      newGroup: 'act',
      newName: '',
      busy: false,
    };
    openModal(folderTagModalHtml(), { type: 'folder-tags', className: 'modal-xl' });
    renderFolderTree();
    renderFolderTagPicker();
    renderFolderExistingTags();
  }

  // ==========================================================================
  // Modal — sources
  // ==========================================================================
  function sourcesModalHtml() {
    const totalItems = state.sources.reduce((sum, s) => sum + (s.item_count || 0), 0);
    const rows = state.sources.map((s) => `
      <div class="source-row tint-${s.category}">
        <div class="source-icon">${icon(CAT_ICON[s.category] || 'i-folder')}</div>
        <div class="source-main">
          <div class="source-title-line"><span class="source-name">${esc(s.name)}</span><span class="source-cat-chip">${CAT_LABEL[s.category]}</span></div>
          <div class="source-path" title="${esc(s.path)}">${esc(s.path)}</div>
          <div class="source-meta">${s.item_count || 0} 件藏品 · ${s.last_scanned_at ? `上次扫描 ${formatShortDate(s.last_scanned_at)}` : '尚未扫描'}</div>
        </div>
        <div class="source-actions">
          <button type="button" class="icon-btn" data-action="rescan-source" data-id="${s.id}" title="重新扫描" aria-label="重新扫描 ${esc(s.name)}">${icon('i-refresh')}</button>
          <button type="button" class="icon-btn danger" data-action="delete-source" data-id="${s.id}" title="移除来源" aria-label="移除来源 ${esc(s.name)}">${icon('i-trash')}</button>
        </div>
      </div>`).join('');

    return `${modalHeader('文件夹来源', '管理已添加的文件夹；重新扫描会同步新增或删除的藏品，移除来源不会删除硬盘上的文件。')}
      <div class="modal-body">
        ${state.sources.length
          ? `<div class="source-toolbar">
              <span class="source-summary">共 ${state.sources.length} 个来源 · ${totalItems} 件藏品</span>
            </div>
            <div class="source-list">${rows}</div>`
          : `<div class="sources-empty">还没有添加任何文件夹。<br><button type="button" class="btn btn-primary btn-sm" data-action="open-add-from-sources" style="margin-top:14px">${icon('i-plus')}添加文件夹</button></div>`}
      </div>`;
  }

  function openSourcesModal() {
    openModal(sourcesModalHtml(), { type: 'sources', className: 'modal-wide' });
  }

  function renderSourcesModalContent() {
    if (ui.modal.type !== 'sources') return;
    setModalContent(sourcesModalHtml(), 'modal-wide');
  }

  async function rescanSource(sourceId) {
    const src = state.sources.find((s) => s.id === sourceId);
    if (!src) return;
    try {
      const res = await api(`/api/sources/${sourceId}/rescan`, { method: 'POST', body: {} });
      state.scan = res.scan || state.scan;
      updateScanUI();
      startPolling();
      if (ui.modal.type === 'sources') renderSourcesModalContent();
      showToast(`已开始重新扫描「${src.name}」`, 'info', 2400);
    } catch (err) {
      showToast(err.message || '无法开始扫描', 'error');
    }
  }

  async function deleteSource(sourceId) {
    const src = state.sources.find((s) => s.id === sourceId);
    if (!src) return;
    const count = src.item_count || 0;
    const confirmed = await askConfirm({
      title: `移除来源「${src.name}」？`,
      message: `将移除这个${CAT_LABEL[src.category]}文件夹下的 ${count} 件${src.category === 'novel' ? '小说' : '藏品'}记录${src.category === 'novel' ? '' : '和封面缓存'}，以及它们身上的标签关联。<strong style="color:var(--text)">硬盘里的原始文件不会被删除。</strong>`,
      confirmText: '移除来源',
      danger: true,
    });
    if (!confirmed) return;
    try {
      await api(`/api/sources/${sourceId}`, { method: 'DELETE' });
      await loadLibrary({ silent: true });
      if (ui.modal.type === 'sources') renderSourcesModalContent();
      showToast(`已移除来源「${src.name}」，硬盘文件保持不变`, 'success', 3000);
    } catch (err) {
      showToast(err.message || '移除来源失败', 'error');
    }
  }

  // ==========================================================================
  // Quick tag popover
  // ==========================================================================
  function popoverTagsHtml(item) {
    if (!state.tags.length) {
      return '<div class="popover-empty">还没有标签。<br>在下面输入名称，选择分类后回车创建并添加到这件藏品。</div>';
    }
    const selectedIds = item.tag_ids || [];
    const q = (popoverState.query || '').trim().toLowerCase();
    const MAX = 40;
    let pool;
    if (q) {
      pool = sortTagsByLevel(state.tags.filter((t) => t.name.toLowerCase().includes(q) || TAG_GROUP_LABEL[tagGroupOf(t)].includes(q)));
    } else if (state.tags.length <= 80) {
      pool = sortTagsByLevel(state.tags);
    } else {
      pool = sortTagsByLevel(state.tags.filter((t) => selectedIds.includes(t.id) || (t.item_count || 0) > 0));
    }
    const shown = pool.slice(0, MAX);
    const grouped = {};
    for (const t of shown) {
      const g = tagGroupOf(t);
      if (!grouped[g]) grouped[g] = [];
      grouped[g].push(t);
    }
    let html = TAG_GROUPS.map((g) => {
      const list = grouped[g];
      if (!list || !list.length) return '';
      return `<div class="pop-group">
        <div class="pop-group-head">${tagLevelBadge(g, { small: true })}<span>${TAG_GROUP_LABEL[g]}</span><span class="pop-group-count">${list.length}</span></div>
        ${list.map((t) => {
          const on = selectedIds.includes(t.id);
          return `<button type="button" class="popover-tag ${on ? 'on' : ''}" style="--tc:${t.color}" data-pop-tag="${t.id}" aria-pressed="${on}" title="${esc(t.name)}"><span class="tag-dot"></span><span class="pop-name">${esc(t.name)}</span><span class="pop-check">${icon('i-check')}</span></button>`;
        }).join('')}
      </div>`;
    }).join('');
    if (!html) {
      html = q
        ? `<div class="popover-empty">没有找到包含「${esc(popoverState.query.trim())}」的标签。<br>可在下方选择分类并新建。</div>`
        : `<div class="popover-empty">共 ${state.tags.length.toLocaleString()} 个标签，输入关键词搜索；当前藏品还没有使用标签。</div>`;
    } else if (pool.length > MAX) {
      html += `<div class="popover-more">仅显示前 ${MAX} 个，输入关键词可精确查找</div>`;
    } else if (!q && state.tags.length > 80) {
      html += `<div class="popover-more">此处只列出当前藏品与已使用的标签，可搜索全部 ${state.tags.length.toLocaleString()} 个</div>`;
    }
    return html;
  }

  function tagPopoverHtml(item) {
    const groupOpts = TAG_GROUPS.map((g) => `<option value="${g}" ${popoverState.newGroup === g ? 'selected' : ''}>${TAG_GROUP_LABEL[g]}</option>`).join('');
    return `<div class="popover-head"><span>${icon('i-tag')} 编辑标签</span><button type="button" class="icon-btn" data-pop-close title="关闭" aria-label="关闭">${icon('i-x')}</button></div>
      <label class="popover-search">${icon('i-search')}<input id="popoverSearch" type="search" placeholder="搜索 ${state.tags.length} 个标签…" value="${esc(popoverState.query || '')}" autocomplete="off" spellcheck="false" aria-label="搜索标签"></label>
      <div class="popover-tags">${popoverTagsHtml(item)}</div>
      <div class="popover-new">
        <select id="popoverNewGroup" class="popover-group-select" aria-label="新标签分类">${groupOpts}</select>
        <input id="popoverNewTag" type="text" maxlength="120" placeholder="新建标签，回车添加…" autocomplete="off" aria-label="新建标签">
        <button type="button" data-pop-create title="创建并添加" aria-label="创建并添加">${icon('i-plus')}</button>
      </div>`;
  }

  function positionPopoverAt(rect) {
    const pop = els.popoverRoot.querySelector('.popover');
    if (!pop || !rect) return;
    const pr = pop.getBoundingClientRect();
    const margin = 12;
    let left = Math.max(margin, Math.min(window.innerWidth - pr.width - margin, rect.right - pr.width));
    let top = rect.bottom + 8;
    if (top + pr.height > window.innerHeight - margin) top = Math.max(margin, rect.top - pr.height - 8);
    pop.style.left = `${left}px`;
    pop.style.top = `${top}px`;
  }

  function bindPopoverInput() {
    const input = els.popoverRoot.querySelector('#popoverNewTag');
    if (input) {
      input.addEventListener('keydown', async (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          await createTagFromPopover(input.value);
        } else if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          closePopover();
        }
      });
    }
    const search = els.popoverRoot.querySelector('#popoverSearch');
    if (search) {
      search.addEventListener('input', () => {
        popoverState.query = search.value;
        const box = els.popoverRoot.querySelector('.popover-tags');
        if (box && popoverState.itemId) {
          const item = state.items.find((i) => i.id === popoverState.itemId);
          if (item) box.innerHTML = popoverTagsHtml(item);
        }
        // Reposition because the list height changed; keep the currently
        // focused search input inside the popover.
        positionPopoverAt(popoverState.rect);
      });
      search.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          closePopover();
        } else if (e.key === 'Enter') {
          e.preventDefault();
          const first = els.popoverRoot.querySelector('.popover-tags .popover-tag');
          if (first) first.click();
        }
      });
    }
  }

  function renderPopoverContent(item) {
    const pop = els.popoverRoot.querySelector('.popover');
    if (!pop) return;
    pop.innerHTML = tagPopoverHtml(item);
    bindPopoverInput();
    positionPopoverAt(popoverState.rect);
  }

  function openTagPopover(itemId, anchorEl) {
    const item = state.items.find((i) => i.id === itemId);
    if (!item || !anchorEl) return;
    const rect = anchorEl.getBoundingClientRect();
    popoverState.itemId = itemId;
    popoverState.query = '';
    popoverState.rect = { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom, width: rect.width, height: rect.height };
    els.popoverRoot.innerHTML = `<div class="popover tag-popover" role="dialog" aria-label="编辑标签">${tagPopoverHtml(item)}</div>`;
    bindPopoverInput();
    positionPopoverAt(popoverState.rect);
    setTimeout(() => {
      const input = els.popoverRoot.querySelector('#popoverNewTag');
      if (input) input.focus();
    }, 40);
  }

  function closePopover() {
    if (!popoverState.itemId && !els.popoverRoot.firstElementChild) return;
    popoverState.itemId = null;
    popoverState.rect = null;
    els.popoverRoot.innerHTML = '';
  }

  async function createTagFromPopover(rawName) {
    const item = state.items.find((i) => i.id === popoverState.itemId);
    if (!item) return;
    const name = normalizeTagName(rawName);
    if (!name) return;
    const groupSel = els.popoverRoot.querySelector('#popoverNewGroup');
    const group = groupSel && TAG_GROUP_LABEL[groupSel.value] ? groupSel.value : 'act';
    popoverState.newGroup = group;
    popoverState.query = '';
    let tag = state.tags.find((t) => tagGroupOf(t) === group && t.name.toLowerCase() === name.toLowerCase());
    try {
      if (!tag) {
        const gCount = state.tags.filter((t) => tagGroupOf(t) === group).length;
        const res = await api('/api/tags', { method: 'POST', body: { name, group, color: tagGroupColor(group, gCount) } });
        tag = { ...res.tag, item_count: 0 };
        state.tags.push(tag);
      }
      const current = state.items.find((i) => i.id === popoverState.itemId) || item;
      if (!(current.tag_ids || []).includes(tag.id)) {
        const ok = await setItemTagsDirect(current.id, [...(current.tag_ids || []), tag.id]);
        if (ok) showToast(`已添加标签「${tag.name}」`, 'success', 2000);
        const input = els.popoverRoot.querySelector('#popoverNewTag');
        if (input) input.focus();
      } else {
        const input = els.popoverRoot.querySelector('#popoverNewTag');
        if (input) { input.value = ''; input.focus(); }
      }
    } catch (err) {
      if (/已经存在/.test(err.message || '')) {
        await loadLibrary({ silent: true });
        showToast('这个标签刚刚已存在，请再点一次添加', 'info', 2600);
      } else {
        showToast(err.message || '创建标签失败', 'error');
      }
    }
  }

  // ==========================================================================
  // Item actions
  // ==========================================================================
  function applyItemUpdate(updated) {
    const idx = state.items.findIndex((i) => i.id === updated.id);
    if (idx >= 0) {
      // Single-item responses only carry basic tag fields; keep the previous object's fields as a base.
      state.items[idx] = { ...state.items[idx], ...updated };
    }
    recomputeTagCounts();
    renderAll();
    if (popoverState.itemId === updated.id) {
      const current = state.items.find((i) => i.id === updated.id);
      if (current) renderPopoverContent(current);
    }
    if (ui.modal.type === 'detail' && ui.modal.id === updated.id) refreshDetailModal();
    if (ui.modal.type === 'sources') renderSourcesModalContent();
  }

  async function openItem(id) {
    if (ui.openingIds.has(id)) return;
    const item = state.items.find((i) => i.id === id);
    if (!item) return;
    ui.openingIds.add(id);
    setTimeout(() => ui.openingIds.delete(id), 1500);
    if (item.category === 'comic' || item.category === 'novel') {
      // 本子 / 小说不在柜内弹层打开，而是在 Chrome 新标签页打开专属阅读页。
      const isNovel = item.category === 'novel';
      const url = isNovel ? `/novel/${id}` : `/reader/${id}`;
      const win = window.open(url, '_blank');
      if (win) {
        try { win.opener = null; } catch (_err) { /* ignore */ }
        showToast(isNovel ? '已在新标签页打开小说阅读' : '已在新标签页打开在线阅读', 'info', 2000);
      } else {
        showToast(`浏览器拦截了新标签页：请允许本站打开新标签页，或直接访问 ${url}`, 'error', 4200);
      }
      return;
    }
    try {
      await api(`/api/items/${id}/open`, { method: 'POST' });
      showToast(OPEN_TOAST[item.kind] || '已打开', 'info', 2400);
    } catch (err) {
      showToast(err.message || '打开失败', 'error', 4600);
    }
  }

  async function revealItem(id) {
    try {
      await api(`/api/items/${id}/reveal`, { method: 'POST' });
      showToast('已在文件夹中定位', 'info', 2200);
    } catch (err) {
      showToast(err.message || '无法打开所在文件夹', 'error', 4200);
    }
  }

  function pickCoverFor(id) {
    ui.pendingCoverItemId = id;
    els.coverFileInput.value = '';
    els.coverFileInput.click();
  }

  async function uploadCoverFile(id, file) {
    if (file.size > 16 * 1024 * 1024) {
      showToast('图片超过 16MB，请压缩后再上传', 'error', 3600);
      return;
    }
    const form = new FormData();
    form.append('file', file, file.name || 'cover.jpg');
    try {
      const res = await api(`/api/items/${id}/cover`, { method: 'POST', body: form });
      applyItemUpdate(res.item);
      showToast('封面已更新', 'success', 2400);
    } catch (err) {
      showToast(err.message || '封面上传失败', 'error', 4200);
    }
  }

  async function resetCoverFor(id) {
    const item = state.items.find((i) => i.id === id);
    try {
      const res = await api(`/api/items/${id}/cover`, { method: 'DELETE' });
      applyItemUpdate(res.item);
      showToast(item && item.category === 'game' ? '封面已移除' : '已恢复自动生成的封面', 'success', 2400);
    } catch (err) {
      showToast(err.message || '无法恢复封面', 'error');
    }
  }

  async function regenerateCoverFor(id) {
    if (ui.regeneratingCoverId) return;
    ui.regeneratingCoverId = id;
    const btn = els.modalRoot.querySelector('[data-action="detail-cover-regenerate"]');
    if (btn) {
      btn.disabled = true;
      btn.innerHTML = `${icon('i-refresh')}正在重新生成…`;
    }
    try {
      const res = await api(`/api/items/${id}/cover/regenerate`, { method: 'POST' });
      ui.regeneratingCoverId = null;
      applyItemUpdate(res.item);
      showToast('已重新截取视频画面并更新封面', 'success', 2600);
    } catch (err) {
      ui.regeneratingCoverId = null;
      if (btn && btn.isConnected) {
        btn.disabled = false;
        btn.innerHTML = `${icon('i-refresh')}重新生成封面`;
      }
      showToast(err.message || '重新生成封面失败', 'error', 4600);
    }
  }

  // ==========================================================================
  // Filter actions
  // ==========================================================================
  function setCategory(cat) {
    if (!CATEGORY_META[cat]) return;
    if (state.category === cat) {
      if (Array.isArray(state.randomIds)) exitRandomMode();
      return;
    }
    state.category = cat;
    state.randomIds = null;
    state.visibleLimit = PAGE_SIZE;
    renderHeader();
    renderSidebar();
    renderFilters();
    renderGrid();
    els.main.scrollTop = 0;
  }

  function toggleTagFilter(tagId) {
    if (!state.tags.some((t) => t.id === tagId)) return;
    if (!ui.tagMultiMode && !ui.tagAnyMode) {
      // Single mode: clicking a tag switches to that tag's contents; clicking
      // the only active tag again clears the filter.
      const wasOnly = state.activeTags.size === 1 && state.activeTags.has(tagId);
      state.activeTags.clear();
      if (!wasOnly) state.activeTags.add(tagId);
    } else if (state.activeTags.has(tagId)) {
      state.activeTags.delete(tagId);
    } else {
      state.activeTags.add(tagId);
    }
    state.randomIds = null;
    state.visibleLimit = PAGE_SIZE;
    renderSidebar();
    renderFilters();
    renderGrid();
    if (els.main.scrollTop > 0) els.main.scrollTop = 0;
  }

  function setTagFilterMode(mode) {
    // mode: 'single' (one tag at a time) | 'all' (交集, AND) | 'any' (并集, OR)
    const nextMulti = mode === 'all';
    const nextAny = mode === 'any';
    if (ui.tagMultiMode === nextMulti && ui.tagAnyMode === nextAny) return;
    ui.tagMultiMode = nextMulti;
    ui.tagAnyMode = nextAny;
    // Switching between AND and OR changes the result set, so drop any
    // random page and reset paging when more than one tag is active.
    if (state.activeTags.size > 1) {
      state.randomIds = null;
      state.visibleLimit = PAGE_SIZE;
      if (els.main.scrollTop > 0) els.main.scrollTop = 0;
    }
    renderSidebar();
    renderFilters();
    renderGrid();
  }

  function toggleTagMultiMode() {
    setTagFilterMode(ui.tagMultiMode ? 'single' : 'all');
  }

  function toggleTagAnyMode() {
    setTagFilterMode(ui.tagAnyMode ? 'single' : 'any');
  }

  function clearFilters() {
    state.activeTags.clear();
    state.search = '';
    els.searchInput.value = '';
    state.randomIds = null;
    state.visibleLimit = PAGE_SIZE;
    renderSidebar();
    renderFilters();
    renderGrid();
  }

  function clearSearch() {
    state.search = '';
    els.searchInput.value = '';
    state.randomIds = null;
    state.visibleLimit = PAGE_SIZE;
    renderFilters();
    renderGrid();
  }

  function exitRandomMode() {
    if (!Array.isArray(state.randomIds)) return;
    state.randomIds = null;
    state.visibleLimit = PAGE_SIZE;
    renderFilters();
    renderGrid();
  }

  function shuffleRandomPage() {
    if (!state.loaded) return;
    const pool = getFilteredItems();
    if (!pool.length) {
      showToast('当前分类没有可以随机的藏品', 'info', 2400);
      return;
    }
    const size = Math.min(PAGE_SIZE, pool.length);
    const ids = pool.map((it) => it.id);
    const shuffle = () => {
      for (let i = ids.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [ids[i], ids[j]] = [ids[j], ids[i]];
      }
      return ids.slice(0, size);
    };
    let picked = shuffle();
    if (Array.isArray(state.randomIds) && pool.length > size) {
      const prevKey = state.randomIds.slice().sort((a, b) => a - b).join(',');
      for (let attempt = 0; attempt < 4; attempt++) {
        const key = picked.slice().sort((a, b) => a - b).join(',');
        if (key !== prevKey) break;
        picked = shuffle();
      }
    }
    state.randomIds = picked;
    state.visibleLimit = PAGE_SIZE;
    closePopover();
    renderFilters();
    renderGrid();
    els.main.scrollTop = 0;
    const label = state.category === 'all' ? '收藏' : CAT_LABEL[state.category];
    showToast(`随机一页${label}：${picked.length} / ${pool.length} 件 · 再点左上角图标换一批`, 'info', 2600);
  }

  // ==========================================================================
  // Event bindings
  // ==========================================================================
  function bindEvents() {
    // Sidebar
    if (els.randomPageBtn) els.randomPageBtn.addEventListener('click', shuffleRandomPage);
    els.categoryNav.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-cat]');
      if (btn) setCategory(btn.dataset.cat);
    });
    els.tagNav.addEventListener('click', (e) => {
      const groupToggle = e.target.closest('[data-tag-group-toggle]');
      if (groupToggle) {
        const g = groupToggle.dataset.tagGroupToggle;
        if (ui.tagGroupCollapsed.has(g)) ui.tagGroupCollapsed.delete(g);
        else ui.tagGroupCollapsed.add(g);
        renderSidebar();
        return;
      }
      const moreBtn = e.target.closest('[data-tag-group-more]');
      if (moreBtn) {
        const g = moreBtn.dataset.tagGroupMore;
        if (ui.tagGroupExpanded.has(g)) ui.tagGroupExpanded.delete(g);
        else ui.tagGroupExpanded.add(g);
        renderSidebar();
        return;
      }
      if (e.target.closest('[data-open-tag-manager]')) {
        openTagPage();
        return;
      }
      if (e.target.closest('[data-open-tag-library]')) {
        openTagLibraryModal();
        return;
      }
      const btn = e.target.closest('[data-tag-filter]');
      if (btn) toggleTagFilter(Number(btn.dataset.tagFilter));
    });
    els.tagMultiBtn.addEventListener('click', toggleTagMultiMode);
    if (els.tagAnyBtn) els.tagAnyBtn.addEventListener('click', toggleTagAnyMode);
    els.manageTagsBtn.addEventListener('click', () => openTagPage());
    if (els.tagPageBtn) els.tagPageBtn.addEventListener('click', () => openTagPage());
    if (els.tagPageBack) els.tagPageBack.addEventListener('click', closeTagPage);
    els.sourcesBtn.addEventListener('click', openSourcesModal);
    if (els.jumpTagsBtn) {
      els.jumpTagsBtn.addEventListener('click', () => {
        const sc = els.sideScroll;
        const sec = els.tagSection;
        if (!sc || !sec) return;
        const reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
        const scRect = sc.getBoundingClientRect();
        // Jump to whichever tag group (作者 / 角色 / 行为 / 原作 / 社团) is
        // currently being browsed — i.e. the last group header that has
        // already reached (or passed) the top edge of the sidebar.  Only
        // when we are still above the tag list do we fall back to the tag
        // section title itself.
        const anchor = scRect.top + 6;
        const heads = els.tagNav ? Array.from(els.tagNav.querySelectorAll('.tag-group-head')) : [];
        let target = null;
        for (const head of heads) {
          const r = head.getBoundingClientRect();
          if (r.height <= 0) continue;
          if (r.top <= anchor) target = head;
          else break;
        }
        const base = target || sec;
        const offset = base.getBoundingClientRect().top - scRect.top + sc.scrollTop;
        const top = target ? offset - 2 : offset - 4;
        sc.scrollTo({ top: Math.max(0, top), behavior: reduce ? 'auto' : 'smooth' });
      });
    }
    els.addFolderBtn.addEventListener('click', () => openAddModal());

    // Multi-select / batch tags
    els.batchSelectBtn.addEventListener('click', () => setSelectMode(!ui.selectMode));
    els.folderTagBtn.addEventListener('click', openFolderTagModal);
    els.selectExitBtn.addEventListener('click', () => setSelectMode(false));
    els.selectClearBtn.addEventListener('click', () => {
      state.selectedIds.clear();
      renderGrid();
      updateSelectUI();
    });
    els.selectAllResultsBtn.addEventListener('click', toggleSelectAllResults);
    els.batchTagBtn.addEventListener('click', openBulkTagModal);

    // Search & sort
    els.searchInput.addEventListener('input', () => {
      clearTimeout(ui.searchTimer);
      ui.searchTimer = setTimeout(() => {
        state.search = els.searchInput.value;
        state.randomIds = null;
        state.visibleLimit = PAGE_SIZE;
        renderFilters();
        renderGrid();
      }, 110);
    });
    els.sortSelect.addEventListener('change', () => {
      state.sort = els.sortSelect.value;
      state.randomIds = null;
      state.visibleLimit = PAGE_SIZE;
      renderFilters();
      renderGrid();
    });

    // Active filter chips
    els.activeFilters.addEventListener('click', (e) => {
      if (e.target.closest('[data-random-exit]')) {
        exitRandomMode();
        return;
      }
      const removeTag = e.target.closest('[data-remove-tag]');
      if (removeTag) {
        state.activeTags.delete(Number(removeTag.dataset.removeTag));
        state.randomIds = null;
        state.visibleLimit = PAGE_SIZE;
        renderSidebar();
        renderFilters();
        renderGrid();
        return;
      }
      if (e.target.closest('[data-clear-search]')) {
        clearSearch();
        return;
      }
      if (e.target.closest('[data-clear-filters]')) clearFilters();
    });

    // Grid
    els.grid.addEventListener('click', (e) => {
      const card = e.target.closest('.card');
      if (!card) return;
      const id = Number(card.dataset.id);
      if (ui.selectMode) {
        e.preventDefault();
        toggleSelectId(id);
        return;
      }
      const actionEl = e.target.closest('[data-action]');
      if (actionEl) {
        e.stopPropagation();
        const action = actionEl.dataset.action;
        if (action === 'quick-tag') openTagPopover(id, actionEl);
        else if (action === 'detail') openDetail(id);
        else if (action === 'upload-cover') pickCoverFor(id);
        return;
      }
      const tagEl = e.target.closest('.tag-pill[data-tag-id]');
      if (tagEl) {
        e.stopPropagation();
        toggleTagFilter(Number(tagEl.dataset.tagId));
        return;
      }
      openItem(id);
    });
    els.grid.addEventListener('keydown', (e) => {
      if (e.target.classList.contains('card') && (e.key === 'Enter' || e.key === ' ')) {
        e.preventDefault();
        const id = Number(e.target.dataset.id);
        if (ui.selectMode) toggleSelectId(id);
        else openItem(id);
      }
    });
    els.moreWrap.addEventListener('click', (e) => {
      if (e.target.closest('[data-more]')) {
        state.visibleLimit += PAGE_SIZE;
        renderGrid();
      }
    });

    // Empty state
    els.emptyState.addEventListener('click', (e) => {
      const addBtn = e.target.closest('[data-empty-add]');
      if (addBtn) {
        openAddModal(addBtn.dataset.emptyAdd);
        return;
      }
      if (e.target.closest('[data-clear-filters]')) clearFilters();
    });

    // Loading retry
    els.loadingState.addEventListener('click', (e) => {
      if (e.target.closest('[data-retry-load]')) {
        els.loadingState.innerHTML = '<span class="spinner spinner-lg"></span><div class="loading-title">正在重新连接…</div><div class="loading-sub">读取本地藏品与标签</div>';
        loadLibrary();
      }
    });

    // Cover file input
    els.coverFileInput.addEventListener('change', () => {
      const file = els.coverFileInput.files && els.coverFileInput.files[0];
      const id = ui.pendingCoverItemId;
      ui.pendingCoverItemId = null;
      els.coverFileInput.value = '';
      if (file && id) uploadCoverFile(id, file);
    });

    // Modal clicks
    els.modalRoot.addEventListener('click', onModalClick);
    els.modalRoot.addEventListener('keydown', onModalKeydown);
    els.modalRoot.addEventListener('input', onModalInput);
    els.modalRoot.addEventListener('change', onModalChange);
    els.modalRoot.addEventListener('focusin', (e) => {
      if (e.target && e.target.id === 'detailTagInput' && ui.modal.type === 'detail' && !ui.detailTagFocusGuard) {
        const dp = detailTagState();
        dp.open = true;
        dp.query = e.target.value;
        dp.active = 0;
        renderDetailTagResults();
      }
    });
    document.addEventListener('click', (e) => {
      if (ui.modal.type !== 'detail' || !ui.detailTagPicker || !ui.detailTagPicker.open) return;
      const path = typeof e.composedPath === 'function' ? e.composedPath() : [];
      const inside = path.some((node) => node && node.classList && node.classList.contains('detail-tag-editor'))
        || (e.target && e.target.closest && e.target.closest('.detail-tag-editor'));
      if (inside) return;
      ui.detailTagPicker.open = false;
      renderDetailTagResults();
    });
    els.modalRoot.addEventListener('compositionstart', () => { ui.composing = true; }, true);
    els.modalRoot.addEventListener('compositionend', (e) => {
      ui.composing = false;
      onModalInput({ target: e.target });
    }, true);
    if (els.tagPage) {
      els.tagPage.addEventListener('click', onModalClick);
      els.tagPage.addEventListener('keydown', onModalKeydown);
      els.tagPage.addEventListener('input', onModalInput);
      els.tagPage.addEventListener('change', onModalChange);
      els.tagPage.addEventListener('compositionstart', () => { ui.composing = true; }, true);
      els.tagPage.addEventListener('compositionend', (e) => {
        ui.composing = false;
        onModalInput({ target: e.target });
      }, true);
    }

    // Popover
    els.popoverRoot.addEventListener('click', async (e) => {
      const pop = e.target.closest('.popover');
      if (!pop) return;
      e.stopPropagation();
      if (e.target.closest('[data-pop-close]')) {
        closePopover();
        return;
      }
      const tagBtn = e.target.closest('[data-pop-tag]');
      if (tagBtn) {
        if (popoverState.itemId) await toggleItemTag(popoverState.itemId, Number(tagBtn.dataset.popTag));
        return;
      }
      if (e.target.closest('[data-pop-create]')) {
        const input = els.popoverRoot.querySelector('#popoverNewTag');
        await createTagFromPopover(input ? input.value : '');
      }
    });

    els.popoverRoot.addEventListener('change', (e) => {
      if (e.target && e.target.id === 'popoverNewGroup') popoverState.newGroup = e.target.value;
    });

    // Global click closes popover
    document.addEventListener('click', (e) => {
      if (!popoverState.itemId) return;
      if (e.target.closest('.popover') || e.target.closest('[data-action="quick-tag"]')) return;
      closePopover();
    });

    // Scrolling closes popover (its anchor may move); hide the sticky topbar
    // while scrolling down and bring it back on scroll up / near the top.
    els.main.addEventListener('scroll', handleMainScroll, { passive: true });
    if (els.topbar) {
      els.topbar.addEventListener('focusin', () => setTopbarHidden(false));
    }
    if (els.toolbar) {
      els.toolbar.addEventListener('focusin', () => setTopbarHidden(false));
    }
    window.addEventListener('resize', () => {
      if (popoverState.itemId) closePopover();
      syncTopbarHeight();
    });
    if (window.ResizeObserver && (els.topbar || els.toolbar)) {
      const headerObserver = new ResizeObserver(syncTopbarHeight);
      if (els.topbar) headerObserver.observe(els.topbar);
      if (els.toolbar) headerObserver.observe(els.toolbar);
    }
    syncTopbarHeight();

    // Keyboard shortcuts
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        if (els.confirmRoot.firstElementChild) {
          if (els.confirmRoot._cancel) els.confirmRoot._cancel();
          e.preventDefault();
          return;
        }
        if (popoverState.itemId) {
          closePopover();
          return;
        }
        if (els.modalRoot.firstElementChild) {
          closeModal();
          return;
        }
        if (ui.tagPageOpen) {
          closeTagPage();
          return;
        }
        if (ui.selectMode) {
          setSelectMode(false);
          return;
        }
        if (document.activeElement === els.searchInput) {
          if (els.searchInput.value) {
            clearSearch();
          } else {
            els.searchInput.blur();
          }
        }
        return;
      }
      if (e.key === '/' && !isEditable(e.target) && !els.modalRoot.firstElementChild && !els.confirmRoot.firstElementChild) {
        e.preventDefault();
        if (ui.tagPageOpen) {
          const tagSearch = els.tagPageBody ? els.tagPageBody.querySelector('#tagManagerSearch') : null;
          if (tagSearch) {
            tagSearch.focus();
            tagSearch.select();
          }
          return;
        }
        setTopbarHidden(false);
        ui.mainScrollAccum = 0;
        els.searchInput.focus();
        els.searchInput.select();
      }
    });

    // Heartbeat (lets browser-mode server exit after the window closes)
    const heartbeat = () => { fetch('/api/heartbeat', { method: 'POST', keepalive: true }).catch(() => {}); };
    heartbeat();
    setInterval(heartbeat, 5000);
  }

  async function onModalClick(e) {
    if (e.target.matches('[data-modal-backdrop]')) {
      closeModal();
      return;
    }
    const el = e.target.closest('[data-action]');
    const inModal = el && els.modalRoot.contains(el);
    const inTagPage = el && els.tagPage && els.tagPage.contains(el);
    if (!el || (!inModal && !inTagPage)) return;
    const action = el.dataset.action;
    const id = el.dataset.id ? Number(el.dataset.id) : null;

    switch (action) {
      case 'close-modal':
        closeModal();
        break;
      case 'pick-cat':
      case 'select-cat':
        selectAddCategory(el.dataset.catOption);
        break;
      case 'browse-folder':
        await browseFolder();
        break;
      case 'submit-source':
        await submitAddSource();
        break;
      case 'open-item':
        if (id != null) await openItem(id);
        break;
      case 'reveal-item':
        if (id != null) await revealItem(id);
        break;
      case 'detail-cover-upload':
        if (ui.modal.id != null) pickCoverFor(ui.modal.id);
        break;
      case 'detail-cover-reset':
        if (ui.modal.id != null) await resetCoverFor(ui.modal.id);
        break;
      case 'detail-cover-regenerate':
        if (ui.modal.id != null) await regenerateCoverFor(ui.modal.id);
        break;
      case 'detail-title-edit':
        startTitleEdit();
        break;
      case 'detail-title-save':
        await saveTitleEdit();
        break;
      case 'detail-title-cancel':
        refreshDetailModal();
        break;
      case 'detail-tag-remove': {
        const item = state.items.find((i) => i.id === ui.modal.id);
        if (!item) break;
        const tagId = Number(el.dataset.tagId);
        await setItemTagsDirect(item.id, (item.tag_ids || []).filter((x) => x !== tagId));
        break;
      }
      case 'detail-tag-add': {
        const item = state.items.find((i) => i.id === ui.modal.id);
        if (!item) break;
        const tagId = Number(el.dataset.tagId);
        const ok = await setItemTagsDirect(item.id, [...(item.tag_ids || []).concat((item.tag_ids || []).includes(tagId) ? [] : [tagId])]);
        if (ok) {
          const tag = state.tags.find((t) => t.id === tagId);
          if (tag) showToast(`已添加标签「${tag.name}」`, 'success', 2000);
        }
        break;
      }
      case 'detail-tag-input-add':
        await commitDetailStagedTags();
        break;
      case 'detail-tag-pick': {
        const dp = detailTagState();
        const item = state.items.find((i) => i.id === ui.modal.id);
        if (!item) break;
        const tagId = Number(el.dataset.tagId);
        const tag = state.tags.find((t) => t.id === tagId);
        if (!tag) break;
        if ((item.tag_ids || []).includes(tagId)) {
          showToast(`「${tag.name}」已经在藏品里了`, 'info', 1800);
        } else if (dp.staged.has(tagId)) {
          dp.staged.delete(tagId);
        } else {
          dp.staged.add(tagId);
        }
        dp.open = true;
        renderDetailTagStaged();
        renderDetailTagResults();
        focusDetailTagInput();
        break;
      }
      case 'detail-staged-remove': {
        const dp = detailTagState();
        dp.staged.delete(Number(el.dataset.tagId));
        renderDetailTagStaged();
        renderDetailTagResults();
        focusDetailTagInput();
        break;
      }
      case 'detail-tag-clear-staged': {
        const dp = detailTagState();
        dp.staged.clear();
        renderDetailTagStaged();
        renderDetailTagResults();
        focusDetailTagInput();
        break;
      }
      case 'detail-tag-create-new':
        await createDetailStagedTag(detailTagState().query);
        break;
      case 'copy-path':
        await copyCurrentPath();
        break;
      case 'new-tag-group': {
        if (!ui.tagModal) break;
        const input = tagPageRoot().querySelector('#newTagNameInput');
        if (input) ui.tagModal.newNameDraft = input.value;
        const group = TAG_GROUP_LABEL[el.dataset.group] ? el.dataset.group : 'act';
        ui.tagModal.newGroup = group;
        ui.tagModal.newColor = tagGroupColor(group, state.tags.filter((t) => tagGroupOf(t) === group).length);
        renderTagManagerModal({ focusNew: true });
        break;
      }
      case 'tag-filter-group': {
        if (!ui.tagModal) break;
        const input = tagPageRoot().querySelector('#newTagNameInput');
        if (input) ui.tagModal.newNameDraft = input.value;
        ui.tagModal.filterGroup = el.dataset.group || 'all';
        ui.tagModal.visibleLimit = 80;
        if (els.tagPageScroll) els.tagPageScroll.scrollTop = 0;
        renderTagManagerModal();
        break;
      }
      case 'tag-usage-filter': {
        if (!ui.tagModal) break;
        const input = tagPageRoot().querySelector('#newTagNameInput');
        if (input) ui.tagModal.newNameDraft = input.value;
        const usage = el.dataset.usage;
        ui.tagModal.usage = ['all', 'used', 'unused'].includes(usage) ? usage : 'all';
        ui.tagModal.visibleLimit = 80;
        if (els.tagPageScroll) els.tagPageScroll.scrollTop = 0;
        renderTagManagerModal();
        break;
      }
      case 'tag-manager-more': {
        if (!ui.tagModal) break;
        const input = tagPageRoot().querySelector('#newTagNameInput');
        if (input) ui.tagModal.newNameDraft = input.value;
        ui.tagModal.visibleLimit = (ui.tagModal.visibleLimit || 80) + 80;
        renderTagManagerModal();
        break;
      }
      case 'open-tag-library':
        openTagLibraryModal({ fromManager: true });
        break;
      case 'lib-retry':
        fetchTagLibrary();
        break;
      case 'lib-tab':
        if (ui.tagLibraryModal) {
          ui.tagLibraryModal.group = TAG_GROUP_LABEL[el.dataset.group] ? el.dataset.group : 'author';
          ui.tagLibraryModal.query = '';
          ui.tagLibraryModal.visibleLimit = 120;
          renderTagLibraryModal({ focusSearch: true });
        }
        break;
      case 'lib-toggle': {
        const lm = ui.tagLibraryModal;
        if (!lm) break;
        const key = el.dataset.key;
        const name = el.dataset.name || '';
        const group = el.dataset.group || key.split('::')[0];
        if (existingTagKeys().has(`${group}::${name.toLowerCase()}`)) {
          showToast(`「${TAG_GROUP_LABEL[group] || ''}」里已经有标签「${name}」了`, 'info', 2400);
          break;
        }
        if (lm.selected.has(key)) lm.selected.delete(key);
        else lm.selected.add(key);
        updateLibSelectionUI();
        break;
      }
      case 'lib-more':
        if (ui.tagLibraryModal) {
          ui.tagLibraryModal.visibleLimit = (ui.tagLibraryModal.visibleLimit || 120) + 120;
          renderTagLibraryModal();
        }
        break;
      case 'lib-select-group':
        toggleLibGroupAll();
        break;
      case 'lib-select-all':
        toggleLibSelectAll();
        break;
      case 'lib-import':
        await importLibraryTags();
        break;
      case 'folder-toggle-expand': {
        const fm = ui.folderTagModal;
        if (!fm) break;
        const key = el.dataset.key;
        if (fm.expanded.has(key)) fm.expanded.delete(key);
        else fm.expanded.add(key);
        renderFolderTree();
        break;
      }
      case 'folder-toggle-select':
        toggleFolderNode(el.dataset.key);
        break;
      case 'folder-clear-items': {
        const fm = ui.folderTagModal;
        if (!fm) break;
        fm.selectedItemIds.clear();
        renderFolderTree();
        break;
      }
      case 'folder-clear-tags': {
        const fm = ui.folderTagModal;
        if (!fm) break;
        fm.selectedTagIds.clear();
        updateFolderTagSelectionUI();
        break;
      }
      case 'folder-cat-tab': {
        const fm = ui.folderTagModal;
        if (!fm) break;
        fm.category = ['all', 'video', 'comic', 'game', 'novel'].includes(el.dataset.cat) ? el.dataset.cat : 'all';
        els.modalRoot.querySelectorAll('.folder-cat-tabs .level-tab').forEach((b) => {
          const on = b.dataset.cat === fm.category;
          b.classList.toggle('active', on);
          b.setAttribute('aria-selected', on ? 'true' : 'false');
        });
        renderFolderTree();
        break;
      }
      case 'folder-tag-tab': {
        const fm = ui.folderTagModal;
        if (!fm) break;
        fm.tagGroup = el.dataset.group === 'all' || TAG_GROUP_LABEL[el.dataset.group] ? el.dataset.group : 'all';
        fm.tagLimit = 60;
        els.modalRoot.querySelectorAll('.folder-tag-tabs .level-tab').forEach((b) => {
          const on = b.dataset.group === fm.tagGroup;
          b.classList.toggle('active', on);
          b.setAttribute('aria-selected', on ? 'true' : 'false');
        });
        renderFolderTagPicker();
        break;
      }
      case 'folder-tag-toggle':
        toggleFolderTag(Number(el.dataset.tagId));
        break;
      case 'folder-existing-toggle':
        toggleFolderTag(Number(el.dataset.tagId));
        break;
      case 'folder-existing-more': {
        const fm = ui.folderTagModal;
        if (!fm) break;
        fm.existingExpanded = !fm.existingExpanded;
        renderFolderExistingTags();
        break;
      }
      case 'folder-tag-more': {
        const fm = ui.folderTagModal;
        if (!fm) break;
        fm.tagLimit = (fm.tagLimit || 60) + 60;
        renderFolderTagPicker();
        break;
      }
      case 'folder-new-group': {
        const fm = ui.folderTagModal;
        if (!fm) break;
        const group = TAG_GROUP_LABEL[el.dataset.group] ? el.dataset.group : 'act';
        const input = els.modalRoot.querySelector('#folderNewTagName');
        fm.newName = input ? input.value : fm.newName;
        fm.newGroup = group;
        els.modalRoot.querySelectorAll('#folderNewGroups .group-pill').forEach((b) => {
          const on = b.dataset.group === group;
          b.classList.toggle('active', on);
          b.setAttribute('aria-checked', on ? 'true' : 'false');
        });
        if (input) {
          input.placeholder = `输入新${TAG_GROUP_LABEL[group]}标签名称，回车创建…`;
          if (!input.value.trim()) input.focus();
        }
        break;
      }
      case 'folder-create-tag':
        await createFolderTagInline();
        break;
      case 'folder-apply':
        await applyFolderTagging('add');
        break;
      case 'folder-remove':
        await applyFolderTagging('remove');
        break;
      case 'bulk-tab': {
        const bm = ui.bulkTagModal;
        if (!bm) break;
        const input = els.modalRoot.querySelector('#bulkNewTagName');
        if (input) bm.newName = input.value;
        bm.group = el.dataset.group || 'all';
        bm.query = '';
        bm.limit = 120;
        renderBulkTagModal({ focusSearch: true });
        break;
      }
      case 'bulk-more': {
        const bm = ui.bulkTagModal;
        if (!bm) break;
        const input = els.modalRoot.querySelector('#bulkNewTagName');
        if (input) bm.newName = input.value;
        bm.limit = (bm.limit || 120) + 120;
        renderBulkTagModal();
        break;
      }
      case 'bulk-toggle':
      case 'bulk-unselect':
        toggleBulkTag(Number(el.dataset.tagId));
        break;
      case 'bulk-clear-selected': {
        const bm = ui.bulkTagModal;
        if (!bm) break;
        bm.selected.clear();
        renderBulkTagModal({ focusSearch: true });
        break;
      }
      case 'bulk-new-group': {
        const bm = ui.bulkTagModal;
        if (!bm) break;
        bm.newGroup = TAG_GROUP_LABEL[el.dataset.group] ? el.dataset.group : 'act';
        els.modalRoot.querySelectorAll('[data-action="bulk-new-group"]').forEach((b) => {
          b.classList.toggle('active', b.dataset.group === bm.newGroup);
        });
        const input = els.modalRoot.querySelector('#bulkNewTagName');
        if (input) {
          bm.newName = input.value;
          input.placeholder = `输入新${TAG_GROUP_LABEL[bm.newGroup]}标签名称，回车创建…`;
          input.focus();
        }
        break;
      }
      case 'bulk-create':
        await createTagInBulkModal();
        break;
      case 'bulk-confirm':
        await confirmBulkTags('add');
        break;
      case 'bulk-remove':
        await confirmBulkTags('remove');
        break;
      case 'new-tag-color': {
        if (!ui.tagModal) break;
        const input = tagPageRoot().querySelector('#newTagNameInput');
        if (input) ui.tagModal.newNameDraft = input.value;
        ui.tagModal.newColor = el.dataset.color;
        renderTagManagerModal({ focusNew: true });
        break;
      }
      case 'create-tag':
        await createTagFromManager();
        break;
      case 'edit-tag': {
        const tagId = Number(el.dataset.tagId);
        const tag = state.tags.find((t) => t.id === tagId);
        if (!tag || !ui.tagModal) break;
        ui.tagModal.editingId = tagId;
        ui.tagModal.editingName = tag.name;
        ui.tagModal.paletteFor = null;
        renderTagManagerModal();
        break;
      }
      case 'save-tag-edit':
        await saveTagEdit();
        break;
      case 'cancel-tag-edit':
        if (ui.tagModal) { ui.tagModal.editingId = null; ui.tagModal.editingName = ''; }
        renderTagManagerModal();
        break;
      case 'delete-tag':
        await deleteTag(Number(el.dataset.tagId));
        break;
      case 'toggle-tag-palette': {
        if (!ui.tagModal) break;
        const tagId = Number(el.dataset.tagId);
        const input = tagPageRoot().querySelector('#newTagNameInput');
        if (input) ui.tagModal.newNameDraft = input.value;
        ui.tagModal.paletteFor = ui.tagModal.paletteFor === tagId ? null : tagId;
        renderTagManagerModal();
        break;
      }
      case 'set-tag-color': {
        if (!ui.tagModal) break;
        const tagId = Number(el.dataset.tagId);
        const color = el.dataset.color;
        try {
          await api(`/api/tags/${tagId}`, { method: 'PATCH', body: { color } });
          ui.tagModal.paletteFor = null;
          await loadLibrary({ silent: true });
          renderTagManagerModal();
        } catch (err) {
          showToast(err.message || '更换颜色失败', 'error');
        }
        break;
      }
      case 'rescan-source':
        await rescanSource(Number(el.dataset.id));
        break;
      case 'delete-source':
        await deleteSource(Number(el.dataset.id));
        break;
      case 'open-add-from-sources':
        openAddModal();
        break;
      default:
        break;
    }
  }

  function onModalKeydown(e) {
    const t = e.target;
    if (t.id === 'sourcePathInput' && e.key === 'Enter') {
      e.preventDefault();
      submitAddSource();
      return;
    }
    if (t.id === 'detailTagInput') {
      if (e.isComposing || e.keyCode === 229) return;
      const dp = detailTagState();
      if (e.key === 'Enter') {
        e.preventDefault();
        handleDetailTagEnter();
      } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        dp.open = true;
        const item = state.items.find((i) => i.id === ui.modal.id);
        if (item) {
          const n = computeDetailTagResults(dp, item).results.length;
          if (n) dp.active = (dp.active + (e.key === 'ArrowDown' ? 1 : -1) + n) % n;
        }
        renderDetailTagResults();
      } else if (e.key === 'Escape' && dp.open) {
        e.preventDefault();
        e.stopPropagation();
        dp.open = false;
        renderDetailTagResults();
      }
      return;
    }
    if (t.id === 'titleEditInput') {
      if (e.key === 'Enter') {
        e.preventDefault();
        saveTitleEdit();
      } else if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        refreshDetailModal();
      }
      return;
    }
    if (t.classList.contains('tag-edit-input')) {
      if (e.key === 'Enter') {
        e.preventDefault();
        saveTagEdit();
      } else if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        if (ui.tagModal) { ui.tagModal.editingId = null; ui.tagModal.editingName = ''; }
        renderTagManagerModal();
      }
      return;
    }
    if (t.id === 'newTagNameInput' && e.key === 'Enter') {
      e.preventDefault();
      createTagFromManager();
    }
    if (t.id === 'bulkNewTagName' && e.key === 'Enter') {
      e.preventDefault();
      createTagInBulkModal();
    }
    if (t.id === 'folderNewTagName' && e.key === 'Enter') {
      e.preventDefault();
      createFolderTagInline();
    }
  }

  function onModalChange(e) {
    const t = e.target;
    if (t.id === 'detailTagGroup') {
      ui.detailNewGroup = TAG_GROUP_LABEL[t.value] ? t.value : 'act';
      const dp = detailTagState();
      const item = state.items.find((i) => i.id === ui.modal.id);
      if (item && dp.open) {
        dp.active = 0;
        renderDetailTagResults();
      }
      return;
    }
    if (t.classList && t.classList.contains('tag-group-select') && t.dataset.action === 'set-tag-group') {
      const tagId = Number(t.dataset.tagId);
      const group = TAG_GROUP_LABEL[t.value] ? t.value : 'act';
      (async () => {
        try {
          await api(`/api/tags/${tagId}`, { method: 'PATCH', body: { group } });
          await loadLibrary({ silent: true });
          if (ui.tagPageOpen) renderTagManagerModal();
          showToast(`已移动到「${TAG_GROUP_LABEL[group]}」层级`, 'success', 2000);
        } catch (err) {
          showToast(err.message || '切换标签层级失败', 'error');
          if (ui.tagPageOpen) renderTagManagerModal();
        }
      })();
    }
  }

  function onModalInput(e) {
    if (ui.composing) return;
    const t = e.target;
    if (t.id === 'detailTagInput' && ui.modal.type === 'detail') {
      const dp = detailTagState();
      dp.query = t.value;
      dp.open = true;
      dp.active = 0;
      renderDetailTagResults();
      return;
    }
    if (t.id === 'folderSearch' && ui.folderTagModal) {
      ui.folderTagModal.query = t.value;
      renderFolderTree();
      return;
    }
    if (t.id === 'folderTagSearch' && ui.folderTagModal) {
      ui.folderTagModal.tagQuery = t.value;
      ui.folderTagModal.tagLimit = 60;
      renderFolderTagPicker();
      return;
    }
    if (t.id === 'folderNewTagName' && ui.folderTagModal) {
      ui.folderTagModal.newName = t.value;
      return;
    }
    if (t.id === 'bulkTagSearch' && ui.bulkTagModal) {
      ui.bulkTagModal.query = t.value;
      ui.bulkTagModal.limit = 120;
      const n = els.modalRoot.querySelector('#bulkNewTagName');
      if (n) ui.bulkTagModal.newName = n.value;
      renderBulkTagModal({ focusSearch: true });
      return;
    }
    if (t.id === 'bulkNewTagName' && ui.bulkTagModal) {
      ui.bulkTagModal.newName = t.value;
      return;
    }
    if (t.id === 'tagLibSearch' && ui.tagLibraryModal) {
      ui.tagLibraryModal.query = t.value;
      ui.tagLibraryModal.visibleLimit = 120;
      renderTagLibraryModal({ focusSearch: true });
      return;
    }
    if (t.id === 'tagManagerSearch' && ui.tagModal) {
      ui.tagModal.query = t.value;
      ui.tagModal.visibleLimit = 80;
      const n = tagPageRoot().querySelector('#newTagNameInput');
      if (n) ui.tagModal.newNameDraft = n.value;
      if (els.tagPageScroll) els.tagPageScroll.scrollTop = 0;
      renderTagManagerModal({ focusSearch: true });
      return;
    }
    if (!ui.tagModal) return;
    if (t.id === 'newTagNameInput') ui.tagModal.newNameDraft = t.value;
    else if (t.classList.contains('tag-edit-input')) ui.tagModal.editingName = t.value;
  }

  function setTopbarHidden(hidden) {
    hidden = !!hidden;
    if (ui.topbarHidden === hidden) return;
    ui.topbarHidden = hidden;
    els.main.classList.toggle('topbar-hidden', hidden);
    if (els.topbar) els.topbar.inert = hidden;
    if (els.toolbar) els.toolbar.inert = hidden;
  }

  function handleMainScroll() {
    if (popoverState.itemId) closePopover();
    const y = els.main.scrollTop || 0;
    const dy = y - (ui.mainScrollLastY || 0);
    if (Math.abs(dy) < 0.5) return;
    if (ui.scrollLockUntil && performance.now() < ui.scrollLockUntil) {
      // Scroll anchoring from showing/hiding the select bar must not toggle
      // the auto-hiding header.
      ui.mainScrollLastY = y;
      ui.mainScrollAccum = 0;
      return;
    }
    ui.mainScrollLastY = y;
    if (y <= 10) {
      ui.mainScrollAccum = 0;
      setTopbarHidden(false);
      return;
    }
    if (dy > 0) {
      ui.mainScrollAccum = Math.max(0, ui.mainScrollAccum || 0) + dy;
      if (ui.mainScrollAccum > 24) {
        setTopbarHidden(true);
        ui.mainScrollAccum = 0;
      }
    } else {
      ui.mainScrollAccum = Math.min(0, ui.mainScrollAccum || 0) + dy;
      if (ui.mainScrollAccum < -16) {
        setTopbarHidden(false);
        ui.mainScrollAccum = 0;
      }
    }
  }

  function syncTopbarHeight() {
    if (els.topbar) {
      const h = els.topbar.getBoundingClientRect().height || 0;
      if (h > 0) document.documentElement.style.setProperty('--topbar-h', `${Math.round(h)}px`);
    }
    if (els.toolbar) {
      const h = els.toolbar.getBoundingClientRect().height || 0;
      if (h > 0) document.documentElement.style.setProperty('--toolbar-h', `${Math.round(h)}px`);
    }
  }

  // ==========================================================================
  // Boot
  // ==========================================================================
  function showBookmarkNotice() {
    try {
      const params = new URLSearchParams(window.location.search);
      const status = params.get('bookmark');
      if (!status) return;
      window.history.replaceState(null, '', window.location.pathname + window.location.hash);
      setTimeout(() => {
        if (status === 'added') {
          showToast('已把「閉じた恋の瞳」加入 Chrome 收藏夹栏，以后直接点书签就能打开', 'success', 5200);
        } else if (status === 'renamed') {
          showToast('已把 Chrome 收藏夹栏里的书签名称更新为「閉じた恋の瞳」', 'success', 4600);
        } else if (status === 'pending') {
          showToast('已把「閉じた恋の瞳」写入 Chrome 收藏夹栏；Chrome 正开着，重启一次 Chrome 后就能在书签栏看到', 'info', 6500);
        }
      }, 450);
    } catch (_err) {}
  }

  async function init() {
    bindEvents();
    await loadLibrary();
    if (els.loadingState && state.loaded) els.loadingState.hidden = true;
    syncTopbarHeight();
    showBookmarkNotice();
  }

  init();
})();
