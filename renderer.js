// Claude Desktop 用量状态栏：在输入框下方显示速度 / 用量与缓存 / 总耗时 / 上下文。
// 三个可点击指标分别展开「会话统计」「最近请求·本轮对话·整个会话」「本对话总耗时」浮层。
// 数据来自 Codex++ 本地请求日志（claude-desktop-local）与 Claude Code 会话记录（transcript）。
codexPlus.extension((ctx) => {
  const cfg = ctx.config || {};
  const refreshMs = 2500;
  const showModel = Boolean(cfg.showModel);

  const SVG_NS = 'http://www.w3.org/2000/svg';
  const RING_LEN = 37.7;

  function trimNum(s) {
    return s.replace(/\.0+$/, '').replace(/(\.\d*?)0+$/, '$1');
  }

  function fmtCompact(n) {
    n = Math.max(0, Number(n) || 0);
    if (n >= 1e9) return trimNum((n / 1e9).toFixed(n / 1e9 < 10 ? 1 : 0)) + 'B';
    if (n >= 1e6) return trimNum((n / 1e6).toFixed(n / 1e6 < 10 ? 1 : 0)) + 'M';
    if (n >= 1e3) return trimNum((n / 1e3).toFixed(n / 1e3 < 10 ? 1 : 0)) + 'K';
    return String(Math.round(n));
  }

  function fmtNumber(n) {
    const v = Number(n);
    if (!Number.isFinite(v) || v < 0) return '--';
    return Math.round(v).toLocaleString('en-US');
  }

  function fmtDuration(ms) {
    let s = Math.max(0, Math.round((Number(ms) || 0) / 1000));
    if (s < 60) return s + '秒';
    const m = Math.floor(s / 60);
    const sec = s % 60;
    if (m < 60) return m + '分' + (sec ? sec + '秒' : '');
    const h = Math.floor(m / 60);
    return h + '时' + (m % 60) + '分';
  }

  function fmtShortDuration(ms) {
    const v = Number(ms);
    if (!Number.isFinite(v) || v < 0) return '--';
    const s = Math.floor(v / 1000);
    if (s < 60) return s + 's';
    const m = Math.floor(s / 60);
    if (m < 60) return m + 'm ' + (s % 60) + 's';
    return Math.floor(m / 60) + 'h ' + (m % 60) + 'm';
  }

  function fmtWindow(n) {
    n = Number(n) || 0;
    if (n >= 1e6) return trimNum((n / 1e6).toFixed(n % 1e6 ? 1 : 0)) + 'M';
    if (n >= 1e3) return Math.round(n / 1e3) + 'K';
    return String(n);
  }

  function fmtPct(x) {
    let p = (Number(x) || 0) * 100;
    if (p < 0) p = 0;
    if (p < 100) p = Math.min(p, 99.9);
    return p.toFixed(1) + '%';
  }

  function shortModel(model) {
    const m = String(model || '').trim();
    if (!m) return '—';
    const i = m.lastIndexOf('/');
    return i >= 0 && i < m.length - 1 ? m.slice(i + 1) : m;
  }

  function makeSvg(shapes, size) {
    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('viewBox', '0 0 16 16');
    svg.setAttribute('width', String(size || 13));
    svg.setAttribute('height', String(size || 13));
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '1.4');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    svg.setAttribute('aria-hidden', 'true');
    const created = shapes.map((shape) => {
      const node = document.createElementNS(SVG_NS, shape.tag);
      Object.entries(shape.attrs).forEach(([k, v]) => node.setAttribute(k, v));
      svg.appendChild(node);
      return node;
    });
    return { svg, created };
  }

  const ICONS = {
    speed: () => makeSvg([
      { tag: 'path', attrs: { d: 'M2 12.5a6 6 0 0 1 12 0' } },
      { tag: 'path', attrs: { d: 'M8 12.5 10.8 8.6' } },
    ]).svg,
    cache: () => makeSvg([
      { tag: 'path', attrs: { d: 'M8 2.2c2.5 0 4.5.8 4.5 1.8S10.5 5.8 8 5.8 3.5 5 3.5 4 5.5 2.2 8 2.2Z' } },
      { tag: 'path', attrs: { d: 'M3.5 4v8c0 1 2 1.8 4.5 1.8s4.5-.8 4.5-1.8V4' } },
      { tag: 'path', attrs: { d: 'M3.5 8c0 1 2 1.8 4.5 1.8S12.5 9 12.5 8' } },
    ]).svg,
    duration: () => makeSvg([
      { tag: 'circle', attrs: { cx: '8', cy: '8', r: '6' } },
      { tag: 'path', attrs: { d: 'M8 4.5V8l2.3 1.5' } },
    ]).svg,
    context: () => makeSvg([
      { tag: 'circle', attrs: { cx: '8', cy: '8', r: '6', 'stroke-opacity': '.3' } },
      { tag: 'circle', attrs: { cx: '8', cy: '8', r: '6', 'stroke-dasharray': `0 ${RING_LEN}`, transform: 'rotate(-90 8 8)' } },
    ]),
    model: () => makeSvg([
      { tag: 'path', attrs: { d: 'M8 2.2 9.7 6.3 14 8l-4.3 1.7L8 13.8 6.3 9.7 2 8l4.3-1.7Z' } },
    ]).svg,
  };

  function setText(el, text) {
    if (el && el.textContent !== text) el.textContent = text;
  }

  // ---------------- 状态栏 ----------------
  const bar = document.createElement('div');
  bar.className = 'cpx-claude-usage';
  bar.setAttribute('role', 'toolbar');
  bar.setAttribute('aria-label', '用量状态栏');
  bar.style.display = 'none';

  function makeItem(key, iconNode, className) {
    const group = document.createElement('div');
    group.className = 'cpx-cu-group';
    group.dataset.usage = key;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'cpx-cu-item' + (className ? ' ' + className : '');
    btn.dataset.usage = key;
    btn.setAttribute('aria-expanded', 'false');
    btn.appendChild(iconNode);
    group.appendChild(btn);
    bar.appendChild(group);
    return { group, btn };
  }

  const speedIcon = ICONS.speed();
  const speedItem = makeItem('speed', speedIcon);
  speedItem.btn.setAttribute('aria-label', '会话统计');
  const speedVal = document.createElement('span');
  speedVal.className = 'cpx-cu-val';
  speedVal.textContent = '— tok/s';
  speedItem.btn.appendChild(speedVal);

  const cacheItem = makeItem('cache', ICONS.cache());
  cacheItem.btn.setAttribute('aria-label', '用量与缓存');
  const cacheAmount = document.createElement('span');
  cacheAmount.className = 'cpx-cu-val cpx-cu-amount';
  cacheAmount.textContent = '— tok';
  const cacheSep = document.createElement('span');
  cacheSep.className = 'cpx-cu-sep';
  cacheSep.textContent = '·';
  const cacheHit = document.createElement('span');
  cacheHit.className = 'cpx-cu-hit';
  cacheHit.textContent = '缓存命中 —';
  cacheItem.btn.append(cacheAmount, cacheSep, cacheHit);

  const durationItem = makeItem('duration', ICONS.duration());
  durationItem.btn.setAttribute('aria-label', '本对话总耗时');
  const durationLabel = document.createElement('span');
  durationLabel.className = 'cpx-cu-dlabel';
  durationLabel.textContent = '总耗时';
  const durationVal = document.createElement('span');
  durationVal.className = 'cpx-cu-val';
  durationVal.textContent = '—';
  durationItem.btn.append(durationLabel, durationVal);

  const contextIcon = ICONS.context();
  const contextItem = makeItem('context', contextIcon.svg);
  contextItem.btn.setAttribute('aria-label', '上下文占用');
  const contextVal = document.createElement('span');
  contextVal.className = 'cpx-cu-val';
  contextVal.textContent = '—';
  const contextWindowEl = document.createElement('span');
  contextWindowEl.className = 'cpx-cu-window';
  contextWindowEl.textContent = '· —';
  contextItem.btn.append(contextVal, contextWindowEl);

  const items = {
    speed: speedItem,
    cache: cacheItem,
    duration: durationItem,
    context: contextItem,
  };

  // ---------------- 输入框上方状态胶囊 ----------------
  const pillWrap = document.createElement('div');
  pillWrap.className = 'cpx-cu-status-wrap';
  pillWrap.style.display = 'none';
  const pillBtn = document.createElement('button');
  pillBtn.type = 'button';
  pillBtn.className = 'cpx-cu-pill';
  pillBtn.setAttribute('aria-label', '模型状态');
  pillBtn.setAttribute('aria-expanded', 'false');
  pillBtn.setAttribute('aria-controls', 'cpx-cu-pop-model');
  const pillDot = document.createElement('span');
  pillDot.className = 'cpx-cu-status-dot';
  const pillText = document.createElement('span');
  pillText.className = 'cpx-cu-pill-text';
  pillText.textContent = '空闲';
  pillBtn.append(pillDot, pillText);
  pillWrap.appendChild(pillBtn);
  pillBtn.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    openPopover('model');
  });

  // ---------------- 浮层 ----------------
  const pops = {};
  const popList = [];

  function makePopover(key, titleText, iconNode) {
    const pop = document.createElement('div');
    pop.className = 'cpx-cu-pop';
    pop.id = 'cpx-cu-pop-' + key;
    pop.dataset.usage = key;
    pop.hidden = true;
    pop.setAttribute('role', 'dialog');
    const title = document.createElement('div');
    title.className = 'cpx-cu-pop-title';
    const tlabel = document.createElement('span');
    tlabel.className = 'cpx-cu-pop-tlabel';
    const ticon = iconNode.cloneNode(true);
    const ttext = document.createElement('span');
    ttext.textContent = titleText;
    tlabel.append(ticon, ttext);
    const tvalue = document.createElement('span');
    tvalue.className = 'cpx-cu-pop-tval';
    tvalue.textContent = '—';
    title.append(tlabel, tvalue);
    const rule = document.createElement('div');
    rule.className = 'cpx-cu-pop-rule';
    pop.append(title, rule);
    document.body.appendChild(pop);
    popList.push(pop);
    const entry = { key, pop, titleLabel: ttext, titleValue: tvalue };
    pops[key] = entry;
    return entry;
  }

  function addRow(parent, label) {
    const row = document.createElement('div');
    row.className = 'cpx-cu-row';
    const l = document.createElement('span');
    l.className = 'cpx-cu-label';
    l.textContent = label;
    const v = document.createElement('strong');
    v.className = 'cpx-cu-val';
    v.textContent = '—';
    row.append(l, v);
    parent.appendChild(row);
    return v;
  }

  function addTabs(pop, options, onChange) {
    const wrap = document.createElement('div');
    wrap.className = 'cpx-cu-tabs';
    wrap.setAttribute('role', 'tablist');
    const buttons = options.map(([value, label]) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'cpx-cu-tab';
      btn.dataset.value = value;
      btn.setAttribute('role', 'tab');
      btn.textContent = label;
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        onChange(value);
      });
      wrap.appendChild(btn);
      return btn;
    });
    pop.appendChild(wrap);
    return {
      setActive(value) {
        for (const btn of buttons) {
          const on = btn.dataset.value === value;
          btn.classList.toggle('is-active', on);
          btn.setAttribute('aria-selected', on ? 'true' : 'false');
        }
      },
    };
  }

  // 选择状态（持久化到 localStorage）
  let speedScope = 'turn';
  let cacheScope = 'turn';
  try {
    const saved = JSON.parse(localStorage.getItem('cpx-cu-scopes') || '{}');
    if (saved.speed === 'live' || saved.speed === 'turn') speedScope = saved.speed;
    if (saved.cache === 'request' || saved.cache === 'turn' || saved.cache === 'session') cacheScope = saved.cache;
  } catch {}
  function saveScopes() {
    try {
      localStorage.setItem('cpx-cu-scopes', JSON.stringify({ speed: speedScope, cache: cacheScope }));
    } catch {}
  }

  const SPEED_LABELS = { live: '实时', turn: '本轮对话' };
  const CACHE_LABELS = { request: '最近请求', turn: '本轮对话', session: '整个会话' };

  // 1) 会话统计（速度）
  const speedPop = makePopover('speed', '会话统计', ICONS.speed());
  speedPop.tabs = addTabs(speedPop.pop, [['live', '实时'], ['turn', '本轮对话']], (value) => {
    speedScope = value;
    saveScopes();
    if (lastStats && lastStats.ok) fillSpeed(lastStats);
  });
  const speedLivePane = document.createElement('div');
  speedLivePane.className = 'cpx-cu-rows';
  speedLivePane.dataset.pane = 'live';
  speedLivePane.hidden = true;
  const speedTurnPane = document.createElement('div');
  speedTurnPane.className = 'cpx-cu-rows';
  speedTurnPane.dataset.pane = 'turn';
  speedPop.pop.append(speedLivePane, speedTurnPane);
  speedPop.rows = {
    live: {
      duration: addRow(speedLivePane, '请求耗时'),
      firstToken: addRow(speedLivePane, '首字延迟'),
      modelSpeed: addRow(speedLivePane, '模型调用速度'),
      output: addRow(speedLivePane, '本次输出'),
    },
    turn: {
      duration: addRow(speedTurnPane, '本轮耗时'),
      firstToken: addRow(speedTurnPane, '平均首字延迟'),
      modelSpeed: addRow(speedTurnPane, '模型调用速度'),
      throughput: addRow(speedTurnPane, '本轮输出吞吐'),
    },
  };

  // 2) 用量与缓存
  const cachePop = makePopover('cache', CACHE_LABELS[cacheScope], ICONS.cache());
  cachePop.tabs = addTabs(
    cachePop.pop,
    [['request', '最近请求'], ['turn', '本轮对话'], ['session', '整个会话']],
    (value) => {
      cacheScope = value;
      saveScopes();
      if (lastStats && lastStats.ok) {
        fillCache(lastStats);
        applyCacheBar(lastStats);
      }
    },
  );
  const cacheRows = document.createElement('div');
  cacheRows.className = 'cpx-cu-rows';
  cachePop.pop.appendChild(cacheRows);
  cachePop.rows = {
    hit: addRow(cacheRows, '缓存命中'),
    input: addRow(cacheRows, '未缓存输入'),
    cached: addRow(cacheRows, '缓存读取'),
    output: addRow(cacheRows, '输出'),
  };

  // 3) 本对话总耗时
  const durationPop = makePopover('duration', '本对话总耗时', ICONS.duration());
  const durationRows = document.createElement('div');
  durationRows.className = 'cpx-cu-rows';
  durationPop.pop.appendChild(durationRows);
  durationPop.rows = { rounds: addRow(durationRows, '已计时轮次') };

  // 4) 上下文占用
  const contextPop = makePopover('context', '上下文占用', ICONS.context().svg);
  const contextRows = document.createElement('div');
  contextRows.className = 'cpx-cu-rows';
  contextPop.pop.appendChild(contextRows);
  contextPop.rows = {
    used: addRow(contextRows, '已用'),
    window: addRow(contextRows, '窗口'),
    left: addRow(contextRows, '剩余'),
  };

  // 5) 模型状态
  const modelPop = makePopover('model', '模型状态', ICONS.model());
  const modelPopDot = document.createElement('span');
  modelPopDot.className = 'cpx-cu-status-dot';
  const modelPopLabel = modelPop.pop.querySelector('.cpx-cu-pop-tlabel');
  if (modelPopLabel) modelPopLabel.insertBefore(modelPopDot, modelPopLabel.firstChild);
  modelPop.dot = modelPopDot;
  const modelRows = document.createElement('div');
  modelRows.className = 'cpx-cu-rows';
  modelPop.pop.appendChild(modelRows);
  modelPop.rows = {
    provider: addRow(modelRows, '供应商名称'),
    model: addRow(modelRows, '模型名称'),
    endpoint: addRow(modelRows, '接入端点'),
    multiplier: addRow(modelRows, '分组倍率'),
    balance: addRow(modelRows, '当前余额'),
  };

  function isDark() {
    try {
      const html = document.documentElement;
      const cs = getComputedStyle(html);
      const scheme = String(cs.colorScheme || '').toLowerCase();
      if (scheme.includes('dark') && !scheme.includes('light')) return true;
      if (html.classList.contains('dark') || (document.body && document.body.classList.contains('dark'))) return true;
      const bg = getComputedStyle(document.body || html).backgroundColor;
      const m = /rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?\)/.exec(bg || '');
      if (m && (m[4] === undefined || parseFloat(m[4]) > 0.1)) {
        return (Number(m[1]) + Number(m[2]) + Number(m[3])) / 3 < 110;
      }
    } catch {}
    try {
      return window.matchMedia('(prefers-color-scheme: dark)').matches;
    } catch {
      return false;
    }
  }

  let lastStats = null;
  let openKey = null;
  let lastGenerating = false;
  let genStartedAt = 0;

  // 生成中检测：Claude 输入区出现“停止”按钮或“排队稍后发送”占位提示。
  function detectGenerating() {
    try {
      const prompt = findPrompt();
      if (prompt) {
        const txt = prompt.textContent || '';
        if (/排队稍后发送|Queue.*send/i.test(txt)) return true;
        const scope = prompt.parentElement || prompt;
        for (const b of scope.querySelectorAll('button')) {
          if (bar.contains(b)) continue;
          const label = [b.getAttribute('aria-label'), b.getAttribute('title'), b.getAttribute('data-testid')].filter(Boolean).join(' ');
          if (label && /(停止|stop|cancel|中断)/i.test(label)) return true;
        }
      }
      const input = document.querySelector('[data-testid="code-prompt-input"]');
      if (input) {
        const ph = [input.getAttribute('placeholder'), input.getAttribute('aria-placeholder'), input.getAttribute('data-placeholder')].filter(Boolean).join(' ');
        if (/排队|queue/i.test(ph)) return true;
      }
    } catch {}
    return false;
  }

  function scopedCache(s) {
    if (cacheScope === 'request') return s.live || {};
    if (cacheScope === 'session') return s.session || {};
    return s.turn || {};
  }

  function fillSpeed(s) {
    const live = s.live || {};
    const turn = s.turn || {};
    const liveSpeed = Number(live.modelSpeed) || 0;
    const turnThroughput = Number(turn.throughput) || 0;
    const turnModelSpeed = Number(turn.modelSpeed) || 0;
    const label = speedScope === 'live'
      ? (liveSpeed > 0 ? '实时速度 ' + Math.round(liveSpeed) + ' tok/s' : '实时速度 --')
      : (turnThroughput > 0
        ? '输出吞吐 ' + Math.round(turnThroughput) + ' tok/s'
        : (turnModelSpeed > 0 ? '模型调用速度 ' + Math.round(turnModelSpeed) + ' tok/s' : '输出吞吐 --'));
    setText(speedPop.titleValue, label);
    speedPop.tabs.setActive(speedScope);
    speedLivePane.hidden = speedScope !== 'live';
    speedTurnPane.hidden = speedScope !== 'turn';

    const lr = speedPop.rows.live;
    setText(lr.duration, live.durationMs > 0 ? (live.durationMs / 1000).toFixed(1) + 's' : '--');
    setText(lr.firstToken, live.firstTokenMs > 0 ? (live.firstTokenMs / 1000).toFixed(1) + 's' : '--');
    setText(lr.modelSpeed, liveSpeed > 0 ? Math.round(liveSpeed) + ' tok/s' : '--');
    setText(lr.output, Number(s.requestCount) > 0 && live.outputTokens != null ? fmtNumber(live.outputTokens) + ' tok' : '--');

    const tr = speedPop.rows.turn;
    setText(tr.duration, turn.durationMs >= 0 && turn.requestCount > 0 ? fmtShortDuration(turn.durationMs) : '--');
    setText(tr.firstToken, turn.avgFirstTokenMs > 0 ? (turn.avgFirstTokenMs / 1000).toFixed(1) + 's' : '--');
    setText(tr.modelSpeed, turnModelSpeed > 0 ? Math.round(turnModelSpeed) + ' tok/s' : '--');
    setText(tr.throughput, turnThroughput > 0 ? Math.round(turnThroughput) + ' tok/s' : '--');
  }

  function fillCache(s) {
    const scoped = scopedCache(s);
    const has = Number(s.requestCount) > 0;
    setText(cachePop.titleLabel, CACHE_LABELS[cacheScope]);
    setText(cachePop.titleValue, has ? fmtNumber(scoped.totalTokens || 0) + ' tok' : '-- tok');
    cachePop.tabs.setActive(cacheScope);
    const r = cachePop.rows;
    setText(r.hit, has ? fmtPct(scoped.cacheHit || 0) : '--');
    setText(r.input, has ? fmtNumber(scoped.uncachedInput || 0) + ' tok' : '--');
    setText(r.cached, has ? fmtNumber(scoped.cachedTokens || 0) + ' tok' : '--');
    setText(r.output, has ? fmtNumber(scoped.outputTokens || 0) + ' tok' : '--');
  }

  function fillDuration(s) {
    const session = s.session || s;
    const rounds = Number(session.rounds) || 0;
    const has = Number(session.durationMs) > 0 || rounds > 0;
    setText(durationPop.titleValue, has ? fmtDuration(session.durationMs) : '--');
    setText(durationPop.rows.rounds, rounds > 0 ? String(rounds) : '--');
  }

  function fillContext(s) {
    const win = Number(s.contextWindow) || 0;
    const used = Number(s.contextUsed) || 0;
    if (win <= 0) {
      setText(contextPop.titleValue, '--');
      setText(contextPop.rows.used, used > 0 ? fmtNumber(used) + ' tok' : '--');
      setText(contextPop.rows.window, '--');
      setText(contextPop.rows.left, '--');
      return;
    }
    const pct = Math.max(0, Math.min(999, Math.round((Number(s.contextPct) || 0) * 100)));
    setText(contextPop.titleValue, pct + '%');
    setText(contextPop.rows.used, fmtNumber(used) + ' tok');
    setText(contextPop.rows.window, fmtWindow(win) + ' tok');
    setText(contextPop.rows.left, fmtNumber(Math.max(0, win - used)) + ' tok');
  }

  function fillModel(s, generating) {
    const active = Boolean(generating);
    setText(modelPop.titleValue, active ? '生成中' : '空闲');
    modelPop.dot.classList.toggle('is-active', active);
    const r = modelPop.rows;
    setText(r.provider, s.provider || '--');
    setText(r.model, shortModel(s.model));
    setText(r.endpoint, s.endpoint || '--');
    setText(r.multiplier, '--');
    setText(r.balance, '--');
  }

  function fillPopover(key, s, generating) {
    if (key === 'speed') fillSpeed(s);
    else if (key === 'cache') fillCache(s);
    else if (key === 'duration') fillDuration(s);
    else if (key === 'context') fillContext(s);
    else if (key === 'model') fillModel(s, generating);
  }

  function fillOpenPopover(s, generating) {
    if (openKey) fillPopover(openKey, s, generating);
  }

  function positionPopover(key) {
    const entry = pops[key];
    if (!entry || entry.pop.hidden) return;
    const btn = key === 'model' ? pillBtn : items[key].btn;
    const r = btn.getBoundingClientRect();
    const pw = entry.pop.offsetWidth || 302;
    const ph = entry.pop.offsetHeight || 160;
    let left = r.left + r.width / 2 - pw / 2;
    left = Math.max(8, Math.min(window.innerWidth - pw - 8, left));
    let bottom = window.innerHeight - r.top + 8;
    if (bottom + ph > window.innerHeight - 8) bottom = Math.max(8, window.innerHeight - ph - 8);
    const ls = Math.round(left) + 'px';
    const bs = Math.round(bottom) + 'px';
    if (entry.pop.style.left !== ls) entry.pop.style.left = ls;
    if (entry.pop.style.bottom !== bs) entry.pop.style.bottom = bs;
  }

  function closePopovers() {
    if (!openKey) return;
    const entry = pops[openKey];
    if (entry) entry.pop.hidden = true;
    if (items[openKey]) items[openKey].btn.setAttribute('aria-expanded', 'false');
    if (openKey === 'model') pillBtn.setAttribute('aria-expanded', 'false');
    openKey = null;
  }

  function openPopover(key) {
    if (!lastStats || !lastStats.ok) return;
    if (openKey === key) {
      closePopovers();
      return;
    }
    closePopovers();
    const entry = pops[key];
    if (!entry) return;
    entry.pop.dataset.theme = isDark() ? 'dark' : 'light';
    fillPopover(key, lastStats, lastGenerating);
    entry.pop.hidden = false;
    openKey = key;
    if (items[key]) items[key].btn.setAttribute('aria-expanded', 'true');
    if (key === 'model') pillBtn.setAttribute('aria-expanded', 'true');
    positionPopover(key);
  }

  for (const key of ['speed', 'cache', 'duration', 'context']) {
    items[key].btn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      openPopover(key);
    });
  }
  for (const pop of popList) {
    pop.addEventListener('click', (e) => e.stopPropagation());
  }
  document.addEventListener('pointerdown', (e) => {
    if (!openKey) return;
    const t = e.target;
    if (bar.contains(t) || pillWrap.contains(t)) return;
    if (pops[openKey] && pops[openKey].pop.contains(t)) return;
    closePopovers();
  }, true);
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && openKey) closePopovers();
  });
  window.addEventListener('resize', () => {
    if (openKey) positionPopover(openKey);
  });
  document.addEventListener('scroll', () => {
    if (openKey) positionPopover(openKey);
  }, true);

  // ---------------- 挂载到输入框下方 ----------------
  function findPrompt() {
    const editor =
      document.querySelector('[data-testid="code-prompt-input"]') ||
      document.querySelector('[data-testid="chat-input"]');
    if (!editor) return null;
    return (
      editor.closest('.epitaxy-prompt') ||
      editor.closest('form') ||
      editor.closest('fieldset') ||
      editor.closest('[class*="rounded-composer"]') ||
      null
    );
  }

  let disposed = false;
  function ensureMounted() {
    if (disposed) return false;
    const prompt = findPrompt();
    if (!prompt || !prompt.parentElement) {
      if (bar.parentElement) bar.remove();
      if (pillWrap.parentElement) pillWrap.remove();
      return false;
    }
    const parent = prompt.parentElement;
    if (!(pillWrap.parentElement === parent && pillWrap.nextSibling === prompt)) {
      parent.insertBefore(pillWrap, prompt);
    }
    if (!(bar.parentElement === parent && prompt.nextSibling === bar)) {
      parent.insertBefore(bar, prompt.nextSibling);
    }
    return true;
  }

  function pillLabel(s, generating) {
    if (!generating) return '空闲';
    const model = shortModel(s && s.model);
    const base = showModel && model && model !== '—' ? '正在生成 ' + model : '正在生成';
    const elapsed = genStartedAt ? Math.floor((Date.now() - genStartedAt) / 1000) : 0;
    return elapsed > 0 ? base + ' · ' + elapsed + 's' : base;
  }

  function applyBar(s, generating) {
    const session = s.session || s;
    const hasData = Number(s.requestCount) > 0 || Number(session.totalTokens) > 0;
    setText(speedVal, hasData ? Math.round(Number(s.tokPerSec) || 0) + ' tok/s' : '— tok/s');
    applyCacheBar(s);
    setText(durationVal, Number(session.durationMs) > 0 || Number(session.rounds) > 0 ? fmtDuration(session.durationMs) : '—');
    const win = Number(s.contextWindow) || 0;
    const used = Number(s.contextUsed) || 0;
    const pct = win > 0 ? Math.max(0, Math.min(999, Math.round((Number(s.contextPct) || 0) * 100))) : 0;
    setText(contextVal, win > 0 ? (used > 0 || hasData ? pct + '%' : '0%') : '—');
    setText(contextWindowEl, win > 0 ? '· ' + fmtWindow(win) : '');
    const ring = contextIcon.created[1];
    const dash = ((Math.min(100, pct) / 100) * RING_LEN).toFixed(2) + ' ' + RING_LEN;
    if (ring.getAttribute('stroke-dasharray') !== dash) ring.setAttribute('stroke-dasharray', dash);
    setText(pillText, pillLabel(s, generating));
    pillDot.classList.toggle('is-active', Boolean(generating));
  }

  function applyCacheBar(s) {
    const scoped = scopedCache(s);
    const has = Number(s.requestCount) > 0;
    setText(cacheAmount, has ? fmtCompact(scoped.totalTokens || 0) + ' tok' : '— tok');
    setText(cacheHit, has ? '缓存命中 ' + fmtPct(scoped.cacheHit || 0) : '缓存命中 —');
  }

  let barShown = false;
  function showBar() {
    if (!barShown) {
      bar.style.display = '';
      pillWrap.style.display = '';
      barShown = true;
    }
  }
  function hideBar() {
    if (barShown) {
      bar.style.display = 'none';
      pillWrap.style.display = 'none';
      barShown = false;
    }
    closePopovers();
    lastStats = null;
  }

  let busy = false;
  let failCount = 0;
  async function update() {
    if (disposed || busy) return;
    busy = true;
    try {
      if (!ensureMounted()) {
        failCount = 0;
        hideBar();
        return;
      }
      const sessionId = typeof ctx.currentSessionId === 'function' ? ctx.currentSessionId() : undefined;
      const s = await ctx.backend.call('usage', { sessionId });
      if (disposed) return;
      if (!s || !s.ok) {
        failCount++;
        if (failCount >= 2) hideBar();
        return;
      }
      failCount = 0;
      lastStats = s;
      const domGenerating = detectGenerating();
      const generating = domGenerating || Boolean(s.active);
      if (generating && !lastGenerating) genStartedAt = Date.now();
      if (!generating) genStartedAt = 0;
      lastGenerating = generating;
      applyBar(s, generating);
      showBar();
      if (openKey) {
        fillOpenPopover(s, generating);
        positionPopover(openKey);
      }
    } catch (error) {
      if (!disposed) {
        failCount++;
        if (failCount >= 2) hideBar();
      }
    } finally {
      busy = false;
    }
  }

  // 页面是 SPA，切会话/重绘会换掉输入框节点：持续盯着并重新挂载。
  let scanTimer = null;
  const scheduleScan = () => {
    if (scanTimer || disposed) return;
    scanTimer = setTimeout(() => {
      scanTimer = null;
      if (ensureMounted()) update();
    }, 250);
  };

  function isOurs(node) {
    if (!node) return false;
    if (node === bar || bar.contains(node)) return true;
    if (node === pillWrap || pillWrap.contains(node)) return true;
    for (const pop of popList) {
      if (node === pop || pop.contains(node)) return true;
    }
    return false;
  }
  function mutationIsOurs(r) {
    if (isOurs(r.target)) return true;
    const nodes = [...r.addedNodes, ...r.removedNodes];
    if (!nodes.length) return false;
    return nodes.every((n) => n === bar || n === pillWrap || popList.includes(n));
  }

  let observer = null;
  if (typeof MutationObserver === 'function' && document.documentElement) {
    observer = new MutationObserver((records) => {
      for (const r of records) {
        if (mutationIsOurs(r)) continue;
        scheduleScan();
        return;
      }
    });
    observer.observe(document.documentElement, { childList: true, subtree: true });
  }

  update();
  const timer = setInterval(update, refreshMs);
  const scanInterval = setInterval(scheduleScan, 2000);
  const genTimer = setInterval(() => {
    if (!lastGenerating || !lastStats || !lastStats.ok) return;
    setText(pillText, pillLabel(lastStats, true));
    if (openKey === 'model') fillModel(lastStats, true);
  }, 1000);

  const cleanup = () => {
    disposed = true;
    clearInterval(timer);
    clearInterval(scanInterval);
    clearInterval(genTimer);
    if (scanTimer) clearTimeout(scanTimer);
    if (observer) observer.disconnect();
    bar.remove();
    pillWrap.remove();
    for (const pop of popList) pop.remove();
  };
  if (typeof ctx.effect === 'function') ctx.effect(() => cleanup);
  else if (typeof ctx.onCleanup === 'function') ctx.onCleanup(cleanup);
  else if (typeof codexPlus.onCleanup === 'function') codexPlus.onCleanup(cleanup);
});
