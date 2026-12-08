# AI 资讯（ai-news）

DeepSeek Harness 插件：把 [AIbase](https://www.aibase.com/zh/news)、[第一财经](https://www.yicai.com/) 与 [MIT Technology Review](https://www.technologyreview.com/) 的资讯抓到本地 SQLite，侧边栏里有面板可读，agent 也能通过 `ai_news` 工具读。

这是整个插件的**第一步**——采集与存储。第二步（用自然语言规则判断一条新闻有没有价值、对有价值的推送）还没有做，见文末。

## 它做什么

- **抓取**：直连两个站点自己前端调用的 JSON 接口（不是解析页面），拿到标题、摘要、正文、标签、作者、发布时间和原文链接。
- **落库**：去重写进 `$DSH_HOME/storages/ai_news.db`，标题/摘要/正文都能全文搜索。两个源共用一张表，用 `source` 列区分。
- **定时**：默认每 60 分钟抓一次，启动时如果距上次成功抓取超过一个间隔会补抓一次。
- **不漏抓的关键是水位线，不是频率**：每轮从第一页往下翻，翻到「整页都比库里最新一条还老」就停（前后留 2 小时重叠，捞源站重推的旧稿）。第一页覆盖 12.5 小时（第一财经）、7.4 小时（AIbase），所以一小时的间隔永远用不到第二页；机器关机几天回来，补抓轮会按缺口自动多翻几页（第一财经最多 50 页 ≈ 100 天，AIbase 最多 20 页）。
- **可读**：侧边栏面板浏览、筛选、搜索、收藏式的阅读视图，点标题跳原文。
- **可调用**：agent 用 `ai_news` 工具 `list` / `get` / `fetch` / `status`。

## 数据源

三个源都在「设置」里单独开关、单独选分类和抓取页数。

### AIbase

| 项 | 值 |
| --- | --- |
| 列表接口 | `GET https://app.chinaz.com/djflkdsoisknfoklsyhownfrlewfknoiaewf/ai/GetAiInfoList.aspx?flag=zh&type=1&page=1&pagesize=20` |
| 详情接口 | `GET .../ai/GetAiCommunityById.aspx?id=<Id>&flag=zh` |
| 文章页 | `https://www.aibase.com/zh/news/<Id>` |

- 返回的是裸 JSON 数组，需要带 `Referer: https://www.aibase.com/`，否则可能被拒。
- `addtime` 是不带时区的 `2026-12-04 16:32:20`，按北京时间（UTC+8）解析；详情接口里带 `+08:00`，两者一致。
- 列表里的 `summary` 就是正文 HTML，所以**一次列表请求就能拿到全文**；只有正文缺失时才补调详情接口。HTML 在写入时立刻转成纯文本，**库里只存纯文本**，不存 HTML。
- 分页：第 1 页到第 10 页（源站自己的上限），`pagesize` 最大 50。

默认只抓两类仍在更新的：**新闻资讯**（type=1）和 **AI 日报**（type=6）。模型动态、工具应用、API 这几类已停更，可在设置里打开。**视频**（type=4）不采集——它没有可读正文，判定规则无从下手，适配器会直接拒绝这个分类。

### 第一财经

| 项 | 值 |
| --- | --- |
| 列表接口 | `GET https://www.yicai.com/api/ajax/getlatest?page=1&pagesize=20` |
| 文章页 | `https://www.yicai.com/news/<id>.html` |

- 列表返回 JSON 数组，每行带 `NewsID`、`NewsTitle`、`NewsNotes`（摘要）、`NewsType`、`ChannelName`、`CreateDate`、`url`。
- `CreateDate` 是不带时区的 `2026-12-06T09:46:57`，按北京时间解析（不能直接 `Date.parse`，否则会被当成本地时间）。
- 列表**不带正文**，要另外抓文章页取 `<div id="multi-text">` 里的一段。
- 列表是混流的：同一页里混着视频（12/22）、图集（11）、直播（19）、专题（14）。这些页面没有正文容器，所以**只保留文章（10）**，其余类型在抓正文之前就被丢弃，既省请求也不会留下无法判定的空壳条目。
- 正文按 4 并发抓取。**抓过但没拿到正文的条目会自动重试**：每次运行重试一次，最多 3 次、两次之间至少隔 30 分钟；3 次都拿不到就判定源站本来就没有正文（例如整篇正文就是一张日历图），不再重复请求。面板上的「补抓正文」按钮会把库里所有缺正文的条目重新走一遍。
- 测试用的真实页面存档在 `fixtures/`。

### MIT Technology Review

| 项 | 值 |
| --- | --- |
| 订阅源 | `GET https://www.technologyreview.com/feed/`（标准 RSS 2.0） |
| 文章页 | `https://www.technologyreview.com/<年>/<月>/<日>/<id>/<slug>/` |

- 这是三个源里**唯一用标准 RSS 的**。前两个是站点自己的 JSON 接口，这个不是——它跑在 WordPress VIP 上，`/feed/` 是公开订阅源。
- **一次请求拿 10 篇全文**。RSS 的 `<content:encoded>` 放的是完整正文，不是摘要。注意别用 `<description>`——那是被截断的摘要，末尾带 `&#8230;`（省略号）。
- 代价是**不能回填历史**：`/feed/` 固定只放最近 10 条，翻页不存在。所以 `pagesToCatchUp` 对它恒返回 1，抓取页数设置在面板里对它不起作用。要历史数据只能走 `/wp-json/wp/v2/posts`（35,890 篇、359 页、无鉴权），当前没有接入。
- **正文比文章页略短**（同一篇 RSS 3,422 字符 vs 页面 4,595 字符），差的是图注和部分嵌入内容。以正文做规则判定够用，也省一次请求；要一字不差得再抓文章页。
- `<pubDate>` 是 RFC-822 带时区（`Fri, 04 Dec 2026 13:10:00 +0000`），和第一财经那种无时区格式不同，用 `parseRssTimestamp` 解析。
- 全英文，`lang` 标 `en`。发布时间换算成北京时间后集中在下午到凌晨。
- robots.txt 对 `GPTBot`、`ClaudeBot`、`CCBot`、`Bytespider` 等 AI 爬虫写了 `Disallow: /`，但对普通浏览器 UA 完全放行，实测无任何拦截、无限流。当前适配器用普通浏览器 UA。

## 安装

在「插件 → 添加插件」里选本地目录 `ai-news`，或在 profile 的 `package.json` 里加（路径换成你 clone 的位置）：

```json
"@local/ai-news": "link:/path/to/ai-news"
```

或者直接从 GitHub 装：

```bash
git clone https://github.com/jiahuishao/dsh-ai-news.git
```

并把它加进 `dsh.profile.bundles`。装好后侧边栏出现「AI 资讯」入口。

## 使用

面板是编辑式阅读界面：页头是 `News.` + Latest Stories + 当前日期和条数；来源导航右侧是抓取、补抓与「只看感兴趣」，选定来源后再出现该源的分类。列表工具栏可切「最新优先 / 最早优先」、按日期分组、舒适 / 紧凑两档密度；分页每次 50 条，最多 200 条。

每条新闻占一个文字块，不展示缩略图：第一行是时间、来源、分类和右侧星标，第二行标题（最多两行），第三行摘要（最多三行；没有摘要时用副标题，不编造内容），条目之间用 1px 细分割线。页面最大 1000px，列表和详情正文都占满页内宽度，窄窗口自动收窄并隐藏来源名。

### 感兴趣

每行右侧有一个星标，点一下记下「这条有意思」，再点一下取消。标记和**标记时间**一起存在 `news.interest_at` 里，不是单独的布尔列——时间才是以后做偏好分析的原料（按月份看关注点漂移、算某类新闻的命中率）。

- 顶部的「只看感兴趣」按钮把列表切到已标记的条目，按钮上带计数。
- 写入是幂等的：同一条再点一次不会刷新时间戳，第一次标记的时刻保留。
- 抓取不会覆盖标记：`updateRow` 的 SET 里没有 `interest_at`，源站刷新正文时读者的判断不受影响。
- 标记随行删除，不需要额外的清理逻辑。

`ai_news action=interests` 输出按来源、分类、标签、月份的计数，就是面板上「兴趣分布」看到的同一份数据。

### 给智能体的工具

`ai_news` 是本插件注册给 Agent 的工具，读写的就是面板看的同一份数据（代码在 `tool.js`，单独可测）。八个动作：

| action | 做什么 |
|---|---|
| `list` | 按时间倒序翻页，可用 `keyword` / `source` / `category` / `tag` / `sinceHours` / `interest` 过滤 |
| `get` | 取一篇的全文与元信息 |
| `tags` | 列出实际出现过的标签及计数，用来先发现标签再按标签筛 |
| `fetch` | 立刻抓一轮 |
| `backfill` | 补抓缺正文的文章 |
| `mark` | 标记 / 取消「感兴趣」 |
| `interests` | 兴趣分布的原始计数 |
| `status` | 库存、最近一次抓取、当前设置 |

`tag` 是**精确匹配**标签数组里的一项，不是对 JSON 文本做子串匹配——否则 `tag=A` 会命中每一条含 "AI" 的文章。`keyword` 则是子串匹配，`人工智能` 能找到 `人工智能芯片`。

Agent 侧：

```
ai_news action=list limit=20              # 最新 20 条
ai_news action=list source=yicai          # 只看第一财经
ai_news action=list source=mit            # 只看 MIT TR
ai_news action=tags sinceHours=72         # 最近三天出现过的标签
ai_news action=list tag=大模型             # 按标签精确筛
ai_news action=mark id=42                 # 标记 42 号
ai_news action=mark id=42 marked=false    # 取消标记
ai_news action=list interest=marked       # 只看标记过的
ai_news action=interests                  # 按来源/分类/标签/月份的计数
ai_news action=list keyword=OpenAI        # 全文搜
ai_news action=list source=aibase category=6   # 某个源的某个分类
ai_news action=get id=12                  # 读全文
ai_news action=fetch                      # 立刻抓一次
ai_news action=status                     # 库存与最近一次抓取情况
```

## 开发

```bash
cd ai-news
node --test store.test.js            # 存储层 28 项
node --test source.test.js           # AIbase 适配 27 项，全部离线
node --test source-yicai.test.js     # 第一财经适配，全部离线
node --test source-mit.test.js       # MIT TR 适配，用真实 RSS 存档离线跑
node --test single-flight.test.js    # 单飞锁（「一直抓取中」的回归）
node --test tool.test.js            # ai_news 工具，全部用桩，不碰磁盘
node --test *.test.js                # 一起跑
node smoke.mjs                       # 真实网络冒烟（会真的请求两个源）
```

代码分层：

- `store.js` —— SQLite。三张 STRICT 表：`news`、`settings`、`fetch_runs`；WAL、`busy_timeout`、`BEGIN IMMEDIATE` 事务；数据库文件权限 0600。
- `text.js` —— 两个源共用的文本工具：HTML 转纯文本、北京时间解析、读页面内联变量。
- `sources.js` —— 源注册表：源元数据、分类目录、按 id 分发到适配器。
- `source-aibase.js`、`source-yicai.js` —— 适配器。只负责「请求 → 归一化成记录」，不碰数据库，失败抛 `SourceError`。
- **保留**：库里不存 HTML。一年后清掉正文与摘要，只留标题、链接和发布时间（`body_state` 标为 `trimmed`）。清理跟着每轮抓取顺带跑。
- `tool.js` —— Agent 的 `ai_news` 工具。store 与两个回调由 Host 传入，所以整份定义可以脱离 DSH 跑测试；八个 action 的参数校验都在这里。
- `single-flight.js` —— 一次只跑一个抓取，面板读到的「运行中」由它维护。锁必须在启动任务**之前**填好槽位，否则一个同步跑完的任务会把已 resolve 的 promise 留在槽里，界面就永远停在「抓取中」。
- `index.js` —— Host 半。路由 `/dsh-news/api`、`ai_news` 工具、定时器、单飞抓取（逐源抓，一个源失败不影响另一个）。
- `client.js` —— 面板 UI（React，host 提供），样式只用 `--dsw-alias-*` 主题变量。

## 下一步：价值判定与推送

第二步要做的是：用户写一段自然语言规则（例如「只推 OpenAI、Anthropic 的模型发布，和融资超过 1 亿美元的新闻」），每条新抓到的新闻拿这段规则判一次，有价值的才推送。

落点上已经有位置：`index.js` 里抓取结束后的那段注释标了接入点，`store.js` 预留了按 `news` 表加列/加表做判定的空间（`value` 与 `rules`）。具体用「一次 LLM 调用打分」还是「规则编译成关键词/向量过滤」，等你定。

## 许可

MIT
