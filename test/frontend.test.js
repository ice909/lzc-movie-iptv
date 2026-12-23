import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { test } from "node:test"

const frontendCode = readFileSync(new URL("../src/frontend.js", import.meta.url), "utf8")

async function loadBuiltFrontend() {
  const lifecycle = {
    mounted: [],
    unmounted: [],
  }
  globalThis.__iptvTestLifecycle = lifecycle
  const vueStub = `
    export const ref = (value) => ({ value })
    export const computed = (fn) => ({ get value() { return fn() } })
    export const defineComponent = (def) => def
    export const h = (type, props, children) => ({ type, props, children })
    export const watch = () => {}
    export const onMounted = (fn) => { globalThis.__iptvTestLifecycle.mounted.push(fn) }
    export const onBeforeUnmount = (fn) => { globalThis.__iptvTestLifecycle.unmounted.push(fn) }
  `
  const b64Vue = Buffer.from(vueStub).toString("base64")
  const patched = frontendCode.replace(
    /from\s+["']vue["']/g,
    `from "data:text/javascript;base64,${b64Vue}"`
  )
  const b64Mod = Buffer.from(patched).toString("base64")
  const mod = await import(`data:text/javascript;base64,${b64Mod}`)
  return { mod, lifecycle }
}

function findNodes(vnode, predicate, acc = []) {
  if (!vnode || typeof vnode !== "object") return acc
  if (predicate(vnode)) acc.push(vnode)
  const children = vnode.children
  if (Array.isArray(children)) {
    for (const child of children) findNodes(child, predicate, acc)
  } else if (children && typeof children === "object") {
    for (const fn of Object.values(children)) {
      if (typeof fn === "function") findNodes(fn(), predicate, acc)
    }
  }
  return acc
}

test("removes favorite controls and auto-refreshes page & home sections when adding a subscription", async () => {
  const { mod, lifecycle } = await loadBuiltFrontend()
  assert.equal(typeof mod.default, "function")

  let openedDialog = null
  const invokeCalls = []
  let activeChannels = []
  const subscriptions = []
  const sampleChannels = [
    { id: "c1", title: "CCTV-1 综合", group: "央视", sourceId: "feed-new", sourceName: "cn", url: "https://a/1.m3u8" },
    { id: "c2", title: "CCTV-5 体育", group: "央视", sourceId: "feed-new", sourceName: "cn", url: "https://a/2.m3u8" },
    { id: "c3", title: "湖南卫视", group: "卫视", sourceId: "feed-new", sourceName: "cn", url: "https://a/3.m3u8" },
  ]

  const TileCard = { name: "TileCard" }
  const EmptyState = { name: "EmptyState" }
  const Button = { name: "Button" }
  const Input = { name: "Input" }
  const Loading = { name: "Loading" }

  const reg = await mod.default({
    plugin: {
      id: "iptv",
      async invoke(action, payload = {}) {
        invokeCalls.push({ action, payload })
        if (action === "getChannels") {
          const kw = String(payload?.keyword || "").trim().toLowerCase()
          const channels = kw
            ? activeChannels.filter((c) => `${c.title} ${c.group}`.toLowerCase().includes(kw))
            : activeChannels
          return { channels, sourceErrors: [], fetchedAt: 1000 }
        }
        if (action === "listSubscriptions") {
          return [...subscriptions]
        }
        if (action === "addSubscription") {
          const added = { id: "feed-new", name: payload.name || "cn", url: payload.url }
          subscriptions.unshift(added)
          activeChannels = sampleChannels
          return added
        }
        return []
      },
    },
    ui: {
      components: { TileCard, EmptyState, Button, Input, Loading },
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

  assert.ok(reg.page)
  assert.equal(reg.page.label, "电视直播")
  assert.equal(reg.page.icon, "tv")
  assert.equal(typeof reg.page.component?.setup, "function")

  // Mount page while channel list is initially empty
  const renderPage = reg.page.component.setup({ isMobile: false })
  while (lifecycle.mounted.length) lifecycle.mounted.shift()()
  await new Promise((r) => setTimeout(r, 0))

  const emptyTree = renderPage()
  assert.equal(emptyTree.type, EmptyState)

  // Open subscriptions dialog and add a subscription source
  reg.page.toolbarActions[1].onClick()
  assert.equal(openedDialog?.title, "订阅源管理")

  const renderSubs = openedDialog.component.setup({})
  while (lifecycle.mounted.length) lifecycle.mounted.shift()()
  const subsTree = renderSubs()
  const inputs = findNodes(subsTree, (n) => n.type === Input)
  inputs[0].props["onUpdate:modelValue"]("https://a/1.m3u8")
  const subsTreeAfterInput = renderSubs()
  const addButtons = findNodes(
    subsTreeAfterInput,
    (n) => n.type === Button && n.props?.class === "iptv-add-source"
  )
  assert.equal(addButtons.length, 1)
  await addButtons[0].props.onClick()

  // Page list automatically reflects newly added subscription channels
  const updatedTree = renderPage()
  const renderedTiles = findNodes(updatedTree, (n) => n.type === TileCard)
  assert.deepEqual(
    renderedTiles.map((n) => n.props.title),
    ["CCTV-1 综合", "CCTV-5 体育", "湖南卫视"]
  )

  const starNodes = findNodes(
    updatedTree,
    (n) => n.children === "★" || n.children === "☆" || n.props?.class?.includes?.("iptv-tile-fav")
  )
  assert.equal(starNodes.length, 0)

  // Home section preserves natural order & ref-counts refresh callbacks
  assert.equal(reg.homeSections.length, 1)
  const homeItems = await reg.homeSections[0].load({ signal: new AbortController().signal })
  assert.deepEqual(
    homeItems.map((c) => c.id),
    ["c1", "c2", "c3"]
  )

  let homeRefreshCount = 0
  const homeRefresh = () => {
    homeRefreshCount += 1
  }
  reg.homeSections[0].itemComponent.setup({ item: homeItems[0], refresh: homeRefresh })
  const firstUnmount = lifecycle.unmounted.pop()
  reg.homeSections[0].itemComponent.setup({ item: homeItems[1], refresh: homeRefresh })
  while (lifecycle.mounted.length) lifecycle.mounted.shift()()

  firstUnmount()
  await reg.page.toolbarActions[0].onClick()
  assert.equal(homeRefreshCount, 1)

  // Search section & row render without favorite button
  assert.equal(reg.searchSections.length, 1)
  const searchRes = await reg.searchSections[0].search({
    keyword: "CCTV",
    page: 1,
    pageSize: 30,
    filters: { group: "" },
    sort: "",
    signal: new AbortController().signal,
  })
  assert.equal(searchRes.total, 2)
  assert.deepEqual(searchRes.filterOptions.group, [
    { value: "", label: "全部", count: 2 },
    { value: "央视", label: "央视", count: 2 },
  ])

  const renderSearchRow = reg.searchSections[0].itemComponent.setup({
    item: homeItems[0],
    isMobile: false,
  })
  const searchRowTree = renderSearchRow()
  const rowButtons = findNodes(searchRowTree, (n) => n.type === Button)
  assert.equal(rowButtons.length, 1)
  assert.equal(rowButtons[0].children.default(), "播放")
})
