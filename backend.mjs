import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const STATE_DIR = process.env.CODEX_PLUS_STATE_DIR || path.join(os.homedir(), '.codex-session-delete');
const LOG_PATH = path.join(STATE_DIR, 'request-log.jsonl');
const MAX_READ_BYTES = 6 * 1024 * 1024;
const TURN_GAP_MS = 15000;
const CLAUDE_PROJECTS = path.join(os.homedir(), '.claude', 'projects');
const CLAUDE_SESSIONS = path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'Claude', 'claude-code-sessions');

function num(v) {
  return typeof v === 'number' && Number.isFinite(v) ? v : 0;
}

// 兼容两种 usage 口径：OpenAI 风格（input 含缓存）与 Anthropic 风格（input 仅未缓存部分）
function promptOf(usage) {
  const input = num(usage && usage.inputTokens);
  const cached = num(usage && usage.cachedTokens);
  if (cached > input) return { total: input + cached, hit: cached };
  return { total: input, hit: Math.min(cached, input) };
}

function readEntries() {
  let stat;
  try {
    stat = fs.statSync(LOG_PATH);
  } catch {
    return [];
  }
  if (!stat.isFile() || stat.size <= 0) return [];
  const start = Math.max(0, stat.size - MAX_READ_BYTES);
  const len = stat.size - start;
  const buf = Buffer.alloc(len);
  const fd = fs.openSync(LOG_PATH, 'r');
  try {
    fs.readSync(fd, buf, 0, len, start);
  } finally {
    fs.closeSync(fd);
  }
  let text = buf.toString('utf8');
  if (start > 0) {
    const nl = text.indexOf('\n');
    text = nl >= 0 ? text.slice(nl + 1) : '';
  }
  const out = [];
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    try {
      const e = JSON.parse(line);
      if (e && typeof e === 'object') out.push(e);
    } catch {}
  }
  return out;
}

function isClaudeDesktopEntry(e) {
  const agent = String(e.agent || '');
  const p = String(e.path || '');
  return agent.startsWith('claude-desktop') || p.includes('claude-desktop');
}

// 页面会话 id（URL 里的 local_<uuid>）→ Claude Code 会话文件里的 cliSessionId，即请求日志里的 threadId；顺带取当前模型。
function resolveSessionInfo(sessionId) {
  const sid = String(sessionId || '').replace(/^local_/i, '').trim();
  if (!sid) return null;
  const target = `local_${sid}.json`;
  let info = null;
  const walk = (dir, depth) => {
    if (info || depth > 4) return;
    let ents;
    try {
      ents = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of ents) {
      if (info) return;
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p, depth + 1);
      else if (e.isFile() && e.name === target) {
        try {
          const j = JSON.parse(fs.readFileSync(p, 'utf8'));
          if (j && typeof j.cliSessionId === 'string' && j.cliSessionId) {
            info = { cliId: j.cliSessionId, model: typeof j.model === 'string' ? j.model : '' };
          }
        } catch {}
      }
    }
  };
  walk(CLAUDE_SESSIONS, 0);
  return info || { cliId: sid, model: '' };
}

function findTranscriptPath(cliId) {
  if (!cliId) return null;
  let roots;
  try {
    roots = fs.readdirSync(CLAUDE_PROJECTS, { withFileTypes: true });
  } catch {
    return null;
  }
  for (const d of roots) {
    if (!d.isDirectory()) continue;
    const p = path.join(CLAUDE_PROJECTS, d.name, `${cliId}.jsonl`);
    try {
      if (fs.statSync(p).isFile()) return p;
    } catch {}
  }
  return null;
}

// ---------------- Claude Code 会话记录（transcript）解析 ----------------

function contentText(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .filter((b) => b && b.type === 'text')
    .map((b) => b.text || '')
    .join('');
}

function isRealUserPrompt(j) {
  if (!j || j.type !== 'user') return false;
  if (j.isMeta === true) return false;
  const c = j.message && j.message.content;
  if (Array.isArray(c) && c.some((b) => b && b.type === 'tool_result')) return false;
  const txt = contentText(c).trim();
  if (!txt) return false;
  if (/^(<local-command|<command-name>|<command-message>|<local-command-stdout>|<task-notification>|<system-reminder>|<user-prompt-submit-hook>|This session is being continued|\[Request interrupted)/i.test(txt)) return false;
  return true;
}

const GATEWAY_PATH = path.join(STATE_DIR, 'gateway.json');
let gatewayCache = { mtimeMs: 0, data: null };
function readGateway() {
  try {
    const st = fs.statSync(GATEWAY_PATH);
    if (gatewayCache.data && gatewayCache.mtimeMs === st.mtimeMs) return gatewayCache.data;
    const j = JSON.parse(fs.readFileSync(GATEWAY_PATH, 'utf8').replace(/^\uFEFF/, ''));
    gatewayCache = { mtimeMs: st.mtimeMs, data: j };
    return j;
  } catch {
    return null;
  }
}

function providerInfo(relayId, modelPrefix) {
  const g = readGateway();
  const providers = g && Array.isArray(g.providers) ? g.providers : [];
  let p = null;
  if (relayId) {
    p = providers.find((x) => x.enabled !== false && x.relay && (x.relay.id === relayId || x.id === relayId || x.relay.name === relayId));
  }
  if (!p && modelPrefix) {
    const lp = String(modelPrefix).toLowerCase();
    p = providers.find((x) => {
      if (x.enabled === false || !x.relay) return false;
      return String(x.relay.id || '').toLowerCase() === lp || String(x.relay.name || '').toLowerCase() === lp;
    });
  }
  if (!p) return { provider: relayId || modelPrefix || '', endpoint: '' };
  const r = p.relay || {};
  const rawUrl = String(r.upstreamBaseUrl || r.baseUrl || '');
  let endpoint = '';
  try {
    if (rawUrl) endpoint = new URL(rawUrl).host;
  } catch {}
  return { provider: r.name || r.id || relayId || modelPrefix || '', endpoint };
}

// 按模型自动识别上下文窗口：先看网关 providers[].modelWindows，找不到再全局搜同模型名。
function modelWindow(relayId, modelPrefix, modelShort) {
  const g = readGateway();
  const providers = g && Array.isArray(g.providers) ? g.providers : [];
  const pick = (p) => {
    const w = p && p.modelWindows && typeof p.modelWindows === 'object' ? p.modelWindows : null;
    if (!w) return 0;
    const keys = [modelShort, modelPrefix, String(modelShort || '').toLowerCase(), String(modelPrefix || '').toLowerCase()];
    for (const key of keys) {
      if (key && num(w[key]) > 0) return num(w[key]);
    }
    const low = String(modelShort || '').toLowerCase();
    if (!low) return 0;
    for (const k of Object.keys(w)) {
      if (String(k).toLowerCase() === low && num(w[k]) > 0) return num(w[k]);
    }
    return 0;
  };
  const findByRelay = (id) => {
    if (!id) return null;
    const low = String(id).toLowerCase();
    return providers.find((x) => x.enabled !== false && x.relay && (x.relay.id === id || x.id === id || x.relay.name === id || String(x.relay.id || '').toLowerCase() === low || String(x.relay.name || '').toLowerCase() === low));
  };
  const byRelay = findByRelay(relayId);
  if (byRelay) {
    const w = pick(byRelay);
    if (w) return w;
  }
  const byPrefix = findByRelay(modelPrefix);
  if (byPrefix) {
    const w = pick(byPrefix);
    if (w) return w;
  }
  for (const p of providers) {
    if (p.enabled === false) continue;
    const w = pick(p);
    if (w) return w;
  }
  return 0;
}

const transcriptCache = new Map();

function parseTranscript(file) {
  let stat;
  try {
    stat = fs.statSync(file);
  } catch {
    return null;
  }
  const hit = transcriptCache.get(file);
  if (hit && hit.mtimeMs === stat.mtimeMs && hit.size === stat.size) return hit.data;

  let raw;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch {
    return null;
  }
  const seen = new Set();
  const requests = [];
  const prompts = [];
  const pendingStarts = [];
  let lastModel = '';
  for (const line of raw.split('\n')) {
    if (!line) continue;
    let j;
    try {
      j = JSON.parse(line);
    } catch {
      continue;
    }
    const ts = j.timestamp ? Date.parse(j.timestamp) : 0;
    if (j.type === 'api-request') {
      if (ts) pendingStarts.push(ts);
      continue;
    }
    if (j.type === 'user') {
      if (ts && isRealUserPrompt(j)) prompts.push(ts);
      continue;
    }
    if (j.type === 'assistant' && j.message && j.message.usage) {
      const id = j.message.id || j.uuid;
      if (seen.has(id)) continue;
      seen.add(id);
      const u = j.message.usage;
      const input = num(u.input_tokens) + num(u.cache_read_input_tokens) + num(u.cache_creation_input_tokens);
      const cached = num(u.cache_read_input_tokens);
      const out = num(u.output_tokens);
      if (!(input > 0 || out > 0)) continue;
      let start = null;
      while (pendingStarts.length && pendingStarts[0] <= ts) start = pendingStarts.shift();
      const dur = start && ts > start ? ts - start : 0;
      if (j.message.model) lastModel = j.message.model;
      const model = j.message.model || lastModel;
      if (model === '<synthetic>') continue;
      requests.push({
        start: start || ts,
        end: ts,
        dur,
        first: 0,
        total: input,
        cached,
        uncached: Math.max(0, input - cached),
        out,
        model,
        ratio: input > 0 ? cached / input : 0,
      });
    }
  }
  prompts.sort((a, b) => a - b);
  requests.sort((a, b) => a.start - b.start);
  const data = { requests, prompts };
  transcriptCache.set(file, { mtimeMs: stat.mtimeMs, size: stat.size, data });
  if (transcriptCache.size > 24) {
    const firstKey = transcriptCache.keys().next().value;
    transcriptCache.delete(firstKey);
  }
  return data;
}

// 把请求按“真实用户消息时间”归入各轮；没有用户消息时间时按相邻请求间隔切分。
function splitTurns(reqs, prompts) {
  if (!reqs.length) return [];
  const buckets = new Map();
  const usePrompts = Array.isArray(prompts) && prompts.length > 0;
  if (usePrompts) {
    for (const r of reqs) {
      let idx = -1;
      for (let i = 0; i < prompts.length; i++) {
        if (prompts[i] <= r.start + 5000) idx = i;
        else break;
      }
      if (idx < 0) idx = 0;
      if (!buckets.has(idx)) buckets.set(idx, []);
      buckets.get(idx).push(r);
    }
  } else {
    let cur = [];
    let prevEnd = null;
    let index = 0;
    for (const r of reqs) {
      if (prevEnd !== null && r.start - prevEnd > TURN_GAP_MS) {
        if (cur.length) buckets.set(index++, cur);
        cur = [];
      }
      cur.push(r);
      prevEnd = r.end;
    }
    if (cur.length) buckets.set(index++, cur);
  }
  return [...buckets.values()].sort((a, b) => a[0].start - b[0].start);
}

function summarizeTurn(reqs) {
  let modelMs = 0;
  let out = 0;
  let prompt = 0;
  let cached = 0;
  let firstSum = 0;
  let firstCount = 0;
  for (const r of reqs) {
    modelMs += r.dur;
    out += r.out;
    prompt += r.total;
    cached += r.cached;
    if (r.first > 0) {
      firstSum += r.first;
      firstCount++;
    }
  }
  const wallMs = Math.max(0, reqs[reqs.length - 1].end - reqs[0].start);
  return {
    requestCount: reqs.length,
    durationMs: wallMs,
    modelMs,
    outputTokens: out,
    promptTokens: prompt,
    cachedTokens: cached,
    uncachedInput: Math.max(0, prompt - cached),
    totalTokens: prompt + out,
    cacheHit: prompt > 0 ? cached / prompt : 0,
    avgFirstTokenMs: firstCount > 0 ? firstSum / firstCount : 0,
    modelSpeed: modelMs > 0 ? out / (modelMs / 1000) : 0,
    throughput: wallMs > 0 ? out / (wallMs / 1000) : 0,
  };
}

function summarizeRequest(r) {
  return {
    durationMs: r.dur,
    firstTokenMs: r.first > 0 ? r.first : null,
    modelSpeed: r.dur > 0 ? r.out / (r.dur / 1000) : 0,
    outputTokens: r.out,
    promptTokens: r.total,
    cachedTokens: r.cached,
    uncachedInput: Math.max(0, r.total - r.cached),
    totalTokens: r.total + r.out,
    cacheHit: r.total > 0 ? r.cached / r.total : 0,
    model: r.model || '',
    at: r.end,
  };
}

function buildStats(reqs, prompts, fallbackWindow, source) {
  if (!reqs.length) return null;
  const turns = splitTurns(reqs, prompts);
  const turnSummaries = turns.map(summarizeTurn);
  let promptTokens = 0;
  let cachedTokens = 0;
  let outputTokens = 0;
  for (const r of reqs) {
    promptTokens += r.total;
    cachedTokens += r.cached;
    outputTokens += r.out;
  }
  const durationMs = turnSummaries.reduce((sum, t) => sum + t.durationMs, 0);
  const latestReq = reqs[reqs.length - 1];
  const lastTurnReqs = turns[turns.length - 1] || [];
  const lastTurn = turnSummaries[turnSummaries.length - 1] || summarizeTurn([]);
  lastTurn.index = turnSummaries.length;
  const latest = latestReq;
  const lastAt = latest.end;
  const active = Date.now() - lastAt < 8000;
  const session = {
    requestCount: reqs.length,
    rounds: turnSummaries.length,
    durationMs,
    outputTokens,
    promptTokens,
    cachedTokens,
    uncachedInput: Math.max(0, promptTokens - cachedTokens),
    totalTokens: promptTokens + outputTokens,
    cacheHit: promptTokens > 0 ? cachedTokens / promptTokens : 0,
  };
  const live = summarizeRequest(latest);
  const turnThroughput = lastTurn.throughput;
  const fullModel = latest.model || '';
  const modelPrefix = fullModel.includes('/') ? fullModel.slice(0, fullModel.lastIndexOf('/')) : '';
  const modelShort = fullModel.includes('/') ? fullModel.slice(fullModel.lastIndexOf('/') + 1) : fullModel;
  const info = providerInfo(latest.relayId || '', modelPrefix);
  const requestWindow = num(latest.routeContextWindow);
  const autoWindow = requestWindow > 0 ? requestWindow : modelWindow(latest.relayId || '', modelPrefix, modelShort);
  const effectiveWindow = autoWindow > 0 ? autoWindow : Math.max(1000, num(fallbackWindow) || 1000000);
  return {
    ok: true,
    source,
    provider: latest.relayName || info.provider || '',
    providerId: latest.relayId || '',
    endpoint: info.endpoint || '',
    wireApi: latest.wireApi || '',
    modelFull: fullModel,
    threadId: latestReq.threadId || '',
    requestCount: reqs.length,
    rounds: session.rounds,
    durationMs,
    outputTokens,
    promptTokens,
    cachedTokens,
    uncachedInput: session.uncachedInput,
    totalTokens: session.totalTokens,
    cacheHit: session.cacheHit,
    tokPerSec: turnThroughput > 0 ? turnThroughput : durationMs > 0 ? outputTokens / (durationMs / 1000) : 0,
    contextUsed: latest.total,
    contextWindow: effectiveWindow,
    contextWindowSource: autoWindow > 0 ? (requestWindow > 0 ? 'request' : 'gateway') : 'fallback',
    contextPct: latest.total / effectiveWindow,
    model: latest.model || '',
    lastAt,
    active,
    live,
    turn: lastTurn,
    session,
    lastTurnRequests: lastTurnReqs.length,
  };
}

function computeFromRequests(entries, fallbackWindow, prompts) {
  const reqs = entries
    .filter((e) => e.success !== false && (e.statusCode === undefined || e.statusCode < 400))
    .filter((e) => e.usage && typeof e.usage === 'object')
    .sort((a, b) => num(a.startedAtMs || a.timestampMs) - num(b.startedAtMs || b.timestampMs))
    .map((e) => {
      const p = promptOf(e.usage);
      const out = num(e.usage.outputTokens);
      const start = num(e.startedAtMs || e.timestampMs);
      const dur = num(e.durationMs);
      return {
        start,
        end: start + dur,
        dur,
        first: num(e.firstTokenMs),
        total: p.total,
        cached: p.hit,
        uncached: Math.max(0, p.total - p.hit),
        out,
        model: e.upstreamModel || e.model || '',
        relayName: e.relayName || (e.route && e.route.planned && e.route.planned[0] && e.route.planned[0].relayName) || '',
        relayId: e.relayId || (e.route && e.route.planned && e.route.planned[0] && e.route.planned[0].relayId) || '',
        wireApi: e.wireApi || '',
        routeContextWindow: num(e.route && e.route.contextWindow),
        ratio: p.total > 0 ? p.hit / p.total : 0,
        threadId: e.threadId || '',
      };
    })
    .filter((r) => r.total > 0 || r.out > 0);
  if (!reqs.length) return null;
  const stats = buildStats(reqs, prompts, fallbackWindow, 'request-log');
  if (stats) stats.threadId = reqs[reqs.length - 1].threadId || '';
  return stats;
}

function computeFromTranscript(data, fallbackWindow) {
  if (!data || !data.requests.length) return null;
  return buildStats(data.requests, data.prompts, fallbackWindow, 'transcript');
}

// 新会话还没有任何已完成请求时的占位统计（只带模型/供应商/窗口，数值为 0）。
function pendingStats(model, fallbackWindow) {
  const fullModel = String(model || '');
  const modelPrefix = fullModel.includes('/') ? fullModel.slice(0, fullModel.lastIndexOf('/')) : '';
  const modelShort = fullModel.includes('/') ? fullModel.slice(fullModel.lastIndexOf('/') + 1) : fullModel;
  const info = providerInfo('', modelPrefix);
  const win = modelWindow('', modelPrefix, modelShort);
  const emptyTurn = {
    index: 0,
    requestCount: 0,
    durationMs: 0,
    modelMs: 0,
    outputTokens: 0,
    promptTokens: 0,
    cachedTokens: 0,
    uncachedInput: 0,
    totalTokens: 0,
    cacheHit: 0,
    avgFirstTokenMs: 0,
    modelSpeed: 0,
    throughput: 0,
  };
  const emptySession = {
    requestCount: 0,
    rounds: 0,
    durationMs: 0,
    outputTokens: 0,
    promptTokens: 0,
    cachedTokens: 0,
    uncachedInput: 0,
    totalTokens: 0,
    cacheHit: 0,
  };
  return {
    ok: true,
    pending: true,
    source: 'pending',
    provider: info.provider || '',
    providerId: '',
    endpoint: info.endpoint || '',
    wireApi: '',
    modelFull: fullModel,
    threadId: '',
    requestCount: 0,
    rounds: 0,
    durationMs: 0,
    outputTokens: 0,
    promptTokens: 0,
    cachedTokens: 0,
    uncachedInput: 0,
    totalTokens: 0,
    cacheHit: 0,
    tokPerSec: 0,
    contextUsed: 0,
    contextWindow: win,
    contextWindowSource: win > 0 ? 'gateway' : 'none',
    contextPct: 0,
    model: modelShort || fullModel,
    lastAt: 0,
    active: false,
    live: {
      durationMs: 0,
      firstTokenMs: null,
      modelSpeed: 0,
      outputTokens: 0,
      promptTokens: 0,
      cachedTokens: 0,
      uncachedInput: 0,
      totalTokens: 0,
      cacheHit: 0,
      model: modelShort || '',
      at: 0,
    },
    turn: emptyTurn,
    session: emptySession,
    lastTurnRequests: 0,
  };
}

export default function create() {
  return {
    usage(params = {}) {
      try {
        const fallbackWindow = Math.max(1000, num(params.contextWindow) || 1000000);
        const want = typeof params.sessionId === 'string' ? params.sessionId.trim() : '';
        if (!want) return { ok: false, reason: 'no-session' };
        const sessionInfo = resolveSessionInfo(want);
        if (!sessionInfo) return { ok: false, reason: 'no-session' };
        const cliId = sessionInfo.cliId;

        const transcriptPath = findTranscriptPath(cliId);
        const transcript = transcriptPath ? parseTranscript(transcriptPath) : null;

        const entries = readEntries().filter(isClaudeDesktopEntry);
        const groups = new Map();
        for (const e of entries) {
          const key = e.threadId || '__default__';
          if (!groups.has(key)) groups.set(key, []);
          groups.get(key).push(e);
        }

        let chosen = groups.get(want) || groups.get(cliId) || null;
        if (chosen) {
          const stats = computeFromRequests(chosen, fallbackWindow, transcript ? transcript.prompts : null);
          if (stats) return stats;
        }
        if (transcript) {
          const stats = computeFromTranscript(transcript, fallbackWindow);
          if (stats) return stats;
        }
        return pendingStats(sessionInfo.model, fallbackWindow);
      } catch (error) {
        return { ok: false, reason: 'error', message: String(error && error.message ? error.message : error) };
      }
    },
  };
}
