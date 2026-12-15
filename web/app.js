/* ==========================================================================
   《十万个为什么》1982年版·14册全集 现代化阅读器 — Application Logic
   Pure static chunked architecture (catalog.json + lazy volumes/<id>.json)
   + 14-volume bookshelf home page + full localStorage reading progress
   + instant client-side Hanyu Pinyin + optional FastAPI original-scan support
   ========================================================================== */

(function () {
  "use strict";

  const FONT_STEPS = [17, 19, 21, 24, 27];
  const NOTE_MODES = [
    { key: "layered", label: "注记:分层", active: true },
    { key: "guide", label: "注记:导读", active: true },
    { key: "off", label: "注记:关闭", active: false },
  ];

  // Official 1980/1982 publisher discipline sequence from original《编者的话》
  const ORIGINAL_VOLUME_ORDER = [
    "math_1",
    "physics_1",
    "physics_2",
    "chemistry_1",
    "chemistry_2",
    "astronomy_1",
    "meteorology_1",
    "geology_1",
    "animal_1",
    "animal_2",
    "plant_1",
    "plant_2",
    "medicine_1",
    "medicine_2",
  ];

  const STORAGE_KEYS = {
    STATE: "shiwan_state_v2",
    PREFS: "shiwan_prefs_v1",
    PROGRESS: "shiwan_progress_v1",
  };

  const state = {
    catalog: null,
    volumeCache: new Map(), // volId -> { volumeId, title, articles: {} }
    hasScanApi: false,
    view: "home", // "home" | "reader"
    volumeId: null,
    articleId: null,
    scrollY: 0,
    pinyinOn: false,
    fontStepIdx: 2, // 21px default
    noteModeIdx: 0, // layered default
    kidsOn: false,
    sidebarOpen: false,
    searchQuery: "",
    searchScope: "volume", // "volume" | "all"
    homeSearchQuery: "",
    jumpHistory: [],
    progress: {
      readIds: {}, // { [artId]: timestamp }
      volLast: {}, // { [volId]: { artId, title, page, ts } }
      recent: [], // [{ volId, volumeTitle, artId, title, page, ts }]
    },
  };

  const $ = (id) => document.getElementById(id);

  function escapeHtml(str) {
    return String(str || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function showToast(msg) {
    const el = $("toast");
    el.textContent = msg;
    el.classList.add("show");
    clearTimeout(showToast._timer);
    showToast._timer = setTimeout(() => el.classList.remove("show"), 2400);
  }

  function formatRelativeTime(ts) {
    if (!ts) return "";
    const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
    if (diffSec < 60) return "刚刚";
    if (diffSec < 3600) return `${Math.floor(diffSec / 60)} 分钟前`;
    if (diffSec < 86400) return `${Math.floor(diffSec / 3600)} 小时前`;
    const days = Math.floor(diffSec / 86400);
    if (days < 30) return `${days} 天前`;
    const d = new Date(ts);
    return `${d.getMonth() + 1}月${d.getDate()}日`;
  }

  function coverUrl(coverPath) {
    if (!coverPath) return "";
    return coverPath.startsWith("./") || coverPath.startsWith("/") ? coverPath : `./${coverPath}`;
  }

  // ---------- LocalStorage Persistence ----------
  function readJsonStorage(key) {
    try {
      const raw = localStorage.getItem(key);
      return raw ? JSON.parse(raw) : null;
    } catch (_) {
      return null;
    }
  }

  function writeJsonStorage(key, val) {
    try {
      localStorage.setItem(key, JSON.stringify(val));
    } catch (_) {}
  }

  function saveViewState() {
    writeJsonStorage(STORAGE_KEYS.STATE, {
      view: state.view,
      vol: state.volumeId,
      art: state.articleId,
      scrollY: state.scrollY || 0,
      updatedAt: Date.now(),
    });
  }

  function savePrefs() {
    writeJsonStorage(STORAGE_KEYS.PREFS, {
      pinyinOn: state.pinyinOn,
      fontStepIdx: state.fontStepIdx,
      noteModeIdx: state.noteModeIdx,
      kidsOn: state.kidsOn,
    });
  }

  function saveProgress() {
    writeJsonStorage(STORAGE_KEYS.PROGRESS, state.progress);
  }

  function loadPersistedPrefs() {
    const saved = readJsonStorage(STORAGE_KEYS.PREFS);
    if (!saved || typeof saved !== "object") return;
    if (typeof saved.pinyinOn === "boolean") state.pinyinOn = saved.pinyinOn;
    if (typeof saved.fontStepIdx === "number" && saved.fontStepIdx >= 0 && saved.fontStepIdx < FONT_STEPS.length) {
      state.fontStepIdx = saved.fontStepIdx;
    }
    if (typeof saved.noteModeIdx === "number" && saved.noteModeIdx >= 0 && saved.noteModeIdx < NOTE_MODES.length) {
      state.noteModeIdx = saved.noteModeIdx;
    }
    if (typeof saved.kidsOn === "boolean") state.kidsOn = saved.kidsOn;
  }

  function loadPersistedProgress() {
    const saved = readJsonStorage(STORAGE_KEYS.PROGRESS);
    if (!saved || typeof saved !== "object") return;
    state.progress = {
      readIds: saved.readIds && typeof saved.readIds === "object" ? saved.readIds : {},
      volLast: saved.volLast && typeof saved.volLast === "object" ? saved.volLast : {},
      recent: Array.isArray(saved.recent) ? saved.recent.slice(0, 12) : [],
    };
  }

  function recordArticleProgress(vol, art) {
    if (!vol || !art) return;
    const now = Date.now();
    state.progress.readIds[art.id] = now;
    state.progress.volLast[vol.id] = {
      artId: art.id,
      title: art.title,
      page: art.startPage,
      ts: now,
    };
    const filtered = state.progress.recent.filter((r) => r.artId !== art.id);
    filtered.unshift({
      volId: vol.id,
      volumeTitle: vol.title,
      artId: art.id,
      title: art.title,
      page: art.startPage,
      ts: now,
    });
    state.progress.recent = filtered.slice(0, 12);
    saveProgress();
  }

  function syncToolbarControlsUI() {
    document.body.classList.toggle("pinyin-on", state.pinyinOn);
    $("pinyinBtn").classList.toggle("active", state.pinyinOn);
    $("pinyinBtn").setAttribute("aria-pressed", String(state.pinyinOn));

    applyFontSize(false);

    const mode = NOTE_MODES[state.noteModeIdx];
    const notesBtn = $("notesBtn");
    notesBtn.textContent = mode.label;
    notesBtn.classList.toggle("active", mode.active);

    $("kidsBtn").classList.toggle("active", state.kidsOn);
    $("kidsBtn").setAttribute("aria-pressed", String(state.kidsOn));
  }

  // ---------- Volume Data Helpers ----------
  function hasVolume(volId) {
    return !!state.catalog && state.catalog.volumes.some((v) => v.id === volId);
  }

  function getVolumeMeta(volId) {
    return state.catalog.volumes.find((v) => v.id === volId) || state.catalog.volumes[0];
  }

  async function ensureVolumeLoaded(volId) {
    if (state.volumeCache.has(volId)) return state.volumeCache.get(volId);
    const resp = await fetch(`./data/volumes/${volId}.json?v=20261215e`);
    if (!resp.ok) throw new Error(`无法加载分册数据：${volId}`);
    const vdata = await resp.json();
    state.volumeCache.set(volId, vdata);
    return vdata;
  }

  function getLoadedArticle(volId, artId) {
    const vd = state.volumeCache.get(volId);
    if (!vd || !vd.articles) return null;
    return vd.articles[artId] || null;
  }

  function getVolumeArticlesList(volId) {
    const vd = state.volumeCache.get(volId);
    if (!vd || !vd.articles) return [];
    return Object.values(vd.articles).sort((a, b) => (a.num || 0) - (b.num || 0) || a.startPage - b.startPage);
  }

  function countVolumeRead(vol) {
    if (!vol || !vol.toc) return 0;
    const readIds = state.progress.readIds;
    let count = 0;
    for (let i = 0; i < vol.toc.length; i++) {
      if (readIds[vol.toc[i].id]) count++;
    }
    return count;
  }

  // ---------- View Switching (Home <-> Reader) ----------
  function showHomeView() {
    if (state.view === "reader") {
      state.scrollY = Math.round(window.scrollY || 0);
    }
    state.view = "home";
    document.body.classList.remove("view-reader");
    document.body.classList.add("view-home");
    setSidebarOpen(false);
    closeVolumePopover();
    hideTermPopover();
    document.title = "十万个为什么（1982年版·14册全集）· 现代化电子阅读器";
    saveViewState();
    renderHomePage();
    window.scrollTo({ top: 0, behavior: "instant" });
  }

  function showReaderView() {
    state.view = "reader";
    document.body.classList.remove("view-home");
    document.body.classList.add("view-reader");
  }

  // ---------- Home Page Rendering ----------
  function getResumeTarget() {
    if (state.progress.recent.length > 0) {
      const top = state.progress.recent[0];
      if (hasVolume(top.volId)) return top;
    }
    if (state.volumeId && state.articleId && hasVolume(state.volumeId)) {
      const vol = getVolumeMeta(state.volumeId);
      const entry = vol.toc.find((t) => t.id === state.articleId);
      if (entry) {
        return {
          volId: vol.id,
          volumeTitle: vol.title,
          artId: entry.id,
          title: entry.title,
          page: entry.page,
          ts: 0,
        };
      }
    }
    return null;
  }

  function resumeReading() {
    const target = getResumeTarget();
    if (!target) return;
    const shouldRestoreScroll =
      target.volId === state.volumeId && target.artId === state.articleId && state.scrollY > 0;
    openArticle(target.volId, target.artId, false, shouldRestoreScroll ? state.scrollY : 0);
  }

  function renderHomePage() {
    const heroEl = document.querySelector(".home-hero");
    const continueCard = $("continueCard");
    const continueTopBtn = $("homeContinueTopBtn");
    const resume = getResumeTarget();

    if (resume) {
      const vol = getVolumeMeta(resume.volId);
      heroEl.classList.remove("no-continue");
      continueCard.style.display = "flex";
      continueTopBtn.style.display = "inline-flex";
      continueTopBtn.textContent = `继续阅读 · ${vol.title}`;

      continueCard.innerHTML = `
        <div class="continue-card-top">
          <span class="continue-badge">上次阅读进度</span>
          <span class="continue-time">${escapeHtml(formatRelativeTime(resume.ts) || "已自动保存")}</span>
        </div>
        <div class="continue-card-body">
          <img class="continue-cover" src="${coverUrl(vol.cover)}" alt="${escapeHtml(vol.title)}封面" />
          <div class="continue-info">
            <div class="continue-vol">《${escapeHtml(vol.title)}》</div>
            <h3 class="continue-title">${escapeHtml(resume.title)}</h3>
            <div class="continue-page">原书第 ${resume.page} 页</div>
          </div>
        </div>
        <button id="continueReadBtn" class="continue-btn">继续阅读 →</button>
      `;
      $("continueReadBtn").addEventListener("click", resumeReading);
    } else {
      heroEl.classList.add("no-continue");
      continueCard.style.display = "none";
      continueTopBtn.style.display = "none";
    }

    // Overall progress summary
    const totalRead = Object.keys(state.progress.readIds).length;
    const touchedVols = state.catalog.volumes.filter((v) => countVolumeRead(v) > 0).length;
    if (totalRead > 0) {
      $("homeProgressSummary").textContent =
        `已读 ${totalRead} / ${state.catalog.totalArticles} 篇 · 涉猎 ${touchedVols} / ${state.catalog.totalVolumes} 册 · 按原版学科顺序排列`;
    } else {
      $("homeProgressSummary").textContent =
        `全套 ${state.catalog.totalVolumes} 册 · 共 ${state.catalog.totalArticles} 篇 · 按 1980/1982 原版学科顺序排列`;
    }

    // 14-Volume Visual Bookshelf
    const shelfEl = $("homeBookshelf");
    shelfEl.innerHTML = state.catalog.volumes
      .map((v, idx) => {
        const readCount = countVolumeRead(v);
        const total = v.toc.length || 1;
        const pct = readCount > 0 ? Math.max(6, Math.min(100, Math.round((readCount / total) * 100))) : 0;
        const vLast = state.progress.volLast[v.id];
        const metaText =
          readCount > 0
            ? `已读 ${readCount} / ${total} 篇`
            : `共 ${total} 篇 · ${v.totalBookPages} 页`;

        return `
          <button class="book-card" data-vol="${v.id}" aria-label="打开${escapeHtml(v.title)}">
            <div class="book-cover-wrap">
              <img src="${coverUrl(v.cover)}" alt="《十万个为什么·${escapeHtml(v.title)}》1982年版封面" loading="lazy" />
              <span class="book-num-tag">第 ${idx + 1} 册</span>
              ${vLast ? `<span class="book-resume-tag">续读 P.${vLast.page}</span>` : ""}
            </div>
            <div class="book-card-info">
              <div class="book-card-title-row">
                <span class="book-card-title">${escapeHtml(v.title)}</span>
                <span class="book-card-cat">${escapeHtml(v.category)}</span>
              </div>
              <div class="book-card-meta">${metaText}</div>
              ${vLast ? `<div class="book-card-last">上次：${escapeHtml(vLast.title)}</div>` : ""}
              <div class="book-progress-track">
                <div class="book-progress-bar">
                  <div class="book-progress-fill" style="width:${pct}%;"></div>
                </div>
              </div>
            </div>
          </button>
        `;
      })
      .join("");

    shelfEl.querySelectorAll(".book-card").forEach((card) => {
      card.addEventListener("click", () => openVolumeSmart(card.dataset.vol));
    });

    // Recent Reading Strip
    const recentSec = $("recentSection");
    const recentList = $("recentList");
    if (state.progress.recent.length > 0) {
      recentSec.style.display = "block";
      recentList.innerHTML = state.progress.recent
        .slice(0, 8)
        .map((r) => `
          <button class="recent-card" data-vol="${escapeHtml(r.volId)}" data-art="${escapeHtml(r.artId)}">
            <div class="recent-card-top">
              <span>《${escapeHtml(r.volumeTitle)}》</span>
              <span class="recent-card-time">${escapeHtml(formatRelativeTime(r.ts))}</span>
            </div>
            <div class="recent-card-title">${escapeHtml(r.title)}</div>
            <div class="recent-card-page">原书第 ${r.page} 页</div>
          </button>
        `)
        .join("");

      recentList.querySelectorAll(".recent-card").forEach((btn) => {
        btn.addEventListener("click", () => {
          const isSameLast =
            btn.dataset.vol === state.volumeId && btn.dataset.art === state.articleId && state.scrollY > 0;
          openArticle(btn.dataset.vol, btn.dataset.art, false, isSameLast ? state.scrollY : 0);
        });
      });
    } else {
      recentSec.style.display = "none";
    }

    // Re-render search results if query is active
    renderHomeSearch(state.homeSearchQuery);
  }

  function renderHomeSearch(rawQuery) {
    state.homeSearchQuery = rawQuery || "";
    const q = state.homeSearchQuery.trim().toLowerCase();
    const clearBtn = $("homeSearchClear");
    const box = $("homeSearchResults");

    clearBtn.style.display = q ? "inline-flex" : "none";
    if (!q) {
      box.style.display = "none";
      box.innerHTML = "";
      return;
    }

    const idxList = state.catalog.searchIndex || [];
    const matches = idxList.filter(
      (it) =>
        it.t.toLowerCase().includes(q) ||
        it.vt.toLowerCase().includes(q) ||
        (it.s && it.s.toLowerCase().includes(q)) ||
        (it.c && it.c.some((c) => c.toLowerCase().includes(q)))
    );

    box.style.display = "block";
    if (!matches.length) {
      box.innerHTML = `
        <div class="home-search-head">
          <h3>全套检索结果</h3>
          <span>0 篇匹配</span>
        </div>
        <div style="padding:18px 8px; text-align:center; color:var(--text-muted); font-size:14px;">
          未在全套 14 册中找到与「${escapeHtml(state.homeSearchQuery.trim())}」相关的篇目，请尝试更换关键词。
        </div>
      `;
      return;
    }

    const shown = matches.slice(0, 48);
    box.innerHTML = `
      <div class="home-search-head">
        <h3>「${escapeHtml(state.homeSearchQuery.trim())}」的全套检索结果</h3>
        <span>共找到 ${matches.length} 篇${matches.length > shown.length ? `（显示前 ${shown.length} 篇）` : ""}</span>
      </div>
      <div class="home-search-list">
        ${shown
          .map(
            (it) => `
          <button class="home-search-item" data-vol="${escapeHtml(it.v)}" data-art="${escapeHtml(it.id)}">
            <div class="home-search-item-meta">
              <span>《${escapeHtml(it.vt)}》</span>
              <span class="home-search-item-page">第 ${it.p} 页</span>
            </div>
            <div class="home-search-item-title">${escapeHtml(it.t)}</div>
            ${it.s ? `<div class="home-search-item-sum">${escapeHtml(it.s)}</div>` : ""}
          </button>
        `
          )
          .join("")}
      </div>
    `;

    box.querySelectorAll(".home-search-item").forEach((btn) => {
      btn.addEventListener("click", () => openArticle(btn.dataset.vol, btn.dataset.art, false, 0));
    });
  }

  async function openVolumeSmart(volId) {
    state.searchScope = "volume";
    state.searchQuery = "";
    $("tocSearchInput").value = "";
    const vLast = state.progress.volLast[volId];
    if (vLast && vLast.artId) {
      const sameAsLast = volId === state.volumeId && vLast.artId === state.articleId && state.scrollY > 0;
      await openArticle(volId, vLast.artId, false, sameAsLast ? state.scrollY : 0);
      return;
    }
    const vol = getVolumeMeta(volId);
    const firstId = vol && vol.toc && vol.toc.length ? vol.toc[0].id : "";
    await openArticle(volId, firstId, false, 0);
  }

  // ---------- Pinyin & Scientific Term Rendering ----------
  function annotateTextTokens(text) {
    if (window.ShiwanPinyin && typeof window.ShiwanPinyin.annotatePinyin === "function") {
      return window.ShiwanPinyin.annotatePinyin(text);
    }
    return Array.from(text).map((ch) => [ch, ""]);
  }

  function renderTextHTML(text, terms, allowTerms, indentFirst) {
    if (!text) return "";
    const termSpans = [];
    if (allowTerms && terms) {
      const keys = Object.keys(terms).sort((a, b) => b.length - a.length);
      const used = new Uint8Array(text.length);
      for (const term of keys) {
        let pos = text.indexOf(term);
        while (pos !== -1) {
          let overlap = false;
          for (let k = pos; k < pos + term.length; k++) {
            if (used[k]) {
              overlap = true;
              break;
            }
          }
          if (!overlap) {
            for (let k = pos; k < pos + term.length; k++) used[k] = 1;
            termSpans.push({ start: pos, end: pos + term.length, term });
            break; // highlight first occurrence per paragraph for clean typography
          }
          pos = text.indexOf(term, pos + 1);
        }
      }
      termSpans.sort((a, b) => a.start - b.start);
    }

    if (!state.pinyinOn) {
      if (!termSpans.length) return escapeHtml(text);
      let html = "";
      let cursor = 0;
      for (const sp of termSpans) {
        if (sp.start > cursor) html += escapeHtml(text.slice(cursor, sp.start));
        html += `<span class="term-hl" data-term="${escapeHtml(sp.term)}" tabindex="0">${escapeHtml(
          text.slice(sp.start, sp.end)
        )}</span>`;
        cursor = sp.end;
      }
      if (cursor < text.length) html += escapeHtml(text.slice(cursor));
      return html;
    }

    // Pinyin ON: compute context-accurate ruby tokens on the fly via ShiwanPinyin
    const tokens = annotateTextTokens(text);
    const spanAt = new Map();
    for (const sp of termSpans) {
      for (let k = sp.start; k < sp.end; k++) spanAt.set(k, sp.term);
    }

    let out = indentFirst ? `<span class="py-indent" aria-hidden="true"></span>` : "";
    for (let i = 0; i < tokens.length; i++) {
      const [ch, py] = tokens[i];
      const term = spanAt.get(i);
      const clsExtra = term ? ` term-hl" data-term="${escapeHtml(term)}` : "";
      if (py) {
        out += `<span class="py-char${clsExtra}"><span class="py-rt">${escapeHtml(
          py
        )}</span><span class="py-rb">${escapeHtml(ch)}</span></span>`;
      } else {
        out += `<span class="py-punct">${escapeHtml(ch)}</span>`;
      }
    }
    return out;
  }

  // ---------- Render 14-Volume Bookshelf Popover (Reader Mode) ----------
  function renderVolumeGrid() {
    const grid = $("volumeGrid");
    $("bookshelfStats").textContent = `全套 ${state.catalog.totalVolumes} 册 · 共 ${state.catalog.totalArticles} 篇 · 跨学科知识互联`;

    grid.innerHTML = state.catalog.volumes
      .map((v, idx) => {
        const active = v.id === state.volumeId ? " active" : "";
        const readCount = countVolumeRead(v);
        const badgeText = readCount > 0 ? `已读 ${readCount}/${v.toc.length}` : `${v.toc.length} 篇`;
        const num = v.volNum || idx + 1;
        return `
          <button class="volume-card${active}" data-vol="${v.id}">
            <div class="volume-card-top">
              <span class="volume-card-title">${escapeHtml(v.title)}</span>
              <span class="volume-badge ready">${badgeText}</span>
            </div>
            <div class="volume-card-meta">第 ${num} 册 · ${escapeHtml(v.category)} · ${v.totalBookPages} 页</div>
          </button>
        `;
      })
      .join("");

    grid.querySelectorAll(".volume-card").forEach((btn) => {
      btn.addEventListener("click", () => {
        openVolumeSmart(btn.dataset.vol);
        closeVolumePopover();
      });
    });
  }

  // ---------- Render Left Collapsible TOC Sidebar ----------
  function renderTOC() {
    const vol = getVolumeMeta(state.volumeId);
    if (!vol) return;
    const listEl = $("tocList");
    const q = state.searchQuery.trim().toLowerCase();

    $("tocCountText").textContent = `${vol.toc.length} 篇`;
    $("scopeVolumeBtn").classList.toggle("active", state.searchScope === "volume");
    $("scopeAllBtn").classList.toggle("active", state.searchScope === "all");

    let items = [];
    if (state.searchScope === "all") {
      const idxList = state.catalog.searchIndex || [];
      items = idxList
        .filter((it) => {
          if (!q) return true;
          return (
            it.t.toLowerCase().includes(q) ||
            it.vt.toLowerCase().includes(q) ||
            (it.s && it.s.toLowerCase().includes(q)) ||
            (it.c && it.c.some((c) => c.toLowerCase().includes(q)))
          );
        })
        .slice(0, 300)
        .map((it) => ({
          id: it.id,
          volumeId: it.v,
          volumeTitle: it.vt,
          title: it.t,
          page: it.p,
        }));
    } else {
      const vd = state.volumeCache.get(vol.id);
      const artsMap = vd ? vd.articles : {};
      items = vol.toc
        .map((entry) => {
          const art = artsMap[entry.id];
          return {
            id: entry.id,
            volumeId: vol.id,
            volumeTitle: vol.title,
            title: entry.title,
            page: entry.page,
            blob: (
              entry.title +
              " " +
              (art
                ? (art.guide?.summary || "") +
                  " " +
                  (art.guide?.concepts || []).join(" ") +
                  " " +
                  art.paragraphs.map((p) => (typeof p === "string" ? p : p.text)).join(" ")
                : "")
            ).toLowerCase(),
          };
        })
        .filter((it) => !q || it.blob.includes(q));
    }

    if (!items.length) {
      listEl.innerHTML = `<div style="padding:22px 14px; text-align:center; color:var(--text-muted); font-size:13.5px;">未找到包含「${escapeHtml(
        state.searchQuery
      )}」的篇目</div>`;
      return;
    }

    const readIds = state.progress.readIds;
    listEl.innerHTML = items
      .map((it) => {
        const isActive = it.id === state.articleId && it.volumeId === state.volumeId;
        const isRead = !!readIds[it.id];
        const volTag =
          state.searchScope === "all"
            ? `<span class="toc-item-vol-tag">《${escapeHtml(it.volumeTitle)}》</span>`
            : "";
        return `
          <button class="toc-item${isActive ? " active" : ""}${isRead ? " read" : ""}" data-vol="${
          it.volumeId
        }" data-id="${it.id}" data-page="${it.page}">
            <span class="toc-item-title-wrap">
              ${volTag}
              <span>${escapeHtml(it.title)}</span>
            </span>
            <span class="toc-item-right">
              ${isRead && !isActive ? `<span class="toc-read-dot" title="已读"></span>` : ""}
              <span class="toc-item-page">${it.page}</span>
            </span>
          </button>
        `;
      })
      .join("");

    listEl.querySelectorAll(".toc-item").forEach((btn) => {
      btn.addEventListener("click", () => {
        openArticle(btn.dataset.vol, btn.dataset.id, false, 0);
        if (window.innerWidth < 1100) setSidebarOpen(false);
      });
    });
  }

  // ---------- Render Active Article ----------
  function renderArticle() {
    const vol = getVolumeMeta(state.volumeId);
    if (!vol) return;
    $("currentVolumeLabel").textContent = vol.title;
    $("totalPagesLabel").textContent = vol.totalBookPages;

    const banner = $("returnBanner");
    if (state.jumpHistory.length > 0) {
      const prev = state.jumpHistory[state.jumpHistory.length - 1];
      $("returnBannerText").textContent = `跨学科跳转 · 来自《${prev.volumeTitle} · ${prev.title}》`;
      banner.classList.add("visible");
    } else {
      banner.classList.remove("visible");
    }

    let art = getLoadedArticle(state.volumeId, state.articleId);
    if (!art) {
      const list = getVolumeArticlesList(state.volumeId);
      if (list.length) {
        art = list[0];
        state.articleId = art.id;
      } else {
        $("articleContainer").innerHTML = `<div class="undigitized-box"><h2>本册正在加载中</h2><p>请稍候或从上方书架切换其他分册。</p></div>`;
        return;
      }
    }

    $("sheetCrumb").textContent = art.title;
    $("pageInput").value = art.startPage;
    document.title = `${art.title} — 十万个为什么 · ${art.volumeTitle}`;
    $("scanCompareBtn").style.display = state.hasScanApi ? "inline-flex" : "none";

    const noteMode = NOTE_MODES[state.noteModeIdx].key;
    const showGuide = noteMode === "layered" || noteMode === "guide";
    const showInlineTerms = noteMode === "layered";
    const showModernUpdate = noteMode === "layered";

    let html = "";

    // 1. Knowledge Guide Card (知识导读)
    if (showGuide && art.guide) {
      const conceptsHtml = (art.guide.concepts || [])
        .map((c) => `<button class="concept-tag" data-concept="${escapeHtml(c)}">${escapeHtml(c)}</button>`)
        .join("");

      const relatedHtml = (art.guide.related || [])
        .map(
          (r) => `
          <button class="related-card" data-target-vol="${escapeHtml(
            r.targetVolumeId
          )}" data-target-art="${escapeHtml(r.targetArticleId)}">
            <span class="related-title">${escapeHtml(r.title)}</span>
            <span class="related-cite">${escapeHtml(r.citation)}</span>
          </button>
        `
        )
        .join("");

      html += `
        <section class="guide-card" aria-label="知识导读">
          <div class="guide-top">
            <div class="guide-title-row">
              <span class="guide-label">知识导读</span>
              <span class="guide-meta">第 ${art.num} 篇 · ${escapeHtml(art.title)}</span>
            </div>
            <span class="age-pill">${escapeHtml(art.ageBadge || "低龄友好")}</span>
          </div>
          <p class="guide-summary">${escapeHtml(art.guide.summary)}</p>
          ${
            conceptsHtml
              ? `<div class="guide-concepts"><span class="guide-concepts-label">核心概念</span>${conceptsHtml}</div>`
              : ""
          }
          ${
            relatedHtml
              ? `<div class="related-heading">延伸阅读</div><div class="related-list">${relatedHtml}</div>`
              : ""
          }
        </section>
      `;
    }

    // 2. Kids Edition Companion Panel (少儿版)
    if (state.kidsOn && art.kidsEdition) {
      const k = art.kidsEdition;
      const quizOpts = k.quiz
        ? k.quiz.options
            .map(
              (opt, idx) =>
                `<button class="kids-quiz-opt" data-idx="${idx}">${String.fromCharCode(
                  65 + idx
                )}. ${escapeHtml(opt)}</button>`
            )
            .join("")
        : "";
      html += `
        <section class="kids-panel" aria-label="少儿伴读版">
          <div class="kids-head">
            <span class="kids-head-title">少儿伴读版 · 讲给小朋友听</span>
            ${
              !state.pinyinOn
                ? `<button id="kidsQuickPinyin" class="concept-tag">一键开启拼音伴读</button>`
                : `<span class="age-pill">拼音伴读已开启</span>`
            }
          </div>
          <p class="kids-story">${escapeHtml(k.story)}</p>
          ${k.activity ? `<div class="kids-activity">${escapeHtml(k.activity)}</div>` : ""}
          ${
            k.quiz
              ? `
            <div class="kids-quiz" data-answer="${k.quiz.answerIndex}">
              <p class="kids-quiz-q">趣味小问答：${escapeHtml(k.quiz.question)}</p>
              <div class="kids-quiz-opts">${quizOpts}</div>
              <div class="kids-quiz-feedback" id="kidsQuizFeedback">${escapeHtml(k.quiz.explain)}</div>
            </div>
          `
              : ""
          }
        </section>
      `;
    }

    // 3. Title + Serif Body + Original 1982 Line-Art Illustrations
    html += `<h1 class="article-title">${renderTextHTML(art.title, null, false, false)}</h1>`;
    html += `<div class="article-body">`;

    const illMap = new Map();
    (art.illustrations || []).forEach((ill) => {
      const idx = ill.afterParagraph ?? 0;
      if (!illMap.has(idx)) illMap.set(idx, []);
      illMap.get(idx).push(ill);
    });

    (art.paragraphs || []).forEach((p, idx) => {
      const txt = typeof p === "string" ? p : p.text;
      if (txt.includes("\n")) {
        const linesHtml = txt
          .split("\n")
          .map((ln) => renderTextHTML(ln, art.terms, showInlineTerms, true))
          .join("<br />");
        html += `<p class="multiline-p">${linesHtml}</p>`;
      } else {
        html += `<p>${renderTextHTML(txt, art.terms, showInlineTerms, true)}</p>`;
      }
      if (illMap.has(idx)) {
        for (const ill of illMap.get(idx)) {
          const src =
            ill.src.startsWith("./") || ill.src.startsWith("/") || ill.src.startsWith("data:")
              ? ill.src
              : `./${ill.src}`;
          html += `
            <figure class="book-figure">
              <img src="${src}" alt="${escapeHtml(ill.caption || "原书插图")}" />
              <figcaption>${escapeHtml(ill.caption || "原书插图")}</figcaption>
            </figure>
          `;
        }
      }
    });

    html += `</div>`;

    if (art.author) {
      html += `<div class="article-author">（${escapeHtml(art.author)}）</div>`;
    }

    // 4. Modern Scientific Progress Card (1982 -> 2026)
    if (showModernUpdate && art.modernUpdate && art.modernUpdate.points?.length) {
      const mu = art.modernUpdate;
      const pts = mu.points.map((pt) => `<li>${escapeHtml(pt)}</li>`).join("");
      html += `
        <section class="modern-update-card" aria-label="现代科学进展">
          <div class="modern-update-head">
            <span class="modern-update-title">${escapeHtml(mu.title)}</span>
            <span class="modern-update-tag">${escapeHtml(mu.eraTag || "40年科学对照")}</span>
          </div>
          <ul class="modern-update-list">${pts}</ul>
        </section>
      `;
    }

    const container = $("articleContainer");
    container.innerHTML = html;

    // Bind events inside rendered article
    container.querySelectorAll(".related-card").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.jumpHistory.push({
          volumeId: art.volumeId,
          volumeTitle: art.volumeTitle,
          articleId: art.id,
          title: art.title,
        });
        openArticle(btn.dataset.targetVol, btn.dataset.targetArt, true, 0);
      });
    });

    container.querySelectorAll(".concept-tag[data-concept]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.searchScope = "all";
        state.searchQuery = btn.dataset.concept;
        $("tocSearchInput").value = state.searchQuery;
        setSidebarOpen(true);
        renderTOC();
        showToast(`已在全套 14 册中检索「${btn.dataset.concept}」`);
      });
    });

    const quickPy = $("kidsQuickPinyin");
    if (quickPy) quickPy.addEventListener("click", () => togglePinyin(true));

    const quizEl = container.querySelector(".kids-quiz");
    if (quizEl) {
      const ans = parseInt(quizEl.dataset.answer, 10);
      const fb = $("kidsQuizFeedback");
      quizEl.querySelectorAll(".kids-quiz-opt").forEach((optBtn) => {
        optBtn.addEventListener("click", () => {
          const picked = parseInt(optBtn.dataset.idx, 10);
          quizEl.querySelectorAll(".kids-quiz-opt").forEach((b) => b.classList.remove("correct", "wrong"));
          if (picked === ans) {
            optBtn.classList.add("correct");
            fb.classList.add("show");
          } else {
            optBtn.classList.add("wrong");
            showToast("再仔细想想看哦，可以回原文找找线索！");
          }
        });
      });
    }

    container.querySelectorAll(".term-hl").forEach((el) => {
      el.addEventListener("click", (e) => {
        e.stopPropagation();
        const term = el.dataset.term;
        const desc = art.terms && art.terms[term];
        if (desc) showTermPopover(el, term, desc);
      });
    });

    renderFooterNav(art);
  }

  function renderFooterNav(art) {
    const list = getVolumeArticlesList(art.volumeId);
    const idx = list.findIndex((a) => a.id === art.id);
    const prev = idx > 0 ? list[idx - 1] : null;
    const next = idx >= 0 && idx < list.length - 1 ? list[idx + 1] : null;

    $("prevPageBtn").disabled = !prev;
    $("nextPageBtn").disabled = !next;

    const nav = $("footerNav");
    nav.innerHTML = `
      ${
        prev
          ? `
        <button class="footer-nav-btn prev" data-vol="${prev.volumeId}" data-art="${prev.id}">
          <span class="footer-nav-label">← 上一篇 · 第 ${prev.startPage} 页</span>
          <span class="footer-nav-title">${escapeHtml(prev.title)}</span>
        </button>
      `
          : `<span></span>`
      }
      ${
        next
          ? `
        <button class="footer-nav-btn next" data-vol="${next.volumeId}" data-art="${next.id}">
          <span class="footer-nav-label">下一篇 · 第 ${next.startPage} 页 →</span>
          <span class="footer-nav-title">${escapeHtml(next.title)}</span>
        </button>
      `
          : ""
      }
    `;
    nav.querySelectorAll(".footer-nav-btn").forEach((btn) => {
      btn.addEventListener("click", () => openArticle(btn.dataset.vol, btn.dataset.art, false, 0));
    });
  }

  // ---------- Term Popover ----------
  function showTermPopover(anchor, term, desc) {
    const pop = $("termPopover");
    $("termPopoverTitle").textContent = term;
    $("termPopoverDesc").textContent = desc;
    pop.classList.add("show");
    const rect = anchor.getBoundingClientRect();
    const left = Math.min(window.innerWidth - 316, Math.max(12, rect.left));
    const top =
      rect.bottom + 8 + pop.offsetHeight > window.innerHeight
        ? Math.max(12, rect.top - pop.offsetHeight - 8)
        : rect.bottom + 8;
    pop.style.left = `${left}px`;
    pop.style.top = `${top}px`;
  }

  function hideTermPopover() {
    $("termPopover").classList.remove("show");
  }

  // ---------- Navigation ----------
  async function openArticle(volId, artId, isCrossJump, restoreScrollY) {
    hideTermPopover();
    if (!hasVolume(volId)) volId = state.catalog.volumes[0].id;
    try {
      await ensureVolumeLoaded(volId);
    } catch (err) {
      showToast(err.message);
      return;
    }

    const list = getVolumeArticlesList(volId);
    let art = artId ? getLoadedArticle(volId, artId) : null;
    if (!art && list.length) {
      art = list[0];
    }

    showReaderView();
    state.volumeId = volId;
    state.articleId = art ? art.id : artId;
    state.scrollY = typeof restoreScrollY === "number" && restoreScrollY > 0 ? Math.round(restoreScrollY) : 0;
    if (!isCrossJump) state.jumpHistory = [];

    if (art) {
      recordArticleProgress(getVolumeMeta(volId), art);
    }
    saveViewState();

    renderVolumeGrid();
    renderTOC();
    renderArticle();

    if (state.scrollY > 0) {
      const targetY = state.scrollY;
      requestAnimationFrame(() => {
        window.scrollTo({ top: targetY, behavior: "instant" });
        setTimeout(() => {
          if (state.view === "reader" && Math.abs(window.scrollY - targetY) > 20) {
            window.scrollTo({ top: targetY, behavior: "instant" });
          }
        }, 120);
      });
    } else {
      window.scrollTo({ top: 0, behavior: "instant" });
    }
  }

  function jumpToPage(num) {
    const vol = getVolumeMeta(state.volumeId);
    const p = Math.max(1, Math.min(vol.totalBookPages, num));
    const list = getVolumeArticlesList(vol.id);
    const exact =
      list.find((a) => p >= a.startPage && p <= a.endPage) ||
      [...list].reverse().find((a) => a.startPage <= p) ||
      list[0];
    if (exact) openArticle(vol.id, exact.id, false, 0);
  }

  // ---------- UI Toggles ----------
  function setSidebarOpen(open) {
    state.sidebarOpen = open;
    $("tocSidebar").classList.toggle("open", open);
    $("sidebarScrim").classList.toggle("open", open);
    $("tocToggleBtn").classList.toggle("active", open);
    $("tocToggleBtn").setAttribute("aria-expanded", String(open));
  }

  function closeVolumePopover() {
    $("volumePopover").classList.remove("open");
    $("volumeBtn").classList.remove("open");
    $("volumeBtn").setAttribute("aria-expanded", "false");
  }

  function toggleVolumePopover() {
    const pop = $("volumePopover");
    const willOpen = !pop.classList.contains("open");
    pop.classList.toggle("open", willOpen);
    $("volumeBtn").classList.toggle("open", willOpen);
    $("volumeBtn").setAttribute("aria-expanded", String(willOpen));
  }

  function togglePinyin(forceVal) {
    state.pinyinOn = typeof forceVal === "boolean" ? forceVal : !state.pinyinOn;
    document.body.classList.toggle("pinyin-on", state.pinyinOn);
    $("pinyinBtn").classList.toggle("active", state.pinyinOn);
    $("pinyinBtn").setAttribute("aria-pressed", String(state.pinyinOn));
    savePrefs();
    if (state.view === "reader") renderArticle();
  }

  function applyFontSize(shouldSave = true) {
    const size = FONT_STEPS[state.fontStepIdx];
    document.documentElement.style.setProperty("--reader-font-size", `${size}px`);
    $("fontSmallerBtn").disabled = state.fontStepIdx === 0;
    $("fontLargerBtn").disabled = state.fontStepIdx === FONT_STEPS.length - 1;
    if (shouldSave) savePrefs();
  }

  function cycleNoteMode() {
    state.noteModeIdx = (state.noteModeIdx + 1) % NOTE_MODES.length;
    const mode = NOTE_MODES[state.noteModeIdx];
    const btn = $("notesBtn");
    btn.textContent = mode.label;
    btn.classList.toggle("active", mode.active);
    savePrefs();
    if (state.view === "reader") renderArticle();
    showToast(`已切换为「${mode.label}」`);
  }

  function toggleKidsMode() {
    state.kidsOn = !state.kidsOn;
    $("kidsBtn").classList.toggle("active", state.kidsOn);
    $("kidsBtn").setAttribute("aria-pressed", String(state.kidsOn));
    if (state.kidsOn && state.fontStepIdx < 3) {
      state.fontStepIdx = 3;
      applyFontSize(false);
    }
    savePrefs();
    if (state.view === "reader") renderArticle();
    showToast(state.kidsOn ? "已开启少儿伴读版" : "已返回标准典藏版");
  }

  function openShareModal() {
    const art = getLoadedArticle(state.volumeId, state.articleId);
    if (!art) return;
    $("shareCardPreview").innerHTML = `
      <div class="share-card-book">《十万个为什么（1982年版）》· ${escapeHtml(art.volumeTitle)} · 第 ${art.startPage} 页</div>
      <h4 class="share-card-title">${escapeHtml(art.title)}</h4>
      <p class="share-card-quote">${escapeHtml(art.guide?.summary || "")}</p>
    `;
    $("shareModal").classList.add("open");
  }

  function openScanModal() {
    const art = getLoadedArticle(state.volumeId, state.articleId);
    if (!art || !state.hasScanApi) return;
    $("scanModalTitle").textContent = `1982 年原书扫描对照 ·《${art.volumeTitle}》第 ${art.startPage}–${art.endPage} 页`;
    const pages = [];
    for (let p = art.startPage; p <= Math.min(art.endPage, art.startPage + 4); p++) {
      pages.push(`
        <figure class="book-figure" style="margin-bottom:14px;">
          <img src="./api/scan/${art.volumeId}/${p}" alt="原书第${p}页" style="max-height:none;" />
          <figcaption>1982 年原书扫描 · 第 ${p} 页</figcaption>
        </figure>
      `);
    }
    $("scanModalBody").innerHTML = pages.join("");
    $("scanModal").classList.add("open");
  }

  // ---------- Bind Events & Boot ----------
  function bindEvents() {
    // Brand logo returns to Home Page from Reader, or scrolls to top on Home
    $("brandBtn").addEventListener("click", (e) => {
      e.stopPropagation();
      if (state.view === "reader") {
        showHomeView();
      } else {
        window.scrollTo({ top: 0, behavior: "smooth" });
      }
    });

    $("homeNavBtn").addEventListener("click", showHomeView);
    $("homeContinueTopBtn").addEventListener("click", resumeReading);
    $("prefaceBtn").addEventListener("click", () => $("prefaceModal").classList.add("open"));

    // Home search box
    $("homeSearchInput").addEventListener("input", (e) => {
      renderHomeSearch(e.target.value);
    });
    $("homeSearchClear").addEventListener("click", () => {
      $("homeSearchInput").value = "";
      renderHomeSearch("");
      $("homeSearchInput").focus();
    });

    // Clear reading history & progress
    $("clearHistoryBtn").addEventListener("click", () => {
      state.progress = { readIds: {}, volLast: {}, recent: [] };
      state.volumeId = null;
      state.articleId = null;
      state.scrollY = 0;
      saveProgress();
      saveViewState();
      renderHomePage();
      showToast("已清除本地阅读进度与记录");
    });

    // Reader controls
    $("volumeBtn").addEventListener("click", (e) => {
      e.stopPropagation();
      toggleVolumePopover();
    });
    $("tocToggleBtn").addEventListener("click", () => setSidebarOpen(!state.sidebarOpen));
    $("sidebarScrim").addEventListener("click", () => setSidebarOpen(false));

    $("pinyinBtn").addEventListener("click", () => togglePinyin());
    $("fontSmallerBtn").addEventListener("click", () => {
      if (state.fontStepIdx > 0) {
        state.fontStepIdx--;
        applyFontSize(true);
      }
    });
    $("fontLargerBtn").addEventListener("click", () => {
      if (state.fontStepIdx < FONT_STEPS.length - 1) {
        state.fontStepIdx++;
        applyFontSize(true);
      }
    });
    $("notesBtn").addEventListener("click", cycleNoteMode);
    $("kidsBtn").addEventListener("click", toggleKidsMode);
    $("printBtn").addEventListener("click", () => window.print());
    $("shareBtn").addEventListener("click", openShareModal);
    $("scanCompareBtn").addEventListener("click", openScanModal);

    $("returnPrevBtn").addEventListener("click", async () => {
      const prev = state.jumpHistory.pop();
      if (prev) {
        await openArticle(prev.volumeId, prev.articleId, true, 0);
      }
    });

    $("prevPageBtn").addEventListener("click", () => {
      const list = getVolumeArticlesList(state.volumeId);
      const idx = list.findIndex((a) => a.id === state.articleId);
      if (idx > 0) openArticle(state.volumeId, list[idx - 1].id, false, 0);
    });

    $("nextPageBtn").addEventListener("click", () => {
      const list = getVolumeArticlesList(state.volumeId);
      const idx = list.findIndex((a) => a.id === state.articleId);
      if (idx >= 0 && idx < list.length - 1) openArticle(state.volumeId, list[idx + 1].id, false, 0);
    });

    $("pageInput").addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        const n = parseInt(e.target.value, 10);
        if (!isNaN(n)) jumpToPage(n);
      }
    });

    $("tocSearchInput").addEventListener("input", (e) => {
      state.searchQuery = e.target.value;
      renderTOC();
    });

    $("scopeVolumeBtn").addEventListener("click", () => {
      state.searchScope = "volume";
      renderTOC();
    });

    $("scopeAllBtn").addEventListener("click", () => {
      state.searchScope = "all";
      renderTOC();
    });

    $("scrollToCurrentBtn").addEventListener("click", () => {
      state.searchScope = "volume";
      state.searchQuery = "";
      $("tocSearchInput").value = "";
      renderTOC();
      const active = $("tocList").querySelector(".toc-item.active");
      if (active) active.scrollIntoView({ behavior: "smooth", block: "center" });
    });

    $("copyShareTextBtn").addEventListener("click", async () => {
      const art = getLoadedArticle(state.volumeId, state.articleId);
      if (!art) return;
      const txt = `《十万个为什么（1982年版）· ${art.volumeTitle}》第 ${art.startPage} 页\n【${art.title}】\n${
        art.guide?.summary || ""
      }`;
      try {
        await navigator.clipboard.writeText(txt);
        showToast("已复制知识摘录到剪贴板");
      } catch (_) {
        showToast("摘录内容已就绪");
      }
    });

    $("copyShareLinkBtn").addEventListener("click", async () => {
      const shareUrl = `${window.location.origin}${window.location.pathname}#vol=${state.volumeId}&art=${state.articleId}`;
      try {
        await navigator.clipboard.writeText(shareUrl);
        showToast("已复制本篇阅读链接");
      } catch (_) {
        showToast(shareUrl);
      }
    });

    document.querySelectorAll("[data-close]").forEach((btn) => {
      btn.addEventListener("click", () => $(btn.dataset.close).classList.remove("open"));
    });
    document.querySelectorAll(".modal-overlay").forEach((ov) => {
      ov.addEventListener("click", (e) => {
        if (e.target === ov) ov.classList.remove("open");
      });
    });

    document.addEventListener("click", (e) => {
      if (!e.target.closest("#volumePopover") && !e.target.closest("#volumeBtn")) {
        closeVolumePopover();
      }
      if (!e.target.closest("#termPopover") && !e.target.closest(".term-hl")) {
        hideTermPopover();
      }
    });

    document.addEventListener("keydown", (e) => {
      if (e.target.tagName === "INPUT" || e.target.tagName === "TEXTAREA") return;
      if (e.key === "Escape") {
        setSidebarOpen(false);
        closeVolumePopover();
        hideTermPopover();
        document.querySelectorAll(".modal-overlay.open").forEach((m) => m.classList.remove("open"));
      } else if (state.view === "reader" && (e.key === "p" || e.key === "P")) {
        togglePinyin();
      } else if (state.view === "reader" && (e.key === "m" || e.key === "M")) {
        setSidebarOpen(!state.sidebarOpen);
      }
    });

    // Save scroll position while reading (throttled + flush on unload/hide)
    let scrollTimer = null;
    window.addEventListener(
      "scroll",
      () => {
        if (state.view !== "reader") return;
        state.scrollY = Math.round(window.scrollY || 0);
        if (scrollTimer) return;
        scrollTimer = setTimeout(() => {
          scrollTimer = null;
          if (state.view === "reader") saveViewState();
        }, 250);
      },
      { passive: true }
    );

    const flushScroll = () => {
      if (state.view === "reader") {
        state.scrollY = Math.round(window.scrollY || 0);
        saveViewState();
      }
    };
    window.addEventListener("pagehide", flushScroll);
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "hidden") flushScroll();
    });

    // Support shared deep-link hash changes
    window.addEventListener("hashchange", () => {
      const hash = window.location.hash.replace(/^#/, "");
      if (!hash) return;
      const params = new URLSearchParams(hash);
      const hv = params.get("vol");
      const ha = params.get("art");
      if (hv && hasVolume(hv)) {
        openArticle(hv, ha, false, 0);
      }
    });
  }

  async function boot() {
    const resp = await fetch("./data/catalog.json?v=20261215e");
    if (!resp.ok) throw new Error("未找到 data/catalog.json");
    state.catalog = await resp.json();

    // Sort volumes to match authentic 1980/1982 publisher sequence
    state.catalog.volumes.sort((a, b) => {
      const ia = ORIGINAL_VOLUME_ORDER.indexOf(a.id);
      const ib = ORIGINAL_VOLUME_ORDER.indexOf(b.id);
      return (ia === -1 ? 999 : ia) - (ib === -1 ? 999 : ib);
    });

    // Probe optional FastAPI scan endpoint silently
    try {
      const probe = await fetch("./api/health");
      if (probe.ok) {
        const h = await probe.json();
        state.hasScanApi = !!h.hasPdfs;
      }
    } catch (_) {}

    loadPersistedPrefs();
    loadPersistedProgress();
    const savedState = readJsonStorage(STORAGE_KEYS.STATE);

    bindEvents();
    syncToolbarControlsUI();

    // Priority 1: Shared deep link (#vol=...&art=...)
    const hash = window.location.hash.replace(/^#/, "");
    const params = new URLSearchParams(hash);
    const hv = params.get("vol");
    const ha = params.get("art");

    if (hv && hasVolume(hv)) {
      await openArticle(hv, ha, false, 0);
      return;
    }

    // Priority 2: Restore saved reading view & exact scroll position on refresh
    if (savedState && savedState.view === "reader" && savedState.vol && hasVolume(savedState.vol)) {
      await openArticle(savedState.vol, savedState.art, false, savedState.scrollY || 0);
      return;
    }

    // Priority 3: Default to 14-Volume Bookshelf Home Page (preserving last-read info for Continue card)
    if (savedState && savedState.vol && hasVolume(savedState.vol)) {
      state.volumeId = savedState.vol;
      state.articleId = savedState.art || null;
      state.scrollY = savedState.scrollY || 0;
    }
    showHomeView();
  }

  boot().catch((err) => {
    console.error("Reader boot error:", err);
    $("homeBookshelf").innerHTML = `<div class="undigitized-box" style="grid-column:1/-1;"><h2>数据加载失败</h2><p>${escapeHtml(
      err.message
    )}</p></div>`;
  });
})();
