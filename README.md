# dsh-model-favorites（模型收藏）

给 DeepSeek Harness Web GUI 的**模型选择器**加上「收藏」：给常用模型点星标，收藏的模型在列表最上方单独成区、置顶显示，一键切换；同时把原来独立的「推理等级」滑块合并进同一个选择器，两个功能不再抢同一个槽位。

> 这是第三方插件。它通过覆盖 `conversation.input.model` 槽位（`priority: -2`）接管 composer 里的模型选择器，并在 Host 侧用 storage domain 持久化收藏。

## 功能

- **收藏置顶**：模型列表顶部新增「收藏」分区，按收藏顺序展示跨 provider 的收藏模型；点行即切换模型，点实心星即取消收藏。
- **任意模型可收藏**：每个 provider 分组里的模型行右侧都有独立星标按钮（空心 / 实心），收藏不会触发选模型。
- **跨 provider 收藏**：收藏项记录 `provider + model` 组合，收藏区显示 provider 名称小字，同一模型在不同 provider 下分别收藏。
- **推理等级内置**：选择器底部保留「推理等级」滑块（拖动实时预览、松开生效、←/→ 或 ↑/↓ 键盘切换、滚轮切换）；切换模型时自动沿用目标模型支持的档位，不支持则回退到默认档位。
- **选择器交互**：胶囊触发器显示「模型名 + 当前档位」；弹层向上展开、按视口夹紧、`Escape` / 外部点击 / 再点触发器关闭；关闭后焦点回到触发器；模型目录加载中 / 失败 / 为空都有状态与重试。
- **主题与中英双语**：颜色只用 `--dsw-alias-*` 主题 token，跟随亮暗色；界面文案跟随 Harness 语言（en / zh）。
- **Agent 工具**：Host 半注册 `model_favorites` 工具（`list` / `add` / `remove` / `clear` / `status`），Agent 也能读写同一份收藏，`status` 还给出存储与 API 诊断信息。

## 安装

仓库地址：<https://github.com/Khellendros97/dsh-better-model-selector>
包名为 `dsh-model-favorites`，零运行时依赖、无构建步骤（不含 `prepare` 脚本），安装时不需要 `allowBuilds` 构建授权。

### 方式一：直接从 GitHub 安装（推荐）

在 DSH 的 **插件** 页面点击 **添加插件**，填入以下任一地址后确认安装：

```
github:Khellendros97/dsh-better-model-selector
```

或在 DSH 会话里让 Agent 调用插件管理器：

```
plugin_manager  action=install_bundle
target=github:Khellendros97/dsh-better-model-selector
```

或使用 CLI（把 `desktop` 换成你的 profile 名）：

```sh
dsh plugin --profile desktop add github:Khellendros97/dsh-better-model-selector
```

需要锁定版本时可在后面加 tag 或完整 commit SHA，例如 `github:Khellendros97/dsh-better-model-selector#v1.0.0`。

### 方式二：用 Release tarball 安装（不依赖 git）

从 Releases 下载 `dsh-model-favorites-1.0.0.tgz` 后使用本地绝对路径安装，或直接给安装器 `.tgz` 下载地址：

```sh
dsh plugin --profile desktop add https://github.com/Khellendros97/dsh-better-model-selector/releases/download/v1.0.0/dsh-model-favorites-1.0.0.tgz
```

### 方式三：本地目录安装（开发调试）

在 DSH 会话里用插件管理器安装本目录的**绝对路径**：

```
plugin_manager  action=install_bundle
target=<本仓库在本机的绝对路径>
```

或以同等权限使用 CLI：

```
dsh plugin --profile desktop add <本仓库在本机的绝对路径>
```

以安装结果里的 `application` / `warnings` 为准；若报告 `restart-required`，重启 DeepSeek Harness 或刷新页面后再看模型选择器。

> **本地 link 安装**：通过本地目录绝对路径安装时 profile 记录的是 `link:<本目录>`，源码目录必须保留；移动或删除本目录后插件失效。通过 GitHub / tarball 安装则会把包复制进 profile 的 `node_modules`，不依赖源目录保留。
> **从本地 link 切换为 GitHub 安装**：先 `plugin_manager action=remove_bundle target=dsh-model-favorites`（或在 CLI 执行 `dsh plugin --profile desktop remove dsh-model-favorites`），再按方式一安装。已保存的收藏数据不会被删除。

## 使用

1. 打开任意会话，点 composer 左侧的模型胶囊（显示「模型名 + 档位」）。
2. 在任意模型行右侧点 ☆ → 变成 ★，该模型立即出现在列表顶部「收藏」分区。
3. 在「收藏」分区点某行 → 直接切换到该模型；点 ★ → 取消收藏。
4. 底部「推理等级」拖动滑块调整档位，松开即对下一次请求生效（运行中的步骤保持它开始时的选择）。

## 数据与权限

- 收藏数据由 Host 的 storage domain `model_favorites` 保存，JSON 后端默认落盘在
  `%USERPROFILE%\.dsh\storages\model_favorites.json`（macOS / Linux 为 `~/.dsh/storages/model_favorites.json`）。
- 只有一个全局记录：`{ favorites: [{ provider, model }], revision, updatedAt }`；`revision` 每次保存递增。
- Host 暴露同源接口 `POST /model-favorites/api/get` 与 `POST /model-favorites/api/save`，供本插件前端读写；接口通过 `webServer.register({ auth: 'required' })` 接入 DSH 的 Web 鉴权，未授权请求被 Host 拒绝，且不向其它来源开放。
- 单个会话的选择（provider / model / reasoningEffort）仍由官方模型选择链路保存，本插件不改写会话日志。

## 与其它模型选择器插件的关系

`conversation.input.model` 是 `single` 槽位，按注册 `priority` 数值**从小到大**取第一个生效的注册者：

| priority | 注册者 | 说明 |
| --- | --- | --- |
| -2 | 本插件 | 收藏 + 推理等级（接管） |
| -1 | `reasoning-slider` | 仅推理等级滑块 |
| 0 | 官方 `@deepseek-ai/dsh-client-ui-model-selection` | 官方选择器 |

因此本插件生效时 `reasoning-slider` 的 UI 会被覆盖（其推理能力已内置于本插件）；移除或禁用本插件后，`reasoning-slider` / 官方选择器会自动恢复，互不破坏。若两者都不想用，直接移除本 bundle 即可回到原状。

## 实现结构

```
dsh-model-favorites/
├── index.js            # Host 半：storage domain、/model-favorites/api 路由、model_favorites 工具
├── client.js           # Client 半：替换 conversation.input.model 槽位的选择器（收藏 + 推理滑块）
├── cordis.patch.yml    # bundle patch：插入 id=model-favorites 的 Loader 行
├── package.json        # dsh.bundle.patch + dsh.client（platform/immediately/inject）
├── locale/{en,zh}.json # 插件管理页展示的标题与描述
└── icon.svg            # 原创星形图标
```

- Client 半是 `window.__ModuleLoader__.load({ id, factory })` 形式的经典脚本，React / ReactDOM 从运行时模块表解析，无构建步骤、无第三方依赖。
- Host 半是零依赖 ESM；`storageDomain` 的记录 schema 用本地手写的 zod-like 校验对象（只实现 `parse`），因此不需要安装 zod。
- 收藏读取：进入会话时 `POST /model-favorites/api/get`；星标切换为乐观更新 + 串行保存，保存失败会回滚并提示。

### 给其它插件复用选择器

本插件在 `window.__DSH_MODEL_FAVORITES_UI_CHANNEL__` 上发布同一套选择器组件（收藏、推理等级、智能体团队开关一并复用），不要求另一个插件导入本包，也不依赖两个插件的加载顺序：

```js
// dsh-plan-detail 的用法示意；其它插件可从上面的 window channel 订阅
const Selector = host.Selector;
h(Selector, {
  sessionId,                 // 必填：要读取哪个会话的模型目录和团队投影
  selection: draft,          // 可选：null = 跟随当前模型；对象 = 受控草稿
  onSelect: setDraft,        // 可选：传入即进入受控模式，不写回会话模型目录
  locked: false,
});
```

- **不传 `onSelect`**：与主界面 composer 完全一致，选择直接写入共享模型目录与会话团队设置。
- **传入 `onSelect`**：组件只把 `{ provider, model, reasoningEffort? }` 交给调用方；用于「先选、批准时才提交」的草稿场景（`dsh-plan-detail` 的计划批准栏）。`selection` 为 `null` 时继续显示当前模型。
- 组件复用同一个 `ModelSeat`，因此 provider 分组、收藏加载/失败重试、推理档位与团队开关的可用性判断都和主界面一致。消费者未挂载时，`dsh-plan-detail` 会退回原生 `<select>`。

## 卸载

```
plugin_manager  action=remove_bundle
target=dsh-model-favorites
```

卸载后 profile 恢复原有模型选择器注册；已保存的 `model_favorites.json` 不会被自动删除，可在确认不再需要后手动清理。

## 验证状态与已知限制

本包已于 2026-11-10 安装进 `desktop` profile 并完成以下验证：

- **包清单 / 资源**：manifest、exports、files、locale `meta.title`/`meta.description`、icon 均为合法资源；静态检查器 `_verify/check.mjs --strict`：74 PASS / 1 WARN（启发式假阳性）/ 0 FAIL。
- **两端语法与契约**：`index.js` 与 `client.js` 语法检查通过；域名/表/记录 key、路由前缀与 `get|save`、响应结构 `{ok,value:{favorites,revision}}`、工具名在两端一致。
- **安装**：`plugin_manager install_bundle` 返回 `application: applied`；profile 的 `dsh.profile.bundles` 已包含 `dsh-model-favorites`，bundle 列表显示 `enabled: true, installed: true`（`source: link:…`）。
- **live Client 槽位**：`Slots.listSubTree(root=conversation.input.model)` 实时显示三个注册者，本插件 `priority: -2` → `active: true`，`reasoning-slider`(-1) 与官方选择器(0) 均 `active: false`（无需重启页面即通过 HMR 接管）。
- **Client 真实挂载**：Host `model_favorites action=status` 的 `apiRequests` 由 0 增长到 3（`lastApiAt` 有值），说明浏览器端组件已真实渲染并向 `POST /model-favorites/api/get` 发起同源请求（GET 在组件挂载后的 effect 中执行，本身即证明首次渲染提交成功）。
- **Host 存储端到端**：`action=add` → `~/.dsh/storages/model_favorites.json` 首次落盘 `revision: 1` 且记录结构正确 → `action=list` 读回一致 → `action=remove` → `revision: 2`、`favorites: []`（测试数据已复原）。
- **路由与鉴权**：未鉴权的外部 POST 访问 `/model-favorites/api/get|save` 返回 `403 {"ok":false,"error":{"code":"forbidden",…}}`（证明路由已注册、且只对同源已鉴权页面开放）；页面侧同源请求已到达 Host（`apiRequests` 递增）。受限于没有浏览器控制，浏览器内响应的状态码本身未直接观测，但该同源 `document.baseURI` + `credentials:'same-origin'` 模式与本 profile 内已正常工作多时的 `dsh-project-properties` 完全一致。

未验证 / 已知限制：

- 本会话**没有可用的浏览器控制**（桌面 GUI 需鉴权，browser-skill 未连接浏览器）：**像素布局、鼠标点击星标、拖拽滑块、Escape/焦点归还等交互未做自动化点击验证**，请在首次使用时按上文「使用」核对；如发现细节需要调整，改 `client.js` 后客户端会经 HMR 自动重载。
- 两点代码层建议（非阻塞）：① 收藏保存失败后，星标会保持禁用直到点错误行的「重试」（重新 GET）；② 菜单内部滚动会触发一次定位重算（列表很长时可能轻微掉帧）。
- 多窗口同时打开时，收藏以最后一次保存为准（后写覆盖），界面不会实时跨窗口同步。
- 收藏项在模型目录中暂时不可用（provider 未登录 / 模型被移除）时，不会显示在「收藏」分区，但记录会保留，恢复可用后重新出现。
