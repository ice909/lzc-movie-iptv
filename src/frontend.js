import { defineComponent, h, onMounted, ref } from "vue"
import { definePlugin } from "@lzc-movie/plugin-sdk/frontend"
import "./frontend.css"

function renderChannelLogo(channel, failedLogoUrls, className = "iptv-logo") {
  if (!channel.logo || failedLogoUrls.value.has(channel.logo)) {
    return h("div", { class: `${className} iptv-logo-empty` }, "TV")
  }
  return h("img", {
    class: className,
    src: channel.logo,
    alt: "",
    referrerpolicy: "no-referrer",
    onError: () => {
      failedLogoUrls.value = new Set([...failedLogoUrls.value, channel.logo])
    },
  })
}

async function playChannels(channels, index) {
  if (index < 0) return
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

async function openChannelPage() {
  try {
    await ctx.navigation.openPluginPage("channels", {}, ctx.plugin.id)
  } catch (reason) {
    ctx.ui.toast.error(reason?.message || String(reason))
  }
}

const ChannelPage = defineComponent({
  name: "IptvChannelPage",
  setup() {
    const channels = ref([])
    const failedLogoUrls = ref(new Set())
    const sources = ref([])
    const keyword = ref("")
    const selectedGroup = ref("")
    const favoritesOnly = ref(false)
    const sourceName = ref("")
    const sourceUrl = ref("")
    const loading = ref(false)
    const error = ref("")
    const sourceErrors = ref([])
    const fetchedAt = ref(0)

    async function load(forceRefresh = false) {
      loading.value = true
      error.value = ""
      try {
        const [result, subscriptions] = await Promise.all([
          ctx.plugin.invoke("getChannels", { forceRefresh }),
          ctx.plugin.invoke("listSubscriptions"),
        ])
        channels.value = result.channels
        sourceErrors.value = result.sourceErrors || []
        fetchedAt.value = result.fetchedAt
        sources.value = subscriptions
      } catch (reason) {
        error.value = reason?.message || String(reason)
        ctx.ui.toast.error(`频道加载失败：${error.value}`)
      } finally {
        loading.value = false
      }
    }

    async function addSource() {
      try {
        await ctx.plugin.invoke("addSubscription", {
          name: sourceName.value,
          url: sourceUrl.value,
        })
        sourceName.value = ""
        sourceUrl.value = ""
        await load(true)
        ctx.ui.toast.success("订阅源已添加")
      } catch (reason) {
        ctx.ui.toast.error(reason?.message || String(reason))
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
        await load(true)
      } catch (reason) {
        ctx.ui.toast.error(reason?.message || String(reason))
      }
    }

    const groups = () => [...new Set(channels.value.map((channel) => channel.group))].sort()
    const visibleChannels = () => {
      const query = keyword.value.trim().toLowerCase()
      return channels.value.filter((channel) => {
        if (selectedGroup.value && channel.group !== selectedGroup.value) return false
        if (favoritesOnly.value && !channel.favorite) return false
        return !query || `${channel.title} ${channel.group} ${channel.sourceName}`.toLowerCase().includes(query)
      })
    }

    async function toggleFavorite(channel) {
      try {
        const result = await ctx.plugin.invoke("toggleFavorite", { channelId: channel.id })
        channels.value = channels.value.map((item) =>
          item.id === channel.id ? { ...item, favorite: result.favorite } : item
        )
      } catch (reason) {
        ctx.ui.toast.error(reason?.message || String(reason))
      }
    }

    async function play(channel) {
      const list = visibleChannels()
      const index = list.findIndex((item) => item.id === channel.id)
      await playChannels(list, index)
    }

    onMounted(() => load())

    return () =>
      h("main", { class: "iptv-page" }, [
        h("header", { class: "iptv-header" }, [
          h("div", [
            h("h1", "电视直播"),
          ]),
          h(
            ctx.ui.components.Button,
            { loading: loading.value, onClick: () => load(true) },
            { default: () => "刷新订阅" }
          ),
        ]),
        h("section", { class: "iptv-source-form" }, [
          h("h2", "订阅源"),
          h("div", { class: "iptv-form-row" }, [
            h(ctx.ui.components.Input, {
              modelValue: sourceName.value,
              placeholder: "名称（可选）",
              "onUpdate:modelValue": (value) => (sourceName.value = value),
            }),
            h(ctx.ui.components.Input, {
              modelValue: sourceUrl.value,
              placeholder: "M3U 订阅地址",
              "onUpdate:modelValue": (value) => (sourceUrl.value = value),
            }),
            h(
              ctx.ui.components.Button,
              {
                class: "iptv-add-source",
                disabled: loading.value || !sourceUrl.value.trim(),
                onClick: addSource,
              },
              { default: () => "添加" }
            ),
          ]),
          h(
            "ul",
            { class: "iptv-source-list" },
            sources.value.map((source) =>
              h("li", { key: source.id }, [
                h("span", `${source.name} · ${source.url}`),
                h(
                  ctx.ui.components.Button,
                  { variant: "text", onClick: () => removeSource(source) },
                  { default: () => "移除" }
                ),
              ])
            )
          ),
        ]),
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
              ...groups().map((group) => ({ label: group, value: group })),
            ],
            "onUpdate:modelValue": (value) => (selectedGroup.value = value),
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
            "span",
            {
              class: "iptv-updated",
              title: fetchedAt.value ? new Date(fetchedAt.value).toLocaleString() : "",
            },
            fetchedAt.value
              ? `更新 ${new Date(fetchedAt.value).toLocaleString(undefined, {
                  month: "2-digit",
                  day: "2-digit",
                  hour: "2-digit",
                  minute: "2-digit",
                  hour12: false,
                })}`
              : ""
          ),
        ]),
        sourceErrors.value.length
          ? h(
              "div",
              { class: "iptv-warning", role: "status" },
              sourceErrors.value.map((item) => `${item.sourceName}：${item.message}`).join("；")
            )
          : null,
        error.value ? h("div", { class: "iptv-error", role: "alert" }, error.value) : null,
        loading.value && !channels.value.length
          ? h("div", { class: "iptv-empty" }, "正在加载频道…")
          : null,
        !loading.value && !channels.value.length
          ? h("div", { class: "iptv-empty" }, "暂无频道，请检查订阅源后刷新。")
          : null,
        h(
          "section",
          { class: "iptv-grid" },
          visibleChannels().map((channel) =>
            h("article", { key: channel.id, class: "iptv-card" }, [
              renderChannelLogo(channel, failedLogoUrls),
              h("div", { class: "iptv-card-info" }, [
                h("strong", { title: channel.title }, channel.title),
                h("small", `${channel.group} · ${channel.sourceName}`),
              ]),
              h(
                ctx.ui.components.Button,
                { variant: channel.favorite ? "primary" : "text", onClick: () => toggleFavorite(channel) },
                { default: () => (channel.favorite ? "★" : "☆") }
              ),
              h(
                ctx.ui.components.Button,
                { variant: "primary", onClick: () => play(channel) },
                { default: () => "播放" }
              ),
            ])
          )
        ),
        h("footer", { class: "iptv-footer" }, `共 ${visibleChannels().length} 个频道`),
      ])
  },
})

const HomeSection = defineComponent({
  name: "IptvHomeSection",
  props: { sectionId: { type: String, required: true } },
  setup(props) {
    const channels = ref([])
    const failedLogoUrls = ref(new Set())
    const loading = ref(true)
    const loadFailed = ref(false)

    async function load() {
      try {
        const result = await ctx.plugin.invoke("getChannels")
        channels.value = result.channels
      } catch {
        loadFailed.value = true
      } finally {
        loading.value = false
      }
    }

    const featuredChannels = () => {
      const favorites = channels.value.filter((channel) => channel.favorite)
      const others = channels.value.filter((channel) => !channel.favorite)
      return [...favorites, ...others].slice(0, 4)
    }

    async function play(channel) {
      const list = featuredChannels()
      await playChannels(list, list.findIndex((item) => item.id === channel.id))
    }

    onMounted(load)

    return () => {
      const featured = featuredChannels()
      return h(
        ctx.ui.components.Section,
        {
          class: "iptv-home-section",
          title: "电视直播",
          titleClickable: true,
          maskVariant: "landscape",
          scrollable: false,
          contentClass: "iptv-home-grid",
          contentGapClass: "gap-12px",
          "data-section-id": props.sectionId,
          onMore: openChannelPage,
        },
        {
          default: () =>
            featured.length
              ? featured.map((channel) =>
                  h(
                    "button",
                    {
                      key: channel.id,
                      type: "button",
                      class: "iptv-home-card",
                      title: `播放 ${channel.title}`,
                      onClick: () => play(channel),
                    },
                    [
                      h(
                        "span",
                        { class: "iptv-home-logo-frame" },
                        renderChannelLogo(channel, failedLogoUrls, "iptv-home-logo")
                      ),
                      h("span", { class: "iptv-home-card-info" }, [
                        h("strong", channel.title),
                      ]),
                    ]
                  )
                )
              : h(
                  "div",
                  { class: "iptv-home-empty", role: "status" },
                  loading.value
                    ? "正在加载频道…"
                    : loadFailed.value
                      ? "频道暂不可用，请进入电视直播页查看订阅状态"
                      : "暂无可展示频道"
                ),
        }
      )
    }
  },
})

let ctx

export default definePlugin((pluginContext) => {
  ctx = pluginContext
  const unregisterTranslations = ctx.ui.registerTranslations({
    "zh-CN": { iptv: "电视直播" },
    "en-US": { iptv: "IPTV" },
  })
  return {
    sidebarPages: [{ id: "channels", component: ChannelPage, label: "电视直播", icon: "pc-sidebar-movie" }],
    homeSections: [{ id: "featured", component: HomeSection, label: "电视直播", order: 90 }],
    dispose: unregisterTranslations,
  }
})
