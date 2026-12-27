/* V4.1 参数化分步画图引擎（遵守 AGENTS.md §1.5：AI 只输出轻量化 JSON 参数，前端生成交互式暗黑板 SVG）
 * 100% 离线，挂载于 window.RouteADiagramEngine（禁止 type="module"）
 * 支持四类核心理工作图类型：
 *   1) optics_ray    — 应用光学/物理光学：光轴、凸/凹透镜、球/平面镜、光阑、物/像、特征光线与辅助标注
 *   2) circuit_flow  — 模电/电工学：栅格化电路图（电阻、电容、电感、二极管、BJT、运放、受控源、电源、地、端口、电流箭头）
 *   3) waveform_plot — 模电/信号：正弦、半波/全波整流、方波、三角波、指数充放电、滞回曲线、折线及阈值线
 *   4) vector_field  — 电磁场/大物/数理：坐标轴、点、矢量箭头、虚线投影、圆/弧、角度标注
 */
(() => {
  const NS = "http://www.w3.org/2000/svg";
  const PALETTE = {
    cyan: "#4ad4f7",
    pink: "#ff6b9d",
    gold: "#f4b942",
    emerald: "#3ee0a8",
    violet: "#b794f6",
    ivory: "#e9eff7",
    muted: "#7f96b2",
    axis: "#6c84a3"
  };

  function resolveColor(c, fallback = PALETTE.cyan) {
    if (!c) return fallback;
    const key = String(c).trim().toLowerCase();
    return PALETTE[key] || c;
  }

  function el(tag, attrs = {}, parent = null) {
    const node = document.createElementNS(NS, tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (v === null || v === undefined) continue;
      node.setAttribute(k, String(v));
    }
    if (parent) parent.appendChild(node);
    return node;
  }

  function cleanMathLabel(txt) {
    let s = String(txt ?? "").replace(/\$/g, "");
    const greek = {
      alpha: "α", beta: "β", gamma: "γ", delta: "δ", epsilon: "ε", varepsilon: "ε",
      zeta: "ζ", eta: "η", theta: "θ", lambda: "λ", mu: "μ", nu: "ν", pi: "π",
      rho: "ρ", sigma: "σ", tau: "τ", phi: "φ", varphi: "φ", psi: "ψ", omega: "ω",
      Delta: "Δ", Omega: "Ω", Phi: "Φ", Psi: "Ψ", Sigma: "Σ", nabla: "∇", partial: "∂",
      infty: "∞", times: "×", cdot: "·", pm: "±", circ: "°", prime: "′"
    };
    s = s.replace(/\\(?:boldsymbol|mathbf|vec|bm)\{([^{}]+)\}/g, "$1⃗");
    s = s.replace(/\\(?:mathrm|text)\{([^{}]+)\}/g, "$1");
    s = s.replace(/\\([a-zA-Z]+)/g, (_, name) => greek[name] || name);
    return s.replace(/[{}]/g, "").trim();
  }

  function finiteNum(val, fallback) {
    const n = Number(val);
    return Number.isFinite(n) ? n : fallback;
  }

  function finiteRange(arr, defMin, defMax) {
    let a = finiteNum(Array.isArray(arr) ? arr[0] : undefined, defMin);
    let b = finiteNum(Array.isArray(arr) ? arr[1] : undefined, defMax);
    if (a === b) { a = defMin; b = defMax; }
    return a < b ? [a, b] : [b, a];
  }

  function textEl(x, y, txt, attrs = {}, parent = null) {
    const t = el("text", Object.assign({
      x: finiteNum(x, 0).toFixed(1),
      y: finiteNum(y, 0).toFixed(1),
      fill: PALETTE.ivory,
      "font-size": 13,
      "font-family": '"PingFang SC","Microsoft YaHei",system-ui,sans-serif',
      stroke: "#070e18",
      "stroke-width": 3.2,
      "stroke-linejoin": "round",
      "paint-order": "stroke"
    }, attrs), parent);
    t.textContent = cleanMathLabel(txt);
    return t;
  }

  function ensureDefs(svg, uid) {
    const defs = el("defs", {}, svg);
    Object.entries(PALETTE).forEach(([name, hex]) => {
      const m = el("marker", {
        id: `${uid}_arr_${name}`,
        viewBox: "0 0 10 10",
        refX: "8.2",
        refY: "5",
        markerWidth: "8",
        markerHeight: "8",
        markerUnits: "userSpaceOnUse",
        orient: "auto-start-reverse"
      }, defs);
      el("path", { d: "M 1 1.4 L 8.8 5 L 1 8.6 z", fill: hex }, m);
    });
    const mMid = el("marker", {
      id: `${uid}_arr_mid`,
      viewBox: "0 0 10 10",
      refX: "6",
      refY: "5",
      markerWidth: "8",
      markerHeight: "8",
      markerUnits: "userSpaceOnUse",
      orient: "auto"
    }, defs);
    el("path", { d: "M 1 1.6 L 8.6 5 L 1 8.4 z", fill: "context-stroke" }, mMid);
    const glow = el("filter", { id: `${uid}_glow`, x: "-20%", y: "-20%", width: "140%", height: "140%" }, defs);
    el("feGaussianBlur", { stdDeviation: "1.6", result: "b" }, glow);
    const mg = el("feMerge", {}, glow);
    el("feMergeNode", { in: "b" }, mg);
    el("feMergeNode", { in: "SourceGraphic" }, mg);
  }

  function arrowMarkerId(uid, color) {
    const key = String(color || "cyan").trim().toLowerCase();
    return PALETTE[key] ? `url(#${uid}_arr_${key})` : `url(#${uid}_arr_cyan)`;
  }

  function escapeHtml(s) {
    return String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  }

  /* Tolerant JSON parser + strict validator for AI-generated draw specs */
  const VALID_TYPES = new Set(["optics_ray", "circuit_flow", "waveform_plot", "vector_field"]);

  function stripJsonComments(src) {
    let out = "", inStr = false, esc = false;
    for (let i = 0; i < src.length; i++) {
      const ch = src[i];
      if (inStr) {
        out += ch;
        if (esc) esc = false;
        else if (ch === "\\") esc = true;
        else if (ch === '"') inStr = false;
      } else {
        if (ch === '"') { inStr = true; out += ch; }
        else if (ch === "/" && src[i + 1] === "/") {
          while (i < src.length && src[i] !== "\n") i++;
          out += "\n";
        } else out += ch;
      }
    }
    return out;
  }

  function parseDrawSpec(input) {
    if (input && typeof input === "object" && !Array.isArray(input)) {
      const t = String(input.type || "").trim().toLowerCase();
      if (!VALID_TYPES.has(t)) return { ok: false, error: `不支持的图种：${t || "未指定"}`, raw: JSON.stringify(input).slice(0, 400) };
      return { ok: true, spec: input };
    }
    let raw = String(input || "").trim();
    if (!raw) return { ok: false, error: "空的画图指令", raw: "" };
    raw = raw.replace(/^```(?:json|JSON)?\s*/gm, "").replace(/```\s*$/gm, "").trim();
    const firstBrace = raw.indexOf("{");
    const lastBrace = raw.lastIndexOf("}");
    if (firstBrace >= 0 && lastBrace > firstBrace) {
      raw = raw.slice(firstBrace, lastBrace + 1);
    }
    const cleaned = stripJsonComments(raw).replace(/,\s*([}\]])/g, "$1");
    try {
      const obj = JSON.parse(cleaned);
      if (!obj || typeof obj !== "object" || Array.isArray(obj)) {
        throw new Error("JSON 根节点必须是普通对象");
      }
      const t = String(obj.type || "").trim().toLowerCase();
      if (!VALID_TYPES.has(t)) {
        throw new Error(`未知画图类型 "${obj.type || ""}"（仅支持 vector_field/optics_ray/circuit_flow/waveform_plot）`);
      }
      return { ok: true, spec: obj };
    } catch (err) {
      return { ok: false, error: err.message || "JSON 解析失败", raw: String(input || "") };
    }
  }

  function collectSteps(spec) {
    const set = new Set();
    const scan = arr => {
      if (!Array.isArray(arr)) return;
      arr.forEach(item => {
        const s = Number(item && item.step);
        if (Number.isFinite(s) && s >= 1) set.add(Math.floor(s));
      });
    };
    scan(spec.elements);
    scan(spec.rays);
    scan(spec.components);
    scan(spec.wires);
    scan(spec.waves);
    scan(spec.thresholds);
    scan(spec.regions);
    scan(spec.vectors);
    scan(spec.radials);
    scan(spec.curves);
    scan(spec.points);
    scan(spec.projections);
    scan(spec.circles);
    scan(spec.arcs);
    scan(spec.angles);
    scan(spec.annotations);
    scan(spec.dim_lines);
    if (Array.isArray(spec.steps)) {
      spec.steps.forEach((st, i) => {
        const n = Number(st && st.step) || (i + 1);
        set.add(Math.floor(n));
      });
    }
    const sorted = Array.from(set).sort((a, b) => a - b);
    return sorted.length ? sorted : [1];
  }

  function stepNoteText(spec, stepNum) {
    if (Array.isArray(spec.steps)) {
      const hit = spec.steps.find((s, i) => (Number(s && s.step) || (i + 1)) === stepNum);
      if (hit) return typeof hit === "string" ? hit : (hit.note || hit.label || hit.title || "");
    }
    return "";
  }

  function visAttrs(itemStep, curStep) {
    const s = Math.max(1, Number(itemStep) || 1);
    if (s > curStep) return { show: false, active: false };
    return { show: true, active: s === curStep };
  }

  function styleFor(active, baseColor, baseWidth = 2) {
    return {
      stroke: resolveColor(baseColor),
      "stroke-width": active ? baseWidth + 0.8 : baseWidth,
      opacity: active ? 1 : 0.72
    };
  }

  /* =================================================================
   * 1) optics_ray — 共轴光学系统 / 透镜 / 反射镜 / 光阑 / 特征光线
   * ================================================================= */
  function drawOpticsRay(svg, spec, curStep, uid) {
    const W = 580, H = 285;
    svg.setAttribute("viewBox", `0 0 ${W} ${H}`);

    const [xMin, xMax] = finiteRange(spec.xRange, -10, 10);
    const [yMin, yMax] = finiteRange(spec.yRange, -4.6, 4.6);
    const padX = 36, padY = 26;
    const sx = x => padX + ((finiteNum(x, 0) - xMin) / Math.max(1e-6, xMax - xMin)) * (W - padX * 2);
    const sy = y => H - padY - ((finiteNum(y, 0) - yMin) / Math.max(1e-6, yMax - yMin)) * (H - padY * 2);

    // Optical axis (always visible)
    const ay = sy(0);
    el("line", { x1: 18, y1: ay, x2: W - 18, y2: ay, stroke: PALETTE.axis, "stroke-width": 1.3, "stroke-dasharray": "6,4" }, svg);
    textEl(W - 22, ay + 15, spec.axisLabel || "光轴", { fill: PALETTE.muted, "font-size": 10.5, "text-anchor": "end" }, svg);

    const elements = (Array.isArray(spec.elements) ? spec.elements : []).slice(0, 60);
    const primaryLens = elements.find(e => e && ["lens_pos", "lens_neg"].includes(e.type));

    elements.forEach(item => {
      const v = visAttrs(item.step, curStep);
      if (!v.show) return;
      const g = el("g", { opacity: v.active ? 1 : 0.78 }, svg);
      if (v.active) g.setAttribute("filter", `url(#${uid}_glow)`);
      const x = sx(Number(item.x ?? 0));
      const h = Math.abs(sy(0) - sy(Number(item.h ?? item.height ?? 3.2)));
      const yTop = ay - h, yBot = ay + h;
      const col = resolveColor(item.color, PALETTE.cyan);

      if (item.type === "lens_pos" || item.type === "lens_neg") {
        el("line", { x1: x, y1: yTop, x2: x, y2: yBot, stroke: col, "stroke-width": v.active ? 3 : 2.3 }, g);
        const dir = item.type === "lens_pos" ? 1 : -1;
        // Top arrow head
        el("path", { d: `M ${x - 7} ${yTop + 9 * dir} L ${x} ${yTop} L ${x + 7} ${yTop + 9 * dir}`, fill: "none", stroke: col, "stroke-width": 2 }, g);
        // Bottom arrow head
        el("path", { d: `M ${x - 7} ${yBot - 9 * dir} L ${x} ${yBot} L ${x + 7} ${yBot - 9 * dir}`, fill: "none", stroke: col, "stroke-width": 2 }, g);
        if (item.label) textEl(x, yTop - 7, item.label, { fill: col, "text-anchor": "middle", "font-weight": 600 }, g);
        // Draw focal points if f provided
        const fVal = Number(item.f ?? item.focal);
        if (Number.isFinite(fVal) && fVal !== 0) {
          const f1 = sx(Number(item.x ?? 0) - Math.abs(fVal));
          const f2 = sx(Number(item.x ?? 0) + Math.abs(fVal));
          [[f1, item.type === "lens_pos" ? "F" : "F'"], [f2, item.type === "lens_pos" ? "F'" : "F"]].forEach(([fx, flbl]) => {
            el("circle", { cx: fx, cy: ay, r: 3.3, fill: PALETTE.gold }, g);
            textEl(fx, ay + 16, flbl, { fill: PALETTE.gold, "text-anchor": "middle", "font-size": 11 }, g);
          });
        }
      } else if (item.type === "plane_mirror") {
        el("line", { x1: x, y1: yTop, x2: x, y2: yBot, stroke: col, "stroke-width": 2.8 }, g);
        const hatchSide = item.facing === "right" ? -1 : 1;
        for (let yy = yTop + 6; yy < yBot; yy += 12) {
          el("line", { x1: x, y1: yy, x2: x + 8 * hatchSide, y2: yy + 7, stroke: col, "stroke-width": 1.2, opacity: 0.7 }, g);
        }
        if (item.label) textEl(x, yTop - 7, item.label, { fill: col, "text-anchor": "middle" }, g);
      } else if (item.type === "mirror_concave" || item.type === "mirror_convex") {
        const bend = item.type === "mirror_concave" ? 18 : -18;
        el("path", { d: `M ${x} ${yTop} Q ${x + bend} ${ay} ${x} ${yBot}`, fill: "none", stroke: col, "stroke-width": 2.8 }, g);
        for (let i = 1; i < 9; i++) {
          const t = i / 9;
          const qx = (1 - t) * (1 - t) * x + 2 * (1 - t) * t * (x + bend) + t * t * x;
          const qy = (1 - t) * (1 - t) * yTop + 2 * (1 - t) * t * ay + t * t * yBot;
          el("line", { x1: qx, y1: qy, x2: qx + 8, y2: qy + 5, stroke: col, "stroke-width": 1.1, opacity: 0.65 }, g);
        }
        if (item.label) textEl(x, yTop - 7, item.label, { fill: col, "text-anchor": "middle" }, g);
      } else if (item.type === "aperture") {
        const gapH = Math.abs(sy(0) - sy(Number(item.radius ?? 1.4)));
        el("line", { x1: x, y1: ay - h, x2: x, y2: ay - gapH, stroke: PALETTE.gold, "stroke-width": 3.5 }, g);
        el("line", { x1: x, y1: ay + gapH, x2: x, y2: ay + h, stroke: PALETTE.gold, "stroke-width": 3.5 }, g);
        el("line", { x1: x - 7, y1: ay - gapH, x2: x + 7, y2: ay - gapH, stroke: PALETTE.gold, "stroke-width": 2.2 }, g);
        el("line", { x1: x - 7, y1: ay + gapH, x2: x + 7, y2: ay + gapH, stroke: PALETTE.gold, "stroke-width": 2.2 }, g);
        if (item.label) textEl(x, ay - h - 7, item.label, { fill: PALETTE.gold, "text-anchor": "middle", "font-size": 11 }, g);
      } else if (item.type === "object" || item.type === "image") {
        const isImg = item.type === "image";
        const c = resolveColor(item.color, isImg ? PALETTE.emerald : PALETTE.pink);
        const yTip = sy(Number(item.y ?? (isImg ? -2 : 2)));
        el("line", {
          x1: x, y1: ay, x2: x, y2: yTip,
          stroke: c, "stroke-width": v.active ? 3 : 2.3,
          "stroke-dasharray": item.dashed || item.virtual ? "5,4" : null,
          "marker-end": arrowMarkerId(uid, item.color || (isImg ? "emerald" : "pink"))
        }, g);
        const yLbl = yTip < ay ? yTip - 9 : yTip + 16;
        if (item.label) textEl(x, yLbl, item.label, { fill: c, "text-anchor": "middle", "font-weight": 700 }, g);
      } else if (item.type === "point" || item.type === "focus") {
        const py = sy(Number(item.y ?? 0));
        const c = resolveColor(item.color, PALETTE.gold);
        el("circle", { cx: x, cy: py, r: 3.6, fill: c }, g);
        if (item.label) textEl(x, py + (py >= ay ? 16 : -9), item.label, { fill: c, "text-anchor": "middle", "font-size": 11 }, g);
      }
    });

    // Rays
    const objEl = elements.find(e => e.type === "object");
    const rays = Array.isArray(spec.rays) ? spec.rays : [];
    rays.forEach(ray => {
      const v = visAttrs(ray.step, curStep);
      if (!v.show) return;
      const colName = ray.color || "cyan";
      const col = resolveColor(colName, PALETTE.cyan);
      let pts = [];

      if (Array.isArray(ray.points) && ray.points.length >= 2) {
        pts = ray.points.map(p => [sx(p[0]), sy(p[1])]);
      } else if (objEl && primaryLens && ray.mode) {
        const ox = Number(objEl.x ?? -6), oy = Number(objEl.y ?? 2);
        const lx = Number(primaryLens.x ?? 0), f = Number(primaryLens.f ?? 3);
        const isPos = primaryLens.type === "lens_pos";
        if (ray.mode === "parallel_then_focus") {
          const xEnd = xMax - 0.5;
          const slope = isPos ? (-oy / f) : (oy / Math.abs(f));
          pts = [[sx(ox), sy(oy)], [sx(lx), sy(oy)], [sx(xEnd), sy(oy + slope * (xEnd - lx))]];
        } else if (ray.mode === "through_center") {
          const xEnd = xMax - 0.5;
          const slope = oy / (ox - lx);
          pts = [[sx(ox), sy(oy)], [sx(lx), sy(0)], [sx(xEnd), sy(slope * (xEnd - lx))]];
        } else if (ray.mode === "focus_then_parallel" && f !== 0) {
          const fx = isPos ? lx - f : lx + Math.abs(f);
          const slope = (0 - oy) / (fx - ox);
          const ly = oy + slope * (lx - ox);
          pts = [[sx(ox), sy(oy)], [sx(lx), sy(ly)], [sx(xMax - 0.5), sy(ly)]];
        }
      }
      if (pts.length < 2) return;
      const d = pts.map((p, i) => `${i === 0 ? "M" : "L"} ${p[0].toFixed(1)} ${p[1].toFixed(1)}`).join(" ");
      const path = el("path", {
        d, fill: "none", stroke: col,
        "stroke-width": v.active ? 2.6 : 1.9,
        "stroke-dasharray": ray.dashed ? "6,4" : null,
        opacity: v.active ? 1 : 0.72,
        "marker-mid": `url(#${uid}_arr_mid)`,
        "marker-end": arrowMarkerId(uid, colName)
      }, svg);
      if (v.active) path.setAttribute("filter", `url(#${uid}_glow)`);
      if (ray.label) {
        const p0 = pts[0], p1 = pts[1];
        const lx = p0[0] + (p1[0] - p0[0]) * 0.42;
        const ly = p0[1] + (p1[1] - p0[1]) * 0.42 + (ray.mode === "through_center" ? 16 : -9);
        textEl(lx, ly, ray.label, { fill: col, "font-size": 11.5, "text-anchor": "middle" }, svg);
      }
    });

    // Optional dimension lines & annotations
    (spec.dim_lines || []).forEach(dm => {
      const v = visAttrs(dm.step, curStep);
      if (!v.show) return;
      const x1 = sx(dm.x1), y1 = sy(dm.y1), x2 = sx(dm.x2), y2 = sy(dm.y2);
      const col = resolveColor(dm.color, PALETTE.gold);
      el("line", {
        x1, y1, x2, y2, stroke: col, "stroke-width": 1.3,
        "marker-start": arrowMarkerId(uid, dm.color || "gold"),
        "marker-end": arrowMarkerId(uid, dm.color || "gold")
      }, svg);
      if (dm.label) textEl((x1 + x2) / 2, (y1 + y2) / 2 - 5, dm.label, { fill: col, "text-anchor": "middle", "font-size": 11 }, svg);
    });
    (spec.annotations || []).forEach(an => {
      const v = visAttrs(an.step, curStep);
      if (!v.show) return;
      textEl(sx(an.x), sy(an.y), an.text, { fill: resolveColor(an.color, PALETTE.ivory), "font-size": 11, "text-anchor": an.align || "middle" }, svg);
    });
  }

  /* =================================================================
   * 2) circuit_flow — 栅格化模拟电路 / 交流微变等效电路
   * ================================================================= */
  function drawCircuitFlow(svg, spec, curStep, uid) {
    const W = 580, H = 285;
    svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
    const cols = Math.max(2, Math.min(18, Math.round(finiteNum(spec.cols, 6))));
    const rows = Math.max(1, Math.min(10, Math.round(finiteNum(spec.rows, 3))));
    const gx = c => 58 + (finiteNum(c, 0) / cols) * (W - 116);
    const gy = r => 52 + (finiteNum(r, 0) / rows) * (H - 104);

    // Subtle faint grid dots for orientation
    for (let c = 0; c <= cols; c++) {
      for (let r = 0; r <= rows; r++) {
        el("circle", { cx: gx(c), cy: gy(r), r: 1.2, fill: "rgba(141,162,190,0.18)" }, svg);
      }
    }

    const items = [...(Array.isArray(spec.wires) ? spec.wires.slice(0, 80).map(w => Object.assign({ type: "wire" }, w)) : []),
                   ...(Array.isArray(spec.components) ? spec.components.slice(0, 80) : [])];

    items.forEach(item => {
      const v = visAttrs(item.step, curStep);
      if (!v.show) return;
      const from = item.from || [0, 0];
      const to = item.to || from;
      const x1 = gx(from[0]), y1 = gy(from[1]);
      const x2 = gx(to[0]), y2 = gy(to[1]);
      const mx = (x1 + x2) / 2, my = (y1 + y2) / 2;
      const ang = Math.atan2(y2 - y1, x2 - x1);
      const len = Math.hypot(x2 - x1, y2 - y1);
      const colName = item.color || (v.active ? "cyan" : "ivory");
      const col = resolveColor(colName, PALETTE.ivory);
      const g = el("g", { opacity: v.active ? 1 : 0.78 }, svg);
      if (v.active && item.type !== "wire") g.setAttribute("filter", `url(#${uid}_glow)`);

      const t = String(item.type || "wire").toLowerCase();
      if (t === "wire") {
        el("line", { x1, y1, x2, y2, stroke: resolveColor(item.color, PALETTE.muted), "stroke-width": v.active ? 2.4 : 1.7, "stroke-dasharray": item.dashed ? "5,4" : null }, g);
        if (item.dot) {
          el("circle", { cx: x1, cy: y1, r: 3, fill: col }, g);
          el("circle", { cx: x2, cy: y2, r: 3, fill: col }, g);
        }
      } else if (t === "resistor") {
        const bw = Math.min(44, Math.max(24, len * 0.48)), bh = 14;
        const local = el("g", { transform: `translate(${mx},${my}) rotate(${ang * 180 / Math.PI})` }, g);
        el("line", { x1: -len / 2, y1: 0, x2: -bw / 2, y2: 0, stroke: col, "stroke-width": 1.8 }, local);
        el("rect", { x: -bw / 2, y: -bh / 2, width: bw, height: bh, rx: 2, fill: "#0a121e", stroke: col, "stroke-width": v.active ? 2.4 : 1.9 }, local);
        el("line", { x1: bw / 2, y1: 0, x2: len / 2, y2: 0, stroke: col, "stroke-width": 1.8 }, local);
      } else if (t === "capacitor") {
        const gap = 8, ph = 20;
        const local = el("g", { transform: `translate(${mx},${my}) rotate(${ang * 180 / Math.PI})` }, g);
        el("line", { x1: -len / 2, y1: 0, x2: -gap / 2, y2: 0, stroke: col, "stroke-width": 1.8 }, local);
        el("line", { x1: -gap / 2, y1: -ph / 2, x2: -gap / 2, y2: ph / 2, stroke: col, "stroke-width": 2.4 }, local);
        el("line", { x1: gap / 2, y1: -ph / 2, x2: gap / 2, y2: ph / 2, stroke: col, "stroke-width": 2.4 }, local);
        el("line", { x1: gap / 2, y1: 0, x2: len / 2, y2: 0, stroke: col, "stroke-width": 1.8 }, local);
      } else if (t === "inductor") {
        const bw = 42;
        const local = el("g", { transform: `translate(${mx},${my}) rotate(${ang * 180 / Math.PI})` }, g);
        el("line", { x1: -len / 2, y1: 0, x2: -bw / 2, y2: 0, stroke: col, "stroke-width": 1.8 }, local);
        el("path", { d: `M ${-bw / 2} 0 a 7 7 0 0 1 14 0 a 7 7 0 0 1 14 0 a 7 7 0 0 1 14 0`, fill: "none", stroke: col, "stroke-width": 2 }, local);
        el("line", { x1: bw / 2, y1: 0, x2: len / 2, y2: 0, stroke: col, "stroke-width": 1.8 }, local);
      } else if (t === "open") {
        const gap = 14;
        const local = el("g", { transform: `translate(${mx},${my}) rotate(${ang * 180 / Math.PI})` }, g);
        el("line", { x1: -len / 2, y1: 0, x2: -gap / 2, y2: 0, stroke: col, "stroke-width": 1.8 }, local);
        el("circle", { cx: -gap / 2, cy: 0, r: 3, fill: "#0a121e", stroke: col, "stroke-width": 1.8 }, local);
        el("circle", { cx: gap / 2, cy: 0, r: 3, fill: "#0a121e", stroke: col, "stroke-width": 1.8 }, local);
        el("line", { x1: gap / 2, y1: 0, x2: len / 2, y2: 0, stroke: col, "stroke-width": 1.8 }, local);
      } else if (t === "diode") {
        const local = el("g", { transform: `translate(${mx},${my}) rotate(${ang * 180 / Math.PI})` }, g);
        el("line", { x1: -len / 2, y1: 0, x2: -10, y2: 0, stroke: col, "stroke-width": 1.8 }, local);
        el("polygon", { points: "-10,-10 10,0 -10,10", fill: "rgba(74,212,247,0.16)", stroke: col, "stroke-width": 2 }, local);
        el("line", { x1: 10, y1: -11, x2: 10, y2: 11, stroke: col, "stroke-width": 2.4 }, local);
        el("line", { x1: 10, y1: 0, x2: len / 2, y2: 0, stroke: col, "stroke-width": 1.8 }, local);
      } else if (t === "vsource" || t === "isource") {
        const r = 16;
        const local = el("g", { transform: `translate(${mx},${my}) rotate(${ang * 180 / Math.PI})` }, g);
        el("line", { x1: -len / 2, y1: 0, x2: -r, y2: 0, stroke: col, "stroke-width": 1.8 }, local);
        el("circle", { cx: 0, cy: 0, r, fill: "#0a121e", stroke: col, "stroke-width": 2 }, local);
        if (t === "vsource") {
          textEl(-5, 4, "+", { fill: col, "font-size": 12, "text-anchor": "middle", transform: `rotate(${-ang * 180 / Math.PI} -5 0)` }, local);
          textEl(5, 4, "−", { fill: col, "font-size": 12, "text-anchor": "middle", transform: `rotate(${-ang * 180 / Math.PI} 5 0)` }, local);
        } else {
          el("line", { x1: -8, y1: 0, x2: 8, y2: 0, stroke: col, "stroke-width": 2, "marker-end": arrowMarkerId(uid, colName) }, local);
        }
        el("line", { x1: r, y1: 0, x2: len / 2, y2: 0, stroke: col, "stroke-width": 1.8 }, local);
      } else if (t === "cccs") {
        const r = 17;
        const local = el("g", { transform: `translate(${mx},${my}) rotate(${ang * 180 / Math.PI})` }, g);
        el("line", { x1: -len / 2, y1: 0, x2: -r, y2: 0, stroke: col, "stroke-width": 1.8 }, local);
        el("polygon", { points: `0,${-r} ${r},0 0,${r} ${-r},0`, fill: "#0a121e", stroke: col, "stroke-width": 2 }, local);
        el("line", { x1: -8, y1: 0, x2: 7, y2: 0, stroke: col, "stroke-width": 2, "marker-end": arrowMarkerId(uid, colName) }, local);
        el("line", { x1: r, y1: 0, x2: len / 2, y2: 0, stroke: col, "stroke-width": 1.8 }, local);
      } else if (t === "bjt_npn" || t === "bjt_pnp") {
        const c = el("g", { transform: `translate(${x1},${y1})` }, g);
        el("circle", { cx: 0, cy: 0, r: 24, fill: "rgba(74,212,247,0.06)", stroke: col, "stroke-width": 1.4, "stroke-dasharray": "3,3" }, c);
        el("line", { x1: -24, y1: 0, x2: -6, y2: 0, stroke: col, "stroke-width": 2 }, c); // Base lead
        el("line", { x1: -6, y1: -14, x2: -6, y2: 14, stroke: col, "stroke-width": 3 }, c); // Base bar
        el("line", { x1: -6, y1: -6, x2: 14, y2: -20, stroke: col, "stroke-width": 2 }, c); // Collector
        el("line", { x1: -6, y1: 6, x2: 14, y2: 20, stroke: col, "stroke-width": 2, "marker-end": t === "bjt_npn" ? arrowMarkerId(uid, colName) : null }, c); // Emitter
        if (t === "bjt_pnp") el("line", { x1: 12, y1: 18, x2: -4, y2: 7, stroke: col, "stroke-width": 2, "marker-end": arrowMarkerId(uid, colName) }, c);
        textEl(-26, -6, "B", { fill: PALETTE.muted, "font-size": 10 }, c);
        textEl(17, -18, "C", { fill: PALETTE.muted, "font-size": 10 }, c);
        textEl(17, 22, "E", { fill: PALETTE.muted, "font-size": 10 }, c);
      } else if (t === "opamp") {
        const c = el("g", { transform: `translate(${x1},${y1})` }, g);
        el("polygon", { points: "-22,-26 28,0 -22,26", fill: "#0a121e", stroke: col, "stroke-width": 2.2 }, c);
        textEl(-15, -7, "−", { fill: PALETTE.pink, "font-size": 13, "font-weight": 700 }, c);
        textEl(-15, 13, "+", { fill: PALETTE.emerald, "font-size": 13, "font-weight": 700 }, c);
      } else if (t === "ground") {
        el("line", { x1, y1, x2: x1, y2: y1 + 10, stroke: col, "stroke-width": 1.8 }, g);
        el("line", { x1: x1 - 12, y1: y1 + 10, x2: x1 + 12, y2: y1 + 10, stroke: col, "stroke-width": 2 }, g);
        el("line", { x1: x1 - 8, y1: y1 + 15, x2: x1 + 8, y2: y1 + 15, stroke: col, "stroke-width": 1.8 }, g);
        el("line", { x1: x1 - 4, y1: y1 + 20, x2: x1 + 4, y2: y1 + 20, stroke: col, "stroke-width": 1.5 }, g);
      } else if (t === "port") {
        el("circle", { cx: x1, cy: y1, r: 4.5, fill: "#070b11", stroke: col, "stroke-width": 2.2 }, g);
      } else if (t === "arrow") {
        const off = Number(item.offset ?? -20);
        const nx = -Math.sin(ang) * off, ny = Math.cos(ang) * off;
        el("line", {
          x1: x1 + nx, y1: y1 + ny, x2: x2 + nx, y2: y2 + ny,
          stroke: resolveColor(item.color, PALETTE.pink), "stroke-width": 2.0,
          "marker-end": arrowMarkerId(uid, item.color || "pink")
        }, g);
      }

      if (item.label) {
        const isVert = Math.abs(x2 - x1) < 6 && Math.abs(y2 - y1) > 6;
        const lx = t === "port" ? x1 : (t === "bjt_npn" || t === "bjt_pnp" ? x1 + 30 : mx + (isVert ? 20 : 0));
        const ly = t === "port" ? y1 - 12 : (t === "arrow" ? my - 26 : (isVert ? my + 4 : (t === "resistor" ? my + 24 : my - 15)));
        const lbl = item.value ? `${item.label}=${item.value}` : item.label;
        textEl(lx, ly, lbl, { fill: v.active ? PALETTE.gold : col, "font-size": 11.5, "text-anchor": isVert ? "start" : "middle", "font-weight": v.active ? 700 : 600 }, g);
      }
    });

    (spec.annotations || []).forEach(an => {
      const v = visAttrs(an.step, curStep);
      if (!v.show) return;
      textEl(gx(an.col ?? an.x ?? 0), gy(an.row ?? an.y ?? 0), an.text, { fill: resolveColor(an.color, PALETTE.gold), "font-size": 11, "text-anchor": an.align || "middle" }, svg);
    });
  }

  /* =================================================================
   * 3) waveform_plot — 波形 / 整流 / 滞回传输特性 / 阈值线
   * ================================================================= */
  function drawWaveformPlot(svg, spec, curStep, uid) {
    const W = 580, H = 265;
    svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
    const padL = 50, padR = 32, padT = 26, padB = 34;
    const [xMin, xMax] = finiteRange(spec.xRange, 0, 12.56);
    const [yMin, yMax] = finiteRange(spec.yRange, -1.6, 1.6);
    const sx = x => padL + ((finiteNum(x, 0) - xMin) / Math.max(1e-6, xMax - xMin)) * (W - padL - padR);
    const sy = y => H - padB - ((finiteNum(y, 0) - yMin) / Math.max(1e-6, yMax - yMin)) * (H - padT - padB);

    const defs = svg.querySelector("defs") || el("defs", {}, svg);
    const clip = el("clipPath", { id: `${uid}_wclip` }, defs);
    el("rect", { x: padL - 2, y: padT - 4, width: W - padL - padR + 4, height: H - padT - padB + 8 }, clip);
    const waveLayer = el("g", { "clip-path": `url(#${uid}_wclip)` }, svg);

    // Subtle grid
    for (let i = 0; i <= 4; i++) {
      const yy = padT + (i / 4) * (H - padT - padB);
      el("line", { x1: padL, y1: yy, x2: W - padR, y2: yy, stroke: "rgba(141,162,190,0.09)", "stroke-width": 1 }, svg);
    }
    // Axes
    const x0 = Math.max(padL, Math.min(W - padR, sx(0)));
    const y0 = Math.max(padT, Math.min(H - padB, sy(0)));
    el("line", { x1: padL, y1: y0, x2: W - padR + 8, y2: y0, stroke: PALETTE.axis, "stroke-width": 1.5, "marker-end": arrowMarkerId(uid, "muted") }, svg);
    el("line", { x1: x0, y1: H - padB, x2: x0, y2: padT - 8, stroke: PALETTE.axis, "stroke-width": 1.5, "marker-end": arrowMarkerId(uid, "muted") }, svg);
    textEl(W - padR + 10, y0 + 16, spec.xLabel || "t", { fill: PALETTE.muted, "font-size": 11.5, "text-anchor": "end" }, svg);
    textEl(x0 - 8, padT - 6, spec.yLabel || "u", { fill: PALETTE.muted, "font-size": 11.5, "text-anchor": "end" }, svg);

    // Highlighted regions
    (spec.regions || []).forEach(rg => {
      const v = visAttrs(rg.step, curStep);
      if (!v.show) return;
      const rx = sx(rg.x1), rw = Math.max(2, sx(rg.x2) - rx);
      el("rect", { x: rx, y: padT, width: rw, height: H - padT - padB, fill: resolveColor(rg.color, PALETTE.violet), opacity: 0.12 }, svg);
      if (rg.label) textEl(rx + rw / 2, padT + 14, rg.label, { fill: resolveColor(rg.color, PALETTE.violet), "text-anchor": "middle", "font-size": 10.5 }, svg);
    });

    // Threshold lines
    (spec.thresholds || []).forEach(th => {
      const v = visAttrs(th.step, curStep);
      if (!v.show) return;
      const col = resolveColor(th.color, PALETTE.gold);
      if (th.y !== undefined) {
        const ty = sy(Number(th.y));
        el("line", { x1: padL, y1: ty, x2: W - padR, y2: ty, stroke: col, "stroke-width": 1.3, "stroke-dasharray": "5,4" }, svg);
        if (th.label) textEl(padL + 6, ty - 4, th.label, { fill: col, "font-size": 10.5 }, svg);
      } else if (th.x !== undefined) {
        const tx = sx(Number(th.x));
        el("line", { x1: tx, y1: padT, x2: tx, y2: H - padB, stroke: col, "stroke-width": 1.3, "stroke-dasharray": "5,4" }, svg);
        if (th.label) textEl(tx + 4, padT + 12, th.label, { fill: col, "font-size": 10.5 }, svg);
      }
    });

    // Waves
    (spec.waves || []).forEach(w => {
      const v = visAttrs(w.step, curStep);
      if (!v.show) return;
      const colName = w.color || "cyan";
      const col = resolveColor(colName, PALETTE.cyan);
      const amp = Number(w.amp ?? 1);
      const freq = Number(w.freq ?? 1);
      const phase = Number(w.phase ?? 0);
      const off = Number(w.offset ?? 0);
      const kind = String(w.kind || "sin").toLowerCase();
      let pts = [];

      if (Array.isArray(w.points) && w.points.length >= 2) {
        pts = w.points.map(p => [sx(p[0]), sy(p[1])]);
      } else if (kind === "hysteresis") {
        const vh = Number(w.vth_high ?? (xMax - xMin) * 0.25);
        const vl = Number(w.vth_low ?? -vh);
        pts = [
          [sx(xMin), sy(amp + off)], [sx(vh), sy(amp + off)], [sx(vh), sy(-amp + off)], [sx(xMax), sy(-amp + off)],
          [sx(vl), sy(-amp + off)], [sx(vl), sy(amp + off)], [sx(xMin), sy(amp + off)]
        ];
      } else {
        const N = 180;
        for (let i = 0; i <= N; i++) {
          const x = xMin + (i / N) * (xMax - xMin);
          const u = freq * x + phase;
          let y = 0;
          if (kind === "sin") y = amp * Math.sin(u) + off;
          else if (kind === "cos") y = amp * Math.cos(u) + off;
          else if (kind === "half_rect") y = Math.max(0, amp * Math.sin(u)) + off;
          else if (kind === "full_rect") y = Math.abs(amp * Math.sin(u)) + off;
          else if (kind === "square") y = (Math.sin(u) >= 0 ? amp : -amp) + off;
          else if (kind === "triangle") y = (2 * amp / Math.PI) * Math.asin(Math.sin(u)) + off;
          else if (kind === "exp_decay") y = amp * Math.exp(-freq * Math.max(0, x)) + off;
          else if (kind === "exp_charge") y = amp * (1 - Math.exp(-freq * Math.max(0, x))) + off;
          else y = amp * Math.sin(u) + off;
          pts.push([sx(x), sy(y)]);
        }
      }
      const d = pts.map((p, i) => `${i === 0 ? "M" : "L"} ${p[0].toFixed(1)} ${p[1].toFixed(1)}`).join(" ");
      const pEl = el("path", Object.assign({
        d, fill: "none", "stroke-dasharray": w.dashed ? "6,4" : null
      }, styleFor(v.active, colName, 2.1)), waveLayer);
      if (v.active) pEl.setAttribute("filter", `url(#${uid}_glow)`);
      if (w.label) {
        const lp = pts[Math.floor(pts.length * 0.18)] || pts[0];
        textEl(lp[0] + 6, Math.max(padT + 12, lp[1] - 8), w.label, { fill: col, "font-size": 11.5, "font-weight": 600 }, svg);
      }
    });
  }

  /* =================================================================
   * 4) vector_field — 矢量 / 投影 / 放射场线 / 曲线 / 圆弧 / 角度（严格等比例坐标）
   * ================================================================= */
  function drawVectorField(svg, spec, curStep, uid) {
    const W = 580, H = 300;
    svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
    const [xMin, xMax] = finiteRange(spec.xRange, -5, 5);
    const [yMin, yMax] = finiteRange(spec.yRange, -3.5, 3.5);
    const pad = 40;
    // Equal-aspect mapping so circles stay circular and perpendicular vectors stay 90 deg!
    const rawScaleX = (W - pad * 2) / Math.max(1e-6, xMax - xMin);
    const rawScaleY = (H - pad * 2) / Math.max(1e-6, yMax - yMin);
    const uniScale = Math.min(rawScaleX, rawScaleY);
    const xMid = (xMin + xMax) / 2, yMid = (yMin + yMax) / 2;
    const sx = x => W / 2 + (finiteNum(x, 0) - xMid) * uniScale;
    const sy = y => H / 2 - (finiteNum(y, 0) - yMid) * uniScale;
    const scaleX = uniScale;
    const scaleY = uniScale;

    const ox = Math.max(pad, Math.min(W - pad, sx(0)));
    const oy = Math.max(pad, Math.min(H - pad, sy(0)));
    el("line", { x1: pad, y1: oy, x2: W - pad + 10, y2: oy, stroke: PALETTE.axis, "stroke-width": 1.4, "marker-end": arrowMarkerId(uid, "muted") }, svg);
    el("line", { x1: ox, y1: H - pad, x2: ox, y2: pad - 10, stroke: PALETTE.axis, "stroke-width": 1.4, "marker-end": arrowMarkerId(uid, "muted") }, svg);
    textEl(W - pad + 12, oy + 16, spec.xLabel || "x", { fill: PALETTE.muted, "font-size": 11.5, "text-anchor": "end" }, svg);
    textEl(ox - 8, pad - 8, spec.yLabel || "y", { fill: PALETTE.muted, "font-size": 11.5, "text-anchor": "end" }, svg);

    (spec.circles || []).forEach(c => {
      const v = visAttrs(c.step, curStep);
      if (!v.show) return;
      el("ellipse", {
        cx: sx(c.cx ?? 0), cy: sy(c.cy ?? 0), rx: Math.abs(c.r * scaleX), ry: Math.abs(c.r * scaleY),
        fill: "none", stroke: resolveColor(c.color, PALETTE.muted), "stroke-width": 1.6,
        "stroke-dasharray": c.dashed ? "5,4" : null
      }, svg);
      if (c.label) textEl(sx((c.cx ?? 0) + c.r * 0.72), sy((c.cy ?? 0) + c.r * 0.72) - 5, c.label, { fill: resolveColor(c.color, PALETTE.muted), "font-size": 11 }, svg);
    });

    // Radial field lines (e.g. positive/negative point charge electric field lines)
    (spec.radials || []).forEach(rd => {
      const v = visAttrs(rd.step, curStep);
      if (!v.show) return;
      const cx = Number(rd.cx ?? 0), cy = Number(rd.cy ?? 0);
      const r1 = Number(rd.r1 ?? 0.35), r2 = Number(rd.r2 ?? 2.2);
      const count = Math.max(4, Math.min(24, Number(rd.count ?? 8)));
      const inward = String(rd.dir || "out").toLowerCase() === "in";
      const colName = rd.color || (inward ? "cyan" : "pink");
      const col = resolveColor(colName, inward ? PALETTE.cyan : PALETTE.pink);
      const g = el("g", { opacity: v.active ? 1 : 0.8 }, svg);
      if (v.active) g.setAttribute("filter", `url(#${uid}_glow)`);
      for (let i = 0; i < count; i++) {
        const th = (2 * Math.PI * i) / count;
        const p1 = [sx(cx + r1 * Math.cos(th)), sy(cy + r1 * Math.sin(th))];
        const p2 = [sx(cx + r2 * Math.cos(th)), sy(cy + r2 * Math.sin(th))];
        const [fromPt, toPt] = inward ? [p2, p1] : [p1, p2];
        el("line", {
          x1: fromPt[0].toFixed(1), y1: fromPt[1].toFixed(1),
          x2: toPt[0].toFixed(1), y2: toPt[1].toFixed(1),
          stroke: col, "stroke-width": v.active ? 2.1 : 1.7,
          "marker-end": arrowMarkerId(uid, colName)
        }, g);
      }
      el("circle", { cx: sx(cx), cy: sy(cy), r: 10, fill: "#0a121e", stroke: col, "stroke-width": 2.2 }, g);
      textEl(sx(cx), sy(cy) + 4.5, rd.sign || (inward ? "−" : "+"), { fill: col, "font-size": 14, "font-weight": 800, "text-anchor": "middle" }, g);
      if (rd.label) textEl(sx(cx), sy(cy - r2) + 18, rd.label, { fill: col, "font-size": 11.5, "font-weight": 700, "text-anchor": "middle" }, g);
    });

    // General curves / contours (e.g. dipole field lines, complex integration contours)
    (spec.curves || []).forEach(cv => {
      const v = visAttrs(cv.step, curStep);
      if (!v.show || !Array.isArray(cv.points) || cv.points.length < 2) return;
      const colName = cv.color || "emerald";
      const col = resolveColor(colName, PALETTE.emerald);
      const pts = cv.points.map(p => [sx(p[0]), sy(p[1])]);
      const d = pts.map((p, i) => `${i === 0 ? "M" : "L"} ${p[0].toFixed(1)} ${p[1].toFixed(1)}`).join(" ") + (cv.closed ? " Z" : "");
      const path = el("path", Object.assign({
        d, fill: "none",
        "stroke-dasharray": cv.dashed ? "5,4" : null,
        "marker-mid": cv.arrow ? `url(#${uid}_arr_mid)` : null,
        "marker-end": cv.arrow !== false ? arrowMarkerId(uid, colName) : null
      }, styleFor(v.active, colName, 2.0)), svg);
      if (v.active) path.setAttribute("filter", `url(#${uid}_glow)`);
      if (cv.label) {
        const mp = pts[Math.floor(pts.length / 2)];
        textEl(mp[0] + 6, mp[1] - 6, cv.label, { fill: col, "font-size": 11.5, "font-weight": 600 }, svg);
      }
    });

    (spec.projections || []).forEach(pr => {
      const v = visAttrs(pr.step, curStep);
      if (!v.show) return;
      const col = resolveColor(pr.color, PALETTE.gold);
      el("line", { x1: sx(pr.from[0]), y1: sy(pr.from[1]), x2: sx(pr.to[0]), y2: sy(pr.to[1]), stroke: col, "stroke-width": 1.4, "stroke-dasharray": "5,4" }, svg);
      if (pr.label) textEl((sx(pr.from[0]) + sx(pr.to[0])) / 2 + 4, (sy(pr.from[1]) + sy(pr.to[1])) / 2 - 4, pr.label, { fill: col, "font-size": 10.5 }, svg);
    });

    (spec.angles || []).forEach(an => {
      const v = visAttrs(an.step, curStep);
      if (!v.show) return;
      const vx = sx(an.vertex?.[0] ?? 0), vy = sy(an.vertex?.[1] ?? 0);
      const r = Number(an.r ?? 36);
      const sRad = -(Number(an.startDeg ?? 0) * Math.PI) / 180;
      const eRad = -(Number(an.endDeg ?? 45) * Math.PI) / 180;
      const x1 = vx + r * Math.cos(sRad), y1 = vy + r * Math.sin(sRad);
      const x2 = vx + r * Math.cos(eRad), y2 = vy + r * Math.sin(eRad);
      const col = resolveColor(an.color, PALETTE.gold);
      el("path", { d: `M ${x1} ${y1} A ${r} ${r} 0 0 0 ${x2} ${y2}`, fill: "none", stroke: col, "stroke-width": 1.6 }, svg);
      const mRad = (sRad + eRad) / 2;
      if (an.label) textEl(vx + (r + 14) * Math.cos(mRad), vy + (r + 14) * Math.sin(mRad) + 4, an.label, { fill: col, "font-size": 11, "text-anchor": "middle" }, svg);
    });

    (spec.vectors || []).forEach(vec => {
      const v = visAttrs(vec.step, curStep);
      if (!v.show) return;
      const colName = vec.color || "cyan";
      const col = resolveColor(colName, PALETTE.cyan);
      const x1 = sx(vec.from?.[0] ?? 0), y1 = sy(vec.from?.[1] ?? 0);
      const x2 = sx(vec.to[0]), y2 = sy(vec.to[1]);
      const ln = el("line", Object.assign({
        x1, y1, x2, y2, "stroke-dasharray": vec.dashed ? "5,4" : null,
        "marker-end": arrowMarkerId(uid, colName)
      }, styleFor(v.active, colName, 2.3)), svg);
      if (v.active) ln.setAttribute("filter", `url(#${uid}_glow)`);
      if (vec.label) textEl(x2 + 6, y2 - 6, vec.label, { fill: col, "font-size": 12, "font-weight": 700 }, svg);
    });

    (spec.points || []).forEach(pt => {
      const v = visAttrs(pt.step, curStep);
      if (!v.show) return;
      const col = resolveColor(pt.color, PALETTE.pink);
      el("circle", { cx: sx(pt.x), cy: sy(pt.y), r: 4, fill: col }, svg);
      if (pt.label) textEl(sx(pt.x) + 7, sy(pt.y) - 6, pt.label, { fill: col, "font-size": 11.5, "font-weight": 600 }, svg);
    });

    (spec.annotations || []).forEach(an => {
      const v = visAttrs(an.step, curStep);
      if (!v.show) return;
      textEl(sx(an.x), sy(an.y), an.text, { fill: resolveColor(an.color, PALETTE.ivory), "font-size": 11, "text-anchor": an.align || "middle" }, svg);
    });
  }

  let uidCounter = 0;

  function renderDiagramSpec(specOrText, containerEl, options = {}) {
    if (!containerEl) return null;
    const parsed = parseDrawSpec(specOrText);
    if (!parsed.ok) {
      containerEl.innerHTML = `
        <div class="diag-fallback">
          <div class="diag-fb-head">⚠️ 未能解析画图 JSON（${escapeHtml(parsed.error)}），已原样保留指令：</div>
          <pre class="diag-fb-raw">${escapeHtml(parsed.raw)}</pre>
        </div>`;
      return null;
    }

    const spec = parsed.spec;
    const type = String(spec.type || "optics_ray").toLowerCase();
    const stepList = collectSteps(spec);
    let idx = Number.isInteger(options.initialStepIdx)
      ? Math.max(0, Math.min(stepList.length - 1, options.initialStepIdx))
      : stepList.length - 1; // Default show complete diagram; user can step back to step 1!
    const hideZoomBtn = !!options.hideZoomBtn;
    const triggerZoom = () => {
      if (typeof options.onZoom === "function") options.onZoom(spec, idx);
      else if (typeof window.RouteABoardZoomDiagram === "function") window.RouteABoardZoomDiagram(spec, idx);
    };
    const uid = `rtad_${++uidCounter}`;

    containerEl.innerHTML = "";
    const wrap = document.createElement("div");
    wrap.className = "diag-wrap";

    const head = document.createElement("div");
    head.className = "diag-head";
    head.innerHTML = `
      <div class="diag-title">🎨 ${escapeHtml(spec.title || "参数化分步作图演示")} <span class="diag-type-tag">${escapeHtml(type)}</span></div>
      <div class="diag-ctrl">
        <button class="pill pill-sm" type="button" data-dact="prev">◀ 上一步</button>
        <span class="diag-step-badge"></span>
        <button class="pill pill-sm" type="button" data-dact="next">下一步 ▶</button>
        <button class="pill pill-sm pill-primary" type="button" data-dact="all">全部显示</button>
        ${hideZoomBtn ? "" : `<button class="pill pill-sm" type="button" data-dact="zoom">🔍 放大</button>`}
      </div>
    `;
    const svgBox = document.createElement("div");
    svgBox.className = hideZoomBtn ? "diag-svg-box" : "diag-svg-box zoomable";
    if (!hideZoomBtn) {
      svgBox.title = "点击放大查看（支持分步回放与缩放）";
      svgBox.onclick = triggerZoom;
    }
    const svg = el("svg", { class: "diag-svg", role: "img", "aria-label": spec.title || "教学配图" });
    svgBox.appendChild(svg);

    const caption = document.createElement("div");
    caption.className = "diag-caption";

    wrap.appendChild(head);
    wrap.appendChild(svgBox);
    wrap.appendChild(caption);
    containerEl.appendChild(wrap);

    const badgeEl = head.querySelector(".diag-step-badge");
    const btnPrev = head.querySelector('[data-dact="prev"]');
    const btnNext = head.querySelector('[data-dact="next"]');
    const btnAll = head.querySelector('[data-dact="all"]');
    const btnZoom = head.querySelector('[data-dact="zoom"]');

    function draw() {
      const curStep = stepList[idx];
      svg.innerHTML = "";
      try {
        ensureDefs(svg, uid);
        if (type === "circuit_flow") drawCircuitFlow(svg, spec, curStep, uid);
        else if (type === "waveform_plot") drawWaveformPlot(svg, spec, curStep, uid);
        else if (type === "vector_field") drawVectorField(svg, spec, curStep, uid);
        else drawOpticsRay(svg, spec, curStep, uid);
      } catch (err) {
        containerEl.innerHTML = `<div class="diag-fallback"><div class="diag-fb-head">⚠️ 渲染此示意图时发生异常（${escapeHtml(err && err.message || String(err))}），不影响正文阅读。</div></div>`;
        return;
      }

      badgeEl.textContent = `步骤 ${idx + 1}/${stepList.length}`;
      btnPrev.disabled = idx <= 0;
      btnNext.disabled = idx >= stepList.length - 1;
      const note = stepNoteText(spec, curStep);
      caption.textContent = note || (idx === stepList.length - 1 ? "已显示全部作图步骤，可点「◀ 上一步」从头回放作图顺序。" : `当前突出显示第 ${curStep} 步所画元素。`);
    }

    btnPrev.onclick = () => { if (idx > 0) { idx--; draw(); } };
    btnNext.onclick = () => { if (idx < stepList.length - 1) { idx++; draw(); } };
    btnAll.onclick = () => { idx = stepList.length - 1; draw(); };
    if (btnZoom) btnZoom.onclick = triggerZoom;

    draw();
    return { redraw: draw, getStepCount: () => stepList.length, getStepIndex: () => idx, setStepIndex: i => { idx = Math.max(0, Math.min(stepList.length - 1, i)); draw(); } };
  }

  window.RouteADiagramEngine = {
    parseDrawSpec,
    renderDiagramSpec,
    types: ["optics_ray", "circuit_flow", "waveform_plot", "vector_field"]
  };
})();
