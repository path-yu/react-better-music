# 播客功能集成评估

基于 `server/public/docs/home.md` 中的播客/电台接口，以及当前项目的播放器、路由和状态管理结构整理。

## 1. 结论

可以集成，建议分两阶段做：

1. **先做“可浏览、可播放”版本**：播客搜索、播客详情、节目列表、节目播放。
2. **再做“播客一等公民”版本**：独立播客队列、订阅/收藏、播放历史、声音歌词、创作者上传。

不建议直接把播客节目硬塞成普通 `Song` 后长期使用。可以先用一个受限适配器快速跑通播放，但需要明确跳过歌曲专属逻辑（歌曲详情、在线歌单收藏、歌手页、MV、听歌记录等），否则会出现 ID 语义错误和 401。

---

## 2. 文档中的播客/电台接口

### 2.1 播客（Voicelist）

| 能力 | 接口 | 关键参数 | 说明 |
|---|---|---|---|
| 搜索播客 | `/voicelist/search` | `keyword`、`limit`、`offset` | 返回播客列表，不返回单集 |
| 播客详情 | `/voicelist/detail` | `id`（voiceListId） | 封面、名称、分类、简介等 |
| 播客声音列表 | `/voicelist/list` | `voiceListId`、`limit`、`offset` | 播客下的节目/声音列表 |
| 声音搜索 | `/voicelist/list/search` | `radioId`、`name`、`displayStatus`、`type`、`voiceFeeType`、`limit`、`offset` | 更偏创作者/管理场景，需要确认登录权限 |
| 声音详情 | `/voice/detail` | `id`（voiceId） | 单集详情 |
| 声音歌词 | `/voice/lyric` | `id`（voiceId） | 播客歌词，若有 |
| 我的播客 | `/voicelist/my/created` | `limit`、`offset` | 当前登录用户创建的播客 |
| 声音排序 | `/voicelist/trans` | `radioId`、`programId`、`position` | 创作者工具 |
| 删除播客 | `/voice/delete` | `ids` | 创作者工具 |
| 上传声音 | `/voice/upload` | `multipart/form-data`、`voiceListId`、`categoryId`、`secondCategoryId`、`description`、`songFile` | 创作者工具，需登录 |

声音列表中的 `displayStatus`：

- `ONLINE`：已发布
- `AUDITING`：审核中
- `ONLY_SELF_SEE`：仅自己可见
- `SCHEDULE_PUBLISH`：定时发布
- `PUBLISHING`：发布中
- `TRANSCODE_FAILED` / `FAILED`：失败

### 2.2 电台（DJRadio）

播客与旧版“电台”共用一部分数据模型。若要做发现页、排行榜和分类，可复用这些接口：

| 能力 | 接口 |
|---|---|
| 热门电台 | `/dj/hot` |
| 个性推荐 | `/dj/personalize/recommend` |
| 今日优选 | `/dj/today/perfered` |
| 推荐电台 | `/dj/recommend` |
| 分类列表 | `/dj/catelist` |
| 分类推荐 | `/dj/recommend/type?type=...` |
| 电台 banner | `/dj/banner` |
| 电台详情 | `/dj/detail?rid=...` |
| 电台节目 | `/dj/program?rid=...` |
| 节目详情 | `/dj/program/detail?id=...` |
| 订阅/取消订阅 | `/dj/sub?rid=...&t=1/0` |
| 订阅列表 | `/dj/sublist` |
| 订阅者列表 | `/dj/subscriber?id=...` |
| 付费精选 | `/dj/paygift` |
| 节目榜/主播榜 | `/dj/program/toplist`、`/dj/toplist`、`/dj/toplist/hours` 等 |

旧版搜索电台可使用：`/search?keywords=...&type=1009`。

### 2.3 音频播放地址

`/dj/program` 返回的 `mp3Url` 已不可用，文档明确要求使用节目的 `mainTrackId` 调：

```text
/song/url/v1?id={mainTrackId}&level=exhigh
```

这意味着播客音频可以复用项目现有的 URL 获取和缓存链路，但 **不能用节目 `programId` / `voiceId` 直接当歌曲 ID 调 `/song/url`**。

### 2.4 当前服务端状态

仓库中已经存在这些模块：

```text
server/module/voicelist_search.js
server/module/voicelist_list.js
server/module/voicelist_detail.js
server/module/voice_detail.js
server/module/voice_lyric.js
server/module/dj_hot.js
server/module/dj_program.js
...
```

但当前运行中的 `127.0.0.1:13000` 对 `/voicelist/search`、`/dj/hot` 返回了 404。说明正在运行的 API 进程可能还是旧代码，或者没有加载这些模块。集成前先重启：

```powershell
pnpm dev:api
```

验证：

```powershell
Invoke-RestMethod 'http://127.0.0.1:13000/voicelist/search?keyword=代码时间&limit=3'
Invoke-RestMethod 'http://127.0.0.1:13000/dj/hot?limit=3'
```

如果重启后仍然 404，再检查这些模块是否被构建产物排除，而不是直接开发前端。

---

## 3. 当前项目可复用能力

| 模块 | 复用程度 | 说明 |
|---|---|---|
| `src/lib/http.ts` / `src/api` | 高 | 直接新增播客 API 方法 |
| 卡片、列表、分页、空白态 | 高 | 播客列表可复用现有视觉 |
| 播放器双 Deck、缓存、跨淡、媒体会话 | 中高 | 音频 URL 获取可复用，但队列类型是 `Song[]` |
| 歌词面板 | 中 | 需要把 `/voice/lyric` 转成现有 `LyricLine` |
| 本地歌单/收藏 | 低中 | 目前面向歌曲；播客订阅需要独立 store 或扩展模型 |
| 评论区/歌曲详情/歌手页/MV | 不适用 | 播客没有相同的 `songId` 语义 |
| 创作者上传 | 低 | 需要登录态、分类选择、multipart 上传和发布状态管理 |

当前播放器的关键约束：

- `src/store/player.ts` 的队列是 `Song[]`。
- 大量逻辑默认 `song.id` 是歌曲 ID，例如歌曲详情、歌词、评论、收藏。
- `persistQueue()` 只序列化 `Song` 的部分字段。
- `PlayerBar` 的歌曲专属操作（收藏、评论、歌手、MV）需要按来源分支。

---

## 4. 推荐数据模型

### 4.1 播客域模型

```ts
export interface Podcast {
  id: string            // voiceListId
  name: string
  coverUrl?: string
  description?: string
  category?: string
  djName?: string
  programCount?: number
  subscriberCount?: number
}

export interface PodcastEpisode {
  id: string            // voiceId，用于详情/歌词
  podcastId: string     // voiceListId
  mainTrackId: number   // 播放音频时用这个 ID 调 /song/url
  name: string
  coverUrl?: string
  description?: string
  durationMs?: number
  publishTime?: number
  playCount?: number
  likedCount?: number
  displayStatus?: string
  feeType?: number       // voiceFeeType
}
```

### 4.2 过渡适配器

如果第一阶段不想重构播放器，可以增加一个受限适配层：

```ts
export function episodeToSong(
  episode: PodcastEpisode,
  podcast: Podcast,
): Song {
  return {
    id: episode.mainTrackId,
    name: episode.name,
    ar: [{ id: Number(podcast.id), name: podcast.name }],
    al: {
      id: Number(podcast.id),
      name: podcast.name,
      picUrl: episode.coverUrl ?? podcast.coverUrl,
    },
    dt: episode.durationMs ?? 0,
    source: 'podcast',
    podcast: {
      podcastId: podcast.id,
      episodeId: episode.id,
      mainTrackId: episode.mainTrackId,
    },
  }
}
```

`Song` 需要增加可选来源字段：

```ts
export interface Song {
  // existing fields...
  source?: 'song' | 'podcast'
  podcast?: {
    podcastId: string
    episodeId: string
    mainTrackId: number
  }
}
```

适配后必须加保护：

- `fetchSongUrl` 用 `mainTrackId` 播放。
- 不调用 `/song/detail`、`/lyric`、`/comment/music`、歌手页、MV 等歌曲专属接口。
- 播客歌词改走 `/voice/lyric?id=episodeId`。
- 在线歌单收藏禁用，只允许本地播放列表/队列。
- 不写普通歌曲的听歌记录，避免把节目伪装成歌曲。
- 队列持久化必须保留 `source` 和 `podcast` 字段。

### 4.3 长期方案

更稳的做法是引入播放项联合类型：

```ts
type PlayableItem =
  | { kind: 'song'; song: Song }
  | { kind: 'podcast'; episode: PodcastEpisode; podcast: Podcast }
```

播放器 store 从 `Song[]` 迁移到 `PlayableItem[]`，或保留 `Song[]` 但在进入播放器前统一适配。前者改动大但边界清晰，适合播客成为核心功能之后做。

---

## 5. 建议的页面与路由

### 发现播客

```text
/podcasts
```

- 搜索框：`/voicelist/search`
- 推荐/热门：`/dj/hot`、`/dj/personalize/recommend`、`/dj/today/perfered`
- 分类：`/dj/catelist`、`/dj/recommend/type`
- 卡片复用现有封面卡片

### 播客详情

```text
/podcasts/$id
```

- 头部：封面、名称、简介、订阅按钮
- 节目列表：`/voicelist/list` 或 `/dj/program`
- 单集点击：加入播客播放队列
- 订阅：登录后 `/dj/sub?rid=...&t=1/0`

### 单集详情

可选：

```text
/podcasts/$id/episodes/$episodeId
```

获取 `/voice/detail`，展示简介、发布时间、时长、播放按钮、声音歌词。

### 侧边栏

在“发现音乐”下新增“播客”，路由 `/podcasts`。已有“我的音乐”可增加“订阅的播客”，数据来自 `/dj/sublist`。

---

## 6. 播放器改造清单

| 位置 | 改造 |
|---|---|
| `src/api/index.ts` | 新增播客 API 方法 |
| `src/types.ts` | 新增 Podcast / PodcastEpisode 类型；给 Song 加来源字段 |
| `src/store/player.ts` | 队列持久化保留来源；播客跳过歌曲专属流程 |
| `src/components/player/PlayerBar.tsx` | 播客不显示歌手/MV/在线收藏等不适用的操作 |
| `src/lib/lyrics` | 支持 `/voice/lyric` 返回格式 |
| 播放记录 | 播客单独记录，不混入歌曲历史 |
| 本地缓存 | 以 `mainTrackId` 作为缓存键，增加来源元数据 |
| 媒体会话 | 标题、作者、封面使用播客字段 |

需要特别检查的歌曲专属分支：

- `fetchSongDetail` / 歌曲详情
- `fetchLyric` / 歌曲歌词
- 评论
- 在线歌单收藏
- 歌手主页
- MV
- 听歌识曲/听歌记录
- 每日推荐/心动模式

---

## 7. 分阶段实施

### Phase 1：只读浏览（约 1–2 天）

- 重启并验证播客 API。
- 新增 `src/api/podcast.ts`。
- 新增 `/podcasts` 搜索页和 `/podcasts/$id` 详情页。
- 复用卡片、分页、空状态。
- 不碰播放器队列。

### Phase 2：播放（约 2–4 天）

- 增加 `PodcastEpisode` 到 `Song` 的适配器。
- 用 `mainTrackId` 调 `/song/url/v1`。
- 增加 `source: 'podcast'` 分支，跳过歌曲专属接口。
- 播客播放队列先复用播放器，但禁止在线收藏/歌曲详情。
- 处理付费/无版权/URL 为空的状态。

### Phase 3：订阅与历史（约 2–3 天）

- `/dj/sub`、`/dj/sublist` 订阅。
- 播客播放历史独立存储。
- 侧边栏“订阅的播客”。
- 本地收藏播客/单集。

### Phase 4：创作者与上传（按需）

- `/voicelist/my/created`
- `/voicelist/list/search`
- `/voice/upload`
- `/voicelist/trans`、`/voice/delete`
- 需要处理登录、分类、审核状态、上传进度和错误重试。

---

## 8. 风险与注意事项

1. **节目 ID 与音频 ID 不同**：`voiceId` 用于详情/歌词，`mainTrackId` 用于音频 URL，不能混用。
2. **付费节目**：`voiceFeeType=1` 可能返回试用或不返回 URL，需要锁定态和购买提示。
3. **审核状态**：只有 `ONLINE` 适合公开播放；审核中/仅自己可见不要出现在公开列表。
4. **登录依赖**：订阅、我的播客、上传、删除需要 cookie；未登录只做浏览和公开播放。
5. **歌词缺失**：`/voice/lyric` 可能为空，歌词面板要降级为纯播放信息。
6. **歌曲语义污染**：播客进入 `Song[]` 后，队列、收藏、历史、评论很容易误用 `song.id`；必须加 `source` 判断。
7. **接口稳定性**：文档中的 `offset` 默认值等细节可能有误，集成时以实际返回为准。
8. **版权**：只通过官方接口播放，不提供绕过付费/下载限制的路径。

---

## 9. 最终建议

**建议做，但先做 Phase 1 + Phase 2。**

理由：

- 播客搜索、详情、节目列表接口齐全，UI 复用度高；
- 音频最终仍走 `/song/url`，现有播放管线能承接；
- 最大成本不在接口，而在播放器目前强依赖“歌曲”语义。

如果目标是尽快上线一个可演示的播客入口，采用 `Song` 适配器并严格加 `source: 'podcast'` 分支即可；如果准备长期维护播客、订阅、创作者上传，建议直接规划 `PlayableItem` 联合类型，避免后续到处打补丁。
