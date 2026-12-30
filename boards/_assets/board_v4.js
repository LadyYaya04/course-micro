/* V4 全科无框原子流暗黑板 · 共享前端引擎
 * 100% 离线，支持相对路径加载（禁止 type="module"），直接兼容 gemini_web_bridge_ext v1.1.0。
 * 新增能力：
 *  1) 全章多题无缝切换 + 搜索筛选 + ↩ 返回上一题历史栈
 *  2) 🧠 薄弱点提炼与 AI 诊断抽屉（按 K/Q 排行 + 跨章汇总索引 routeA_v4_weak_index）
 *  3) 🔮 预判+逆推开关（默认开启）：自动解析 NEXT_QUESTIONS 芯片与 SIBLING_EXAMS 四维兄弟考法 + 一键逆推本题兄弟题
 *  4) 🔗 本地毫秒级关联扫描：自动揭示当前题后续步骤 + 跨题目自动标注跳转
 */

(() => {
  const DATA = window.CHAPTER_DATA;
  if (!DATA) return;

  const STORE_KEY = "routeA_v4_" + DATA.chapterId;
  const WEAK_INDEX_KEY = "routeA_v4_weak_index";
  const LAYOUT_WIDTH_KEY = "routeA_v4_layout_widths";
  const API_KEY_STORE = "routeA_workbench_gemini_key";
  const API_MODEL_STORE = "routeA_workbench_gemini_model";
  const COL_MIN_W = 260;
  const DRAWER_MIN_W = 300;

  const PROBLEMS = DATA.problems || [];
  const PROB_MAP = new Map(PROBLEMS.map(p => [p.id, p]));
  const FAMILIES = DATA.families || [];
  const FAM_MAP = new Map(FAMILIES.map(f => [f.id, f]));
  const CS_MAP = new Map((DATA.cheat_sheet || []).map(c => [c.id, c]));
  const K_MAP = DATA.k_map || {};
  const K_DETAILS = DATA.k_details || {};
  const FIG_META = DATA.fig_meta || {};
  const SVG_MAP = DATA.svgs || {};
  const IS_VISUAL_SUBJECT = ["应用光学", "模拟电子技术基础"].includes(DATA.subject);

  // V4.2 zoom modal & decoupled 考点题池 / 卷面形式 drawer state
  let zoomState = { mode: "fig", figId: "", spec: null, scale: 100 };
  let ptMode = "all";
  let ptSort = "t14";
  const famCollapsed = {};
  const famFormFilter = {}; // famId -> "" | "选择" | "填空" | "判断" | "简答" | "作图" | "综合计算"
  let famInitForProb = "";

  // Build fast concept keyword list from chapter K/Q titles + high-signal STEM terms
  const GENERIC_TERMS = [
    "留数", "极点", "围道", "约当引理", "欧拉公式", "傅里叶", "拉普拉斯", "卷积", "狄利克雷",
    "奇延拓", "偶延拓", "分离变量", "本征值", "本征函数", "双曲函数", "特征方程", "重根",
    "齐次化", "边界条件", "初始条件", "冲量", "波速", "勒让德", "贝塞尔", "柱函数", "变形贝塞尔",
    "球坐标", "柱坐标", "梯度", "散度", "旋度", "高斯定理", "安培环路", "毕奥", "法拉第",
    "动生电动势", "感生电场", "自感", "互感", "位移电流", "坡印廷", "趋肤深度", "极化", "驻波",
    "布儒斯特", "菲涅尔", "全反射", "折射", "牛顿公式", "高斯公式", "主面", "焦距", "倍率",
    "孔径光阑", "入瞳", "出瞳", "渐晕", "远心", "望远镜", "显微镜", "分辨", "像差", "棱镜",
    "光楔", "平板", "屋脊", "二极管", "三极管", "静态工作点", "微变等效", "差分放大", "共模",
    "负反馈", "深度负反馈", "运放", "滤波", "波特图", "截止频率", "比较器", "振荡", "功率放大",
    "整流", "稳压", "光电效应", "康普顿", "德布罗意", "不确定", "薛定谔", "波函数", "量子数",
    "能带", "相对论", "洛伦兹", "霍尔效应", "洛朗", "泰勒", "柯西", "级数"
  ];
  const CHAPTER_TERMS = (() => {
    const s = new Set(GENERIC_TERMS);
    Object.values(K_MAP).forEach(v => {
      String(v || "").split(/[\s、，,·（）()：:\/]+/).forEach(w => {
        if (w.length >= 2 && w.length <= 8) s.add(w);
      });
    });
    return Array.from(s);
  })();

  function normalizeMathDelimiters(text) {
    return String(text ?? "")
      .replace(/\\\[([\s\S]+?)\\\]/g, (_, e) => `$$${e.trim()}$$`)
      .replace(/\\\(([^\n]+?)\\\)/g, (_, e) => `$${e.trim()}$`);
  }

  function splitToAtomicLines(rawText, idPrefix) {
    const src = normalizeMathDelimiters(rawText).replace(/\r\n/g, "\n");
    const lines = [];
    const re = /\$\$([\s\S]+?)\$\$/g;
    let last = 0, m, idx = 0;
    const pushText = chunk => {
      chunk.split("\n").forEach(raw => {
        const t = raw.trim();
        if (!t) return;
        lines.push({ id: `${idPrefix}::L${idx++}`, kind: "text", text: t });
      });
    };
    while ((m = re.exec(src)) !== null) {
      if (m.index > last) pushText(src.slice(last, m.index));
      lines.push({ id: `${idPrefix}::L${idx++}`, kind: "formula", text: m[1].trim() });
      last = m.index + m[0].length;
    }
    if (last < src.length) pushText(src.slice(last));
    return lines;
  }

  function defaultState() {
    return {
      currentProbId: PROBLEMS[0] ? PROBLEMS[0].id : "",
      overviewFamId: "",     // non-empty -> Col 0 renders askable Problem-Type Overview
      probHistory: [],       // stack of { probId, stepIdx }
      pinned: true,
      onlyMain: false,
      predictEnabled: true,  // default ON: 🔮 预判+逆推
      drawMode: false,       // default OFF so normal concept/math questions never trigger Gemini's text-AI refusal router; diagram buttons & visual questions still auto-activate JSON schema!
      figDark: true,
      figFocusOn: true,
      problemCollapsed: false,
      activePath: [],
      lastActivePath: [],
      statuses: {},          // id -> "ok" | "stuck"
      branches: {},          // anchorId -> BranchNode[]
      highlights: {},        // lineId -> [{ hlId, snippet }]
      anchorMeta: {},        // hlId -> { label, kind } (persisted across reloads)
      askLog: [],            // [{ ts, probId, stepId, refs, anchorKind, depth, label }]
      weakDiagAnswer: "",
      basketExcluded: {},
      globalNote: ""
    };
  }

  function loadState() {
    const def = defaultState();
    try {
      const raw = localStorage.getItem(STORE_KEY);
      if (!raw) return def;
      const p = JSON.parse(raw);
      const st = Object.assign(def, p);
      if (!st.anchorMeta || typeof st.anchorMeta !== "object") st.anchorMeta = {};
      // Always start fresh sessions with forced drawMode OFF so persisted visual-subject defaults don't trigger Gemini text-AI refusals
      st.drawMode = false;
      if (!PROB_MAP.has(st.currentProbId) && PROBLEMS[0]) st.currentProbId = PROBLEMS[0].id;
      if (st.overviewFamId && !FAM_MAP.has(st.overviewFamId)) st.overviewFamId = "";
      return st;
    } catch { return def; }
  }
  let state = loadState();

  function syncWeakIndex() {
    try {
      const raw = localStorage.getItem(WEAK_INDEX_KEY);
      const idx = raw ? JSON.parse(raw) : {};
      const refCounts = {};
      (state.askLog || []).forEach(item => {
        (item.refs || []).forEach(r => { refCounts[r] = (refCounts[r] || 0) + 1; });
      });
      if ((state.askLog || []).length > 0) {
        idx[DATA.chapterId] = {
          subject: DATA.subject,
          chapterTitle: DATA.title,
          href: DATA.fileName || "",
          askCount: state.askLog.length,
          refCounts,
          recent: state.askLog.slice(-15),
          updatedAt: Date.now()
        };
      } else {
        delete idx[DATA.chapterId];
      }
      localStorage.setItem(WEAK_INDEX_KEY, JSON.stringify(idx));
    } catch {}
  }

  let quotaWarned = false;
  function saveState() {
    try {
      localStorage.setItem(STORE_KEY, JSON.stringify(state));
    } catch (err) {
      // Auto-trim askLog if localStorage quota is tight, and notify user if still full
      try {
        if ((state.askLog || []).length > 60) {
          state.askLog = state.askLog.slice(-60);
          localStorage.setItem(STORE_KEY, JSON.stringify(state));
        } else if (!quotaWarned) {
          quotaWarned = true;
          toast("⚠️ 浏览器本地存储空间已满，请清理部分旧章节记录以免新笔记丢失");
        }
      } catch {
        if (!quotaWarned) {
          quotaWarned = true;
          toast("⚠️ 浏览器本地存储空间已满，新提问刷新后可能无法保存");
        }
      }
    }
    syncWeakIndex();
  }

  // Runtime transient state & caches
  let activeComposer = null;
  let pendingSelection = null;
  const nodeLiveStatus = new Map(); // nodeId -> { text, isError }
  const LINE_TEXT_MAP = new Map();
  const ANCHOR_META_MAP = new Map(Object.entries(state.anchorMeta || {}));
  const TEX_CACHE = new Map();
  const REL_CACHE = new Map();
  let flashStepId = null;
  let activeFigState = { probId: "", figId: "", part: "", stateName: "" };
  let activeResize = null;
  let lastResizeEndAt = 0;
  let flashAnchorTimer = null;
  const qaStripOpen = {}; // colLevel -> boolean
  const expandedDepthSlivers = new Set(); // depth numbers currently unfolded in right-side sliver dock
  const unreadAnswerNodes = new Map(); // nodeId -> { nodeId, anchorId, probId, label, depth, ts }
  let deepTreeOpen = false;

  function loadLayoutWidths() {
    try {
      const raw = localStorage.getItem(LAYOUT_WIDTH_KEY);
      const parsed = raw ? JSON.parse(raw) : {};
      return {
        cols: (parsed && typeof parsed.cols === "object" && parsed.cols) ? parsed.cols : {},
        drawers: (parsed && typeof parsed.drawers === "object" && parsed.drawers) ? parsed.drawers : {}
      };
    } catch {
      return { cols: {}, drawers: {} };
    }
  }
  let layoutWidths = loadLayoutWidths();

  function saveLayoutWidths() {
    try { localStorage.setItem(LAYOUT_WIDTH_KEY, JSON.stringify(layoutWidths)); } catch {}
  }

  function clampColWidth(w) {
    const maxW = Math.max(640, Math.min(1280, Math.floor(window.innerWidth * 0.88)));
    return Math.max(COL_MIN_W, Math.min(maxW, Math.round(w)));
  }

  function clampDrawerWidth(w) {
    const maxW = Math.max(420, Math.floor(window.innerWidth * 0.94));
    return Math.max(DRAWER_MIN_W, Math.min(maxW, Math.round(w)));
  }

  function colWidthAttr(level) {
    const w = Number(layoutWidths.cols[String(level)]);
    if (Number.isFinite(w) && w >= COL_MIN_W) {
      return ` style="--this-col-w:${clampColWidth(w)}px;"`;
    }
    return "";
  }

  function ensureResizeBadge() {
    let badge = document.getElementById("resizeBadge");
    if (!badge) {
      badge = document.createElement("div");
      badge.id = "resizeBadge";
      document.body.appendChild(badge);
    }
    return badge;
  }

  function showResizeBadge(widthPx, clientX, clientY) {
    const badge = ensureResizeBadge();
    badge.textContent = `${Math.round(widthPx)} px`;
    badge.style.left = `${Math.min(window.innerWidth - 46, Math.max(46, clientX))}px`;
    badge.style.top = `${Math.max(42, clientY - 12)}px`;
    badge.classList.add("show");
  }

  function hideResizeBadge() {
    const badge = document.getElementById("resizeBadge");
    if (badge) badge.classList.remove("show");
  }

  function initDrawerResizers() {
    document.querySelectorAll(".overlay.left > .drawer, .overlay.right > .drawer").forEach(drawer => {
      const overlay = drawer.parentElement;
      if (!overlay || !overlay.id) return;
      const side = overlay.classList.contains("left") ? "left" : "right";
      const savedW = Number(layoutWidths.drawers[overlay.id]);
      if (Number.isFinite(savedW) && savedW >= DRAWER_MIN_W) {
        drawer.style.setProperty("--drawer-w", `${clampDrawerWidth(savedW)}px`);
      }
      if (!drawer.querySelector(".drawer-resizer")) {
        const handle = document.createElement("div");
        handle.className = "drawer-resizer";
        handle.dataset.resizeDrawer = overlay.id;
        handle.dataset.resizeSide = side;
        handle.setAttribute("role", "separator");
        handle.setAttribute("aria-orientation", "vertical");
        handle.setAttribute("aria-label", "调整侧栏宽度");
        handle.title = "拖动调整此栏宽度（双击恢复默认）";
        drawer.appendChild(handle);
      }
    });
  }

  function splitFigRef(ref) {
    const raw = String(ref || "").trim();
    if (!raw) return { baseId: "", part: "", stateName: "" };
    const atIdx = raw.indexOf("@");
    const colIdx = raw.indexOf(":");
    if (atIdx >= 0 && (colIdx < 0 || atIdx < colIdx)) {
      const rest = raw.slice(atIdx + 1);
      const rCol = rest.indexOf(":");
      return rCol >= 0
        ? { baseId: raw.slice(0, atIdx), stateName: rest.slice(0, rCol), part: rest.slice(rCol + 1) }
        : { baseId: raw.slice(0, atIdx), stateName: rest, part: "" };
    }
    if (colIdx >= 0) {
      return { baseId: raw.slice(0, colIdx), part: raw.slice(colIdx + 1), stateName: "" };
    }
    return { baseId: raw, part: "", stateName: "" };
  }

  function getProblemFigs(p) {
    if (!p) return [];
    const seen = new Set();
    const list = [];
    const pushRef = ref => {
      const parsed = splitFigRef(ref);
      if (!parsed.baseId || !SVG_MAP[parsed.baseId] || seen.has(parsed.baseId)) return;
      seen.add(parsed.baseId);
      const meta = FIG_META[parsed.baseId] || FIG_META[String(ref)] || {};
      list.push({
        baseId: parsed.baseId,
        defaultPart: parsed.part,
        defaultState: parsed.stateName,
        title: meta.title || parsed.baseId,
        cap: meta.cap || ""
      });
    };
    if (p.fig_id) pushRef(p.fig_id);
    (p.fig_links || []).forEach(pushRef);
    (p.steps || []).forEach(st => (st.fig_links || []).forEach(pushRef));
    return list;
  }

  function ensureActiveFigForProb(p) {
    const figs = getProblemFigs(p);
    if (!figs.length) { activeFigState = { probId: p ? p.id : "", figId: "", part: "", stateName: "" }; return null; }
    if (activeFigState.probId !== p.id || !figs.some(f => f.baseId === activeFigState.figId)) {
      const first = figs[0];
      activeFigState = {
        probId: p.id,
        figId: first.baseId,
        part: first.defaultPart || "",
        stateName: first.defaultState || ""
      };
    }
    return figs;
  }

  function applyFigHighlight(svgRoot, part, stateName, focusEnabled) {
    if (!svgRoot) return { states: [], parts: [] };
    const stateEls = Array.from(svgRoot.querySelectorAll("[data-state]"));
    const states = Array.from(new Set(stateEls.map(el => el.getAttribute("data-state")).filter(Boolean)));
    const activeSt = stateName && states.includes(stateName) ? stateName : (states[0] || "");
    if (states.length) {
      stateEls.forEach(el => {
        el.classList.toggle("fig-state-hidden", el.getAttribute("data-state") !== activeSt);
      });
    }
    const partEls = Array.from(svgRoot.querySelectorAll("[data-part]"));
    const parts = Array.from(new Set(partEls.map(el => el.getAttribute("data-part")).filter(Boolean)));
    partEls.forEach(el => {
      el.classList.remove("fig-dimmed", "fig-focused");
      if (focusEnabled && part) {
        if (el.getAttribute("data-part") === part) el.classList.add("fig-focused");
        else el.classList.add("fig-dimmed");
      }
    });
    return { states, activeSt, parts };
  }

  function syncActiveFigFromStep(st) {
    if (!st || !st.fig_links || !st.fig_links.length) return false;
    for (const ref of st.fig_links) {
      const parsed = splitFigRef(ref);
      if (parsed.baseId && SVG_MAP[parsed.baseId]) {
        activeFigState = {
          probId: state.currentProbId,
          figId: parsed.baseId,
          part: parsed.part || "",
          stateName: parsed.stateName || ""
        };
        return true;
      }
    }
    return false;
  }

  function renderProbFigStageHtml(p) {
    const figs = ensureActiveFigForProb(p);
    if (!figs || !figs.length) return "";
    const cur = figs.find(f => f.baseId === activeFigState.figId) || figs[0];
    const svgRaw = SVG_MAP[cur.baseId] || "";
    const tabsHtml = figs.length > 1
      ? `<div class="fig-tab-row">${figs.map(f =>
          `<button class="fig-tab ${f.baseId === cur.baseId ? "active" : ""}" type="button" data-action="pick-fig" data-fig-id="${escapeHtml(f.baseId)}">${escapeHtml(stripTexShort(f.title, 16))}</button>`
        ).join("")}</div>`
      : "";
    const focusBadge = activeFigState.stateName
      ? `<span class="fig-focus-badge">状态：${escapeHtml(activeFigState.stateName)}</span>`
      : (activeFigState.part && state.figFocusOn
          ? `<span class="fig-focus-badge">当前聚焦：${escapeHtml(activeFigState.part)}</span>`
          : "");
    return `
      <div class="fig-stage" id="probFigStage">
        <div class="fig-stage-head">
          <div class="fig-stage-title">📐 原题配图 · ${escapeHtml(stripTexShort(cur.title, 20))}${focusBadge}</div>
          <div class="fig-stage-tools">
            <button class="pill pill-sm ${state.figFocusOn ? "active" : ""}" type="button" data-action="toggle-fig-focus">${state.figFocusOn ? "👁 分步聚焦" : "👁 全图"}</button>
            <button class="pill pill-sm" type="button" data-action="toggle-fig-theme">${state.figDark ? "☀️ 原色" : "🌙 暗底"}</button>
            <button class="pill pill-sm" type="button" data-action="zoom-fig" data-fig-id="${escapeHtml(cur.baseId)}">🔍 放大</button>
          </div>
        </div>
        ${tabsHtml}
        <div class="fig-state-pills" id="probFigStatePills"></div>
        <div class="fig-canvas ${state.figDark ? "is-dark" : ""}" id="probFigCanvas" data-action="zoom-fig" data-fig-id="${escapeHtml(cur.baseId)}">${svgRaw}</div>
        ${cur.cap ? `<div class="fig-stage-cap">${renderRichText(cur.cap)}</div>` : ""}
      </div>
    `;
  }

  function hydrateDynamicVisuals() {
    // 1. Apply active :part / @state focus to inlined textbook SVG stage
    const canvas = document.getElementById("probFigCanvas");
    if (canvas) {
      const svg = canvas.querySelector("svg");
      const info = applyFigHighlight(svg, activeFigState.part, activeFigState.stateName, state.figFocusOn);
      const pillHost = document.getElementById("probFigStatePills");
      if (pillHost && info.states.length > 1) {
        pillHost.className = "fig-tab-row";
        pillHost.innerHTML = info.states.map(sn =>
          `<button class="fig-tab ${sn === info.activeSt ? "active" : ""}" type="button" data-action="pick-fig-state" data-state="${escapeHtml(sn)}">${escapeHtml(sn)}</button>`
        ).join("");
      } else if (pillHost) {
        pillHost.innerHTML = "";
      }
    }
    // 2. Render all parameterized === [DRAW_SPEC] === interactive SVGs
    if (window.RouteADiagramEngine) {
      document.querySelectorAll(".diag-mount[data-node-id]").forEach(host => {
        const f = findBranchNode(host.dataset.nodeId);
        if (f && f.node && f.node.drawSpec) {
          window.RouteADiagramEngine.renderDiagramSpec(f.node.drawSpec, host);
        }
      });
    }
  }

  function applyZoomScale() {
    const pctEl = document.getElementById("figZoomPct");
    if (pctEl) pctEl.textContent = `${zoomState.scale}%`;
    const stage = document.getElementById("figZoomStage");
    if (!stage) return;
    if (zoomState.mode === "diag") {
      const svg = stage.querySelector("svg.diag-svg");
      if (svg) {
        svg.style.width = `${zoomState.scale}%`;
        svg.style.maxWidth = "none";
      }
    } else {
      const svg = stage.querySelector("svg");
      if (svg) {
        svg.style.width = `${zoomState.scale}%`;
        svg.style.maxWidth = zoomState.scale > 100 ? "none" : "100%";
        svg.style.maxHeight = zoomState.scale > 100 ? "none" : "70vh";
      }
    }
  }

  function openFigZoom(figId) {
    const modal = document.getElementById("figZoomModal");
    const stage = document.getElementById("figZoomStage");
    const title = document.getElementById("figZoomTitle");
    const cap = document.getElementById("figZoomCap");
    const themeBtn = document.getElementById("btnFigZoomTheme");
    if (!modal || !stage) return;
    const raw = SVG_MAP[figId];
    if (!raw) return;
    zoomState = { mode: "fig", figId, spec: null, scale: 100 };
    if (themeBtn) themeBtn.style.display = "inline-flex";
    const meta = FIG_META[figId] || {};
    title.textContent = meta.title || figId;
    stage.className = `fig-zoom-stage ${state.figDark ? "is-dark" : ""}`;
    stage.innerHTML = raw;
    const svg = stage.querySelector("svg");
    if (svg) {
      svg.classList.add("is-textbook");
      applyFigHighlight(svg, activeFigState.part, activeFigState.stateName, state.figFocusOn);
    }
    cap.innerHTML = meta.cap ? renderRichText(meta.cap) : "";
    applyZoomScale();
    modal.classList.add("open");
  }

  function openDiagZoom(spec, initialStepIdx) {
    const modal = document.getElementById("figZoomModal");
    const stage = document.getElementById("figZoomStage");
    const title = document.getElementById("figZoomTitle");
    const cap = document.getElementById("figZoomCap");
    const themeBtn = document.getElementById("btnFigZoomTheme");
    if (!modal || !stage || !window.RouteADiagramEngine) return;
    zoomState = { mode: "diag", figId: "", spec, scale: 100 };
    if (themeBtn) themeBtn.style.display = "none";
    title.textContent = `🎨 ${spec && spec.title ? spec.title : "参数化分步作图放大"}`;
    stage.className = "fig-zoom-stage is-dark is-diag";
    stage.innerHTML = "";
    window.RouteADiagramEngine.renderDiagramSpec(spec, stage, {
      initialStepIdx,
      hideZoomBtn: true
    });
    cap.textContent = "提示：放大模式同样支持「◀ 上一步 / 下一步 ▶ / 全部显示」，点顶部「＋ / －」可继续缩放画幅。";
    applyZoomScale();
    modal.classList.add("open");
  }
  window.RouteABoardZoomDiagram = openDiagZoom;

  function curProb() {
    return PROB_MAP.get(state.currentProbId) || PROBLEMS[0];
  }

  function escapeHtml(s) {
    return String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  }

  function toBoldItalicUnicode(str) {
    let out = "";
    for (const ch of String(str || "")) {
      const c = ch.codePointAt(0);
      if (c >= 65 && c <= 90) out += String.fromCodePoint(0x1D468 + (c - 65));       // A-Z -> 𝑨-𝒁
      else if (c >= 97 && c <= 122) out += String.fromCodePoint(0x1D482 + (c - 97)); // a-z -> 𝒂-𝒛
      else out += ch;
    }
    return out;
  }

  function toBoldUnicode(str) {
    let out = "";
    for (const ch of String(str || "")) {
      const c = ch.codePointAt(0);
      if (c >= 65 && c <= 90) out += String.fromCodePoint(0x1D400 + (c - 65));       // A-Z -> 𝐀-𝐙
      else if (c >= 97 && c <= 122) out += String.fromCodePoint(0x1D41A + (c - 97)); // a-z -> 𝐚-𝐳
      else out += ch;
    }
    return out;
  }

  function stripTexShort(s, maxLen = 22) {
    const symMap = {
      alpha: "α", beta: "β", gamma: "γ", delta: "δ", epsilon: "ε", varepsilon: "ε",
      theta: "θ", lambda: "λ", mu: "μ", nu: "ν", pi: "π", rho: "ρ", sigma: "σ",
      tau: "τ", phi: "φ", varphi: "φ", psi: "ψ", omega: "ω",
      Delta: "Δ", Omega: "Ω", Phi: "Φ", Psi: "Ψ", Sigma: "Σ",
      nabla: "∇", partial: "∂", infty: "∞", times: "×", cdot: "·", pm: "±",
      circ: "°", prime: "′", leq: "≤", geq: "≥", neq: "≠", approx: "≈",
      to: "→", rightarrow: "→", Rightarrow: "⇒", implies: "⇒",
      lvert: "|", rvert: "|", lVert: "‖", rVert: "‖", mid: "|"
    };
    let plain = normalizeMathDelimiters(s).replace(/\$/g, "");
    // Preserve vector distinction (bold italic / bold / arrow) and fractions & absolute values!
    plain = plain.replace(/\\(?:boldsymbol|bm)\{([^{}]+)\}/g, (_, g) => toBoldItalicUnicode(g));
    plain = plain.replace(/\\mathbf\{([^{}]+)\}/g, (_, g) => toBoldUnicode(g));
    plain = plain.replace(/\\(?:vec|overrightarrow)\{([^{}]+)\}/g, (_, g) => g + "\u20D7");
    plain = plain.replace(/\\hat\{([^{}]+)\}/g, (_, g) => g + "\u0302");
    plain = plain.replace(/\\d?frac\{([^{}]+)\}\{([^{}]+)\}/g, "($1)/($2)");
    plain = plain.replace(/\\(?:mathrm|text|operatorname)\{([^{}]+)\}/g, "$1");
    plain = plain.replace(/\\(?:left|right)([()\[\]|.])/g, (_, d) => (d === "." ? "" : d));
    plain = plain.replace(/\\([a-zA-Z]+)/g, (_, name) => (symMap[name] !== undefined ? symMap[name] : ""));
    plain = plain.replace(/[{}]/g, "").replace(/\s+/g, " ").trim();
    return plain.length > maxLen ? plain.slice(0, maxLen) + "…" : plain;
  }

  function safeTruncateTex(s, maxLen = 260) {
    const src = String(s || "").trim();
    if (src.length <= maxLen) return src;
    let out = "", i = 0;
    while (i < src.length && out.length < maxLen) {
      if (src[i] === "$") {
        const isDisp = src[i + 1] === "$";
        const delim = isDisp ? "$$" : "$";
        const end = src.indexOf(delim, i + delim.length);
        if (end > i) {
          const tok = src.slice(i, end + delim.length);
          if (out.length + tok.length <= maxLen + 80) {
            out += tok;
            i = end + delim.length;
            continue;
          }
          break;
        }
      }
      out += src[i++];
    }
    return out.trim() + (i < src.length ? "…" : "");
  }

  function renderTex(expr, displayMode) {
    const key = (displayMode ? "D:" : "I:") + expr;
    const hit = TEX_CACHE.get(key);
    if (hit !== undefined) return hit;
    let out;
    if (window.katex && typeof window.katex.renderToString === "function") {
      try {
        out = window.katex.renderToString(expr, { displayMode: !!displayMode, output: "html", throwOnError: false });
      } catch {
        out = escapeHtml(expr);
      }
    } else {
      out = escapeHtml(expr);
    }
    if (TEX_CACHE.size > 2500) TEX_CACHE.clear();
    TEX_CACHE.set(key, out);
    return out;
  }

  function renderRichText(text, lineId) {
    const src = normalizeMathDelimiters(text);
    const slots = [];
    const put = html => { const idx = slots.length; slots.push(html); return `\uE000${idx}\uE001`; };
    let work = src.replace(/\$\$([\s\S]+?)\$\$/g, (_, expr) => put(`<span class="math-inline">${renderTex(expr.trim(), true)}</span>`));
    work = work.replace(/\$([^$\n]+?)\$/g, (_, expr) => put(`<span class="math-inline">${renderTex(expr.trim(), false)}</span>`));
    work = escapeHtml(work);

    // Protect highlight replacements via slots so subsequent short snippets NEVER corrupt <mark>/<button> HTML attributes!
    const hls = lineId ? (state.highlights[lineId] || []) : [];
    hls.forEach(hl => {
      const escSnip = escapeHtml(hl.snippet);
      if (escSnip && work.includes(escSnip)) {
        const isExp = state.activePath.includes(hl.hlId);
        const st = subtreeStats(hl.hlId);
        const hlHtml = `<mark class="hl-anchor" data-anchor-el="${escapeHtml(hl.hlId)}" data-action="open-anchor" data-anchor="${escapeHtml(hl.hlId)}">${escSnip}</mark><button class="inline-arrow ${isExp ? "expanded" : ""} ${st.pending ? "pending" : ""}" type="button" data-action="open-anchor" data-anchor="${escapeHtml(hl.hlId)}">${st.total ? `↪ ${st.total}` : "↪"}</button>`;
        work = work.replace(escSnip, put(hlHtml));
      }
    });

    work = work.replace(/\*\*([\s\S]+?)\*\*/g, "<strong>$1</strong>");
    work = work.replace(/`([^`]+?)`/g, "<code>$1</code>");
    work = work.replace(/\n/g, "<br>");
    return work.replace(/\uE000(\d+)\uE001/g, (_, i) => slots[Number(i)]);
  }

  let toastTimer = null;
  let toastClickFn = null;
  function toast(msg, onClick) {
    const el = document.getElementById("toast");
    if (!el) return;
    el.textContent = msg;
    toastClickFn = typeof onClick === "function" ? onClick : null;
    el.classList.toggle("clickable", !!toastClickFn);
    el.onclick = toastClickFn
      ? () => { const fn = toastClickFn; toastClickFn = null; el.classList.remove("show", "clickable"); fn(); }
      : null;
    el.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { el.classList.remove("show", "clickable"); toastClickFn = null; }, toastClickFn ? 5500 : 2600);
  }

  function showStatus(id, msg, kind) {
    const el = document.getElementById(id);
    if (!el) return;
    el.textContent = msg;
    el.className = "status-msg show " + (kind || "ok");
  }

  function findBranchNode(nodeId) {
    for (const [anchorId, list] of Object.entries(state.branches)) {
      const idx = (list || []).findIndex(n => n.id === nodeId);
      if (idx >= 0) return { node: list[idx], list, idx, anchorId };
    }
    return null;
  }

  function subtreeStats(anchorId) {
    let total = 0, maxDepth = 0, pending = 0;
    const seen = new Set();
    function walk(aid, depth) {
      if (seen.has(aid)) return;
      seen.add(aid);
      const list = state.branches[aid] || [];
      if (!list.length) return;
      if (depth > maxDepth) maxDepth = depth;
      list.forEach(n => {
        total++;
        if (n.pending) pending++;
        walk(n.id, depth + 1);
        const prefix = n.id + "::";
        Object.keys(state.branches).forEach(k => {
          if (k.startsWith(prefix) || k.includes("gap:" + prefix) || k.includes("hl:" + prefix)) walk(k, depth + 1);
        });
      });
    }
    walk(anchorId, 1);
    return { total, maxDepth, pending };
  }

  function inlineArrowHtml(anchorId, labelOverride, isExpanded) {
    const st = subtreeStats(anchorId);
    if (!st.total && !labelOverride) return "";
    const txt = labelOverride || `↪ ${st.total}条${st.maxDepth > 1 ? `·深${st.maxDepth}层` : ""}`;
    const cls = ["inline-arrow", isExpanded ? "expanded" : "", st.pending ? "pending" : ""].filter(Boolean).join(" ");
    return `<button class="${cls}" type="button" data-action="open-anchor" data-anchor="${escapeHtml(anchorId)}">${escapeHtml(txt)}</button>`;
  }

  /* ---------------------------------------------------------------
   * Structured response parser: splits main answer / NEXT_QUESTIONS / SIBLING_EXAMS
   * --------------------------------------------------------------- */
  const ANCHOR_HEADER_RE = /^\s*(?:#{1,6}\s*)?(?:\*\*|__|`)*===\s*\[([^\]]+)\]\s*===(?:\*\*|__|`)*\s*$/gm;
  function stripAnchorHeaders(text) {
    return String(text || "").replace(ANCHOR_HEADER_RE, "").trim();
  }

  function parseStructuredSections(rawText) {
    const text = String(rawText || "").trim();
    const out = { main: text, nextQuestions: [], siblingExams: "", drawSpec: "" };
    if (!text) return out;

    const markers = [];
    const re = /^\s*(?:#{1,6}\s*)?(?:\*\*|__|`)*(?:===\s*\[(NEXT_QUESTIONS|SIBLING_EXAMS|DRAW_SPEC)\]\s*===|(延伸追问|同类变式练习|分步作图参数))(?:\*\*|__|`|：|:)*\s*$/gm;
    const mapTag = raw => {
      if (raw === "延伸追问") return "NEXT_QUESTIONS";
      if (raw === "同类变式练习") return "SIBLING_EXAMS";
      if (raw === "分步作图参数") return "DRAW_SPEC";
      return raw;
    };
    let m;
    while ((m = re.exec(text)) !== null) {
      markers.push({ tag: mapTag(m[1] || m[2]), start: m.index, contentStart: m.index + m[0].length });
    }
    if (markers.length) {
      out.main = text.slice(0, markers[0].start).trim();
      for (let i = 0; i < markers.length; i++) {
        const end = i + 1 < markers.length ? markers[i + 1].start : text.length;
        const body = text.slice(markers[i].contentStart, end).trim();
        if (markers[i].tag === "NEXT_QUESTIONS") {
          out.nextQuestions = body.split("\n")
            .map(l => l.replace(/^\s*(?:[-*•]|\d+[.、)])\s*/, "").trim())
            .filter(l => l.length >= 3 && l.length <= 120)
            .slice(0, 4);
        } else if (markers[i].tag === "SIBLING_EXAMS") {
          out.siblingExams = body;
        } else if (markers[i].tag === "DRAW_SPEC") {
          out.drawSpec = body;
        }
      }
    }

    // Fallback: if AI embedded a diagram JSON fence inside main text without the section heading, auto-extract it!
    if (!out.drawSpec && out.main) {
      const jsonFenceRe = /```(?:json|JSON)?\s*(\{[\s\S]*?"type"\s*:\s*"(?:optics_ray|circuit_flow|waveform_plot|vector_field)"[\s\S]*?\})\s*```/;
      const jm = jsonFenceRe.exec(out.main);
      if (jm) {
        out.drawSpec = jm[1].trim();
        out.main = (out.main.slice(0, jm.index) + "\n" + out.main.slice(jm.index + jm[0].length)).replace(/\n{3,}/g, "\n\n").trim();
      }
    }
    return out;
  }

  function isModelRefusal(text) {
    const t = String(text || "").trim();
    if (!t || t.length > 220) return false;
    return /请恕我爱莫能助|我只是一个(?:文本|文字|语言)\s*(?:AI|人工智能|模型)|作为(?:一个)?(?:文本|语言)\s*(?:AI|模型)|在这方面没法帮到你|无法在这方面帮到你|不能理解或回复你的这个问题|无法回答这个问题|我无法帮你(?:画|生成|绘制|创建)图|I(?:'m| am) (?:just )?a text(?:-based)? AI|I(?:'m| am) (?:just )?a language model|I cannot (?:help|assist) with that|can't help with that/i.test(t);
  }

  /* ---------------------------------------------------------------
   * Local instant auto-relation engine:
   *  - Reveals later steps in current problem sharing K/Q codes or concept terms
   *  - Finds related problems in current chapter + exact target step
   * --------------------------------------------------------------- */
  function extractRefsAndTerms(text) {
    const src = String(text || "");
    const refs = new Set();
    (src.match(/[KQ]\d+(?:\.\d+)?/g) || []).forEach(r => refs.add(r));
    const terms = new Set();
    CHAPTER_TERMS.forEach(t => { if (src.includes(t)) terms.add(t); });
    return { refs: Array.from(refs), terms: Array.from(terms) };
  }

  function analyzeRelations(answerText, prob, currentStepIdx) {
    if (!prob || !answerText) return { laterSteps: [], crossProbs: [] };
    const cacheKey = `${prob.id}|${currentStepIdx}|${answerText.length}|${answerText.slice(0, 48)}`;
    const cached = REL_CACHE.get(cacheKey);
    if (cached) return cached;
    const { refs, terms } = extractRefsAndTerms(answerText);
    const laterSteps = [];
    const crossProbs = [];
    if (!refs.length && !terms.length) {
      const empty = { laterSteps, crossProbs };
      REL_CACHE.set(cacheKey, empty);
      return empty;
    }

    // 1. Later steps in current problem
    (prob.steps || []).forEach((st, idx) => {
      if (currentStepIdx >= 0 && idx <= currentStepIdx) return;
      const hay = `${st.title} ${st.main} ${st.explain} ${(st.refs || []).join(" ")}`;
      const hitRefs = refs.filter(r => (st.refs || []).includes(r) || hay.includes(r));
      const hitTerms = terms.filter(t => hay.includes(t));
      const score = hitRefs.length * 3 + hitTerms.length;
      if (score >= 2 || hitRefs.length >= 1) {
        laterSteps.push({ idx, stepId: st.id, title: st.title, score, reason: hitRefs[0] || hitTerms[0] });
      }
    });
    laterSteps.sort((a, b) => b.score - a.score);

    // 2. Cross-problem lookup inside current chapter
    PROBLEMS.forEach(other => {
      if (other.id === prob.id) return;
      const otherRefs = new Set(other.k_codes || []);
      let hay = `${other.title} ${other.stem} `;
      (other.steps || []).forEach(s => {
        (s.refs || []).forEach(r => otherRefs.add(r));
        hay += `${s.title} ${s.main} `;
      });
      const hitRefs = refs.filter(r => otherRefs.has(r));
      const hitTerms = terms.filter(t => hay.includes(t));
      let score = hitRefs.length * 3 + hitTerms.length;
      if (prob.family && other.family && prob.family === other.family) score += 2;
      if (score >= 3 || (hitRefs.length >= 1 && hitTerms.length >= 1)) {
        // Locate first matching step in target problem
        let targetStepIdx = 0;
        let targetStepLabel = "Step 1";
        for (let i = 0; i < (other.steps || []).length; i++) {
          const s = other.steps[i];
          const sh = `${s.title} ${s.main} ${(s.refs || []).join(" ")}`;
          if (hitRefs.some(r => sh.includes(r)) || hitTerms.some(t => sh.includes(t))) {
            targetStepIdx = i;
            targetStepLabel = `Step ${i + 1}`;
            break;
          }
        }
        crossProbs.push({
          probId: other.id,
          title: other.title,
          targetStepIdx,
          targetStepLabel,
          score,
          reason: hitRefs[0] || hitTerms[0] || "同族变式"
        });
      }
    });
    crossProbs.sort((a, b) => b.score - a.score);

    const res = {
      laterSteps: laterSteps.slice(0, 3),
      crossProbs: crossProbs.slice(0, 4)
    };
    if (REL_CACHE.size > 400) REL_CACHE.clear();
    REL_CACHE.set(cacheKey, res);
    return res;
  }

  function findContextStepForAnchor(anchorId) {
    const p = curProb();
    if (!p) return { step: null, stepIdx: -1 };
    const clean = String(anchorId || "");
    for (let i = 0; i < (p.steps || []).length; i++) {
      const s = p.steps[i];
      if (clean === s.id || clean.startsWith(s.id + "::") || clean.startsWith("gap:" + s.id + "::") || clean.startsWith("hl:" + s.id + "::")) {
        return { step: s, stepIdx: i };
      }
    }
    // Check if inside a branch node
    let cur = clean;
    for (let guard = 0; guard < 8; guard++) {
      const f = findBranchNode(cur);
      if (!f) break;
      if (f.anchorId === cur) break;
      cur = f.anchorId;
      for (let i = 0; i < (p.steps || []).length; i++) {
        const s = p.steps[i];
        if (cur === s.id || cur.startsWith(s.id + "::") || cur.startsWith("gap:" + s.id + "::") || cur.startsWith("hl:" + s.id + "::")) {
          return { step: s, stepIdx: i };
        }
      }
    }
    return { step: null, stepIdx: -1 };
  }

  function recordAskLog(node, depth) {
    const p = curProb();
    const ctx = findContextStepForAnchor(node.anchorId);
    const refs = new Set();
    if (ctx.step && ctx.step.refs) ctx.step.refs.forEach(r => refs.add(r));
    extractRefsAndTerms(node.label + " " + (node.contextSnippet || "")).refs.forEach(r => refs.add(r));
    state.askLog.push({
      ts: Date.now(),
      probId: p ? p.id : "",
      probTitle: p ? p.title : "",
      stepId: ctx.step ? ctx.step.id : "",
      refs: Array.from(refs),
      anchorKind: node.anchorKind || "line",
      depth: depth || 1,
      label: node.label
    });
    if (state.askLog.length > 200) state.askLog = state.askLog.slice(-200);
  }

  /* ---------------------------------------------------------------
   * Chrome MV3 bridge extension client (silent background mode)
   * --------------------------------------------------------------- */
  const bridgeState = { connected: false, hasGeminiTab: false, invalidated: false, lastConnectedAt: 0 };
  const bridgePending = new Map();
  let bridgeProbeResolvers = [];

  function bridgeDisconnectHint() {
    if (bridgeState.invalidated) {
      return "插件刚刚在 Chrome 里重载过，请按一下 F5 刷新当前刷题台页面即可秒连上，再点重试。";
    }
    const proto = window.location.protocol;
    const host = window.location.hostname;
    if (proto === "file:") {
      return "尚未连接问答通道（本地文件模式）：请到 chrome://extensions 确认插件已启用并点刷新，且在「详情」打开「允许访问文件网址」，然后按 F5 刷新本页；或在顶部「🔑 API」填免费 Key。";
    }
    if (host === "ladyyaya04.github.io") {
      return "尚未连接问答通道（GitHub Pages 在线版）：请先按 Ctrl+F5 刷新本页；若仍未连上，请到 chrome://extensions 确认桥接插件已启用并点刷新（v1.2.2+），再刷新本页。";
    }
    if (host && host !== "localhost" && host !== "127.0.0.1") {
      return `尚未连接问答通道（当前地址 ${host} 不在扩展白名单）：请改用本地文件、http://127.0.0.1 或 GitHub Pages 打开，或在顶部「🔑 API」填免费 Key。`;
    }
    return "尚未连接问答通道：请点顶部「🔌 网页版插件」加载或刷新扩展后按 F5 刷新本页，或在「🔑 API」填免费 Key，然后点下方重试。";
  }

  function updateBridgeUI() {
    const btn = document.getElementById("btnBridge");
    const mState = document.getElementById("bridgeModalState");
    const selAskBtn = document.getElementById("btnSelAsk");
    if (selAskBtn) selAskBtn.textContent = bridgeState.connected ? "⚡ 划词直问" : "➔ 追问此段";
    if (btn) {
      if (bridgeState.connected) {
        btn.className = "pill pill-emerald";
        btn.textContent = "🔌 网页版已连";
      } else {
        btn.className = "pill";
        btn.textContent = "🔌 网页版插件";
      }
    }
    if (mState) {
      mState.style.color = bridgeState.connected ? "var(--emerald)" : "var(--gold)";
      const locInfo = `${window.location.protocol}//${window.location.host || "本地文件"}`;
      mState.textContent = bridgeState.connected
        ? (bridgeState.hasGeminiTab ? `已连接（${locInfo}），后台静默直发就绪` : `已连接（${locInfo}，提问时后台静默开标签页）`)
        : `未检测到扩展（当前：${locInfo}）。若已安装请到 chrome://extensions 点刷新，本地文件需开启「允许访问文件网址」，再刷新本页。`;
    }
  }

  const bridgeFetchResolvers = new Map();

  function ackBridgeReq(reqId) {
    if (!reqId) return;
    window.postMessage({ source: "ROUTEA_WB", type: "ACK_REQ", reqId }, "*");
  }

  function pollBridgeReq(reqId) {
    if (!reqId) return;
    window.postMessage({ source: "ROUTEA_WB", type: "POLL_REQ", reqId }, "*");
  }

  function fetchLatestFromGemini() {
    if (!bridgeState.connected) return Promise.reject(new Error("EXT_NOT_CONNECTED"));
    const reqId = "grab_" + Date.now().toString(36) + "_" + Math.floor(Math.random() * 10000);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        bridgeFetchResolvers.delete(reqId);
        reject(new Error("补拉超时，请确认 Gemini 标签页已打开并刷新插件到 v1.3.0。"));
      }, 12000);
      bridgeFetchResolvers.set(reqId, { resolve, reject, timer });
      window.postMessage({ source: "ROUTEA_WB", type: "FETCH_LATEST_GEMINI", reqId }, "*");
    });
  }

  window.addEventListener("message", event => {
    if (event.source !== window) return;
    const data = event.data;
    if (!data || data.source !== "ROUTEA_EXT") return;
    if (data.type === "PONG") {
      if (data.connected) {
        bridgeState.connected = true;
        bridgeState.invalidated = false;
        bridgeState.hasGeminiTab = !!data.hasGeminiTab;
        bridgeState.lastConnectedAt = Date.now();
        updateBridgeUI();
        if (bridgeProbeResolvers.length) {
          const list = bridgeProbeResolvers;
          bridgeProbeResolvers = [];
          list.forEach(fn => fn(true));
        }
        // Immediately poll all in-flight requests upon reconnect
        bridgePending.forEach((_, rid) => pollBridgeReq(rid));
      } else {
        if (data.invalidated && Date.now() - bridgeState.lastConnectedAt < 1000) return;
        bridgeState.connected = false;
        bridgeState.invalidated = !!data.invalidated;
        bridgeState.hasGeminiTab = false;
        updateBridgeUI();
      }
      return;
    }
    if (data.type === "FETCH_LATEST_RES") {
      const f = bridgeFetchResolvers.get(data.reqId);
      if (f) {
        clearTimeout(f.timer);
        bridgeFetchResolvers.delete(data.reqId);
        if (data.ok && data.answer) f.resolve(String(data.answer));
        else f.reject(new Error(data.error || "未能从 Gemini 页面抓到回答"));
      }
      return;
    }
    const req = bridgePending.get(data.reqId);
    if (!req) return;
    if (data.type === "POLL_RES") {
      const rec = data.record;
      if (!rec) return;
      if (rec.status === "done" && rec.answer) {
        req.finishOk(String(rec.answer));
      } else if (rec.status === "error") {
        req.finishErr(new Error(rec.error || "桥接错误"));
      } else if (rec.text && req.onStatus) {
        req.onStatus(rec.text);
      }
      return;
    }
    if (data.type === "STATUS") {
      req.touch();
      if (req.onStatus) req.onStatus(data.text || "处理中…");
      return;
    }
    if (data.type === "RESULT") {
      req.finishOk(String(data.answer || ""));
      return;
    }
    if (data.type === "ERROR") {
      req.finishErr(new Error(data.error || "桥接错误"));
    }
  });

  function pingBridge() { window.postMessage({ source: "ROUTEA_WB", type: "PING" }, "*"); }

  function probeBridge(timeoutMs = 1600) {
    if (bridgeState.connected) return Promise.resolve(true);
    return new Promise(resolve => {
      let done = false;
      const finish = ok => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        clearTimeout(retryTimer);
        bridgeProbeResolvers = bridgeProbeResolvers.filter(fn => fn !== finish);
        resolve(!!ok);
      };
      bridgeProbeResolvers.push(finish);
      const retryTimer = setTimeout(() => { if (!done && !bridgeState.connected) pingBridge(); }, 500);
      const timer = setTimeout(() => finish(bridgeState.connected), timeoutMs);
      pingBridge();
    });
  }

  function askGeminiWeb(promptText, onStatus, opts) {
    if (!bridgeState.connected) return Promise.reject(new Error("EXT_NOT_CONNECTED"));
    const freshChat = !!(opts && opts.freshChat);
    const reqId = (typeof crypto !== "undefined" && crypto.randomUUID)
      ? ("wb_" + crypto.randomUUID().slice(0, 12))
      : ("wb_" + Date.now().toString(36) + "_" + Math.floor(Math.random() * 100000));
    return new Promise((resolve, reject) => {
      let settled = false;
      const HARD_TIMEOUT_MS = 210000; // Strictly longer than content_gemini 155s cap!
      const cleanup = () => {
        clearTimeout(hardTimer);
        clearInterval(pollTimer);
        bridgePending.delete(reqId);
      };
      const finishOk = ans => {
        if (settled) return;
        settled = true;
        cleanup();
        ackBridgeReq(reqId);
        resolve(ans);
      };
      const finishErr = err => {
        if (settled) return;
        settled = true;
        cleanup();
        ackBridgeReq(reqId);
        reject(err);
      };
      // Poll chrome.storage.local every 2.5s so even if SW slept & push missed, answer arrives immediately!
      const pollTimer = setInterval(() => {
        if (!settled) pollBridgeReq(reqId);
      }, 2500);
      const hardTimer = setTimeout(() => {
        if (settled) return;
        // One final poll before timing out
        pollBridgeReq(reqId);
        setTimeout(() => {
          finishErr(new Error("等待后台网页版 Gemini 回复超过 210 秒。如果 Gemini 页面已经生成完，直接点下方「📥 补拉最新回答」即可秒取回。"));
        }, 700);
      }, HARD_TIMEOUT_MS);
      bridgePending.set(reqId, {
        finishOk,
        finishErr,
        onStatus,
        touch: () => {}
      });
      window.postMessage({ source: "ROUTEA_WB", type: "ASK_GEMINI_WEB", reqId, prompt: promptText, freshChat }, "*");
    });
  }

  async function callGeminiApi(promptText) {
    const apiKey = (localStorage.getItem(API_KEY_STORE) || "").trim();
    const model = localStorage.getItem(API_MODEL_STORE) || "gemini-2.5-flash";
    if (!apiKey) throw new Error("NO_KEY");
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
    const resp = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ contents: [{ role: "user", parts: [{ text: promptText }] }], generationConfig: { temperature: 0.2 } })
    });
    if (!resp.ok) {
      const t = await resp.text().catch(() => "");
      throw new Error(`HTTP ${resp.status} ${t.slice(0, 120)}`);
    }
    const json = await resp.json();
    const out = (json?.candidates?.[0]?.content?.parts || []).map(p => p.text || "").join("\n").trim();
    if (!out) throw new Error("接口未返回正文");
    return out;
  }

  function preferredDirectMode() {
    if (bridgeState.connected) return "web";
    if ((localStorage.getItem(API_KEY_STORE) || "").trim()) return "api";
    return "none";
  }

  async function copyText(text) {
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) { await navigator.clipboard.writeText(text); return true; }
      throw new Error("no clipboard");
    } catch {
      const ta = document.createElement("textarea");
      ta.value = text; ta.style.position = "fixed"; ta.style.opacity = "0";
      document.body.appendChild(ta); ta.select();
      let ok = false; try { ok = document.execCommand("copy"); } catch {}
      document.body.removeChild(ta); return ok;
    }
  }

  /* ---------------------------------------------------------------
   * Prompts: normal single ask + 🔮 predict+sibling + sibling-exam generator + weakness diagnosis
   * --------------------------------------------------------------- */
  function shouldIncludeDrawSchema(node) {
    if (state.drawMode || node.anchorKind === "draw") return true;
    const lbl = String(node.label || "");
    return /画图|作图|怎么画|画一下|示意图|光路|波形|场线|矢量图|长什么样|图\s*[a-zA-Z0-9（(]|看图|图[一二三四]/i.test(lbl);
  }

  function appendDrawSchemaLines(lines, forceDraw) {
    if (!forceDraw) {
      lines.push(`说明：请直接用纯文字和 LaTeX 公式讲解即可，无需插入外部图片链接。`);
      return;
    }
    lines.push(
      `说明：只需输出纯文字、LaTeX 公式和纯文本 JSON 坐标数据即可，不需要调用生图工具或生成图片。`,
      `请在回答末尾的「### 分步作图参数」下附一段纯文本 JSON 坐标数据（仅文本 JSON，不要写 SVG 代码）：`,
      `### 分步作图参数`,
      `\`\`\`json`,
      `{"type":"vector_field|optics_ray|circuit_flow|waveform_plot","title":"图题","steps":[{"step":1,"note":"第1步"},{"step":2,"note":"第2步"}]}`,
      `\`\`\``,
      `字段速查（选 1 种 type，各元素用 step:1,2,3 标顺序，颜色可用 cyan/pink/gold/emerald/violet）：`,
      `- vector_field（电磁场/大物/数理）：xRange:[-5,5], yRange:[-3.5,3.5], radials:[{cx,cy,r1,r2,count:8,dir:"out|in",sign:"+|-",color,label,step}], vectors:[{from:[x,y],to:[x,y],label,color,step}], curves:[{points:[[x,y],...],arrow:true,dashed,label,color,step}], circles:[{cx,cy,r,dashed,label,step}], points:[{x,y,label,color,step}], projections:[{from:[x,y],to:[x,y],label,step}], angles:[{vertex:[x,y],startDeg,endDeg,label,step}]`,
      `- optics_ray（应用光学）：xRange:[-10,10], yRange:[-4.5,4.5], elements:[{type:"lens_pos|lens_neg|mirror_concave|mirror_convex|plane_mirror|aperture|object|image|point",x,y,h,f,label,dashed,step}], rays:[{mode:"parallel_then_focus|through_center|focus_then_parallel" 或 points:[[x,y],...],color,dashed,label,step}]`,
      `- circuit_flow（模电）：cols:6, rows:3, components:[{type:"wire|resistor|capacitor|inductor|open|diode|bjt_npn|opamp|cccs|vsource|isource|ground|port|arrow",from:[c,r],to:[c,r],label,value,color,step}]`,
      `- waveform_plot（波形）：xRange:[0,12.56], yRange:[-2,2], xLabel, yLabel, waves:[{kind:"sin|cos|half_rect|full_rect|square|triangle|exp_decay|exp_charge|hysteresis|polyline",amp,freq,color,dashed,label,step,points}], thresholds:[{y,x,label,color,step}]`
    );
  }

  function buildSinglePrompt(node, opts) {
    const pureTextOnly = !!(opts && opts.pureTextOnly);
    const wantDraw = !pureTextOnly && shouldIncludeDrawSchema(node);

    // Handle Problem-Type Overview anchors strictly bound to the overview's family!
    const isOv = String(node.anchorId || "").startsWith("ov:") || node.anchorKind === "overview";
    if (isOv) {
      const mOv = String(node.anchorId || "").match(/^ov:([^:]+)::/);
      const fam = (mOv && FAM_MAP.get(mOv[1])) || (state.overviewFamId && FAM_MAP.get(state.overviewFamId)) || null;
      const kList = fam ? (fam.k_codes || []).map(k => K_MAP[k] ? `${k}(${K_MAP[k]})` : k).slice(0, 8).join("、") : "";
      const motherSteps = fam ? (fam.compare_rows || []).map(r => `- ${stripTexShort(r.step, 24)}：${safeTruncateTex(r.mother || "", 120)}`).join("\n") : "";
      const ovLines = [
        fam ? `【考点题池总览】《${DATA.subject}》${DATA.title} · ${fam.name}` : `【课程】《${DATA.subject}》${DATA.title}`,
        kList ? `涉及知识点：${kList}` : "",
        motherSteps ? `母题计算主线：\n${motherSteps}` : "",
        node.contextSnippet ? `【卡住的位置】${node.contextSnippet}` : "",
        `【我的问题】${node.label}`,
        `请结合上面这类题型的整体思路与计算步骤详细解答：先说本质与判别方法，再讲具体怎么算、不同变形之间差哪一步、考场容易在哪里丢分。矢量请用 \\boldsymbol{} 或 \\vec{} 与标量严格区分；独立公式请单独占一行用 \`$$...$$\` 写。`
      ].filter(Boolean);
      if (!pureTextOnly) appendDrawSchemaLines(ovLines, wantDraw);
      return ovLines.join("\n");
    }

    // Handle Knowledge-Point anchors (kp:<kCode>) with BOTH full K-point content and current problem context!
    const mKp = String(node.anchorId || "").match(/^kp:([^:]+)/);
    if (mKp || node.anchorKind === "kpoint") {
      const kc = mKp ? mKp[1] : "";
      const kd = (kc && K_DETAILS[kc]) || null;
      const kTitle = (kd && kd.title) || (kc && K_MAP[kc]) || kc;
      const p = (node.probId && PROB_MAP.get(node.probId)) || curProb();
      const kpLines = [
        `【知识点】《${DATA.subject}》${DATA.title} · ${kc}${kTitle ? " " + kTitle : ""}`,
        (kd && kd.main) ? `【核心公式/定义】${safeTruncateTex(kd.main, 420)}` : "",
        (kd && kd.explain) ? `【大白话要点】${safeTruncateTex(kd.explain, 260)}` : "",
        (kd && kd.trap) ? `【易错避坑】${safeTruncateTex(kd.trap, 220)}` : "",
        p ? `【当前正在做的题目】${p.title}：${String(p.stem || "").trim()}` : "",
        node.contextSnippet ? `【卡住的位置】${node.contextSnippet}` : "",
        `【我的问题】${node.label}`,
        `请围绕上面这个知识点并结合当前题目详细讲透：先用大白话说明物理/数学含义和适用条件，再讲清公式怎么记、怎么代入当前题、最容易在哪里踩坑。矢量请用 \\boldsymbol{} 或 \\vec{} 与标量严格区分；独立公式请单独占一行用 \`$$...$$\` 写。`
      ].filter(Boolean);
      if (!pureTextOnly) appendDrawSchemaLines(kpLines, wantDraw);
      return kpLines.join("\n");
    }

    // Bind strictly to node's originating problem to prevent cross-problem mixup if user switches problems mid-flight!
    const p = (node.probId && PROB_MAP.get(node.probId)) || curProb();
    const stemClean = p ? String(p.stem || "").trim() : "";
    const ctx = findContextStepForAnchor(node.anchorId);
    // Keep ORIGINAL LaTeX intact (NEVER run stripTexShort on step math sent to AI!)
    const stepLine = (ctx && ctx.step && node.anchorKind !== "problem")
      ? `当前解答步骤（${ctx.step.label || ""} ${ctx.step.title || ""}）：${safeTruncateTex(ctx.step.main || "", 260)}`
      : "";
    const lines = [
      p ? `【题目】《${DATA.subject}》${DATA.title} · ${p.title}：${stemClean}` : `【课程】《${DATA.subject}》${DATA.title}`,
      stepLine,
      node.contextSnippet ? `【卡住的位置】${node.contextSnippet}` : "",
      `【我的问题】${node.label}`,
      `请结合上面这道题目用纯文字和公式一步步详细解答：先说明原理或依据的基础公式，再一步步代入讲清楚（不要跳步）。矢量请用 \\boldsymbol{} 或 \\vec{} 与标量严格区分；独立公式请单独占一行用 \`$$...$$\` 写。`
    ].filter(Boolean);

    if (pureTextOnly) return lines.join("\n");

    appendDrawSchemaLines(lines, wantDraw);

    if (state.predictEnabled) {
      const kNames = (p && p.k_codes ? p.k_codes : []).map(k => K_MAP[k] ? `${k}(${K_MAP[k]})` : k).slice(0, 4).join("、");
      lines.push(
        `\n如果方便，讲解结束后请在末尾补充两个简短小节帮助我巩固自学：`,
        `### 延伸追问`,
        `（列出 2~3 个初学者看完这段后最容易接着问的简短小问题，每行 1 条）`,
        `### 同类变式练习`,
        `（在本章${kNames ? `「${kNames}」` : ""}知识范围内，举 2 道同难度的常见练习变化方向，简要说明换了什么条件、解题哪一步会变）`
      );
    }
    return lines.join("\n");
  }

  function buildSiblingExamPrompt(prob) {
    const vList = (DATA.variants || []).slice(0, 10).map(v => `- ${v.cat}：母题 ${v.base} → 变形 ${v.swap}`).join("\n");
    const kList = Object.entries(K_MAP).slice(0, 16).map(([k, t]) => `${k}(${t})`).join("、");
    return [
      `我正在复习《${DATA.subject}》${DATA.title}，老师给的真题和作业样本很少。`,
      `请你作为命题分析专家，严格依据「四维同级题池逆推法」，以这道题为种子逆推出**同一难度、同一解法层级**的全部可能兄弟考题：`,
      `【种子题目】${prob.title}：${prob.stem}`,
      `【本章已讲知识点边界（严禁超纲）】${kList}`,
      vList ? `【本章已知变形维度】\n${vList}` : "",
      `\n【请按以下四维输出】`,
      `1. **对象同族轴**（换载体不换解法）`,
      `2. **条件对称轴**（换边界/初值/正负号/正反系统）`,
      `3. **操作逆向轴**（正算 ↔ 反推未知参数）`,
      `4. **工具边界说明**（哪些看起来像但超纲，明确标为 D 级暂缓）`,
      `每道候选兄弟题请写：题干简述 + 与原题的关键变化点 + 解题路径改哪一步 + 证据强弱[B/C/D]。独立公式单独成行写 \`$$...$$\`。`
    ].filter(Boolean).join("\n");
  }

  function buildWeaknessStats() {
    const refCounts = {};
    const kindCounts = {};
    let maxDepth = 0;
    (state.askLog || []).forEach(it => {
      kindCounts[it.anchorKind] = (kindCounts[it.anchorKind] || 0) + 1;
      if (it.depth > maxDepth) maxDepth = it.depth;
      (it.refs || []).forEach(r => { refCounts[r] = (refCounts[r] || 0) + 1; });
    });
    const rankedRefs = Object.entries(refCounts).sort((a, b) => b[1] - a[1]);
    return { total: (state.askLog || []).length, rankedRefs, kindCounts, maxDepth };
  }

  function buildWeaknessPrompt() {
    const ws = buildWeaknessStats();
    const lines = [
      `我正在复习《${DATA.subject}》${DATA.title}，下面是我在无框黑板刷题时亲手留下的 ${ws.total} 条真实卡点提问。`,
      `请帮我做一次精准的**薄弱点根因诊断**（不要泛泛安慰，直接指出底层共性漏洞与补救顺序）：`,
      ws.rankedRefs.length ? `【高频卡点编号】${ws.rankedRefs.map(([r, c]) => `${r}(${c}次${K_MAP[r] ? "·" + K_MAP[r] : ""})`).join("、")}` : "",
      `\n【我的真实提问记录】`,
      ...(state.askLog || []).slice(-30).map((it, i) =>
        `${i + 1}. [${it.probTitle || "本题"}${it.stepId ? " / " + it.stepId : ""} · ${it.anchorKind} · 深${it.depth}层] ${it.label}`
      ),
      `\n【请输出 3 部分】`,
      `1. 我反复卡住的 2~3 个**底层共性知识漏洞**（高数/代数/物理概念/方法选型）；`,
      `2. 考前按投入产出比排序的**最优先补救清单**（先补哪 1 个能顺带打通最多题）；`,
      `3. 针对我的最大漏洞，出 2 道 1 分钟微诊断小题让我自检。`
    ].filter(Boolean);
    return lines.join("\n");
  }

  function renderLiveStatusHtml(nodeId) {
    const live = nodeLiveStatus.get(nodeId);
    if (!live) return "";
    if (live.isError) {
      return `<div class="inline-status is-err" data-live-status="${escapeHtml(nodeId)}">${escapeHtml(live.text)}<div style="display:flex;gap:6px;margin-top:6px;flex-wrap:wrap;"><button class="pill pill-sm pill-primary" type="button" data-action="retry-node" data-id="${escapeHtml(nodeId)}">🔄 重试</button><button class="pill pill-sm pill-emerald" type="button" data-action="pull-latest-node" data-id="${escapeHtml(nodeId)}" title="若 Gemini 页面已生成完，直接一键抓回原位">📥 补拉最新回答</button><button class="pill pill-sm" type="button" data-action="copy-node-prompt" data-id="${escapeHtml(nodeId)}">📋 复制</button></div></div>`;
    }
    return `<div class="inline-status" data-live-status="${escapeHtml(nodeId)}"><span class="pulse-dot"></span><span class="live-txt">${escapeHtml(live.text)}</span></div>`;
  }

  // Incremental DOM-only status updater: NEVER rebuilds boardTrack during streaming (zero lag, zero input loss!)
  function updateNodeLiveStatusDom(nodeId) {
    const block = document.querySelector(`.branch-block[data-node-id="${CSS.escape(nodeId)}"]`);
    if (block) {
      const slot = block.querySelector(`[data-live-slot="${CSS.escape(nodeId)}"]`);
      if (slot) {
        slot.innerHTML = renderLiveStatusHtml(nodeId);
        scheduleConnectors();
      }
    }
    // Keep topbar live/deep pills fresh without touching boardTrack DOM
    renderHeader();
    if (deepTreeOpen) renderDeepTreePopover();
  }

  function resolveFullPathForAnchor(anchorId, probObj) {
    const p = probObj || curProb();
    const path = [];
    const seen = new Set();
    let cur = String(anchorId || "");
    for (let guard = 0; guard < 12 && cur && !seen.has(cur); guard++) {
      seen.add(cur);
      path.unshift(cur);
      // 1. Direct child of a branch node MUST be checked BEFORE Col 0 prefix checks
      //    (because a branch node id looks like "<prob>::stem::L0-qabc12"!)
      const direct = findBranchNode(cur);
      if (direct && direct.anchorId && direct.anchorId !== cur) {
        cur = direct.anchorId;
        continue;
      }
      // 2. Attached to an atomic line / gap / highlight inside a branch node
      const stripped = cur.replace(/^(?:gap:|hl:)/, "");
      let bestOwner = null;
      for (const list of Object.values(state.branches)) {
        for (const n of (list || [])) {
          if (stripped.startsWith(n.id + "::") && (!bestOwner || n.id.length > bestOwner.id.length)) {
            bestOwner = n;
          }
        }
      }
      if (bestOwner) {
        const f = findBranchNode(bestOwner.id);
        if (f && f.anchorId && f.anchorId !== cur) {
          cur = f.anchorId;
          continue;
        }
      }
      // 3. Step detail lines inside Col 1 (format: <stepId>-det::L...) or Knowledge-point lines (kp:<kCode>::main/exp/trap::L...)
      if (p) {
        const detStep = (p.steps || []).find(s => stripped.startsWith(`${s.id}-det::`));
        if (detStep && detStep.id !== cur) {
          cur = detStep.id;
          continue;
        }
      }
      const mKpLine = stripped.match(/^(kp:[^:]+)::(?:main|exp|trap)::/);
      if (mKpLine && mKpLine[1] !== cur) {
        cur = mKpLine[1];
        continue;
      }
      // 4. Reached Col 0 root anchor
      break;
    }
    return path;
  }

  function belongsToProblem(anchorId, node, p) {
    if (!p) return false;
    if (node && node.probId) return node.probId === p.id;
    const s = String(anchorId || "");
    if (s.includes(p.id + "::") || s.includes(p.id + "-")) return true;
    return (p.steps || []).some(st => s === st.id || s.includes(st.id + "::") || s.includes(st.id + "-"));
  }

  function collectProblemDeepTree(p) {
    if (!p) return { items: [], maxDepth: 0, byDepth: new Map() };
    const items = [];
    for (const [aid, list] of Object.entries(state.branches)) {
      if (!Array.isArray(list) || !list.length) continue;
      list.forEach(node => {
        if (!belongsToProblem(aid, node, p)) return;
        const fullPath = resolveFullPathForAnchor(aid, p);
        const depth = fullPath.length; // Col 1 -> 1, Col 2 -> 2, ...
        const live = nodeLiveStatus.get(node.id);
        const isRunning = !!(live && !live.isError);
        const isUnread = unreadAnswerNodes.has(node.id);
        const sub = subtreeStats(node.id);
        items.push({
          nodeId: node.id,
          anchorId: aid,
          probId: node.probId || p.id,
          depth,
          fullPath,
          loc: describeAnchorLocation(aid),
          label: node.label || "追问",
          excerptHtml: node.answer ? makeAnswerExcerptHtml(node.answer, 110) : "",
          hasAnswer: !!(node.answer && String(node.answer).trim()),
          pending: !!node.pending,
          hasDraw: !!node.drawSpec,
          subTotal: sub.total,
          isRunning,
          liveText: isRunning ? live.text : "",
          isUnread
        });
      });
    }
    // Sort: unread first, then running, then deeper / path order
    items.sort((a, b) => {
      if (a.isUnread !== b.isUnread) return a.isUnread ? -1 : 1;
      if (a.isRunning !== b.isRunning) return a.isRunning ? -1 : 1;
      if (a.depth !== b.depth) return b.depth - a.depth;
      return a.fullPath.join("/").localeCompare(b.fullPath.join("/"));
    });
    const byDepth = new Map();
    items.forEach(it => {
      if (!byDepth.has(it.depth)) byDepth.set(it.depth, []);
      byDepth.get(it.depth).push(it);
    });
    const maxDepth = items.reduce((m, it) => Math.max(m, it.depth), 0);
    return { items, maxDepth, byDepth };
  }

  function jumpToDeepNode(nodeId, probIdHint) {
    const f = findBranchNode(nodeId);
    if (!f || !f.node) return;
    const node = f.node;
    const targetProbId = node.probId || probIdHint || state.currentProbId;
    if (targetProbId && targetProbId !== state.currentProbId && PROB_MAP.has(targetProbId)) {
      switchProblem(targetProbId, -1, true);
    }
    const p = curProb();
    const fullPath = resolveFullPathForAnchor(f.anchorId, p);
    node.collapsed = false;
    unreadAnswerNodes.delete(node.id);
    expandedDepthSlivers.delete(fullPath.length);
    deepTreeOpen = false;
    const pop = document.getElementById("deepTreePopover");
    if (pop) pop.classList.remove("open");
    state.onlyMain = false;
    state.activePath = fullPath;
    saveState();
    renderBoard(true);

    const targetColLevel = fullPath.length;
    setTimeout(() => {
      const targetCol = document.getElementById(`col_${targetColLevel}`);
      const sc = document.getElementById("boardScroll");
      if (targetCol && sc) {
        const col0El = document.getElementById("col_0");
        const pinOffset = (state.pinned && col0El) ? (col0El.offsetWidth + 16) : 16;
        sc.scrollTo({ left: Math.max(0, targetCol.offsetLeft - pinOffset), behavior: "smooth" });
        const block = targetCol.querySelector(`.branch-block[data-node-id="${CSS.escape(node.id)}"]`);
        if (block) {
          document.querySelectorAll(".flash-anchor").forEach(x => x.classList.remove("flash-anchor"));
          block.scrollIntoView({ behavior: "smooth", block: "center" });
          block.classList.add("flash-anchor");
          clearTimeout(flashAnchorTimer);
          flashAnchorTimer = setTimeout(() => {
            document.querySelectorAll(".flash-anchor").forEach(x => x.classList.remove("flash-anchor"));
          }, 1800);
        }
      }
      scheduleConnectors();
    }, 60);
  }

  function ensureDeepTreePopover() {
    let pop = document.getElementById("deepTreePopover");
    if (!pop) {
      pop = document.createElement("div");
      pop.id = "deepTreePopover";
      pop.setAttribute("role", "dialog");
      pop.setAttribute("aria-label", "全题深栏缩略总览");
      document.body.appendChild(pop);
    }
    return pop;
  }

  function renderDeepTreePopover() {
    const pop = ensureDeepTreePopover();
    if (!deepTreeOpen) { pop.classList.remove("open"); return; }
    const p = curProb();
    const { items, maxDepth } = collectProblemDeepTree(p);
    // Also surface any unread answers from other problems at top!
    const otherUnread = Array.from(unreadAnswerNodes.values()).filter(u => u.probId && p && u.probId !== p.id);

    const otherHtml = otherUnread.map(u => {
      const op = PROB_MAP.get(u.probId);
      return `
        <div class="deep-item is-unread" data-action="jump-deep-node" data-node-id="${escapeHtml(u.nodeId)}" data-prob-id="${escapeHtml(u.probId)}">
          <div class="deep-item-meta">
            <div style="display:flex;gap:4px;align-items:center;flex-wrap:wrap;">
              <span class="deep-col-badge lvl-deep">跨题 · Col ${u.depth}</span>
              <span class="qa-loc-tag">${escapeHtml(op ? stripTexShort(op.title, 14) : u.probId)}</span>
              <span class="deep-status-new">✨ 刚出答案</span>
            </div>
          </div>
          <div class="qa-preview-q">${escapeHtml(stripTexShort(u.label, 52))}</div>
        </div>
      `;
    }).join("");

    const curHtml = items.map(it => {
      const cls = ["deep-item", it.isUnread ? "is-unread" : "", it.isRunning ? "is-running" : ""].filter(Boolean).join(" ");
      const ansHtml = it.isRunning
        ? `<div class="qa-preview-ans" style="color:var(--gold);">${escapeHtml(it.liveText)}</div>`
        : (it.excerptHtml ? `<div class="qa-preview-ans">${it.excerptHtml}</div>` : `<div class="qa-preview-ans is-pending">⏳ 待回答</div>`);
      return `
        <div class="${cls}" style="margin-left:${Math.min(3, it.depth - 1) * 10}px;" data-action="jump-deep-node" data-node-id="${escapeHtml(it.nodeId)}" data-prob-id="${escapeHtml(it.probId)}">
          <div class="deep-item-meta">
            <div style="display:flex;gap:4px;align-items:center;flex-wrap:wrap;">
              <span class="deep-col-badge ${it.depth >= 2 ? "lvl-deep" : ""}">Col ${it.depth}</span>
              <span class="qa-loc-tag">📍 ${escapeHtml(it.loc)}</span>
              ${it.hasDraw ? `<span class="qa-diag-tag">🎨 含图</span>` : ""}
              ${it.isUnread ? `<span class="deep-status-new">✨ 刚出答案</span>` : ""}
              ${it.isRunning ? `<span class="deep-status-run">⏳ 生成中</span>` : ""}
            </div>
            <span class="muted" style="font-size:10.5px;">直达 ➔</span>
          </div>
          <div class="qa-preview-q">${escapeHtml(stripTexShort(it.label, 52))}</div>
          ${ansHtml}
        </div>
      `;
    }).join("");

    pop.innerHTML = `
      <div class="deep-pop-head">
        <div>
          <div style="font-size:13px;font-weight:700;color:#e2ceff;">🌳 深栏追问缩略（共 ${items.length} 问 · 最深 Col ${maxDepth}）</div>
          <div class="muted" style="font-size:11px;">点任意条目直接展开整条深层路径并高亮该回答</div>
        </div>
        <button class="pill pill-sm" type="button" data-action="close-deep-tree">关闭</button>
      </div>
      <div class="deep-pop-body">
        ${otherHtml}
        ${curHtml || `<div class="muted" style="padding:10px;">本题暂无深层追问。</div>`}
      </div>
    `;
    pop.classList.add("open");
  }

  function applyAnswerToNode(node, rawAnswer) {
    const parsed = parseStructuredSections(rawAnswer);
    node.answer = stripAnchorHeaders(parsed.main || rawAnswer);
    node.nextQuestions = parsed.nextQuestions || [];
    node.siblingExams = parsed.siblingExams || "";
    node.drawSpec = parsed.drawSpec || "";
    node.pending = false;
    node.collapsed = false;
    nodeLiveStatus.delete(node.id);
    if (state.statuses[node.id] === "stuck") delete state.statuses[node.id];

    const probObj = (node.probId && PROB_MAP.get(node.probId)) || curProb();
    const fullPath = resolveFullPathForAnchor(node.anchorId, probObj);
    const depth = fullPath.length;
    const isCurrentlyVisible = (!node.probId || node.probId === state.currentProbId)
      && state.activePath.includes(node.anchorId);

    if (!isCurrentlyVisible) {
      unreadAnswerNodes.set(node.id, {
        nodeId: node.id,
        anchorId: node.anchorId,
        probId: node.probId || (probObj ? probObj.id : ""),
        label: node.label || "追问",
        depth,
        ts: Date.now()
      });
    } else {
      unreadAnswerNodes.delete(node.id);
    }

    saveState();
    if (!node.probId || node.probId === state.currentProbId) {
      renderBoard(false);
    } else {
      renderHeader();
    }
    if (deepTreeOpen) renderDeepTreePopover();
    renderBasketDrawer();

    if (!isCurrentlyVisible) {
      toast(`✨ Col ${depth}「${stripTexShort(node.label, 14)}」刚出答案 · 点此直达 ➔`, () => jumpToDeepNode(node.id, node.probId));
    } else {
      toast("✅ 回答已原位拆成无框原子行");
    }
  }

  let globalReqSeq = 0;

  /* ---------------------------------------------------------------
   * Direct in-place ask (NEVER forces basket drawer open; incremental status updates!)
   * --------------------------------------------------------------- */
  async function askNodeInPlace(node, requestedMode, overridePrompt, opts) {
    const reqOpts = opts || {};
    const mySeq = ++globalReqSeq;
    node._reqSeq = mySeq;
    if (!node.probId) node.probId = state.currentProbId;

    let mode = requestedMode === "auto" ? preferredDirectMode() : requestedMode;
    if (mode === "none" || (mode === "web" && !bridgeState.connected)) {
      nodeLiveStatus.set(node.id, { text: "🔌 正在探测网页版插件连接…", isError: false });
      updateNodeLiveStatusDom(node.id);
      await probeBridge(1600);
      if (node._reqSeq !== mySeq) return;
      mode = requestedMode === "auto" ? preferredDirectMode() : requestedMode;
    }
    if (mode === "none") {
      nodeLiveStatus.set(node.id, { text: bridgeDisconnectHint(), isError: true });
      updateNodeLiveStatusDom(node.id);
      return;
    }
    const prompt = overridePrompt || buildSinglePrompt(node, reqOpts);
    nodeLiveStatus.set(node.id, {
      text: reqOpts._retriedRefusal
        ? "🔄 检测到 Gemini 误触发文本限制，已自动切换纯文字新对话重问中…"
        : (mode === "web" ? "[1/4] 正在后台静默发给网页版 Gemini（不会跳页）…" : "⏳ 正在请求 Gemini API（原位等待）…"),
      isError: false
    });
    updateNodeLiveStatusDom(node.id);
    try {
      const ans = mode === "web"
        ? await askGeminiWeb(prompt, msg => {
            if (node._reqSeq !== mySeq) return;
            nodeLiveStatus.set(node.id, { text: msg, isError: false });
            updateNodeLiveStatusDom(node.id);
          }, { freshChat: !!reqOpts.freshChat })
        : await callGeminiApi(prompt);
      if (node._reqSeq !== mySeq) return;
      // Auto-heal canned Gemini refusals ("我只是一个文本 AI，在这方面没法帮到你" / "我只是一个语言模型")
      if (isModelRefusal(ans) && !reqOpts._retriedRefusal) {
        await askNodeInPlace(node, mode, buildSinglePrompt(node, { pureTextOnly: true }), {
          pureTextOnly: true,
          freshChat: true,
          _retriedRefusal: true
        });
        return;
      }
      applyAnswerToNode(node, ans);
    } catch (err) {
      if (node._reqSeq !== mySeq) return;
      const msg = err.message === "EXT_NOT_CONNECTED"
        ? "未检测到网页版 Gemini 桥接插件。请点顶部「🔌 网页版插件」确认已刷新插件并开启「允许访问文件网址」。"
        : (err.message === "NO_KEY" ? "未填写 Gemini API Key。" : err.message);
      nodeLiveStatus.set(node.id, { text: "⚠️ " + msg, isError: true });
      updateNodeLiveStatusDom(node.id);
    }
  }

  function buildPackPrompt(overrideItems) {
    const picked = overrideItems || collectBasketItems().filter(it => !state.basketExcluded[it.id]);
    const p = curProb();
    const lines = [
      `我正在学习《${DATA.subject}》${DATA.title}。`,
      p ? `【当前题目】${p.title}：${p.stem}` : ""
    ].filter(Boolean);
    if (picked.length) {
      lines.push(`\n【我主动勾选的 ${picked.length} 个卡点，请保留锚点标题逐条零跳步解答】`);
      picked.forEach(it => {
        lines.push(`\n=== [${it.id}] ===`);
        if (it.context) lines.push(`上下文：${it.context}`);
        lines.push(`疑问：${it.question}`);
      });
    }
    if ((state.globalNote || "").trim()) lines.push(`\n【补充说明】${state.globalNote.trim()}`);
    lines.push(`\n【输出约束】每段前单独一行写 \`=== [对应ID] ===\`；独立公式单独成行写 \`$$...$$\`；禁止跳步词。`);
    return lines.join("\n");
  }

  function collectBasketItems() {
    const items = [];
    const seen = new Set();
    Object.entries(state.statuses).forEach(([id, v]) => {
      if (v !== "stuck" || seen.has(id)) return;
      seen.add(id);
      const f = findBranchNode(id);
      if (f) {
        items.push({ id, title: f.node.label, context: f.node.contextSnippet || "", question: f.node.label });
      } else {
        const txt = LINE_TEXT_MAP.get(id) || id;
        items.push({ id, title: stripTexShort(txt, 26), context: txt, question: "这一行没看懂，请零跳步逐符号拆解。" });
      }
    });
    return items;
  }

  /* ---------------------------------------------------------------
   * Rendering (frameless dark blackboard)
   * --------------------------------------------------------------- */
  function renderComposerHtml(anchorKey) {
    if (!activeComposer || activeComposer.afterElKey !== anchorKey) return "";
    const c = activeComposer;
    const mode = preferredDirectMode();
    const enterHint = mode === "web"
      ? "写下疑问，回车直接问后台网页版 Gemini（不跳页）"
      : (mode === "api" ? "写下疑问，回车直接问 Gemini API" : "写下疑问（需先连插件或填 API Key）");
    const quickChipsHtml = c.anchorKind === "problem" ? `
      <div class="composer-quick-row">
        <button class="quick-ask-chip" type="button" data-action="composer-quick" data-q="这道题的题干我有点看蒙了，请用大白话翻译一下已知条件和到底要求什么">💡 大白话翻译题干</button>
        <button class="quick-ask-chip" type="button" data-action="composer-quick" data-q="拿到这道题，第一步应该怎么思考和破题？为什么想到用这个方法？">🧭 第一步怎么破题</button>
        <button class="quick-ask-chip" type="button" data-action="composer-quick" data-q="做这道题最容易审错题、漏条件或算错的坑有哪些？">⚠️ 最容易踩什么坑</button>
      </div>
    ` : (c.anchorKind === "overview" ? `
      <div class="composer-quick-row">
        <button class="quick-ask-chip" type="button" data-action="composer-quick" data-q="请用大白话讲透这类题到底在考什么物理/数学本质，怎么一眼认出是这一类题？">💡 大白话讲透本质</button>
        <button class="quick-ask-chip" type="button" data-action="composer-quick" data-q="考场上遇到这一类题，从审题到选公式的通用判断流程是什么？">🧭 怎么判断用哪套步骤</button>
        <button class="quick-ask-chip" type="button" data-action="composer-quick" data-q="如果我时间不够，这类题抓哪 1~2 个核心变形最划算？最容易在哪里丢分？">⚠️ 怎么抢分避坑</button>
      </div>
    ` : "");
    return `
      <div class="inline-composer" id="inlineComposer">
        ${c.contextSnippet ? `<div class="composer-ctx">${escapeHtml(c.contextSnippet)}</div>` : ""}
        ${quickChipsHtml}
        <input class="input" id="composerInput" type="text" value="${escapeHtml(c.defaultLabel || "")}" placeholder="${escapeHtml(enterHint)}">
        <div class="composer-row">
          <button class="pill pill-sm pill-primary" type="button" data-action="composer-submit" data-mode="auto">➔ 直接问 Gemini</button>
          <button class="pill pill-sm pill-draw ${state.drawMode ? "active" : ""}" type="button" data-action="toggle-draw" title="默认按需自动配图；点亮则强制本次必配示意图">${state.drawMode ? "🎨 必画图✓" : "🎨 按需画图"}</button>
          <button class="pill pill-sm pill-violet ${state.predictEnabled ? "active" : ""}" type="button" data-action="toggle-predict">🔮 预判+逆推${state.predictEnabled ? "✓" : ""}</button>
          <button class="pill pill-sm" type="button" data-action="composer-cancel">取消</button>
        </div>
      </div>
    `;
  }

  function renderAtomicSequence(lines, colLevel) {
    if (!lines.length) return "";
    const out = [];
    for (let i = 0; i < lines.length; i++) {
      const ln = lines[i];
      LINE_TEXT_MAP.set(ln.id, ln.kind === "formula" ? `$$${ln.text}$$` : ln.text);
      const isExpLine = state.activePath[colLevel] === ln.id;
      const isStuck = state.statuses[ln.id] === "stuck";
      const cls = ["atomic-line", ln.kind === "formula" ? "atomic-formula" : "", isExpLine ? "active-anchor" : ""].filter(Boolean).join(" ");
      const inner = ln.kind === "formula" ? renderTex(ln.text, true) : renderRichText(ln.text, ln.id);
      out.push(`
        <div class="${cls}" data-line-id="${escapeHtml(ln.id)}" data-col-level="${colLevel}" data-anchor-el="${escapeHtml(ln.id)}">
          ${inner}${inlineArrowHtml(ln.id, null, isExpLine)}
          <span class="line-tools">
            <button class="tiny-btn" type="button" data-action="compose-line" data-line-id="${escapeHtml(ln.id)}" data-level="${colLevel}" title="在此行向右直问">+</button>
            <button class="tiny-btn stuck-btn ${isStuck ? "is-on" : ""}" type="button" data-action="toggle-stuck" data-id="${escapeHtml(ln.id)}" title="可选：记入提问篮">?</button>
          </span>
        </div>
        ${renderComposerHtml(ln.id)}
      `);
      if (i < lines.length - 1) {
        const nextLn = lines[i + 1];
        const gapId = `gap:${ln.id}__${nextLn.id}`;
        const gapSt = subtreeStats(gapId);
        const isExpGap = state.activePath[colLevel] === gapId;
        out.push(`
          <div class="gap-slot ${gapSt.total ? "has-branch" : ""}" data-gap-id="${escapeHtml(gapId)}" data-prev-id="${escapeHtml(ln.id)}" data-next-id="${escapeHtml(nextLn.id)}" data-level="${colLevel}" data-anchor-el="${escapeHtml(gapId)}" data-action="compose-gap">
            ${gapSt.total ? inlineArrowHtml(gapId, `↪ 变形 ${gapSt.total}条`, isExpGap) : `<span class="gap-lbl">+ 问这两行怎么变的</span>`}
          </div>
          ${renderComposerHtml(gapId)}
        `);
      }
    }
    return out.join("");
  }

  function computeFamilyStudyPlan(f) {
    const probs = (f.prob_ids || []).map(pid => PROB_MAP.get(pid)).filter(Boolean);
    const cmpRows = Array.isArray(f.compare_rows) ? f.compare_rows : [];
    const diffByPid = new Map();
    const diffByLabel = new Map();

    cmpRows.forEach(cr => {
      const stepLbl = stripTexShort(cr.step || "", 20);
      (cr.variants || []).forEach(v => {
        const rec = {
          step: stepLbl,
          same: !!v.same,
          cause: String(v.cause || "").trim(),
          diff: String(v.diff || "").trim(),
          label: String(v.label || "").trim(),
          anchor: String(v.anchor || "").trim()
        };
        if (v.anchor) {
          if (!diffByPid.has(v.anchor)) diffByPid.set(v.anchor, []);
          diffByPid.get(v.anchor).push(rec);
        }
        if (rec.label) {
          if (!diffByLabel.has(rec.label)) diffByLabel.set(rec.label, []);
          diffByLabel.get(rec.label).push(rec);
        }
      });
    });

    const enriched = probs.map(p => {
      let recs = diffByPid.get(p.id) || [];
      if (!recs.length) {
        for (const [lbl, list] of diffByLabel.entries()) {
          if (lbl && String(p.title || "").includes(lbl)) { recs = list; break; }
        }
      }
      const changed = recs.filter(r => !r.same && (r.diff || r.cause));
      const sameOnly = recs.length > 0 && changed.length === 0;
      const tagsStr = (p.tags || []).join(" ") + " " + String(p.title || "");
      const isMother = (f.mother_prob_id && p.id === f.mother_prob_id) || (sameOnly && recs.some(r => r.same));
      const isExam = p.priority_tier === "tier2_exam" || /真题/.test(tagsStr);
      const isHw = /作业/.test(tagsStr);
      const isPpt = /PPT|课堂|例题/.test(tagsStr);
      const isVar = !!p.is_variant || p.priority_tier === "tier4_var";
      const hasCause = changed.some(r => r.cause);

      let score = 0;
      const reasons = [];
      if (isMother) { reasons.push("母题 · 覆盖完整步骤"); score += 100; }
      if (isExam) { reasons.push("真题同源"); score += 40; }
      if (isHw) { reasons.push("老师作业"); score += 25; }
      if (isPpt && !isHw) { reasons.push("PPT例题"); score += 15; }
      if (changed.length > 0) {
        reasons.push(`改 ${changed.length} 步`);
        score += Math.min(changed.length * 6, 18);
      }
      if (hasCause) score += 8;
      if (isVar) { reasons.push("变式补充"); score -= 10; }

      const sig = changed.map(r => `${r.step}:${stripTexShort(r.cause || r.diff, 14)}`).join("|");
      return { p, changed, sameOnly, isMother, isExam, isHw, isPpt, isVar, hasCause, score, reasons, sig };
    });

    const motherItems = enriched.filter(x => x.isMother);
    let mother = motherItems[0] || null;
    if (!mother && enriched.length) {
      mother = [...enriched].sort((a, b) => (b.p.steps || []).length - (a.p.steps || []).length || b.score - a.score)[0];
      mother = Object.assign({}, mother, { isMother: true, reasons: ["代表母题 · 步骤最全", ...mother.reasons] });
    }
    const motherId = mother ? mother.p.id : "";
    const rest = enriched.filter(x => x.p.id !== motherId).sort((a, b) => b.score - a.score);

    const high = [];
    const bridge = [];
    const skip = [];
    const seenSigs = new Set();

    rest.forEach(item => {
      if ((item.isExam || item.isHw || (item.isPpt && item.changed.length >= 2)) && high.length < 3) {
        high.push(item);
        if (item.sig) seenSigs.add(item.sig);
      } else if (item.changed.length > 0 && (!item.sig || !seenSigs.has(item.sig))) {
        bridge.push(item);
        if (item.sig) seenSigs.add(item.sig);
      } else if (item.isExam || item.isHw) {
        high.push(item);
      } else {
        skip.push(item);
      }
    });

    return { mother, high, bridge, skip, total: probs.length };
  }

  function renderFamilyOverviewColumnHtml(f) {
    const fid = f.id;
    const probs = (f.prob_ids || []).map(pid => PROB_MAP.get(pid)).filter(Boolean);
    const formCounts = {};
    probs.forEach(p => { const fm = detectPaperForm(p); formCounts[fm] = (formCounts[fm] || 0) + 1; });
    const reuseCnt = famReuseCount(f);
    const t14 = famT14Tier(f);
    const prof = computePoolProfile(f, probs, formCounts, reuseCnt);
    const plan = computeFamilyStudyPlan(f);
    const ovHeadAnchor = `ov:${fid}::head`;

    // Block 1: Positioning, roles, K points & math risks (ALL atomic lines!)
    const roleChips = prof.roles.map(r => `<span class="fam-chip ${r.cls}">${escapeHtml(r.label)}</span>`).join("");
    const metaRawLines = [
      `**考场定位**：${prof.style}`,
      f.sub ? `**本类概览**：${f.sub}` : "",
      ...(f.k_codes || []).map(kc => {
        const kd = K_DETAILS[kc];
        const title = (kd && kd.title) || K_MAP[kc] || "";
        const main = (kd && kd.main) ? ` — ${safeTruncateTex(kd.main, 220)}` : "";
        return `**${kc}${title ? " · " + title : ""}**${main}`;
      }),
      ...((f.math_risks || []).map(r => `⚠️ **易错二级结论（${r.cat || "数学"}）**：${r.name}`))
    ].filter(Boolean).join("\n");

    const csRefSet = new Set();
    (f.k_codes || []).forEach(kc => {
      const kd = K_DETAILS[kc];
      (kd && kd.refs ? kd.refs : []).forEach(r => { if (String(r).startsWith("Q") && CS_MAP.has(r)) csRefSet.add(r); });
    });
    const csChips = Array.from(csRefSet).map(cid =>
      `<button class="cs-chip" type="button" data-action="open-cs" data-cs="${escapeHtml(cid)}">📋 ${escapeHtml(cid)} · ${escapeHtml(CS_MAP.get(cid).title)}</button>`
    ).join("");

    // Block 2: Mother computation skeleton (ALL atomic lines!)
    const cmpRows = Array.isArray(f.compare_rows) ? f.compare_rows : [];
    const skeletonHtml = cmpRows.length ? cmpRows.map((cr, idx) => {
      const stepLines = splitToAtomicLines(cr.mother || "", `ov:${fid}::sk${idx}`);
      return `
        <div class="ov-step-row">
          <div class="ov-step-lbl">${renderRichText(cr.step || `Step ${idx}`)}</div>
          ${renderAtomicSequence(stepLines, 0)}
        </div>
      `;
    }).join("") : `<div class="muted">本考点题池暂未提取步骤对照骨架，可直接点下方代表题进入主线拆解。</div>`;

    // Block 3: Variation comparison (where changed -> how computation changes, ALL atomic lines!)
    const diffsHtml = cmpRows.map((cr, idx) => {
      const changedVars = (cr.variants || []).filter(v => !v.same && (v.diff || v.cause));
      if (!changedVars.length) return "";
      const rows = changedVars.map((v, vi) => {
        const lineTxt = [
          v.cause ? `**变动**：${v.cause}` : "",
          v.diff ? `**计算变化**：${v.diff}` : ""
        ].filter(Boolean).join(" → ");
        const jumpBtn = v.anchor
          ? `<button class="ov-prob-jump" type="button" data-action="pick-prob" data-prob-id="${escapeHtml(v.anchor)}" title="点击切到这道题的黑板开做">↗ ${escapeHtml(v.label || "查看该题")}</button>`
          : `<span class="ov-prob-lbl">${escapeHtml(v.label || "")}</span>`;
        return `
          <div class="ov-var-row">
            <div class="ov-var-head">${jumpBtn}</div>
            ${renderAtomicSequence(splitToAtomicLines(lineTxt, `ov:${fid}::df${idx}_${vi}`), 0)}
          </div>
        `;
      }).join("");
      return `
        <div class="ov-diff-group">
          <div class="ov-step-lbl">${renderRichText(cr.step || `Step ${idx}`)} · 变形对照（${changedVars.length} 处）</div>
          ${rows}
        </div>
      `;
    }).filter(Boolean).join("");

    // Block 4: 4-tier drilling efficiency plan (ALL atomic lines + clickable jumps!)
    const renderTierItem = (it, keyPrefix, badgeCls) => {
      const reasonTxt = it.reasons.join(" · ") || "常规练习";
      const diffBrief = it.changed.slice(0, 2).map(r => `${r.step}：${r.cause || r.diff}`).join("；");
      const lineTxt = diffBrief
        ? `**推荐理由**：${reasonTxt} ｜ **差异**：${diffBrief}`
        : `**推荐理由**：${reasonTxt}`;
      return `
        <div class="ov-plan-item ${badgeCls}">
          <div class="ov-plan-top">
            <button class="ov-plan-title" type="button" data-action="pick-prob" data-prob-id="${escapeHtml(it.p.id)}" title="点击进入该题做题黑板">↗ ${renderRichText(it.p.title)}</button>
            <div class="ov-plan-tags">${renderPrioritySourceTags(it.p)}</div>
          </div>
          ${renderAtomicSequence(splitToAtomicLines(lineTxt, `ov:${fid}::${keyPrefix}_${it.p.id}`), 0)}
        </div>
      `;
    };

    const planHtml = `
      ${plan.mother ? `
        <div class="ov-tier-title is-mother">① 一通百通 · 母题（必做 1 题）</div>
        ${renderTierItem(plan.mother, "m", "is-mother")}
      ` : ""}
      ${plan.high.length ? `
        <div class="ov-tier-title is-high">② 考场最可能出 · 高权重代表（必做 ${plan.high.length} 题）</div>
        ${plan.high.map((it, i) => renderTierItem(it, "h" + i, "is-high")).join("")}
      ` : ""}
      ${plan.bridge.length ? `
        <div class="ov-tier-title is-bridge">③ 补齐盲区 · 最小变式集（按需选 ${Math.min(plan.bridge.length, 3)}/${plan.bridge.length} 题）</div>
        ${plan.bridge.map((it, i) => renderTierItem(it, "b" + i, "is-bridge")).join("")}
      ` : ""}
      ${plan.skip.length ? `
        <details class="ov-skip-box">
          <summary>④ 同构重复 / 低增量题（${plan.skip.length} 题 · 可跳过或考前速扫）</summary>
          <div style="margin-top:6px;">
            ${plan.skip.map((it, i) => renderTierItem(it, "s" + i, "is-skip")).join("")}
          </div>
        </details>
      ` : ""}
    `;

    // Block 5: Time-budget strategy (ALL atomic lines!)
    const firstHigh = plan.high[0] ? stripTexShort(plan.high[0].p.title, 20) : (plan.mother ? stripTexShort(plan.mother.p.title, 20) : "任选 1 题");
    const motherName = plan.mother ? stripTexShort(plan.mother.p.title, 20) : "母题";
    const timeRaw = [
      `**极速保命（3–5 分钟）**：看懂上方母题骨架，只做 **${firstHigh}**。`,
      `**高效通关（10–15 分钟）**：做透母题 **${motherName}** + ${plan.high.length ? `${plan.high.length} 道高权重代表` : "变化最大的 1–2 道变式"}。`,
      `**完整收口**：再把「④ 同构重复」折叠区扫一遍题干，确认自己第一反应都能套上母题步骤。`
    ].join("\n");

    return `
      <section class="col col-main ov-col ${state.pinned ? "pinned" : ""}" id="col_0" data-col-level="0"${colWidthAttr(0)}>
        <div class="col-head">
          <div class="col-head-meta">
            <div class="col-badge">COL 0 · 🧭 考点题池总览（全部内容皆可追问）</div>
            <div class="col-title">${escapeHtml(stripTexShort(f.name, 26))} · 共 ${probs.length} 题</div>
          </div>
          <div style="display:flex;gap:4px;flex:0 0 auto;">
            <button class="pill pill-sm pill-primary" type="button" data-action="close-fam-overview" title="返回做题黑板">↩ 回到做题</button>
          </div>
        </div>
        <div class="col-body" id="colBody_0">
          <div class="ov-hero">
            <div class="prob-meta-row">
              <span class="fam-chip ${t14.rank === 0 ? "prob" : (t14.rank === 1 ? "star" : "")}">${escapeHtml(t14.label)}</span>
              ${roleChips}
              ${reuseCnt > 0 ? `<span class="fam-chip reuse">复用 ${reuseCnt} 处</span>` : ""}
              ${(f.hw_count || f.exam_count) ? `<span class="fam-chip">作业 ${f.hw_count} / 真题 ${f.exam_count}</span>` : ""}
              ${renderKBadgeBtns(f.k_codes)}
            </div>
            <div class="prob-title-row" data-anchor-el="${escapeHtml(ovHeadAnchor)}">
              <h2 class="prob-title" style="margin:0;">${renderRichText(f.name)}</h2>
              <div class="prob-title-tools">
                <button class="pill pill-sm pill-primary" type="button" data-action="compose-overview" data-fam-id="${escapeHtml(fid)}" title="对整类题的考法、本质或抢分策略直接提问">💬 问这整类题</button>
                ${inlineArrowHtml(ovHeadAnchor, null, state.activePath[0] === ovHeadAnchor)}
              </div>
            </div>
            ${renderComposerHtml(ovHeadAnchor)}
            ${csChips ? `<div style="display:flex;flex-wrap:wrap;gap:4px;margin:6px 0;">${csChips}</div>` : ""}
          </div>

          <div class="ov-section">
            <div class="ov-sec-head">1 · 考场定位与涉及知识点</div>
            ${renderAtomicSequence(splitToAtomicLines(metaRawLines, `ov:${fid}::meta`), 0)}
          </div>

          <div class="ov-section">
            <div class="ov-sec-head">2 · 通用计算主线（${f.mother_label ? renderRichText(f.mother_label) : "母题骨架"}）</div>
            ${skeletonHtml}
          </div>

          ${diffsHtml ? `
          <div class="ov-section">
            <div class="ov-sec-head">3 · 题海变化对照（哪里变了 → 计算怎么变）</div>
            ${diffsHtml}
          </div>` : ""}

          <div class="ov-section">
            <div class="ov-sec-head">4 · 刷题效率最大化路线（按真实证据透明排序）</div>
            ${planHtml}
          </div>

          <div class="ov-section">
            <div class="ov-sec-head">5 · 按剩余时间怎么刷</div>
            ${renderAtomicSequence(splitToAtomicLines(timeRaw, `ov:${fid}::time`), 0)}
          </div>
        </div>
        <div class="col-resizer" data-resize-col="0" role="separator" aria-orientation="vertical" aria-label="调整总览栏宽度" title="拖动调整此栏宽度（双击恢复默认）"></div>
      </section>
    `;
  }

  function renderKBadgeBtns(kCodes) {
    return (kCodes || []).map(k => {
      const kd = K_DETAILS[k];
      const kTitle = (kd && kd.title) || K_MAP[k] || "";
      const kAnchor = `kp:${k}`;
      const isAct = state.activePath[0] === kAnchor;
      const st = subtreeStats(kAnchor);
      const tip = kTitle ? `点击展开知识点：${k} · ${stripTexShort(kTitle, 32)}` : `点击展开知识点 ${k}`;
      return `<button class="tag-mini k-badge-btn ${isAct ? "is-active" : ""}" type="button" data-action="open-kpoint" data-kcode="${escapeHtml(k)}" data-anchor-el="${escapeHtml(kAnchor)}" title="${escapeHtml(tip)}">${escapeHtml(k)}${st.total ? `<span class="k-q-dot">·${st.total}</span>` : ""}</button>`;
    }).join("");
  }

  function renderMainColumnHtml() {
    if (state.overviewFamId && FAM_MAP.has(state.overviewFamId)) {
      return renderFamilyOverviewColumnHtml(FAM_MAP.get(state.overviewFamId));
    }
    const p = curProb();
    if (!p) return `<section class="col col-main" id="col_0"><div class="col-body">本章暂无题目。</div></section>`;
    const probBody = state.problemCollapsed ? "none" : "block";
    const stepsHtml = (p.steps || []).map((st, idx) => {
      const isExp = state.activePath[0] === st.id;
      const status = state.statuses[st.id] || "";
      const headCls = [
        "step-head-row",
        isExp ? "active" : "",
        status === "ok" ? "st-ok" : "",
        status === "stuck" ? "st-stuck" : "",
        flashStepId === st.id ? "flash-step" : ""
      ].filter(Boolean).join(" ");
      const stStats = subtreeStats(st.id);
      const arrow = inlineArrowHtml(st.id, stStats.total ? `↪ ${stStats.total}条` : "↪ 拆解", isExp);
      const sLines = splitToAtomicLines(st.main || "", `${st.id}::m`);
      return `
        <div class="${headCls}" id="stepHead_${escapeHtml(st.id)}" data-anchor-el="${escapeHtml(st.id)}" data-action="open-anchor" data-anchor="${escapeHtml(st.id)}" data-level="0">
          <div style="min-width:0;flex:1;">
            <span class="step-id">${escapeHtml(st.label || `Step ${idx + 1}`)}</span>
            <span class="step-title">${renderRichText(st.title)}</span>
            ${(st.fig_links && st.fig_links.length) ? `<span class="tag-mini" style="margin-left:4px;" title="点击此步自动联动高亮原图对应部位">📐 联动</span>` : ""}
            ${arrow}
          </div>
          <span style="display:inline-flex;gap:3px;flex:0 0 auto;">
            <button class="tiny-btn ok-btn ${status === "ok" ? "is-on" : ""}" type="button" data-action="status" data-id="${escapeHtml(st.id)}" data-val="ok" title="已懂">✓</button>
            <button class="tiny-btn stuck-btn ${status === "stuck" ? "is-on" : ""}" type="button" data-action="status" data-id="${escapeHtml(st.id)}" data-val="stuck" title="可选：记入提问篮">?</button>
          </span>
        </div>
        ${renderAtomicSequence(sLines, 0)}
      `;
    }).join("");

    const kBadges = renderKBadgeBtns(p.k_codes);
    const probAnchor = `${p.id}::prob`;
    const sibAnchor = `${p.id}::siblings`;
    const sibStats = subtreeStats(sibAnchor);
    const stemLines = splitToAtomicLines(p.stem || "", `${p.id}::stem`);
    return `
      <section class="col col-main ${state.pinned ? "pinned" : ""}" id="col_0" data-col-level="0"${colWidthAttr(0)}>
        <div class="col-head">
          <div class="col-head-meta">
            <div class="col-badge">COL 0 · ${escapeHtml(DATA.subject)} · 无框主线</div>
            <div class="col-title">第 ${PROBLEMS.findIndex(x => x.id === p.id) + 1}/${PROBLEMS.length} 题 · 点题目旁[💬问这题] / 行尾[+] / 划词</div>
          </div>
          <div style="display:flex;gap:4px;">
            <button class="pill pill-sm" type="button" data-action="prev-prob" title="上一题">‹</button>
            <button class="pill pill-sm" type="button" data-action="next-prob" title="下一题">›</button>
          </div>
        </div>
        <div class="col-body" id="colBody_0">
          <div class="problem-blk">
            <div class="prob-meta-row">
              ${p.family && FAM_MAP.has(p.family) ? `<button class="tag-mini fam-tag" type="button" data-action="open-prob-family" data-fam-id="${escapeHtml(p.family)}" title="点击在考点题池抽屉中定位本池">📂 ${escapeHtml(stripTexShort(FAM_MAP.get(p.family).name, 16))}</button><button class="tag-mini ov-tag" type="button" data-action="open-fam-overview" data-fam-id="${escapeHtml(p.family)}" title="打开本题型的总览（知识点/母题骨架/变化对照/刷题效率路线，全部可追问）">🧭 题型总览</button>` : ""}
              ${p.star_label ? `<span class="tag-mini star">${escapeHtml(p.star_label)}</span>` : ""}
              ${renderPrioritySourceTags(p)}
              ${kBadges}
            </div>
            ${renderPrereqBasicBar(p)}
            <div class="prob-title-row" data-anchor-el="${escapeHtml(probAnchor)}" data-action="toggle-problem">
              <div style="display:flex;align-items:baseline;gap:6px;min-width:0;flex:1;">
                <h2 class="prob-title">${renderRichText(p.title)}</h2>
                <span class="muted">${state.problemCollapsed ? "▸" : "▾"}</span>
              </div>
              <div class="prob-title-tools">
                <button class="pill pill-sm pill-primary" type="button" data-action="compose-prob" title="看不懂题干或不知怎么破题？点这里直接提问">💬 问这题</button>
                ${inlineArrowHtml(probAnchor, null, state.activePath[0] === probAnchor)}
              </div>
            </div>
            ${renderComposerHtml(probAnchor)}
            <div style="display:${probBody};">
              ${renderAtomicSequence(stemLines, 0)}
              ${renderProbFigStageHtml(p)}
              <div class="prob-actions">
                <button class="pill pill-sm pill-draw ${IS_VISUAL_SUBJECT ? "active" : ""}" type="button" data-action="ask-draw-prob" data-anchor-el="${escapeHtml(p.id)}::draw">🎨 问怎么画图</button>
                <button class="pill pill-sm pill-violet" type="button" data-action="gen-siblings" data-anchor-el="${escapeHtml(sibAnchor)}">🔮 逆推本题同级兄弟题${sibStats.total ? ` (${sibStats.total})` : ""}</button>
                ${p.swap ? `<button class="pill pill-sm pill-gold" type="button" data-action="toggle-swap">🔄 查看换一换</button>` : ""}
              </div>
              ${p.swap ? `<div id="swapBox" class="erratum-line" style="display:none;">${renderRichText(p.swap)}</div>` : ""}
            </div>
          </div>
          ${stepsHtml}
          ${p.final_answer ? `<div class="erratum-line" style="margin-top:12px;border-left-color:var(--emerald);background:var(--emerald-soft);"><strong>最终结论：</strong>${renderRichText(p.final_answer)}</div>` : ""}
        </div>
        <div class="col-resizer" data-resize-col="0" role="separator" aria-orientation="vertical" aria-label="调整主线栏宽度" title="拖动调整此栏宽度（双击恢复默认）"></div>
      </section>
    `;
  }

  function describeAnchor(anchorId) {
    if (String(anchorId || "").startsWith("kp:")) {
      const kc = String(anchorId).slice(3);
      const kd = K_DETAILS[kc] || null;
      const title = (kd && kd.title) || K_MAP[kc] || kc;
      return { badge: `📘 知识点 ${kc}`, title: stripTexShort(title, 22), kCode: kc, kDetail: kd };
    }
    if (String(anchorId || "").startsWith("ov:")) {
      const mOv = String(anchorId).match(/^ov:([^:]+)::/);
      const fam = mOv ? FAM_MAP.get(mOv[1]) : null;
      return { badge: "题型总览", title: fam ? stripTexShort(fam.name, 20) : "考点题池总览" };
    }
    const p = curProb();
    const st = p && (p.steps || []).find(x => x.id === anchorId);
    if (st) return { badge: st.label || "步骤", title: st.title, step: st };
    if (anchorId.endsWith("::prob")) return { badge: "题干提问", title: "本题题干与破题理解" };
    if (anchorId.endsWith("::siblings")) return { badge: "四维逆推", title: "本题同级兄弟考题" };
    if (anchorId.endsWith("::draw")) return { badge: "分步作图", title: "本题怎么画图演示" };
    const f = findBranchNode(anchorId);
    if (f) return { badge: "深挖", title: stripTexShort(f.node.label, 20), node: f.node };
    if (anchorId.startsWith("gap:")) return { badge: "切缝变形", title: "这两行之间怎么变的？" };
    if (anchorId.startsWith("hl:")) {
      const meta = ANCHOR_META_MAP.get(anchorId);
      return { badge: "划词", title: meta ? `「${stripTexShort(meta.label, 14)}」` : "划词追问" };
    }
    return { badge: "行追问", title: stripTexShort(LINE_TEXT_MAP.get(anchorId) || anchorId.replace(/^prob-\d+-/, ""), 22) };
  }

  function renderRelationsForNode(n, colLevel) {
    const p = curProb();
    const ctx = findContextStepForAnchor(n.anchorId);
    const rel = n.answer ? analyzeRelations(n.answer, p, ctx.stepIdx) : { laterSteps: [], crossProbs: [] };
    const chunks = [];

    if (n.nextQuestions && n.nextQuestions.length) {
      chunks.push(`
        <div class="rel-strip">
          <div class="rel-label">⚡ 你可能还卡（点一下直接向右开列问）</div>
          <div class="rel-chips">${n.nextQuestions.map(q =>
            `<button class="next-q-chip" type="button" data-action="ask-suggested" data-parent-id="${escapeHtml(n.id)}" data-level="${colLevel}" data-q="${escapeHtml(q)}">⚡ ${escapeHtml(q)}</button>`
          ).join("")}</div>
        </div>
      `);
    }
    if (rel.laterSteps.length) {
      chunks.push(`
        <div class="rel-strip" style="border-left-color:var(--emerald);background:rgba(62,224,168,0.04);">
          <div class="rel-label">🔗 揭示本题后续步骤</div>
          <div class="rel-chips">${rel.laterSteps.map(ls =>
            `<button class="reveal-chip" type="button" data-action="jump-step" data-step-id="${escapeHtml(ls.stepId)}">${escapeHtml(ls.stepId.split("::").pop())} · ${escapeHtml(stripTexShort(ls.title, 18))} (${escapeHtml(ls.reason)})</button>`
          ).join("")}</div>
        </div>
      `);
    }
    if (rel.crossProbs.length) {
      chunks.push(`
        <div class="rel-strip" style="border-left-color:var(--gold);background:rgba(244,185,66,0.04);">
          <div class="rel-label">📚 关联题目可查看（点一下直达对应步骤）</div>
          <div class="rel-chips">${rel.crossProbs.map(cp =>
            `<button class="cross-prob-chip" type="button" data-action="jump-prob" data-prob-id="${escapeHtml(cp.probId)}" data-step-idx="${cp.targetStepIdx}">${escapeHtml(stripTexShort(cp.title, 18))} · ${escapeHtml(cp.targetStepLabel)} (${escapeHtml(cp.reason)})</button>`
          ).join("")}</div>
        </div>
      `);
    }
    if (n.siblingExams) {
      chunks.push(`
        <details class="sibling-box">
          <summary>🎯 同级候选兄弟考法（四维逆推 · 本章边界内）</summary>
          <div style="margin-top:5px;">${renderAtomicSequence(splitToAtomicLines(n.siblingExams, n.id + "::sib"), colLevel)}</div>
        </details>
      `);
    }
    return chunks.join("");
  }

  function renderBranchColumnHtml(anchorId, colLevel) {
    const desc = describeAnchor(anchorId);
    const list = state.branches[anchorId] || [];
    let topSection = "";

    if (desc.kCode) {
      const kc = desc.kCode;
      const kd = desc.kDetail || {};
      const fullTitle = kd.title || K_MAP[kc] || kc;
      const csChips = (kd.refs || []).filter(r => String(r).startsWith("Q") && CS_MAP.has(r)).map(cid =>
        `<button class="cs-chip" type="button" data-action="open-cs" data-cs="${escapeHtml(cid)}">📋 ${escapeHtml(cid)} · ${escapeHtml(CS_MAP.get(cid).title)}</button>`
      ).join("");
      const curP = curProb();
      const relProbs = PROBLEMS.filter(x => (!curP || x.id !== curP.id) && (x.k_codes || []).includes(kc)).slice(0, 8);
      const relProbsHtml = relProbs.length ? `
        <div class="kp-rel-probs">
          <div class="muted" style="font-size:11px;">📚 本章用到 <strong>${escapeHtml(kc)}</strong> 的其他题（点一下跳转，顶部可返回上一题）：</div>
          <div class="kp-rel-list">${relProbs.map(rp =>
            `<button class="kp-prob-chip" type="button" data-action="jump-prob" data-prob-id="${escapeHtml(rp.id)}" data-step-idx="-1">↗ ${escapeHtml(stripTexShort(rp.title, 24))}</button>`
          ).join("")}</div>
        </div>
      ` : "";
      const figRefs = (kd.fig_links || []).map(r => splitFigRef(r).baseId).filter((b, i, arr) => b && SVG_MAP[b] && arr.indexOf(b) === i).slice(0, 2);
      const figsHtml = figRefs.map(baseId => {
        const fm = FIG_META[baseId] || {};
        return `
          <div style="margin-top:8px;">
            <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;margin-bottom:4px;">
              <span class="muted" style="font-size:11px;">📐 ${escapeHtml(fm.title || baseId)}</span>
              <button class="pill pill-sm" type="button" data-action="zoom-fig" data-fig-id="${escapeHtml(baseId)}">🔍 放大看图</button>
            </div>
            <div class="fig-stage-canvas ${state.figDark ? "is-dark" : ""}" style="cursor:pointer;" data-action="zoom-fig" data-fig-id="${escapeHtml(baseId)}">${SVG_MAP[baseId]}</div>
          </div>
        `;
      }).join("");

      topSection = `
        <div class="kp-card">
          <div class="kp-head-title">📘 ${escapeHtml(kc)} · ${renderRichText(fullTitle)}</div>
          ${kd.meta ? `<div class="kp-meta-line">${renderRichText(kd.meta)}</div>` : ""}
          ${csChips ? `<div style="display:flex;flex-wrap:wrap;gap:4px;margin-bottom:6px;">${csChips}</div>` : ""}
          ${kd.main ? `<div class="kp-sec-title">核心公式与要点（悬停行尾 + 或划词可继续深挖）</div>${renderAtomicSequence(splitToAtomicLines(kd.main, `kp:${kc}::main`), colLevel)}` : `<div class="muted" style="font-size:12px;">本章讲义未收录 ${escapeHtml(kc)} 的详述，可直接点下方按钮让 Gemini 速讲。</div>`}
          ${kd.explain ? `<div class="kp-sec-title is-exp">大白话理解与思路</div>${renderAtomicSequence(splitToAtomicLines(kd.explain, `kp:${kc}::exp`), colLevel)}` : ""}
          ${kd.trap ? `<div class="kp-trap-box"><div class="kp-sec-title is-trap" style="margin-top:0;">⚠️ 考场易错避坑</div>${renderAtomicSequence(splitToAtomicLines(kd.trap, `kp:${kc}::trap`), colLevel)}</div>` : ""}
          ${figsHtml}
          <div class="kp-quick-row">
            <button class="quick-ask-chip" type="button" data-action="kpoint-quick-ask" data-kcode="${escapeHtml(kc)}" data-q="请用大白话把知识点 ${escapeHtml(kc)} 讲透：它的物理/数学本质是什么，公式怎么记不容易混？">💡 大白话讲透 ${escapeHtml(kc)}</button>
            <button class="quick-ask-chip" type="button" data-action="kpoint-quick-ask" data-kcode="${escapeHtml(kc)}" data-q="知识点 ${escapeHtml(kc)} 具体怎么应用在当前这道题里？哪一步用到了它？">🔗 怎么用在本题里</button>
            <button class="quick-ask-chip" type="button" data-action="kpoint-quick-ask" data-kcode="${escapeHtml(kc)}" data-q="考知识点 ${escapeHtml(kc)} 时最容易踩什么坑、漏什么条件？">⚠️ 容易踩什么坑</button>
          </div>
          ${relProbsHtml}
        </div>
      `;
    } else if (desc.step) {
      const st = desc.step;
      const csChips = (st.refs || []).filter(r => r.startsWith("Q") && CS_MAP.has(r)).map(cid =>
        `<button class="cs-chip" type="button" data-action="open-cs" data-cs="${escapeHtml(cid)}">📋 ${escapeHtml(cid)} · ${escapeHtml(CS_MAP.get(cid).title)}</button>`
      ).join("");
      const detText = st.explain || st.main || "";
      topSection = `
        <div style="margin-bottom:10px;padding-bottom:8px;border-bottom:1px solid rgba(74,212,247,0.14);">
          <div style="font-size:11px;font-weight:700;color:var(--cyan);margin-bottom:4px;">本步思路与易错拆解（悬停任意行/缝隙或划词向右深挖）</div>
          ${csChips ? `<div style="margin-bottom:4px;">${csChips}</div>` : ""}
          ${renderAtomicSequence(splitToAtomicLines(detText, `${st.id}-det`), colLevel)}
        </div>
      `;
    } else if (desc.node) {
      topSection = `<div class="branch-ctx">来自父问题：${renderRichText(desc.node.label)}</div>`;
    }

    const branchesHtml = list.map((n, idx) => {
      const isExp = state.activePath[colLevel] === n.id;
      const st = state.statuses[n.id] || "";
      const headCls = ["branch-head", n.pending ? "is-pending" : "", isExp ? "is-expanded" : ""].filter(Boolean).join(" ");
      return `
        <div class="branch-block ${n.collapsed ? "collapsed" : ""}" data-node-id="${escapeHtml(n.id)}" data-anchor-el="${escapeHtml(n.id)}">
          <div class="${headCls}" data-action="toggle-branch" data-id="${escapeHtml(n.id)}">
            <div class="branch-q">
              <span style="color:var(--muted);margin-right:4px;">${n.collapsed ? "▸" : "▾"}</span>
              <span style="color:var(--cyan);font-family:ui-monospace,monospace;font-size:11px;margin-right:4px;">Q${idx + 1}</span>
              ${renderRichText(n.label)}
              ${n.collapsed ? inlineArrowHtml(n.id, null, isExp) : ""}
            </div>
          </div>
          <div class="branch-body">
            ${n.contextSnippet ? `<div class="branch-ctx">${renderRichText(n.contextSnippet)}</div>` : ""}
            <div data-live-slot="${escapeHtml(n.id)}">${renderLiveStatusHtml(n.id)}</div>
            ${n.answer
              ? renderAtomicSequence(splitToAtomicLines(n.answer, n.id), colLevel) +
                (isModelRefusal(n.answer)
                  ? `<div class="inline-status is-err">⚠️ 网页版 Gemini 误触发了「文本 AI / 语言模型」拒答（常见于旧对话串扰或误判生图意图）。点下方「🔄 重问」会自动改用纯文字精简提示词并开启新对话重发。</div>`
                  : "")
              : (!nodeLiveStatus.has(n.id) ? `<div class="inline-status is-err" style="color:var(--muted);border-left-color:var(--line-strong);background:transparent;">尚未生成回答。</div>` : "")}
            ${n.drawSpec ? `<div class="diag-mount" data-node-id="${escapeHtml(n.id)}"></div>` : ""}
            ${renderRelationsForNode(n, colLevel)}
            <div class="branch-foot">
              <button class="pill pill-sm ${st === "ok" ? "active" : ""}" style="${st === "ok" ? "border-color:var(--emerald);color:var(--emerald);background:var(--emerald-soft);" : ""}" type="button" data-action="status" data-id="${escapeHtml(n.id)}" data-val="ok">✓ 懂</button>
              <button class="pill pill-sm ${st === "stuck" ? "pill-pink" : ""}" type="button" data-action="status" data-id="${escapeHtml(n.id)}" data-val="stuck">? 记入篮</button>
              <button class="pill pill-sm ${n.pending || isModelRefusal(n.answer) ? "pill-primary" : ""}" type="button" data-action="retry-node" data-id="${escapeHtml(n.id)}">${n.pending ? "➔ 直接问 Gemini" : "🔄 重问"}</button>
              <button class="pill pill-sm pill-draw" type="button" data-action="draw-for-node" data-id="${escapeHtml(n.id)}" data-level="${colLevel}" title="让 AI 针对这里画一张可单步回放的交互示意图">🎨 补画图</button>
              <button class="pill pill-sm" type="button" data-action="compose-branch" data-id="${escapeHtml(n.id)}" data-level="${colLevel}">+ 向右追问 ➔</button>
              ${!n.collapsed ? inlineArrowHtml(n.id, null, isExp) : ""}
              <button class="pill pill-sm" type="button" data-action="del-node" data-id="${escapeHtml(n.id)}">删</button>
            </div>
            ${renderComposerHtml(n.id)}
          </div>
        </div>
      `;
    }).join("");

    return `
      <section class="col" id="col_${colLevel}" data-col-level="${colLevel}" data-anchor-id="${escapeHtml(anchorId)}"${colWidthAttr(colLevel)}>
        <div class="col-head">
          <div class="col-head-meta">
            <div class="col-badge">COL ${colLevel} · ${escapeHtml(desc.badge)}</div>
            <div class="col-title">${escapeHtml(desc.title)}</div>
          </div>
          <button class="pill pill-sm" type="button" data-action="collapse-col" data-level="${colLevel}">◀ 收起</button>
        </div>
        <div class="col-body" id="colBody_${colLevel}">
          ${topSection}
          ${branchesHtml || `<div class="muted" style="padding:4px 2px;">暂无追问。悬停行尾 <code>+</code>、切缝虚线、划词，或在下方直接发问。</div>`}
          <div style="margin-top:10px;padding-top:8px;border-top:1px dashed rgba(74,212,247,0.22);display:flex;gap:5px;align-items:center;">
            <input class="input col-add-input" id="colAddInput_${colLevel}" data-level="${colLevel}" data-anchor-id="${escapeHtml(anchorId)}" type="text" placeholder="+ 直接在本列问一个问题（回车原位出答案）…">
            <button class="pill pill-sm pill-draw ${state.drawMode ? "active" : ""}" type="button" data-action="toggle-draw" title="让 AI 附带参数化分步作图指令">🎨</button>
            <button class="pill pill-sm pill-primary" type="button" data-action="col-add-q" data-level="${colLevel}" data-anchor-id="${escapeHtml(anchorId)}">➔ 问</button>
          </div>
        </div>
        <div class="col-resizer" data-resize-col="${colLevel}" role="separator" aria-orientation="vertical" aria-label="调整第 ${colLevel} 栏宽度" title="拖动调整此栏宽度（双击恢复默认）"></div>
      </section>
    `;
  }

  function renderHeader() {
    document.getElementById("appTitle").textContent = `${DATA.subject} · ${DATA.title}`;
    document.getElementById("appSub").textContent = `共 ${PROBLEMS.length} 题 · V4.1 双轨配图 · 全科无框原子流暗黑板`;
    const backBtn = document.getElementById("btnBackProb");
    if (backBtn) backBtn.style.display = state.probHistory.length ? "inline-flex" : "none";
    document.getElementById("btnBasket").textContent = `📦 提问篮 (${collectBasketItems().length})`;
    document.getElementById("btnWeak").textContent = `🧠 薄弱点 (${(state.askLog || []).length})`;
    const predBtn = document.getElementById("btnPredict");
    if (predBtn) {
      predBtn.classList.toggle("active", !!state.predictEnabled);
      predBtn.textContent = `🔮 预判+逆推${state.predictEnabled ? " 开" : " 关"}`;
    }
    const pinBtn = document.getElementById("btnPin");
    pinBtn.classList.toggle("active", !!state.pinned);
    pinBtn.textContent = state.pinned ? "📌 钉主线" : "📌 未钉";
    const mainBtn = document.getElementById("btnOnlyMain");
    mainBtn.classList.toggle("active", !!state.onlyMain);
    mainBtn.textContent = state.onlyMain ? "👁 恢复分支" : "👁 仅主线";

    const bar = document.getElementById("crumbBar");
    const p = curProb();
    const parts = [`<span class="crumb-lbl">路径：</span>`];
    parts.push(`<button class="crumb ${state.activePath.length ? "" : "current"}" type="button" data-action="crumb-idx" data-idx="-1">${escapeHtml(p ? stripTexShort(p.title, 14) : "主线")}</button>`);
    state.activePath.forEach((aid, idx) => {
      const d = describeAnchor(aid);
      parts.push(`<span class="crumb-sep">➔</span>`);
      parts.push(`<button class="crumb ${idx === state.activePath.length - 1 ? "current" : ""}" type="button" data-action="crumb-idx" data-idx="${idx}">Col ${idx + 1} · ${escapeHtml(stripTexShort(d.title, 14))}</button>`);
    });

    // Deep-column quick overview & live/new-answer instant-jump pills
    const deep = collectProblemDeepTree(p);
    const unreadList = Array.from(unreadAnswerNodes.values()).sort((a, b) => b.ts - a.ts);
    const runningList = [];
    nodeLiveStatus.forEach((st, nid) => {
      if (st && !st.isError) {
        const f = findBranchNode(nid);
        if (f && f.node) {
          const fp = resolveFullPathForAnchor(f.anchorId, (f.node.probId && PROB_MAP.get(f.node.probId)) || p);
          runningList.push({ nodeId: nid, probId: f.node.probId || (p ? p.id : ""), depth: fp.length, label: f.node.label || "追问" });
        }
      }
    });

    if (deep.items.length > 0 || unreadList.length > 0 || runningList.length > 0) {
      parts.push(`<span class="crumb-spacer"></span>`);
      // Unread freshly-answered cross-problem or deep nodes
      unreadList.slice(0, 2).forEach(u => {
        const crossPrefix = (p && u.probId && u.probId !== p.id) ? "跨题·" : "";
        parts.push(`<button class="crumb-new-btn" type="button" data-action="jump-deep-node" data-node-id="${escapeHtml(u.nodeId)}" data-prob-id="${escapeHtml(u.probId)}" title="刚生成完答案，点一下立刻展开直达该栏目">✨ 新答·${crossPrefix}Col ${u.depth} · ${escapeHtml(stripTexShort(u.label, 10))}</button>`);
      });
      // Per-column depth summary strip: shows exact max depth & question count per column!
      if (deep.maxDepth > 0) {
        const depthPills = [];
        for (let d = 1; d <= deep.maxDepth; d++) {
          const dItems = deep.byDepth.get(d) || [];
          const cnt = dItems.length;
          if (!cnt) continue;
          const hasNew = dItems.some(x => x.isUnread);
          const hasRun = dItems.some(x => x.isRunning);
          const isCur = d <= state.activePath.length;
          const cls = ["crumb-depth-pill", isCur ? "is-cur" : "", hasNew ? "has-new" : (hasRun ? "has-run" : "")].filter(Boolean).join(" ");
          const mark = hasNew ? " ✨" : (hasRun ? " ⏳" : "");
          depthPills.push(`<button class="${cls}" type="button" data-action="jump-depth-col" data-depth="${d}" title="第 ${d} 栏共有 ${cnt} 个问题，点击直达">${`Col ${d} · ${cnt}问${mark}`}</button>`);
        }
        if (depthPills.length) {
          const behindCols = Math.max(0, deep.maxDepth - state.activePath.length);
          const lbl = behindCols > 0 ? `后有${behindCols}栏(深Col ${deep.maxDepth})：` : `共深Col ${deep.maxDepth}：`;
          parts.push(`<span class="crumb-depth-group"><span class="crumb-lbl">${lbl}</span>${depthPills.join("")}</span>`);
        }
      }
      // Full deep tree popover toggle
      parts.push(`<button class="crumb-deep-btn" id="btnDeepTree" type="button" data-action="toggle-deep-tree" title="查看全题各栏全部追问缩略列表">🌳 全部 (${deep.items.length})</button>`);
    }
    bar.innerHTML = parts.join("");
  }

  function describeAnchorLocation(anchorId) {
    const p = curProb();
    const st = p && (p.steps || []).find(x => x.id === anchorId);
    if (st) return `${st.label || "步骤"} · ${stripTexShort(st.title, 12)}`;
    if (String(anchorId || "").startsWith("kp:")) {
      const m = String(anchorId).match(/^kp:([^:]+)/);
      const kc = m ? m[1] : String(anchorId).slice(3);
      return String(anchorId).includes("::") ? `知识点 ${kc} · 行内` : `知识点 ${kc}`;
    }
    const f = findBranchNode(anchorId);
    if (f) return `追问「${stripTexShort(f.node.label, 12)}」`;
    if (anchorId.endsWith("::prob")) return "题干整体";
    if (anchorId.endsWith("::draw")) return "本题画图";
    if (anchorId.endsWith("::siblings")) return "兄弟题逆推";
    if (anchorId.startsWith("hl:")) {
      const meta = ANCHOR_META_MAP.get(anchorId);
      return meta ? `划词「${stripTexShort(meta.label, 10)}」` : "划词追问";
    }
    if (anchorId.startsWith("gap:")) return "行间切缝";
    if (anchorId.includes("::stem::")) return "题干某行";
    const stepCtx = findContextStepForAnchor(anchorId);
    if (stepCtx && stepCtx.step) return `${stepCtx.step.label || "步骤"} · 行内`;
    return "行内追问";
  }

  function makeAnswerExcerptHtml(answerText, maxPlainLen = 110) {
    // Keep safe inline math for crisp KaTeX rendering; replace multi-line block environments safely with [公式]
    let src = normalizeMathDelimiters(answerText)
      .replace(/```[\s\S]*?```/g, " [图/代码] ")
      .replace(/\$\$([\s\S]+?)\$\$/g, (_, e) => {
        if (/\\begin\{|\\\\|\\tag\b/.test(e)) return " [公式] ";
        return ` $${e.replace(/\s+/g, " ").trim()}$ `.replace("$$", "$");
      })
      .replace(/\n+/g, " ")
      .replace(/\s{2,}/g, " ")
      .trim();
    if (!src) return "";
    // Truncate cleanly without splitting an inline $...$ token
    let out = "";
    let plainCount = 0;
    let i = 0;
    while (i < src.length && plainCount < maxPlainLen) {
      if (src[i] === "$") {
        const end = src.indexOf("$", i + 1);
        if (end > i) {
          const tok = src.slice(i, end + 1);
          if (tok.length <= 90) {
            out += tok;
            plainCount += 12;
          } else {
            out += " [公式] ";
            plainCount += 4;
          }
          i = end + 1;
          continue;
        }
      }
      out += src[i++];
      plainCount++;
    }
    if (i < src.length) out += "…";
    return renderRichText(out);
  }

  function collectColumnQuestionsFromDom(colLevel) {
    const colEl = document.getElementById(`col_${colLevel}`);
    if (!colEl) return [];
    const seenAnchors = new Set();
    const items = [];
    colEl.querySelectorAll("[data-anchor-el]").forEach(el => {
      const aid = el.getAttribute("data-anchor-el");
      if (!aid || seenAnchors.has(aid)) return;
      seenAnchors.add(aid);
      const list = state.branches[aid];
      if (!Array.isArray(list) || !list.length) return;
      const loc = describeAnchorLocation(aid);
      list.forEach((node, idx) => {
        // subtreeStats(node.id) already recursively counts both direct & node.id:: line children (no double-counting!)
        const sub = subtreeStats(node.id);
        items.push({
          colLevel,
          anchorId: aid,
          nodeId: node.id,
          idxInAnchor: idx,
          loc,
          label: node.label || "追问",
          excerptHtml: node.answer ? makeAnswerExcerptHtml(node.answer, 110) : "",
          pending: !!node.pending,
          hasDraw: !!node.drawSpec,
          subTotal: sub.total
        });
      });
    });
    return items;
  }

  function renderQaCardHtml(it, activeAnchorId) {
    const isAct = activeAnchorId === it.anchorId;
    const ansHtml = it.excerptHtml
      ? `<div class="qa-preview-ans">${it.excerptHtml}</div>`
      : `<div class="qa-preview-ans is-pending">${it.pending ? "⏳ 待回答（点击展开或重试）" : "（暂无回答正文）"}</div>`;
    return `
      <div class="qa-preview-card ${isAct ? "is-active" : ""}" data-action="qa-jump-open" data-source-level="${it.colLevel}" data-anchor="${escapeHtml(it.anchorId)}" data-node-id="${escapeHtml(it.nodeId)}" data-hover-level="${it.colLevel}" data-hover-anchor="${escapeHtml(it.anchorId)}">
        <div class="qa-preview-meta">
          <div style="display:flex;gap:4px;align-items:center;flex-wrap:wrap;min-width:0;">
            <span class="qa-loc-tag">📍 ${escapeHtml(it.loc)}</span>
            ${it.hasDraw ? `<span class="qa-diag-tag">🎨 含图</span>` : ""}
            ${it.subTotal > 0 ? `<span class="qa-sub-tag">↪ 下层 ${it.subTotal} 条</span>` : ""}
          </div>
          <button class="pill pill-sm" type="button" data-action="qa-locate" data-source-level="${it.colLevel}" data-anchor="${escapeHtml(it.anchorId)}" title="仅滚动高亮原文中该问题的提问位置">🎯 定位</button>
        </div>
        <div class="qa-preview-q">${escapeHtml(stripTexShort(it.label, 52))}</div>
        ${ansHtml}
      </div>
    `;
  }

  function locateSourceAnchor(colLevel, anchorId) {
    const colEl = document.getElementById(`col_${colLevel}`);
    if (!colEl) return false;
    const target = colEl.querySelector(`[data-anchor-el="${CSS.escape(anchorId)}"]`);
    if (!target) return false;
    document.querySelectorAll(".flash-anchor").forEach(x => x.classList.remove("flash-anchor"));
    target.scrollIntoView({ behavior: "smooth", block: "center" });
    target.classList.add("flash-anchor");
    clearTimeout(flashAnchorTimer);
    flashAnchorTimer = setTimeout(() => {
      document.querySelectorAll(".flash-anchor").forEach(x => x.classList.remove("flash-anchor"));
    }, 1800);
    // Also ensure the column itself is visible horizontally
    const sc = document.getElementById("boardScroll");
    if (sc && colLevel > 0) {
      const col0El = document.getElementById("col_0");
      const pinOffset = (state.pinned && col0El) ? (col0El.offsetWidth + 16) : 16;
      const targetLeft = Math.max(0, colEl.offsetLeft - pinOffset);
      if (sc.scrollLeft > targetLeft || sc.scrollLeft + sc.clientWidth < colEl.offsetLeft + 120) {
        sc.scrollTo({ left: targetLeft, behavior: "smooth" });
      }
    }
    scheduleConnectors();
    return true;
  }

  function renderMiniDepthCardHtml(it) {
    const cls = ["qa-preview-card", it.isUnread ? "is-active" : ""].filter(Boolean).join(" ");
    const ansHtml = it.isRunning
      ? `<div class="qa-preview-ans" style="color:var(--gold);">${escapeHtml(it.liveText)}</div>`
      : (it.excerptHtml
          ? `<div class="qa-preview-ans">${it.excerptHtml}</div>`
          : `<div class="qa-preview-ans is-pending">${it.pending ? "⏳ 待回答（点击展开或重试）" : "（暂无正文）"}</div>`);
    return `
      <div class="${cls}" data-action="jump-deep-node" data-node-id="${escapeHtml(it.nodeId)}" data-prob-id="${escapeHtml(it.probId)}" title="点击展开整条路径直达 Col ${it.depth}">
        <div class="qa-preview-meta">
          <div style="display:flex;gap:4px;align-items:center;flex-wrap:wrap;min-width:0;">
            <span class="qa-loc-tag">📍 ${escapeHtml(it.loc)}</span>
            ${it.hasDraw ? `<span class="qa-diag-tag">🎨 含图</span>` : ""}
            ${it.subTotal > 0 ? `<span class="qa-sub-tag">↪ 下层 ${it.subTotal} 条</span>` : ""}
            ${it.isUnread ? `<span class="deep-status-new">✨ 新答</span>` : (it.isRunning ? `<span class="deep-status-run">⏳ 生成中</span>` : "")}
          </div>
          <span class="muted" style="font-size:10.5px;">直达 ➔</span>
        </div>
        <div class="qa-preview-q">${escapeHtml(stripTexShort(it.label, 52))}</div>
        ${ansHtml}
      </div>
    `;
  }

  function hydrateColumnQaOverviews() {
    const track = document.getElementById("boardTrack");
    if (!track) return;
    // Remove stale sliver dock & per-column strips before rebuilding
    track.querySelectorAll("#depthSliversDock, .col-qa-strip").forEach(el => el.remove());

    const totalCols = state.activePath.length + 1;
    let leafItems = [];
    const leafLevel = state.activePath.length;

    for (let lvl = 0; lvl < totalCols; lvl++) {
      const items = collectColumnQuestionsFromDom(lvl);
      if (lvl === leafLevel) leafItems = items;
      if (!items.length) continue;

      const colEl = document.getElementById(`col_${lvl}`);
      const headEl = colEl ? colEl.querySelector(".col-head") : null;
      if (!colEl || !headEl) continue;

      const uniqueLocs = new Set(items.map(x => x.anchorId)).size;
      const isOpen = !!qaStripOpen[lvl];
      const activeAid = state.activePath[lvl] || "";
      const strip = document.createElement("div");
      strip.className = `col-qa-strip ${isOpen ? "open" : ""}`;
      strip.dataset.colLevel = String(lvl);
      strip.innerHTML = `
        <div class="col-qa-strip-bar" data-action="toggle-qa-strip" data-level="${lvl}">
          <span>📌 本栏已有 <strong>${items.length}</strong> 个追问（${uniqueLocs} 处位置）</span>
          <span class="muted">${isOpen ? "收起 ▴" : "缩略速览 ▾"}</span>
        </div>
        <div class="col-qa-strip-list">
          ${items.map(it => renderQaCardHtml(it, activeAid)).join("")}
        </div>
      `;
      headEl.insertAdjacentElement("afterend", strip);
    }

    if (state.onlyMain) return;

    // Render pull-out narrow vertical slivers right beside the rightmost open column's vertical border:
    // one narrow sliver per deeper column (Col leafLevel+1 .. Col maxDepth)!
    const deep = collectProblemDeepTree(curProb());
    const startDepth = leafLevel + 1;
    if (deep.maxDepth < startDepth) return;

    const dock = document.createElement("div");
    dock.id = "depthSliversDock";
    dock.className = "depth-slivers-dock";

    let sliverCount = 0;
    for (let d = startDepth; d <= deep.maxDepth; d++) {
      const dItems = deep.byDepth.get(d) || [];
      if (!dItems.length) continue;
      sliverCount++;

      const isNextDepth = (d === startDepth);
      const ansCnt = dItems.filter(x => x.hasAnswer).length;
      const newCnt = dItems.filter(x => x.isUnread).length;
      const runCnt = dItems.filter(x => x.isRunning).length;
      const isOpen = expandedDepthSlivers.has(d);

      const sliver = document.createElement("section");
      sliver.id = `depthSliver_${d}`;
      sliver.dataset.depth = String(d);
      sliver.className = [
        "depth-sliver",
        isOpen ? "is-open" : "",
        newCnt ? "has-new" : (runCnt ? "has-run" : "")
      ].filter(Boolean).join(" ");

      const vText = ansCnt === dItems.length
        ? `第 ${d} 栏 · ${ansCnt} 条回答`
        : `第 ${d} 栏 · ${ansCnt} 答 / ${dItems.length} 问`;
      const statusIcon = newCnt ? "✨" : (runCnt ? "⏳" : "");
      const statusBadge = newCnt ? ` · ✨${newCnt}新` : (runCnt ? ` · ⏳${runCnt}中` : "");

      let bodyHtml = "";
      if (isNextDepth && leafItems.length) {
        const otherInSame = dItems.filter(x => !leafItems.some(l => l.nodeId === x.nodeId));
        bodyHtml = leafItems.map(it => renderQaCardHtml(it, "")).join("") +
          (otherInSame.length
            ? `<div class="muted" style="font-size:11px;margin-top:4px;border-top:1px dashed var(--line);padding-top:6px;">同属 Col ${d} 的其他分支（${otherInSame.length} 问）：</div>${otherInSame.map(renderMiniDepthCardHtml).join("")}`
            : "");
      } else {
        bodyHtml = dItems.map(renderMiniDepthCardHtml).join("");
      }

      const savedW = Number(layoutWidths.cols[`sliver_${d}`]);
      const panelStyle = (Number.isFinite(savedW) && savedW >= COL_MIN_W)
        ? ` style="--this-col-w:${clampColWidth(savedW)}px;"`
        : "";

      sliver.innerHTML = `
        <button class="depth-sliver-tab" type="button" data-action="toggle-depth-sliver" data-depth="${d}" aria-expanded="${isOpen ? "true" : "false"}" title="第 ${d} 栏：共 ${dItems.length} 问 / ${ansCnt} 条已回答（点击${isOpen ? "收成窄条" : "展开查看全部回答内容"}）">
          <span class="sliver-arrow">${isOpen ? "◂" : "▸"}</span>
          <span class="sliver-col">C${d}</span>
          <span class="sliver-count">${dItems.length}问</span>
          ${statusIcon ? `<span class="sliver-status">${statusIcon}</span>` : ""}
          <span class="sliver-vlabel">${escapeHtml(vText)}</span>
          <span class="sliver-grip" aria-hidden="true"></span>
        </button>
        <div class="depth-sliver-panel" id="depthSliverPanel_${d}"${panelStyle}>
          <div class="col-head">
            <div class="col-head-meta">
              <div class="col-badge">COL ${d} · 共 ${dItems.length} 问 · ${ansCnt} 条回答${statusBadge}</div>
              <div class="col-title">点任意卡片进入该栏完整问答</div>
            </div>
            <button class="pill pill-sm" type="button" data-action="toggle-depth-sliver" data-depth="${d}" title="收成窄条">◀ 收窄</button>
          </div>
          <div class="col-body" id="colBody_sliver_${d}">
            ${bodyHtml}
          </div>
          <div class="col-resizer" data-resize-col="sliver_${d}" role="separator" aria-orientation="vertical" aria-label="调整第 ${d} 栏展开宽度" title="拖动调整展开宽度（双击恢复默认）"></div>
        </div>
      `;
      dock.appendChild(sliver);
    }

    if (sliverCount > 0) track.appendChild(dock);
  }

  function renderBoard(autoScrollRight = false) {
    const savedV = {};
    document.querySelectorAll(".col-body").forEach(el => { savedV[el.id] = el.scrollTop; });
    const sc = document.getElementById("boardScroll");
    const savedH = sc.scrollLeft;

    LINE_TEXT_MAP.clear();
    const colsHtml = state.activePath.map((aid, idx) => renderBranchColumnHtml(aid, idx + 1)).join("");
    document.getElementById("boardTrack").innerHTML = renderMainColumnHtml() + colsHtml;
    hydrateDynamicVisuals();
    hydrateColumnQaOverviews();

    document.querySelectorAll(".col-body").forEach(el => { if (savedV[el.id] != null) el.scrollTop = savedV[el.id]; });
    // Restore horizontal scroll instantaneously without smooth-scroll bounce jitter
    const prevBeh = sc.style.scrollBehavior;
    sc.style.scrollBehavior = "auto";
    sc.scrollLeft = savedH;
    sc.style.scrollBehavior = prevBeh;
    renderHeader();

    if (autoScrollRight && state.activePath.length) {
      const target = document.getElementById(`col_${state.activePath.length}`);
      if (target) {
        const needed = Math.max(0, target.offsetLeft + target.offsetWidth - sc.clientWidth + 48);
        if (needed > sc.scrollLeft || state.activePath.length >= 2) sc.scrollTo({ left: needed, behavior: "smooth" });
      }
    }
    drawConnectors();
    scheduleConnectors();
    if (activeComposer) {
      const inp = document.getElementById("composerInput");
      if (inp) inp.focus();
    }
  }

  let rafId = null;
  function scheduleConnectors() { if (rafId) cancelAnimationFrame(rafId); rafId = requestAnimationFrame(drawConnectors); }

  function drawConnectors() {
    rafId = null;
    const svg = document.getElementById("connectorSvg");
    const stage = document.getElementById("boardStage");
    if (!svg || !stage) return;
    svg.querySelectorAll("path.conn-path, circle.conn-dot").forEach(n => n.remove());
    const stageRect = stage.getBoundingClientRect();
    const col0 = document.getElementById("col_0");
    const col0Right = col0 ? col0.getBoundingClientRect().right - stageRect.left : 0;
    const NS = "http://www.w3.org/2000/svg";

    state.activePath.forEach((aid, i) => {
      const parentEl = document.querySelector(`#col_${i} [data-anchor-el="${CSS.escape(aid)}"]`);
      const targetCol = document.getElementById(`col_${i + 1}`);
      if (!parentEl || !targetCol) return;
      const pRect = parentEl.getBoundingClientRect();
      const tRect = targetCol.getBoundingClientRect();
      const x1 = (i === 0 && state.pinned && window.innerWidth > 900) ? col0Right : (pRect.right - stageRect.left);
      const y1 = Math.max(48, Math.min(stageRect.height - 18, pRect.top + pRect.height * 0.5 - stageRect.top));
      const x2 = tRect.left - stageRect.left;
      const y2 = 54;
      if (i >= 1 && x1 < col0Right - 2) return;
      if (x2 < 8 || x1 > stageRect.width + 20 || x2 < x1 - 4) return;
      const dx = Math.max(24, (x2 - x1) * 0.58);
      const path = document.createElementNS(NS, "path");
      path.setAttribute("class", "conn-path");
      path.setAttribute("d", `M ${x1.toFixed(1)} ${y1.toFixed(1)} C ${(x1 + dx).toFixed(1)} ${y1.toFixed(1)}, ${(x2 - dx).toFixed(1)} ${y2.toFixed(1)}, ${(x2 - 2).toFixed(1)} ${y2.toFixed(1)}`);
      path.setAttribute("fill", "none");
      path.setAttribute("stroke", "#4ad4f7");
      path.setAttribute("stroke-width", "1.9");
      path.setAttribute("stroke-opacity", "0.86");
      path.setAttribute("filter", "url(#glowLine)");
      path.setAttribute("marker-end", "url(#arrowCyan)");
      svg.appendChild(path);
      const dot = document.createElementNS(NS, "circle");
      dot.setAttribute("class", "conn-dot");
      dot.setAttribute("cx", x1.toFixed(1)); dot.setAttribute("cy", y1.toFixed(1));
      dot.setAttribute("r", "3.2"); dot.setAttribute("fill", "#f2f5fa"); dot.setAttribute("stroke", "#4ad4f7"); dot.setAttribute("stroke-width", "1.6");
      svg.appendChild(dot);
    });
  }

  function openAnchorColumn(anchorId, sourceLevel) {
    state.onlyMain = false;
    if (typeof sourceLevel === "number") state.activePath = state.activePath.slice(0, sourceLevel);
    else {
      const idx = state.activePath.indexOf(anchorId);
      if (idx >= 0) { state.activePath = state.activePath.slice(0, idx + 1); saveState(); renderBoard(true); return; }
      const p = curProb();
      if ((p && (p.steps || []).some(s => s.id === anchorId)) || anchorId.startsWith("kp:") || anchorId.endsWith("::prob") || anchorId.endsWith("::siblings") || anchorId.endsWith("::draw")) {
        if (p) {
          const hitStep = (p.steps || []).find(s => s.id === anchorId);
          if (hitStep) syncActiveFigFromStep(hitStep);
        }
        state.activePath = [anchorId]; saveState(); renderBoard(true); return;
      }
      let placed = false;
      for (let lvl = state.activePath.length; lvl >= 0; lvl--) {
        if (document.querySelector(`#col_${lvl} [data-anchor-el="${CSS.escape(anchorId)}"]`)) {
          state.activePath = state.activePath.slice(0, lvl); placed = true; break;
        }
      }
      if (!placed) state.activePath = state.activePath.slice(0, 1);
    }
    state.activePath.push(anchorId);
    const pCur = curProb();
    if (pCur) {
      const hitSt = (pCur.steps || []).find(s => s.id === anchorId);
      if (hitSt) syncActiveFigFromStep(hitSt);
    }
    saveState();
    renderBoard(true);
  }

  function switchProblem(targetProbId, stepIdx = -1, pushHistory = true) {
    const target = PROB_MAP.get(targetProbId);
    if (!target) return;
    if (pushHistory && state.currentProbId && state.currentProbId !== targetProbId) {
      state.probHistory.push({ probId: state.currentProbId });
      if (state.probHistory.length > 20) state.probHistory.shift();
    }
    state.currentProbId = targetProbId;
    state.overviewFamId = "";
    state.activePath = [];
    state.onlyMain = false;
    activeComposer = null;
    expandedDepthSlivers.clear();
    Object.keys(qaStripOpen).forEach(k => { delete qaStripOpen[k]; });
    flashStepId = (stepIdx >= 0 && target.steps && target.steps[stepIdx]) ? target.steps[stepIdx].id : null;
    saveState();
    renderBoard(false);
    document.getElementById("boardScroll").scrollLeft = 0;
    if (flashStepId) {
      setTimeout(() => {
        const el = document.getElementById("stepHead_" + flashStepId);
        if (el) el.scrollIntoView({ behavior: "smooth", block: "center" });
        setTimeout(() => { flashStepId = null; document.querySelectorAll(".flash-step").forEach(x => x.classList.remove("flash-step")); }, 1800);
      }, 60);
    } else {
      const b0 = document.getElementById("colBody_0");
      if (b0) b0.scrollTop = 0;
    }
  }

  /* ---------------------------------------------------------------
   * Drawers: Problem switcher, Cheat sheet, Weakness diagnosis, Basket, API, Bridge
   * --------------------------------------------------------------- */
  function detectPaperForm(p) {
    const tags = Array.isArray(p.tags) ? p.tags.join(" ") : "";
    const txt = `${tags} ${p.title || ""}`;
    if (/作图|画图|光路图|波形图|画波形/.test(txt)) return "作图";
    if (/判断/.test(txt)) return "判断";
    if (/选择|单选|多选/.test(txt)) return "选择";
    if (/填空/.test(txt)) return "填空";
    if (/证明/.test(txt)) return "证明";
    if (/简答|思考|论述|概念|问答|辨析/.test(txt)) return "简答";
    return "综合计算";
  }

  function famReuseCount(f) {
    const kset = new Set(f.k_codes || []);
    if (!kset.size) return 0;
    const myOrder = Number.isFinite(f.orig_order) ? f.orig_order : 0;
    let cnt = 0;
    for (const o of FAMILIES) {
      if ((Number.isFinite(o.orig_order) ? o.orig_order : 0) <= myOrder) continue;
      if ((o.k_codes || []).some(k => kset.has(k))) cnt += 1;
    }
    return cnt;
  }

  function famT14Tier(f) {
    const hasT2 = (f.hw_count || 0) > 0 || (f.key_count || 0) > 0;
    const hasT3 = (f.exam_count || 0) > 0;
    if (hasT2 && hasT3) return { rank: 0, label: "已证实·T2+T3" };
    if (hasT2 && !hasT3) return { rank: 1, label: "真·高危·T2有/T3无" };
    if (!hasT2 && hasT3) return { rank: 2, label: "已证实·仅T3" };
    return { rank: 3, label: "T4练习/待核" };
  }

  const PAPER_FORM_ORDER = ["选择", "填空", "判断", "简答", "证明", "作图", "综合计算"];

  function poolProofHint(f, formCounts) {
    if ((formCounts["简答"] || 0) >= 3) return "";
    if (!["应用光学", "电磁场", "大学物理"].includes(DATA.subject)) return "";
    const nm = String(f.name || "");
    if (DATA.subject === "应用光学") {
      if (/平面镜|棱镜|旋转|恒偏角|最小偏向/.test(nm)) return "可考平面镜旋转 2θ 证明或最小偏向角推导";
      if (/光阑|瞳|渐晕|视场/.test(nm)) return "可考孔径/视场光阑判定与入瞳出瞳物理意义";
      if (/像差|正弦|齐明|成像质量|MTF|分辨率/.test(nm)) return "可考阿贝正弦条件或单色像差成因简答";
      if (/眼睛|视度|近视|远视|目视|放大镜|显微镜|望远镜/.test(nm)) return "可考视度调节、视觉放大率或仪器分辨原理";
      if (/拉氏|拉格朗日|不变量|高斯|牛顿|主面|基点|厚透镜/.test(nm)) return "可考拉氏不变量/高斯与牛顿公式推导";
      if (/全反射|光纤|临界|平板|视深/.test(nm)) return "可考全反射临界条件/光纤数值孔径推导";
      if (/变焦|F数|景深|照相|投影/.test(nm)) return "可考 F 数、相对孔径或景深物理意义";
      return "";
    }
    if (DATA.subject === "电磁场") {
      if (/麦克斯韦|位移电流|时变|边界条件/.test(nm)) return "可考麦克斯韦方程组物理意义或边界条件推导";
      if (/坡印廷|能流|损耗/.test(nm)) return "可考坡印廷定理推导与能流物理意义";
      if (/散度|旋度|梯度|斯托克斯|恒等式/.test(nm)) return "可考矢量恒等式证明或散度/旋度定理";
      if (/唯一性|分离|镜像/.test(nm)) return "可考静电场唯一性定理证明或镜像法依据";
      if (/趋肤|良导体|弱导体|极化|色散|波阻抗/.test(nm)) return "可考趋肤深度推导、极化三态判据或色散概念";
      if (/法拉第|感应|动生|感生/.test(nm)) return "可考法拉第电磁感应定律与双机制辨析";
      return "";
    }
    // 大学物理
    if (/高斯|环路|安培|毕奥/.test(nm)) return "可考高斯定理/安培环路定理适用条件与推导";
    if (/相对论|洛伦兹|钟慢|尺缩|质能/.test(nm)) return "可考狭义相对论基本假设与时间膨胀/长度收缩推导";
    if (/光电|康普顿|德布罗意|不确定|薛定谔/.test(nm)) return "可考光电/康普顿效应规律或不确定关系物理意义";
    if (/法拉第|感应|位移电流|麦克斯韦/.test(nm)) return "可考电磁感应定律与位移电流概念简答";
    return "";
  }

  function poolSliceHint(f, formCounts) {
    if (!((formCounts["综合计算"] || 0) > 0 && (formCounts["选择"] || 0) === 0 && (formCounts["填空"] || 0) === 0)) {
      return "";
    }
    const nm = String(f.name || "");
    if (/奇点|极点|本性/.test(nm)) return "只判奇点类型/阶数";
    if (/留数/.test(nm)) return "只求留数数值";
    if (/收敛|半径|域/.test(nm)) return "只求收敛半径/收敛域";
    if (/洛朗|泰勒|展开/.test(nm)) return "只求展开系数/主部";
    if (/拉氏|拉普拉斯/.test(nm)) return "只求变换式/初终值";
    if (/傅里叶|频谱|延拓|δ|筛选/.test(nm)) return "只求系数/筛选值";
    if (/柯西|围线|积分/.test(nm)) return "只求闭路积分值";
    if (/复数|三角|根式|级数/.test(nm)) return "只求模/辐角/和值";
    if (/波动|热传导|输运|亥姆霍兹|本征|特征|圆膜|球域|勒让德|贝塞尔|柱函数|递推/.test(nm)) return "只求本征值/特征根/递推项";
    if (/散度|旋度|梯度|通量|环流|坡印廷|趋肤|阻抗|相速度|波长|极化/.test(nm)) return "只求关键特征量/判据";
    if (/焦距|主面|倍率|视场|临界|全反射|偏向角|光阑|瞳/.test(nm)) return "只求单个光学参数";
    if (/反馈|振荡|比较|截止|增益|稳压|整流|功率/.test(nm)) return "只求判据/特征频率/极值";
    if (DATA.subject === "数学物理方法") return "只问最终结果/关键一步";
    return "";
  }

  function cleanPriorityTags(p) {
    const title = String(p.title || "");
    const raw = Array.isArray(p.tags) ? p.tags : [];
    const hasHw = /习题/.test(title);
    const out = [];
    const seen = new Set();
    const push = (label, cls) => { if (!seen.has(label)) { out.push({ label, cls }); seen.add(label); } };
    for (const t0 of raw) {
      const t = String(t0 || "").trim();
      if (!t || t === "计算题" || t === "综合计算") continue;
      if (hasHw && t === "课本习题") continue;
      if (/^作业$/.test(t)) { push("作业", "src-hw"); continue; }
      if (t === "作业/PPT母题变式") continue;
      if (t === "历年真题" || t === "外校参考卷" || t === "真题") { push("真题原题", "src-exam"); continue; }
      if (t === "外校参考卷同题型") { push("同题型参考", "src-ref"); continue; }
      if (t === "真题克隆") { push("仿题变式", "src-clone"); continue; }
      if (t === "教材例题") { push("课本例题", "src-example"); continue; }
      if (/课堂例题|^PPT/.test(t)) { push("PPT例题", "src-ppt"); continue; }
      if (/^(选择题|填空题|判断题|简答题|证明题|作图题|思考题|变形变式|网课|网课变形|外校同家族)/.test(t)) continue;
      if (out.length < 3) push(t, "");
    }
    return out;
  }

  function renderPrioritySourceTags(p) {
    return cleanPriorityTags(p).map(t => `<span class="tag-mini ${t.cls || "hw"}">${escapeHtml(t.label)}</span>`).join("");
  }

  function computePoolProfile(f, matchedProbs, formCounts, reuseCnt) {
    const nm = String(f.name || "");
    const sliceHint = poolSliceHint(f, formCounts);
    const proofHint = poolProofHint(f, formCounts);
    const isBasicOp = /复数|代数|坐标变换|常矢量|梯度|散度|旋度|方向导数|通量|环流|幂级数|泰勒|收敛|奇点|留数计算|基本初等|拉氏变换|三大性质|傅里叶级数|奇延拓|偶延拓|延拓|δ|常点|递推|微元|库仑|点电荷|欧姆|电阻|电容|高斯公式|牛顿公式|单球面|单系统|半导体|直流模型|偏置|组态|频率响应/.test(nm);
    const isBasic = reuseCnt >= 2 || isBasicOp;
    const isObj = (formCounts["选择"] || 0) > 0 || (formCounts["填空"] || 0) > 0 || !!sliceHint;
    const isProof = (formCounts["简答"] || 0) > 0 || (formCounts["证明"] || 0) > 0 || !!proofHint;
    const isMajorPattern = /边值|定解|波动|热传导|输运|拉普拉斯|亥姆霍兹|围线|广义积分|约当|小半圆|微分方程|方程组|圆膜|球域|勒让德|贝塞尔|镜像|分离|法拉第|麦克斯韦|边界条件|坡印廷|趋肤|反射|极化|厚透镜|望远镜|显微镜|光阑|共轴|负反馈|反馈|振荡|比较|稳压|整流|功放|OCL|OTL|运算|滤波|安培环路|毕奥|电磁感应|薛定谔|洛伦兹|相对论/.test(nm);
    const isMajor = (formCounts["综合计算"] || 0) >= 2 && (isMajorPattern || (f.exam_count || 0) > 0 || (f.hw_count || 0) > 0 || !isBasic);

    const roles = [];
    if (isBasic) roles.push({ label: "基本功", cls: "role-basic" });
    if (isMajor) roles.push({ label: "独立大题", cls: "role-major" });
    if (isObj) roles.push({ label: "可出选填", cls: "role-obj" });
    if (isProof) roles.push({ label: "简答/证明", cls: "role-proof" });
    if (!roles.length) roles.push({ label: "基本功", cls: "role-basic" });

    let style = "";
    if (isBasic && isObj && !isMajor) style = sliceHint ? `多作为大题第 1 步出现，也常单独出选填（${sliceHint}）` : "多作为大题前置步骤出现，也常直接考选择或填空";
    else if (isBasic && isMajor && isObj) style = sliceHint ? `既是后续大题基本功，也可独立出大题或截断考选填（${sliceHint}）` : "既是后续题池基本功，也可独立出大题或考选填";
    else if (isMajor && isObj) style = sliceHint ? `通常独立出计算大题，也常截断考一步选填（${sliceHint}）` : "通常独立出计算大题，卷面也有选填考法";
    else if (isMajor && isProof) style = proofHint ? `通常出计算大题，且${proofHint}` : "通常独立出计算大题，也可能考物理意义简答或证明";
    else if (isMajor) style = "通常独立出计算大题，需写全推导步骤与边界/单位";
    else if (isProof && isObj) style = "常考选择/填空概念辨析，或简答/定理证明";
    else if (isProof) style = proofHint ? `${proofHint}` : "常考定理推导、物理意义或定性解释";
    else if (isBasic) style = "底层算子/前置工具，多作为后续大题的关键步骤复用";
    else style = "常以选填或单步小题形式直接考查";

    return { roles, isBasic, isMajor, isObj, isProof, style, sliceHint, proofHint };
  }

  function findPrereqBasicPools(p) {
    if (!p || !p.family || !FAM_MAP.has(p.family)) return [];
    const myFam = FAM_MAP.get(p.family);
    const myProbs = (myFam.prob_ids || []).map(pid => PROB_MAP.get(pid)).filter(Boolean);
    const myFc = {};
    myProbs.forEach(x => { const fm = detectPaperForm(x); myFc[fm] = (myFc[fm] || 0) + 1; });
    const myProf = computePoolProfile(myFam, myProbs, myFc, famReuseCount(myFam));
    if (!myProf.isMajor) return [];

    const myK = new Set([...(p.k_codes || []), ...(myFam.k_codes || [])]);
    const myOrder = Number.isFinite(myFam.orig_order) ? myFam.orig_order : 999;
    const out = [];
    for (const o of FAMILIES) {
      if (o.id === myFam.id) continue;
      if ((Number.isFinite(o.orig_order) ? o.orig_order : 999) >= myOrder) continue;
      const ov = (o.k_codes || []).filter(k => myK.has(k)).length;
      if (!ov) continue;
      const oProbs = (o.prob_ids || []).map(pid => PROB_MAP.get(pid)).filter(Boolean);
      const oFc = {};
      oProbs.forEach(x => { const fm = detectPaperForm(x); oFc[fm] = (oFc[fm] || 0) + 1; });
      const oReuse = famReuseCount(o);
      const oProf = computePoolProfile(o, oProbs, oFc, oReuse);
      if (oProf.isBasic) out.push({ fam: o, ov, oReuse });
    }
    out.sort((a, b) => b.ov - a.ov || b.oReuse - a.oReuse);
    return out.slice(0, 2);
  }

  function renderPrereqBasicBar(p) {
    const pre = findPrereqBasicPools(p);
    if (!pre.length) return "";
    const links = pre.map(({ fam }) =>
      `<button class="prereq-link" type="button" data-action="open-prob-family" data-fam-id="${escapeHtml(fam.id)}" title="点击展开该前置基本功池快练">${escapeHtml(stripTexShort(fam.name, 20))}</button>`
    ).join("、");
    return `<div class="prereq-bar">前置基本功：${links}</div>`;
  }

  function renderProblemDrawer(focusFamId) {
    const q = (document.getElementById("probSearchInput").value || "").trim().toLowerCase();
    const cur = curProb();
    const curFamId = focusFamId || (cur ? cur.family : "");
    if (famInitForProb !== (cur ? cur.id : "") && !focusFamId) {
      famInitForProb = cur ? cur.id : "";
      FAMILIES.forEach(f => { famCollapsed[f.id] = f.id !== curFamId; });
    }
    if (focusFamId) famCollapsed[focusFamId] = false;

    const modes = [
      ["all", "全部考点题池"],
      ["basic_reuse", "基本功（按复用度）"],
      ...(FAMILIES.some(x => x.key_count > 0) ? [["core_overlap", "含重点原题"]] : []),
      ["math_risk", "🧮 含高数/三角二级结论"]
    ];
    const sorts = [
      ["t14", "按 T1-T4 优先级"],
      ["reuse", "按复用度"],
      ["orig", "按原章节顺序"]
    ];

    const modeBar = document.getElementById("ptModeBar");
    const sortBar = document.getElementById("ptSortBar");
    if (modeBar) {
      modeBar.innerHTML = `<span class="pt-bar-lbl">筛选：</span>` +
        modes.map(([k, lbl]) => `<button class="pt-pill ${ptMode === k ? "on" : ""}" type="button" data-action="pt-mode" data-val="${k}">${lbl}</button>`).join("");
    }
    if (sortBar) {
      sortBar.innerHTML = `<span class="pt-bar-lbl">排序：</span>` +
        sorts.map(([k, lbl]) => `<button class="pt-pill ${ptSort === k ? "on" : ""}" type="button" data-action="pt-sort" data-val="${k}">⇅ ${lbl}</button>`).join("");
    }

    const activeFilterOrSearch = ptMode !== "all" || !!q;
    let list = FAMILIES.map(f => {
      const probs = (f.prob_ids || []).map(pid => PROB_MAP.get(pid)).filter(Boolean);
      const qMatchFam = !q || `${f.name} ${(f.k_codes || []).join(" ")} ${(f.math_risks || []).map(r => r.name + " " + r.cat).join(" ")}`.toLowerCase().includes(q);
      const matchedProbs = !q || qMatchFam
        ? probs
        : probs.filter(p => `${p.title} ${p.stem} ${(p.k_codes || []).join(" ")} ${(p.tags || []).join(" ")}`.toLowerCase().includes(q));
      const formCounts = {};
      matchedProbs.forEach(p => {
        const fm = detectPaperForm(p);
        formCounts[fm] = (formCounts[fm] || 0) + 1;
      });
      const reuseCnt = famReuseCount(f);
      const prof = computePoolProfile(f, matchedProbs, formCounts, reuseCnt);
      return { f, matchedProbs, qMatchFam, formCounts, reuseCnt, t14: famT14Tier(f), prof };
    }).filter(({ f, matchedProbs, prof }) => {
      if (!matchedProbs.length) return false;
      if (ptMode === "basic_reuse" && !prof.isBasic) return false;
      if (ptMode === "core_overlap" && !(f.key_count > 0)) return false;
      if (ptMode === "math_risk" && !(f.math_risks && f.math_risks.length > 0)) return false;
      return true;
    });

    list.sort((a, b) => {
      if (ptMode === "basic_reuse" || ptSort === "reuse") return b.reuseCnt - a.reuseCnt || a.t14.rank - b.t14.rank || a.f.orig_order - b.f.orig_order;
      if (ptSort === "orig") return a.f.orig_order - b.f.orig_order;
      return a.t14.rank - b.t14.rank || (b.f.hw_count + b.f.exam_count) - (a.f.hw_count + a.f.exam_count) || b.reuseCnt - a.reuseCnt || a.f.orig_order - b.f.orig_order;
    });

    const totalShownProbs = list.reduce((s, it) => s + it.matchedProbs.length, 0);
    const sumEl = document.getElementById("ptSummary");
    if (sumEl) {
      sumEl.textContent = `当前显示 ${list.length} / ${FAMILIES.length} 个考点题池 · 共 ${totalShownProbs} / ${PROBLEMS.length} 道题（已隐藏 [综合计算] 冗余标签）`;
    }

    const body = document.getElementById("probListBody");
    body.innerHTML = list.map(({ f, matchedProbs, formCounts, reuseCnt, t14, prof }) => {
      const hasCur = matchedProbs.some(p => p.id === state.currentProbId);
      const isCollapsed = activeFilterOrSearch ? false : !!famCollapsed[f.id];
      const riskN = (f.math_risks || []).length;
      const activeForm = famFormFilter[f.id] || "";
      const visibleProbs = activeForm && formCounts[activeForm]
        ? matchedProbs.filter(p => detectPaperForm(p) === activeForm)
        : matchedProbs;
      // Hide 综合计算 badge completely per user requirement!
      const formBarHtml = PAPER_FORM_ORDER
        .filter(fm => fm !== "综合计算" && formCounts[fm] > 0)
        .map(fm => `<button class="form-chip ${activeForm === fm ? "on" : ""}" type="button" data-action="fam-form" data-fam-id="${escapeHtml(f.id)}" data-form="${fm}" title="点击只看「${fm}」，再点恢复全部">${fm} ${formCounts[fm]}</button>`)
        .join("");

      const roleChipsHtml = prof.roles
        .map(r => `<span class="fam-chip ${r.cls}">${escapeHtml(r.label)}</span>`)
        .join("");

      const plan = computeFamilyStudyPlan(f);
      const tierByPid = new Map();
      const registerTier = (it, rank, badge, cls) => {
        if (!it || !it.p) return;
        const rTxt = (it.reasons || []).slice(0, 3).join(" · ");
        tierByPid.set(it.p.id, { rank, badge, cls, score: it.score || 0, reason: rTxt });
      };
      if (plan.mother) registerTier(plan.mother, 0, "① 母题必做", "tier-mother");
      (plan.high || []).forEach(it => registerTier(it, 1, "② 考场高权", "tier-high"));
      (plan.bridge || []).forEach(it => registerTier(it, 2, "③ 补盲变式", "tier-bridge"));
      (plan.skip || []).forEach(it => registerTier(it, 3, "④ 可跳/同构", "tier-skip"));

      const sortedVisibleProbs = [...visibleProbs].sort((a, b) => {
        const ta = tierByPid.get(a.id) || { rank: 4, score: 0 };
        const tb = tierByPid.get(b.id) || { rank: 4, score: 0 };
        return ta.rank - tb.rank || tb.score - ta.score;
      });

      return `
        <div class="fam-group ${hasCur ? "has-active" : ""} ${isCollapsed ? "collapsed" : ""}" data-fam-id="${escapeHtml(f.id)}">
          <div class="fam-head" data-action="toggle-fam" data-fam-id="${escapeHtml(f.id)}">
            <div class="fam-title-row">
              <div class="fam-title">${isCollapsed ? "▸" : "▾"} ${renderRichText(f.name)}</div>
              <button class="pill pill-sm ov-mini-btn" type="button" data-action="open-fam-overview" data-fam-id="${escapeHtml(f.id)}" title="打开本考点题池总览（全部内容可追问）">🧭 题型总览</button>
              <span class="muted" style="flex:0 0 auto;">${matchedProbs.length} 题</span>
            </div>
            <div class="fam-metrics">
              <span class="fam-chip ${t14.rank === 0 ? "prob" : (t14.rank === 1 ? "star" : "")}">${escapeHtml(t14.label)}</span>
              ${roleChipsHtml}
              ${reuseCnt > 0 ? `<span class="fam-chip reuse">复用 ${reuseCnt} 处</span>` : ""}
              ${(f.hw_count || f.exam_count) ? `<span class="fam-chip">作业 ${f.hw_count} / 真题 ${f.exam_count}</span>` : ""}
              ${riskN ? `<span class="fam-chip risk">二级结论 ${riskN}</span>` : ""}
            </div>
            <div class="exam-style-line"><strong>考场出法：</strong>${escapeHtml(prof.style)}</div>
            ${formBarHtml ? `<div class="fam-form-bar fam-form-head"><span class="muted" style="font-size:10.5px;">筛选形式：</span>${formBarHtml}</div>` : ""}
          </div>
          <div class="fam-probs">
            ${sortedVisibleProbs.map((p, i) => {
              const fm = detectPaperForm(p);
              const fmTag = fm !== "综合计算" ? ` <span class="muted" style="font-weight:400;font-size:10.5px;">[${fm}]</span>` : "";
              const pTags = cleanPriorityTags(p).map(t => `<span class="mini-src ${t.cls}">${escapeHtml(t.label)}</span>`).join(" ");
              const ti = tierByPid.get(p.id);
              const tierBadge = ti ? `<span class="prio-badge ${ti.cls}">${escapeHtml(ti.badge)}</span>` : "";
              const tierReason = (ti && ti.reason) ? `<div class="prob-prio-reason">${escapeHtml(ti.reason)}</div>` : "";
              const skipCls = (ti && ti.rank === 3) ? "is-tier-skip" : "";
              return `<div class="prob-list-item ${p.id === state.currentProbId ? "active" : ""} ${skipCls}" data-action="pick-prob" data-prob-id="${escapeHtml(p.id)}">
                <div class="prob-list-top">
                  <div style="font-weight:600;color:var(--ivory);min-width:0;flex:1;">${i + 1}. ${renderRichText(p.title)}${fmTag}</div>
                  ${tierBadge}
                </div>
                <div class="muted" style="margin-top:2px;">${(p.k_codes || []).slice(0, 4).join(" · ")}${pTags ? " " + pTags : ""}</div>
                ${tierReason}
              </div>`;
            }).join("")}
          </div>
        </div>
      `;
    }).join("") || `<div class="muted" style="padding:14px;">当前筛选条件下无匹配考点题池或习题，点「全部考点题池」恢复。</div>`;

    const tgBtn = document.getElementById("btnToggleAllFam");
    if (tgBtn) {
      const allOpen = list.length > 0 && list.every(({ f }) => !famCollapsed[f.id]);
      tgBtn.textContent = allOpen ? "全部折叠" : "全部展开";
    }
    if (focusFamId) {
      const el = body.querySelector(`.fam-group[data-fam-id="${CSS.escape(focusFamId)}"]`);
      if (el) el.scrollIntoView({ behavior: "smooth", block: "start" });
    }
  }

  function renderCheatSheet(flashId) {
    document.getElementById("cheatBody").innerHTML = (DATA.cheat_sheet || []).map(c => `
      <div class="cs-item" id="cs_${escapeHtml(c.id)}">
        <div style="font-size:12.5px;font-weight:700;color:var(--gold);">${escapeHtml(c.id)} · ${renderRichText(c.title)}</div>
        ${c.main ? `<div style="font-size:12.5px;margin-top:3px;">${renderRichText(c.main)}</div>` : ""}
        ${c.explain ? `<div class="muted" style="margin-top:3px;">${renderRichText(c.explain)}</div>` : ""}
      </div>
    `).join("") || `<div class="muted">本章暂无前置小抄条目。</div>`;
    if (flashId) {
      const el = document.getElementById("cs_" + flashId);
      if (el) el.scrollIntoView({ behavior: "smooth", block: "center" });
    }
  }

  function renderWeakDrawer() {
    const ws = buildWeaknessStats();
    const maxCnt = ws.rankedRefs.length ? ws.rankedRefs[0][1] : 1;
    const barsHtml = ws.rankedRefs.slice(0, 8).map(([r, c]) => `
      <div class="weak-bar-row">
        <span style="width:92px;color:var(--pink);font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${escapeHtml(r)}</span>
        <div class="weak-bar-track"><div class="weak-bar-fill" style="width:${Math.round((c / maxCnt) * 100)}%"></div></div>
        <span class="muted">${c}次</span>
      </div>
    `).join("") || `<div class="muted">尚未积累足够的提问记录。在黑板任意行尾/切缝/划词发问后，这里会自动统计你的高频薄弱点。</div>`;

    document.getElementById("weakStatsBody").innerHTML = `
      <div class="muted">本章已记录 <strong style="color:var(--cyan);">${ws.total}</strong> 次提问（最深追问 ${ws.maxDepth} 层）。同时已同步至总目录跨章薄弱点汇总。</div>
      <div style="display:flex;flex-direction:column;gap:6px;margin-top:8px;">${barsHtml}</div>
      <div style="margin-top:10px;display:flex;flex-direction:column;gap:5px;max-height:180px;overflow-y:auto;">
        ${(state.askLog || []).slice().reverse().slice(0, 12).map(it =>
          `<div style="font-size:12px;border-left:2px solid var(--violet);padding:3px 8px;background:rgba(183,148,246,0.05);">
            <span class="muted">[${escapeHtml(it.anchorKind)}·深${it.depth}层]</span> ${escapeHtml(it.label)}
          </div>`
        ).join("")}
      </div>
    `;
    document.getElementById("weakPromptPreview").textContent = buildWeaknessPrompt();
    const ansEl = document.getElementById("weakDiagResult");
    ansEl.innerHTML = state.weakDiagAnswer
      ? renderAtomicSequence(splitToAtomicLines(state.weakDiagAnswer, "weakdiag"), 0)
      : `<div class="muted">点击「➔ 直接让 Gemini 诊断」后，AI 的诊断报告将在这里按原子行展开。</div>`;
  }

  function renderBasketDrawer() {
    const items = collectBasketItems();
    const checked = items.filter(it => !state.basketExcluded[it.id]);
    document.getElementById("basketCount").textContent = `(已勾 ${checked.length}/${items.length})`;
    document.getElementById("basketList").innerHTML = items.length ? items.map(it => `
      <label class="basket-item">
        <input type="checkbox" data-action="basket-chk" data-id="${escapeHtml(it.id)}" ${!state.basketExcluded[it.id] ? "checked" : ""} style="margin-top:3px;">
        <div style="min-width:0;flex:1;"><strong>[${escapeHtml(it.id)}]</strong> ${renderRichText(it.title)}</div>
      </label>
    `).join("") : `<div class="muted">暂无主动记入篮的卡点（普通直问不会进这里，只有你点 <code>?</code> 才会收进来）。</div>`;
    document.getElementById("promptPreview").textContent = buildPackPrompt();
  }

  function parseAndAutoInsert(rawText) {
    const text = String(rawText || "").trim();
    if (!text) return { count: 0, ids: [] };
    ANCHOR_HEADER_RE.lastIndex = 0;
    const marks = []; let m;
    while ((m = ANCHOR_HEADER_RE.exec(text)) !== null) {
      marks.push({ id: m[1].trim(), start: m.index, contentStart: m.index + m[0].length });
    }
    const ids = []; let lastAnchor = null;
    if (marks.length) {
      for (let i = 0; i < marks.length; i++) {
        const end = i + 1 < marks.length ? marks[i + 1].start : text.length;
        const body = text.slice(marks[i].contentStart, end).trim();
        if (!body) continue;
        const f = findBranchNode(marks[i].id);
        if (f) {
          const parsed = parseStructuredSections(body);
          f.node.answer = parsed.main || body;
          f.node.pending = false;
          ids.push(marks[i].id);
          lastAnchor = f.anchorId;
        } else {
          if (!state.branches[marks[i].id]) state.branches[marks[i].id] = [];
          const parsed = parseStructuredSections(body);
          state.branches[marks[i].id].push({
            id: `${marks[i].id}-r${Date.now().toString(36).slice(-3)}`,
            label: `AI 原位解答`, answer: parsed.main || body, nextQuestions: parsed.nextQuestions, siblingExams: parsed.siblingExams, drawSpec: parsed.drawSpec || "",
            pending: false, collapsed: false, anchorId: marks[i].id, anchorKind: "line", contextSnippet: ""
          });
          ids.push(marks[i].id);
          lastAnchor = marks[i].id;
        }
        if (state.statuses[marks[i].id] === "stuck") delete state.statuses[marks[i].id];
      }
    }
    if (lastAnchor) {
      state.activePath = [lastAnchor];
      saveState(); renderBoard(true); renderBasketDrawer();
    }
    return { count: ids.length, ids };
  }

  async function createAndAsk(anchorId, anchorKind, label, contextSnippet, sourceLevel, mode, overridePrompt) {
    if (!state.branches[anchorId]) state.branches[anchorId] = [];
    const nid = `${anchorId}-q${Date.now().toString(36).slice(-3)}${Math.floor(Math.random() * 90 + 10)}`;
    const node = { id: nid, probId: state.currentProbId, label, answer: "", pending: true, collapsed: false, anchorId, anchorKind, contextSnippet: contextSnippet || "" };
    state.branches[anchorId].push(node);
    recordAskLog(node, (sourceLevel || 0) + 1);
    activeComposer = null;
    saveState();
    openAnchorColumn(anchorId, sourceLevel);
    await askNodeInPlace(node, mode || "auto", overridePrompt);
  }

  /* Free text selection popover */
  const selPop = document.getElementById("selPopover");
  function hideSelPop() { selPop.classList.remove("open"); }
  document.addEventListener("mouseup", e => {
    if (activeResize || Date.now() - lastResizeEndAt < 250) { hideSelPop(); return; }
    if (e.target.closest("#selPopover") || e.target.closest(".inline-composer") || e.target.closest(".col-resizer, .drawer-resizer")) return;
    setTimeout(() => {
      const sel = window.getSelection();
      if (!sel || sel.isCollapsed) { hideSelPop(); return; }
      const txt = sel.toString().trim();
      if (!txt || txt.length > 60) { hideSelPop(); return; }
      const node = sel.anchorNode;
      const lineEl = node ? (node.nodeType === 1 ? node : node.parentElement)?.closest(".atomic-line[data-line-id]") : null;
      if (!lineEl) { hideSelPop(); return; }
      const rect = sel.getRangeAt(0).getBoundingClientRect();
      pendingSelection = { lineId: lineEl.dataset.lineId, level: Number(lineEl.dataset.colLevel || 0), snippet: txt };
      selPop.style.left = Math.min(window.innerWidth - 190, Math.max(8, rect.left + rect.width * 0.5 - 70)) + "px";
      selPop.style.top = Math.max(8, rect.top - 40) + "px";
      selPop.classList.add("open");
    }, 10);
  });

  document.getElementById("btnSelAsk").onclick = () => {
    if (!pendingSelection) return;
    const { lineId, level, snippet } = pendingSelection;
    if (!state.highlights[lineId]) state.highlights[lineId] = [];
    let hl = state.highlights[lineId].find(h => h.snippet === snippet);
    if (!hl) { hl = { hlId: `hl:${lineId}::${Date.now().toString(36).slice(-3)}`, snippet }; state.highlights[lineId].push(hl); }
    const metaObj = { label: snippet, kind: "highlight" };
    ANCHOR_META_MAP.set(hl.hlId, metaObj);
    if (!state.anchorMeta) state.anchorMeta = {};
    state.anchorMeta[hl.hlId] = metaObj;
    pendingSelection = null; hideSelPop(); window.getSelection()?.removeAllRanges();
    createAndAsk(hl.hlId, "highlight", `「${snippet}」这里是什么意思？`, `划词引用：${snippet}`, level, "auto");
  };

  /* Event delegation */
  document.addEventListener("click", async e => {
    const el = e.target.closest("[data-action]");
    if (!el) return;
    const act = el.dataset.action;

    if (act === "toggle-problem") { state.problemCollapsed = !state.problemCollapsed; saveState(); renderBoard(false); return; }
    if (act === "toggle-swap") { const b = document.getElementById("swapBox"); if (b) b.style.display = b.style.display === "none" ? "block" : "none"; return; }
    if (act === "toggle-predict") { state.predictEnabled = !state.predictEnabled; saveState(); renderBoard(false); return; }
    if (act === "toggle-draw") {
      state.drawMode = !state.drawMode;
      saveState();
      renderBoard(false);
      toast(state.drawMode ? "🎨 已切为「必画图」：每次提问强制返回交互矢量图" : "🎨 已切回「按需画图」：AI 会在需要画图辅助时自动返回矢量图指令");
      return;
    }
    if (act === "toggle-fig-theme") { state.figDark = !state.figDark; saveState(); renderBoard(false); return; }
    if (act === "toggle-fig-focus") { state.figFocusOn = !state.figFocusOn; saveState(); renderBoard(false); return; }
    if (act === "pick-fig") {
      const p = curProb();
      activeFigState = { probId: p ? p.id : "", figId: el.dataset.figId, part: "", stateName: "" };
      renderBoard(false); return;
    }
    if (act === "pick-fig-state") {
      activeFigState.stateName = el.dataset.state || "";
      hydrateDynamicVisuals();
      return;
    }
    if (act === "zoom-fig") { openFigZoom(el.dataset.figId); return; }
    if (act === "ask-draw-prob") {
      const p = curProb(); if (!p) return;
      // Do NOT mutate global state.drawMode; anchorKind === "draw" already forces diagram generation for this ask!
      await createAndAsk(`${p.id}::draw`, "draw", "这道题的图应该怎么一步步画出来？每一步画什么、为什么这样画？", `题干：${stripTexShort(p.title, 40)}`, 0, "auto");
      return;
    }
    if (act === "prev-prob") { const i = PROBLEMS.findIndex(x => x.id === state.currentProbId); if (i > 0) switchProblem(PROBLEMS[i - 1].id); return; }
    if (act === "next-prob") { const i = PROBLEMS.findIndex(x => x.id === state.currentProbId); if (i < PROBLEMS.length - 1) switchProblem(PROBLEMS[i + 1].id); return; }
    if (act === "pick-prob") { document.getElementById("probDrawer").classList.remove("open"); switchProblem(el.dataset.probId); return; }
    if (act === "open-prob-family") {
      document.getElementById("probDrawer").classList.add("open");
      renderProblemDrawer(el.dataset.famId);
      return;
    }
    if (act === "open-fam-overview") {
      e.stopPropagation();
      const fid = el.dataset.famId || (curProb() && curProb().family) || "";
      if (!fid || !FAM_MAP.has(fid)) return;
      document.getElementById("probDrawer").classList.remove("open");
      state.overviewFamId = fid;
      state.activePath = [];
      activeComposer = null;
      expandedDepthSlivers.clear();
      Object.keys(qaStripOpen).forEach(k => { delete qaStripOpen[k]; });
      saveState();
      renderBoard(false);
      document.getElementById("boardScroll").scrollLeft = 0;
      const b0 = document.getElementById("colBody_0");
      if (b0) b0.scrollTop = 0;
      return;
    }
    if (act === "close-fam-overview") {
      state.overviewFamId = "";
      state.activePath = [];
      activeComposer = null;
      saveState();
      renderBoard(false);
      document.getElementById("boardScroll").scrollLeft = 0;
      return;
    }
    if (act === "compose-overview") {
      e.stopPropagation();
      const fid = el.dataset.famId || state.overviewFamId;
      const fam = FAM_MAP.get(fid);
      if (!fam) return;
      const ovAnchor = `ov:${fid}::head`;
      if (activeComposer && activeComposer.afterElKey === ovAnchor) {
        activeComposer = null;
      } else {
        activeComposer = {
          anchorId: ovAnchor,
          anchorKind: "overview",
          sourceLevel: 0,
          afterElKey: ovAnchor,
          contextSnippet: `针对整类题型：${stripTexShort(fam.name, 28)}`,
          defaultLabel: ""
        };
      }
      renderBoard(false);
      return;
    }
    if (act === "toggle-fam") {
      const fid = el.dataset.famId;
      famCollapsed[fid] = !famCollapsed[fid];
      renderProblemDrawer();
      return;
    }
    if (act === "fam-form") {
      e.stopPropagation();
      const fid = el.dataset.famId;
      const fm = el.dataset.form || "";
      famFormFilter[fid] = famFormFilter[fid] === fm ? "" : fm;
      famCollapsed[fid] = false;
      renderProblemDrawer(fid);
      return;
    }
    if (act === "pt-mode") { ptMode = el.dataset.val || "all"; renderProblemDrawer(); return; }
    if (act === "pt-sort") { ptSort = el.dataset.val || "t14"; renderProblemDrawer(); return; }
    if (act === "jump-prob") { switchProblem(el.dataset.probId, Number(el.dataset.stepIdx || 0)); toast("已跳转到关联题目，点顶部「↩ 返回上一题」可秒回"); return; }
    if (act === "jump-step") {
      flashStepId = el.dataset.stepId;
      renderBoard(false);
      const t = document.getElementById("stepHead_" + flashStepId);
      if (t) t.scrollIntoView({ behavior: "smooth", block: "center" });
      setTimeout(() => { flashStepId = null; document.querySelectorAll(".flash-step").forEach(x => x.classList.remove("flash-step")); }, 1800);
      return;
    }
    if (act === "gen-siblings") {
      const p = curProb(); if (!p) return;
      await createAndAsk(`${p.id}::siblings`, "siblings", "逆推本题同级全部可能兄弟考题（四维逆推）", `种子题：${p.title}`, 0, "auto", buildSiblingExamPrompt(p));
      return;
    }
    if (act === "ask-suggested") {
      await createAndAsk(el.dataset.parentId, "suggested", el.dataset.q, "预判追问芯片触发", Number(el.dataset.level || 1), "auto");
      return;
    }
    if (act === "status") {
      e.stopPropagation();
      const id = el.dataset.id, val = el.dataset.val;
      if (state.statuses[id] === val) delete state.statuses[id]; else state.statuses[id] = val;
      if (val === "stuck") delete state.basketExcluded[id];
      saveState(); renderBoard(false); renderBasketDrawer(); return;
    }
    if (act === "toggle-stuck") {
      e.stopPropagation();
      const id = el.dataset.id;
      if (state.statuses[id] === "stuck") delete state.statuses[id];
      else { state.statuses[id] = "stuck"; delete state.basketExcluded[id]; toast("已记入提问篮"); }
      saveState(); renderBoard(false); renderBasketDrawer(); return;
    }
    if (act === "toggle-deep-tree") {
      e.stopPropagation();
      deepTreeOpen = !deepTreeOpen;
      renderDeepTreePopover();
      return;
    }
    if (act === "close-deep-tree") {
      deepTreeOpen = false;
      renderDeepTreePopover();
      return;
    }
    if (act === "jump-depth-col") {
      e.stopPropagation();
      const targetDepth = Number(el.dataset.depth || 1);
      const deep = collectProblemDeepTree(curProb());
      const dItems = deep.byDepth.get(targetDepth) || [];
      if (!dItems.length) return;
      // Pick highest priority item in that column (unread -> running -> first)
      const best = dItems[0];
      jumpToDeepNode(best.nodeId, best.probId);
      return;
    }
    if (act === "jump-deep-node") {
      e.stopPropagation();
      jumpToDeepNode(el.dataset.nodeId, el.dataset.probId);
      return;
    }
    if (act === "toggle-qa-strip") {
      const lvl = Number(el.dataset.level || 0);
      qaStripOpen[lvl] = !qaStripOpen[lvl];
      const strip = el.closest(".col-qa-strip");
      if (strip) {
        strip.classList.toggle("open", qaStripOpen[lvl]);
        const hint = strip.querySelector(".col-qa-strip-bar .muted");
        if (hint) hint.textContent = qaStripOpen[lvl] ? "收起 ▴" : "缩略速览 ▾";
      }
      scheduleConnectors();
      return;
    }
    if (act === "toggle-depth-sliver") {
      e.stopPropagation();
      const d = Number(el.dataset.depth || 1);
      const sliver = document.getElementById(`depthSliver_${d}`);
      const willOpen = !expandedDepthSlivers.has(d);
      if (willOpen) expandedDepthSlivers.add(d);
      else expandedDepthSlivers.delete(d);
      if (sliver) {
        sliver.classList.toggle("is-open", willOpen);
        const tab = sliver.querySelector(".depth-sliver-tab");
        if (tab) {
          tab.setAttribute("aria-expanded", willOpen ? "true" : "false");
          const arr = tab.querySelector(".sliver-arrow");
          if (arr) arr.textContent = willOpen ? "◂" : "▸";
        }
        if (willOpen) {
          const sc = document.getElementById("boardScroll");
          if (sc) {
            const needed = Math.max(0, sliver.offsetLeft + sliver.offsetWidth - sc.clientWidth + 32);
            if (needed > sc.scrollLeft) sc.scrollTo({ left: needed, behavior: "smooth" });
          }
        }
      }
      scheduleConnectors();
      return;
    }
    if (act === "qa-locate") {
      e.stopPropagation();
      locateSourceAnchor(Number(el.dataset.sourceLevel || 0), el.dataset.anchor);
      return;
    }
    if (act === "qa-jump-open") {
      e.stopPropagation();
      const srcLvl = Number(el.dataset.sourceLevel || 0);
      const aid = el.dataset.anchor;
      const nid = el.dataset.nodeId;
      if (nid) {
        const f = findBranchNode(nid);
        if (f && f.node) f.node.collapsed = false;
      }
      expandedDepthSlivers.delete(srcLvl + 1);
      openAnchorColumn(aid, srcLvl);
      setTimeout(() => {
        locateSourceAnchor(srcLvl, aid);
        if (nid) {
          const targetCol = document.getElementById(`col_${srcLvl + 1}`);
          const nodeEl = targetCol ? targetCol.querySelector(`.branch-block[data-node-id="${CSS.escape(nid)}"]`) : null;
          if (nodeEl) nodeEl.scrollIntoView({ behavior: "smooth", block: "nearest" });
        }
      }, 45);
      return;
    }
    if (act === "open-kpoint") {
      e.stopPropagation();
      const kc = el.dataset.kcode;
      if (!kc) return;
      openAnchorColumn(`kp:${kc}`, 0);
      return;
    }
    if (act === "kpoint-quick-ask") {
      e.stopPropagation();
      const kc = el.dataset.kcode;
      const qTxt = (el.dataset.q || "").trim();
      if (!kc || !qTxt) return;
      const kd = K_DETAILS[kc];
      const kTitle = (kd && kd.title) || K_MAP[kc] || "";
      await createAndAsk(`kp:${kc}`, "kpoint", qTxt, `针对知识点 ${kc}${kTitle ? " · " + stripTexShort(kTitle, 28) : ""}`, 0, "auto");
      return;
    }
    if (act === "open-anchor") { e.stopPropagation(); openAnchorColumn(el.dataset.anchor, el.dataset.level !== undefined ? Number(el.dataset.level) : undefined); return; }
    if (act === "compose-prob") {
      e.stopPropagation();
      const p = curProb(); if (!p) return;
      const probAnchor = `${p.id}::prob`;
      if (activeComposer && activeComposer.afterElKey === probAnchor) {
        activeComposer = null;
      } else {
        activeComposer = {
          anchorId: probAnchor,
          anchorKind: "problem",
          sourceLevel: 0,
          afterElKey: probAnchor,
          contextSnippet: `针对整道题：${stripTexShort(p.title, 26)} — ${stripTexShort(p.stem, 42)}`,
          defaultLabel: ""
        };
      }
      renderBoard(false);
      return;
    }
    if (act === "composer-quick") {
      e.stopPropagation();
      if (!activeComposer) return;
      const qTxt = (el.dataset.q || "").trim();
      if (!qTxt) return;
      await createAndAsk(activeComposer.anchorId, activeComposer.anchorKind, qTxt, activeComposer.contextSnippet, activeComposer.sourceLevel, "auto");
      return;
    }
    if (act === "compose-line") {
      e.stopPropagation();
      const lineId = el.dataset.lineId;
      activeComposer = { anchorId: lineId, anchorKind: "line", sourceLevel: Number(el.dataset.level || 0), afterElKey: lineId, contextSnippet: `针对此行：${stripTexShort(LINE_TEXT_MAP.get(lineId) || "", 40)}`, defaultLabel: "" };
      renderBoard(false); return;
    }
    if (act === "compose-gap") {
      e.stopPropagation();
      const gapId = el.dataset.gapId;
      activeComposer = {
        anchorId: gapId, anchorKind: "gap", sourceLevel: Number(el.dataset.level || 0), afterElKey: gapId,
        contextSnippet: `切缝：${stripTexShort(LINE_TEXT_MAP.get(el.dataset.prevId) || "", 26)} ⟶ ${stripTexShort(LINE_TEXT_MAP.get(el.dataset.nextId) || "", 26)}`,
        defaultLabel: "上一行是怎么变到下一行的？"
      };
      renderBoard(false); return;
    }
    if (act === "compose-branch") {
      e.stopPropagation();
      activeComposer = { anchorId: el.dataset.id, anchorKind: "branch", sourceLevel: Number(el.dataset.level || 1), afterElKey: el.dataset.id, contextSnippet: "", defaultLabel: "" };
      renderBoard(false); return;
    }
    if (act === "composer-cancel") { activeComposer = null; renderBoard(false); return; }
    if (act === "composer-submit") {
      if (!activeComposer) return;
      const inp = document.getElementById("composerInput");
      const label = (inp ? inp.value : "").trim() || activeComposer.defaultLabel || "请零跳步拆解这里";
      await createAndAsk(activeComposer.anchorId, activeComposer.anchorKind, label, activeComposer.contextSnippet, activeComposer.sourceLevel, el.dataset.mode);
      return;
    }
    if (act === "col-add-q") {
      const lvl = Number(el.dataset.level), aid = el.dataset.anchorId;
      const inp = document.getElementById(`colAddInput_${lvl}`);
      const txt = (inp ? inp.value : "").trim();
      if (!txt) { toast("先写下你的疑问"); return; }
      inp.value = "";
      await createAndAsk(aid, "col", txt, "", lvl - 1, "auto");
      return;
    }
    if (act === "retry-node") {
      const f = findBranchNode(el.dataset.id);
      if (f) {
        const wasRefused = isModelRefusal(f.node.answer);
        await askNodeInPlace(
          f.node,
          "auto",
          wasRefused ? buildSinglePrompt(f.node, { pureTextOnly: f.node.anchorKind !== "draw" }) : undefined,
          wasRefused ? { freshChat: true, pureTextOnly: f.node.anchorKind !== "draw" } : undefined
        );
      }
      return;
    }
    if (act === "pull-latest-node") {
      e.stopPropagation();
      const f = findBranchNode(el.dataset.id);
      if (!f) return;
      nodeLiveStatus.set(f.node.id, { text: "📥 正在从后台 Gemini 页面抓取最新回答…", isError: false });
      updateNodeLiveStatusDom(f.node.id);
      try {
        await probeBridge(1200);
        const ans = await fetchLatestFromGemini();
        applyAnswerToNode(f.node, ans);
      } catch (err) {
        nodeLiveStatus.set(f.node.id, { text: "⚠️ 补拉失败：" + (err && err.message ? err.message : String(err)), isError: true });
        updateNodeLiveStatusDom(f.node.id);
      }
      return;
    }
    if (act === "draw-for-node") {
      e.stopPropagation();
      const f = findBranchNode(el.dataset.id);
      if (!f) return;
      const lvl = Number(el.dataset.level || 1);
      await createAndAsk(
        f.node.id,
        "draw",
        `请把上面讲的内容画成可分步演示的示意图`,
        `为回答补画示意图：${stripTexShort(f.node.label, 32)}`,
        lvl,
        "auto"
      );
      return;
    }
    if (act === "copy-node-prompt") { const f = findBranchNode(el.dataset.id); if (f) { toast(await copyText(buildSinglePrompt(f.node)) ? "✅ 已复制提示词" : "复制失败"); } return; }
    if (act === "toggle-branch") { const f = findBranchNode(el.dataset.id); if (f) { f.node.collapsed = !f.node.collapsed; saveState(); renderBoard(false); } return; }
    if (act === "collapse-col") { const lvl = Number(el.dataset.level || 1); state.activePath = state.activePath.slice(0, Math.max(0, lvl - 1)); saveState(); renderBoard(false); return; }
    if (act === "crumb-idx") {
      const idx = Number(el.dataset.idx);
      const sc = document.getElementById("boardScroll");
      if (idx < 0) sc.scrollTo({ left: 0, behavior: "smooth" });
      else {
        const col = document.getElementById(`col_${idx + 1}`);
        const col0El = document.getElementById("col_0");
        const pinOffset = (state.pinned && col0El) ? (col0El.offsetWidth + 16) : 16;
        if (col) sc.scrollTo({ left: Math.max(0, col.offsetLeft - pinOffset), behavior: "smooth" });
      }
      return;
    }
    if (act === "del-node") {
      e.stopPropagation();
      const f = findBranchNode(el.dataset.id);
      if (f) { f.list.splice(f.idx, 1); const pi = state.activePath.indexOf(el.dataset.id); if (pi >= 0) state.activePath = state.activePath.slice(0, pi); delete state.statuses[el.dataset.id]; saveState(); renderBoard(false); }
      return;
    }
    if (act === "open-cs") { document.getElementById("cheatDrawer").classList.add("open"); renderCheatSheet(el.dataset.cs); return; }
  });

  document.addEventListener("keydown", async e => {
    // Never submit while Chinese/Japanese IME is composing candidate words!
    if (e.isComposing || e.keyCode === 229) return;
    if (e.key === "Enter" && e.target.id === "composerInput") {
      e.preventDefault();
      if (!activeComposer) return;
      const label = e.target.value.trim() || activeComposer.defaultLabel || "请零跳步拆解这里";
      await createAndAsk(activeComposer.anchorId, activeComposer.anchorKind, label, activeComposer.contextSnippet, activeComposer.sourceLevel, "auto");
    }
    if (e.key === "Enter" && e.target.classList && e.target.classList.contains("col-add-input")) {
      e.preventDefault();
      const btn = document.querySelector(`button[data-action="col-add-q"][data-level="${e.target.dataset.level}"]`);
      if (btn) btn.click();
    }
    if (e.key === "Escape" && activeComposer) { activeComposer = null; renderBoard(false); }
  });

  document.addEventListener("change", e => {
    const chk = e.target.closest("[data-action='basket-chk']");
    if (chk) { if (chk.checked) delete state.basketExcluded[chk.dataset.id]; else state.basketExcluded[chk.dataset.id] = true; saveState(); renderBasketDrawer(); }
  });

  // Column & drawer edge drag resizing
  document.addEventListener("pointerdown", e => {
    const handle = e.target.closest(".col-resizer, .drawer-resizer");
    if (!handle) return;
    if (e.pointerType === "mouse" && e.button !== 0) return;
    if (window.innerWidth <= 900) return;

    const isCol = handle.classList.contains("col-resizer");
    const targetEl = isCol ? handle.closest(".col, .depth-sliver-panel") : handle.closest(".drawer");
    if (!targetEl) return;

    e.preventDefault();
    e.stopPropagation();
    hideSelPop();

    const startWidth = targetEl.getBoundingClientRect().width;
    activeResize = {
      kind: isCol ? "col" : "drawer",
      key: isCol ? String(handle.dataset.resizeCol) : String(handle.dataset.resizeDrawer),
      side: handle.dataset.resizeSide || "left",
      handle,
      targetEl,
      startX: e.clientX,
      startWidth,
      currentWidth: startWidth,
      pointerId: e.pointerId
    };
    try { handle.setPointerCapture(e.pointerId); } catch {}
    handle.classList.add("dragging");
    document.body.classList.add("is-resizing");
    showResizeBadge(startWidth, e.clientX, e.clientY);
  });

  window.addEventListener("pointermove", e => {
    if (!activeResize) return;
    const dx = e.clientX - activeResize.startX;
    let nextW;
    if (activeResize.kind === "col") {
      nextW = clampColWidth(activeResize.startWidth + dx);
      activeResize.targetEl.style.setProperty("--this-col-w", `${nextW}px`);
      scheduleConnectors();
    } else {
      const rawW = activeResize.side === "left" ? (activeResize.startWidth + dx) : (activeResize.startWidth - dx);
      nextW = clampDrawerWidth(rawW);
      activeResize.targetEl.style.setProperty("--drawer-w", `${nextW}px`);
    }
    activeResize.currentWidth = nextW;
    showResizeBadge(nextW, e.clientX, e.clientY);
  });

  function finishResize() {
    if (!activeResize) return;
    const r = activeResize;
    activeResize = null;
    lastResizeEndAt = Date.now();
    try { r.handle.releasePointerCapture(r.pointerId); } catch {}
    r.handle.classList.remove("dragging");
    document.body.classList.remove("is-resizing");
    hideResizeBadge();
    if (r.kind === "col") {
      layoutWidths.cols[r.key] = Math.round(r.currentWidth);
      saveLayoutWidths();
      scheduleConnectors();
    } else {
      layoutWidths.drawers[r.key] = Math.round(r.currentWidth);
      saveLayoutWidths();
    }
  }
  window.addEventListener("pointerup", finishResize);
  window.addEventListener("pointercancel", finishResize);

  document.addEventListener("dblclick", e => {
    const handle = e.target.closest(".col-resizer, .drawer-resizer");
    if (!handle) return;
    e.preventDefault();
    e.stopPropagation();
    if (handle.classList.contains("col-resizer")) {
      const key = String(handle.dataset.resizeCol);
      delete layoutWidths.cols[key];
      const colEl = handle.closest(".col, .depth-sliver-panel");
      if (colEl) colEl.style.removeProperty("--this-col-w");
      saveLayoutWidths();
      scheduleConnectors();
      toast("已恢复此栏默认宽度");
    } else {
      const key = String(handle.dataset.resizeDrawer);
      delete layoutWidths.drawers[key];
      const drawerEl = handle.closest(".drawer");
      if (drawerEl) drawerEl.style.removeProperty("--drawer-w");
      saveLayoutWidths();
      toast("已恢复侧栏默认宽度");
    }
  });

  // Hovering a Q&A thumbnail card softly highlights its linked source position in the parent column
  document.addEventListener("pointerover", e => {
    const card = e.target.closest(".qa-preview-card[data-hover-anchor]");
    if (!card) return;
    const colEl = document.getElementById(`col_${card.dataset.hoverLevel}`);
    const target = colEl ? colEl.querySelector(`[data-anchor-el="${CSS.escape(card.dataset.hoverAnchor)}"]`) : null;
    if (target) target.classList.add("qa-hover-linked");
  });
  document.addEventListener("pointerout", e => {
    const card = e.target.closest(".qa-preview-card[data-hover-anchor]");
    if (!card) return;
    if (e.relatedTarget && card.contains(e.relatedTarget)) return;
    document.querySelectorAll(".qa-hover-linked").forEach(x => x.classList.remove("qa-hover-linked"));
  });

  document.addEventListener("click", e => {
    if (deepTreeOpen && !e.target.closest("#deepTreePopover") && !e.target.closest("#btnDeepTree")) {
      deepTreeOpen = false;
      renderDeepTreePopover();
    }
  });

  // Topbar bindings
  document.getElementById("btnProbs").onclick = () => { renderProblemDrawer(); document.getElementById("probDrawer").classList.add("open"); };
  document.getElementById("btnCloseProb").onclick = () => document.getElementById("probDrawer").classList.remove("open");
  document.getElementById("probDrawer").onclick = e => { if (Date.now() - lastResizeEndAt < 250) return; if (e.target.id === "probDrawer") e.target.classList.remove("open"); };
  document.getElementById("probSearchInput").oninput = () => renderProblemDrawer();
  const btnToggleAllFam = document.getElementById("btnToggleAllFam");
  if (btnToggleAllFam) {
    btnToggleAllFam.onclick = () => {
      const allOpen = FAMILIES.length > 0 && FAMILIES.every(f => !famCollapsed[f.id]);
      FAMILIES.forEach(f => { famCollapsed[f.id] = allOpen; });
      renderProblemDrawer();
    };
  }
  document.getElementById("btnBackProb").onclick = () => {
    const prev = state.probHistory.pop();
    if (prev) switchProblem(prev.probId, -1, false);
  };
  document.getElementById("btnPredict").onclick = () => { state.predictEnabled = !state.predictEnabled; saveState(); renderHeader(); toast(state.predictEnabled ? "🔮 已开启：提问将自动附带预判追问 + 同级兄弟题" : "已关闭预判+逆推"); };
  document.getElementById("btnPin").onclick = () => { state.pinned = !state.pinned; saveState(); renderBoard(false); };
  document.getElementById("btnOnlyMain").onclick = () => {
    if (!state.onlyMain) { state.lastActivePath = [...state.activePath]; state.activePath = []; state.onlyMain = true; }
    else { state.activePath = state.lastActivePath && state.lastActivePath.length ? [...state.lastActivePath] : []; state.onlyMain = false; }
    saveState(); renderBoard(false);
  };
  document.getElementById("btnCheat").onclick = () => { renderCheatSheet(null); document.getElementById("cheatDrawer").classList.add("open"); };
  document.getElementById("btnCloseCheat").onclick = () => document.getElementById("cheatDrawer").classList.remove("open");
  document.getElementById("cheatDrawer").onclick = e => { if (Date.now() - lastResizeEndAt < 250) return; if (e.target.id === "cheatDrawer") e.target.classList.remove("open"); };

  document.getElementById("btnWeak").onclick = () => { renderWeakDrawer(); document.getElementById("weakDrawer").classList.add("open"); };
  document.getElementById("btnCloseWeak").onclick = () => document.getElementById("weakDrawer").classList.remove("open");
  document.getElementById("weakDrawer").onclick = e => { if (Date.now() - lastResizeEndAt < 250) return; if (e.target.id === "weakDrawer") e.target.classList.remove("open"); };
  document.getElementById("btnCopyWeakPrompt").onclick = async () => {
    showStatus("weakStatus", await copyText(buildWeaknessPrompt()) ? "✅ 已复制薄弱点诊断提示词！" : "复制失败", "ok");
  };
  document.getElementById("btnAskWeakGemini").onclick = async () => {
    let mode = preferredDirectMode();
    if (mode === "none") {
      showStatus("weakStatus", "🔌 正在探测网页版插件连接…", "ok");
      await probeBridge(800);
      mode = preferredDirectMode();
    }
    if (mode === "none") { showStatus("weakStatus", bridgeDisconnectHint(), "warn"); return; }
    showStatus("weakStatus", "⏳ 正在请 Gemini 诊断你的薄弱点…", "ok");
    try {
      const ans = mode === "web"
        ? await askGeminiWeb(buildWeaknessPrompt(), msg => showStatus("weakStatus", msg, "ok"))
        : await callGeminiApi(buildWeaknessPrompt());
      state.weakDiagAnswer = ans; saveState(); renderWeakDrawer();
      showStatus("weakStatus", "✅ 薄弱点诊断已生成！", "ok");
    } catch (err) {
      showStatus("weakStatus", "⚠️ 诊断失败：" + err.message, "err");
    }
  };

  document.getElementById("btnBasket").onclick = () => { renderBasketDrawer(); document.getElementById("basketDrawer").classList.add("open"); };
  document.getElementById("btnCloseBasket").onclick = () => document.getElementById("basketDrawer").classList.remove("open");
  document.getElementById("basketDrawer").onclick = e => { if (Date.now() - lastResizeEndAt < 250) return; if (e.target.id === "basketDrawer") e.target.classList.remove("open"); };
  document.getElementById("btnCopyPrompt").onclick = async () => showStatus("basketStatus", await copyText(buildPackPrompt()) ? "✅ 已复制锚点提示词！" : "复制失败", "ok");
  document.getElementById("btnAutoInsert").onclick = () => {
    const res = parseAndAutoInsert(document.getElementById("pasteReplyInput").value);
    showStatus("pasteStatus", res.count ? `✅ 已按锚点回插 ${res.count} 段` : "未匹配到锚点", res.count ? "ok" : "warn");
  };

  document.getElementById("btnBridge").onclick = () => { pingBridge(); updateBridgeUI(); document.getElementById("bridgeModal").classList.add("open"); };
  document.getElementById("btnCloseBridge").onclick = () => document.getElementById("bridgeModal").classList.remove("open");
  document.getElementById("bridgeModal").onclick = e => { if (e.target.id === "bridgeModal") e.target.classList.remove("open"); };
  document.getElementById("btnPingBridge").onclick = () => { pingBridge(); setTimeout(updateBridgeUI, 350); toast("已重发检测信号"); };

  document.getElementById("btnApi").onclick = () => {
    document.getElementById("apiKeyInput").value = localStorage.getItem(API_KEY_STORE) || "";
    document.getElementById("apiModelSelect").value = localStorage.getItem(API_MODEL_STORE) || "gemini-2.5-flash";
    document.getElementById("apiModal").classList.add("open");
  };
  document.getElementById("btnCloseApi").onclick = () => document.getElementById("apiModal").classList.remove("open");
  document.getElementById("apiModal").onclick = e => { if (e.target.id === "apiModal") e.target.classList.remove("open"); };
  const btnCloseFigZoom = document.getElementById("btnCloseFigZoom");
  if (btnCloseFigZoom) btnCloseFigZoom.onclick = () => document.getElementById("figZoomModal").classList.remove("open");
  const figZoomModal = document.getElementById("figZoomModal");
  if (figZoomModal) figZoomModal.onclick = e => { if (e.target.id === "figZoomModal") e.target.classList.remove("open"); };
  const btnFigZoomTheme = document.getElementById("btnFigZoomTheme");
  if (btnFigZoomTheme) btnFigZoomTheme.onclick = () => {
    if (zoomState.mode !== "fig") return;
    state.figDark = !state.figDark; saveState();
    const stg = document.getElementById("figZoomStage");
    if (stg) stg.className = `fig-zoom-stage ${state.figDark ? "is-dark" : ""}`;
    renderBoard(false);
  };
  const btnFigZoomOut = document.getElementById("btnFigZoomOut");
  if (btnFigZoomOut) btnFigZoomOut.onclick = () => { zoomState.scale = Math.max(80, zoomState.scale - 20); applyZoomScale(); };
  const btnFigZoomIn = document.getElementById("btnFigZoomIn");
  if (btnFigZoomIn) btnFigZoomIn.onclick = () => { zoomState.scale = Math.min(220, zoomState.scale + 20); applyZoomScale(); };
  document.getElementById("btnSaveApi").onclick = () => {
    const k = document.getElementById("apiKeyInput").value.trim();
    if (k) localStorage.setItem(API_KEY_STORE, k); else localStorage.removeItem(API_KEY_STORE);
    localStorage.setItem(API_MODEL_STORE, document.getElementById("apiModelSelect").value);
    showStatus("apiStatus", k ? "✅ 已保存到本机浏览器。" : "已清空密钥。", "ok");
  };

  document.getElementById("btnReset").onclick = () => {
    if (!confirm("重置本章黑板的全部提问、划词与薄弱点记录吗？")) return;
    state = defaultState(); activeComposer = null; nodeLiveStatus.clear(); saveState(); renderBoard(false); toast("已重置");
  };

  const boardScroll = document.getElementById("boardScroll");
  boardScroll.addEventListener("wheel", e => { if (e.shiftKey && Math.abs(e.deltaY) > 0) { boardScroll.scrollLeft += e.deltaY; e.preventDefault(); } }, { passive: false });
  boardScroll.addEventListener("scroll", () => { hideSelPop(); scheduleConnectors(); }, { passive: true });
  document.getElementById("boardTrack").addEventListener("scroll", () => { hideSelPop(); scheduleConnectors(); }, { capture: true, passive: true });
  window.addEventListener("resize", scheduleConnectors);

  // Initial paint & multi-stage bridge handshake (plus reconnect on tab focus)
  initDrawerResizers();
  renderBoard(false);
  updateBridgeUI();
  pingBridge();
  setTimeout(pingBridge, 500);
  setTimeout(pingBridge, 1500);
  setTimeout(pingBridge, 3500);
  window.addEventListener("focus", pingBridge);
  document.addEventListener("visibilitychange", () => { if (!document.hidden) pingBridge(); });
})();
