/*!
 * tags.js — UptimeRobot v3：只用来取监控标签
 *
 * v2 的 getMonitors 不返回 tags，v3 的 /monitors 才返回：
 *   tags: [{ id, name, color }]
 *
 * v3 使用 Authorization: Bearer <API Key>，可直接复用 v2 的只读 Key。
 * 这里只做一次额外的只读请求；失败时不抛给主流程，由调用方回退为空映射。
 */

export const TAGS_ENDPOINT = 'https://api.uptimerobot.com/v3/monitors';
const PAGE_LIMIT = 200;
const MAX_PAGES = 10;

/* 官方 v3 结构：[{ id, name, color }]，只取 name */
export function normalizeTagNames(value) {
  if (!Array.isArray(value)) return [];
  const names = [];
  const seen = new Set();
  for (const tag of value) {
    const name = tag && typeof tag.name === 'string' ? tag.name.trim() : '';
    if (!name || seen.has(name)) continue;
    seen.add(name);
    names.push(name.slice(0, 32));
  }
  return names;
}

/**
 * 返回 Map<monitorId, string[]>；没有标签的监控不入表。
 * 页码通过 nextLink 游标推进，最多 10 页（2000 个监控）。
 */
export async function fetchMonitorTags(apiKey, { fetchImpl = fetch } = {}) {
  const tagsById = new Map();
  if (!apiKey) return tagsById;

  let url = `${TAGS_ENDPOINT}?limit=${PAGE_LIMIT}`;
  for (let page = 0; page < MAX_PAGES && url; page++) {
    const response = await fetchImpl(url, {
      method: 'GET',
      headers: {
        authorization: `Bearer ${apiKey}`,
        accept: 'application/json',
      },
    });
    if (!response.ok) throw new Error(`UptimeRobot v3 返回 HTTP ${response.status}`);

    const json = await response.json();
    const list = Array.isArray(json?.data) ? json.data : [];
    for (const monitor of list) {
      const id = Number(monitor?.id);
      if (!Number.isSafeInteger(id) || id <= 0) continue;
      const names = normalizeTagNames(monitor.tags);
      if (names.length) tagsById.set(id, names);
    }

    url = typeof json?.nextLink === 'string' && json.nextLink ? json.nextLink : null;
  }

  return tagsById;
}