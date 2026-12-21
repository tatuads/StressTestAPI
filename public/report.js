// Renderizador do relatorio de capacidade. Usado na aplicacao e embutido no HTML exportado.
// Sem dependencias externas: graficos em SVG gerados aqui.
(function () {
  'use strict';

  var CLASS_INFO = {
    ok: { label: '2xx com dados', color: 'var(--sr-cls-ok)' },
    ok_empty: { label: '2xx vazio', color: 'var(--sr-cls-ok_empty)' },
    functional: { label: 'Resposta funcional (regra de negócio)', color: 'var(--sr-cls-functional)' },
    invalid: { label: '2xx inválida (validação)', color: 'var(--sr-cls-invalid)' },
    c4xx: { label: '4xx (exceto 429)', color: 'var(--sr-cls-c4xx)' },
    throttled: { label: '429 rate limit', color: 'var(--sr-cls-throttled)' },
    s5xx: { label: '5xx servidor', color: 'var(--sr-cls-s5xx)' },
    timeout: { label: 'Timeout', color: 'var(--sr-cls-timeout)' },
    net: { label: 'Erro de rede', color: 'var(--sr-cls-net)' },
    skipped: { label: 'Não disparada (gerador saturado)', color: 'var(--sr-cls-skipped)' }
  };
  // Regras de validacao da resposta (mesmo texto de lib/checks.js describeCheck)
  function activeChecks(m) { return ((m && m.checks) || []).filter(function (c) { return c.enabled !== false; }); }
  function descCheck(c) {
    var raw = String(c.path || '').trim().replace(/^\$\.?/, '');
    var p = '$' + (raw ? (raw.charAt(0) === '[' ? '' : '.') + raw : '');
    switch (c.type) {
      case 'contains': return 'corpo contém "' + c.value + '"';
      case 'notContains': return 'corpo não contém "' + c.value + '"';
      case 'jsonExists': return p + ' existe';
      case 'jsonNotEmpty': return p + ' não vazio';
      case 'jsonEquals': return p + ' = "' + c.value + '"';
      case 'maxMs': return 'tempo até ' + c.value + ' ms';
      default: return c.type;
    }
  }
  var CLASS_ORDER = ['ok', 'ok_empty', 'functional', 'invalid', 'c4xx', 'throttled', 's5xx', 'timeout', 'net', 'skipped'];

  var VERDICT = {
    atende: { label: 'Atinge a meta de referência', level: 'good' },
    nao_atende: { label: 'Abaixo da meta de referência', level: 'info' },
    limitado_rate_limit: { label: 'Limitado pelo rate limit', level: 'serious' },
    nao_testado: { label: 'Meta de referência não testada', level: 'info' }
  };
  var LEVEL_LABEL = { good: 'OK', info: 'Info', warning: 'Atenção', serious: 'Alto', critical: 'Crítico' };
  var MODE_LABEL = { smoke: 'Smoke (validação)', fixed: 'Carga constante', step: 'Escada / Stress', spike: 'Pico instantâneo (spike)' };
  var STATUS_LABEL = { completed: 'Concluído', stopped: 'Interrompido', error: 'Erro', running: 'Em execução' };

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function fInt(v) { return v == null ? '-' : Number(v).toLocaleString('pt-BR'); }
  function fNum(v, d) { return v == null ? '-' : Number(v).toLocaleString('pt-BR', { maximumFractionDigits: d == null ? 1 : d }); }
  function fBytes(v) {
    if (v == null) return '-';
    if (v < 1024) return fInt(Math.round(v)) + ' B';
    if (v < 1048576) return fNum(v / 1024, 1) + ' KB';
    return fNum(v / 1048576, 2) + ' MB';
  }
  function fMs(v) { return v == null ? '-' : fInt(v) + ' ms'; }
  function fPct(v) { return v == null ? '-' : fNum(v, 1) + '%'; }
  function fDate(iso) { return iso ? new Date(iso).toLocaleString('pt-BR') : '-'; }
  function fDur(sec) {
    if (sec == null) return '-';
    var h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = Math.round(sec % 60);
    return (h ? h + 'h ' : '') + (h || m ? m + 'min ' : '') + s + 's';
  }
  function fClock(sec) {
    var m = Math.floor(sec / 60), s = Math.round(sec % 60);
    return m + ':' + (s < 10 ? '0' : '') + s;
  }
  // Credencial de cada API (perfil, tipo e identificacao; nunca segredos). Testes antigos: client app unico.
  function authMeta(t, meta) {
    if (!t.auth) {
      return '<div><dt>Client app (chave do rate limit)</dt><dd>' + esc((t.clientInfo && (t.clientInfo.appid || t.clientInfo.azp)) || '-') + '</dd></div>';
    }
    var rows = Object.keys(t.auth).map(function (a) {
      var x = t.auth[a] || {};
      var id = x.appid || x.azp || x.identity;
      return esc(meta[a] ? meta[a].label : a) + ': ' + esc(x.profileName || '-') + ' (' + esc(x.typeLabel || x.type || '') + (x.mtls ? ' + mTLS' : '') + ')' + (id ? ' - ' + esc(id) : '');
    });
    return '<div class="sr-wide"><dt>Credencial por API (appid/azp é a chave do rate limit)</dt><dd>' + rows.join('<br>') + '</dd></div>';
  }

  function badge(level, text) {
    return '<span class="sr-badge sr-' + level + '"><span class="sr-dot"></span>' + esc(text) + '</span>';
  }
  // Cor da API: as 3 originais tem cores ajustadas por tema no CSS; APIs cadastradas pela tela usam a cor do cadastro
  var API_COLORS = {};
  function registerApis(meta) {
    for (var k in (meta || {})) if (meta[k] && meta[k].color) API_COLORS[k] = meta[k].color;
  }
  function apiColor(a) { return 'var(--sr-api-' + a + ', ' + (API_COLORS[a] || '#7f8c8d') + ')'; }
  function slaFor(cr, a) { return (cr.slaP95ByApi && cr.slaP95ByApi[a]) || cr.slaP95Ms; }
  function swatch(color) { return '<span class="sr-swatch" style="background:' + color + '"></span>'; }

  function niceMax(v) {
    if (!(v > 0)) return 1;
    var p = Math.pow(10, Math.floor(Math.log10(v)));
    var n = v / p;
    var steps = [1, 1.2, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10];
    for (var i = 0; i < steps.length; i++) if (n <= steps[i]) return steps[i] * p;
    return 10 * p;
  }

  // ---------- tema claro/escuro ----------
  var THEME_KEY = 'sto.theme';
  var THEME_LABEL = { light: 'Tema: claro', dark: 'Tema: escuro' };
  var THEME_ORDER = ['light', 'dark'];
  function applyTheme(m) {
    document.documentElement.setAttribute('data-theme', m === 'dark' ? 'dark' : 'light');
  }
  function initTheme() {
    var m = 'light';
    try { m = localStorage.getItem(THEME_KEY) === 'dark' ? 'dark' : 'light'; } catch (e) { /* file:// sem storage */ }
    applyTheme(m);
    return m;
  }
  var THEME_ICON = {
    light: '<circle cx="12" cy="12" r="4"/><path d="M12 2.5v2.2M12 19.3v2.2M4.6 4.6l1.6 1.6M17.8 17.8l1.6 1.6M2.5 12h2.2M19.3 12h2.2M4.6 19.4l1.6-1.6M17.8 6.2l1.6-1.6"/>',
    dark: '<path d="M20.5 14.2A8.5 8.5 0 1 1 9.8 3.5a6.8 6.8 0 0 0 10.7 10.7z"/>'
  };
  function themeToggle() {
    var b = document.createElement('button');
    b.type = 'button';
    b.className = 'sr-theme';
    var cur = initTheme();
    function paint() {
      b.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true">' + THEME_ICON[cur] + '</svg>';
      var next = cur === 'dark' ? 'claro' : 'escuro';
      b.title = THEME_LABEL[cur] + ' (clique para o tema ' + next + ')';
      b.setAttribute('aria-label', b.title);
    }
    paint();
    b.addEventListener('click', function () {
      cur = THEME_ORDER[(THEME_ORDER.indexOf(cur) + 1) % THEME_ORDER.length];
      try { localStorage.setItem(THEME_KEY, cur); } catch (e) { /* ignora */ }
      applyTheme(cur);
      paint();
    });
    return b;
  }

  // ---------- grafico de linhas com crosshair e tooltip ----------
  // o: { title, subtitle, series:[{name,color,points:[{x,y}],dashed}], categories?, xFormat, yFormat, yLabel, height }
  function lineChart(o) {
    var W = o.width || 880, H = o.height || 280, m = { l: 60, r: 18, t: o.markers && o.markers.length ? 26 : 14, b: 38 };
    var pw = W - m.l - m.r, ph = H - m.t - m.b;
    var cat = !!o.categories;
    var yFmt = o.yFormat || function (v) { return fNum(v, 0); };
    var xFmt = o.xFormat || function (v) { return String(v); };
    var xs = [];
    var seen = {};
    o.series.forEach(function (s) {
      s.points.forEach(function (p) { if (!seen[p.x]) { seen[p.x] = 1; xs.push(p.x); } });
    });
    xs.sort(function (a, b) { return a - b; });
    var xmin = cat ? 0 : (o.xMin != null ? o.xMin : (xs.length ? xs[0] : 0));
    var xmax = cat ? Math.max(1, o.categories.length - 1) : (o.xMax != null ? o.xMax : (xs.length ? xs[xs.length - 1] : 1));
    if (xmax === xmin) xmax = xmin + 1;
    var ymaxRaw = 0;
    o.series.forEach(function (s) { s.points.forEach(function (p) { if (p.y != null && p.y > ymaxRaw) ymaxRaw = p.y; }); });
    var ymax = o.yMax || niceMax(ymaxRaw * 1.05);
    var single = cat && o.categories.length === 1;
    function X(x) { return m.l + (single ? pw / 2 : ((x - xmin) / (xmax - xmin)) * pw); }
    function Y(y) { return m.t + ph - (y / ymax) * ph; }

    var g = '';
    for (var i = 0; i <= 4; i++) {
      var yv = (ymax / 4) * i, yy = Y(yv);
      g += '<line class="sr-grid" x1="' + m.l + '" x2="' + (W - m.r) + '" y1="' + yy + '" y2="' + yy + '"/>';
      g += '<text class="sr-tick" x="' + (m.l - 8) + '" y="' + (yy + 4) + '" text-anchor="end">' + esc(yFmt(yv)) + '</text>';
    }
    if (cat) {
      var every = Math.ceil(o.categories.length / 14);
      o.categories.forEach(function (c, idx) {
        if (idx % every !== 0 && idx !== o.categories.length - 1) return;
        g += '<text class="sr-tick" x="' + X(idx) + '" y="' + (H - m.b + 18) + '" text-anchor="middle">' + esc(c) + '</text>';
      });
    } else if (o.xTicks) {
      var tk = o.xTicks.slice().sort(function (a, b) { return a - b; });
      var lastTx = -1e9, minGap = 46;
      tk.forEach(function (xv, ti) {
        var px = X(xv);
        if (px - lastTx < minGap && ti !== tk.length - 1) return;
        if (ti === tk.length - 1 && px - lastTx < minGap) return;
        lastTx = px;
        g += '<text class="sr-tick" x="' + px + '" y="' + (H - m.b + 18) + '" text-anchor="middle">' + esc(xFmt(xv)) + '</text>';
      });
    } else {
      for (var k = 0; k <= 6; k++) {
        var xv = xmin + ((xmax - xmin) / 6) * k;
        g += '<text class="sr-tick" x="' + X(xv) + '" y="' + (H - m.b + 18) + '" text-anchor="middle">' + esc(xFmt(xv)) + '</text>';
      }
    }
    g += '<line class="sr-axis" x1="' + m.l + '" x2="' + (W - m.r) + '" y1="' + Y(0) + '" y2="' + Y(0) + '"/>';
    g += markerSvg(o.markers, X, m.t, m.t + ph, xmin, xmax);
    if (o.yLabel) g += '<text class="sr-axis-title" x="' + m.l + '" y="' + (H - 4) + '">' + esc(o.yLabel) + '</text>';

    var lines = '';
    var maps = o.series.map(function (s) {
      var mp = {};
      s.points.forEach(function (p) { mp[p.x] = p.y; });
      return mp;
    });
    o.series.forEach(function (s) {
      var d = '', pen = false;
      var pts = s.points.slice().sort(function (a, b) { return a.x - b.x; });
      pts.forEach(function (p) {
        if (p.y == null) { pen = false; return; }
        d += (pen ? 'L' : 'M') + X(p.x).toFixed(1) + ',' + Y(p.y).toFixed(1);
        pen = true;
      });
      // referencia com um unico ponto: desenha linha horizontal em toda a largura
      var refPts = pts.filter(function (p) { return p.y != null; });
      if (s.dashed && refPts.length === 1) d = 'M' + m.l + ',' + Y(refPts[0].y).toFixed(1) + 'L' + (W - m.r) + ',' + Y(refPts[0].y).toFixed(1);
      if (!s.pointsOnly) lines += '<path d="' + d + '" fill="none" style="stroke:' + s.color + '" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"' + (s.dashed ? ' stroke-dasharray="6 5"' : '') + '/>';
      if (pts.length <= 40 && !s.dashed) {
        pts.forEach(function (p) {
          if (p.y == null) return;
          lines += '<circle cx="' + X(p.x).toFixed(1) + '" cy="' + Y(p.y).toFixed(1) + '" r="' + (s.pointsOnly ? 6 : 4) + '" style="fill:' + s.color + ';stroke:var(--sr-surface)" stroke-width="2"/>';
        });
      }
    });

    var legend = '';
    if (o.series.length >= 2) {
      legend = '<div class="sr-legend">' + o.series.map(function (s) {
        return '<span>' + (s.dashed ? '<span class="sr-swatch sr-dash" style="border-color:' + s.color + '"></span>' : swatch(s.color)) + esc(s.name) + '</span>';
      }).join('') + '</div>';
    }

    var el = document.createElement('figure');
    el.className = 'sr-chart';
    el.innerHTML = (o.title ? '<figcaption><b>' + esc(o.title) + '</b>' + (o.subtitle ? '<span>' + esc(o.subtitle) + '</span>' : '') + '</figcaption>' : '')
      + legend
      + '<div class="sr-plot"><svg viewBox="0 0 ' + W + ' ' + H + '" role="img" aria-label="' + esc(o.title || '') + '">'
      + g + lines
      + '<line class="sr-cross" x1="0" x2="0" y1="' + m.t + '" y2="' + (m.t + ph) + '" visibility="hidden"/>'
      + '<rect class="sr-hit" x="' + m.l + '" y="' + m.t + '" width="' + pw + '" height="' + ph + '" fill="transparent"/>'
      + '</svg><div class="sr-tip" hidden></div></div>';

    var svg = el.querySelector('svg'), cross = el.querySelector('.sr-cross'), tip = el.querySelector('.sr-tip'), hit = el.querySelector('.sr-hit');
    var keys = cat ? o.categories.map(function (_, i2) { return i2; }) : xs;
    function onMove(ev) {
      if (!keys.length) return;
      var rect = svg.getBoundingClientRect();
      var mx = ((ev.clientX - rect.left) * W) / rect.width;
      var best = keys[0], bd = Infinity;
      for (var j = 0; j < keys.length; j++) {
        var dd = Math.abs(X(keys[j]) - mx);
        if (dd < bd) { bd = dd; best = keys[j]; }
      }
      var cx = X(best);
      cross.setAttribute('x1', cx); cross.setAttribute('x2', cx); cross.setAttribute('visibility', 'visible');
      var head = cat ? o.categories[best] : xFmt(best);
      var rowsHtml = o.series.map(function (s, si) {
        var v = maps[si][best];
        return '<div>' + swatch(s.color) + '<span>' + esc(s.name) + '</span><b>' + (v == null ? '-' : esc(yFmt(v))) + '</b></div>';
      }).join('');
      tip.innerHTML = '<div class="sr-tip-h">' + esc(head) + '</div>' + rowsHtml;
      tip.hidden = false;
      var px = (cx / W) * rect.width;
      var left = px + 14;
      if (left + tip.offsetWidth > rect.width) left = px - tip.offsetWidth - 14;
      tip.style.left = Math.max(0, left) + 'px';
      tip.style.top = '8px';
    }
    hit.addEventListener('mousemove', onMove);
    hit.addEventListener('mouseleave', function () { tip.hidden = true; cross.setAttribute('visibility', 'hidden'); });
    return el;
  }


  // Marcos verticais (inicio de estagio, primeiro 429/5xx, aborto, ponto de saturacao...)
  // mk: [{ x, label, color, faint }]; rotulos alternam de altura para nao se sobrepor
  function markerSvg(mk, X, top, bottom, xmin, xmax) {
    if (!mk || !mk.length) return '';
    var out = '', lastX = -1e9, lane = 0;
    mk.slice().sort(function (a, b) { return a.x - b.x; }).forEach(function (k) {
      if (k.x < xmin || k.x > xmax) return;
      var x = X(k.x);
      out += '<line x1="' + x + '" x2="' + x + '" y1="' + top + '" y2="' + bottom + '" style="stroke:' + (k.color || 'var(--sr-ref)') + '" stroke-width="' + (k.faint ? 1 : 1.5) + '" stroke-dasharray="' + (k.faint ? '2 4' : '4 3') + '"' + (k.faint ? ' opacity=".6"' : '') + '/>';
      if (k.label) {
        lane = x - lastX < 90 ? (lane + 1) % 2 : 0;
        lastX = x;
        var nearRight = x > X(xmax) - k.label.length * 7 - 6;
        out += '<text class="sr-mark" x="' + (nearRight ? x - 3 : x + 3) + '" y="' + (top - 6) + '" dy="' + (lane ? 10 : 0) + '"' + (nearRight ? ' text-anchor="end"' : '') + ' style="fill:' + (k.color || 'var(--sr-text-2)') + '">' + esc(k.label) + '</text>';
      }
    });
    return out;
  }

  var EVENT_INFO = {
    first_429: { label: '1º 429', color: 'var(--sr-cls-throttled)' },
    first_5xx: { label: '1º 5xx', color: 'var(--sr-critical)' },
    first_timeout: { label: '1º timeout', color: 'var(--sr-cls-timeout)' },
    first_net: { label: '1º erro rede', color: 'var(--sr-cls-net)' },
    first_4xx: { label: '1º 4xx', color: 'var(--sr-serious)' },
    first_invalid: { label: '1ª inválida', color: 'var(--sr-cls-invalid)' },
    stop: { label: 'Parada', color: 'var(--sr-critical)' }
  };
  function eventMarkers(t, api) {
    var out = [];
    (t.events || []).forEach(function (e) {
      if (e.type === 'stage') { out.push({ x: e.t, faint: true }); return; }
      if (e.api && e.api !== api) return;
      var info = EVENT_INFO[e.type];
      if (info) out.push({ x: e.t, label: info.label, color: info.color });
    });
    if (!(t.events || []).some(function (e) { return e.type === 'stage'; })) {
      t.stages.forEach(function (s) { out.push({ x: s.offsetSec, faint: true }); });
    }
    return out;
  }

  function fLatEdge(ms) { return ms >= 1000 ? fNum(ms / 1000, 1) + 's' : ms + 'ms'; }

  // ---------- mapa de calor de latencia ao longo do tempo ----------
  // Cada coluna = intervalo de tempo; cada linha = faixa de latencia; intensidade = parcela das
  // respostas daquela coluna que caiu na faixa (uma unica cor, claro -> escuro).
  function heatmap(o) {
    var tl = (o.timeline || []).filter(function (b) { return b.h; });
    var edges = o.edges || [];
    var el = document.createElement('figure');
    el.className = 'sr-chart';
    if (!tl.length) {
      el.innerHTML = '<figcaption><b>' + esc(o.title) + '</b><span>Sem histograma por segundo neste teste (recurso adicionado depois da execução).</span></figcaption>';
      return el;
    }
    var W = 880, H = o.height || 240, m = { l: 60, r: 18, t: 26, b: 38 };
    var pw = W - m.l - m.r, ph = H - m.t - m.b;
    var tMax = tl[tl.length - 1].t + 1;
    var colSec = Math.max(1, Math.ceil(tMax / 220));
    var nCols = Math.ceil(tMax / colSec);
    var nBk = edges.length + 1;
    var cols = [];
    for (var c = 0; c < nCols; c++) { cols.push({ n: 0, h: new Array(nBk).fill(0) }); }
    var top = 0;
    tl.forEach(function (b) {
      var col = cols[Math.min(nCols - 1, Math.floor(b.t / colSec))];
      b.h.forEach(function (v, i) { if (v) { col.h[i] += v; col.n += v; if (i > top) top = i; } });
    });
    var nRows = Math.max(2, top + 1);
    var cw = pw / nCols, rh = ph / nRows;
    function X(sec) { return m.l + (sec / (nCols * colSec)) * pw; }
    var g = '';
    cols.forEach(function (col, ci) {
      if (!col.n) return;
      for (var r = 0; r < nRows; r++) {
        var v = col.h[r];
        if (!v) continue;
        var share = v / col.n;
        var op = (0.08 + 0.92 * Math.pow(share, 0.6)).toFixed(3);
        g += '<rect x="' + (m.l + ci * cw).toFixed(2) + '" y="' + (m.t + ph - (r + 1) * rh).toFixed(2) + '" width="' + Math.max(0.6, cw - 0.4).toFixed(2) + '" height="' + Math.max(0.6, rh - 1).toFixed(2) + '" style="fill:' + o.color + '" fill-opacity="' + op + '"/>';
      }
    });
    var axis = '';
    for (var r2 = 0; r2 < nRows; r2++) {
      if (r2 >= edges.length) break;
      var yy = m.t + ph - (r2 + 1) * rh;
      if (nRows > 12 && r2 % 2) continue;
      axis += '<text class="sr-tick" x="' + (m.l - 8) + '" y="' + (yy + 4) + '" text-anchor="end">' + esc(fLatEdge(edges[r2])) + '</text>';
    }
    for (var k = 0; k <= 6; k++) {
      var sec = (nCols * colSec / 6) * k;
      axis += '<text class="sr-tick" x="' + X(sec) + '" y="' + (H - m.b + 18) + '" text-anchor="middle">' + esc(fClock(sec)) + '</text>';
    }
    axis += '<line class="sr-axis" x1="' + m.l + '" x2="' + (W - m.r) + '" y1="' + (m.t + ph) + '" y2="' + (m.t + ph) + '"/>';
    axis += markerSvg(o.markers, X, m.t, m.t + ph, 0, nCols * colSec);
    var slaVisible = false;
    if (o.slaMs) {
      var si = 0;
      while (si < edges.length && edges[si] < o.slaMs) si++;
      slaVisible = si < nRows;
    }
    if (slaVisible) {
      // linha do SLA na fronteira de faixa mais proxima (aproximada)
      var ys = m.t + ph - si * rh;
      axis += '<line x1="' + m.l + '" x2="' + (W - m.r) + '" y1="' + ys + '" y2="' + ys + '" style="stroke:var(--sr-ref)" stroke-dasharray="6 5" stroke-width="1.5"/>'
        + '<text class="sr-mark" x="' + (W - m.r - 4) + '" y="' + (ys - 4) + '" text-anchor="end" style="fill:var(--sr-text-2)">SLA ~' + esc(fLatEdge(o.slaMs)) + '</text>';
    }
    el.innerHTML = '<figcaption><b>' + esc(o.title) + '</b><span>' + esc(o.subtitle || '') + '</span></figcaption>'
      + '<div class="sr-legend"><span><span class="sr-heatscale" style="--c:' + o.color + '"></span>menos respostas na faixa &rarr; mais respostas</span>'
      + (slaVisible ? '<span><span class="sr-swatch sr-dash" style="border-color:var(--sr-ref)"></span>SLA p95</span>' : (o.slaMs ? '<span>SLA p95 (' + esc(fLatEdge(o.slaMs)) + ') acima de todas as respostas</span>' : '')) + '</div>'
      + '<div class="sr-plot"><svg viewBox="0 0 ' + W + ' ' + H + '" role="img" aria-label="' + esc(o.title) + '">' + g + axis
      + '<rect class="sr-hit" x="' + m.l + '" y="' + m.t + '" width="' + pw + '" height="' + ph + '" fill="transparent"/></svg><div class="sr-tip" hidden></div></div>';
    var svg = el.querySelector('svg'), tip = el.querySelector('.sr-tip'), hit = el.querySelector('.sr-hit');
    hit.addEventListener('mousemove', function (ev) {
      var rect = svg.getBoundingClientRect();
      var mx = ((ev.clientX - rect.left) * W) / rect.width, my = ((ev.clientY - rect.top) * H) / rect.height;
      var ci = Math.max(0, Math.min(nCols - 1, Math.floor((mx - m.l) / cw)));
      var ri = Math.max(0, Math.min(nRows - 1, Math.floor((m.t + ph - my) / rh)));
      var col = cols[ci], v = col.h[ri] || 0;
      var lo = ri === 0 ? 0 : edges[ri - 1], hi = ri < edges.length ? edges[ri] : null;
      tip.innerHTML = '<div class="sr-tip-h">' + esc(fClock(ci * colSec)) + (colSec > 1 ? ' a ' + esc(fClock((ci + 1) * colSec)) : '') + '</div>'
        + '<div><span>Faixa</span><b>' + esc(fLatEdge(lo) + (hi != null ? ' a ' + fLatEdge(hi) : ' ou mais')) + '</b></div>'
        + '<div><span>Respostas</span><b>' + fInt(v) + (col.n ? ' (' + fPct((v / col.n) * 100) + ')' : '') + '</b></div>'
        + '<div><span>Total no intervalo</span><b>' + fInt(col.n) + '</b></div>';
      tip.hidden = false;
      var px = ev.clientX - rect.left, left = px + 14;
      if (left + tip.offsetWidth > rect.width) left = px - tip.offsetWidth - 14;
      tip.style.left = Math.max(0, left) + 'px';
      tip.style.top = '8px';
    });
    hit.addEventListener('mouseleave', function () { tip.hidden = true; });
    return el;
  }

  // alvo (TPS) por segundo a partir dos estagios
  function targetPoints(t) {
    var pts = [];
    t.stages.forEach(function (s) {
      var a = s.offsetSec, b = s.offsetSec + Math.round(s.actualSec || s.durationSec);
      pts.push({ x: a, y: s.tps });
      pts.push({ x: Math.max(a, b - 1), y: s.tps });
    });
    return pts;
  }

  // ---------- barras 100% empilhadas (distribuicao de respostas) ----------
  function stackedBars(rows) {
    var el = document.createElement('figure');
    el.className = 'sr-chart';
    var present = CLASS_ORDER.filter(function (c) { return rows.some(function (r) { return r.values[c] > 0; }); });
    var legend = '<div class="sr-legend">' + present.map(function (c) {
      return '<span>' + swatch(CLASS_INFO[c].color) + esc(CLASS_INFO[c].label) + '</span>';
    }).join('') + '</div>';
    var bars = rows.map(function (r) {
      var total = 0;
      present.forEach(function (c) { total += r.values[c] || 0; });
      var segs = present.map(function (c) {
        var v = r.values[c] || 0;
        if (!v) return '';
        var p = (v / total) * 100;
        return '<div class="sr-seg" style="flex-basis:' + p + '%;background:' + CLASS_INFO[c].color + '" data-tip="'
          + esc(CLASS_INFO[c].label + ': ' + fInt(v) + ' (' + fPct(p) + ')') + '">'
          + (p >= 7 ? '<span style="color:var(--sr-clsink-' + c + ')">' + fNum(p, p < 10 ? 1 : 0) + '%</span>' : '') + '</div>';
      }).join('');
      return '<div class="sr-barrow"><div class="sr-barlabel">' + swatch(r.color) + esc(r.label) + '<small>' + fInt(total) + ' req.</small></div><div class="sr-bar">' + segs + '</div></div>';
    }).join('');
    el.innerHTML = '<figcaption><b>Distribuição das respostas por API</b><span>Proporção de cada tipo de resultado sobre o total de requisições</span></figcaption>'
      + legend + '<div class="sr-plot sr-bars">' + bars + '<div class="sr-tip" hidden></div></div>';
    var tip = el.querySelector('.sr-tip'), plot = el.querySelector('.sr-bars');
    el.querySelectorAll('.sr-seg').forEach(function (s) {
      s.addEventListener('mousemove', function (ev) {
        var rect = plot.getBoundingClientRect();
        tip.textContent = s.getAttribute('data-tip');
        tip.hidden = false;
        var left = ev.clientX - rect.left + 12;
        if (left + tip.offsetWidth > rect.width) left = ev.clientX - rect.left - tip.offsetWidth - 12;
        tip.style.left = left + 'px';
        tip.style.top = (ev.clientY - rect.top + 12) + 'px';
      });
      s.addEventListener('mouseleave', function () { tip.hidden = true; });
    });
    return el;
  }

  function section(title, intro) {
    var s = document.createElement('section');
    s.className = 'sr-section';
    s.innerHTML = '<h2>' + esc(title) + '</h2>' + (intro ? '<p class="sr-intro">' + esc(intro) + '</p>' : '');
    return s;
  }
  function html(parent, str) {
    var d = document.createElement('div');
    d.innerHTML = str;
    while (d.firstChild) parent.appendChild(d.firstChild);
  }

  function findingsList(items) {
    if (!items.length) return '<p class="sr-muted">Nenhum achado.</p>';
    var order = { critical: 0, serious: 1, warning: 2, info: 3, good: 4 };
    return '<ul class="sr-findings">' + items.slice().sort(function (a, b) { return order[a.level] - order[b.level]; }).map(function (f) {
      return '<li>' + badge(f.level, LEVEL_LABEL[f.level]) + '<span>' + esc(f.text) + '</span></li>';
    }).join('') + '</ul>';
  }

  // ---------- CSV de consultas lentas (Inventário) ----------
  function csvCell(v) {
    // decimal com virgula para abrir direto no Excel em portugues
    var x = v == null ? '' : (typeof v === 'object' ? JSON.stringify(v)
      : (typeof v === 'number' && !Number.isInteger(v) ? String(v).replace('.', ',') : String(v)));
    return /[;"\n\r]/.test(x) ? '"' + x.replace(/"/g, '""') + '"' : x;
  }
  // APIs agrupadas pela fonte de dados usada no teste (massaInfo.sources); APIs sem dados num grupo proprio
  function sourceGroups(t, apis) {
    var groups = [];
    apis.forEach(function (a) {
      var src = t.massaInfo.sources[a];
      var key = src ? src.id + '|' + src.sheet : '-';
      var g = groups.filter(function (x) { return x.key === key; })[0];
      if (!g) { g = { key: key, src: src, apis: [] }; groups.push(g); }
      g.apis.push(a);
    });
    return groups.sort(function (x, y) { return (x.src ? 0 : 1) - (y.src ? 0 : 1); });
  }
  function slowCsv(t) {
    var head = ['api', 'posicao', 'endereco', 'cidade', 'uf', 'cep', 'numero', 'externalId', 'linha_massa', 'chamadas',
      'mediana_ms', 'min_ms', 'max_ms', 'vezes_mediana_api', 'mediana_api_ms', 'p95_api_ms', 'sempre_lenta',
      'tamanho_medio_bytes', 'tamanho_max_bytes', 'codigos_http', 'requisicao', 'corpo_requisicao', 'teste', 'data_teste'];
    var lines = [head.join(';')];
    t.plan.apis.forEach(function (a) {
      var sl = t.slowInputs && t.slowInputs[a];
      if (!sl) return;
      sl.top.forEach(function (x, i) {
        lines.push([t.apiMeta[a].name, i + 1, x.endereco, x.cidade, x.uf, x.postcode, x.streetNr, x.externalId, x.line, x.calls,
          x.medianMs, x.minMs, x.maxMs, x.ratioToApiP50, sl.apiP50, sl.apiP95, x.consistent ? 'sim' : 'nao',
          x.avgBytes, x.maxBytes, Object.keys(x.codes || {}).map(function (k) { return k + ':' + x.codes[k]; }).join(' '),
          x.request, x.body, t.id, t.createdAt].map(csvCell).join(';'));
      });
    });
    return '\ufeff' + lines.join('\r\n');
  }
  function downloadSlowCsv(t) {
    var blob = new Blob([slowCsv(t)], { type: 'text/csv;charset=utf-8' });
    var a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'StressTestAPI_' + t.id + '_consultas_lentas.csv';
    document.body.appendChild(a);
    a.click();
    setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
  }

  // ---------- relatorio ----------

  // Bloco de destaque do TPS maximo de uma API
  function maxReachedTps(t, a) {
    var best = null;
    t.stages.forEach(function (st) { var m = st.apis[a]; if (m && (best == null || m.successTps > best.v)) best = { v: m.successTps, tps: st.tps, label: st.label }; });
    return best;
  }
  function kpiTile(a, label, x, t, target, extra) {
    var sus = x ? x.maxSustainedTps : null;
    var mx = t ? maxReachedTps(t, a) : null;
    var pct = target && sus != null ? Math.round((sus / target) * 100) : null;
    var bar = pct != null ? '<div class="sr-kpi-bar" title="' + pct + '% da meta de referência"><span style="width:' + Math.min(100, pct) + '%;background:' + apiColor(a) + '"></span></div>' : '';
    return '<div class="sr-kpi" style="--api:' + apiColor(a) + '"><div class="sr-kpi-h">' + swatch(apiColor(a)) + esc(label) + '</div>'
      + '<div class="sr-kpi-v">' + (sus == null ? '0' : fInt(sus)) + '<small> TPS</small></div>'
      + '<div class="sr-kpi-l">TPS máximo sustentado</div>'
      + (mx ? '<div class="sr-kpi-s">Maior vazão: <b>' + fNum(mx.v, 0) + ' 2xx/s</b> (estágio ' + esc(mx.label) + ')' + (x && x.peakSecondOk ? '<br>Pico em 1 segundo: <b>' + fInt(x.peakSecondOk) + '/s</b>' : '') + '</div>' : '')
      + (extra || '')
      + (target ? '<div class="sr-kpi-s">Meta de referência: ' + fInt(target) + ' TPS' + (pct != null ? ' (' + pct + '%)' : '') + '</div>' + bar : '')
      + '</div>';
  }

  function render(container, t, opts) {
    opts = opts || {};
    container.innerHTML = '';
    var plan = t.plan, an = t.analysis, apis = plan.apis;
    var meta = t.apiMeta;
    registerApis(meta);
    var cr = plan.criteria;
    var slaText = cr.slaP95ByApi
      ? apis.map(function (a) { return esc(meta[a].label) + ' ' + fInt(slaFor(cr, a)) + ' ms'; }).join(' / ')
      : fInt(cr.slaP95Ms) + ' ms';

    // Cabecalho
    var head = document.createElement('header');
    head.className = 'sr-head';
    head.innerHTML = '<div class="sr-kicker">StressTestAPI - Relatório de capacidade</div>'
      + '<h1>' + (plan.rehearsal ? badge('warning', 'ENSAIO - mock local, sem chamadas às APIs reais') + ' ' : '') + esc(plan.rehearsal ? String(t.name).replace(/^\[ENSAIO\]\s*/, '') : t.name) + '</h1>'
      + (t.description ? '<p class="sr-desc">' + esc(t.description) + '</p>' : '')
      + '<dl class="sr-meta">'
      + '<div><dt>Teste</dt><dd>' + esc(t.id) + '</dd></div>'
      + '<div><dt>Status</dt><dd>' + badge(t.status === 'completed' ? 'good' : 'warning', STATUS_LABEL[t.status] || t.status) + '</dd></div>'
      + '<div><dt>Início</dt><dd>' + fDate(t.createdAt) + '</dd></div>'
      + '<div><dt>Duração</dt><dd>' + fDur(t.durationSec) + '</dd></div>'
      + '<div><dt>Modalidade</dt><dd>' + esc(MODE_LABEL[plan.mode] || plan.mode) + '</dd></div>'
      + '<div><dt>Estágios</dt><dd>' + t.stages.length + ' de ' + plan.stages.length + ' (' + plan.stages.map(function (s) { return s.tps; }).join(', ') + ' TPS por API)</dd></div>'
      + '<div><dt>Meta de referência</dt><dd>' + fInt(an.targetTps) + ' TPS por API</dd></div>'
      + '<div><dt>Endpoint</dt><dd>' + esc(plan.baseUrl) + '</dd></div>'
      + authMeta(t, meta)
      + (t.massaInfo.sources
        // fonte de dados de cada API (testes a partir do cadastro de fontes)
        ? '<div><dt>' + (sourceGroups(t, apis).length > 1 ? 'Fontes de dados' : 'Fonte de dados') + '</dt><dd>' + sourceGroups(t, apis).map(function (g) {
            if (!g.src) return '<small>Sem dados: ' + esc(g.apis.map(function (a) { return meta[a].label; }).join(', ')) + '</small>';
            // so aparece por API quando ela sorteia menos registros que a fonte tem (usa colunas que nem toda linha preenche)
            var partial = g.apis.filter(function (a) { return t.massaInfo.sources[a].usable < g.src.rows; });
            return '<b>' + esc(g.src.name) + '</b> (' + esc(g.src.file) + (g.src.sheet ? ', aba ' + esc(g.src.sheet) : '') + ', ' + fInt(g.src.rows) + ' registros)'
              + (partial.length ? '<br><small>' + partial.map(function (a) { return esc(meta[a].label) + ': ' + fInt(t.massaInfo.sources[a].usable) + ' registros com os campos usados'; }).join('; ') + '</small>' : '');
          }).join('<br>') + '<br><small>Sorteio aleatório por requisição.</small></dd></div>'
        : '<div><dt>Massa</dt><dd>' + fInt(t.massaInfo.rows) + ' registros, sorteio aleatório por requisição (' + esc(t.massaInfo.file) + ')'
          + (t.massaInfo.perApi ? '<br><small>' + apis.map(function (a) { return esc(meta[a].label) + ': ' + fInt(t.massaInfo.perApi[a]); }).join(' | ') + '</small>' : '') + '</dd></div>')
      + '<div class="sr-wide"><dt>Critérios de aprovação por estágio</dt><dd>erro (não 2xx) &le; ' + fNum(cr.maxErrorPct) + '%, latência p95 &le; ' + slaText + ', vazão 2xx &ge; ' + fNum(cr.minAchievedPct) + '% do alvo. Timeout do cliente ' + fInt(cr.timeoutMs) + ' ms.' + (cr.count404AsSuccess ? ' Qualquer HTTP 404 tratado como resposta funcional.' : '')
      + (cr.functionalRules && cr.functionalRules.length ? '<br>Respostas funcionais (contam como sucesso): ' + cr.functionalRules.map(function (r) {
        return esc((r.api === '*' ? 'todas' : (meta[r.api] ? meta[r.api].label : r.api)) + ' HTTP ' + r.status + (r.contains ? ' com "' + r.contains + '"' : '') + (r.description ? ' - ' + r.description : ''));
      }).join('; ') : '')
      + (function () {
        var v = apis.filter(function (a) { return activeChecks(meta[a]).length; });
        return v.length ? '<br>Validação do conteúdo das respostas 2xx (falha conta como erro): ' + v.map(function (a) {
          return esc(meta[a].label + ': ' + activeChecks(meta[a]).map(descCheck).join(', '));
        }).join('; ') : '';
      })() + '</dd></div>'
      + '</dl>';
    if (opts.exported) head.appendChild(themeToggle());
    container.appendChild(head);

    var isSmoke = plan.mode === 'smoke';
    // Objetivo do teste: TPS maximo por API (a meta e referencia)
    if (!isSmoke && t.stages.length) {
      var sK = section('TPS máximo atingido por API', 'Objetivo do teste. Sustentado = maior estágio em que todos os critérios foram atendidos (erro, latência p95 e vazão). Maior vazão = maior média de respostas 2xx por segundo em um estágio, mesmo fora dos critérios.');
      html(sK, '<div class="sr-kpis">' + apis.map(function (a) { return kpiTile(a, meta[a].label, an.perApi[a], t, plan.targetTps); }).join('') + '</div>');
      container.appendChild(sK);
    }

    // Resumo executivo (linguagem de negocio)
    var ex = an.executive;
    if (ex) {
      var s0 = section('Resumo executivo');
      var lvlHead = isSmoke ? 'info' : (ex.lines.some(function (l) { return l.level === 'critical'; }) ? 'critical'
        : ex.lines.some(function (l) { return l.level === 'serious'; }) ? 'serious'
          : ex.lines.every(function (l) { return l.level === 'good'; }) ? 'good'
            : ex.lines.every(function (l) { return l.level === 'good' || l.level === 'info'; }) ? 'info' : 'warning');
      html(s0, '<div class="sr-exec sr-exec-' + lvlHead + '"><p class="sr-exec-h">' + esc(ex.headline) + '</p><ul>'
        + ex.lines.map(function (l) { return '<li>' + swatch(apiColor(l.api)) + '<span>' + esc(l.text) + '</span></li>'; }).join('') + '</ul>'
        + (ex.recommendations.length ? '<p class="sr-exec-sub">Recomendações</p><ol>' + ex.recommendations.map(function (r) { return '<li>' + esc(r) + '</li>'; }).join('') + '</ol>' : '')
        + '</div>');
      container.appendChild(s0);
    }
    var s1 = section('Indicadores por API', 'Capacidade máxima sustentada = maior TPS em que todos os critérios foram atendidos, sem reprovação em estágio anterior.');
    var cards = '<div class="sr-cards">';
    apis.forEach(function (a) {
      var x = an.perApi[a], v = VERDICT[x.verdict];
      var sus = t.stages.filter(function (s) { return s.tps === x.maxSustainedTps && s.apis[a].pass; }).pop();
      cards += '<article class="sr-card" style="--api:' + apiColor(a) + '">'
        + '<div class="sr-card-h">' + swatch(apiColor(a)) + '<div><b>' + esc(meta[a].label) + '</b><small>' + (meta[a].path && meta[a].path.length ? esc(meta[a].path.join(' / ')) + ' | ' : (meta[a].app ? esc(meta[a].app.name) + ' | ' : '')) + esc(meta[a].name) + '</small></div></div>'
        + (isSmoke
          ? '<div class="sr-hero"><span>' + fInt(t.stages[0] && t.stages[0].apis[a].latency.p95) + '</span><small>ms de latência p95 sem carga (smoke não mede TPS)</small></div>'
          : '<div class="sr-hero"><span>' + (x.maxSustainedTps == null ? '0' : fInt(x.maxSustainedTps)) + '</span><small>TPS máx. sustentado</small></div>')
        + badge(v.level, v.label)
        + '<dl>'
        + (isSmoke
          ? '<div><dt>Latência p50</dt><dd>' + fMs(t.stages[0] && t.stages[0].apis[a].latency.p50) + '</dd></div>'
            + '<div><dt>SLA p95</dt><dd>' + fMs(slaFor(cr, a)) + '</dd></div>'
          : '<div><dt>Ponto de ruptura</dt><dd>' + (x.firstFail ? esc(x.firstFail.label) : 'não atingido') + '</dd></div>'
            + '<div><dt>p95 no máx. sustentado</dt><dd>' + (sus ? fMs(sus.apis[a].latency.p95) : '-') + '</dd></div>'
            + '<div><dt>Em relação à meta de referência</dt><dd>' + (x.headroomPct == null ? '-' : (x.headroomPct >= 0 ? '+' : '') + fNum(x.headroomPct) + '%') + '</dd></div>'
            + '<div><dt>Saturação (latência)</dt><dd>' + (x.knee ? fInt(x.knee.tps) + ' TPS' : 'não detectada') + '</dd></div>'
            + '<div><dt>Concorrência na meta de referência</dt><dd>' + (x.concurrency ? '~' + fInt(x.concurrency.atTarget) : '-') + '</dd></div>'
            + '<div><dt>Gargalo provável</dt><dd>' + esc(x.bottleneckLabel || '-') + '</dd></div>')
        + '<div><dt>Pico de 2xx em 1s</dt><dd>' + fInt(x.peakSecondOk) + '/s</dd></div>'
        + '<div><dt>Requisições</dt><dd>' + fInt(x.totals.sent) + '</dd></div>'
        + '<div><dt>Sucesso (2xx)</dt><dd>' + fPct(x.totals.successPct) + '</dd></div>'
        + (plan.rehearsal ? '<div><dt>Rate limit simulado</dt><dd>' + (x.limitTps != null ? '~' + fNum(x.limitTps) + ' TPS' : '-') + '</dd></div>' : '')
        + '</dl></article>';
    });
    cards += '</div>';
    html(s1, cards);
    container.appendChild(s1);

    // Achados
    var s2 = section('Achados e recomendações');
    var fh = '';
    apis.forEach(function (a) {
      fh += '<h3>' + swatch(apiColor(a)) + esc(meta[a].label) + '</h3>' + findingsList(an.perApi[a].findings);
    });
    fh += '<h3>Geral</h3>' + findingsList(an.global);
    html(s2, fh);
    container.appendChild(s2);

    // Graficos por estagio
    var s3 = section('Comportamento por estágio', 'Cada ponto é um estágio do teste. Passe o mouse para ver os valores.');
    var cats = t.stages.map(function (s) { return s.label; });
    function slaSeries() {
      var vals = apis.map(function (a) { return slaFor(cr, a); });
      var same = vals.every(function (v) { return v === vals[0]; });
      if (same) return [{ name: 'SLA p95', color: 'var(--sr-ref)', dashed: true, points: idxPts(function () { return vals[0]; }) }];
      return apis.map(function (a) {
        return { name: 'SLA ' + meta[a].label, color: apiColor(a), dashed: true, points: idxPts(function () { return slaFor(cr, a); }) };
      });
    }
    var idxPts = function (fn) { return t.stages.map(function (s, i) { return { x: i, y: fn(s) }; }); };
    var serTarget = { name: 'Alvo (TPS por API)', color: 'var(--sr-ref)', dashed: true, points: idxPts(function (s) { return s.tps; }) };
    var distinctTps = {};
    t.stages.forEach(function (s) { distinctTps[s.tps] = 1; });
    var capacityMode = plan.mode === 'step' && Object.keys(distinctTps).length >= 3;
    if (capacityMode) {
      s3.querySelector('.sr-intro').textContent = 'Curvas de capacidade por API: no eixo horizontal a carga oferecida (TPS alvo do estágio). '
        + 'À esquerda, a latência (p50, p95, p99) contra o SLA; à direita, a vazão entregue contra a ideal. O ponto em que as curvas se afastam do comportamento linear é o limite prático.';
      var maxT = Math.max.apply(null, t.stages.map(function (s) { return s.tps; }));
      var tpsTicks = Object.keys(distinctTps).map(Number);
      apis.forEach(function (a) {
        var x = an.perApi[a];
        var pts = function (fn) { return t.stages.map(function (s) { return { x: s.tps, y: fn(s.apis[a]) }; }); };
        var mk = [];
        if (x.knee) mk.push({ x: x.knee.tps, label: 'Saturação', color: 'var(--sr-warning-ink)' });
        if (x.firstFail) mk.push({ x: x.firstFail.tps, label: 'Ruptura', color: 'var(--sr-critical)' });
        if (an.targetTps <= maxT) mk.push({ x: an.targetTps, label: 'Meta', color: 'var(--sr-text-2)' });
        var row = document.createElement('div');
        row.className = 'sr-grid2 sr-mult';
        html(row, '<h3 class="sr-mult-h">' + swatch(apiColor(a)) + esc(meta[a].label) + '</h3>');
        row.appendChild(lineChart({
          width: 560, height: 300, title: 'Latência x carga', subtitle: 'p50, p95 e p99 por estágio; tracejado: SLA p95 (' + fInt(slaFor(cr, a)) + ' ms)',
          series: [
            { name: 'SLA p95', color: 'var(--sr-ref)', dashed: true, points: [{ x: t.stages[0].tps, y: slaFor(cr, a) }] },
            { name: 'p50', color: 'var(--sr-q50)', points: pts(function (m) { return m.latency.p50; }) },
            { name: 'p95', color: apiColor(a), points: pts(function (m) { return m.latency.p95; }) },
            { name: 'p99', color: 'var(--sr-q99)', points: pts(function (m) { return m.latency.p99; }) }
          ],
          markers: mk, xTicks: tpsTicks, xFormat: function (v) { return fInt(Math.round(v)) + ' TPS'; }, yFormat: function (v) { return fInt(Math.round(v)) + ' ms'; }
        }));
        row.appendChild(lineChart({
          width: 560, height: 300, title: 'Vazão entregue x carga', subtitle: 'Tracejado: ideal (tudo que foi pedido atendido com sucesso)',
          series: [
            { name: 'Ideal', color: 'var(--sr-ref)', dashed: true, points: pts(function () { return null; }).map(function (p) { return { x: p.x, y: p.x }; }) },
            { name: 'Vazão 2xx', color: apiColor(a), points: pts(function (m) { return m.successTps; }) },
            { name: 'Erros/s', color: 'var(--sr-critical)', points: pts(function (m) { return Math.max(0, (m.responseTps || 0) - (m.successTps || 0)); }) }
          ],
          markers: mk, xTicks: tpsTicks, xFormat: function (v) { return fInt(Math.round(v)) + ' TPS'; }, yFormat: function (v) { return fNum(v, 1) + ' TPS'; }
        }));
        s3.appendChild(row);
      });
    }
    if (!capacityMode) s3.appendChild(lineChart({
      title: 'Vazão de respostas 2xx x alvo', subtitle: 'TPS efetivamente atendido com sucesso em cada estágio', categories: cats,
      series: [serTarget].concat(apis.map(function (a) { return { name: meta[a].label, color: apiColor(a), points: idxPts(function (s) { return s.apis[a].successTps; }) }; })),
      yFormat: function (v) { return fNum(v, 1) + ' TPS'; }
    }));
    if (!capacityMode) s3.appendChild(lineChart({
      title: 'Latência p95 por estágio', subtitle: 'Linhas tracejadas: SLA p95 de cada API (' + slaText.replace(/<[^>]*>/g, '') + ')', categories: cats,
      series: slaSeries(cats.length)
        .concat(apis.map(function (a) { return { name: meta[a].label, color: apiColor(a), points: idxPts(function (s) { return s.apis[a].latency.p95; }) }; })),
      yFormat: function (v) { return fInt(Math.round(v)) + ' ms'; }
    }));
    s3.appendChild(lineChart({
      title: 'Taxa de erro por estágio', subtitle: 'Requisições sem resposta 2xx sobre o total disparado. Tracejado: limite do critério (' + fNum(cr.maxErrorPct) + '%)', categories: cats,
      series: [{ name: 'Limite de erro', color: 'var(--sr-ref)', dashed: true, points: idxPts(function () { return cr.maxErrorPct; }) }]
        .concat(apis.map(function (a) { return { name: meta[a].label, color: apiColor(a), points: idxPts(function (s) { return s.apis[a].errorPct; }) }; })),
      yFormat: function (v) { return fNum(v, 1) + '%'; }
    }));
    container.appendChild(s3);

    // Linha do tempo por API: requisicoes por segundo (alvo, 2xx, erros) + mapa de calor de latencia
    var s4 = section('Linha do tempo (segundo a segundo)', 'Um bloco por API. Linhas pontilhadas finas: troca de estágio. Marcos coloridos: primeira ocorrência de 429, 5xx, timeout, erro de rede e parada. Eixo horizontal em minutos:segundos desde o início.');
    var tgt = targetPoints(t);
    apis.forEach(function (a) {
      var tl = t.timeline[a] || [];
      var mk = eventMarkers(t, a);
      html(s4, '<h3 class="sr-mult-h">' + swatch(apiColor(a)) + esc(meta[a].label) + '</h3>');
      s4.appendChild(lineChart({
        title: 'Requisições por segundo', subtitle: 'Alvo do estágio, respostas de sucesso e erros', height: 240,
        series: [
          { name: 'Alvo', color: 'var(--sr-ref)', dashed: true, points: tgt },
          { name: 'Sucesso (2xx/funcional)', color: apiColor(a), points: tl.map(function (b) { return { x: b.t, y: b.ok }; }) },
          { name: 'Erros', color: 'var(--sr-critical)', points: tl.map(function (b) { return { x: b.t, y: b.err }; }) }
        ],
        markers: mk, xFormat: fClock, yFormat: function (v) { return fInt(Math.round(v)) + '/s'; }
      }));
      s4.appendChild(heatmap({
        title: 'Mapa de calor de latência', subtitle: 'Distribuição das respostas por faixa de latência em cada instante: mostra perfis lentos, picos e retries que a linha de p95 esconde.',
        timeline: tl, edges: t.heatEdges, color: apiColor(a), markers: mk, slaMs: slaFor(cr, a)
      }));
    });
    container.appendChild(s4);

    // Distribuicao
    var s5 = section('Códigos de resposta');
    s5.appendChild(stackedBars(apis.map(function (a) {
      var c = an.perApi[a].totals.classes, vals = {};
      Object.keys(c).forEach(function (k) { vals[k] = c[k]; });
      vals.skipped = an.perApi[a].totals.skipped;
      return { label: meta[a].label, color: apiColor(a), values: vals };
    })));
    var codesTbl = '<div class="sr-grid2">';
    apis.forEach(function (a) {
      var tot = an.perApi[a].totals, codes = Object.keys(tot.codes).sort(function (x, y) { return tot.codes[y] - tot.codes[x]; });
      codesTbl += '<table class="sr-table"><caption>' + swatch(apiColor(a)) + esc(meta[a].label) + '</caption><thead><tr><th>HTTP / erro</th><th class="n">Qtde</th><th class="n">%</th></tr></thead><tbody>'
        + codes.map(function (k) { return '<tr><td>' + esc(k) + '</td><td class="n">' + fInt(tot.codes[k]) + '</td><td class="n">' + fPct((tot.codes[k] / Math.max(1, tot.completed)) * 100) + '</td></tr>'; }).join('')
        + (tot.skipped ? '<tr><td>Não disparada</td><td class="n">' + fInt(tot.skipped) + '</td><td class="n">-</td></tr>' : '')
        + '</tbody></table>';
    });
    codesTbl += '</div>';
    var hasBiz = apis.some(function (a) { return (an.perApi[a].bizCodes || []).length; });
    if (hasBiz) {
      codesTbl += '<h3>Códigos de negócio e erro no corpo da resposta</h3><p class="sr-muted" style="margin:0">Agrupa respostas não 2xx pelo código encontrado no corpo (ex.: EC008), além do status HTTP. Inclui as respostas funcionais.</p><div class="sr-grid2">';
      apis.forEach(function (a) {
        var bz = an.perApi[a].bizCodes || [];
        if (!bz.length) return;
        codesTbl += '<table class="sr-table"><caption>' + swatch(apiColor(a)) + esc(meta[a].label) + '</caption><thead><tr><th>Status e código</th><th class="n">Qtde</th></tr></thead><tbody>'
          + bz.map(function (kv) { return '<tr><td class="sr-code">' + esc(kv[0]) + '</td><td class="n">' + fInt(kv[1]) + '</td></tr>'; }).join('') + '</tbody></table>';
      });
      codesTbl += '</div>';
    }
    html(s5, codesTbl);
    container.appendChild(s5);

    // Tabela detalhada
    var s6 = section('Detalhe por estágio', 'Latências em ms considerando todas as respostas. Vazão 2xx = respostas de sucesso por segundo (2xx e respostas funcionais).');
    var det = '';
    apis.forEach(function (a) {
      det += '<div class="sr-scroll"><table class="sr-table sr-detail"><caption>' + swatch(apiColor(a)) + esc(meta[a].label) + '</caption><thead><tr>'
        + '<th>Estágio</th><th class="n">Disparadas</th><th class="n">Vazão 2xx</th><th class="n">% alvo</th><th class="n">2xx</th><th class="n">2xx vazio</th><th class="n">Funcional</th><th class="n">Inválida</th><th class="n">4xx</th><th class="n">429</th><th class="n">5xx</th><th class="n">Timeout</th><th class="n">Rede</th><th class="n">Não disp.</th><th class="n">Erro %</th>'
        + '<th class="n">Mín</th><th class="n">Média</th><th class="n">p50</th><th class="n">p90</th><th class="n">p95</th><th class="n">p99</th><th class="n">Máx</th><th class="n">Tam. médio</th><th>Resultado</th></tr></thead><tbody>';
      t.stages.forEach(function (s) {
        var x = s.apis[a], c = x.classes, l = x.latency;
        det += '<tr><td>' + esc(s.label) + '</td><td class="n">' + fInt(x.sent) + '</td><td class="n">' + fNum(x.successTps) + '</td><td class="n">' + fPct(x.achievedPct) + '</td>'
          + '<td class="n">' + fInt(c.ok) + '</td><td class="n">' + fInt(c.ok_empty) + '</td><td class="n">' + fInt(c.functional || 0) + '</td><td class="n">' + fInt(c.invalid || 0) + '</td><td class="n">' + fInt(c.c4xx) + '</td><td class="n">' + fInt(c.throttled) + '</td><td class="n">' + fInt(c.s5xx) + '</td><td class="n">' + fInt(c.timeout) + '</td><td class="n">' + fInt(c.net) + '</td><td class="n">' + fInt(x.skipped) + '</td>'
          + '<td class="n">' + fPct(x.errorPct) + '</td><td class="n">' + fInt(l.min) + '</td><td class="n">' + fInt(l.avg) + '</td><td class="n">' + fInt(l.p50) + '</td><td class="n">' + fInt(l.p90) + '</td><td class="n">' + fInt(l.p95) + '</td><td class="n">' + fInt(l.p99) + '</td><td class="n">' + fInt(l.max) + '</td><td class="n">' + fBytes(x.responseBytes && x.responseBytes.avg) + '</td>'
          + '<td>' + (x.pass ? badge('good', 'Aprovado') : badge('critical', 'Reprovado') + '<div class="sr-reason">' + esc(x.reasons.join('; ')) + '</div>') + '</td></tr>';
      });
      det += '</tbody></table></div>';
    });
    html(s6, det);
    container.appendChild(s6);

    // Ranking de consultas lentas
    if (t.slowInputs) {
      var s65 = section('Ranking de consultas lentas',
        'Endereços/externalIds com maior latência mediana. "Sempre lenta" = até a chamada mais rápida ficou acima do p95 da API (problema do dado/consulta, não da carga). O CSV traz a requisição pronta para reproduzir.');
      html(s65, '<div class="row"><button type="button" class="sr-btn" data-slowcsv>Baixar CSV para o Inventário</button></div>');
      var rk = '';
      apis.forEach(function (a) {
        var sl = t.slowInputs[a];
        if (!sl) return;
        var useAddr = a === 'geographicAddress';
        rk += '<h3>' + swatch(apiColor(a)) + esc(meta[a].label) + '</h3>'
          + '<p class="sr-muted" style="margin:0 0 6px">' + fInt(sl.distinct) + ' entradas distintas | mediana da API ' + fMs(sl.apiP50) + ' | p95 ' + fMs(sl.apiP95)
          + ' | sempre lentas: ' + fInt(sl.consistentCount)
          + (sl.corrBytesLatency != null ? ' | correlação tamanho x latência ' + fNum(sl.corrBytesLatency, 2) : ' | tamanho da resposta não registrado neste teste') + '</p>'
          + '<div class="sr-scroll"><table class="sr-table"><thead><tr><th class="n">#</th><th>Endereço</th><th>Cidade/UF</th><th>' + (useAddr ? 'CEP / nº' : 'externalId') + '</th>'
          + '<th class="n">Chamadas</th><th class="n">Mediana</th><th class="n">Mín - Máx</th><th class="n">x API</th><th class="n">Tam. médio</th><th>Situação</th></tr></thead><tbody>'
          + sl.top.slice(0, 15).map(function (x, i) {
            return '<tr><td class="n">' + (i + 1) + '</td><td>' + esc(x.endereco || '-') + '</td><td>' + esc((x.cidade || '-') + (x.uf ? '/' + x.uf : '')) + '</td>'
              + '<td class="sr-code">' + esc(useAddr ? (x.postcode || '') + ' / ' + (x.streetNr || '') : (x.externalId || x.input)) + '</td>'
              + '<td class="n">' + fInt(x.calls) + '</td><td class="n">' + fMs(x.medianMs) + '</td><td class="n">' + fInt(x.minMs) + ' - ' + fInt(x.maxMs) + '</td>'
              + '<td class="n">' + fNum(x.ratioToApiP50, 1) + 'x</td><td class="n">' + fBytes(x.avgBytes) + '</td>'
              + '<td>' + (x.consistent ? badge('warning', 'Sempre lenta') : (x.calls < 2 ? '<span class="sr-muted">1 chamada</span>' : '<span class="sr-muted">variável</span>')) + '</td></tr>';
          }).join('') + '</tbody></table></div>';
      });
      html(s65, rk);
      s65.querySelector('[data-slowcsv]').addEventListener('click', function () { downloadSlowCsv(t); });
      container.appendChild(s65);
    }

    // Amostras de erro
    var s7 = section('Amostras de erro', 'Respostas distintas não 2xx (agrupadas por código e início do corpo).');
    var sm = '';
    apis.forEach(function (a) {
      var list = (t.errorSamples[a] || []).slice(0, 15);
      sm += '<h3>' + swatch(apiColor(a)) + esc(meta[a].label) + '</h3>';
      if (!list.length) { sm += '<p class="sr-muted">Sem erros.</p>'; return; }
      sm += '<div class="sr-scroll"><table class="sr-table"><thead><tr><th>Código</th><th class="n">Qtde</th><th>Corpo / mensagem</th><th>Exemplo de requisição</th></tr></thead><tbody>'
        + list.map(function (e) { return '<tr><td>' + esc(e.code) + '</td><td class="n">' + fInt(e.count) + '</td><td class="sr-code">' + esc(e.body) + '</td><td class="sr-code">' + esc(e.example) + '</td></tr>'; }).join('')
        + '</tbody></table></div>';
    });
    html(s7, sm);
    container.appendChild(s7);

    // APIM (nao se aplica ao ensaio)
    if (plan.rehearsal) {
      html(container, '<footer class="sr-foot">ENSAIO gerado por StressTestAPI contra mock local em ' + fDate(t.finishedAt) + '. Nenhuma chamada foi feita às APIs reais.</footer>');
      return;
    }
    // Observacoes do API Gateway (sem limites: o rate limit fica so no cadastro e nos avisos antes do teste)
    var L = t.limitsSnapshot || {};
    var notesList = function (notes) { return (notes && notes.length) ? '<ul class="sr-notes">' + notes.map(function (n) { return '<li>' + esc(n) + '</li>'; }).join('') + '</ul>' : ''; };
    var apiList = function (list) { return '<p>' + list.map(function (a) { return swatch(apiColor(a)) + esc(meta[a].label); }).join(' &nbsp; ') + '</p>'; };
    if (Array.isArray(L.gateways)) {
      L.gateways.forEach(function (g) {
        var sub = [g.name, g.description, g.analyzedAt ? 'análise de ' + g.analyzedAt : ''].filter(Boolean).join('; ');
        var sec = section('Observações do API Gateway no momento do teste', sub ? sub + '.' : '');
        html(sec, (L.gateways.length > 1 ? apiList(g.apis) : '') + (notesList(g.notes) || '<p class="hint">Sem observações cadastradas para este API Gateway.</p>'));
        container.appendChild(sec);
      });
    } else if (L.source || (L.notes && L.notes.length)) {
      // testes de antes do cadastro de gateway: observacoes gravadas no teste
      var s8 = section('Observações do API Gateway no momento do teste', L.source ? 'Fonte: ' + L.source + ' (análise de ' + (L.analyzedAt || '-') + ').' : '');
      html(s8, notesList(L.notes));
      container.appendChild(s8);
    }

    html(container, '<footer class="sr-foot">Gerado por StressTestAPI em ' + fDate(opts.exported ? new Date().toISOString() : t.finishedAt)
      + '. Gerador: Node ' + esc(t.generator && t.generator.node) + (t.generator && t.generator.workers ? ', ' + t.generator.workers + ' thread(s) de disparo' : '') + ', até ' + fInt(plan.maxInFlight) + ' requisições simultâneas. Dados brutos por requisição no CSV do teste.</footer>');
  }


  // ---------- comparacao entre testes (2 a 6) ----------
  // tests: em ordem cronologica; o primeiro (A) e a referencia. Aceita tambem renderCompare(el, A, B).
  var CMP_MAX = 6;
  function renderCompare(container, tests, opts) {
    if (!Array.isArray(tests)) { tests = [tests, opts]; opts = {}; }
    opts = opts || {};
    tests = tests.slice(0, CMP_MAX);
    container.innerHTML = '';
    var L = function (i) { return String.fromCharCode(65 + i); };
    var tcolor = function (i) { return 'var(--sr-t' + (i + 1) + ')'; };
    var meta = {};
    tests.forEach(function (t) { registerApis(t.apiMeta); Object.keys(t.apiMeta || {}).forEach(function (k) { meta[k] = t.apiMeta[k]; }); });
    // uniao das APIs, na ordem em que aparecem
    var apis = [];
    tests.forEach(function (t) { t.plan.apis.forEach(function (a) { if (apis.indexOf(a) < 0) apis.push(a); }); });
    var has = function (t, a) { return t.plan.apis.indexOf(a) >= 0 && t.analysis.perApi[a]; };
    var A = tests[0];

    var head = document.createElement('header');
    head.className = 'sr-head';
    head.innerHTML = '<div class="sr-kicker">StressTestAPI - Comparação entre testes</div><h1>' + (tests.length === 2 ? 'Antes x depois' : 'Comparação de ' + tests.length + ' testes') + '</h1>'
      + '<dl class="sr-meta">' + tests.map(function (t, i) {
        return '<div class="sr-wide"><dt>' + swatch(tcolor(i)) + L(i) + (i === 0 ? ' (referência)' : '') + '</dt><dd>' + esc(t.name) + ' <small>(' + esc(t.id) + ', ' + fDate(t.createdAt) + ', '
          + esc(MODE_LABEL[t.plan.mode] || t.plan.mode) + ', pico ' + fInt(Math.max.apply(null, t.plan.stages.map(function (x) { return x.tps; }))) + ' TPS'
          + (t.plan.rehearsal ? ', ENSAIO' : '') + ')</small></dd></div>';
      }).join('') + '</dl>';
    if (opts.exported) head.appendChild(themeToggle());
    container.appendChild(head);
    if (!apis.length) { html(container, '<p class="sr-muted">Os testes não têm APIs.</p>'); return; }

    // ---- resumo
    var s1 = section('Resumo da comparação', 'Variação sempre em relação ao teste A (referência). Uma API ausente em algum teste aparece como "não testada".');
    var lines = [];
    var body = '';
    apis.forEach(function (a) {
      var ref = has(A, a) ? A.analysis.perApi[a] : null;
      var tbl = '<div class="sr-scroll"><table class="sr-table"><caption>' + swatch(apiColor(a)) + esc(meta[a] ? meta[a].label : a) + '</caption><thead><tr><th>Teste</th>'
        + '<th class="n">Máx. sustentado</th><th class="n">Variação</th><th class="n">p95 no máx.</th><th class="n">Sucesso</th><th class="n">Disparadas</th><th>Saturação</th><th>Veredito</th></tr></thead><tbody>';
      tests.forEach(function (t, i) {
        var label = swatch(tcolor(i)) + '<b>' + L(i) + '</b> ' + esc(t.id);
        if (!has(t, a)) { tbl += '<tr><td>' + label + '</td><td colspan="7" class="sr-muted">não testada</td></tr>'; return; }
        var x = t.analysis.perApi[a];
        var v = x.maxSustainedTps;
        var delta = i > 0 && ref && ref.maxSustainedTps && v != null ? ((v - ref.maxSustainedTps) / ref.maxSustainedTps) * 100 : null;
        tbl += '<tr><td>' + label + '</td><td class="n">' + fInt(v) + '</td>'
          + '<td class="n">' + (i === 0 ? 'ref.' : delta == null ? '-' : badge(delta > 5 ? 'good' : delta < -5 ? 'critical' : 'info', (delta >= 0 ? '+' : '') + fNum(delta, 0) + '%')) + '</td>'
          + '<td class="n">' + fMs(x.p95AtSustained) + '</td><td class="n">' + fPct(x.totals.successPct) + '</td><td class="n">' + fInt(x.totals.sent) + '</td>'
          + '<td>' + (x.knee ? fInt(x.knee.tps) + ' TPS' : '-') + '</td><td>' + esc((VERDICT[x.verdict] || { label: x.verdict }).label) + '</td></tr>';
        if (i > 0 && ref) {
          var name = meta[a].label + ' (' + L(i) + ' x A)';
          var va = ref.maxSustainedTps;
          if (va != null && v != null && va !== v) lines.push({ level: v > va ? 'good' : 'critical', text: name + ': capacidade sustentada ' + (v > va ? 'subiu' : 'caiu') + ' de ' + fInt(va) + ' para ' + fInt(v) + ' TPS (' + (delta >= 0 ? '+' : '') + fNum(delta, 0) + '%).' });
          else if (va != null && v != null) lines.push({ level: 'info', text: name + ': mesma capacidade sustentada (' + fInt(v) + ' TPS).' });
          // latencia nos mesmos patamares de TPS
          var worse = [], better = [];
          t.stages.forEach(function (sb) {
            var sa = A.stages.filter(function (y) { return y.tps === sb.tps; })[0];
            var pa = sa && sa.apis[a] && sa.apis[a].latency.p95, pb = sb.apis[a] && sb.apis[a].latency.p95;
            if (pa && pb) {
              if (pb > pa * 1.2 && pb - pa > 50) worse.push(sb.tps + ' TPS (' + fInt(pa) + ' -> ' + fInt(pb) + ' ms)');
              if (pb < pa / 1.2 && pa - pb > 50) better.push(sb.tps + ' TPS (' + fInt(pa) + ' -> ' + fInt(pb) + ' ms)');
            }
          });
          if (worse.length) lines.push({ level: 'warning', text: name + ': p95 piorou em ' + worse.slice(0, 5).join(', ') + '.' });
          if (better.length) lines.push({ level: 'good', text: name + ': p95 melhorou em ' + better.slice(0, 5).join(', ') + '.' });
        }
      });
      body += tbl + '</tbody></table></div>';
    });
    html(s1, findingsList(lines) + body);
    container.appendChild(s1);

    // ---- erros por tipo (% das disparadas), para ver o que mudou alem da capacidade
    var ERR = ['invalid', 'c4xx', 'throttled', 's5xx', 'timeout', 'net', 'skipped'];
    var s3 = section('Erros por tipo', 'Percentual das requisições disparadas em todo o teste. Ajuda a ver se a mudança trocou um tipo de erro por outro (ex.: 429 por 5xx).');
    var et = '';
    apis.forEach(function (a) {
      et += '<div class="sr-scroll"><table class="sr-table"><caption>' + swatch(apiColor(a)) + esc(meta[a] ? meta[a].label : a) + '</caption><thead><tr><th>Teste</th>'
        + ERR.map(function (c) { return '<th class="n">' + esc(CLASS_INFO[c].label) + '</th>'; }).join('') + '<th class="n">Erro total</th></tr></thead><tbody>';
      tests.forEach(function (t, i) {
        var label = swatch(tcolor(i)) + '<b>' + L(i) + '</b>';
        if (!has(t, a)) { et += '<tr><td>' + label + '</td><td colspan="' + (ERR.length + 1) + '" class="sr-muted">não testada</td></tr>'; return; }
        var tot = t.analysis.perApi[a].totals;
        var sent = tot.sent || 0;
        var pc = function (n) { return sent ? fPct((n / sent) * 100) : '-'; };
        et += '<tr><td>' + label + '</td>' + ERR.map(function (c) { return '<td class="n">' + pc(c === 'skipped' ? tot.skipped || 0 : (tot.classes[c] || 0)) + '</td>'; }).join('')
          + '<td class="n">' + (sent ? fPct(100 - tot.successPct) : '-') + '</td></tr>';
      });
      et += '</tbody></table></div>';
    });
    html(s3, et);
    container.appendChild(s3);

    // ---- graficos por patamar de TPS
    var tpsSet = {};
    tests.forEach(function (t) { t.stages.forEach(function (x) { tpsSet[x.tps] = 1; }); });
    var cmpTicks = Object.keys(tpsSet).map(Number);
    if (cmpTicks.length < 2) {
      html(container, '<p class="sr-muted">Os testes têm um único patamar de TPS: a comparação gráfica por patamar não se aplica (veja as tabelas acima).</p>');
      return;
    }
    var s2 = section('Latência e vazão nos mesmos patamares', 'Uma linha por teste (A, B, C...). Eixo horizontal: TPS alvo do estágio.');
    apis.forEach(function (a) {
      var pts = function (t, fn) { return t.stages.map(function (x) { return { x: x.tps, y: x.apis[a] ? fn(x.apis[a]) : null }; }); };
      var ser = function (fn) {
        return tests.map(function (t, i) { return has(t, a) ? { name: L(i) + ' ' + t.id, color: tcolor(i), points: pts(t, fn) } : null; }).filter(Boolean);
      };
      var row = document.createElement('div');
      row.className = 'sr-grid2 sr-mult';
      html(row, '<h3 class="sr-mult-h">' + swatch(apiColor(a)) + esc(meta[a] ? meta[a].label : a) + '</h3>');
      row.appendChild(lineChart({ width: 560, height: 280, title: 'Latência p95', series: ser(function (m) { return m.latency.p95; }),
        xTicks: cmpTicks, xFormat: function (v) { return fInt(Math.round(v)) + ' TPS'; }, yFormat: function (v) { return fInt(Math.round(v)) + ' ms'; } }));
      row.appendChild(lineChart({ width: 560, height: 280, title: 'Vazão 2xx', series: ser(function (m) { return m.successTps; }),
        xTicks: cmpTicks, xFormat: function (v) { return fInt(Math.round(v)) + ' TPS'; }, yFormat: function (v) { return fNum(v, 1) + ' TPS'; } }));
      s2.appendChild(row);
    });
    container.appendChild(s2);
  }



  // ---------- relatorio consolidado do roteiro ----------
  var STEP_STATUS = {
    concluido: ['good', 'Concluído'], executando: ['info', 'Executando'], pendente: ['info', 'Pendente'], pulado: ['warning', 'Pulado'],
    cancelado: ['warning', 'Cancelado'], reprovado: ['critical', 'Reprovado'], erro: ['critical', 'Erro']
  };

  function stageRow(st, a) { return st && st.apis && st.apis[a] ? st.apis[a] : null; }
  function errPct(m) { return m ? m.errorPct : null; }

  // Resultado de uma API em cada modalidade do roteiro
  function scriptApiFacts(steps, a) {
    var f = { smoke: null, step: null, fixed: [], spike: [] };
    steps.forEach(function (s) {
      var t = s.t;
      if (!t || t.plan.apis.indexOf(a) < 0 || !t.stages.length) return;
      var x = t.analysis.perApi[a];
      if (t.plan.mode === 'smoke') {
        var m0 = stageRow(t.stages[0], a);
        f.smoke = { step: s, m: m0, p95: m0 && m0.latency.p95, pass: m0 && m0.pass };
      } else if (t.plan.mode === 'step') {
        var sus = x.maxSustainedTps;
        var susStage = null, failStage = null;
        t.stages.forEach(function (st) {
          var m = stageRow(st, a);
          if (m && m.pass && st.tps === sus) susStage = st;
          if (m && !m.pass && !failStage) failStage = st;
        });
        if (!f.step || (sus || 0) > (f.step.sus || 0)) {
          f.step = { step: s, t: t, x: x, sus: sus, susStage: susStage, failStage: failStage, knee: x.knee };
        }
      } else if (t.plan.mode === 'fixed') {
        var st0 = t.stages[0];
        f.fixed.push({ step: s, t: t, tps: st0.tps, m: stageRow(st0, a), apisCount: t.plan.apis.length });
      } else if (t.plan.mode === 'spike') {
        f.spike.push({ step: s, t: t, base: t.stages[0], peak: t.stages[1], rec: t.stages[2] });
      }
    });
    return f;
  }

  // Escada: estagio com o TPS mais proximo (para comparar com outra modalidade na mesma carga)
  function nearestStepStage(f, tps, a) {
    if (!f.step) return null;
    var best = null;
    f.step.t.stages.forEach(function (st) {
      if (!stageRow(st, a)) return;
      if (!best || Math.abs(st.tps - tps) < Math.abs(best.tps - tps)) best = st;
    });
    return best;
  }

  function pctDelta(a, b) { return a && b != null ? ((b - a) / a) * 100 : null; }
  function signed(v) { return (v >= 0 ? '+' : '') + fNum(v, 0) + '%'; }

  // Ganhos e perdas entre modalidades para uma API
  function scriptInsights(f, a, label, target) {
    var out = [];
    var base = f.smoke && f.smoke.p95;
    if (f.step) {
      var ss = f.step.susStage, ms = stageRow(ss, a);
      if (ss && ms && base) {
        var r = ms.latency.p95 / base;
        out.push({ level: r >= 3 ? 'warning' : 'info', text: 'Smoke x escada: da carga mínima (p95 ' + fMs(base) + ') até o máximo sustentado de ' + fInt(ss.tps) + ' TPS (p95 ' + fMs(ms.latency.p95) + '), ' + (r < 1.2 ? 'a latência ficou praticamente igual: a carga não degrada a API até esse ponto.' : 'a latência ficou ' + fNum(r, 1) + 'x maior.') });
      }
      if (f.step.sus == null) out.push({ level: 'critical', text: 'Escada: nenhum estágio aprovado; a API não sustentou nem o primeiro patamar.' });
      else if (f.step.sus >= target) out.push({ level: 'good', text: 'Escada (carga isolada e gradual): TPS máximo sustentado de ' + fInt(f.step.sus) + ' TPS, atinge a meta de referência de ' + fInt(target) + ' TPS.' });
      else out.push({ level: 'info', text: 'Escada (carga isolada e gradual): TPS máximo sustentado de ' + fInt(f.step.sus) + ' TPS, ' + fNum((f.step.sus / target) * 100, 0) + '% da meta de referência de ' + fInt(target) + ' TPS' + (f.step.failStage ? ' (os critérios deixaram de ser atendidos em ' + fInt(f.step.failStage.tps) + ' TPS)' : '') + '.' });
    }
    f.fixed.forEach(function (c) {
      if (!c.m) return;
      var est = nearestStepStage(f, c.tps, a), me = stageRow(est, a);
      var who = c.apisCount > 1 ? 'Carga combinada (' + c.apisCount + ' APIs ao mesmo tempo)' : 'Carga constante';
      var txt = who + ' a ' + fInt(c.tps) + ' TPS por ' + fDur(c.t.plan.stages[0].durationSec) + ': ' + (c.m.pass ? 'aprovada' : 'reprovada') + ', p95 ' + fMs(c.m.latency.p95) + ', erro ' + fPct(c.m.errorPct) + '.';
      var level = c.m.pass ? 'good' : 'critical';
      if (me && est) {
        var d = pctDelta(me.latency.p95, c.m.latency.p95);
        var same = est.tps === c.tps ? 'no mesmo patamar' : 'no patamar mais próximo (' + fInt(est.tps) + ' TPS)';
        txt += ' Comparada com a escada ' + same + ' (p95 ' + fMs(me.latency.p95) + ', erro ' + fPct(me.errorPct) + '): p95 ' + signed(d) + '.';
        if (me.pass && !c.m.pass) { level = 'critical'; txt += ' Passa isolada e reprova junto com as outras APIs: o gargalo é compartilhado (backend, banco ou rede comum).'; }
        else if (c.apisCount > 1 && d > 20 && c.m.latency.p95 - me.latency.p95 > 50) { level = c.m.pass ? 'warning' : level; txt += ' A carga simultânea nas outras APIs pesa sobre esta.'; }
        else if (c.apisCount > 1 && c.m.pass) txt += ' Sem interferência relevante entre as APIs.';
        if (c.t.plan.stages[0].durationSec > est.durationSec && c.m.pass) txt += ' Sustentou ' + fDur(c.t.plan.stages[0].durationSec) + ' contínuos, mais que o estágio da escada (' + fDur(est.durationSec) + ').';
      }
      out.push({ level: level, text: txt });
    });
    f.spike.forEach(function (sp) {
      var mb = stageRow(sp.base, a), mp = stageRow(sp.peak, a), mr = stageRow(sp.rec, a);
      if (!mp) return;
      var txt = 'Spike ' + fInt(sp.base.tps) + ' -> ' + fInt(sp.peak.tps) + ' TPS sem rampa: pico ' + (mp.pass ? 'aprovado' : 'reprovado') + ' (p95 ' + fMs(mp.latency.p95) + ', erro ' + fPct(mp.errorPct) + ')';
      var level = mp.pass ? 'good' : 'critical';
      var est = nearestStepStage(f, sp.peak.tps, a), me = stageRow(est, a);
      if (me) {
        var d = pctDelta(me.latency.p95, mp.latency.p95);
        txt += '; na escada, com subida gradual, ' + fInt(est.tps) + ' TPS teve p95 ' + fMs(me.latency.p95) + ' (spike ' + signed(d) + ')';
        if (d > 20 && mp.latency.p95 - me.latency.p95 > 50) { txt += ': a subida brusca custa latência (aquecimento, conexões novas ou auto scaling)'; if (level === 'good') level = 'warning'; }
      }
      txt += '.';
      if (mr && mb) {
        var rr = mr.latency.p95 / mb.latency.p95;
        var ok = mr.pass && rr <= 1.2;
        txt += ' Recuperação: ' + (ok ? 'voltou ao normal' : 'não voltou ao normal') + ' (p95 ' + fMs(mr.latency.p95) + ' contra ' + fMs(mb.latency.p95) + ' na base, erro ' + fPct(mr.errorPct) + ').';
        if (!ok) level = 'critical';
      }
      out.push({ level: level, text: txt });
    });
    return out;
  }


  function scriptReliable(f, a) {
    var vals = [];
    if (f.step && f.step.sus != null) vals.push({ v: f.step.sus, lt: false });
    f.fixed.forEach(function (c) { if (c.m && !c.m.pass) vals.push({ v: c.tps, lt: true }); });
    f.spike.forEach(function (sp) { var mp = stageRow(sp.peak, a); if (mp && !mp.pass) vals.push({ v: sp.peak.tps, lt: true }); });
    vals.sort(function (x, y) { return x.v - y.v || (y.lt - x.lt); });
    return vals[0] || null;
  }

  function renderScript(container, S, tests, opts) {
    opts = opts || {};
    container.innerHTML = '';
    var steps = S.steps.map(function (s, i) { var c = {}; for (var k in s) c[k] = s[k]; c.idx = i + 1; c.t = s.testId ? tests[s.testId] : null; return c; });
    var done = steps.filter(function (s) { return s.t; });
    var ref = done[0] && done[0].t;
    // APIs e metadados de todos os passos (cada passo pode testar APIs diferentes)
    var meta = {};
    var apis = [];
    done.forEach(function (s) {
      s.t.plan.apis.forEach(function (a) {
        if (apis.indexOf(a) < 0) apis.push(a);
        if (!meta[a]) meta[a] = s.t.apiMeta[a];
      });
    });
    registerApis(meta);
    var target = ref ? ref.plan.targetTps : null;
    var stLabel = { completed: ['good', 'Concluído'], stopped: ['warning', 'Interrompido'], running: ['info', 'Em execução'] }[S.status] || ['info', S.status];
    var title = String(S.title || 'Roteiro').replace(/^\[ENSAIO\]\s*/, '');
    var dur = S.finishedAt ? (new Date(S.finishedAt) - new Date(S.startedAt)) / 1000 : null;

    var head = document.createElement('header');
    head.className = 'sr-head';
    head.innerHTML = '<div class="sr-kicker">StressTestAPI - Relatório do roteiro</div>'
      + '<h1>' + (S.rehearsal ? badge('warning', 'ENSAIO - mock local, sem chamadas às APIs reais') + ' ' : '') + esc(title) + '</h1>'
      + '<dl class="sr-meta">'
      + '<div><dt>Roteiro</dt><dd>' + esc(S.id) + '</dd></div>'
      + '<div><dt>Status</dt><dd>' + badge(stLabel[0], stLabel[1]) + '</dd></div>'
      + '<div><dt>Início</dt><dd>' + fDate(S.startedAt) + '</dd></div>'
      + '<div><dt>Duração total</dt><dd>' + (dur != null ? fDur(dur) : '-') + '</dd></div>'
      + '<div><dt>Passos</dt><dd>' + done.length + ' executado(s) de ' + steps.length + '</dd></div>'
      + '<div><dt>Meta de referência</dt><dd>' + (target ? fInt(target) + ' TPS por API' : '-') + '</dd></div>'
      + '<div><dt>APIs</dt><dd>' + apis.map(function (a) { return swatch(apiColor(a)) + esc(meta[a].label); }).join('<br>') + '</dd></div>'
      + (ref ? '<div><dt>Endpoint</dt><dd>' + esc(ref.plan.baseUrl) + '</dd></div>' : '')
      + (S.stopReason ? '<div class="sr-wide"><dt>Parada</dt><dd>' + esc(S.stopReason) + '</dd></div>' : '')
      + '</dl>';
    if (opts.exported) head.appendChild(themeToggle());
    container.appendChild(head);
    if (!done.length) { html(container, '<p class="sr-muted">Nenhum passo deste roteiro tem resultado no histórico.</p>'); return; }

    var facts = {};
    apis.forEach(function (a) { facts[a] = scriptApiFacts(steps, a); });

    // ---- TPS maximo por API (objetivo do teste) ----
    var sK = section('TPS máximo atingido por API', 'Objetivo do roteiro. TPS máximo sustentado na escada (carga isolada e gradual) e capacidade confiável = menor resultado entre escada, combinada e spike.');
    html(sK, '<div class="sr-kpis">' + apis.map(function (a) {
      var f = facts[a];
      var x = f.step ? f.step.x : null;
      var capV = scriptReliable(f, a);
      var extra = capV ? '<div class="sr-kpi-s">Capacidade confiável (todas as modalidades): <b>' + (capV.lt ? 'abaixo de ' : '') + fInt(capV.v) + ' TPS</b></div>' : '';
      return kpiTile(a, meta[a].label, x || { maxSustainedTps: null }, f.step ? f.step.t : null, target, extra);
    }).join('') + '</div>');
    container.appendChild(sK);

    // ---- resumo executivo ----
    var s1 = section('Resumo executivo do roteiro', 'Uma linha por API reunindo o resultado de todas as modalidades executadas.');
    var okApis = [], badApis = [];
    var lines = apis.map(function (a) {
      var f = facts[a], parts = [], level = 'good';
      if (f.step) {
        parts.push('isolada sustenta ' + (f.step.sus != null ? fInt(f.step.sus) + ' TPS' : 'nenhum estágio') + (f.step.sus != null && target ? ' (' + Math.round((f.step.sus / target) * 100) + '% da meta de referência)' : ''));
        if (f.step.sus == null) level = 'warning';
      }
      f.fixed.forEach(function (c) { if (c.m) { parts.push((c.apisCount > 1 ? 'em conjunto' : 'constante') + ' a ' + fInt(c.tps) + ' TPS ' + (c.m.pass ? 'aprovada' : 'reprovada')); if (!c.m.pass) level = 'warning'; } });
      f.spike.forEach(function (sp) {
        var mp = stageRow(sp.peak, a), mr = stageRow(sp.rec, a), mb = stageRow(sp.base, a);
        if (!mp) return;
        var rec = mr && mb ? (mr.pass && mr.latency.p95 <= mb.latency.p95 * 1.2) : null;
        parts.push('spike a ' + fInt(sp.peak.tps) + ' TPS ' + (mp.pass ? 'aprovado' : 'reprovado') + (rec == null ? '' : rec ? ' e recuperou' : ' e não recuperou'));
        if (!mp.pass || rec === false) level = 'warning';
      });
      if (!parts.length && f.smoke) parts.push('só o smoke foi executado (p95 ' + fMs(f.smoke.p95) + ')');
      if (!f.step && !f.fixed.length && !f.spike.length) level = 'info';
      (level === 'good' ? okApis : level === 'warning' ? badApis : []).push(meta[a].label);
      return { a: a, level: level, text: meta[a].label + ': ' + parts.join('; ') + '.' };
    });
    var headline = 'TPS máximo sustentado: ' + apis.map(function (a) { var f = facts[a]; return meta[a].label + ' ' + (f.step && f.step.sus != null ? fInt(f.step.sus) + ' TPS' : '-'); }).join(', ') + '.'
      + (badApis.length ? ' ' + badApis.join(', ') + (badApis.length > 1 ? ' tiveram' : ' teve') + ' reprovação em alguma modalidade (ver comparação no final).' : okApis.length ? ' Todas passaram em todas as modalidades executadas.' : '');
    var worst = badApis.length ? 'warning' : okApis.length ? 'good' : 'info';
    html(s1, '<div class="sr-exec sr-exec-' + worst + '"><p class="sr-exec-h">' + esc(headline) + '</p><ul>'
      + lines.map(function (l) { return '<li>' + swatch(apiColor(l.a)) + '<span>' + esc(l.text) + '</span></li>'; }).join('') + '</ul></div>');
    container.appendChild(s1);

    // ---- passos ----
    var s2 = section('Passos do roteiro', 'Cada passo é um teste completo no histórico. Abra o detalhe para ver o relatório inteiro do passo.');
    var tb = '<div class="sr-scroll"><table class="sr-table"><thead><tr><th>#</th><th>Passo</th><th>Modalidade</th><th>Status</th><th class="n">Pico</th><th>Resultado por API (TPS máx. sustentado)</th></tr></thead><tbody>';
    steps.forEach(function (s) {
      var stl = STEP_STATUS[s.status] || ['info', s.status];
      var res = s.t ? s.t.plan.apis.map(function (a) {
        var x = s.t.analysis.perApi[a];
        return '<div>' + swatch(apiColor(a)) + esc(meta[a] ? meta[a].label : a) + ': <b>' + fInt(x.maxSustainedTps) + '</b> TPS, ' + fPct(x.totals.successPct) + ' sucesso</div>';
      }).join('') : '<span class="sr-muted">' + esc(s.note || 'Sem resultado') + '</span>';
      var peak = s.t ? Math.max.apply(null, s.t.plan.stages.map(function (x) { return x.tps; })) : null;
      tb += '<tr><td>' + s.idx + '</td><td><b>' + esc(s.name) + '</b>' + (s.note && s.t ? '<div class="sr-muted">' + esc(s.note) + '</div>' : '') + '</td><td>' + esc(MODE_LABEL[s.mode] || s.mode || '-') + '</td>'
        + '<td>' + badge(stl[0], stl[1]) + '</td><td class="n">' + (peak != null ? fInt(peak) + ' TPS' : '-') + '</td><td>' + res + '</td></tr>';
    });
    tb += '</tbody></table></div>';
    html(s2, tb);
    container.appendChild(s2);

    // ---- detalhe de cada passo (relatorio completo, renderizado ao abrir) ----
    var s3 = section('Detalhe de cada passo', 'Relatório completo de cada teste do roteiro.');
    html(s3, '<div class="sr-row-btns"><button type="button" class="sr-btn" data-open-all>Abrir todos</button><button type="button" class="sr-btn" data-close-all>Fechar todos</button></div>');
    done.forEach(function (s) {
      var d = document.createElement('details');
      d.className = 'sr-step';
      d.id = 'passo-' + s.idx;
      var stl = STEP_STATUS[s.status] || ['info', s.status];
      d.innerHTML = '<summary>' + badge(stl[0], stl[1]) + ' <b>Passo ' + s.idx + ' - ' + esc(s.name) + '</b> <span class="sr-muted">' + esc(MODE_LABEL[s.mode] || '') + ' | ' + esc(s.testId) + '</span></summary><div class="sr-step-body sr-page"></div>';
      d.addEventListener('toggle', function () {
        if (d.open && !d.dataset.rendered) { d.dataset.rendered = '1'; render(d.querySelector('.sr-step-body'), s.t, { embedded: true }); }
      });
      s3.appendChild(d);
    });
    s3.querySelector('[data-open-all]').addEventListener('click', function () { s3.querySelectorAll('details').forEach(function (d) { d.open = true; }); });
    s3.querySelector('[data-close-all]').addEventListener('click', function () { s3.querySelectorAll('details').forEach(function (d) { d.open = false; }); });
    container.appendChild(s3);

    // ---- comparacao entre modalidades ----
    var s4 = section('Comparação entre modalidades', 'Como cada API se comportou em cada tipo de carga: isolada e gradual (escada), junto com as outras (combinada), em salto sem rampa (spike), comparadas com a carga mínima (smoke). A capacidade confiável é o menor resultado entre as modalidades.');
    var ct = '<div class="sr-scroll"><table class="sr-table"><thead><tr><th>API</th><th class="n">Smoke p95</th><th>Escada (isolada)</th><th>Combinada</th><th>Spike</th><th>Capacidade confiável</th></tr></thead><tbody>';
    apis.forEach(function (a) {
      var f = facts[a];
      var esc1 = f.step ? (f.step.sus != null ? '<b>' + fInt(f.step.sus) + ' TPS</b>' + (f.step.susStage ? ' (p95 ' + fMs(stageRow(f.step.susStage, a).latency.p95) + ')' : '') : badge('critical', 'nenhum estágio')) + (f.step.failStage ? '<div class="sr-muted">reprovou em ' + fInt(f.step.failStage.tps) + ' TPS</div>' : '') : '-';
      var comb = f.fixed.length ? f.fixed.map(function (c) { return c.m ? fInt(c.tps) + ' TPS ' + badge(c.m.pass ? 'good' : 'critical', c.m.pass ? 'aprovada' : 'reprovada') + '<div class="sr-muted">p95 ' + fMs(c.m.latency.p95) + ', erro ' + fPct(c.m.errorPct) + '</div>' : ''; }).join('') : '-';
      var spk = f.spike.length ? f.spike.map(function (sp) {
        var mp = stageRow(sp.peak, a), mr = stageRow(sp.rec, a), mb = stageRow(sp.base, a);
        if (!mp) return '';
        var rec = mr && mb ? (mr.pass && mr.latency.p95 <= mb.latency.p95 * 1.2) : null;
        return fInt(sp.peak.tps) + ' TPS ' + badge(mp.pass ? 'good' : 'critical', mp.pass ? 'aprovado' : 'reprovado') + '<div class="sr-muted">p95 ' + fMs(mp.latency.p95) + (rec == null ? '' : rec ? ', recuperou' : ', não recuperou') + '</div>';
      }).join('') : '-';
      var cap = scriptReliable(f, a);
      var capTxt = cap ? (cap.lt ? 'abaixo de ' : '') + fInt(cap.v) + ' TPS' : '-';
      var capOk = cap && !cap.lt && cap.v >= target;
      var capLvl = capOk ? 'good' : 'info';
      ct += '<tr><td>' + swatch(apiColor(a)) + esc(meta[a].label) + '</td><td class="n">' + (f.smoke ? fMs(f.smoke.p95) : '-') + '</td><td>' + esc1 + '</td><td>' + comb + '</td><td>' + spk + '</td>'
        + '<td>' + (cap ? badge(capLvl, capTxt) + '<div class="sr-muted">meta de referência ' + fInt(target) + ' TPS</div>' : '-') + '</td></tr>';
    });
    ct += '</tbody></table></div>';
    html(s4, ct);

    apis.forEach(function (a) {
      var f = facts[a];
      var box = document.createElement('div');
      box.className = 'sr-api-block';
      box.innerHTML = '<h3>' + swatch(apiColor(a)) + esc(meta[a].label) + '</h3>';
      // tabela por modalidade
      var rows = [];
      var basep95 = f.smoke && f.smoke.p95;
      function row(mod, load, m, note) {
        if (!m) return;
        rows.push('<tr><td>' + esc(mod) + '</td><td class="n">' + esc(load) + '</td><td>' + badge(m.pass ? 'good' : 'critical', m.pass ? 'Aprovado' : 'Reprovado') + '</td>'
          + '<td class="n">' + fMs(m.latency.p50) + '</td><td class="n">' + fMs(m.latency.p95) + '</td><td class="n">' + fMs(m.latency.p99) + '</td>'
          + '<td class="n">' + fPct(m.errorPct) + '</td><td class="n">' + fNum(m.successTps, 1) + '</td>'
          + '<td class="n">' + (basep95 && m.latency.p95 ? fNum(m.latency.p95 / basep95, 1) + 'x' : '-') + '</td><td class="sr-muted">' + esc(note || '') + '</td></tr>');
      }
      if (f.smoke) row('Smoke', '1 TPS', f.smoke.m, 'referência sem carga');
      if (f.step) {
        if (f.step.susStage) row('Escada', fInt(f.step.susStage.tps) + ' TPS', stageRow(f.step.susStage, a), 'máximo sustentado');
        if (f.step.failStage) row('Escada', fInt(f.step.failStage.tps) + ' TPS', stageRow(f.step.failStage, a), 'primeiro estágio reprovado');
      }
      f.fixed.forEach(function (c) { row(c.apisCount > 1 ? 'Combinada' : 'Constante', fInt(c.tps) + ' TPS', c.m, fDur(c.t.plan.stages[0].durationSec) + (c.apisCount > 1 ? ', ' + c.apisCount + ' APIs juntas' : '')); });
      f.spike.forEach(function (sp) {
        row('Spike - base', fInt(sp.base.tps) + ' TPS', stageRow(sp.base, a), 'antes do salto');
        row('Spike - pico', fInt(sp.peak.tps) + ' TPS', stageRow(sp.peak, a), 'salto sem rampa');
        row('Spike - recuperação', fInt(sp.rec.tps) + ' TPS', stageRow(sp.rec, a), 'depois do pico');
      });
      var tbl2 = '<div class="sr-scroll"><table class="sr-table"><thead><tr><th>Modalidade</th><th class="n">Carga</th><th>Critérios</th><th class="n">p50</th><th class="n">p95</th><th class="n">p99</th><th class="n">Erro</th><th class="n">2xx/s</th><th class="n">p95 x smoke</th><th></th></tr></thead><tbody>' + rows.join('') + '</tbody></table></div>';
      html(box, tbl2);
      // grafico: p95 x carga, uma serie por modalidade
      var series = [];
      var ticks = {};
      if (f.step) {
        series.push({ name: 'Escada (isolada, gradual)', color: apiColor(a), points: f.step.t.stages.filter(function (st) { return stageRow(st, a); }).map(function (st) { ticks[st.tps] = 1; return { x: st.tps, y: stageRow(st, a).latency.p95 }; }) });
      }
      var cpts = [];
      f.fixed.forEach(function (c) { if (c.m) { ticks[c.tps] = 1; cpts.push({ x: c.tps, y: c.m.latency.p95 }); } });
      if (cpts.length) series.push({ name: 'Combinada / constante', color: 'var(--sr-q99)', pointsOnly: true, points: cpts });
      var spts = [];
      f.spike.forEach(function (sp) { [sp.base, sp.peak].forEach(function (st) { var m = stageRow(st, a); if (m) { ticks[st.tps] = 1; spts.push({ x: st.tps, y: m.latency.p95 }); } }); });
      if (spts.length) series.push({ name: 'Spike (base e pico)', color: 'var(--sr-q50)', pointsOnly: true, points: spts });
      var tks = Object.keys(ticks).map(Number);
      if (series.length && tks.length >= 2) {
        var sla = slaFor(ref.plan.criteria, a);
        var allY = [];
        series.forEach(function (s0) { s0.points.forEach(function (p0) { allY.push(p0.y); }); });
        var ymaxData = Math.max.apply(null, allY);
        if (sla && sla <= ymaxData * 3) series.unshift({ name: 'SLA p95', color: 'var(--sr-ref)', dashed: true, points: [{ x: tks[0], y: sla }] });
        box.appendChild(lineChart({ title: 'Latência p95 x carga por modalidade', subtitle: 'Mesma API em cada tipo de carga; pontos acima da linha da escada indicam custo extra da modalidade.', series: series, xTicks: tks, xFormat: function (v) { return fInt(Math.round(v)) + ' TPS'; }, yFormat: function (v) { return fInt(Math.round(v)) + ' ms'; } }));
      }
      html(box, '<h4 class="sr-mult-h">Ganhos e perdas entre modalidades</h4>' + findingsList(scriptInsights(f, a, meta[a].label, target)));
      s4.appendChild(box);
    });
    container.appendChild(s4);

    html(container, '<footer class="sr-foot">' + (S.rehearsal ? 'ENSAIO contra mock local. ' : '') + 'Gerado por StressTestAPI em ' + fDate(opts.exported ? new Date().toISOString() : (S.finishedAt || S.startedAt)) + '. Cada passo também está no histórico com relatório e CSV próprios.</footer>');
  }

  window.StressReport = { render: render, renderCompare: renderCompare, renderScript: renderScript, downloadSlowCsv: downloadSlowCsv, apiColor: apiColor, registerApis: registerApis, slaFor: slaFor, initTheme: initTheme, themeToggle: themeToggle, lineChart: lineChart, esc: esc, fInt: fInt, fNum: fNum, fMs: fMs, fPct: fPct, fDate: fDate, fDur: fDur, fClock: fClock, badge: badge, swatch: swatch, MODE_LABEL: MODE_LABEL, VERDICT: VERDICT, STATUS_LABEL: STATUS_LABEL };
})();
