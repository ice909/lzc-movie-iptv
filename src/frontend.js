import { computed, defineComponent, h, onBeforeUnmount, onMounted, ref, watchEffect } from "vue"

let ctx

// Shared lightweight reactive state so home cards, search rows, and page tabs stay in sync.
const sharedChannels = ref([])
const sharedSources = ref([])
const sharedSourceErrors = ref([])
const sharedFetchedAt = ref(0)
const sharedFailedLogos = ref(new Set())
const sharedRefreshing = ref(false)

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
  sharedRefreshing.value = true
  try {
    const [result, subscriptions] = await Promise.all([
      ctx.plugin.invoke("getChannels", { forceRefresh }),
      ctx.plugin.invoke("listSubscriptions"),
    ])
    sharedChannels.value = result.channels || []
    sharedSourceErrors.value = result.sourceErrors || []
    sharedFetchedAt.value = result.fetchedAt || 0
    sharedSources.value = subscriptions || []
    return result
  } finally {
    sharedRefreshing.value = false
  }
}

async function toggleChannelFavorite(channel) {
  try {
    const result = await ctx.plugin.invoke("toggleFavorite", { channelId: channel.id })
    const nextFav = Boolean(result?.favorite)
    channel.favorite = nextFav
    sharedChannels.value = sharedChannels.value.map((item) =>
      item.id === channel.id ? { ...item, favorite: nextFav } : item
    )
    return nextFav
  } catch (reason) {
    ctx.ui.toast.error(reason?.message || String(reason))
    return channel.favorite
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

function openChannelsDialog(initialTab = "channels") {
  ctx.ui.openDialog({
    title: "电视直播",
    component: IptvManagerDialog,
    props: { initialTab },
  })
}

function formatUpdatedTime(ts) {
  if (!ts) return ""
  return new Date(ts).toLocaleString(undefined, {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  })
}

let forceNextPageLoad = false
const collectionRefreshers = new Set()

function trackCollectionRefresher(refreshFn) {
  if (typeof refreshFn !== "function") return
  onMounted(() => {
    collectionRefreshers.add(refreshFn)
  })
  onBeforeUnmount(() => {
    collectionRefreshers.delete(refreshFn)
  })
}

function notifyCollectionsUpdated() {
  for (const refreshFn of [...collectionRefreshers]) {
    refreshFn()
  }
}

async function refreshManagedCollections(forceRefresh = true) {
  if (sharedRefreshing.value) return
  if (collectionRefreshers.size > 0) {
    forceNextPageLoad = forceRefresh
    notifyCollectionsUpdated()
    return
  }
  try {
    await fetchChannelsState(forceRefresh)
    if (forceRefresh) {
      ctx.ui.toast.success(`已刷新，共 ${sharedChannels.value.length} 个频道`)
    }
  } catch (reason) {
    ctx.ui.toast.error(reason?.message || String(reason))
  }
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

    const favorite = ref(Boolean(props.item.favorite))
    watchEffect(() => {
      const matched = sharedChannels.value.find((ch) => ch.id === props.item.id)
      favorite.value = matched ? Boolean(matched.favorite) : Boolean(props.item.favorite)
    })

    async function handleFavorite(event) {
      event.stopPropagation()
      favorite.value = await toggleChannelFavorite(props.item)
    }

    return () => {
      const channel = props.item
      return h("div", { class: "iptv-tile-card" }, [
        h(ctx.ui.components.TileCard, {
          title: channel.title,
          subtitle: channel.group || channel.sourceName,
          imageUrl: channel.logo,
          imageFit: "contain",
          placeholder: "TV",
          playable: true,
          onPlay: () => playSingleChannel(channel),
        }),
        h(
          "button",
          {
            type: "button",
            class: ["iptv-tile-fav", favorite.value ? "is-active" : ""],
            title: favorite.value ? "取消收藏" : "收藏频道",
            "aria-label": favorite.value ? "取消收藏" : "收藏频道",
            onClick: handleFavorite,
          },
          favorite.value ? "★" : "☆"
        ),
      ])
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

    const favorite = ref(Boolean(props.item.favorite))
    watchEffect(() => {
      const matched = sharedChannels.value.find((ch) => ch.id === props.item.id)
      favorite.value = matched ? Boolean(matched.favorite) : Boolean(props.item.favorite)
    })

    async function handleFavorite(event) {
      event.stopPropagation()
      favorite.value = await toggleChannelFavorite(props.item)
    }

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
                variant: favorite.value ? "primary" : "text",
                onClick: handleFavorite,
              },
              { default: () => (favorite.value ? "★" : "☆") }
            ),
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

const ChannelsTab = defineComponent({
  name: "IptvChannelsTab",
  props: {
    onSwitchTab: { type: Function, default: undefined },
  },
  setup(props) {
    const keyword = ref("")
    const selectedGroup = ref("")
    const favoritesOnly = ref(false)
    const loading = ref(false)
    const error = ref("")

    async function load(forceRefresh = false) {
      loading.value = true
      error.value = ""
      try {
        await fetchChannelsState(forceRefresh)
        if (forceRefresh) {
          ctx.ui.toast.success("订阅已刷新")
        }
      } catch (reason) {
        error.value = reason?.message || String(reason)
        ctx.ui.toast.error(`频道加载失败：${error.value}`)
      } finally {
        loading.value = false
      }
    }

    const groups = computed(() =>
      [...new Set(sharedChannels.value.map((channel) => channel.group).filter(Boolean))].sort()
    )

    const visibleChannels = computed(() => {
      const query = keyword.value.trim().toLowerCase()
      return sharedChannels.value.filter((channel) => {
        if (selectedGroup.value && channel.group !== selectedGroup.value) return false
        if (favoritesOnly.value && !channel.favorite) return false
        return (
          !query ||
          `${channel.title} ${channel.group} ${channel.sourceName}`.toLowerCase().includes(query)
        )
      })
    })

    async function play(channel) {
      const list = visibleChannels.value
      const index = list.findIndex((item) => item.id === channel.id)
      await playChannels(list, index)
    }

    onMounted(() => {
      if (!sharedChannels.value.length) {
        void load(false)
      }
    })

    return () =>
      h("div", { class: "iptv-tab-panel" }, [
        h("section", { class: "iptv-controls" }, [
          h(ctx.ui.components.Input, {
            modelValue: keyword.value,
            placeholder: "搜索频道或分组",
            clearable: true,
            "onUpdate:modelValue": (value) => (keyword.value = value),
          }),
          h(ctx.ui.components.Select, {
            modelValue: selectedGroup.value,
            placeholder: "全部分组",
            options: [
              { label: "全部分组", value: "" },
              ...groups.value.map((group) => ({ label: group, value: group })),
            ],
            "onUpdate:modelValue": (value) => (selectedGroup.value = String(value)),
          }),
          h(
            ctx.ui.components.Button,
            {
              class: "iptv-favorites-button",
              variant: favoritesOnly.value ? "primary" : "default",
              onClick: () => (favoritesOnly.value = !favoritesOnly.value),
            },
            { default: () => "只看收藏" }
          ),
          h(
            ctx.ui.components.Button,
            {
              class: "iptv-favorites-button",
              loading: sharedRefreshing.value,
              onClick: () => load(true),
            },
            { default: () => "刷新订阅" }
          ),
          sharedFetchedAt.value
            ? h(
                "span",
                {
                  class: "iptv-updated",
                  title: new Date(sharedFetchedAt.value).toLocaleString(),
                },
                `更新 ${formatUpdatedTime(sharedFetchedAt.value)}`
              )
            : null,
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
        error.value ? h("div", { class: "iptv-error", role: "alert" }, error.value) : null,
        loading.value && !sharedChannels.value.length
          ? h("div", { class: "iptv-empty" }, "正在加载频道…")
          : !loading.value && !visibleChannels.value.length
            ? h(
                ctx.ui.components.EmptyState,
                {
                  title: sharedChannels.value.length
                    ? "没有匹配的频道"
                    : "暂无频道，请先在「订阅源」检查或添加 M3U 地址",
                },
                {
                  default: () =>
                    !sharedChannels.value.length
                      ? h(
                          ctx.ui.components.Button,
                          { size: "small", onClick: () => props.onSwitchTab?.("subscriptions") },
                          { default: () => "管理订阅源" }
                        )
                      : null,
                }
              )
            : h(
                "section",
                { class: "iptv-grid" },
                visibleChannels.value.map((channel) =>
                  h("article", { key: channel.id, class: "iptv-card" }, [
                    renderChannelLogo(channel),
                    h("div", { class: "iptv-card-info" }, [
                      h("strong", { title: channel.title }, channel.title),
                      h("small", `${channel.group} · ${channel.sourceName}`),
                    ]),
                    h("div", { class: "iptv-card-actions" }, [
                      h(
                        ctx.ui.components.Button,
                        {
                          size: "small",
                          variant: channel.favorite ? "primary" : "text",
                          onClick: () => toggleChannelFavorite(channel),
                        },
                        { default: () => (channel.favorite ? "★" : "☆") }
                      ),
                      h(
                        ctx.ui.components.Button,
                        {
                          size: "small",
                          variant: "primary",
                          onClick: () => play(channel),
                        },
                        { default: () => "播放" }
                      ),
                    ]),
                  ])
                )
              ),
        visibleChannels.value.length
          ? h("footer", { class: "iptv-footer" }, `共 ${visibleChannels.value.length} 个频道`)
          : null,
      ])
  },
})

const SubscriptionsTab = defineComponent({
  name: "IptvSubscriptionsTab",
  setup() {
    const sourceName = ref("")
    const sourceUrl = ref("")
    const submitting = ref(false)

    async function loadSubscriptions() {
      try {
        sharedSources.value = (await ctx.plugin.invoke("listSubscriptions")) || []
      } catch (reason) {
        ctx.ui.toast.error(reason?.message || String(reason))
      }
    }

    const refreshing = ref(false)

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
          h("span", { class: "iptv-source-list-title" }, `已添加订阅源 (${sharedSources.value.length})`),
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

const IptvManagerDialog = defineComponent({
  name: "IptvManagerDialog",
  props: {
    initialTab: { type: String, default: "channels" },
  },
  setup(props) {
    const activeTab = ref(props.initialTab)
    return () =>
      h("div", { class: "iptv-tab-panel" }, [
        h(ctx.ui.components.Tabs, {
          modelValue: activeTab.value,
          items: [
            { key: "channels", label: "全部频道" },
            { key: "subscriptions", label: "订阅源" },
          ],
          "onUpdate:modelValue": (value) => (activeTab.value = value),
        }),
        activeTab.value === "subscriptions"
          ? h(SubscriptionsTab)
          : h(ChannelsTab, { onSwitchTab: (tab) => (activeTab.value = tab) }),
      ])
  },
})

export default (pluginContext) => {
  ctx = pluginContext
  const unregisterTranslations = ctx.ui.registerTranslations({
    "zh-CN": { iptv: "电视直播" },
    "en-US": { iptv: "IPTV" },
  })

  function openSubscriptionsDialog() {
    ctx.ui.openDialog({
      title: "订阅源管理",
      component: SubscriptionsTab,
    })
  }

  async function loadChannelCollection({ page = 1, pageSize = 40 }) {
    const forceRefresh = forceNextPageLoad && page <= 1
    if (forceRefresh) {
      forceNextPageLoad = false
      sharedRefreshing.value = true
    }
    try {
      const result = await ctx.plugin.invoke(
        "getChannels",
        forceRefresh ? { forceRefresh: true } : undefined
      )
      const matchedAll = result.channels || []
      sharedChannels.value = matchedAll
      sharedSourceErrors.value = result.sourceErrors || []
      sharedFetchedAt.value = result.fetchedAt || 0
      if (forceRefresh) {
        ctx.ui.toast.success(`已刷新，共 ${matchedAll.length} 个频道`)
      }

      const ordered = [
        ...matchedAll.filter((channel) => channel.favorite),
        ...matchedAll.filter((channel) => !channel.favorite),
      ]
      const start = (page - 1) * pageSize
      const items = ordered.slice(start, start + pageSize)
      const notice = (result.sourceErrors || [])
        .map((item) => `${item.sourceName}：${item.message}`)
        .join("；")

      return {
        items,
        total: ordered.length,
        hasMore: start + items.length < ordered.length,
        ...(notice ? { notice } : {}),
      }
    } finally {
      if (forceRefresh) {
        sharedRefreshing.value = false
      }
    }
  }

  return {
    page: {
      label: "电视直播",
      title: "电视直播",
      icon: "tv",
      layout: "tile-grid",
      pageSize: 40,
      toolbarActions: [
        {
          label: "刷新订阅",
          onClick: () => refreshManagedCollections(true),
        },
        {
          label: "订阅源管理",
          onClick: () => openSubscriptionsDialog(),
        },
      ],
      itemKey: (channel) => channel.id,
      load: loadChannelCollection,
      itemComponent: HomeChannelCard,
      emptyText: "暂无匹配的直播频道",
      emptyAction: {
        label: "订阅源管理",
        onClick: () => openSubscriptionsDialog(),
      },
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
          const favorites = all.filter((channel) => channel.favorite)
          const others = all.filter((channel) => !channel.favorite)
          return [...favorites, ...others].slice(0, 12)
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
      forceNextPageLoad = false
      unregisterTranslations()
    },
  }
}
