import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import vm from "node:vm"
import { test } from "node:test"

const backendCode = readFileSync(new URL("../src/backend.js", import.meta.url), "utf8")
const sourceUrl = "https://iptv-org.github.io/iptv/countries/cn.m3u"
const m3u = (url, name = "News HD") =>
  `#EXTM3U\n#EXTINF:-1 tvg-name="${name}" group-title="News",${name}\n${url}\n`

function response({ status = 200, body = "", headers = {} } = {}) {
  const values = Object.fromEntries(Object.entries(headers).map(([key, value]) => [key.toLowerCase(), value]))
  return {
    status,
    ok: status >= 200 && status < 300,
    headers: { get: (name) => values[name.toLowerCase()] || null },
    text: async () => body,
  }
}

function createPluginHost({ nowFn = () => Date.now(), fetchImpl }) {
  const kv = new Map()
  const cache = new Map()
  const now = nowFn
  const host = {
    cache: {
      get(key) {
        const entry = cache.get(key)
        if (!entry || entry.expiresAt <= now()) {
          cache.delete(key)
          return { found: false, value: null }
        }
        return { found: true, value: entry.value }
      },
      put(key, value, { ttlSec }) {
        cache.set(key, { value, expiresAt: now() + ttlSec * 1000 })
      },
      delete(key) {
        cache.delete(key)
      },
    },
    kv: {
      get(key) {
        return kv.has(key) ? { found: true, value: kv.get(key) } : { found: false, value: null }
      },
      set(key, value) {
        kv.set(key, value)
      },
    },
    fetch: fetchImpl,
  }
  const sandbox = { module: { exports: {} }, exports: {}, URL, host }
  vm.createContext(sandbox)
  vm.runInContext(backendCode, sandbox)
  const actions = (sandbox.module.exports.default || sandbox.module.exports).actions
  return {
    actions,
    invoke: (name, payload = {}) => actions[name](payload),
  }
}

test("fetches public M3U, caches it, then refreshes expired links without favorite fields", async () => {
  let now = 1_000_000
  let requests = 0
  let playlistUrl = "https://stream.example/old.m3u8"
  const mock = createPluginHost({
    nowFn: () => now,
    fetchImpl: async (url) => {
      requests += 1
      assert.equal(url, sourceUrl)
      return response({ body: m3u(playlistUrl), headers: { etag: `"v${requests}"` } })
    },
  })

  assert.equal(mock.actions.toggleFavorite, undefined)

  const first = await mock.invoke("getChannels")
  assert.equal(first.channels[0].title, "News HD")
  assert.equal(first.channels[0].url, "https://stream.example/old.m3u8")
  assert.equal("favorite" in first.channels[0], false)
  assert.equal(requests, 1)

  await mock.invoke("getChannels")
  assert.equal(requests, 1)

  now += 6 * 60 * 60 * 1000 + 1
  playlistUrl = "https://stream.example/current.m3u8"
  const refreshed = await mock.invoke("getChannels")
  assert.equal(refreshed.channels[0].url, playlistUrl)
  assert.equal(requests, 2)
})

test("prepends newly added subscriptions and invalidates cached channels immediately", async () => {
  const customUrl = "https://stream.example/live.m3u8"
  const mock = createPluginHost({
    fetchImpl: async (url) => {
      if (url === customUrl) {
        return response({ body: m3u("https://stream.example/current.m3u8", "Custom Live") })
      }
      return response({ body: m3u("https://stream.example/old.m3u8", "Default Live") })
    },
  })

  const initial = await mock.invoke("getChannels")
  assert.deepEqual(
    Array.from(initial.channels, (ch) => ch.title),
    ["Default Live"]
  )

  await mock.invoke("addSubscription", { name: "自建源", url: customUrl })
  const subs = mock.invoke("listSubscriptions")
  assert.equal(subs[0].name, "自建源")

  const updated = await mock.invoke("getChannels")
  assert.deepEqual(
    Array.from(updated.channels, (ch) => ch.title),
    ["Custom Live", "Default Live"]
  )
})

test("uses validators on manual refresh and keeps cached channels on 304", async () => {
  let requests = 0
  let conditionalHeader
  const mock = createPluginHost({
    fetchImpl: async (_url, options) => {
      requests += 1
      if (requests === 1) {
        return response({ body: m3u("https://stream.example/live.m3u8"), headers: { etag: '"fresh"' } })
      }
      conditionalHeader = options.headers["If-None-Match"]
      return response({ status: 304, headers: { etag: '"fresh"' } })
    },
  })

  const first = await mock.invoke("getChannels")
  const refreshed = await mock.invoke("getChannels", { forceRefresh: true })
  assert.equal(conditionalHeader, '"fresh"')
  assert.equal(refreshed.channels[0].url, first.channels[0].url)
  assert.equal(refreshed.stale, false)
})

test("reports a failed refresh instead of silently returning expired channels", async () => {
  let now = 2_000_000
  let fail = false
  const mock = createPluginHost({
    nowFn: () => now,
    fetchImpl: async () => {
      if (fail) return response({ status: 503 })
      return response({ body: m3u("https://stream.example/live.m3u8") })
    },
  })

  await mock.invoke("getChannels")
  now += 6 * 60 * 60 * 1000 + 1
  fail = true
  await assert.rejects(mock.invoke("getChannels"), /HTTP 503/)
})
