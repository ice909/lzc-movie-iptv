var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __export = (target, all) => {
  for (var name in all)
    __defProp(target, name, { get: all[name], enumerable: true });
};
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);

// src/backend.js
var backend_exports = {};
__export(backend_exports, {
  default: () => backend_default
});
module.exports = __toCommonJS(backend_exports);

// ../../workspace/lzc-movie/packages/plugin-sdk/src/backend.mjs
var NAME_RE = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
function defineBackend(def) {
  if (!def || typeof def !== "object") throw new TypeError("defineBackend: definition object required");
  for (const [name, a] of Object.entries(def.actions || {})) {
    if (!NAME_RE.test(name)) throw new Error(`defineBackend: invalid action name "${name}"`);
    const handler = typeof a === "function" ? a : a && a.handler;
    if (typeof handler !== "function") throw new Error(`defineBackend: action "${name}" has no handler`);
  }
  for (const [id, job] of Object.entries(def.jobs || {})) {
    if (!NAME_RE.test(id)) throw new Error(`defineBackend: invalid job id "${id}"`);
    const run = typeof job === "function" ? job : job && job.run;
    if (typeof run !== "function") throw new Error(`defineBackend: job "${id}" needs a run function`);
  }
  for (const [route, fn] of Object.entries(def.serve || {})) {
    if (typeof fn !== "function") throw new Error(`defineBackend: serve route "${route}" must be a function`);
  }
  return def;
}

// src/backend.js
var DEFAULT_SOURCE = {
  id: "iptv-org-cn",
  name: "IPTV-org · 中国",
  url: "https://iptv-org.github.io/iptv/countries/cn.m3u"
};
var CACHE_KEY = "channel-snapshot";
var SOURCE_KEY = "subscriptions";
var VALIDATOR_KEY = "source-validators";
var FAVORITES_KEY = "favorites";
var CHANNEL_CACHE_TTL_SEC = 6 * 60 * 60;
var STALE_SOURCE_MAX_AGE_MS = 24 * 60 * 60 * 1e3;
var MAX_PLAYLIST_CHARS = 8 * 1024 * 1024;
var MAX_CHANNELS = 1e4;
var MAX_SOURCES = 4;
var FETCH_TIMEOUT_MS = 5e3;
function hashText(value) {
  let hash = 2166136261;
  for (let i = 0; i < value.length; i += 1) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(16);
}
function readJsonCache(key) {
  const cached = host.cache.get(key);
  if (!cached.found) return null;
  try {
    return JSON.parse(cached.value);
  } catch {
    host.cache.delete(key);
    return null;
  }
}
function getSubscriptions() {
  const stored = host.kv.get(SOURCE_KEY);
  return stored.found ? stored.value : [DEFAULT_SOURCE];
}
function getValidators() {
  const stored = host.kv.get(VALIDATOR_KEY);
  return stored.found && stored.value && typeof stored.value === "object" ? stored.value : {};
}
function getFavorites() {
  const stored = host.kv.get(FAVORITES_KEY);
  return stored.found && Array.isArray(stored.value) ? stored.value : [];
}
function validateSourceUrl(rawUrl) {
  if (typeof rawUrl !== "string" || rawUrl.length > 2048) {
    throw new Error("订阅地址无效（长度不能超过 2048 个字符）");
  }
  let url;
  try {
    url = new URL(rawUrl.trim());
  } catch {
    throw new Error("请输入有效的 HTTP 或 HTTPS 订阅地址");
  }
  if (!["http:", "https:"].includes(url.protocol) || !url.hostname) {
    throw new Error("订阅地址仅支持 HTTP 或 HTTPS");
  }
  return url.toString();
}
function safeHttpUrl(rawUrl) {
  try {
    const url = new URL(rawUrl);
    return ["http:", "https:"].includes(url.protocol) ? url.toString() : "";
  } catch {
    return "";
  }
}
function parseAttributes(line) {
  const attributes = {};
  const pattern = /([A-Za-z0-9_-]+)="([^"]*)"/g;
  let match;
  while (match = pattern.exec(line)) {
    attributes[match[1].toLowerCase()] = match[2];
  }
  return attributes;
}
function parsePlaylist(text, source, maxChannels) {
  if (typeof text !== "string" || text.length > MAX_PLAYLIST_CHARS) {
    throw new Error("订阅文件超过 8 MiB 限制");
  }
  const normalized = text.replace(/^\uFEFF/, "").trimStart();
  if (!normalized.startsWith("#EXTM3U")) {
    throw new Error("订阅内容不是有效的 M3U 播放列表");
  }
  const channels = [];
  let pending = null;
  for (const rawLine of normalized.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    if (line.startsWith("#EXTINF:")) {
      const comma = line.indexOf(",");
      const attributes = parseAttributes(line);
      pending = {
        attributes,
        title: comma >= 0 ? line.slice(comma + 1).trim() : ""
      };
      continue;
    }
    if (line.startsWith("#") || !pending) continue;
    const url = safeHttpUrl(line);
    if (url) {
      const title = pending.attributes["tvg-name"] || pending.title || pending.attributes["tvg-id"] || url;
      channels.push({
        id: `${source.id}:${hashText(url)}`,
        title,
        url,
        logo: safeHttpUrl(pending.attributes["tvg-logo"] || ""),
        group: pending.attributes["group-title"] || "未分组",
        sourceId: source.id,
        sourceName: source.name
      });
      if (channels.length > maxChannels) {
        throw new Error("频道总数超过 10,000 项限制");
      }
    }
    pending = null;
  }
  return channels;
}
function sourceError(source, error) {
  return {
    sourceId: source.id,
    sourceName: source.name,
    message: String(error)
  };
}
async function fetchSnapshot({ forceRefresh = false } = {}) {
  const oldSnapshot = readJsonCache(CACHE_KEY);
  if (oldSnapshot && !forceRefresh) return oldSnapshot;
  const subscriptions = getSubscriptions();
  const validators = getValidators();
  const results = [];
  for (const source of subscriptions) {
    try {
      const previous = oldSnapshot?.channels?.filter((channel) => channel.sourceId === source.id) || [];
      const headers = {};
      const validator = validators[source.id];
      if (oldSnapshot && validator?.etag) headers["If-None-Match"] = validator.etag;
      if (oldSnapshot && validator?.lastModified) {
        headers["If-Modified-Since"] = validator.lastModified;
      }
      const response = await host.fetch(source.url, {
        method: "GET",
        headers,
        timeoutMs: FETCH_TIMEOUT_MS
      });
      if (response.status === 304 && oldSnapshot) {
        results.push({ source, ok: true, channels: previous, validator, notModified: true });
        continue;
      }
      if (!response.ok) {
        results.push({ source, ok: false, error: `上游返回 HTTP ${response.status}` });
        continue;
      }
      const text = await response.text();
      if (text.length > MAX_PLAYLIST_CHARS) {
        results.push({ source, ok: false, error: "订阅文件超过 8 MiB 限制" });
        continue;
      }
      const channels2 = parsePlaylist(text, source, MAX_CHANNELS);
      results.push({
        source,
        ok: true,
        channels: channels2,
        validator: {
          etag: response.headers.get("etag") || "",
          lastModified: response.headers.get("last-modified") || ""
        }
      });
    } catch (error) {
      results.push({ source, ok: false, error: error?.message || "网络请求失败" });
    }
  }
  const now = Date.now();
  const errors = [];
  const staleSources = [];
  const nextValidators = { ...validators };
  const sourceFetchedAt = {};
  const channels = [];
  let successes = 0;
  for (const result of results) {
    const sourceId = result.source.id;
    const oldFetchedAt = oldSnapshot?.sourceFetchedAt?.[sourceId] || 0;
    if (result.ok) {
      successes += 1;
      channels.push(...result.channels);
      sourceFetchedAt[sourceId] = result.notModified ? oldFetchedAt || now : now;
      if (result.validator) nextValidators[sourceId] = result.validator;
      continue;
    }
    errors.push(sourceError(result.source, result.error));
    if (oldFetchedAt && now - oldFetchedAt <= STALE_SOURCE_MAX_AGE_MS) {
      channels.push(...(oldSnapshot.channels || []).filter((channel) => channel.sourceId === sourceId));
      sourceFetchedAt[sourceId] = oldFetchedAt;
      staleSources.push(sourceId);
    }
  }
  if (!subscriptions.length) {
    const emptySnapshot = {
      channels: [],
      fetchedAt: now,
      sourceFetchedAt: {},
      sourceErrors: [],
      staleSources: []
    };
    host.cache.put(CACHE_KEY, JSON.stringify(emptySnapshot), { ttlSec: CHANNEL_CACHE_TTL_SEC });
    return emptySnapshot;
  }
  if (successes === 0) {
    if (oldSnapshot && channels.length > 0) {
      return {
        ...oldSnapshot,
        sourceErrors: errors,
        staleSources,
        stale: true
      };
    }
    throw new Error(errors.map((item) => `${item.sourceName}: ${item.message}`).join("；") || "没有可用订阅源");
  }
  if (channels.length > MAX_CHANNELS) {
    throw new Error("频道总数超过 10,000 项限制");
  }
  const snapshot = {
    channels,
    fetchedAt: now,
    sourceFetchedAt,
    sourceErrors: errors,
    staleSources,
    stale: staleSources.length > 0
  };
  host.kv.set(VALIDATOR_KEY, nextValidators);
  host.cache.put(CACHE_KEY, JSON.stringify(snapshot), { ttlSec: CHANNEL_CACHE_TTL_SEC });
  return snapshot;
}
function filterChannels(snapshot, { keyword = "", group = "", favoritesOnly = false } = {}) {
  const query = String(keyword).trim().toLowerCase();
  const favoriteIds = new Set(getFavorites());
  const channels = (snapshot.channels || []).filter((channel) => {
    if (group && channel.group !== group) return false;
    if (favoritesOnly && !favoriteIds.has(channel.id)) return false;
    if (query && !`${channel.title} ${channel.group} ${channel.sourceName}`.toLowerCase().includes(query)) {
      return false;
    }
    return true;
  });
  return {
    channels: channels.map((channel) => ({
      ...channel,
      favorite: favoriteIds.has(channel.id)
    })),
    fetchedAt: snapshot.fetchedAt,
    stale: Boolean(snapshot.stale),
    staleSources: snapshot.staleSources || [],
    sourceErrors: snapshot.sourceErrors || [],
    expiresAt: snapshot.fetchedAt + CHANNEL_CACHE_TTL_SEC * 1e3
  };
}
function invalidateChannels() {
  host.cache.delete(CACHE_KEY);
}
var backend_default = defineBackend({
  actions: {
    async getChannels(options = {}) {
      return filterChannels(await fetchSnapshot(options), options);
    },
    listSubscriptions() {
      return getSubscriptions();
    },
    addSubscription({ name, url }) {
      const normalizedUrl = validateSourceUrl(url);
      const subscriptions = getSubscriptions();
      if (subscriptions.some((source2) => source2.url === normalizedUrl)) {
        throw new Error("这个订阅地址已经添加");
      }
      if (subscriptions.length >= MAX_SOURCES) {
        throw new Error(`最多添加 ${MAX_SOURCES} 个订阅源`);
      }
      const sourceName = String(name || "").trim().slice(0, 80) || new URL(normalizedUrl).hostname;
      const source = {
        id: `feed-${hashText(normalizedUrl)}`,
        name: sourceName,
        url: normalizedUrl
      };
      host.kv.set(SOURCE_KEY, [...subscriptions, source]);
      invalidateChannels();
      return source;
    },
    removeSubscription({ sourceId }) {
      const subscriptions = getSubscriptions();
      const next = subscriptions.filter((source) => source.id !== sourceId);
      if (next.length === subscriptions.length) throw new Error("没有找到这个订阅源");
      host.kv.set(SOURCE_KEY, next);
      const validators = getValidators();
      delete validators[sourceId];
      host.kv.set(VALIDATOR_KEY, validators);
      host.kv.set(
        FAVORITES_KEY,
        getFavorites().filter((id) => !id.startsWith(`${sourceId}:`))
      );
      invalidateChannels();
      return { removed: true };
    },
    toggleFavorite({ channelId }) {
      if (typeof channelId !== "string" || !channelId) throw new Error("频道无效");
      const favorites = getFavorites();
      const index = favorites.indexOf(channelId);
      if (index >= 0) favorites.splice(index, 1);
      else favorites.push(channelId);
      host.kv.set(FAVORITES_KEY, favorites);
      return { favorite: index < 0 };
    }
  }
});
