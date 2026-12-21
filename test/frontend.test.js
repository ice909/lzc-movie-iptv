import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { test } from "node:test"

const frontendCode = readFileSync(new URL("../src/frontend.js", import.meta.url), "utf8")

async function loadBuiltFrontend() {
  const vueStub = `
    export const ref = (value) => ({ value })
    export const computed = (fn) => ({ get value() { return fn() } })
    export const defineComponent = (def) => def
    export const h = (type, props, children) => ({ type, props, children })
    export const onBeforeUnmount = () => {}
    export const onMounted = () => {}
    export const watchEffect = () => {}
  `
  const vueUrl = `data:text/javascript;base64,${Buffer.from(vueStub).toString("base64")}`
  const patched = frontendCode.replace(/from\s+["']vue["']/g, `from ${JSON.stringify(vueUrl)}`)
  const modUrl = `data:text/javascript;base64,${Buffer.from(patched).toString("base64")}`
  return import(modUrl)
}

test("registers sidebar page (without search or filter bar), homeSections, and searchSections", async () => {
  const mod = await loadBuiltFrontend()
  assert.equal(typeof mod.default, "function")

  let openedDialog = null
  const invokeCalls = []
  const sampleChannels = [
    { id: "c1", title: "CCTV-1 综合", group: "央视", sourceName: "cn", url: "https://a/1.m3u8", favorite: false },
    { id: "c2", title: "CCTV-5 体育", group: "央视", sourceName: "cn", url: "https://a/2.m3u8", favorite: true },
    { id: "c3", title: "湖南卫视", group: "卫视", sourceName: "cn", url: "https://a/3.m3u8", favorite: false },
  ]

  const reg = await mod.default({
    plugin: {
      id: "iptv",
      async invoke(action, payload = {}) {
        invokeCalls.push({ action, payload })
        if (action === "getChannels") {
          const kw = String(payload?.keyword || "").trim().toLowerCase()
          const channels = kw
            ? sampleChannels.filter((c) => `${c.title} ${c.group}`.toLowerCase().includes(kw))
            : sampleChannels
          return { channels, sourceErrors: [], fetchedAt: 1000 }
        }
        return []
      },
    },
    ui: {
      components: {},
      openDialog: (opts) => {
        openedDialog = opts
        return { close() {} }
      },
      registerTranslations: () => () => {},
      toast: { error() {}, success() {}, info() {}, warning() {} },
      confirm: async () => true,
    },
    navigation: { openPluginSettings: async () => {} },
    player: { playCustomStream: async () => {} },
  })

  // Managed sidebar page without inline search input or filter pills
  assert.ok(reg.page)
  assert.equal(reg.page.label, "电视直播")
  assert.equal(reg.page.icon, "tv")
  assert.equal(reg.page.layout, "tile-grid")
  assert.equal(reg.page.searchable, undefined)
  assert.equal(reg.page.filters, undefined)

  const pageRes = await reg.page.load({
    keyword: "",
    page: 1,
    pageSize: 40,
    filters: {},
    sort: "",
    signal: new AbortController().signal,
  })
  assert.deepEqual(
    pageRes.items.map((c) => c.id),
    ["c2", "c1", "c3"]
  )
  assert.equal(pageRes.filterOptions, undefined)

  await reg.page.toolbarActions[0].onClick()
  assert.equal(
    invokeCalls.some((call) => call.action === "getChannels" && call.payload?.forceRefresh === true),
    true
  )
  reg.page.toolbarActions[1].onClick()
  assert.equal(openedDialog?.title, "订阅源管理")

  // Managed Home section
  assert.equal(reg.homeSections.length, 1)
  assert.equal(reg.homeSections[0].layout, "tile-row")
  assert.equal(reg.homeSections[0].morePage, undefined)
  const homeItems = await reg.homeSections[0].load({ signal: new AbortController().signal })
  assert.deepEqual(
    homeItems.map((c) => c.id),
    ["c2", "c1", "c3"]
  )

  // Managed Search section
  assert.equal(reg.searchSections.length, 1)
  assert.equal(reg.searchSections[0].layout, "list")
  const searchRes = await reg.searchSections[0].search({
    keyword: "CCTV",
    page: 1,
    pageSize: 30,
    filters: { group: "" },
    sort: "",
    signal: new AbortController().signal,
  })
  assert.equal(searchRes.total, 2)
  assert.equal(searchRes.items.length, 2)
  assert.equal(searchRes.hasMore, false)
  assert.deepEqual(searchRes.filterOptions.group, [
    { value: "", label: "全部", count: 2 },
    { value: "央视", label: "央视", count: 2 },
  ])
})
