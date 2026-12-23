import { computed, defineComponent, h, onBeforeUnmount, onMounted, ref, watch } from "vue"

let ctx

const PAGE_SIZE = 40

// Shared reactive state so the plugin page, home cards, search rows, and dialog stay in sync.
const sharedChannels = ref([])
const sharedSources = ref([])
const sharedSourceErrors = ref([])
const sharedFetchedAt = ref(0)
const sharedFailedLogos = ref(new Set())
const sharedLoading = ref(false)
const sharedRefreshing = ref(false)
const sharedError = ref("")
const sharedLoadedOnce = ref(false)

let fetchSeq = 0

function markLogoFailed(url) {
  if (!url || sharedFailedLogos.value.has(url)) return
  sharedFailedLogos.value = new Set([...sharedFailedLogos.value, url])
}

function renderChannelLogo(channel, className = "iptv-logo") {
  if (!channel?.logo || sharedFailedLogos.value.has(channel.logo)) {
    return h("div", { class: `${className} iptv-logo-empty` }, "TV")
  }
  return h("img", {
    class: className,
    src: channel.logo,
    alt: "",
    referrerpolicy: "no-referrer",
    onError: () => markLogoFailed(channel.logo),
  })
}

async function fetchChannelsState(forceRefresh = false) {
  const seq = ++fetchSeq
  if (forceRefresh) {
    sharedRefreshing.value = true
  } else if (!sharedChannels.value.length) {
    sharedLoading.value = true
  }
  try {
    const [channelsSettled, subsSettled] = await Promise.allSettled([
      ctx.plugin.invoke("getChannels", forceRefresh ? { forceRefresh: true } : undefined),
      ctx.plugin.invoke("listSubscriptions"),
    ])
    if (seq !== fetchSeq) {
      if (channelsSettled.status === "rejected") throw channelsSettled.reason
      return channelsSettled.value
    }

    if (subsSettled.status === "fulfilled") {
      sharedSources.value = subsSettled.value || []
    }

    if (channelsSettled.status === "rejected") {
      const reason = channelsSettled.reason
      sharedError.value = reason?.message || String(reason)
      sharedLoadedOnce.value = true
      if (subsSettled.status === "fulfilled") {
        const validSourceIds = new Set(sharedSources.value.map((item) => item.id))
        sharedChannels.value = sharedChannels.value.filter((ch) => validSourceIds.has(ch.sourceId))
        if (!sharedSources.value.length) {
          sharedSourceErrors.value = []
        }
      }
      throw reason
    }

    const result = channelsSettled.value || {}
    sharedChannels.value = result.channels || []
    sharedSourceErrors.value = result.sourceErrors || []
    sharedFetchedAt.value = result.fetchedAt || 0
    sharedError.value = ""
    sharedLoadedOnce.value = true
    return result
  } finally {
    if (seq === fetchSeq) {
      sharedLoading.value = false
      sharedRefreshing.value = false
    }
  }
}

async function playChannels(channels, index) {
  if (index < 0 || !channels.length) return
  const start = Math.max(0, index - 50)
  const items = channels.slice(start, start + 100).map((item) => ({
    id: item.id,
    title: item.title,
    url: item.url,
    ...(item.logo ? { logo: item.logo } : {}),
    isLive: true,
  }))
  try {
    await ctx.player.playCustomStream({ items, startIndex: index - start })
  } catch (reason) {
    ctx.ui.toast.error(reason?.message || String(reason))
  }
}

async function playSingleChannel(channel) {
  const list = sharedChannels.value.length ? sharedChannels.value : [channel]
  const index = list.findIndex((item) => item.id === channel.id)
  if (index >= 0) {
    await playChannels(list, index)
  } else {
    await playChannels([channel], 0)
  }
}

const collectionRefreshers = new Map()

function trackCollectionRefresher(refreshFn) {
  if (typeof refreshFn !== "function") return
  onMounted(() => {
    collectionRefreshers.set(refreshFn, (collectionRefreshers.get(refreshFn) || 0) + 1)
  })
  onBeforeUnmount(() => {
    const next = (collectionRefreshers.get(refreshFn) || 0) - 1
    if (next <= 0) {
      collectionRefreshers.delete(refreshFn)
    } else {
      collectionRefreshers.set(refreshFn, next)
    }
  })
}

function notifyCollectionsUpdated() {
  for (const refreshFn of [...collectionRefreshers.keys()]) {
    refreshFn()
  }
}

async function refreshAllChannels() {
  if (sharedRefreshing.value) return
  try {
    await fetchChannelsState(true)
    notifyCollectionsUpdated()
    ctx.ui.toast.success(`已刷新，共 ${sharedChannels.value.length} 个频道`)
  } catch (reason) {
    ctx.ui.toast.error(reason?.message || String(reason))
  }
}

function openSubscriptionsDialog() {
  ctx.ui.openDialog({
    title: "订阅源管理",
    component: SubscriptionsTab,
  })
}

const HomeChannelCard = defineComponent({
  name: "IptvHomeChannelCard",
  props: {
    item: { type: Object, required: true },
    index: { type: Number, default: 0 },
    mode: { type: String, default: "full" },
    isMobile: { type: Boolean, default: false },
    refresh: { type: Function, default: undefined },
  },
  setup(props) {
    trackCollectionRefresher(props.refresh)

    return () => {
      const channel = props.item
      return h(ctx.ui.components.TileCard, {
        title: channel.title,
        subtitle: channel.group || channel.sourceName,
        imageUrl: channel.logo,
        imageFit: "contain",
        placeholder: "TV",
        playable: true,
        onPlay: () => playSingleChannel(channel),
      })
    }
  },
})

const ChannelSearchRow = defineComponent({
  name: "IptvChannelSearchRow",
  props: {
    item: { type: Object, required: true },
    mode: { type: String, default: "full" },
    isMobile: { type: Boolean, default: false },
    refresh: { type: Function, default: undefined },
  },
  setup(props) {
    trackCollectionRefresher(props.refresh)

    return () => {
      const channel = props.item
      return h(
        "article",
        {
          class: ["iptv-card", props.isMobile ? "is-mobile" : ""],
        },
        [
          renderChannelLogo(channel, "iptv-logo"),
          h("div", { class: "iptv-card-info" }, [
            h("strong", { title: channel.title }, channel.title),
            h("small", `${channel.group} · ${channel.sourceName}`),
          ]),
          h("div", { class: "iptv-card-actions" }, [
            h(
              ctx.ui.components.Button,
              {
                size: "small",
                variant: "primary",
                onClick: () => playSingleChannel(channel),
              },
              { default: () => "播放" }
            ),
          ]),
        ]
      )
    }
  },
})

const IptvPage = defineComponent({
  name: "IptvPage",
  props: {
    isMobile: { type: Boolean, default: false },
  },
  setup(props) {
    const visibleCount = ref(PAGE_SIZE)
    const sentinelRef = ref(null)
    let observer = null

    const visibleChannels = computed(() => sharedChannels.value.slice(0, visibleCount.value))
    const hasMore = computed(() => visibleCount.value < sharedChannels.value.length)
    const noticeText = computed(() =>
      sharedSourceErrors.value.map((item) => `${item.sourceName}：${item.message}`).join("；")
    )

    function disconnectObserver() {
      if (observer) {
        observer.disconnect()
        observer = null
      }
    }

    function setupObserver() {
      disconnectObserver()
      if (typeof IntersectionObserver === "undefined" || !sentinelRef.value || !hasMore.value) {
        return
      }
      observer = new IntersectionObserver(
        (entries) => {
          if (entries.some((entry) => entry.isIntersecting)) {
            visibleCount.value = Math.min(
              sharedChannels.value.length,
              visibleCount.value + PAGE_SIZE
            )
          }
        },
        { rootMargin: "240px 0px" }
      )
      observer.observe(sentinelRef.value)
    }

    watch(sharedChannels, () => {
      visibleCount.value = PAGE_SIZE
    })

    watch([sentinelRef, hasMore, visibleCount], () => {
      setupObserver()
    })

    onMounted(() => {
      if (!sharedLoadedOnce.value && !sharedLoading.value && !sharedRefreshing.value) {
        void fetchChannelsState(false).catch(() => {})
      }
      setupObserver()
    })

    onBeforeUnmount(() => {
      disconnectObserver()
    })

    return () => {
      const isInitialLoading =
        (sharedLoading.value || (!sharedLoadedOnce.value && sharedRefreshing.value)) &&
        !sharedChannels.value.length

      if (isInitialLoading) {
        return h("div", { class: "iptv-page-state" }, [
          ctx.ui.components.Loading ? h(ctx.ui.components.Loading) : "正在加载频道…",
        ])
      }

      if (sharedError.value && !sharedChannels.value.length) {
        return h("div", { class: "iptv-page-state iptv-page-error", role: "alert" }, [
          h("span", sharedError.value),
          h("div", { class: "iptv-page-error-actions" }, [
            h(
              ctx.ui.components.Button,
              {
                size: "small",
                variant: "default",
                loading: sharedRefreshing.value,
                onClick: () => refreshAllChannels(),
              },
              { default: () => "重试" }
            ),
            h(
              ctx.ui.components.Button,
              {
                size: "small",
                variant: "primary",
                onClick: () => openSubscriptionsDialog(),
              },
              { default: () => "订阅源管理" }
            ),
          ]),
        ])
      }

      if (!sharedChannels.value.length) {
        return h(
          ctx.ui.components.EmptyState,
          { title: "暂无匹配的直播频道" },
          {
            default: () =>
              h(
                ctx.ui.components.Button,
                {
                  size: "small",
                  variant: "default",
                  onClick: () => openSubscriptionsDialog(),
                },
                { default: () => "订阅源管理" }
              ),
          }
        )
      }

      return h("div", { class: ["iptv-page", props.isMobile ? "is-mobile" : ""] }, [
        noticeText.value
          ? h("div", { class: "iptv-warning", role: "status" }, noticeText.value)
          : null,
        h(
          "div",
          { class: ["iptv-page-grid", props.isMobile ? "is-mobile" : ""] },
          visibleChannels.value.map((channel) =>
            h(ctx.ui.components.TileCard, {
              key: channel.id,
              title: channel.title,
              subtitle: channel.group || channel.sourceName,
              imageUrl: channel.logo,
              imageFit: "contain",
              placeholder: "TV",
              playable: true,
              onPlay: () => playSingleChannel(channel),
            })
          )
        ),
        hasMore.value
          ? h("div", { ref: sentinelRef, class: "iptv-sentinel", "aria-hidden": "true" })
          : null,
      ])
    }
  },
})

const SubscriptionsTab = defineComponent({
  name: "IptvSubscriptionsTab",
  setup() {
    const sourceName = ref("")
    const sourceUrl = ref("")
    const submitting = ref(false)
    const refreshing = ref(false)

    async function loadSubscriptions() {
      try {
        sharedSources.value = (await ctx.plugin.invoke("listSubscriptions")) || []
      } catch (reason) {
        ctx.ui.toast.error(reason?.message || String(reason))
      }
    }

    async function refreshSources() {
      if (refreshing.value) return
      refreshing.value = true
      try {
        await fetchChannelsState(true)
        notifyCollectionsUpdated()
        ctx.ui.toast.success(`已刷新，共 ${sharedChannels.value.length} 个频道`)
      } catch (reason) {
        ctx.ui.toast.error(reason?.message || String(reason))
      } finally {
        refreshing.value = false
      }
    }

    async function addSource() {
      if (!sourceUrl.value.trim()) return
      submitting.value = true
      try {
        await ctx.plugin.invoke("addSubscription", {
          name: sourceName.value,
          url: sourceUrl.value,
        })
        sourceName.value = ""
        sourceUrl.value = ""
        await fetchChannelsState(true)
        notifyCollectionsUpdated()
        ctx.ui.toast.success("订阅源已添加")
      } catch (reason) {
        notifyCollectionsUpdated()
        ctx.ui.toast.error(reason?.message || String(reason))
      } finally {
        submitting.value = false
      }
    }

    async function removeSource(source) {
      const confirmed = await ctx.ui.confirm({
        title: "移除订阅源",
        message: `确定移除「${source.name}」吗？`,
        confirmText: "移除",
      })
      if (!confirmed) return
      try {
        await ctx.plugin.invoke("removeSubscription", { sourceId: source.id })
        await fetchChannelsState(true)
        notifyCollectionsUpdated()
        ctx.ui.toast.success("订阅源已移除")
      } catch (reason) {
        notifyCollectionsUpdated()
        ctx.ui.toast.error(reason?.message || String(reason))
      }
    }

    onMounted(() => {
      if (!sharedSources.value.length) {
        void loadSubscriptions()
      }
    })

    return () =>
      h("div", { class: "iptv-tab-panel iptv-subs-dialog" }, [
        h("section", { class: "iptv-source-form" }, [
          h("div", { class: "iptv-form-stack" }, [
            h("div", { class: "iptv-form-url-row" }, [
              h(ctx.ui.components.Input, {
                modelValue: sourceUrl.value,
                placeholder: "粘贴 M3U 订阅地址（http/https）",
                clearable: true,
                "onUpdate:modelValue": (value) => (sourceUrl.value = value),
                onEnter: addSource,
              }),
              h(
                ctx.ui.components.Button,
                {
                  class: "iptv-add-source",
                  variant: "primary",
                  loading: submitting.value,
                  disabled: submitting.value || !sourceUrl.value.trim(),
                  onClick: addSource,
                },
                { default: () => "添加" }
              ),
            ]),
            h(ctx.ui.components.Input, {
              modelValue: sourceName.value,
              placeholder: "自定义名称（选填，留空自动命名）",
              clearable: true,
              "onUpdate:modelValue": (value) => (sourceName.value = value),
              onEnter: addSource,
            }),
          ]),
        ]),
        sharedSourceErrors.value.length
          ? h(
              "div",
              { class: "iptv-warning", role: "status" },
              sharedSourceErrors.value
                .map((item) => `${item.sourceName}：${item.message}`)
                .join("；")
            )
          : null,
        h("div", { class: "iptv-source-list-head" }, [
          h(
            "span",
            { class: "iptv-source-list-title" },
            `已添加订阅源 (${sharedSources.value.length})`
          ),
          h(
            ctx.ui.components.Button,
            {
              size: "small",
              variant: "text",
              loading: refreshing.value,
              disabled: refreshing.value || !sharedSources.value.length,
              onClick: refreshSources,
            },
            { default: () => "刷新频道" }
          ),
        ]),
        sharedSources.value.length
          ? h(
              "ul",
              { class: "iptv-source-list" },
              sharedSources.value.map((source) =>
                h("li", { key: source.id, class: "iptv-source-item" }, [
                  h("div", { class: "iptv-source-meta" }, [
                    h("strong", { title: source.name }, source.name),
                    h("small", { title: source.url }, source.url),
                  ]),
                  h(
                    ctx.ui.components.Button,
                    {
                      class: "iptv-remove-source",
                      size: "small",
                      variant: "text",
                      onClick: () => removeSource(source),
                    },
                    { default: () => "移除" }
                  ),
                ])
              )
            )
          : h(ctx.ui.components.EmptyState, { title: "暂无订阅源" }),
      ])
  },
})

export default (pluginContext) => {
  ctx = pluginContext
  const unregisterTranslations = ctx.ui.registerTranslations({
    "zh-CN": { iptv: "电视直播" },
    "en-US": { iptv: "IPTV" },
  })

  return {
    page: {
      label: "电视直播",
      title: "电视直播",
      icon: "tv",
      toolbarActions: [
        {
          label: "刷新订阅",
          onClick: () => refreshAllChannels(),
        },
        {
          label: "订阅源管理",
          onClick: () => openSubscriptionsDialog(),
        },
      ],
      component: IptvPage,
    },
    homeSections: [
      {
        id: "featured",
        label: "电视直播",
        layout: "tile-row",
        defaultOrder: 90,
        itemKey: (channel) => channel.id,
        async load() {
          const result = await ctx.plugin.invoke("getChannels")
          const all = result.channels || []
          sharedChannels.value = all
          sharedSourceErrors.value = result.sourceErrors || []
          sharedFetchedAt.value = result.fetchedAt || 0
          sharedError.value = ""
          sharedLoadedOnce.value = true
          return all.slice(0, 12)
        },
        itemComponent: HomeChannelCard,
      },
    ],
    searchSections: [
      {
        id: "iptv-search",
        label: "电视直播",
        layout: "list",
        order: 20,
        pageSize: 30,
        filters: [
          {
            key: "group",
            label: "",
            options: [{ value: "", label: "全部" }],
          },
        ],
        toolbarActions: [
          {
            label: "订阅源管理",
            onClick: () => openSubscriptionsDialog(),
          },
        ],
        itemKey: (channel) => channel.id,
        async search({ keyword, page, pageSize, filters }) {
          const result = await ctx.plugin.invoke("getChannels", { keyword })
          const matchedAll = result.channels || []
          const groupCounts = new Map()
          for (const channel of matchedAll) {
            const g = channel.group || "未分组"
            groupCounts.set(g, (groupCounts.get(g) || 0) + 1)
          }
          const activeGroup = filters.group || ""
          const filtered = activeGroup
            ? matchedAll.filter((channel) => (channel.group || "未分组") === activeGroup)
            : matchedAll
          const start = (page - 1) * pageSize
          const items = filtered.slice(start, start + pageSize)
          return {
            items,
            total: matchedAll.length,
            hasMore: start + items.length < filtered.length,
            filterOptions: {
              group: [
                { value: "", label: "全部", count: matchedAll.length },
                ...[...groupCounts.entries()]
                  .sort(([a], [b]) => a.localeCompare(b))
                  .map(([group, count]) => ({ value: group, label: group, count })),
              ],
            },
          }
        },
        itemComponent: ChannelSearchRow,
        emptyText: "没有匹配的直播频道",
        emptyAction: {
          label: "订阅源管理",
          onClick: () => openSubscriptionsDialog(),
        },
      },
    ],
    dispose() {
      collectionRefreshers.clear()
      unregisterTranslations()
    },
  }
}
