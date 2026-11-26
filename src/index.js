/*!
 * index.js — Cloudflare Worker 入口
 *
 *   GET  /api/status   返回当前状态快照（KV 缓存，过期后后台刷新）
 *   GET  /api/health   健康检查（不暴露密钥）
 *   *                 其余请求交给静态资产（public/）
 *
 *   scheduled：Cron Trigger 每 5 分钟拉取一次 UptimeRobot 并写入 KV。
 *
 * 免费额度参考（2026）：
 *   Workers 100k 请求/天；KV 100k 读/天、1k 写/天；Cron Triggers 免费。
 *   每 5 分钟写 1 次 ≈ 288 次/天，留足余量。
 */

import { readConfig, monitorVisible } from './config.js';
import { fetchRawMonitors, transformSnapshot, UptimeRobotError } from './uptimerobot.js';
import { fetchMonitorTags } from './tags.js';
import { buildDemoSnapshot } from './demo.js';

const SECURITY_HEADERS = {
  'content-type': 'application/json; charset=utf-8',
  'cache-control': 'no-store',
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'x-frame-options': 'DENY',
};

/* 同一 isolate 内合并并发刷新，避免把上游打爆 */
let inflight = null;
/* 未绑定 KV 时（例如纯本地脚本）使用的进程内缓存 */
let memoryCache = null;
/* KV 内的快照键固定，不再对外配置 */
const SNAPSHOT_KEY = 'status:snapshot';

function json(data, status = 200, { head = false } = {}) {
  return new Response(head ? null : JSON.stringify(data), { status, headers: SECURITY_HEADERS });
}

function publicError(error) {
  if (error instanceof UptimeRobotError) {
    if (error.httpStatus) return '数据源返回异常，请稍后重试';
    if (error.code !== null && error.code !== undefined) return '数据源拒绝了请求，请检查 API Key 配置';
    return '数据源暂时不可用，请稍后重试';
  }
  return '内部错误，请稍后重试';
}

async function buildSnapshot(config, now) {
  if (config.mock) {
    return buildDemoSnapshot({
      now,
      timeZone: config.siteTimezone,
      site: {
        title: config.siteTitle,
        description: config.siteDescription,
        links: config.siteLinks,
      },
      refreshSeconds: config.refreshSeconds,
      monitorDays: config.monitorDays,
      monitorFilters: config.monitorFilters,
    });
  }

  const [raw, tagsById] = await Promise.all([
    fetchRawMonitors(config.apiKey, {
      now,
      timeZone: config.siteTimezone,
      monitorDays: config.monitorDays,
    }),
    /* v2 不返回 tags；v3 失败时只丢标签，不影响主快照 */
    fetchMonitorTags(config.apiKey).catch((error) => {
      console.error('[uptime-status] v3 tags fetch failed', error?.message || error);
      return new Map();
    }),
  ]);

  /* 黑白名单在整形前生效：overall / incidents 都只统计可见监控 */
  const visible = raw.monitors.filter((monitor) => monitorVisible(monitor.id, config.monitorFilters));

  return transformSnapshot(visible, {
    now,
    timeZone: config.siteTimezone,
    site: {
      title: config.siteTitle,
      description: config.siteDescription,
      links: config.siteLinks,
    },
    refreshSeconds: config.refreshSeconds,
    monitorDays: config.monitorDays,
    starts: raw.starts,
    tagsById,
  });
}

/* 缓存快照必须与当前黑白名单一致才能复用；未配置名单时兼容没有 filterKey 的旧快照 */
function cacheMatches(cached, config) {
  if (!cached || typeof cached !== 'object') return false;
  if (!config.filterKey) return !cached.filterKey;
  return cached.filterKey === config.filterKey;
}

async function readCachedSnapshot(env, config) {
  /* 演示模式与真实快照隔离：不读 KV，避免把线上数据当演示数据展示 */
  if (config.mock) return memoryCache ? memoryCache.data : null;
  if (env.STATUS_KV) {
    try {
      const value = await env.STATUS_KV.get(SNAPSHOT_KEY, 'json');
      if (value) return value;
    } catch (error) {
      console.error('[uptime-status] KV read failed', error?.message || error);
    }
  }
  return memoryCache ? memoryCache.data : null;
}

async function readSnapshot(env, config) {
  const cached = await readCachedSnapshot(env, config);
  return cacheMatches(cached, config) ? cached : null;
}

async function writeSnapshot(env, config, snapshot) {
  const payload = JSON.stringify(snapshot);
  if (config.mock) {
    memoryCache = { at: snapshot.generatedAt, data: snapshot };
    return;
  }
  if (env.STATUS_KV) {
    try {
      /* 3 天 TTL：cron 停止后不会把陈旧数据展示太久 */
      await env.STATUS_KV.put(SNAPSHOT_KEY, payload, { expirationTtl: 3 * 86400 });
    } catch (error) {
      console.error('[uptime-status] KV write failed', error?.message || error);
    }
  } else {
    memoryCache = { at: snapshot.generatedAt, data: snapshot };
  }
}

async function refreshSnapshot(env, config, reason) {
  const now = Math.floor(Date.now() / 1000);
  try {
    const snapshot = await buildSnapshot(config, now);
    snapshot.lastAttemptAt = now;
    snapshot.filterKey = config.filterKey;
    await writeSnapshot(env, config, snapshot);
    return snapshot;
  } catch (error) {
    console.error(`[uptime-status] refresh failed (${reason})`, error?.name || 'Error', error?.message || '');
    const cached = await readCachedSnapshot(env, config);
    if (cached) {
      const filterChanged = cached.filterKey !== config.filterKey;
      const patched = {
        ...cached,
        /* 名单已变更但上游失败：先沿用旧数据的可见集合并补上新指纹，
           避免每个请求都重建快照；下次刷新成功后会覆盖 */
        filterKey: config.filterKey,
        lastAttemptAt: now,
        lastError: '数据源暂时不可用，正在重试',
      };
      /* 失败时最多每分钟回写一次，避免耗尽 KV 写额度；名单变更时立即回写 */
      if (filterChanged || !cached.lastAttemptAt || now - cached.lastAttemptAt >= 60) {
        await writeSnapshot(env, config, patched);
      }
      return patched;
    }
    throw error;
  }
}

function refreshOnce(env, config, reason) {
  if (inflight) return inflight;
  inflight = refreshSnapshot(env, config, reason).finally(() => {
    inflight = null;
  });
  return inflight;
}

function runInBackground(ctx, promise) {
  const guarded = promise.catch((error) => {
    console.error('[uptime-status] background task failed', error?.name || 'Error', error?.message || '');
  });
  if (ctx && typeof ctx.waitUntil === 'function') ctx.waitUntil(guarded);
  return guarded;
}

async function handleStatus(request, env, ctx) {
  const config = readConfig(env);
  const head = request.method === 'HEAD';
  const now = Math.floor(Date.now() / 1000);

  let snapshot = await readSnapshot(env, config);
  if (!snapshot) {
    try {
      snapshot = await refreshOnce(env, config, 'first-request');
    } catch (error) {
      /* 名单刚变更且上游失败时，refreshSnapshot 已回写旧快照，先读回来顶上 */
      const fallback = await readSnapshot(env, config);
      if (!fallback) {
        return json(
          {
            error: publicError(error),
            configured: config.mock || Boolean(config.apiKey),
          },
          503,
          { head }
        );
      }
      snapshot = { ...fallback, lastError: '数据源暂时不可用，正在重试' };
    }
  }

  const generatedAt = Number(snapshot.generatedAt) || 0;
  const age = generatedAt > 0 ? now - generatedAt : Infinity;
  const lastAttemptAt = Number(snapshot.lastAttemptAt) || 0;
  const canRefresh = now - lastAttemptAt >= 30;

  if (age >= config.refreshSeconds && canRefresh) {
    /* 快照到期：同步刷新后再返回，页面倒计时归零时就能拿到新数据。
       刷新失败时 refreshSnapshot 会退回旧快照（带 lastError），不会 5xx。 */
    try {
      snapshot = await refreshOnce(env, config, 'expired-request');
    } catch (error) {
      console.error('[uptime-status] expiry refresh failed', error?.name || 'Error', error?.message || '');
    }
  } else if (age < config.refreshSeconds && (!lastAttemptAt || now - lastAttemptAt >= config.refreshSeconds)) {
    /* Cron 尚未生效时的后台兜底；正常情况下由 Cron 每 5 分钟写入新快照 */
    runInBackground(ctx, refreshOnce(env, config, 'stale-request'));
  }

  const finalGeneratedAt = Number(snapshot.generatedAt) || 0;
  const stale = finalGeneratedAt > 0 && now - finalGeneratedAt > config.staleSeconds;

  const { lastAttemptAt: _attempt, lastError, filterKey: _filter, ...payload } = snapshot;
  const body = { ...payload, stale };
  if (lastError) body.error = lastError;

  return json(body, 200, { head });
}

async function handleHealth(env) {
  const config = readConfig(env);
  const now = Math.floor(Date.now() / 1000);
  const snapshot = await readSnapshot(env, config);
  return json({
    ok: true,
    source: config.source,
    kvName: config.kvName,
    mock: config.mock,
    configured: config.mock || Boolean(config.apiKey),
    filters: {
      whitelist: config.monitorFilters.whitelist.length,
      blacklist: config.monitorFilters.blacklist.length,
    },
    hasSnapshot: Boolean(snapshot),
    generatedAt: snapshot?.generatedAt ?? null,
    ageSeconds: snapshot?.generatedAt ? Math.max(0, now - snapshot.generatedAt) : null,
    monitors: snapshot?.monitors?.length ?? null,
  });
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);

    if (url.pathname.startsWith('/api/')) {
      if (url.pathname === '/api/status') {
        if (request.method !== 'GET' && request.method !== 'HEAD') {
          return json({ error: 'method_not_allowed' }, 405);
        }
        return handleStatus(request, env, ctx);
      }
      if (url.pathname === '/api/health') {
        if (request.method !== 'GET' && request.method !== 'HEAD') {
          return json({ error: 'method_not_allowed' }, 405);
        }
        return handleHealth(env);
      }
      return json({ error: 'not_found' }, 404);
    }

    if (env.ASSETS) return env.ASSETS.fetch(request);
    return new Response('Not Found', { status: 404 });
  },

  async scheduled(controller, env, ctx) {
    const config = readConfig(env);
    runInBackground(ctx, refreshOnce(env, config, 'cron'));
  },
};