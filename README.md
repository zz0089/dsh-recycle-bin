# DSH 回收站 · dsh-recycle-bin

为 DeepSeek Harness 提供真正的会话回收站：把暂时不需要的会话移出侧栏，需要时可以恢复，超过保留期后自动清理。

同时支持 **官方桌面版** 和 **社区版 DSH NEXT**，两版的安装、设置和回收站数据相互隔离。

![version](https://img.shields.io/badge/version-1.3.3-2563eb)
![node](https://img.shields.io/badge/node-%3E%3D22-5fa04e?logo=node.js&logoColor=white)
![license](https://img.shields.io/badge/license-MIT-blue)

> 这是非官方社区插件，与 DeepSeek 官方没有隶属关系。它使用了 DSH 当前版本未公开承诺稳定的内部服务接口，升级宿主后如出现不兼容请提交 Issue。

## 功能

- **侧栏入口**：在「更多」下方、工作区上方显示「回收站」，打开即可管理已删除会话。
- **拖拽移入**：像 Windows 回收站一样，把左侧会话拖到「回收站」行上；悬停时整行高亮并提示，松手即移入。
- **右键菜单**：会话菜单提供「移入回收站」和红色「删除…」。永久删除前会弹出应用内确认框，取消不会删除任何内容。
- **恢复**：把会话放回原工作区；已释放会话的日志目录会移回原位，并恢复工作区登记与标题索引。
- **到期自动清理**：默认开启、默认保留 7 天；可选 3 天、7 天、30 天，或输入 1–3650 天的自定义期限。
- **立即管理**：支持立即扫描到期项目、彻底删除单个条目、清空回收站；危险操作均有二次确认。
- **状态准确**：对已打开但空闲、没有任务的会话会先安全释放再迁移，显示真实日志大小，不再误报「占用中 0 B」。
- **可靠的界面反馈**：成功提示为淡蓝底深蓝字，错误提示为淡红底深红字；颜色固定，不受主题或壁纸影响。
- **两版适配**：自动识别当前运行的是桌面版还是 DSH NEXT，使用宿主注入的数据目录，不混用两边数据。

## 环境与兼容性

| 宿主 | 数据目录 | 验证情况 |
|---|---|---|
| DeepSeek Harness 官方桌面版 | `~/.dsh` | 已适配并实测（`@deepseek-ai/dsh` 0.3.0-rc.5） |
| DSH NEXT 社区版桌面端 | `~/.dsh-next` | 已适配并实测（`@deepseek-ai/dsh` 0.3.0-rc.3） |

- 主要面向 Windows 桌面客户端开发与测试。
- 安装脚本和自动化测试需要 Node.js 22 或更高版本；DSH 自带的运行时也可以完成安装。
- 更新插件后，请**完全退出并重新打开对应客户端**，不要只刷新页面。

## 安装

先把仓库克隆到本地，然后在仓库根目录执行：

```powershell
git clone https://github.com/zz0089/dsh-recycle-bin dsh-recycle-bin
cd dsh-recycle-bin
node scripts/install.mjs
```

安装脚本会：

1. 把插件复制到对应版本的 `profiles/desktop/node_modules/dsh-recycle-bin`；如已有旧版，原目录另存为 `dsh-recycle-bin.backup`。
2. 在 `profiles/desktop/package.json` 的 `dsh.profile.bundles` 中追加 `dsh-recycle-bin`。
3. 在 `dependencies` 中记录本插件的本地路径，并备份原 profile 清单为 `package.json.dsh-recycle-bin.bak`。

可选参数：

```powershell
node scripts/install.mjs --only desktop  # 只安装到官方桌面版
node scripts/install.mjs --only next     # 只安装到社区版 DSH NEXT
node scripts/install.mjs --dry-run       # 只打印安装计划，不写入
```

安装前缀是 `~/.dsh`（Windows：`%USERPROFILE%\.dsh`）和 `~/.dsh-next`（Windows：`%USERPROFILE%\.dsh-next`）。安装器不修改你已有的 `cordis.patch.yml`、模型、提示词或其他插件。

安装完成后，完全退出并重开客户端，到「设置 → 回收站」或侧栏「回收站」确认可用。

## 使用

### 移入回收站

- **拖拽**：按住侧栏中的一个会话，拖到「更多」下方的「回收站」行，看到高亮提示后松手。
- **右键**：在侧栏会话上点右键，选择「移入回收站」。

### 恢复或彻底删除

1. 打开「设置 → 回收站」，或直接点击侧栏的「回收站」。
2. 点条目的「恢复」把会话放回原工作区。
3. 点「彻底删除」或页首的「清空回收站」，在确认界面再次确认。

### 在会话列表中直接删除

在侧栏会话上点右键，选择红色的「删除…」。确认框会显示会话标题和不可恢复提示；确认后会话被安全释放并永久清理，当前正在查看的空闲会话也可以删除。

如果会话确实正在运行任务，宿主不会允许强制释放；请先停止任务或稍后再试，避免破坏正在生成的日志。

### 保留期

- 默认：自动清理开启，保留 7 天。
- 预设：3 / 7 / 30 天；也可输入 1–3650 之间的整数作为自定义天数。
- 到期时间 = 移入时间 + 当前保留天数。缩短期限或重新开启自动删除后，过期条目会立即被处理。
- 插件启动约 10 秒后进行第一次检查，之后每小时检查一次；可在面板点「立即检查」。
- 关闭「到期自动清理」只暂停到期删除，不会删除已有回收站数据。

### 和内置「归档」的区别

| | 内置归档 | 本插件回收站 |
|---|---|---|
| 会话仍在工作区登记中 | 是，位于归档区 | 否，立即移出工作区 |
| 一键回到活动列表 | 取消归档 | 恢复到原工作区 |
| 自动到期删除 | 不支持 | 3 / 7 / 30 天或自定义 |
| 日志目录 | 保持在原位置 | 空闲会话释放后移入回收站目录 |

## 数据与安全边界

- 回收站数据位于 `~/.dsh/recycle-bin/` 或 `~/.dsh-next/recycle-bin/`，包括 `state.json`（清单）、`settings.json`（保留策略）和 `files/`（已释放会话的日志目录）。
- 移入时只处理当前 profile 的 `workspaceRegistry` 中登记的会话；不会扫描、抢占或删除未登记的孤立日志。
- **空闲且已附加的会话**：插件先请求宿主释放对应的空闲 Agent 与会话句柄，再把日志目录移动到回收站，并上报真实大小。
- **正在运行任务的会话**：不会强行移除生成中的文件；若确实无法安全释放，移入或彻底删除会被拒绝，原会话保持不动。
- **彻底删除的范围**：回收站条目及其日志目录、`storages/session_projcache/sessions/<会话ID>.json` 项目缓存、工作区引用、置顶/归档记录及回收站清单条目。
- **共享附件不盲目删除**：`attachments/` 与部分缓存是跨会话按内容去重共享的，无法只凭会话 ID 判断是否仅由该会话引用，因此插件不会删除这些共享对象，以免破坏其他会话的图片或文件。
- **用户工作区文件不会被删除**：回收站只管理 DSH 会话日志和插件自己的记录，不清理你的项目源码、生成文件或其他应用数据。
- 移入、移出等文件操作失败时会尽量回滚；`state.json` 损坏时会被隔离为 `state.json.corrupt-*`，不会静默覆盖。
- DSH 的重装、重置或升级如果重建了 profile，需要重新运行安装脚本。

## 卸载

1. 先在「设置 → 回收站」恢复所有想保留的会话。
2. 完全退出 DSH。
3. 用 `profiles/desktop/package.json.dsh-recycle-bin.bak` 恢复 profile 清单，或手动从 `dependencies` 和 `dsh.profile.bundles` 中移除 `dsh-recycle-bin`。
4. 删除 `profiles/desktop/node_modules/dsh-recycle-bin`。
5. 再决定是否保留 `~/.dsh/recycle-bin` 或 `~/.dsh-next/recycle-bin`。**回收站中仍有条目时不要直接删除该目录**，否则无法通过界面恢复，只能手动把 `files/<条目>/` 移回 `sessions/` 中对应工作区的目录。

更新插件时旧目录会保存在 `dsh-recycle-bin.backup`；确认新版正常后可自行删除备份。

## 故障排查

全新启动后，宿主日志应出现带版本号的一行：

```text
[dsh-recycle-bin] 回收站已启用 · v1.3.3 · 桌面版 · 数据目录 %USERPROFILE%\.dsh\recycle-bin · 每小时检查一次
```

社区版日志通常位于 `~/.dsh-next/logs/desktop-next.log`，启动行会标注「社区版（DSH NEXT）」。如果出现旧版错误或启动行不是 `v1.3.3`，说明运行中的进程仍加载着旧插件，请确认安装目录版本并完全退出重开。

提交问题时请附上客户端类型、DSH 版本、插件版本和相关的 `[dsh-recycle-bin]` 日志；**请先遮蔽会话标题、令牌、路径中的用户名等隐私信息**。

## 开发与测试

仓库只依赖 Node.js 内置模块，不需要安装第三方 npm 包。

```powershell
node --check lib/capture.js
node --check lib/core.js
node --check lib/index.js
node --check lib/client.js
node --check scripts/install.mjs
node test/core.test.mjs
```

目前有 **20 项自动化测试**，只使用系统临时目录和模拟宿主，不读取或修改真实会话。覆盖范围包括：

- 桌面版与社区版的目录识别、严格输入校验与路径穿越防护
- 移入、恢复、归档状态、置顶状态、彻底删除与清空
- 空闲会话释放、真实大小统计及恢复后再次操作
- Cordis 跟踪代理下仍能定位同一份真实 AgentRegistry 句柄表
- 真实标题解析、回滚、损坏元数据隔离
- 保留期重算、自动清理、调度器与运行中会话保护
- 通知颜色不依赖主题变量等界面回归约束

CI 配置位于 `.github/workflows/ci.yml`，在 Windows 上使用 Node.js 22 和 24 运行语法检查与测试。

## HTTP 接口

Web 客户端通过同源接口调用插件，路由注册在 DSH 当前的 `webServer` 上，不另开端口。请求/响应使用 JSON，格式为 `{ "ok": true, ... }` 或 `{ "ok": false, "code": "...", "error": "..." }`。

| 方法 | 路径 | 说明 |
|---|---|---|
| GET / HEAD | `/api/dsh-recycle-bin/state` | 设置、条目、占用统计和调度状态 |
| POST | `/api/dsh-recycle-bin/config` | 更新 `autoDelete` / `retentionDays` |
| POST | `/api/dsh-recycle-bin/trash` | 把会话移入回收站 `{ sessionId, title? }` |
| POST | `/api/dsh-recycle-bin/restore` | 从回收站恢复 `{ sessionId }` |
| POST | `/api/dsh-recycle-bin/delete` | 删除已释放条目 `{ sessionId }` |
| POST | `/api/dsh-recycle-bin/delete-now` | 安全释放空闲会话后彻底删除，供右键「删除…」使用 |
| POST | `/api/dsh-recycle-bin/empty` | 清空回收站 |
| POST | `/api/dsh-recycle-bin/sweep` | 立即检查并清理到期条目 |

这些接口用于插件自己的前端，不属于稳定的公开 API；版本升级时可能调整。

## 项目结构

```text
dsh-recycle-bin/
├─ .github/workflows/ci.yml  GitHub Actions：Windows 下 Node 22/24 语法检查与测试
├─ .editorconfig           编辑器格式约定
├─ .gitattributes          Git 文本换行约定
├─ .gitignore             忽略依赖、日志、本地环境等
├─ CHANGELOG.md            版本变更记录
├─ LICENSE                 MIT 许可证
├─ README.md               项目说明
├─ package.json            DSH bundle + web client 声明
├─ cordis.patch.yml        插入插件到 profile 的声明
├─ lib/
│  ├─ capture.js           捕获并规范化真实空闲会话句柄
│  ├─ core.js              回收站存储、恢复、清理和调度
│  ├─ index.js             宿主适配：profileContext、生命周期、HTTP 路由
│  └─ client.js            原生界面：侧栏入口、拖拽、菜单、面板和通知
├─ scripts/install.mjs     两版客户端安装器
└─ test/core.test.mjs      自动化测试
```

## 参与贡献

欢迎提交 Issue 和 Pull Request。修改后请先运行上面的语法检查与全部测试；涉及真实 DSH 的验证请使用**隔离的 `DSH_HOME` 和测试会话**，不要附带自己的真实会话文件或访问令牌。

## 许可证

[MIT](LICENSE)
