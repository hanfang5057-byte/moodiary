# 说一句日记 · Say a Line

说一句日记让个人 Agent 代用户记录生活。用户对小微明确说出记录请求，工具登录后即可追加文字日记，并支持连同图片、视频、音频和附件保存。用户打开小程序按日回看、预览图片视频、听音频或打开附件。正式域名已通过微信开发者工具登录、写入和回读验证，真实小微对话、多模态字段和真机验收待完成。

[项目仓库](https://github.com/hanfang5057-byte/moodiary) · 母版基线：[demo-project@v1.3.0](https://github.com/hanfang5057-byte/demo-project/tree/547554786a288c6d191aa85e16ca0857104d94d4)。

产品范围、Skyline 阅读体验、微信小微与服务端接口、数据交付及验收见 [开发文档](docs/development.md)。P0 的验证步骤、现有证据和阻塞项见 [P0 验证记录](docs/p0-verification.md)，P1 的交付物与平台事项见 [P1 验证记录](docs/p1-verification.md)，P2 的交付物、本地验证证据与真实环境阻塞见 [P2 验证记录](docs/p2-verification.md)，P3 见 [P3 验证记录](docs/p3-verification.md)，P4 见 [P4 验证记录](docs/p4-verification.md)。

## 本地开发

使用 [Node.js 指定版本](.node-version) 和 [Vite+ CLI](https://viteplus.dev/guide)。

```bash
vp install --frozen-lockfile
vp run verify
vp run verify:guardrails
vp run test:mutation
```

单独执行 `vp run build` 会清理并重建 `dist/`，不会执行迁移、上传或部署。阅读页面与 `append_entry` 工具需要构建期注入服务地址：

```bash
LITTLE_DAYS_API_BASE=https://moodiary.hakov.cn vp run build
```

构建时只注入 HTTPS 服务地址。未配置时，页面和工具会提示服务不可用。用微信开发者工具导入仓库根目录，当前配置为测试 AppID。修改源码后重新构建。不要在包内放置服务密钥或会话令牌。

## 目录与交付

| 源码                   | 产物                               | 约定                                                                                                                            |
| ---------------------- | ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `src/miniprogram/`     | `dist/miniprogram/`                | 主包保留 TypeScript，由微信开发者工具编译。Zod 在主包中生成一份，独立 Skill 按入口打包。WXSS 展开导入，其余静态资源按清单复制。 |
| `src/cloud-functions/` | `dist/makers/cloud-functions/`     | 仅 `api/` 中的生产 TypeScript 文件作为路由入口。业务模块放在同级 `modules/`，外部适配器放在 `adapters/`，按入口打包。           |
| `src/shared/`          | 主包内的 `shared/`，其余随入口打包 | 两端共享的纯逻辑与契约，不访问平台 API。                                                                                        |
| `src/db/migrations/`   | `dist/makers/src/db/migrations/`   | SQL 原样复制，单独交给迁移工具。                                                                                                |

Makers 关联 GitHub 的 `main`，根目录为仓库根，构建命令 `npm run build:makers`，静态输出只选 `dist/makers/public`。EO Makers 的 GitHub App 需获准访问该仓库才能接收推送。Makers 在构建前识别根目录 `cloud-functions/`，因此 Git 只跟踪该目录的空标记 `.little-days-generated`。构建时会清空此目录并写入云函数，不生成小程序。不要把整个 `dist/` 作为静态站点发布。云函数、迁移和小程序分别交付。当前冒烟验证在本地执行生成的入口，不能代替微信真机或 Makers 平台验收。

## P0 技术验证件（默认不注册）

- `pages/index/index`：P0 Skyline 长文样张，200 条记录、四档动态字号/行距、可切换横线、媒体独占块。默认入口已切到今天页。
- `pages/diag/index`：读取微信/基础库版本，调用账户映射与事务诊断接口。
- `skills/validation`：独立分包中的小微探针，提供 `probeRuntime`、`probeImage`、`probeAccount`，不读写日记。
- `api/p0/identity`：用微信登录 code 计算测试账户指纹，仅返回指纹和请求头名称。
- `api/p0/transaction`：通过 Makers Data API 调用 SQL 函数，验证提交、强制失败不改变已提交记录、回滚后的计数和清理。

两个云端诊断路由都要求测试环境变量 `P0_DIAGNOSTICS=true`，否则返回 404。迁移在 `src/db/migrations/0001_p0_tx_probe.sql`。这些接口不是生产契约，也不接受日记写入。

## P1 基础设施与契约

- 共享契约：`src/shared/contracts/` 定义会话、账户、追加、日历、按日读取、变化与搜索的 Zod Schema；`src/shared/errors.ts` 维护错误码、HTTP 状态与重试策略；`src/shared/datetime.ts` 维护日期、时间、版本与阅读/搜索排序规则；`src/shared/fixtures/p1.json` 是三端共用的成功与失败样例。
- 云端接口：`/api/v1/session`、`GET /api/v1/account`、`/api/v1/entries/append`、`/api/v1/days/month`、`/api/v1/days/read`、`/api/v1/days/changes`、`/api/v1/search`。入口只做装配、鉴权、校验与响应映射；业务规则位于 `src/cloud-functions/modules/`，数据库与微信适配器位于 `src/cloud-functions/adapters/`。
- 按文件名顺序执行 `src/db/migrations/`。0004 同时支持空库初始化后的安装和旧库升级。首次升级使旧会话失效，保留账户、日记与回执。重复部署保留新会话。发布前在隔离库验证迁移与配套云函数。
- 服务端配置 `WECHAT_APP_ID`、`WECHAT_APP_SECRET`、`MY_PG_URL`、`MY_PG_SECRET_KEY` 和 `P1_CURSOR_SECRET`，不提交到 Git。
- 读端基础：`src/miniprogram/theme.ts` 提供视觉变量与四档字号，`src/miniprogram/layout.ts` 计算状态栏、胶囊避让、底部安全区和内容高度，`src/miniprogram/components/page-shell/` 是 Skyline 导航外壳，已用于技术诊断页；`src/miniprogram/api-client.ts` 用共享 Schema 解析 P1 响应与错误。
- Skill 契约：`src/miniprogram/skills/journal/contract.ts` 使用共享 Schema 校验追加请求并映射服务端失败；P2 已在该目录注册 `append_entry`，见下节。

两端分别登录，服务端从会话确定账户，不信任请求中自报的身份。入口分工只约束官方客户端。有效用户令牌可调用本账户的接口，应当妥善保护。

发布读取接口前先顺序应用数据库迁移。账户概览聚合依赖 `0007_account_summary.sql`，日记读取和搜索依赖 `0008_read_snapshot.sql` 新增的 `p1_read_session`，在鉴权时取得账户已提交序号。后续翻页沿用原游标的快照。

## P2 今天与文字日记

- `pages/today/index` 是默认入口：会话日期与本机北京时间一致时直接读取 `days/read`，日期不一致时先用 `GET account` 确认，按账户日渲染条目并用同一阅读器向前/向后续载；`scroll-view` 仅保留一个纵向滚动容器，`entryId` 为稳定键。首次加载为骨架，空日、失败重试互斥；切日或重新进入时按本机保存的 `entryId + 视口偏移` 恢复位置，续载时保留锚点。
- 同日返回或前台轮询时只检查当日变化：`days/changes` 返回新增数量时显示「N 条新记录」并保持原位，点击后用新快照把第一条新增作为目标，不把内容直接拼到旧窗口末尾。轮询错误单独提示，不解除进行中的续载或刷新锁，恢复后只清除自身错误，空日同样显示。页面隐藏后停止轮询，跨日时重新读取账户当天。
- 阅读会话仅在前台复用：并发登录合并，返回前台时核对并复用其他页面续期后的有效令牌；过期或请求返回会话失效时有界重建，旧令牌迟到的文字与媒体任务不影响新连接，续期复用已下载媒体并恢复可重试状态；账号变化清空旧内容与媒体资源；重建阅读窗口时按保存位置恢复锚点；App 进入后台清空缓存，回到前台重新建立会话。
- `skills/journal` 只向模型提供 `append_entry`，成功回执包含归属日、条目标识和可选阅读路径，不返回历史内容。小微默认轻润色，只需提交正文。日期和时分分别默认使用服务端当前北京时间，历史空时间不回填；阅读端把非空时间显示为「记录于 HH:mm」，空时间显示「时间未记」。提交结果不明确时不声称成功。
- 失败回执在 `content` 中给出本次调用是否发送、错误码、原操作键（如有）和下一步动作；今天的成功回执带小程序阅读页链接。

- [正式域名与本地端到端结果](docs/p2-e2e.md) · [模拟器截图](docs/p2-session-e2e.jpg) · [真机待验项](docs/p2-verification.md)

## P3 回忆

从「回忆」按月份和日期查看第一段与记录数，点预览阅读当天全文。搜索提交后显示原文并突出命中词，进入详情定位到对应段落。返回时保留选日或搜索列表。回忆页在内存中保留最近三个月份的月历和选日预览，切回时先显示缓存，再按服务端数据刷新；月历与选日预览并行加载时核对选中日计数，冲突限次重读并同步标记，保证最终一致。切换账户、会话失效或卸载页面时清空缓存。「我的」提供账户概览、阅读偏好、小微使用指南、隐私与数据、帮助与反馈和关于；字号与横线偏好在今天和历史阅读中共用，并按账户保存在本机。

[P3 验证记录](docs/p3-verification.md)

## P4 多媒体

- 小微 `append_entry` 接受平台传入的 `image1`～`image9` 与 `file1`～`file9` 本地路径，最多 9 个附件；失败保留原操作键与重试信息，过期附件自动换上传键重传并保留追加操作键。
- 服务端新增 `POST /api/v1/media/upload` 与 `GET /api/v1/media/file`，通过强一致私有 Blob 存储媒体对象；真实文件类型与大小由服务端校验，按账户鉴权并在追加事务中绑定，未绑定过期项随上传机会式清理。迁移位于 `src/db/migrations/0006_media.sql`。
- 今天和详情页共用阅读器渲染图片、视频、音频和附件：近屏加载图片、多图显示顺序与余数、视频/图片原生预览、音频原位播放与倍速、PDF 原生打开。初始支持 JPEG、PNG、MP4、M4A、PDF，单文件 5 MB。
- 验证命令与真实环境待办见 [P4 验证记录](docs/p4-verification.md)。

协作约定见 [AGENTS.md](AGENTS.md)，母版设计取舍见 [DESIGN.md](DESIGN.md)。验证命令见 [package.json](package.json)，重要版本后可按需使用 [工程反思技能](.agents/skills/engineering-retrospective/SKILL.md)。
