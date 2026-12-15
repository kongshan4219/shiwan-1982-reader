/* ==========================================================================
   《十万个为什么》1982年版·14册全集 现代化阅读器 — Application Logic
   Pure static chunked architecture (catalog.json + lazy volumes/<id>.json)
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

  const state = {
    catalog: null,
    volumeCache: new Map(), // volId -> { volumeId, title, articles: {} }
    hasScanApi: false,
    volumeId: "animal_1",
    articleId: "animal_1_p42",
    pinyinOn: false,
    fontStepIdx: 2, // 21px default
    noteModeIdx: 0, // layered default
    kidsOn: false,
    sidebarOpen: false,
    searchQuery: "",
    searchScope: "volume", // "volume" | "all"
    jumpHistory: [],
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

  function getVolumeMeta(volId) {
    return state.catalog.volumes.find((v) => v.id === volId) || state.catalog.volumes[0];
  }

  async function ensureVolumeLoaded(volId) {
    if (state.volumeCache.has(volId)) return state.volumeCache.get(volId);
    const resp = await fetch(`./data/volumes/${volId}.json`);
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
            if (used[k]) { overlap = true; break; }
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
        html += `<span class="term-hl" data-term="${escapeHtml(sp.term)}" tabindex="0">${escapeHtml(text.slice(sp.start, sp.end))}</span>`;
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
        out += `<span class="py-char${clsExtra}"><span class="py-rt">${escapeHtml(py)}</span><span class="py-rb">${escapeHtml(ch)}</span></span>`;
      } else {
        out += `<span class="py-punct">${escapeHtml(ch)}</span>`;
      }
    }
    return out;
  }

  // ---------- Render 14-Volume Bookshelf Popover ----------
  function renderVolumeGrid() {
    const grid = $("volumeGrid");
    $("bookshelfStats").textContent = `全套 ${state.catalog.totalVolumes} 册 · 共 ${state.catalog.totalArticles} 篇 · 跨学科知识互联`;

    grid.innerHTML = state.catalog.volumes
      .map((v) => {
        const active = v.id === state.volumeId ? " active" : "";
        const ready = v.digitizedCount > 0;
        const badgeText = ready ? `${v.digitizedCount} 篇` : `${v.totalBookPages} 页`;
        return `
          <button class="volume-card${active}" data-vol="${v.id}">
            <div class="volume-card-top">
              <span class="volume-card-title">${escapeHtml(v.title)}</span>
              <span class="volume-badge${ready ? " ready" : ""}">${badgeText}</span>
            </div>
            <div class="volume-card-meta">${escapeHtml(v.category)} · 共 ${v.totalBookPages} 页</div>
          </button>
        `;
      })
      .join("");

    grid.querySelectorAll(".volume-card").forEach((btn) => {
      btn.addEventListener("click", () => {
        switchVolume(btn.dataset.vol);
        closeVolumePopover();
      });
    });
  }

  // ---------- Render Left Collapsible TOC Sidebar ----------
  function renderTOC() {
    const vol = getVolumeMeta(state.volumeId);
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
        .slice(0, 300) // cap DOM nodes for buttery scrolling
        .map((it) => ({
          id: it.id,
          volumeId: it.v,
          volumeTitle: it.vt,
          title: it.t,
          page: it.p,
          digitized: true,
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
            digitized: entry.digitized || !!art,
            blob: (
              entry.title + " " +
              (art ? (art.guide?.summary || "") + " " + (art.guide?.concepts || []).join(" ") + " " + art.paragraphs.map((p) => (typeof p === "string" ? p : p.text)).join(" ") : "")
            ).toLowerCase(),
          };
        })
        .filter((it) => !q || it.blob.includes(q));
    }

    if (!items.length) {
      listEl.innerHTML = `<div style="padding:22px 14px; text-align:center; color:var(--text-muted); font-size:13.5px;">未找到包含「${escapeHtml(state.searchQuery)}」的篇目</div>`;
      return;
    }

    listEl.innerHTML = items
      .map((it) => {
        const isActive = it.id === state.articleId && it.volumeId === state.volumeId;
        const volTag = state.searchScope === "all" ? `<span class="toc-item-vol-tag">《${escapeHtml(it.volumeTitle)}》</span>` : "";
        return `
          <button class="toc-item${isActive ? " active" : ""}" data-vol="${it.volumeId}" data-id="${it.id}" data-page="${it.page}">
            <span class="toc-item-title-wrap">
              ${volTag}
              <span>${escapeHtml(it.title)}</span>
            </span>
            <span class="toc-item-right">
              <span class="toc-item-page">${it.page}</span>
            </span>
          </button>
        `;
      })
      .join("");

    listEl.querySelectorAll(".toc-item").forEach((btn) => {
      btn.addEventListener("click", () => {
        openArticle(btn.dataset.vol, btn.dataset.id, false);
        if (window.innerWidth < 1100) setSidebarOpen(false);
      });
    });
  }

  // ---------- Render Active Article ----------
  function renderArticle() {
    const vol = getVolumeMeta(state.volumeId);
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
        .map((r) => `
          <button class="related-card" data-target-vol="${escapeHtml(r.targetVolumeId)}" data-target-art="${escapeHtml(r.targetArticleId)}">
            <span class="related-title">${escapeHtml(r.title)}</span>
            <span class="related-cite">${escapeHtml(r.citation)}</span>
          </button>
        `)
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
          ${conceptsHtml ? `<div class="guide-concepts"><span class="guide-concepts-label">核心概念</span>${conceptsHtml}</div>` : ""}
          ${relatedHtml ? `<div class="related-heading">延伸阅读</div><div class="related-list">${relatedHtml}</div>` : ""}
        </section>
      `;
    }

    // 2. Kids Edition Companion Panel (少儿版)
    if (state.kidsOn && art.kidsEdition) {
      const k = art.kidsEdition;
      const quizOpts = k.quiz
        ? k.quiz.options
            .map((opt, idx) => `<button class="kids-quiz-opt" data-idx="${idx}">${String.fromCharCode(65 + idx)}. ${escapeHtml(opt)}</button>`)
            .join("")
        : "";
      html += `
        <section class="kids-panel" aria-label="少儿伴读版">
          <div class="kids-head">
            <span class="kids-head-title">少儿伴读版 · 讲给小朋友听</span>
            ${!state.pinyinOn ? `<button id="kidsQuickPinyin" class="concept-tag">一键开启拼音伴读</button>` : `<span class="age-pill">拼音伴读已开启</span>`}
          </div>
          <p class="kids-story">${escapeHtml(k.story)}</p>
          ${k.activity ? `<div class="kids-activity">${escapeHtml(k.activity)}</div>` : ""}
          ${k.quiz ? `
            <div class="kids-quiz" data-answer="${k.quiz.answerIndex}">
              <p class="kids-quiz-q">趣味小问答：${escapeHtml(k.quiz.question)}</p>
              <div class="kids-quiz-opts">${quizOpts}</div>
              <div class="kids-quiz-feedback" id="kidsQuizFeedback">${escapeHtml(k.quiz.explain)}</div>
            </div>
          ` : ""}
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
      html += `<p>${renderTextHTML(txt, art.terms, showInlineTerms, true)}</p>`;
      if (illMap.has(idx)) {
        for (const ill of illMap.get(idx)) {
          const src = ill.src.startsWith("./") || ill.src.startsWith("/") || ill.src.startsWith("data:") ? ill.src : `./${ill.src}`;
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
        openArticle(btn.dataset.targetVol, btn.dataset.targetArt, true);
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
      ${prev ? `
        <button class="footer-nav-btn prev" data-vol="${prev.volumeId}" data-art="${prev.id}">
          <span class="footer-nav-label">← 上一篇 · 第 ${prev.startPage} 页</span>
          <span class="footer-nav-title">${escapeHtml(prev.title)}</span>
        </button>
      ` : `<span></span>`}
      ${next ? `
        <button class="footer-nav-btn next" data-vol="${next.volumeId}" data-art="${next.id}">
          <span class="footer-nav-label">下一篇 · 第 ${next.startPage} 页 →</span>
          <span class="footer-nav-title">${escapeHtml(next.title)}</span>
        </button>
      ` : ""}
    `;
    nav.querySelectorAll(".footer-nav-btn").forEach((btn) => {
      btn.addEventListener("click", () => openArticle(btn.dataset.vol, btn.dataset.art, false));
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
    const top = rect.bottom + 8 + pop.offsetHeight > window.innerHeight
      ? Math.max(12, rect.top - pop.offsetHeight - 8)
      : rect.bottom + 8;
    pop.style.left = `${left}px`;
    pop.style.top = `${top}px`;
  }

  function hideTermPopover() {
    $("termPopover").classList.remove("show");
  }

  // ---------- Navigation ----------
  async function openArticle(volId, artId, isCrossJump) {
    hideTermPopover();
    try {
      await ensureVolumeLoaded(volId);
    } catch (err) {
      showToast(err.message);
      return;
    }
    state.volumeId = volId;
    state.articleId = artId;
    if (!isCrossJump) state.jumpHistory = [];
    renderVolumeGrid();
    renderTOC();
    renderArticle();
    window.scrollTo({ top: 0, behavior: "smooth" });
    try {
      localStorage.setItem("shiwan_last_read", JSON.stringify({ vol: volId, art: state.articleId }));
    } catch (_) {}
  }

  async function switchVolume(volId) {
    state.searchScope = "volume";
    state.searchQuery = "";
    $("tocSearchInput").value = "";
    await ensureVolumeLoaded(volId);
    const list = getVolumeArticlesList(volId);
    const firstId = list.length ? list[0].id : "";
    await openArticle(volId, firstId, false);
  }

  function jumpToPage(num) {
    const vol = getVolumeMeta(state.volumeId);
    const p = Math.max(1, Math.min(vol.totalBookPages, num));
    const list = getVolumeArticlesList(vol.id);
    const exact = list.find((a) => p >= a.startPage && p <= a.endPage)
      || [...list].reverse().find((a) => a.startPage <= p)
      || list[0];
    if (exact) openArticle(vol.id, exact.id, false);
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
    renderArticle();
  }

  function applyFontSize() {
    const size = FONT_STEPS[state.fontStepIdx];
    document.documentElement.style.setProperty("--reader-font-size", `${size}px`);
    $("fontSmallerBtn").disabled = state.fontStepIdx === 0;
    $("fontLargerBtn").disabled = state.fontStepIdx === FONT_STEPS.length - 1;
  }

  function cycleNoteMode() {
    state.noteModeIdx = (state.noteModeIdx + 1) % NOTE_MODES.length;
    const mode = NOTE_MODES[state.noteModeIdx];
    const btn = $("notesBtn");
    btn.textContent = mode.label;
    btn.classList.toggle("active", mode.active);
    renderArticle();
    showToast(`已切换为「${mode.label}」`);
  }

  function toggleKidsMode() {
    state.kidsOn = !state.kidsOn;
    $("kidsBtn").classList.toggle("active", state.kidsOn);
    $("kidsBtn").setAttribute("aria-pressed", String(state.kidsOn));
    if (state.kidsOn && state.fontStepIdx < 3) {
      state.fontStepIdx = 3;
      applyFontSize();
    }
    renderArticle();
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
    $("brandBtn").addEventListener("click", (e) => { e.stopPropagation(); toggleVolumePopover(); });
    $("volumeBtn").addEventListener("click", (e) => { e.stopPropagation(); toggleVolumePopover(); });
    $("tocToggleBtn").addEventListener("click", () => setSidebarOpen(!state.sidebarOpen));
    $("sidebarScrim").addEventListener("click", () => setSidebarOpen(false));

    $("pinyinBtn").addEventListener("click", () => togglePinyin());
    $("fontSmallerBtn").addEventListener("click", () => {
      if (state.fontStepIdx > 0) { state.fontStepIdx--; applyFontSize(); }
    });
    $("fontLargerBtn").addEventListener("click", () => {
      if (state.fontStepIdx < FONT_STEPS.length - 1) { state.fontStepIdx++; applyFontSize(); }
    });
    $("notesBtn").addEventListener("click", cycleNoteMode);
    $("kidsBtn").addEventListener("click", toggleKidsMode);
    $("printBtn").addEventListener("click", () => window.print());
    $("shareBtn").addEventListener("click", openShareModal);
    $("scanCompareBtn").addEventListener("click", openScanModal);

    $("returnPrevBtn").addEventListener("click", async () => {
      const prev = state.jumpHistory.pop();
      if (prev) {
        await ensureVolumeLoaded(prev.volumeId);
        state.volumeId = prev.volumeId;
        state.articleId = prev.articleId;
        renderVolumeGrid();
        renderTOC();
        renderArticle();
        window.scrollTo({ top: 0, behavior: "smooth" });
      }
    });

    $("prevPageBtn").addEventListener("click", () => {
      const list = getVolumeArticlesList(state.volumeId);
      const idx = list.findIndex((a) => a.id === state.articleId);
      if (idx > 0) openArticle(state.volumeId, list[idx - 1].id, false);
    });

    $("nextPageBtn").addEventListener("click", () => {
      const list = getVolumeArticlesList(state.volumeId);
      const idx = list.findIndex((a) => a.id === state.articleId);
      if (idx >= 0 && idx < list.length - 1) openArticle(state.volumeId, list[idx + 1].id, false);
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
      const txt = `《十万个为什么（1982年版）· ${art.volumeTitle}》第 ${art.startPage} 页\n【${art.title}】\n${art.guide?.summary || ""}`;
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
      ov.addEventListener("click", (e) => { if (e.target === ov) ov.classList.remove("open"); });
    });

    document.addEventListener("click", (e) => {
      if (!e.target.closest("#volumePopover") && !e.target.closest("#volumeBtn") && !e.target.closest("#brandBtn")) {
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
      } else if (e.key === "p" || e.key === "P") {
        togglePinyin();
      } else if (e.key === "m" || e.key === "M") {
        setSidebarOpen(!state.sidebarOpen);
      }
    });
  }

  async function boot() {
    const resp = await fetch("./data/catalog.json");
    if (!resp.ok) throw new Error("未找到 data/catalog.json");
    state.catalog = await resp.json();

    // Probe optional FastAPI scan endpoint silently
    try {
      const probe = await fetch("./api/health");
      if (probe.ok) {
        const h = await probe.json();
        state.hasScanApi = !!h.hasPdfs;
      }
    } catch (_) {}

    const hash = window.location.hash.replace(/^#/, "");
    const params = new URLSearchParams(hash);
    const hv = params.get("vol");
    const ha = params.get("art");

    const initVol = hv && state.catalog.volumes.some((v) => v.id === hv) ? hv : state.catalog.defaultVolumeId;
    const initArt = ha || state.catalog.defaultArticleId;

    bindEvents();
    applyFontSize();
    await openArticle(initVol, initArt, false);
  }

  boot().catch((err) => {
    console.error("Reader boot error:", err);
    $("articleContainer").innerHTML = `<div class="undigitized-box"><h2>数据加载失败</h2><p>${escapeHtml(err.message)}</p></div>`;
  });
})();
