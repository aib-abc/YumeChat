// 浏览器端 Canvas 播放器：读取 window.__DATA，按时间轴把讲解画成动画。
// 这个文件通过 ?raw 作为字符串打进主进程，因此不要写反引号/模板字符串。
//
// 结构：主题（配色 + 背景画法 + 字体） -> 场景绘制 -> 时间轴。
// 关键点：steps（公式逐步变形）是「演过程」的核心，一定要动画过渡，不能直接跳结果。
(function () {
  var DATA = window.__DATA || {};
  var cv = document.getElementById('c');
  var ctx = cv.getContext('2d');
  var W = 1280, H = 720;
  var SEGS = DATA.segments || [];
  var STARTS = [];
  var acc = 0;
  for (var i = 0; i < SEGS.length; i++) { STARTS.push(acc); acc += Math.max(1, SEGS[i].dur || 5); }
  var TOTAL = acc;
  window.__total = TOTAL;

  function clamp(v, a, b) { return v < a ? a : (v > b ? b : v); }
  function ease(p) { p = clamp(p, 0, 1); return 1 - Math.pow(1 - p, 3); }
  function easeOut(p) { p = clamp(p, 0, 1); return 1 - Math.pow(1 - p, 2.2); }

  /* ------------------------------------------------------------------ 主题 */
  var DEFAULT_FONT = '"Cambria","Times New Roman","Microsoft YaHei",serif';
  var SANS = '"Microsoft YaHei","Yu Gothic UI",sans-serif';

  var F_SERIF = '"Cambria","Times New Roman","Microsoft YaHei",serif';
  var F_SANS = '"Microsoft YaHei","Yu Gothic UI",sans-serif';
  var F_ROUND = '"Comic Sans MS","YouYuan","Microsoft YaHei",sans-serif';
  var F_KAI = '"KaiTi","STKaiti","SimSun","Microsoft YaHei",serif';

  /** 底色上的细颗粒/纸纹，避免大色块显得脏或单调 */
  function grain(alpha, step) {
    ctx.save();
    ctx.globalAlpha = alpha;
    for (var i = 0; i < 2400; i++) {
      var x = (i * 97) % W, y = (i * 61) % H;
      ctx.fillStyle = i % 3 === 0 ? '#ffffff' : '#000000';
      ctx.fillRect(x, y, step || 1.4, step || 1.4);
    }
    ctx.restore();
  }

  /** 柔和的圆形色斑：用来做「不单调」的底，而不是死板的渐变 */
  function glow(cx, cy, r, color, alpha) {
    var g = ctx.createRadialGradient(cx, cy, 0, cx, cy, r);
    g.addColorStop(0, color);
    g.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.save();
    ctx.globalAlpha = alpha == null ? 0.5 : alpha;
    ctx.fillStyle = g;
    ctx.fillRect(cx - r, cy - r, r * 2, r * 2);
    ctx.restore();
  }

  function petal(x, y, r, rot, color, alpha) {
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(rot);
    ctx.globalAlpha = alpha;
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.moveTo(0, -r);
    ctx.bezierCurveTo(r * 0.9, -r * 0.5, r * 0.75, r * 0.6, 0, r);
    ctx.bezierCurveTo(-r * 0.75, r * 0.6, -r * 0.9, -r * 0.5, 0, -r);
    ctx.fill();
    ctx.restore();
  }

  function roundedBlob(cx, cy, r, color, alpha, phase, t) {
    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.fillStyle = color;
    ctx.beginPath();
    for (var a = 0; a <= Math.PI * 2 + 0.1; a += 0.2) {
      var rr = r * (1 + 0.08 * Math.sin(a * 3 + phase + t * 0.5));
      var x = cx + Math.cos(a) * rr, y = cy + Math.sin(a) * rr * 0.8;
      if (a === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    }
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }

  var THEMES = {
    /* 默认深色 = 樱纸深墨：深蓝墨底 + 樱粉/天蓝双光晕 + 纸纹（与软件界面同源配色） */
    default: {
      id: 'default',
      font: F_SERIF,
      title: '#ff9ec4', heading: '#7cc4ff', text: '#eef3ff', formula: '#7ff0d0',
      dim: '#9fb3d4', panel: 'rgba(255,158,196,0.08)', stroke: 'rgba(124,196,255,0.26)',
      figure: { curve: '#ffb3d1', aux: '#7cc4ff', mark: '#ff9ec4', label: '#ffc2d8' },
      bg: function (t) {
        var g = ctx.createLinearGradient(0, 0, W, H);
        g.addColorStop(0, '#0a0f1e'); g.addColorStop(0.45, '#101a30'); g.addColorStop(1, '#0d1426');
        ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
        glow(W * 0.82, 90, 520, 'rgba(255,127,168,0.30)', 0.75);
        glow(W * 0.18, H * 0.95, 560, 'rgba(108,184,255,0.26)', 0.8);
        glow(W * 0.5, H * 0.42, 420, 'rgba(127,240,208,0.10)', 0.6);
        ctx.save(); ctx.globalAlpha = 0.05; ctx.strokeStyle = '#8fb6ff'; ctx.lineWidth = 1;
        for (var x = 0; x < W; x += 72) { ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, H); ctx.stroke(); }
        for (var y = 0; y < H; y += 72) { ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(W, y); ctx.stroke(); }
        ctx.restore();
        grain(0.022, 1.3);
        // 飘落的花瓣
        for (var k = 0; k < 9; k++) {
          var px = ((k * 233 + t * 26) % (W + 120)) - 60;
          var py = ((k * 157 + t * 40) % (H + 140)) - 70;
          petal(px, py, 11 + (k % 3) * 4, t * 0.4 + k, '#ff9ec4', 0.16 + (k % 4) * 0.04);
        }
      }
    },
    /* 卡通 = 明亮糖果：奶油底 + 粉/薄荷/紫藤/蜜橘圆斑 + 圆体字 */
    cartoon: {
      id: 'cartoon',
      font: F_ROUND,
      title: '#e0447a', heading: '#3b6ff0', text: '#2b3550', formula: '#7c3aed',
      dim: '#6b7a90', panel: 'rgba(255,255,255,0.80)', stroke: 'rgba(59,111,240,0.28)',
      figure: { curve: '#ff8552', aux: '#3b6ff0', mark: '#e0447a', label: '#c02a55' },
      bg: function (t) {
        var g = ctx.createLinearGradient(0, 0, 0, H);
        g.addColorStop(0, '#fff8ee'); g.addColorStop(0.5, '#ffeef4'); g.addColorStop(1, '#eaf5ff');
        ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
        roundedBlob(130, 130, 158, '#ffd9e6', 0.85, 0.4, t);
        roundedBlob(W - 150, 520, 196, '#c8ecff', 0.8, 1.6, t);
        roundedBlob(W - 230, 100, 118, '#dcf7e8', 0.85, 2.4, t);
        roundedBlob(210, 640, 130, '#ffe8c9', 0.75, 3.1, t);
        ctx.save(); ctx.globalAlpha = 0.45; ctx.strokeStyle = '#ffffff'; ctx.lineWidth = 7;
        ctx.setLineDash([18, 20]); ctx.beginPath(); ctx.moveTo(0, H - 96); ctx.lineTo(W, H - 96); ctx.stroke();
        ctx.restore();
        // 小圆点装饰
        for (var k = 0; k < 26; k++) {
          var x = (k * 271) % W, y = (k * 173) % H;
          ctx.save(); ctx.globalAlpha = 0.28;
          ctx.fillStyle = k % 3 === 0 ? '#ff9ec4' : (k % 3 === 1 ? '#8fd3ff' : '#ffd08a');
          ctx.beginPath(); ctx.arc(x, y, 3 + (k % 3), 0, Math.PI * 2); ctx.fill(); ctx.restore();
        }
        grain(0.012, 1.2);
      }
    },
    /* 水墨 = 宣纸：纸纤维 + 远山 + 飞白墨迹 + 朱砂印，楷体 */
    ink: {
      id: 'ink',
      font: F_KAI,
      title: '#1f1f1f', heading: '#2b2b2b', text: '#333333', formula: '#141414',
      dim: '#7a7468', panel: 'rgba(255,255,255,0.72)', stroke: 'rgba(60,50,40,0.22)',
      figure: { curve: '#333333', aux: '#6b6b6b', mark: '#a4262c', label: '#a4262c' },
      bg: function (t) {
        var g = ctx.createLinearGradient(0, 0, 0, H);
        g.addColorStop(0, '#f8f4ea'); g.addColorStop(0.6, '#f2ecdf'); g.addColorStop(1, '#e9e1d0');
        ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
        grain(0.05, 1.5);
        // 远山（两层，深浅分开）
        function ridge(alpha, base, amp, color) {
          ctx.save(); ctx.globalAlpha = alpha; ctx.fillStyle = color;
          ctx.beginPath(); ctx.moveTo(-60, H + 20);
          var peaks = [[40, base], [190, base - amp], [340, base + 24], [500, base - amp * 1.2], [660, base + 10], [820, base - amp * 0.8], [980, base + 30], [1150, base - amp * 0.6], [1340, base + 40]];
          for (var q = 0; q < peaks.length; q++) {
            var px = peaks[q][0], py = peaks[q][1];
            var nx = peaks[q + 1] ? peaks[q + 1][0] : W + 60;
            var ny = peaks[q + 1] ? peaks[q + 1][1] : base + 40;
            ctx.quadraticCurveTo((px + nx) / 2, py - amp * 0.5, nx, ny);
          }
          ctx.lineTo(W + 60, H + 20); ctx.closePath(); ctx.fill(); ctx.restore();
        }
        ridge(0.13, 470, 90, '#3a4a4a');
        ridge(0.20, 560, 60, '#2c3a3a');
        // 左下飞白墨迹
        ctx.save(); ctx.globalAlpha = 0.10; ctx.strokeStyle = '#2b2b2b';
        ctx.lineWidth = 26; ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(-40, H - 60);
        ctx.bezierCurveTo(150, H - 130 + 10 * Math.sin(t), 300, H - 20, 430, H - 90);
        ctx.stroke(); ctx.restore();
        // 朱砂印
        ctx.save(); ctx.globalAlpha = 0.72;
        ctx.fillStyle = '#a4262c';
        ctx.fillRect(W - 104, H - 116, 62, 62);
        ctx.fillStyle = '#f8f4ea';
        ctx.font = '34px ' + F_KAI;
        ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        ctx.fillText('講', W - 73, H - 84);
        ctx.restore();
      }
    },
    /* 动漫 = 紫藤霓虹：深紫夜空 + 速度线 + 星点 + 霓虹描边 + 暗角 */
    anime: {
      id: 'anime',
      font: F_SANS,
      title: '#ff9ae0', heading: '#6fe6ff', text: '#f0f4ff', formula: '#ffd166',
      dim: '#a9b6e0', panel: 'rgba(159,120,255,0.14)', stroke: 'rgba(255,154,224,0.34)',
      figure: { curve: '#6fe6ff', aux: '#ff9ae0', mark: '#ffd166', label: '#ffd166' },
      bg: function (t) {
        var g = ctx.createLinearGradient(0, 0, W, H);
        g.addColorStop(0, '#0d0822'); g.addColorStop(0.5, '#1a1038'); g.addColorStop(1, '#08040f');
        ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
        glow(W * 0.24, H * 0.2, 480, 'rgba(159,120,255,0.34)', 0.85);
        glow(W * 0.85, H * 0.85, 460, 'rgba(255,110,190,0.26)', 0.8);
        var cx = W * 0.5, cy = H * 0.46;
        ctx.save(); ctx.globalAlpha = 0.10; ctx.strokeStyle = '#7ce6ff'; ctx.lineWidth = 2;
        for (var i = 0; i < 48; i++) {
          var a = (i / 48) * Math.PI * 2 + t * 0.08;
          var r0 = 300 + 46 * Math.sin(t * 0.9 + i), r1 = 1150;
          ctx.beginPath();
          ctx.moveTo(cx + Math.cos(a) * r0, cy + Math.sin(a) * r0 * 0.72);
          ctx.lineTo(cx + Math.cos(a) * r1, cy + Math.sin(a) * r1 * 0.72);
          ctx.stroke();
        }
        ctx.restore();
        for (var s = 0; s < 80; s++) {
          var sx = (s * 211) % W, sy = (s * 137) % (H * 0.85);
          var tw = 0.35 + 0.65 * Math.abs(Math.sin(t * 1.7 + s));
          ctx.save(); ctx.globalAlpha = 0.16 + 0.55 * tw;
          ctx.fillStyle = s % 4 === 0 ? '#ff9ae0' : (s % 4 === 1 ? '#ffd166' : '#9fe8ff');
          ctx.fillRect(sx, sy, 2.6, 2.6); ctx.restore();
        }
        grain(0.02, 1.3);
        var v = ctx.createRadialGradient(W / 2, H / 2, H * 0.26, W / 2, H / 2, H * 0.98);
        v.addColorStop(0, 'rgba(0,0,0,0)'); v.addColorStop(1, 'rgba(0,0,0,0.6)');
        ctx.fillStyle = v; ctx.fillRect(0, 0, W, H);
      }
    },
    /* 黑板 = 墨绿板书：木边 + 粉笔灰 + 淡淡格线，粉笔字 */
    chalk: {
      id: 'chalk',
      font: F_ROUND,
      title: '#ffe9a8', heading: '#a8e6a3', text: '#f2f8f2', formula: '#ffffff',
      dim: '#bfcfc0', panel: 'rgba(255,255,255,0.06)', stroke: 'rgba(255,255,255,0.2)',
      figure: { curve: '#ffe9a8', aux: '#a8e6a3', mark: '#ff9aa2', label: '#ff9aa2' },
      bg: function (t) {
        var g = ctx.createLinearGradient(0, 0, W, H);
        g.addColorStop(0, '#25382f'); g.addColorStop(0.5, '#1e2f28'); g.addColorStop(1, '#182620');
        ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
        glow(W * 0.5, H * 0.3, 520, 'rgba(255,255,255,0.10)', 0.7);
        ctx.save(); ctx.globalAlpha = 0.085; ctx.strokeStyle = '#ffffff'; ctx.lineWidth = 1;
        for (var x = 0; x < W; x += 88) { ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, H); ctx.stroke(); }
        for (var y = 0; y < H; y += 88) { ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(W, y); ctx.stroke(); }
        ctx.restore();
        // 木框
        ctx.save();
        var fg = ctx.createLinearGradient(0, 0, 0, 26);
        fg.addColorStop(0, '#6b4a2f'); fg.addColorStop(1, '#4a3220');
        ctx.fillStyle = fg;
        ctx.fillRect(0, 0, W, 20);
        ctx.fillRect(0, H - 20, W, 20);
        ctx.fillRect(0, 0, 18, H);
        ctx.fillRect(W - 18, 0, 18, H);
        ctx.restore();
        // 粉笔灰
        ctx.save(); ctx.globalAlpha = 0.07; ctx.fillStyle = '#ffffff';
        for (var i = 0; i < 1200; i++) ctx.fillRect((i * 173) % W, (i * 89) % H, 2, 1.2);
        ctx.restore();
        ctx.save(); ctx.globalAlpha = 0.05; ctx.strokeStyle = '#ffffff'; ctx.lineWidth = 18; ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(W * 0.55, H - 70);
        ctx.bezierCurveTo(W * 0.7, H - 120, W * 0.85, H - 40, W * 0.98, H - 100);
        ctx.stroke(); ctx.restore();
      }
    },
    /* 信息图：米白底 + 白卡片 + 深墨绿主色（科普图解风，参考 B 站信息图动画） */
    infographic: {
      id: 'infographic',
      font: F_SANS,
      title: '#0f3d33', heading: '#17635a', text: '#27423d', formula: '#0f3d33',
      dim: '#7d8f8a', panel: 'rgba(255,255,255,0.92)', stroke: 'rgba(15,61,51,0.18)',
      figure: { curve: '#1f8a70', aux: '#3d7eaa', mark: '#d4693b', label: '#b8542c' },
      bg: function (t) {
        ctx.fillStyle = '#f3f4f1'; ctx.fillRect(0, 0, W, H);
        // 左侧章节色带
        ctx.save();
        var bg2 = ctx.createLinearGradient(0, 0, 0, H);
        bg2.addColorStop(0, '#0f3d33'); bg2.addColorStop(1, '#1c6b58');
        ctx.fillStyle = bg2;
        ctx.fillRect(0, 0, 14, H);
        ctx.restore();
        // 右上角淡墨绿圆
        glow(W - 90, 70, 320, 'rgba(31,138,112,0.16)', 0.9);
        // 底部细网格
        ctx.save(); ctx.globalAlpha = 0.06; ctx.strokeStyle = '#0f3d33'; ctx.lineWidth = 1;
        for (var x = 0; x < W; x += 44) { ctx.beginPath(); ctx.moveTo(x, H - 140); ctx.lineTo(x, H); ctx.stroke(); }
        for (var y = H - 140; y < H; y += 44) { ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(W, y); ctx.stroke(); }
        ctx.restore();
        grain(0.014, 1.2);
      }
    }
  };

  var THEME = THEMES[DATA.theme] || THEMES.default;

  /*
   * skill 自带配色（skill 目录里的 theme.json）：在某个内置主题上覆盖颜色 / 字体 / 背景渐变。
   * 例：{"base":"ink","accent":"#b30631","heading":"#20304a","background":["#fbf7ef","#efe6d4"]}
   */
  (function () {
    var ct = DATA.customTheme;
    if (!ct || typeof ct !== 'object') return;
    var base = THEMES[ct.base] || THEME;
    var merged = {};
    for (var k in base) merged[k] = base[k];
    var keys = ['title', 'heading', 'text', 'formula', 'dim', 'panel', 'stroke', 'accent', 'card'];
    for (var i = 0; i < keys.length; i++) {
      if (typeof ct[keys[i]] === 'string' && ct[keys[i]]) merged[keys[i]] = ct[keys[i]];
    }
    if (ct.figure && typeof ct.figure === 'object') {
      var f = {};
      for (var a in base.figure) f[a] = base.figure[a];
      for (var b in ct.figure) if (typeof ct.figure[b] === 'string') f[b] = ct.figure[b];
      merged.figure = f;
    }
    if (typeof ct.font === 'string' && ct.font) merged.font = ct.font + ',' + base.font;
    if (typeof ct.light === 'boolean') merged.light = ct.light;
    if (Array.isArray(ct.background) && ct.background.length >= 2) {
      var stops = ct.background.slice(0, 4).map(String);
      merged.bg = function () {
        var g = ctx.createLinearGradient(0, 0, W, H);
        for (var s = 0; s < stops.length; s++) g.addColorStop(s / (stops.length - 1), stops[s]);
        ctx.fillStyle = g;
        ctx.fillRect(0, 0, W, H);
        glow(W * 0.85, 80, 460, merged.accent || merged.heading, 0.18);
        glow(W * 0.12, H * 0.95, 520, merged.heading, 0.12);
        grain(0.02, 1.3);
      };
    }
    THEME = merged;
  })();

  /* ------------------------------------------------------------ 文本 / 公式 */
  var GREEK = { alpha: 'α', beta: 'β', gamma: 'γ', delta: 'δ', theta: 'θ', pi: 'π', lambda: 'λ', mu: 'μ', varphi: 'φ', omega: 'ω', Delta: 'Δ', Sigma: 'Σ' };

  function mathToText(s) {
    s = String(s == null ? '' : s);
    s = s.replace(/\\begin\{(cases|aligned|array)\}[^]*?\\end\{\1\}/g, function (mm) {
      return mm.replace(/\\begin\{(cases|aligned|array)\}.*?\n?/, '').replace(/\\end\{(cases|aligned|array)\}/, '').replace(/\\\\/g, '   ').replace(/&/g, ' ');
    });
    /*
     * 根号 / 分式必须一起迭代化简：
     *   \sqrt{\dfrac{12}{7}}  与  \dfrac{2\sqrt{21}}{7}
     * 内层带花括号时，单遍的 {([^{}]*)} 匹配不到，会留下
     * "sqrt(12)/(7)" / "dfrac2√(21)7" 这种半成品（示例视频里就是这些）。
     * \text{...} 也要先剥掉，否则 \dfrac{\text{相交次数}}{...} 同样匹配不到。
     */
    s = s.replace(/\\(?:text|mathrm|operatorname|mathbf|boldsymbol|mbox)\s*\{([^{}]*)\}/g, '$1');
    for (var _fi = 0; _fi < 4; _fi++) {
      var _before = s;
      s = s.replace(/\\sqrt\s*\[3\]\s*\{([^{}]*)\}/g, '∛($1)');
      s = s.replace(/\\sqrt\s*\{([^{}]*)\}/g, '√($1)');
      s = s.replace(/\\(?:d|t)?frac\s*\{([^{}]*)\}\s*\{([^{}]*)\}/g, '($1)/($2)');
      // \tfrac12 这种不带花括号的简写也要认
      s = s.replace(/\\(?:d|t)?frac\s*(\d)\s*(\d)/g, '($1)/($2)');
      if (s === _before) break;
    }
    s = s.replace(/\\(left|right|,|;|!|quad|qquad|displaystyle|limits|text|mathrm|operatorname)/g, '');
    s = s.replace(/\\cdot/g, '·').replace(/\\times/g, '×').replace(/\\div/g, '÷');
    s = s.replace(/\\le(q)?/g, '≤').replace(/\\ge(q)?/g, '≥').replace(/\\neq/g, '≠').replace(/\\pm/g, '±');
    s = s.replace(/\\to/g, '→').replace(/\\infty/g, '∞').replace(/\\Rightarrow/g, '⇒').replace(/\\rightarrow/g, '→');
    // \int 必须早于 \in，而且 \in 要加词边界——否则 \int 会被吃成 "∈t"
    s = s.replace(/\\int/g, '∫').replace(/\\sum/g, 'Σ').replace(/\\lim/g, 'lim');
    s = s.replace(/\\in(?![a-zA-Z])/g, '∈').replace(/\\notin/g, '∉').replace(/\\subset/g, '⊂').replace(/\\cup/g, '∪').replace(/\\cap/g, '∩');
    s = s.replace(/\\angle/g, '∠').replace(/\\perp/g, '⊥').replace(/\\parallel/g, '∥').replace(/\\triangle/g, '△').replace(/\\sim/g, '∼');
    s = s.replace(/\\partial/g, '∂').replace(/\\nabla/g, '∇').replace(/\\approx/g, '≈').replace(/\\equiv/g, '≡').replace(/\\propto/g, '∝');
    // 组合箭头 U+20D7 / 上划线 U+0304 在中文字体里没有字形，会渲染成豆腐块
    // （示例视频里的 "OA☐•OB☐=0" 就是它）——去掉装饰符，保留字母
    s = s.replace(/\\vec\s*\{([^{}]*)\}/g, '$1').replace(/\\overline\s*\{([^{}]*)\}/g, '$1').replace(/\\bar\s*\{([^{}]*)\}/g, '$1');
    s = s.replace(/\\(alpha|beta|gamma|delta|theta|pi|lambda|mu|varphi|omega|Delta|Sigma)/g, function (m, k) { return GREEK[k] || k; });
    s = s.replace(/\\ln/g, 'ln').replace(/\\log/g, 'log').replace(/\\lg/g, 'lg').replace(/\\sin/g, 'sin').replace(/\\cos/g, 'cos').replace(/\\tan/g, 'tan');
    // 上标：能用 Unicode 上标表示的（数字、正负号、n、括号）就转，其余写成 ^(…)
    var SUP = { '0': '⁰', '1': '¹', '2': '²', '3': '³', '4': '⁴', '5': '⁵', '6': '⁶', '7': '⁷', '8': '⁸', '9': '⁹', '+': '⁺', '-': '⁻', 'n': 'ⁿ', '(': '⁽', ')': '⁾' };
    var supOf = function (t) {
      var o = '';
      var a = Array.from(String(t));
      if (!a.length) return null;
      for (var si = 0; si < a.length; si++) { if (!SUP[a[si]]) return null; o += SUP[a[si]]; }
      return o;
    };
    s = s.replace(/\^\{([^{}]*)\}/g, function (m, t) { var u = supOf(t); return u != null ? u : '^(' + t + ')'; });
    s = s.replace(/\^([0-9n])/g, function (m, t) { return supOf(t) || m; });
    s = s.replace(/_\{([^{}]*)\}/g, '_$1').replace(/_(\w)/g, '_$1');
    // 下标数字转 Unicode 下标：x_1x_2 → x₁x₂（否则观众看到的是字面的 "x_1"）
    var SUBD = { '0': '₀', '1': '₁', '2': '₂', '3': '₃', '4': '₄', '5': '₅', '6': '₆', '7': '₇', '8': '₈', '9': '₉' };
    s = s.replace(/_\{?(\d)\}?/g, function (_m, _d) { return SUBD[_d] || _m; });
    // 剩下非数字的下标（S_{\triangle AOB} 这类）去掉裸下划线
    s = s.replace(/_(?![0-9A-Za-z])/g, '');
    s = s.replace(/[{}]/g, '');
    s = s.replace(/\\/g, '');
    return s;
  }

  var SAFE = /^[0-9a-zA-Z_+\-*/().,\s]*$/;
  /** 带参数版本：f(x, a)。用于「参数变化 → 函数图像跟着变」的动画 */
  function compileFnP(expr) {
    try {
      var e = String(expr || '').replace(/\bln\s*\(/g, 'log(').replace(/\^/g, '**');
      if (!SAFE.test(e)) return null;
      return new Function('x', 'a', 'with(Math){ return (' + e + '); }');
    } catch (err) { return null; }
  }
  function compileFn(expr) {
    try {
      var e = String(expr || '').replace(/\bln\s*\(/g, 'log(').replace(/\^/g, '**');
      if (!SAFE.test(e)) return null;
      return new Function('x', 'with(Math){ return (' + e + '); }');
    } catch (err) { return null; }
  }


  var ART = {
    ink: '#2b2b2b',
    road: '#b2bcc5',
    grass: '#ccdfcc',
    tree: '#6dbf6b',
    water: '#7abee3',
    bridge: '#e0c3a3',
    red: '#b30631',
    paper: '#ffffff'
  };

  function artArrow(x1, y1, x2, y2, width) {
    var w = width || 8;
    var ang = Math.atan2(y2 - y1, x2 - x1);
    var hl = w * 5, hw = w * 4;
    var bx = x2 - Math.cos(ang) * hl, by = y2 - Math.sin(ang) * hl;
    ctx.save();
    ctx.strokeStyle = ART.red;
    ctx.fillStyle = ART.red;
    ctx.lineWidth = w;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(bx, by);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(x2, y2);
    ctx.lineTo(bx - Math.cos(ang - 0.42) * hw, by - Math.sin(ang - 0.42) * hw);
    ctx.lineTo(bx - Math.cos(ang + 0.42) * hw, by - Math.sin(ang + 0.42) * hw);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }

  function drawArt(kind, cx, cy, w, h) {
    var k = String(kind || '');
    var x0 = cx - w / 2, y0 = cy - h / 2;
    ctx.save();
    ctx.lineWidth = 3;
    ctx.strokeStyle = ART.ink;
    ctx.lineJoin = 'round';
    if (k === 'road') {
      ctx.fillStyle = ART.road;
      ctx.fillRect(cx - w * 0.16, y0, w * 0.32, h);
      ctx.strokeRect(cx - w * 0.16, y0, w * 0.32, h);
      artArrow(cx, y0 + h * 0.86, cx, y0 + h * 0.12, 8);
      ctx.fillStyle = ART.ink;
      ctx.beginPath();
      ctx.arc(cx, y0 + h * 0.9, 7, 0, Math.PI * 2);
      ctx.fill();
    } else if (k === 'cross') {
      ctx.fillStyle = ART.road;
      ctx.fillRect(x0, cy - h * 0.18, w, h * 0.36);
      ctx.strokeRect(x0, cy - h * 0.18, w, h * 0.36);
      ctx.fillStyle = ART.paper;
      for (var b = 0; b < 5; b++) {
        var bx = cx - w * 0.12 + b * (w * 0.06);
        ctx.fillRect(bx, cy - h * 0.16, w * 0.03, h * 0.32);
        ctx.strokeRect(bx, cy - h * 0.16, w * 0.03, h * 0.32);
      }
      artArrow(x0 + w * 0.04, cy, x0 + w * 0.96, cy, 8);
    } else if (k === 'bridge') {
      ctx.fillStyle = ART.water;
      ctx.beginPath();
      ctx.ellipse(cx, cy + h * 0.18, w * 0.5, h * 0.3, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = ART.bridge;
      ctx.beginPath();
      ctx.moveTo(x0 + w * 0.06, cy + h * 0.12);
      ctx.quadraticCurveTo(cx, cy - h * 0.42, x0 + w * 0.94, cy + h * 0.12);
      ctx.lineTo(x0 + w * 0.94, cy + h * 0.22);
      ctx.quadraticCurveTo(cx, cy - h * 0.3, x0 + w * 0.06, cy + h * 0.22);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      artArrow(x0 + w * 0.5, cy - h * 0.1, x0 + w * 0.02, cy + h * 0.1, 7);
    } else if (k === 'loop') {
      ctx.fillStyle = ART.grass;
      ctx.beginPath();
      ctx.ellipse(cx, cy, w * 0.46, h * 0.4, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = ART.tree;
      for (var t2 = 0; t2 < 3; t2++) {
        var tx = cx - w * 0.28 + t2 * w * 0.28;
        ctx.beginPath();
        ctx.arc(tx, cy - h * 0.14, 12, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      }
      ctx.save();
      ctx.strokeStyle = ART.red;
      ctx.lineWidth = 5;
      ctx.setLineDash([15, 11]);
      ctx.beginPath();
      ctx.ellipse(cx, cy + h * 0.06, w * 0.34, h * 0.3, 0, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    } else if (k === 'box') {
      ctx.fillStyle = ART.grass;
      ctx.fillRect(x0 + w * 0.1, y0 + h * 0.1, w * 0.8, h * 0.8);
      ctx.strokeRect(x0 + w * 0.1, y0 + h * 0.1, w * 0.8, h * 0.8);
    }
    ctx.restore();
  }


  /* ================================================================ 排版引擎
   * 规则：所有文字都按实测宽度折行（measureText），先缩字号、再截断加「…」；
   * 画面分成固定的几条带（顶栏 / 小标题 / 内容 / 重点条 / 字幕），每块只能画在自己的带里，
   * 图形一律在 clip 里画——所以从结构上就不会出现文字叠在一起、或图压到字的情况。
   */
  var LIGHT = THEME.light != null ? !!THEME.light : (THEME.id === 'cartoon' || THEME.id === 'ink' || THEME.id === 'infographic');
  var MARGIN = 56;
  var BURN = !!DATA.burnSubtitles;
  var SUB_H = BURN ? 92 : 26;

  function accent() {
    return THEME.accent || (THEME.id === 'ink' ? '#a4262c' : (THEME.id === 'infographic' ? '#d4693b' : (THEME.id === 'chalk' ? '#ff9aa2' : '#ff7fa8')));
  }
  function cardFill() { return THEME.card || (LIGHT ? 'rgba(255,255,255,0.82)' : 'rgba(255,255,255,0.055)'); }
  function tintFill() { return LIGHT ? 'rgba(0,0,0,0.04)' : 'rgba(255,255,255,0.08)'; }
  function shadowCol() { return LIGHT ? 'rgba(40,40,70,0.13)' : 'rgba(0,0,0,0.38)'; }
  /** 用强调色做一层很淡的底（选中步骤 / 重点条） */
  function accentFill(a) {
    var c = accent();
    var m = /^#([0-9a-f]{6})$/i.exec(c);
    if (!m) return LIGHT ? 'rgba(224,68,122,0.10)' : 'rgba(255,127,168,0.16)';
    var n = parseInt(m[1], 16);
    return 'rgba(' + ((n >> 16) & 255) + ',' + ((n >> 8) & 255) + ',' + (n & 255) + ',' + (a == null ? 0.14 : a) + ')';
  }

  function fontOf(size, bold, italic) {
    return (italic ? 'italic ' : '') + (bold ? '700 ' : '500 ') + Math.max(8, Math.round(size)) + 'px ' + THEME.font;
  }
  function setFont(size, bold, italic) { ctx.font = fontOf(size, bold, italic); }
  function textW(s, size, bold, italic) { setFont(size, bold, italic); return ctx.measureText(String(s)).width; }

  function roundRect(x, y, w, h, r) {
    r = Math.max(0, Math.min(r, w / 2, h / 2));
    ctx.beginPath(); ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath();
  }
  /** 圆角卡片：底色 + 细描边 + 柔和投影 */
  function card(x, y, w, h, r, fill, stroke, lw, shadow) {
    ctx.save();
    if (shadow !== false) { ctx.shadowColor = shadowCol(); ctx.shadowBlur = 18; ctx.shadowOffsetY = 6; }
    ctx.fillStyle = fill || cardFill();
    roundRect(x, y, w, h, r == null ? 16 : r);
    ctx.fill();
    ctx.restore();
    if (stroke !== null) {
      ctx.save();
      ctx.strokeStyle = stroke || THEME.stroke;
      ctx.lineWidth = lw || 1.4;
      roundRect(x, y, w, h, r == null ? 16 : r);
      ctx.stroke();
      ctx.restore();
    }
  }

  /* ---- 探针：自检时记录每段文字的包围盒，用来断言「没有文字互相重叠」 ---- */
  var PROBE = null;
  var PROBE_GROUP = '';

  function txt(s, x, y, size, color, align, bold, italic, alpha, maxW) {
    s = String(s == null ? '' : s);
    if (!s) return;
    ctx.save();
    ctx.globalAlpha = ctx.globalAlpha * (alpha == null ? 1 : clamp(alpha, 0, 1));
    ctx.font = fontOf(size, bold, italic);
    var w = ctx.measureText(s).width;
    if (maxW && w > maxW) {
      // 单行放不下：先缩（最多到 72%），再截断
      var k = Math.max(0.72, maxW / w);
      size = size * k;
      ctx.font = fontOf(size, bold, italic);
      w = ctx.measureText(s).width;
      if (w > maxW) {
        var arr = Array.from(s);
        while (arr.length > 1 && ctx.measureText(arr.join('') + '…').width > maxW) arr.pop();
        s = arr.join('') + '…';
        w = ctx.measureText(s).width;
      }
    }
    ctx.fillStyle = color;
    ctx.textAlign = align || 'left';
    ctx.textBaseline = 'middle';
    if (THEME.id === 'anime') { ctx.shadowColor = color; ctx.shadowBlur = 10; }
    if (THEME.id === 'chalk') { ctx.shadowColor = 'rgba(255,255,255,0.35)'; ctx.shadowBlur = 3; }
    ctx.fillText(s, x, y);
    ctx.restore();
    if (PROBE && (alpha == null || alpha > 0.05)) {
      var x0 = align === 'center' ? x - w / 2 : (align === 'right' ? x - w : x);
      PROBE.push({ x: x0, y: y - size * 0.5, w: w, h: size, g: PROBE_GROUP, s: s.slice(0, 24) });
    }
  }

  var CLOSE_NO_START = '，。、！？；：）」』》〉】,.!?;:)]}”’…%';
  var OPEN_NO_END = '（「『《〈【([{“‘';
  var WORD_CH = /[A-Za-z0-9_\-+=^.'’\/²³⁴₀₁₂₃₄₅₆₇₈₉′<>≤≥×·]/;
  function tokens(s) {
    var out = [];
    var arr = Array.from(String(s == null ? '' : s));
    var buf = '';
    for (var i = 0; i < arr.length; i++) {
      var c = arr[i];
      if (WORD_CH.test(c)) { buf += c; continue; }
      if (buf) { out.push(buf); buf = ''; }
      out.push(c);
    }
    if (buf) out.push(buf);
    return out;
  }

  var WRAP_CACHE = {};
  /** 按实测宽度折行；maxLines>0 时超出部分截断并补「…」 */
  function wrapM(s, maxW, size, bold, italic, maxLines) {
    var key = [s, Math.round(maxW), Math.round(size), bold ? 1 : 0, italic ? 1 : 0, maxLines || 0, THEME.font].join('|');
    if (WRAP_CACHE[key]) return WRAP_CACHE[key];
    setFont(size, bold, italic);
    var paras = String(s == null ? '' : s).split(/\n/);
    var lines = [];
    for (var pi = 0; pi < paras.length; pi++) {
      var tk = tokens(paras[pi]);
      var line = '';
      for (var i = 0; i < tk.length; i++) {
        var t = tk[i];
        if (line === '' && /^\s+$/.test(t)) continue;
        var trial = line + t;
        if (ctx.measureText(trial).width <= maxW) { line = trial; continue; }
        if (line === '') {
          // 单个词就比整行还宽：按字符硬切
          var chars = Array.from(t);
          var part = '';
          for (var k = 0; k < chars.length; k++) {
            if (part && ctx.measureText(part + chars[k]).width > maxW) { lines.push(part); part = ''; }
            part += chars[k];
          }
          line = part;
          continue;
        }
        // 避头：句读符号不放行首，挤回上一行
        if (CLOSE_NO_START.indexOf(t) >= 0) { line = trial; continue; }
        // 避尾：上一行以开括号结尾时，把它带到下一行
        var lastCh = line.slice(-1);
        if (OPEN_NO_END.indexOf(lastCh) >= 0 && line.length > 1) {
          lines.push(line.slice(0, -1).replace(/\s+$/, ''));
          line = lastCh + (/^\s+$/.test(t) ? '' : t);
          continue;
        }
        lines.push(line.replace(/\s+$/, ''));
        line = /^\s+$/.test(t) ? '' : t;
      }
      if (line) lines.push(line.replace(/\s+$/, ''));
    }
    if (!lines.length) lines.push('');
    if (maxLines && lines.length > maxLines) {
      lines = lines.slice(0, maxLines);
      var last = Array.from(lines[maxLines - 1]);
      while (last.length && ctx.measureText(last.join('') + '…').width > maxW) last.pop();
      lines[maxLines - 1] = last.join('') + '…';
    }
    WRAP_CACHE[key] = lines;
    return lines;
  }

  /** 在 maxLines 行内放下：先逐级缩字号，缩到 minSize 仍放不下才截断 */
  function fitText(s, maxW, size, minSize, bold, italic, maxLines) {
    var sz = Math.round(size);
    var lo = Math.round(minSize);
    while (sz > lo) {
      var l = wrapM(s, maxW, sz, bold, italic, 0);
      if (l.length <= maxLines) return { lines: l, size: sz };
      sz -= 1;
    }
    return { lines: wrapM(s, maxW, lo, bold, italic, maxLines), size: lo };
  }

  /** 画一个多行文本块；y 是第一行的中线，返回块底 */
  function drawLines(f, x, y, lh, color, align, bold, italic, alpha) {
    for (var i = 0; i < f.lines.length; i++) txt(f.lines[i], x, y + i * lh, f.size, color, align, bold, italic, alpha);
    return y + f.lines.length * lh;
  }

  /* ---------------------------------------------------------- 分段版面 */
  function segFigure(seg) {
    return seg.figure && typeof seg.figure === 'object' && seg.figure.kind !== 'none' ? seg.figure : null;
  }
  function segImages(seg) {
    return Array.isArray(seg.images) ? seg.images.filter(function (x) { return x && x.src; }).slice(0, 2) : [];
  }

  /** 文字列的积木：要点 / 推导步骤 / 公式卡片，按比例 s 量出各自高度 */
  function buildBlocks(lines, steps, forms, w, s, centered) {
    var blocks = [];
    if (lines.length) {
      var items = [];
      var h = 0;
      var tw = centered ? w : w - 28;
      for (var i = 0; i < lines.length; i++) {
        var f = fitText(lines[i], tw, 27 * s, 18 * s, false, false, 3);
        var lh = f.size * 1.5;
        items.push({ f: f, lh: lh, h: f.lines.length * lh });
        h += f.lines.length * lh + (i ? 10 * s : 0);
      }
      blocks.push({ type: 'lines', items: items, h: h, gap: 10 * s });
    }
    if (steps.length) {
      var rows = [];
      var hs = 0;
      for (var j = 0; j < steps.length; j++) {
        var tex = mathToText(steps[j].tex);
        var tf = fitText(tex, w - 70, 28 * s, 17 * s, true, true, 2);
        var nf = steps[j].note ? fitText(String(steps[j].note), w - 70, 17 * s, 13, false, false, 2) : null;
        var th = tf.lines.length * tf.size * 1.3;
        var nh = nf ? nf.lines.length * nf.size * 1.42 + 6 : 0;
        var rh = Math.max(44 * s, th + nh + 22 * s);
        rows.push({ tf: tf, nf: nf, th: th, h: rh });
        hs += rh + (j ? 10 * s : 0);
      }
      blocks.push({ type: 'steps', rows: rows, h: hs, gap: 10 * s });
    }
    if (forms.length) {
      var cards = [];
      var hf = 0;
      for (var q = 0; q < forms.length; q++) {
        var ff = fitText(mathToText(forms[q]), w - 44, 33 * s, 18, true, true, 2);
        var ch = ff.lines.length * ff.size * 1.3 + 24 * s;
        cards.push({ f: ff, h: ch });
        hf += ch + (q ? 12 * s : 0);
      }
      blocks.push({ type: 'forms', cards: cards, h: hf, gap: 12 * s });
    }
    return blocks;
  }
  function blocksHeight(bs, s) {
    var h = 0;
    for (var i = 0; i < bs.length; i++) h += bs[i].h + (i ? 22 * s : 0);
    return h;
  }

  var LAYOUTS = [];
  function layoutOf(i) {
    if (!LAYOUTS[i]) LAYOUTS[i] = buildLayout(SEGS[i] || {}, i);
    return LAYOUTS[i];
  }

  function buildLayout(seg, idx) {
    var L = { idx: idx };
    var fig = segFigure(seg);
    var imgs = segImages(seg);
    var isPanels = !!(fig && fig.kind === 'panels');
    var lines = Array.isArray(seg.lines) ? seg.lines.map(String).filter(Boolean).slice(0, 4) : [];
    var steps = Array.isArray(seg.steps) ? seg.steps.filter(function (x) { return x && x.tex; }).slice(0, 6) : [];
    var forms = Array.isArray(seg.formulas) ? seg.formulas.map(String).filter(Boolean).slice(0, 3) : [];
    var hasVisual = !!fig || imgs.length > 0;
    var hasText = lines.length + steps.length + forms.length > 0;

    // 开场封面：第一段没有图、没有推导时，做成大标题页，而不是小字堆在左上角
    L.cover = idx === 0 && !hasVisual && !steps.length && !forms.length && lines.length <= 2;

    var headingText = String(seg.heading || (isPanels && fig.title) || '');
    L.heading = headingText && !L.cover ? fitText(headingText, W - MARGIN * 2 - 30, 36, 24, true, false, 1) : null;
    L.headingCenter = !hasVisual;
    L.sub = isPanels && fig.subtitle ? fitText(String(fig.subtitle), W - MARGIN * 2, 18, 14, false, false, 1) : null;
    L.emph = seg.emphasis ? fitText(String(seg.emphasis), W * 0.72 - 50, 26, 17, true, false, 1) : null;

    var top = L.heading ? 150 : 96;
    if (L.sub) top += 26;
    var bottom = H - SUB_H - (L.emph ? 66 : 0) - 16;
    L.top = top;
    L.bottom = bottom;
    L.emphY = H - SUB_H - 40;

    if (L.cover) {
      L.mode = 'cover';
      L.coverTitle = fitText(String(DATA.title || headingText || ''), W - 240, 54, 34, true, false, 2);
      L.coverSub = headingText && headingText !== DATA.title ? fitText(headingText, W - 300, 28, 20, false, false, 1) : null;
      L.coverLines = [];
      for (var c = 0; c < lines.length; c++) L.coverLines.push(fitText(lines[c], W - 320, 24, 17, false, false, 2));
      return L;
    }

    var avail = bottom - top;
    if (isPanels) {
      L.mode = 'panels';
      L.fig = { x: MARGIN, y: top, w: W - MARGIN * 2, h: avail };
      return L;
    }
    if (hasVisual && hasText) {
      L.mode = 'split';
      var fw = 650;
      L.fig = { x: MARGIN, y: top, w: fw, h: avail };
      L.text = { x: MARGIN + fw + 30, y: top, w: W - MARGIN - (MARGIN + fw + 30), h: avail };
    } else if (hasVisual) {
      L.mode = 'figure';
      var ww = Math.min(1040, W - MARGIN * 2);
      L.fig = { x: (W - ww) / 2, y: top, w: ww, h: avail };
    } else {
      L.mode = 'text';
      L.text = { x: (W - 960) / 2, y: top, w: 960, h: avail };
    }

    if (L.text) {
      var centered = L.mode === 'text';
      var s = 1;
      var bs = buildBlocks(lines, steps, forms, L.text.w, s, centered);
      while (blocksHeight(bs, s) > avail && s > 0.7) {
        s = Math.round((s - 0.05) * 100) / 100;
        bs = buildBlocks(lines, steps, forms, L.text.w, s, centered);
      }
      // 还放不下：按信息价值依次砍——多余公式 → 多余要点 → 步骤只留能放下的
      var guard = 0;
      while (blocksHeight(bs, s) > avail && guard++ < 20) {
        if (forms.length > 1) forms = forms.slice(0, forms.length - 1);
        else if (lines.length > 1) lines = lines.slice(0, lines.length - 1);
        else if (steps.length > 2) steps = steps.slice(0, steps.length - 1);
        else if (forms.length) forms = [];
        else if (lines.length && steps.length) lines = [];
        else break;
        bs = buildBlocks(lines, steps, forms, L.text.w, s, centered);
      }
      L.blocks = bs;
      L.scale = s;
      L.textH = Math.min(avail, blocksHeight(bs, s));
      L.centered = centered;
      L.nSteps = steps.length;
    }
    return L;
  }

  /* ================================================================ 图形
   * 每个绘制函数拿到的是一个盒子 b = {x, y, w, h}，只许画在盒子里（外层已经 clip）。
   */
  function niceStep(span) {
    var raw = span / 8;
    var p = Math.pow(10, Math.floor(Math.log(raw) / Math.LN10));
    var m = raw / p;
    return (m < 1.5 ? 1 : m < 3 ? 2 : m < 7 ? 5 : 10) * p;
  }
  function fmtNum(v) {
    var r = Math.round(v * 100) / 100;
    return Math.abs(r) < 1e-9 ? '0' : String(r);
  }
  function prettyExpr(ex) {
    return mathToText(String(ex || '').replace(/\*\*/g, '^').replace(/\*/g, '·').replace(/Math\./g, ''));
  }
  function arrowHead(x, y, ang, size, color) {
    ctx.save();
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(x - size * Math.cos(ang - 0.42), y - size * Math.sin(ang - 0.42));
    ctx.lineTo(x - size * Math.cos(ang + 0.42), y - size * Math.sin(ang + 0.42));
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }
  /** 带底色的小标签：图上的读数 / 点名 / 边上的字，不会被曲线和网格线糊住 */
  function tag(s, x, y, size, color, align, alpha) {
    s = String(s || '');
    if (!s) return;
    var w = textW(s, size, true, false) + 14;
    var x0 = align === 'right' ? x - w : (align === 'center' ? x - w / 2 : x);
    ctx.save();
    ctx.globalAlpha = ctx.globalAlpha * (alpha == null ? 1 : alpha);
    ctx.fillStyle = LIGHT ? 'rgba(255,255,255,0.88)' : 'rgba(10,14,28,0.72)';
    roundRect(x0, y - size * 0.72, w, size * 1.44, 7);
    ctx.fill();
    ctx.restore();
    txt(s, x0 + w / 2, y, size, color, 'center', true, false, alpha);
  }

  function drawAxes(fig, b, p, local, dur) {
    var F = THEME.figure;
    var xr = Array.isArray(fig.xRange) && fig.xRange.length >= 2 ? fig.xRange : [-3, 3];
    var yr = Array.isArray(fig.yRange) && fig.yRange.length >= 2 ? fig.yRange : [-2, 3];
    var x0 = Number(xr[0]), x1 = Number(xr[1]), y0 = Number(yr[0]), y1 = Number(yr[1]);
    if (!isFinite(x0) || !isFinite(x1) || x1 - x0 < 0.5) { x0 = -3; x1 = 3; }
    if (!isFinite(y0) || !isFinite(y1) || y1 - y0 < 0.5) { y0 = -2; y1 = 3; }
    var fns = Array.isArray(fig.functions) ? fig.functions.slice(0, 3) : [];
    var mo = fig.motion && typeof fig.motion === 'object' ? fig.motion : null;
    // 图例 / 读数单独占一条带，不再压在绘图区上（以前会和 y 轴标签、点的标注撞在一起）
    var nRead = mo ? (mo.param ? 1 : 1 + (mo.readout ? 1 : 0)) : 0;
    var bandH = Math.max(fns.length * 24, nRead * 30);
    var px = b.x + 46, py = b.y + 30 + (bandH ? bandH + 8 : 0), pw = b.w - 70;
    var ph = b.y + b.h - 34 - py;
    var mx = function (x) { return px + ((x - x0) / (x1 - x0)) * pw; };
    var my = function (y) { return py + ph - ((y - y0) / (y1 - y0)) * ph; };
    var ax = clamp(0, x0, x1), ay = clamp(0, y0, y1);

    // 网格 + 刻度
    var sx = niceStep(x1 - x0), sy = niceStep(y1 - y0);
    ctx.save();
    ctx.globalAlpha = ctx.globalAlpha * clamp(p * 3, 0, 1);
    ctx.strokeStyle = THEME.dim;
    ctx.lineWidth = 1;
    var gA = ctx.globalAlpha;
    PROBE_GROUP = 'tick';
    for (var gx = Math.ceil(x0 / sx) * sx; gx <= x1 + 1e-9; gx += sx) {
      ctx.globalAlpha = gA * 0.13;
      ctx.beginPath(); ctx.moveTo(mx(gx), py); ctx.lineTo(mx(gx), py + ph); ctx.stroke();
      if (Math.abs(gx - ax) > 1e-9) {
        ctx.globalAlpha = gA;
        txt(fmtNum(gx), mx(gx), Math.min(py + ph + 14, my(ay) + 16), 14, THEME.dim, 'center', false, false, 0.85);
      }
    }
    for (var gy = Math.ceil(y0 / sy) * sy; gy <= y1 + 1e-9; gy += sy) {
      ctx.globalAlpha = gA * 0.13;
      ctx.beginPath(); ctx.moveTo(px, my(gy)); ctx.lineTo(px + pw, my(gy)); ctx.stroke();
      if (Math.abs(gy - ay) > 1e-9) {
        ctx.globalAlpha = gA;
        txt(fmtNum(gy), Math.max(px - 8, mx(ax) - 8), my(gy), 14, THEME.dim, 'right', false, false, 0.85);
      }
    }
    // 坐标轴（带箭头）
    ctx.globalAlpha = gA * 0.9;
    ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(px - 6, my(ay)); ctx.lineTo(px + pw + 10, my(ay)); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(mx(ax), py + ph + 6); ctx.lineTo(mx(ax), py - 10); ctx.stroke();
    arrowHead(px + pw + 14, my(ay), 0, 10, THEME.dim);
    arrowHead(mx(ax), py - 14, -Math.PI / 2, 10, THEME.dim);
    ctx.restore();
    PROBE_GROUP = 'fig';
    txt('x', px + pw + 10, my(ay) - 16, 17, THEME.dim, 'center', false, true);
    txt('y', mx(ax) + 16, py - 10, 17, THEME.dim, 'center', false, true);

    var compiled = [], compiledP = [], names = [];
    for (var fi = 0; fi < fns.length; fi++) {
      var ex = typeof fns[fi] === 'string' ? fns[fi] : (fns[fi] && fns[fi].expr);
      compiled.push(compileFn(ex));
      compiledP.push(compileFnP(ex));
      names.push(prettyExpr(ex));
    }
    var moVal = 0;
    if (mo && dur > 0) {
      var span = Math.max(0.8, dur - 1.6);
      var moT = clamp((local - 1.0) / span, 0, 1);
      var eased = mo.loop ? 0.5 - 0.5 * Math.cos(moT * Math.PI * 2) : 0.5 - 0.5 * Math.cos(moT * Math.PI);
      var a0 = Number(mo.from), a1 = Number(mo.to);
      if (isFinite(a0) && isFinite(a1)) moVal = a0 + (a1 - a0) * eased;
    }
    var colors = [F.curve, F.aux, F.mark];

    ctx.save();
    ctx.beginPath(); ctx.rect(px - 2, py - 2, pw + 4, ph + 4); ctx.clip();
    function plot(f, color, width, upto, withA) {
      ctx.save();
      ctx.strokeStyle = color; ctx.lineWidth = width; ctx.lineJoin = 'round'; ctx.lineCap = 'round';
      if (!LIGHT) { ctx.shadowColor = color; ctx.shadowBlur = 8; }
      ctx.beginPath();
      var started = false, total = 320, last = Math.floor(total * clamp(upto, 0, 1));
      for (var si = 0; si <= last; si++) {
        var xx = x0 + (x1 - x0) * si / total, yy;
        try { yy = withA ? f(xx, moVal) : f(xx); } catch (e) { started = false; continue; }
        if (!isFinite(yy) || yy < y0 - (y1 - y0) || yy > y1 + (y1 - y0)) { started = false; continue; }
        if (!started) { ctx.moveTo(mx(xx), my(yy)); started = true; } else ctx.lineTo(mx(xx), my(yy));
      }
      ctx.stroke();
      ctx.restore();
    }
    for (var ci = 0; ci < compiled.length; ci++) {
      if (!compiled[ci]) continue;
      if (mo && mo.param && ci === 0 && compiledP[0]) continue;
      plot(compiled[ci], colors[ci % 3], 3.4, (p - ci * 0.08) * 1.2, false);
    }
    // 参数模式：a 变，图就变
    if (mo && mo.param && compiledP[0]) plot(compiledP[0], THEME.heading, 3.6, Math.max(0.02, p * 1.2), true);

    var curves = Array.isArray(fig.curves) ? fig.curves.slice(0, 3) : [];
    for (var cv2 = 0; cv2 < curves.length; cv2++) {
      var pts = curves[cv2];
      if (!Array.isArray(pts) || pts.length < 2) continue;
      ctx.save(); ctx.strokeStyle = F.aux; ctx.lineWidth = 3; ctx.beginPath();
      var nUp = Math.max(2, Math.floor(pts.length * clamp(p * 1.2, 0, 1)));
      for (var qi = 0; qi < nUp; qi++) {
        var qx = mx(Number(pts[qi][0])), qy = my(Number(pts[qi][1]));
        if (qi === 0) ctx.moveTo(qx, qy); else ctx.lineTo(qx, qy);
      }
      ctx.stroke(); ctx.restore();
    }
    var lns = Array.isArray(fig.lines) ? fig.lines.slice(0, 4) : [];
    for (var li = 0; li < lns.length; li++) {
      var ln = lns[li];
      if (!Array.isArray(ln) || ln.length < 2 || !Array.isArray(ln[0]) || !Array.isArray(ln[1])) continue;
      var lp = clamp((p - 0.3) / 0.4, 0, 1);
      if (lp <= 0) continue;
      var lx0 = Number(ln[0][0]), ly0 = Number(ln[0][1]), lx1 = Number(ln[1][0]), ly1 = Number(ln[1][1]);
      ctx.save(); ctx.strokeStyle = F.aux; ctx.lineWidth = 2.2; ctx.setLineDash([8, 6]);
      ctx.beginPath(); ctx.moveTo(mx(lx0), my(ly0));
      ctx.lineTo(mx(lx0 + (lx1 - lx0) * lp), my(ly0 + (ly1 - ly0) * lp)); ctx.stroke(); ctx.restore();
    }
    // 固定切线
    if (compiled[0] && Array.isArray(fig.tangents) && p > 0.55) {
      for (var ti = 0; ti < Math.min(fig.tangents.length, 3); ti++) {
        var tv = Array.isArray(fig.tangents[ti]) ? fig.tangents[ti][0] : fig.tangents[ti];
        var xv = Number(tv);
        if (!isFinite(xv)) continue;
        var sl0;
        try { sl0 = (compiled[0](xv + 1e-4) - compiled[0](xv - 1e-4)) / 2e-4; } catch (e) { continue; }
        if (!isFinite(sl0)) continue;
        var yv0 = compiled[0](xv), half0 = (x1 - x0) * 0.22;
        ctx.save(); ctx.strokeStyle = F.mark; ctx.lineWidth = 2.4; ctx.setLineDash([9, 7]);
        ctx.globalAlpha = ctx.globalAlpha * clamp((p - 0.55) / 0.3, 0, 1);
        ctx.beginPath();
        ctx.moveTo(mx(xv - half0), my(yv0 - sl0 * half0));
        ctx.lineTo(mx(xv + half0), my(yv0 + sl0 * half0));
        ctx.stroke(); ctx.restore();
      }
    }
    // 动点 + 跟随切线
    var readout = [];
    if (mo && !mo.param && compiled[0] && local > 0.9) {
      var fx = compiled[0], yv, sl;
      try { yv = fx(moVal); sl = (fx(moVal + 1e-4) - fx(moVal - 1e-4)) / 2e-4; } catch (e) { yv = NaN; }
      if (isFinite(yv)) {
        var dpx = mx(moVal), dpy = my(yv);
        ctx.save();
        ctx.strokeStyle = THEME.dim; ctx.globalAlpha = ctx.globalAlpha * 0.6; ctx.lineWidth = 1.4; ctx.setLineDash([5, 5]);
        ctx.beginPath(); ctx.moveTo(dpx, my(ay)); ctx.lineTo(dpx, dpy); ctx.stroke();
        ctx.restore();
        if (isFinite(sl)) {
          var half = (x1 - x0) * 0.2;
          ctx.save(); ctx.strokeStyle = F.mark; ctx.lineWidth = 2.6;
          ctx.beginPath(); ctx.moveTo(mx(moVal - half), my(yv - sl * half)); ctx.lineTo(mx(moVal + half), my(yv + sl * half)); ctx.stroke();
          ctx.restore();
        }
        ctx.save();
        ctx.fillStyle = F.mark; ctx.beginPath(); ctx.arc(dpx, dpy, 7.5, 0, Math.PI * 2); ctx.fill();
        ctx.strokeStyle = LIGHT ? '#ffffff' : '#0b1020'; ctx.lineWidth = 2.5; ctx.stroke();
        ctx.restore();
        readout.push({ s: 'x = ' + moVal.toFixed(2), c: F.mark });
        if (mo.readout && isFinite(sl)) readout.push({ s: 'f′(x) = ' + sl.toFixed(2), c: THEME.heading });
      }
    }
    if (mo && mo.param) readout.push({ s: String(mo.param) + ' = ' + moVal.toFixed(2), c: THEME.heading });
    // 标注点
    var pts2 = Array.isArray(fig.points) ? fig.points.slice(0, 6) : [];
    var pa = clamp((p - 0.6) / 0.3, 0, 1);
    if (pa > 0) {
      for (var pi = 0; pi < pts2.length; pi++) {
        if (!Array.isArray(pts2[pi])) continue;
        var ppx = mx(Number(pts2[pi][0]) || 0), ppy = my(Number(pts2[pi][1]) || 0);
        ctx.save(); ctx.globalAlpha = ctx.globalAlpha * pa;
        ctx.fillStyle = F.mark; ctx.beginPath(); ctx.arc(ppx, ppy, 6, 0, Math.PI * 2); ctx.fill();
        ctx.restore();
        if (pts2[pi][2]) {
          // 标签放在离画布中心更远的一侧，避免压到曲线中段
          var right = ppx < px + pw * 0.7;
          tag(pts2[pi][2], ppx + (right ? 12 : -12), ppy - 18, 16, F.label, right ? 'left' : 'right', pa);
        }
      }
    }
    ctx.restore();

    // 图例（左上）与读数（右上）：都在绘图区外沿，彼此错开
    var lgY = b.y + 14;
    for (var ni = 0; ni < names.length; ni++) {
      if (!names[ni] || !compiled[ni]) continue;
      var lx = b.x + 50;
      ctx.save(); ctx.fillStyle = colors[ni % 3]; ctx.fillRect(lx, lgY + ni * 24 - 2, 18, 4); ctx.restore();
      txt('y = ' + names[ni], lx + 26, lgY + ni * 24, 16, colors[ni % 3], 'left', true, true, clamp(p * 2, 0, 1), b.w * 0.5);
    }
    for (var ri = 0; ri < readout.length; ri++) tag(readout[ri].s, b.x + b.w - 14, b.y + 16 + ri * 30, 16, readout[ri].c, 'right');
  }

  function drawEllipse(fig, b, p) {
    var F = THEME.figure;
    var a = Math.max(0.3, Number(fig.a) || 2), bb = Math.max(0.3, Number(fig.b) || 1);
    var cx = b.x + b.w / 2, cy = b.y + b.h / 2;
    var S = Math.min((b.w * 0.8) / (2 * a), (b.h * 0.8) / (2 * bb));
    ctx.save();
    ctx.strokeStyle = THEME.dim; ctx.globalAlpha = ctx.globalAlpha * 0.5; ctx.lineWidth = 1.4;
    ctx.beginPath(); ctx.moveTo(cx - a * S - 30, cy); ctx.lineTo(cx + a * S + 30, cy); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(cx, cy + bb * S + 24); ctx.lineTo(cx, cy - bb * S - 24); ctx.stroke();
    ctx.restore();
    // 焦点
    var c = Math.sqrt(Math.abs(a * a - bb * bb));
    if (p > 0.5 && a >= bb) {
      for (var k = -1; k <= 1; k += 2) {
        ctx.save(); ctx.globalAlpha = ctx.globalAlpha * clamp((p - 0.5) / 0.3, 0, 1);
        ctx.fillStyle = THEME.heading; ctx.beginPath(); ctx.arc(cx + k * c * S, cy, 4.5, 0, Math.PI * 2); ctx.fill(); ctx.restore();
      }
      txt('F₁', cx - c * S, cy + 18, 15, THEME.dim, 'center', false, true, clamp((p - 0.5) / 0.3, 0, 1));
      txt('F₂', cx + c * S, cy + 18, 15, THEME.dim, 'center', false, true, clamp((p - 0.5) / 0.3, 0, 1));
    }
    ctx.save();
    ctx.strokeStyle = F.aux; ctx.lineWidth = 3.2;
    if (!LIGHT) { ctx.shadowColor = F.aux; ctx.shadowBlur = 10; }
    ctx.beginPath();
    ctx.ellipse(cx, cy, a * S, bb * S, 0, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * clamp(p * 1.25, 0.02, 1));
    ctx.stroke();
    ctx.restore();
    if (p < 0.8) return;
    var al = clamp((p - 0.8) / 0.2, 0, 1);
    var chords = Array.isArray(fig.chords) ? fig.chords.slice(0, 4) : [];
    for (var ci = 0; ci < chords.length; ci++) {
      if (!Array.isArray(chords[ci])) continue;
      var t1 = Number(chords[ci][0]) || 0, t2 = Number(chords[ci][1]) || 0;
      ctx.save(); ctx.globalAlpha = ctx.globalAlpha * al; ctx.strokeStyle = F.curve; ctx.lineWidth = 3; ctx.beginPath();
      ctx.moveTo(cx + a * S * Math.cos(t1), cy - bb * S * Math.sin(t1));
      ctx.lineTo(cx + a * S * Math.cos(t2), cy - bb * S * Math.sin(t2)); ctx.stroke(); ctx.restore();
    }
    var pts = Array.isArray(fig.points) ? fig.points.slice(0, 6) : [];
    for (var pi = 0; pi < pts.length; pi++) {
      if (!Array.isArray(pts[pi])) continue;
      var ppx = cx + (Number(pts[pi][0]) || 0) * S, ppy = cy - (Number(pts[pi][1]) || 0) * S;
      ctx.save(); ctx.globalAlpha = ctx.globalAlpha * al; ctx.fillStyle = F.mark; ctx.beginPath(); ctx.arc(ppx, ppy, 6, 0, Math.PI * 2); ctx.fill(); ctx.restore();
      if (pts[pi][2]) tag(pts[pi][2], ppx + (ppx >= cx ? 12 : -12), ppy - 18, 16, F.label, ppx >= cx ? 'left' : 'right', al);
    }
  }

  function drawBars(fig, b, p) {
    var F = THEME.figure;
    var items = Array.isArray(fig.items) ? fig.items.slice(0, 6) : [];
    if (!items.length) return;
    var max = 0;
    for (var i = 0; i < items.length; i++) max = Math.max(max, Math.abs(Number(items[i].value) || 0));
    if (!(max > 0)) max = 1;
    var n = items.length;
    var slot = (b.w - 60) / n;
    var bw = Math.min(110, slot * 0.62);
    var labelH = 52;
    var base = b.y + b.h - labelH - 10;
    var topY = b.y + 40;
    ctx.save(); ctx.strokeStyle = THEME.dim; ctx.globalAlpha = ctx.globalAlpha * 0.6; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(b.x + 24, base); ctx.lineTo(b.x + b.w - 24, base); ctx.stroke(); ctx.restore();
    for (var k = 0; k < n; k++) {
      var v = Number(items[k].value) || 0;
      var full = (Math.abs(v) / max) * (base - topY);
      var gp = easeOut(clamp(p * 1.3 - k * 0.1, 0, 1));
      var hgt = full * gp;
      var cx = b.x + 30 + slot * (k + 0.5);
      ctx.save();
      var col = k % 2 === 0 ? F.curve : F.aux;
      var g = ctx.createLinearGradient(0, base - hgt, 0, base);
      g.addColorStop(0, col); g.addColorStop(1, LIGHT ? col : 'rgba(255,255,255,0.15)');
      ctx.fillStyle = g;
      if (!LIGHT) { ctx.shadowColor = col; ctx.shadowBlur = 12; }
      roundRect(cx - bw / 2, base - hgt, bw, Math.max(1, hgt), 8); ctx.fill();
      ctx.restore();
      if (gp > 0.2) txt(fmtNum(v * gp), cx, base - hgt - 16, 19, THEME.text, 'center', true, false, gp);
      var lf = fitText(String(items[k].label || ''), slot - 10, 17, 12, false, false, 2);
      drawLines(lf, cx, base + 18, lf.size * 1.3, THEME.dim, 'center', false, false, clamp(p * 2, 0, 1));
    }
  }

  function drawTimeline(fig, b, p) {
    var F = THEME.figure;
    var evs = Array.isArray(fig.events) ? fig.events.slice(0, 6) : [];
    if (!evs.length) return;
    var y = b.y + b.h / 2;
    var xa = b.x + 30, xb = b.x + b.w - 30;
    var slot = (xb - xa) / evs.length;
    ctx.save();
    ctx.strokeStyle = THEME.dim; ctx.lineWidth = 4; ctx.lineCap = 'round'; ctx.globalAlpha = ctx.globalAlpha * 0.7;
    ctx.beginPath(); ctx.moveTo(xa, y); ctx.lineTo(xa + (xb - xa) * clamp(p * 1.2, 0, 1), y); ctx.stroke();
    ctx.restore();
    var room = b.h / 2 - 34;
    for (var i = 0; i < evs.length; i++) {
      var ap = ease(clamp(p * 1.35 - i * 0.13, 0, 1));
      if (ap <= 0.01) continue;
      var ex = xa + slot * (i + 0.5);
      var up = i % 2 === 0;
      // 上下交替：相邻两个事件的说明错开，宽度上限放宽到 1.8 个槽位也不会互相压
      var tw = Math.min(slot * 1.8, 260);
      var lf = fitText(String(evs[i].label || ''), tw, 21, 14, true, false, 1);
      var nf = evs[i].note ? fitText(String(evs[i].note), tw, 16, 12, false, false, 3) : null;
      var blockH = lf.size * 1.3 + (nf ? 6 + nf.lines.length * nf.size * 1.38 : 0);
      if (blockH > room && nf) nf = fitText(String(evs[i].note), tw, 14, 12, false, false, Math.max(1, Math.floor((room - lf.size * 1.3 - 6) / 18)));
      blockH = lf.size * 1.3 + (nf ? 6 + nf.lines.length * nf.size * 1.38 : 0);
      var col = i % 2 === 0 ? F.mark : F.curve;
      ctx.save(); ctx.globalAlpha = ctx.globalAlpha * ap;
      ctx.fillStyle = col; ctx.beginPath(); ctx.arc(ex, y, 9, 0, Math.PI * 2); ctx.fill();
      ctx.strokeStyle = col; ctx.lineWidth = 2;
      ctx.beginPath(); ctx.moveTo(ex, y + (up ? -12 : 12)); ctx.lineTo(ex, y + (up ? -26 : 26)); ctx.stroke();
      ctx.restore();
      var top = up ? y - 30 - blockH : y + 30;
      var cy = top + lf.size * 0.65;
      txt(lf.lines[0], ex, cy, lf.size, THEME.heading, 'center', true, false, ap);
      if (nf) drawLines(nf, ex, cy + lf.size * 0.65 + 6 + nf.size * 0.7, nf.size * 1.38, THEME.dim, 'center', false, false, ap);
    }
  }

  /* ---- 句子成分：成分标注分两层错开，相邻的短词不会把标注挤在一起 ---- */
  function drawSentence(fig, b, p) {
    var toks = Array.isArray(fig.tokens) ? fig.tokens.slice(0, 10) : [];
    if (!toks.length) return;
    var text = toks.map(function (t) { return String((t && t.t) || ''); });
    var size = 58, gap = 26, roleSize = 19;
    var ws = [], total = 0;
    for (var guard = 0; guard < 12; guard++) {
      ws = text.map(function (t) { return textW(t, size, true, false); });
      total = ws.reduce(function (a, c) { return a + c; }, 0) + gap * (toks.length - 1);
      if (total <= b.w - 40 || size <= 22) break;
      size -= 3; gap = Math.max(10, gap - 1);
    }
    var cy = b.y + b.h * 0.56;
    var x = b.x + (b.w - total) / 2;
    var centers = [];
    for (var i = 0; i < toks.length; i++) { centers.push(x + ws[i] / 2); x += ws[i] + gap; }
    // 标注分层：和同层上一个重叠就放到上一层
    var rows = [], rowRight = [-1e9, -1e9, -1e9];
    for (var r = 0; r < toks.length; r++) {
      var role = toks[r] && toks[r].role ? String(toks[r].role) : '';
      if (!role) { rows.push(-1); continue; }
      var rw = textW(role, roleSize, false, false) + 12;
      var lvl = 0;
      while (lvl < 2 && centers[r] - rw / 2 < rowRight[lvl] + 6) lvl++;
      rows.push(lvl);
      rowRight[lvl] = centers[r] + rw / 2;
    }
    for (var k = 0; k < toks.length; k++) {
      var t = toks[k] || {};
      var ap = ease((p - k * 0.06) / 0.3);
      if (ap <= 0.01) continue;
      var hl = !!t.hl;
      var bx = centers[k] - ws[k] / 2;
      if (hl) {
        ctx.save(); ctx.globalAlpha = ctx.globalAlpha * ap;
        ctx.fillStyle = accentFill(0.16);
        roundRect(bx - 10, cy - size * 0.72, ws[k] + 20, size * 1.44, 12); ctx.fill();
        ctx.strokeStyle = accent(); ctx.lineWidth = 3; ctx.stroke();
        ctx.restore();
      }
      txt(text[k], centers[k], cy + (1 - ap) * 14, size, hl ? accent() : THEME.text, 'center', true, false, ap);
      if (rows[k] >= 0) {
        var ry = cy - size * 0.8 - 24 - rows[k] * 32;
        ctx.save(); ctx.globalAlpha = ctx.globalAlpha * ap * 0.8;
        ctx.strokeStyle = THEME.stroke; ctx.lineWidth = 1.5;
        ctx.beginPath(); ctx.moveTo(centers[k], cy - size * 0.75); ctx.lineTo(centers[k], ry + 11); ctx.stroke();
        ctx.restore();
        txt(String(t.role), centers[k], ry, roleSize, hl ? accent() : THEME.dim, 'center', false, false, ap);
      }
    }
    if (fig.caption) {
      var cf = fitText(String(fig.caption), b.w - 60, 20, 15, false, false, 2);
      drawLines(cf, b.x + b.w / 2, cy + size * 0.9 + 26, cf.size * 1.4, THEME.dim, 'center', false, false, ease((p - 0.5) / 0.4));
    }
  }

  /* ---- 对照表：列宽按内容分配，单元格最多两行，行高按实际行数算 ---- */
  function drawTable(fig, b, p) {
    var cols = Array.isArray(fig.columns) ? fig.columns.slice(0, 4).map(String) : [];
    var rows = Array.isArray(fig.rows) ? fig.rows.slice(0, 6) : [];
    if (!cols.length || !rows.length) return;
    var nc = cols.length;
    var cw = Math.min(b.w - 20, 920);
    var want = [];
    for (var c = 0; c < nc; c++) {
      var m = textW(cols[c], 20, true, false);
      for (var r = 0; r < rows.length; r++) {
        var cell = rows[r] && rows[r][c] !== undefined ? String(rows[r][c]) : '';
        m = Math.max(m, Math.min(textW(cell, 19, false, false), 320));
      }
      want.push(m + 28);
    }
    var sum = want.reduce(function (a, x) { return a + x; }, 0);
    var colW = want.map(function (x) { return Math.max(cw / nc * 0.55, x / sum * cw); });
    var sumW = colW.reduce(function (a, x) { return a + x; }, 0);
    colW = colW.map(function (x) { return x * cw / sumW; });
    var size = 23, headSize = 23, plan;
    for (var guard = 0; guard < 8; guard++) {
      plan = { head: [], rows: [], hh: 0, rh: [] };
      for (var hc = 0; hc < nc; hc++) plan.head.push(fitText(cols[hc], colW[hc] - 20, headSize, 13, true, false, 2));
      plan.hh = Math.max.apply(null, plan.head.map(function (f) { return f.lines.length * f.size * 1.3; })) + 20;
      var totalH = plan.hh;
      for (var rr = 0; rr < rows.length; rr++) {
        var line = [];
        for (var cc = 0; cc < nc; cc++) {
          var v = rows[rr] && rows[rr][cc] !== undefined ? String(rows[rr][cc]) : '';
          line.push(fitText(v, colW[cc] - 20, size, 12, cc === 0, false, 2));
        }
        var hgt = Math.max.apply(null, line.map(function (f) { return f.lines.length * f.size * 1.32; })) + 20;
        plan.rows.push(line); plan.rh.push(hgt); totalH += hgt;
      }
      plan.total = totalH;
      if (totalH <= b.h - 10) break;
      size -= 1.5; headSize -= 1;
    }
    var x0 = b.x + (b.w - cw) / 2;
    var y0 = b.y + Math.max(0, (b.h - plan.total) / 2);
    var hap = ease(p / 0.35);
    ctx.save(); ctx.globalAlpha = ctx.globalAlpha * hap;
    card(x0, y0, cw, plan.total, 14, cardFill(), THEME.stroke, 1.4);
    ctx.fillStyle = accentFill(0.16);
    roundRect(x0, y0, cw, plan.hh, 14); ctx.fill();
    ctx.restore();
    var cx = x0;
    for (var h2 = 0; h2 < nc; h2++) {
      drawLines(plan.head[h2], cx + colW[h2] / 2, y0 + plan.hh / 2 - (plan.head[h2].lines.length - 1) * plan.head[h2].size * 0.65, plan.head[h2].size * 1.3, THEME.heading, 'center', true, false, hap);
      cx += colW[h2];
    }
    var ry = y0 + plan.hh;
    for (var r2 = 0; r2 < plan.rows.length; r2++) {
      var ap = ease((p * 1.3 - 0.2 - r2 * 0.12) / 0.4);
      if (ap > 0.01) {
        ctx.save(); ctx.globalAlpha = ctx.globalAlpha * ap;
        ctx.strokeStyle = THEME.stroke; ctx.lineWidth = 1;
        ctx.beginPath(); ctx.moveTo(x0 + 12, ry); ctx.lineTo(x0 + cw - 12, ry); ctx.stroke();
        if (r2 % 2 === 1) { ctx.fillStyle = tintFill(); ctx.fillRect(x0 + 1, ry, cw - 2, plan.rh[r2]); }
        ctx.restore();
        var cx2 = x0;
        for (var c2 = 0; c2 < nc; c2++) {
          var f = plan.rows[r2][c2];
          drawLines(f, cx2 + colW[c2] / 2, ry + plan.rh[r2] / 2 - (f.lines.length - 1) * f.size * 0.66, f.size * 1.32, c2 === 0 ? THEME.heading : THEME.text, 'center', c2 === 0, false, ap);
          cx2 += colW[c2];
        }
      }
      ry += plan.rh[r2];
    }
    // 竖分隔线
    ctx.save(); ctx.globalAlpha = ctx.globalAlpha * hap * 0.7; ctx.strokeStyle = THEME.stroke; ctx.lineWidth = 1;
    var vx = x0;
    for (var c3 = 0; c3 < nc - 1; c3++) { vx += colW[c3]; ctx.beginPath(); ctx.moveTo(vx, y0 + 8); ctx.lineTo(vx, y0 + plan.total - 8); ctx.stroke(); }
    ctx.restore();
  }

  /* ---- 卡片：标题 + 要点；内容高度超出卡片就截断并补「…」 ---- */
  function drawCards(fig, b, p) {
    var items = Array.isArray(fig.items) ? fig.items.slice(0, 3) : [];
    if (!items.length) return;
    var n = items.length, gap = 20;
    var totalW = Math.min(b.w - 10, n * 320 + gap * (n - 1));
    var cw = (totalW - gap * (n - 1)) / n;
    var ch = Math.min(b.h - 10, 340);
    var x0 = b.x + (b.w - totalW) / 2;
    var y0 = b.y + (b.h - ch) / 2;
    for (var i = 0; i < n; i++) {
      var ap = ease((p - i * 0.08) / 0.32);
      if (ap <= 0.01) continue;
      var it = items[i] || {};
      var x = x0 + i * (cw + gap);
      var y = y0 + (1 - ap) * 18;
      ctx.save(); ctx.globalAlpha = ctx.globalAlpha * ap;
      card(x, y, cw, ch, 16);
      ctx.fillStyle = i === 0 ? accent() : THEME.heading;
      roundRect(x + 18, y + 18, 44, 6, 3); ctx.fill();
      ctx.restore();
      var tf = fitText(String(it.title || ''), cw - 36, 25, 17, true, false, 2);
      var yy = drawLines(tf, x + 18, y + 46, tf.size * 1.25, THEME.heading, 'left', true, false, ap);
      yy += 10;
      var ls = Array.isArray(it.lines) ? it.lines.slice(0, 5) : [];
      var limit = y + ch - 16;
      for (var k = 0; k < ls.length; k++) {
        var la = ease((ap - 0.25 - k * 0.1) / 0.4);
        var lf = fitText(String(ls[k]), cw - 52, 18, 14, false, false, 3);
        var lh = lf.size * 1.45;
        var room = Math.floor((limit - yy) / lh);
        if (room <= 0) break;
        if (lf.lines.length > room) lf = { lines: wrapM(String(ls[k]), cw - 52, lf.size, false, false, room), size: lf.size };
        ctx.save(); ctx.globalAlpha = ctx.globalAlpha * Math.max(0, la);
        ctx.fillStyle = i === 0 ? accent() : THEME.heading;
        ctx.beginPath(); ctx.arc(x + 24, yy + lh * 0.5, 3.2, 0, Math.PI * 2); ctx.fill();
        ctx.restore();
        drawLines(lf, x + 36, yy + lh * 0.5, lh, THEME.text, 'left', false, false, Math.max(0, la));
        yy += lf.lines.length * lh + 8;
      }
    }
  }

  /* ---- 流程：每一步一个圆角框，框高按文字行数算，箭头连接 ---- */
  function drawFlow(fig, b, p) {
    var steps = Array.isArray(fig.steps) ? fig.steps.slice(0, 6).map(String) : [];
    if (!steps.length) return;
    var bw = Math.min(b.w - 40, 560);
    var size = 22, fits, total;
    for (var guard = 0; guard < 8; guard++) {
      fits = steps.map(function (s) { return fitText(s, bw - 64, size, 13, false, false, 2); });
      total = 0;
      for (var i = 0; i < fits.length; i++) total += fits[i].lines.length * fits[i].size * 1.35 + 24 + (i ? 26 : 0);
      if (total <= b.h - 10) break;
      size -= 1.5;
    }
    var x0 = b.x + (b.w - bw) / 2;
    var y = b.y + Math.max(0, (b.h - total) / 2);
    for (var k = 0; k < steps.length; k++) {
      var f = fits[k];
      var bh = f.lines.length * f.size * 1.35 + 24;
      var ap = ease((p - k * 0.1) / 0.32);
      var last = k === steps.length - 1;
      if (ap > 0.01) {
        ctx.save(); ctx.globalAlpha = ctx.globalAlpha * ap;
        card(x0, y + (1 - ap) * 12, bw, bh, 14, last ? accentFill(0.14) : cardFill(), last ? accent() : THEME.stroke, last ? 2.4 : 1.4);
        ctx.fillStyle = last ? accent() : THEME.heading;
        ctx.beginPath(); ctx.arc(x0 + 26, y + (1 - ap) * 12 + bh / 2, 12, 0, Math.PI * 2); ctx.fill();
        ctx.restore();
        txt(String(k + 1), x0 + 26, y + (1 - ap) * 12 + bh / 2, 14, LIGHT ? '#ffffff' : '#0b1020', 'center', true, false, ap);
        drawLines(f, x0 + 50, y + (1 - ap) * 12 + bh / 2 - (f.lines.length - 1) * f.size * 0.675, f.size * 1.35, THEME.text, 'left', last, false, ap);
      }
      y += bh;
      if (!last) {
        var aa = ease((p - k * 0.1 - 0.12) / 0.3);
        if (aa > 0.01) {
          ctx.save(); ctx.globalAlpha = ctx.globalAlpha * aa;
          ctx.strokeStyle = THEME.dim; ctx.lineWidth = 2;
          ctx.beginPath(); ctx.moveTo(x0 + bw / 2, y + 4); ctx.lineTo(x0 + bw / 2, y + 18); ctx.stroke();
          ctx.restore();
          arrowHead(x0 + bw / 2, y + 23, Math.PI / 2, 9, THEME.dim);
        }
        y += 26;
      }
    }
  }

  /* ---- 节点 + 箭头：边从节点边缘出发，边上的字带底色 ---- */
  function drawArrows(fig, b, p) {
    var nodes = Array.isArray(fig.nodes) ? fig.nodes.slice(0, 7) : [];
    var edges = Array.isArray(fig.edges) ? fig.edges.slice(0, 8) : [];
    if (!nodes.length) return;
    var capH = fig.caption ? 44 : 0;
    var ax = b.x + 70, ay = b.y + 40, aw = b.w - 140, ah = b.h - 80 - capH;
    var byId = {}, geo = {};
    for (var i = 0; i < nodes.length; i++) {
      var nd = nodes[i] || {};
      var id = String(nd.id != null ? nd.id : i);
      byId[id] = nd;
      var label = String(nd.label || nd.id || '');
      var lf = fitText(label, 220, 26, 16, true, false, 2);
      var w = Math.max.apply(null, lf.lines.map(function (l) { return textW(l, lf.size, true, false); })) + 30;
      var h = lf.lines.length * lf.size * 1.3 + 20;
      var nx = Number(nd.x), ny = Number(nd.y);
      geo[id] = { x: ax + (isFinite(nx) ? clamp(nx, 0, 1) : 0.5) * aw, y: ay + (1 - (isFinite(ny) ? clamp(ny, 0, 1) : 0.5)) * ah, w: w, h: h, lf: lf };
    }
    function edgePoint(g, tx, ty) {
      var dx = tx - g.x, dy = ty - g.y;
      if (!dx && !dy) return [g.x, g.y];
      var k = Math.min(Math.abs((g.w / 2 + 6) / (dx || 1e-9)), Math.abs((g.h / 2 + 6) / (dy || 1e-9)));
      return [g.x + dx * k, g.y + dy * k];
    }
    for (var e = 0; e < edges.length; e++) {
      var ed = edges[e] || {};
      var ga = geo[String(ed.from)], gb = geo[String(ed.to)];
      if (!ga || !gb) continue;
      var ap = ease((p - 0.3 - e * 0.08) / 0.4);
      if (ap <= 0.01) continue;
      var pa = edgePoint(ga, gb.x, gb.y), pb = edgePoint(gb, ga.x, ga.y);
      var ex = pa[0] + (pb[0] - pa[0]) * ap, ey = pa[1] + (pb[1] - pa[1]) * ap;
      ctx.save(); ctx.strokeStyle = accent(); ctx.lineWidth = 2.6; ctx.lineCap = 'round';
      ctx.beginPath(); ctx.moveTo(pa[0], pa[1]); ctx.lineTo(ex, ey); ctx.stroke(); ctx.restore();
      arrowHead(ex, ey, Math.atan2(pb[1] - pa[1], pb[0] - pa[0]), 12, accent());
      if (ed.label && ap > 0.6) {
        var mxp = (pa[0] + pb[0]) / 2, myp = (pa[1] + pb[1]) / 2;
        tag(String(ed.label), mxp, myp, 16, accent(), 'center', clamp((ap - 0.6) / 0.4, 0, 1));
      }
    }
    for (var n = 0; n < nodes.length; n++) {
      var gid = String((nodes[n] || {}).id != null ? nodes[n].id : n);
      var g = geo[gid];
      var nap = ease((p - n * 0.06) / 0.35);
      if (!g || nap <= 0.01) continue;
      var oy = (1 - nap) * 10;
      ctx.save(); ctx.globalAlpha = ctx.globalAlpha * nap;
      card(g.x - g.w / 2, g.y - g.h / 2 + oy, g.w, g.h, 12);
      ctx.restore();
      drawLines(g.lf, g.x, g.y + oy - (g.lf.lines.length - 1) * g.lf.size * 0.65, g.lf.size * 1.3, THEME.text, 'center', true, false, nap);
    }
    if (fig.caption) {
      var cf = fitText(String(fig.caption), b.w - 60, 19, 14, false, false, 1);
      txt(cf.lines[0], b.x + b.w / 2, b.y + b.h - 24, cf.size, THEME.dim, 'center', false, false, ease((p - 0.6) / 0.4));
    }
  }

  /* ---- 信息图四格：编号条 + 假名 + 例句 + 释义 + 线稿 + 总结，全部按格子宽度排 ---- */
  function drawPanels(fig, b, p) {
    var items = Array.isArray(fig.panels) ? fig.panels.slice(0, 4) : [];
    if (!items.length) return;
    // 高度不够排 2x2 时改成一行：格子变窄但够高，线稿和总结都放得下
    var cols = items.length <= 2 ? items.length : (b.h < 440 ? items.length : 2);
    var rows = Math.ceil(items.length / cols);
    var gap = 20;
    var cw = (b.w - gap * (cols - 1)) / cols;
    var ch = (b.h - gap * (rows - 1)) / rows;
    for (var i = 0; i < items.length; i++) {
      var it = items[i] || {};
      var ap = ease((p - i * 0.08) / 0.36);
      if (ap <= 0.01) continue;
      var px = b.x + (i % cols) * (cw + gap);
      var py = b.y + Math.floor(i / cols) * (ch + gap) + (1 - ap) * 12;
      ctx.save(); ctx.globalAlpha = ctx.globalAlpha * ap;
      card(px, py, cw, ch, 14);
      ctx.restore();
      var inner = cw - 28;
      var yy = py + 12;
      var title = fitText(String(it.title || ''), inner - 60, 19, 14, true, false, 1);
      var barW = Math.min(inner, textW(title.lines[0], title.size, true, false) + 64);
      ctx.save(); ctx.globalAlpha = ctx.globalAlpha * ap;
      ctx.fillStyle = THEME.heading;
      roundRect(px + 14, yy, barW, 34, 10); ctx.fill();
      ctx.fillStyle = LIGHT ? '#ffffff' : 'rgba(10,14,28,0.85)';
      ctx.beginPath(); ctx.arc(px + 32, yy + 17, 11, 0, Math.PI * 2); ctx.fill();
      ctx.restore();
      txt(String(it.no || i + 1), px + 32, yy + 17, 13, THEME.heading, 'center', true, false, ap);
      txt(title.lines[0], px + 50, yy + 17, title.size, LIGHT ? '#ffffff' : '#0b1020', 'left', true, false, ap);
      yy += 44;
      var bottomLimit = py + ch - 12;
      var sum = it.summary ? fitText(String(it.summary), inner, 18, 13, true, false, 2) : null;
      var sumH = sum ? sum.lines.length * sum.size * 1.35 + 6 : 0;
      var gf = it.gloss ? fitText(String(it.gloss), inner, 17, 13, false, false, 2) : null;
      // 先算账：假名 + 例句 + 释义 + 总结放不下时，先丢释义、再丢假名；线稿只用剩下的空间
      var need = (it.kana ? 22 : 0) + (it.jp ? 41 : 0) + (gf ? gf.lines.length * gf.size * 1.35 + 4 : 0) + sumH;
      var showKana = !!it.kana;
      if (need > bottomLimit - yy && gf) { need -= gf.lines.length * gf.size * 1.35 + 4; gf = null; }
      if (need > bottomLimit - yy && showKana) { need -= 22; showKana = false; }
      if (showKana) {
        var kf = fitText(String(it.kana), inner, 15, 12, false, false, 1);
        txt(kf.lines[0], px + 16, yy + 8, kf.size, THEME.dim, 'left', false, false, ap);
        yy += 22;
      }
      if (it.jp) {
        var jf = fitText(String(it.jp), inner, 28, 18, true, false, 1);
        txt(jf.lines[0], px + 16, yy + jf.size * 0.6, jf.size, THEME.text, 'left', true, false, ap);
        yy += jf.size * 1.25 + 6;
      }
      if (gf) {
        yy = drawLines(gf, px + 16, yy + gf.size * 0.6, gf.size * 1.35, THEME.dim, 'left', false, false, ap) + 4;
      }
      var artH = bottomLimit - sumH - yy - 6;
      if (it.art && artH > 36) {
        ctx.save(); ctx.globalAlpha = ctx.globalAlpha * ap;
        drawArt(it.art, px + cw / 2, yy + artH / 2, Math.min(cw * 0.6, 280), artH * 0.9);
        ctx.restore();
      }
      if (sum) drawLines(sum, px + cw / 2, bottomLimit - sumH + sum.size * 0.6, sum.size * 1.35, LIGHT ? ART.red : accent(), 'center', true, false, ap);
    }
  }

  /* ---------------------------------------------------------------- 配图 */
  var IMG_CACHE = {};

  function collectImages() {
    var out = [];
    for (var i = 0; i < SEGS.length; i++) {
      var im = SEGS[i].images;
      if (Array.isArray(im)) for (var k = 0; k < im.length; k++) if (im[k] && im[k].src) out.push(im[k].src);
    }
    return out;
  }

  /** 预加载所有配图；加载完（或超时）再置 window.__ready，保证截图时图已经在内存里 */
  function preload(cb) {
    var list = collectImages();
    if (!list.length) return cb();
    var left = list.length;
    var done = false;
    var finish = function () { if (!done) { done = true; cb(); } };
    setTimeout(finish, 8000);
    for (var i = 0; i < list.length; i++) {
      (function (src) {
        var im = new Image();
        im.onload = function () { IMG_CACHE[src] = im; if (--left <= 0) finish(); };
        im.onerror = function () { if (--left <= 0) finish(); };
        im.src = src;
      })(list[i]);
    }
  }

  function drawImages(imgs, b, p) {
    var n = Math.min(imgs.length, 2);
    if (!n) return;
    var gap = 18;
    var capH = 30;
    var slotH = (b.h - gap * (n - 1)) / n;
    for (var i = 0; i < n; i++) {
      var im = IMG_CACHE[imgs[i].src];
      var ap = ease((p - i * 0.18) / 0.45);
      if (ap <= 0.01) continue;
      var boxH = slotH - (imgs[i].caption ? capH : 0) - 16;
      var boxW = b.w - 40;
      var iw = im ? im.width : 4, ih = im ? im.height : 3;
      var scale = Math.min(boxW / iw, boxH / ih);
      var dw = iw * scale, dh = ih * scale;
      var sy = b.y + i * (slotH + gap);
      var x = b.x + (b.w - dw) / 2, y = sy + 8 + (boxH - dh) / 2;
      ctx.save(); ctx.globalAlpha = ctx.globalAlpha * ap;
      card(x - 8, y - 8, dw + 16, dh + 16, 12, LIGHT ? '#ffffff' : 'rgba(255,255,255,0.08)', THEME.stroke, 1.4);
      if (im) {
        try {
          ctx.save(); roundRect(x, y, dw, dh, 6); ctx.clip();
          // 慢推镜头：配图不再是死图
          var z = 1 + 0.04 * clamp(p, 0, 1);
          ctx.drawImage(im, x - dw * (z - 1) / 2, y - dh * (z - 1) / 2, dw * z, dh * z);
          ctx.restore();
        } catch (e) { /* ignore */ }
      }
      ctx.restore();
      if (imgs[i].caption) txt(imgs[i].caption, b.x + b.w / 2, y + dh + 24, 16, THEME.dim, 'center', false, false, ap, b.w - 40);
    }
  }

  var CARDED = { axes: 1, ellipse: 1, bars: 1, timeline: 1, sentence: 1, arrows: 1 };

  function drawFigure(fig, imgs, b, p, local, dur, framed) {
    ctx.save();
    if (framed && (imgs.length || !fig || CARDED[fig.kind || 'axes'])) {
      card(b.x, b.y, b.w, b.h, 18, LIGHT ? 'rgba(255,255,255,0.62)' : 'rgba(255,255,255,0.035)', THEME.stroke, 1.2);
    }
    roundRect(b.x, b.y, b.w, b.h, 18);
    ctx.clip();
    PROBE_GROUP = 'fig';
    var inner = framed ? { x: b.x + 10, y: b.y + 10, w: b.w - 20, h: b.h - 20 } : b;
    if (imgs.length) drawImages(imgs, inner, p);
    else if (fig.kind === 'panels') drawPanels(fig, b, p);
    else if (fig.kind === 'arrows') drawArrows(fig, inner, p);
    else if (fig.kind === 'sentence') drawSentence(fig, inner, p);
    else if (fig.kind === 'table') drawTable(fig, inner, p);
    else if (fig.kind === 'cards') drawCards(fig, inner, p);
    else if (fig.kind === 'flow') drawFlow(fig, inner, p);
    else if (fig.kind === 'ellipse') drawEllipse(fig, inner, p);
    else if (fig.kind === 'bars') drawBars(fig, inner, p);
    else if (fig.kind === 'timeline') drawTimeline(fig, inner, p);
    else drawAxes(fig, inner, p, local, dur);
    ctx.restore();
  }

  /* ============================================================= 文字列 */
  function drawBlocks(L, local, dur) {
    var tb = L.text;
    var s = L.scale;
    var y = tb.y + Math.max(0, (tb.h - L.textH) / 2) * 0.55;
    var centered = L.centered;
    // 推导步骤占用整段的大部分时间，公式在最后一步之后出现
    var stepIntro = 0.5;
    var stepSpan = L.nSteps ? Math.max(0.9, (dur * 0.8 - stepIntro) / L.nSteps) : 0;
    var stepsDone = L.nSteps ? stepIntro + stepSpan * (L.nSteps - 1) + 0.5 : 0.4;
    PROBE_GROUP = 'text';
    for (var bi = 0; bi < L.blocks.length; bi++) {
      var bk = L.blocks[bi];
      if (bi) y += 22 * s;
      if (bk.type === 'lines') {
        var yy = y;
        for (var i = 0; i < bk.items.length; i++) {
          var it = bk.items[i];
          var a = ease((local - 0.25 - i * 0.16) / 0.4);
          var dy = (1 - a) * 12;
          if (centered) {
            drawLines(it.f, tb.x + tb.w / 2, yy + it.lh / 2 + dy, it.lh, THEME.text, 'center', false, false, a);
          } else {
            ctx.save(); ctx.globalAlpha = ctx.globalAlpha * a; ctx.fillStyle = accent();
            ctx.beginPath(); ctx.arc(tb.x + 8, yy + it.lh / 2 + dy, 4.5 * s + 1, 0, Math.PI * 2); ctx.fill(); ctx.restore();
            drawLines(it.f, tb.x + 26, yy + it.lh / 2 + dy, it.lh, THEME.text, 'left', false, false, a);
          }
          yy += it.h + bk.gap;
        }
      } else if (bk.type === 'steps') {
        var ry = y;
        var n = bk.rows.length;
        var cur = Math.min(n - 1, Math.floor((local - stepIntro) / stepSpan));
        for (var j = 0; j < n; j++) {
          var row = bk.rows[j];
          var t0 = stepIntro + j * stepSpan;
          var ap = ease((local - t0) / 0.35);
          if (ap > 0.01) {
            var on = j === cur;
            var rx = centered ? tb.x + 60 : tb.x;
            var rw = centered ? tb.w - 120 : tb.w;
            var oy = (1 - ap) * 10;
            ctx.save(); ctx.globalAlpha = ctx.globalAlpha * ap * (on ? 1 : 0.72);
            card(rx, ry + oy, rw, row.h, 12, on ? accentFill(0.13) : cardFill(), on ? accent() : THEME.stroke, on ? 2 : 1.2, on);
            ctx.fillStyle = on ? accent() : THEME.dim;
            ctx.beginPath(); ctx.arc(rx + 24, ry + oy + row.h / 2, 12 * s + 2, 0, Math.PI * 2); ctx.fill();
            ctx.restore();
            txt(String(j + 1), rx + 24, ry + oy + row.h / 2, 13 * s + 2, LIGHT ? '#ffffff' : '#0b1020', 'center', true, false, ap);
            var ty = ry + oy + (row.h - row.th - (row.nf ? row.nf.lines.length * row.nf.size * 1.42 + 6 : 0)) / 2 + row.tf.size * 0.65;
            var after = drawLines(row.tf, rx + 50, ty, row.tf.size * 1.3, on ? THEME.formula : THEME.text, 'left', true, true, ap * (on ? 1 : 0.85));
            if (row.nf) drawLines(row.nf, rx + 50, after - row.tf.size * 0.65 + 6 + row.nf.size * 0.7, row.nf.size * 1.42, THEME.dim, 'left', false, false, ap);
            if (on) {
              // 当前步骤：底部一条下划线扫过去
              var sw = clamp((local - t0 - 0.2) / 0.6, 0, 1);
              ctx.save(); ctx.globalAlpha = ctx.globalAlpha * 0.6; ctx.fillStyle = accent();
              ctx.fillRect(rx + 50, ry + oy + row.h - 7, (rw - 70) * sw, 2.5); ctx.restore();
            }
          }
          ry += row.h + bk.gap;
        }
      } else if (bk.type === 'forms') {
        var fy = y;
        for (var q = 0; q < bk.cards.length; q++) {
          var cd = bk.cards[q];
          var fa = ease((local - stepsDone - q * 0.2) / 0.4);
          if (fa > 0.01) {
            var cwid = 0;
            for (var li = 0; li < cd.f.lines.length; li++) cwid = Math.max(cwid, textW(cd.f.lines[li], cd.f.size, true, true));
            cwid = Math.min(tb.w, cwid + 44);
            var cx0 = centered ? tb.x + (tb.w - cwid) / 2 : tb.x;
            ctx.save(); ctx.globalAlpha = ctx.globalAlpha * fa;
            card(cx0, fy + (1 - fa) * 10, cwid, cd.h, 14, cardFill(), THEME.stroke, 1.3);
            ctx.restore();
            drawLines(cd.f, cx0 + cwid / 2, fy + (1 - fa) * 10 + 12 * s + cd.f.size * 0.65, cd.f.size * 1.3, THEME.formula, 'center', true, true, fa);
          }
          fy += cd.h + bk.gap;
        }
      }
      y += bk.h;
    }
  }

  /* ======================================================= 顶栏 / 小标题 */
  function drawTopBar(idx, t) {
    var L = layoutOf(idx);
    PROBE_GROUP = 'top';
    if (!L.cover) txt(DATA.title || '', MARGIN, 40, 19, THEME.title, 'left', true, false, 0.92, W * 0.6);
    // 段落进度点：当前段拉长成胶囊
    var n = SEGS.length;
    if (n > 1 && n <= 14) {
      var x = W - MARGIN;
      for (var i = n - 1; i >= 0; i--) {
        var on = i === idx;
        var w = on ? 26 : 8;
        x -= w;
        ctx.save();
        ctx.globalAlpha = on ? 0.95 : (i < idx ? 0.55 : 0.25);
        ctx.fillStyle = on ? accent() : THEME.heading;
        roundRect(x, 36, w, 8, 4); ctx.fill();
        ctx.restore();
        x -= 8;
      }
    } else if (n > 14) {
      txt((idx + 1) + ' / ' + n, W - MARGIN, 40, 16, THEME.dim, 'right', true, false, 0.9);
    }
  }

  function drawHeading(L, local) {
    if (!L.heading) return;
    PROBE_GROUP = 'heading';
    var a = ease((local - 0.05) / 0.35);
    var f = L.heading;
    if (L.headingCenter) {
      txt(f.lines[0], W / 2, 108, f.size, THEME.heading, 'center', true, false, a);
      var hw = Math.min(textW(f.lines[0], f.size, true, false), W - 160);
      ctx.save(); ctx.globalAlpha = ctx.globalAlpha * a; ctx.fillStyle = accent();
      roundRect(W / 2 - 28 * a, 134, 56 * a, 5, 2.5); ctx.fill(); ctx.restore();
      if (hw <= 0) return;
    } else {
      ctx.save(); ctx.globalAlpha = ctx.globalAlpha * a; ctx.fillStyle = accent();
      roundRect(MARGIN, 108 - 17, 6, 34 * a, 3); ctx.fill(); ctx.restore();
      txt(f.lines[0], MARGIN + 20 + (1 - a) * 12, 108, f.size, THEME.heading, 'left', true, false, a);
    }
    if (L.sub) txt(L.sub.lines[0], L.headingCenter ? W / 2 : MARGIN + 20, 146, L.sub.size, THEME.dim, L.headingCenter ? 'center' : 'left', false, false, a);
  }

  function drawCover(L, local) {
    PROBE_GROUP = 'cover';
    var a = ease(local / 0.6);
    var tf = L.coverTitle;
    var lh = tf.size * 1.25;
    var blockH = tf.lines.length * lh + (L.coverSub ? 56 : 0) + L.coverLines.length * 40;
    var y = (H - SUB_H) / 2 - blockH / 2 + tf.size * 0.5;
    ctx.save(); ctx.globalAlpha = ctx.globalAlpha * a; ctx.fillStyle = accent();
    roundRect(W / 2 - 40, y - tf.size - 24, 80, 6, 3); ctx.fill(); ctx.restore();
    y = drawLines(tf, W / 2, y + (1 - a) * 16, lh, THEME.title, 'center', true, false, a);
    if (L.coverSub) {
      var sa = ease((local - 0.3) / 0.5);
      txt(L.coverSub.lines[0], W / 2, y + 18, L.coverSub.size, THEME.heading, 'center', false, false, sa);
      y += 56;
    }
    for (var i = 0; i < L.coverLines.length; i++) {
      var la = ease((local - 0.5 - i * 0.2) / 0.5);
      y = drawLines(L.coverLines[i], W / 2, y + 14, L.coverLines[i].size * 1.45, THEME.dim, 'center', false, false, la) + 6;
    }
  }

  function drawEmphasis(L, local) {
    if (!L.emph) return;
    PROBE_GROUP = 'emph';
    var f = L.emph;
    var a = ease((local - 0.6) / 0.45);
    if (a <= 0.01) return;
    var breathe = 0.9 + 0.1 * (0.5 + 0.5 * Math.sin(local * 2.6));
    var tw = textW(f.lines[0], f.size, true, false) + 60;
    var x = W / 2 - tw / 2, y = L.emphY - 24;
    ctx.save(); ctx.globalAlpha = ctx.globalAlpha * a;
    card(x, y + (1 - a) * 8, tw, 48, 24, accentFill(0.16), accent(), 2.2);
    ctx.globalAlpha = ctx.globalAlpha * breathe;
    ctx.fillStyle = accent();
    ctx.beginPath(); ctx.arc(x + 24, L.emphY + (1 - a) * 8, 5, 0, Math.PI * 2); ctx.fill();
    ctx.restore();
    txt(f.lines[0], W / 2 + 8, L.emphY + (1 - a) * 8, f.size, accent(), 'center', true, false, a * breathe);
  }

  /** 字幕烧录：只在「字幕带」里画，最多两行，白字黑描边，任何主题都看得清 */
  function drawSubtitle(seg, local) {
    if (!BURN || !Array.isArray(seg.subs) || !seg.subs.length) return;
    var cur = null;
    for (var i = 0; i < seg.subs.length; i++) {
      var u = seg.subs[i];
      if (local + 1e-3 >= Number(u.start) && local < Number(u.start) + Math.max(0.3, Number(u.dur) || 0) + 0.25) cur = u;
    }
    if (!cur || !cur.text) return;
    PROBE_GROUP = 'sub';
    var f = fitText(String(cur.text), W - 220, 27, 19, true, false, 2);
    var lh = f.size * 1.38;
    var cy = H - SUB_H / 2 - 2 - (f.lines.length - 1) * lh / 2;
    ctx.save();
    var g = ctx.createLinearGradient(0, H - SUB_H - 10, 0, H);
    g.addColorStop(0, 'rgba(0,0,0,0)');
    g.addColorStop(1, 'rgba(0,0,0,0.42)');
    ctx.fillStyle = g;
    ctx.fillRect(0, H - SUB_H - 10, W, SUB_H + 10);
    ctx.font = fontOf(f.size, true, false);
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.lineJoin = 'round';
    for (var k = 0; k < f.lines.length; k++) {
      ctx.lineWidth = 5; ctx.strokeStyle = 'rgba(0,0,0,0.78)';
      ctx.strokeText(f.lines[k], W / 2, cy + k * lh);
      ctx.fillStyle = '#ffffff';
      ctx.fillText(f.lines[k], W / 2, cy + k * lh);
      if (PROBE) {
        var w = ctx.measureText(f.lines[k]).width;
        PROBE.push({ x: W / 2 - w / 2, y: cy + k * lh - f.size / 2, w: w, h: f.size, g: 'sub', s: f.lines[k].slice(0, 24) });
      }
    }
    ctx.restore();
  }

  /* ================================================================ 主绘制 */
  var MAIN_CTX = ctx;
  var LAYER = document.createElement('canvas');
  LAYER.width = W; LAYER.height = H;
  var LAYER_CTX = LAYER.getContext('2d');

  function segIndexAt(t) {
    for (var i = 0; i < SEGS.length; i++) {
      var d = Math.max(1, SEGS[i].dur || 5);
      if (t >= STARTS[i] && t < STARTS[i] + d) return i;
    }
    return Math.max(0, SEGS.length - 1);
  }

  function drawContent(idx, local, dur) {
    var seg = SEGS[idx] || {};
    var L = layoutOf(idx);
    if (L.mode === 'cover') {
      drawCover(L, local);
    } else {
      drawHeading(L, local);
      if (L.fig) {
        var fig = segFigure(seg);
        var imgs = segImages(seg);
        var fp = Math.max(0.05, ease((local - 0.2) / Math.min(1.4, Math.max(0.8, dur * 0.3))));
        drawFigure(fig || {}, imgs, L.fig, fp, local, dur, L.mode !== 'panels');
      }
      if (L.text && L.blocks && L.blocks.length) {
        ctx.save();
        ctx.beginPath(); ctx.rect(L.text.x - 16, L.text.y - 8, L.text.w + 32, L.text.h + 16); ctx.clip();
        drawBlocks(L, local, dur);
        ctx.restore();
      }
    }
    drawEmphasis(L, local);
  }

  function seek(t) {
    ctx = MAIN_CTX;
    ctx.globalAlpha = 1;
    THEME.bg(t);
    if (!SEGS.length) return;
    var idx = segIndexAt(t);
    var seg = SEGS[idx] || {};
    var dur = Math.max(1, seg.dur || 5);
    var local = clamp(t - (STARTS[idx] || 0), 0, dur);
    drawTopBar(idx, t);

    // 段内容先画到离屏层，再整体淡入/淡出 + 轻微上移，段与段之间不再硬切
    ctx = LAYER_CTX;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = 1;
    ctx.clearRect(0, 0, W, H);
    drawContent(idx, local, dur);
    ctx = MAIN_CTX;
    var fadeIn = ease(local / 0.4);
    var last = idx === SEGS.length - 1;
    var fadeOut = last ? 1 : 1 - ease((local - (dur - 0.32)) / 0.32);
    var env = clamp(Math.min(fadeIn, fadeOut), 0, 1);
    var dy = (1 - fadeIn) * 14;
    ctx.save();
    ctx.globalAlpha = env;
    ctx.drawImage(LAYER, 0, dy);
    ctx.restore();

    drawSubtitle(seg, local);

    ctx.save();
    ctx.globalAlpha = 0.55;
    ctx.fillStyle = accent();
    ctx.fillRect(0, H - 4, W * clamp(t / TOTAL, 0, 1), 4);
    ctx.restore();
  }

  /**
   * 版面自检：在 t 时刻画一帧并返回所有文字的包围盒与重叠对。
   * 不同分组（顶栏 / 小标题 / 图 / 文字列 / 重点条 / 字幕）之间的文字一律不许重叠。
   */
  window.__layoutReport = function (t) {
    PROBE = [];
    seek(t);
    var boxes = PROBE;
    PROBE = null;
    var bad = [];
    for (var i = 0; i < boxes.length; i++) {
      var a = boxes[i];
      if (a.x < -1 || a.y < -1 || a.x + a.w > W + 1 || a.y + a.h > H + 1) bad.push({ why: 'out', a: a });
      for (var j = i + 1; j < boxes.length; j++) {
        var b = boxes[j];
        // 坐标刻度数字画在最底层，标注都带不透明底，被盖住属于正常
        if (a.g === 'tick' || b.g === 'tick') continue;
        var ox = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
        var oy = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
        if (ox > 2 && oy > 2) bad.push({ why: 'overlap', a: a, b: b });
      }
    }
    return { boxes: boxes.length, bad: bad };
  };

  window.__seek = seek;
  preload(function () {
    seek(0);
    window.__ready = true;
  });
})();
