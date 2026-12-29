# 小红书笔记采集服务

在项目根目录用 Node.js 22.13 或更新版本运行。服务使用 Node 内置 SQLite、Playwright Firefox 和原有 Excel 导出器。首次使用或从旧版升级请先查看[部署与登录排查](DEPLOY.md)，再打开[采集首页](http://127.0.0.1:8794/)和[巡查结果](http://127.0.0.1:8796/ai/)。

用运行服务的账号安装项目依赖后，Linux 先由管理员安装 Firefox 系统依赖，再以服务账号执行 `npm run browser:install` 和 `npm run doctor:login`。安装和启动都要使用相同的 `PLAYWRIGHT_BROWSERS_PATH` 配置。默认按显式环境变量、项目中与版本匹配的浏览器、Playwright 用户缓存的顺序选取浏览器。

数据库默认在 `data/notes.sqlite`，可用 `XHS_DATA_DIR` 指定目录，端口用 `PORT`。一个目录只运行一个服务进程。备份运行中的 SQLite 要使用一致性备份，不能单独复制正在写入的主文件。数据目录应仅限运行账号访问。

## 单页接口批量版

运行 `npm run start:api`，打开 [单页接口版](http://127.0.0.1:8795/)。默认数据库为 `data/direct/notes.sqlite`。不要将两套进程的 `XHS_DATA_DIR` 指向同一目录。两套进程不会共享登录态。此模式为实验功能。模拟响应验证通过，真实登录测试曾在笔记接口收到 HTTP 406。两种启动模式都使用 8796 端口提供巡查结果，请勿同时运行。

同一批使用一个小红书首页。短链只取得重定向地址，笔记、主评论和楼中楼以浏览器请求读取。无自动详情页回退。空闲回收后重新加载一次首页，用进程中的会话状态恢复。项目、任务、导出、预约和增量判断沿用下文流程。展开任务可看本页面序号、最近请求的阶段和状态、评论与回复请求次数及详情页导航计数。请求次数包括未成功的尝试。页面序号在重新启动浏览器后重置。

遇到 406、限流、验证或访问拒绝等，队列暂停并保留已经读取的数据。若显示网络故障或跨域受限，说明浏览器没有提供完整可读结果。登录成功只确认首页登录状态，不表示接口已接受请求。程序不会补造站点签名或自动切换到其他访问方式。

`node tests/direct-firefox.mjs` 在独立 Firefox 下拦截测试页面请求，以本地模拟响应核对双笔记的单页批量和数据库关联。

## 采集和导出

1. 打开页面后用小红书 App 扫码并在手机确认。所有项目共用这一会话，无需额外的第三方采集账号。程序通过登录页状态判断完成。点击退出会清除本服务的会话，影响所有使用者。二维码只留在内存。小红书登录态和页面保存的腾讯文档 Token 分别加密保存，在同一运行账号下重启会恢复。Windows 使用当前用户的 DPAPI，Unix 使用服务账号私有目录中的密钥。旧进程中仅存于内存的授权无法在退出后恢复。
2. 选择或新建项目，粘贴笔记分享内容，每行一条，一批最多 200 条。相同短链或相同直接笔记 ID 在批内去重。短链与长链可能在跳转后才确认为同一笔记。单队列串行读取，空闲约 15 秒释放采集浏览器，下一批用内存中的登录状态恢复。
3. 默认保存笔记和评论配图。取消勾选只留图片链接。下载仅限站点图片域名，不带浏览器登录凭据。每张最多 12 MiB，每篇最多保存 96 MiB，超限或取不到时保留链接和状态。保存的文件按 SHA256 去重。视频保留可用链接，不下载视频。
4. 在“最近采集任务”里展开明细，查看 JSON 或下载 Excel。标记为“已部分采集”的记录不要当作全量。已删除的评论只保留页面返回的占位内容。被拦截会暂停队列，限制解除后再手动继续。未分组且已结束的采集任务可归入已有项目，已绑定巡查范围的任务保留原分组。
5. 需要写腾讯文档时，点击“腾讯文档授权”，从[官方授权页](https://docs.qq.com/open/auth/mcp.html)获取 Token，仅在本服务页面填写。选择“写入腾讯文档”并确认。新建仅自己可见的在线表格，先核对权限，第一张写笔记，另建评论和有数据的图片表。两种导出都写图片链接，原图保存在本地库。每个任务成功写入一次。中断后先核对原表，结果不确定时服务不会自动再建一份。授权可由服务环境变量 `TDOCS_TOKEN` 提供，不要写入代码或命令行。

## 从 Excel 或腾讯文档批量导入

先在主界面选项目，再点击输入框旁的“从 Excel 导入”或“从腾讯文档导入”。项目列未选或某行的项目名称为空时，使用打开导入窗口时选中的项目。若该项目就是“未分组”，这些链接才进入未分组。

- Excel 可下载两列空白模板，填写“项目名称”和“笔记链接”。支持未加密 .xlsx、单列链接、无表头、切换工作表和重选列。工作簿最多 20 MiB，浏览器在本机读取文件，仅提交选中的两列。表格里一行放一条笔记链接。普通超链接按真实目标读取，公式不会执行。
- 腾讯文档需先配置有读取权限的 Token。粘贴在线表格分享链接，选择工作表，再选择项目名称列和笔记链接列。只读取普通工作表的单元格，不修改源表。支持富文本链接。最多读取 5001 行、256 列。
- 检查“第一行是表头”和前 3 条示例，点击“预览导入”。预览显示每个项目的数量、新建标记、重复数和错误原行号。未确认前不创建项目或采集任务。项目名称去除前后空格后按全名匹配。每个项目内按链接或直接笔记 ID 去重，跨项目保留。每次最多 5000 行数据，每 200 条拆成一个任务。
- 如有无效行，可更正后重新导入，也可以勾选跳过。点击“确认并开始采集”后，项目和任务一次性写入数据库。提交回执可切换到各项目查看进度。请求结果不明时先查任务列表，避免重复导入。

## 按项目巡查

点击“新建巡查计划”，填写判断标准、预约人，勾选一个或多个项目。默认选择当前项目。勾选“所选项目全部笔记”后，后续新增的笔记也会纳入。取消勾选可按项目挑选笔记。多个项目共用同一预约、同一套标准和同一个本轮任务 ID，同一笔记每轮只读取一次。每个项目都能查看整轮结果，表格按笔记列出所属项目。所有项目共用北京时间每天的 96 格，连续格组成一个窗口，每个窗口触发一轮。草稿不占位，点击“启用巡查计划”后才生效。冲突会拒绝整个预约。暂停释放时段。若启用时正处于选定窗口，可立即开始。服务停机期间已过去的窗口不追补。

按时巡查优先于普通队列，正在读取的单篇不被打断。窗口到期后，剩余笔记标为下轮继续，下一窗口从余下部分开始。巡查保存图片关联和链接，不重复下载整批配图。手动巡查只在没有预约占用时启动。任务列表保留每次抓取的快照，需根据实际频率安排磁盘空间。

平台网页可能需要重新加载完整评论分页。增量判断在数据库完成，按巡查、笔记 ID、评论 ID 判重，比较文本、回复关系、图片和显式删除标记。排序、点赞和图片地址查询参数改变不重复送评。缺页不推断删除。默认只评估建立基线后的变化，勾选“首次巡查包含已有评论”可将已有评论放入队列。

在首页点击“巡查结果”查看各轮结果，或在巡查计划和对应采集任务中点击“查看巡查结果”。关键词由本地匹配，模型判断需先在“模型配置”中设置。只有启用自动判断或手动执行时才会提交评论给模型。

## 共享登录与飞书

默认只监听 127.0.0.1，适用于单机或受信任的内网环境。服务本身不区分团队成员权限，预约人是显示名称。要让团队访问，需在受控反向代理上设置身份验证、HTTPS 和原始 Host 透传。不要把工作台或数据库裸露在公网。

- `XHS_TEAM_ORIGIN` 是受保护的工作台 HTTPS 站点根地址。所有获准访问工作台的人共用项目、采集账号和腾讯文档授权。
- `XHS_ASSIST_ORIGIN` 是独立的补登录 HTTPS 站点根地址。只转发 `/assist/` 及其子路径，禁止转发工作台其他路径和记录请求体。需要与工作台使用不同域名。
- `XHS_FEISHU_WEBHOOK` 是[飞书自定义群机器人](https://open.feishu.cn/document/client-docs/bot-v3/add-custom-bot?lang=zh-CN)地址。启用签名校验时另配 `XHS_FEISHU_SECRET`。通过受保护的进程配置注入，不要提交到仓库。没有配置就不会发消息。

任务需要补登录时，服务暂停采集并生成新二维码。如果配置了机器人，群里会收到十分钟内有效的补登录页链接。同一链接打开的是同一会话，一人扫码即可。页面轮询实际登录状态，登录后停止提供二维码。链接仅应发给有权为团队登录的人，勿转发。飞书接受通知不保证成员已读。无法收到通知时可直接回工作台。服务在执行采集时发现失效，空闲时不主动轮询小红书。

## 数据和接口

所有 POST 使用 JSON。查询返回 JSON，Excel、二维码和图片除外。地址相对工作台根路径。

| 接口 | 内容 |
|---|---|
| GET /api/status、POST /api/login、GET /api/qr.png | 共享登录状态与 loginIssue 诊断、开始登录、取当前二维码 |
| POST /api/logout、POST /api/resume | 退出共享登录、解除队列暂停 |
| GET /api/events?after=0 | 登录及通知事件，用 event_id 继续读取 |
| GET /api/projects、POST /api/projects | 项目列表、用 name 创建项目 |
| GET /api/projects/{id}/notes | 项目可选笔记 |
| POST /api/tasks | 提交 projectId、links 字符串数组及可选 saveImages，返回 task_id |
| GET /api/import/template.xlsx | 下载空白导入模板 |
| POST /api/import/tencent/sheets、POST /api/import/tencent/rows | 传 url 获取工作表，传 url 与 sheetId 获取其中的文本和链接 |
| POST /api/import/preview、POST /api/import/commit | 传 source（excel 或 tencent）、projectId 和 rows（每行有 line、project、link）。提交时另传 confirm、saveImages、skipInvalid |
| GET /api/tasks?project={id} | 最近 30 个任务 |
| GET /api/tasks/{id}、GET /api/tasks/{id}/data | 进度、含楼中楼的任务数据 |
| POST /api/tasks/{id}/project | 用 projectId 归类未分组任务 |
| GET /api/tasks/{id}/excel、POST /api/tasks/{id}/tencent | Excel、明确传 confirm 为 true 新建腾讯表格 |
| GET /api/captures/{id}、GET /api/images/{id} | 单次采集快照、已保存的配图 |
| GET /api/reservations、GET /api/plans | 已占用的时段、巡查列表 |
| POST /api/plans | projectIds 数组（兼容单个 projectId）、prompt、owner、slots、enabled、includeExisting，itemIds 省略或为 null 表示所选项目全部笔记。格子从 0 到 95，36 表示 09:00 |
| POST /api/plans/{id}/enable、POST /api/plans/{id}/run | 设置 enabled 布尔值、手动执行一次 |
| GET /api/reviews?state=pending&after=0 | 最多 50 条，含判断标准、笔记上下文、上级原文和变更类型，按 review_id 继续 |
| POST /api/reviews/{id} | decision 取 pass、flag、uncertain，附 reason 和 evaluator。每条只接受一次 |
| GET /api/alerts?after=0 | 按 alert_id 拉取待通知的问题评论，消费方保存游标 |

主关系为 projects → project_tasks → tasks → items → notes。一次采集由 capture_id 标识，评论唯一键为 capture_id 和 comment_id。kind 为 comment 或 reply，root_id 指向所在主评论，parent_id 保留直接回复对象。看不到上级时保留原 ID，不猜测。images.comment_id 为空代表笔记配图，非空代表具体主评论或楼中楼的配图。details 列包含结构化扩展字段。

```sql
SELECT project_id, task_id, note_id, blogger, title, comment_id, kind,
       root_id, parent_id, author, content, parent_content, deleted
FROM ai_comments
WHERE task_id = ?
ORDER BY capture_id, root_id, kind, comment_id;
```

多项目巡查以 plan_projects 保存项目范围，run_item_projects 保存每一轮的笔记归属。查询跨项目数据请使用 item_projects 或 ai_comments.project_ids 的 JSON 数组，单值 project_id 只兼容旧接口。ai_comments 展开每个条目的最新快照，跨轮次查询要按任务过滤。尚无评论的笔记直接查 latest。SQLite 中不保留输入链接的敏感查询参数，重启后原链接若依赖临时授权参数，可能需要重新提交有效的分享链接。

## 本地验证

`npm run test:service` 运行数据库、队列、分组、预约、增量识别及模拟接口测试。`node tests/service-firefox.mjs` 使用专用无界面 Firefox 和模拟站点响应检查扫码页、批量读取、回复展开和预约表。另运行 `node tests/import-firefox.mjs` 可用本地数据验证 Excel、腾讯文档选列和多项目巡查界面。均无需连接真实群、腾讯文档或模型。
