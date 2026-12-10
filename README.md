# dsh-prompt-manager

DSH 提示词库插件：把你积累的常用提示词集中管理，在输入框工具行加一个「提示词」chip。启用某条提示词后，输入框照常输入，你的每条消息按该提示词处理（与「自动拆分」开关同构的启动机制）。

## 界面预览

| 输入框工具行 chip | 面板截图一 | 面板截图二 |
|---|---|---|
| ![输入框工具行 chip](docs/images/preview-chip.png) | ![提示词面板](docs/images/preview-panel-1.png) | ![提示词面板](docs/images/preview-panel-2.png) |

## 功能

- **输入框 chip**：输入框工具行出现「提示词」按钮，显示提示词数量。
- **两栏面板**：左栏是分类（含「全部」），右栏是该分类下的提示词；顶部搜索框可按名称/描述/内容过滤。
- **启用/停用**：选词模式点某条提示词即「启用」——chip 变为高亮的「提示词·<名称>」并带运行中圆点；再点一次（或面板顶部「停用」按钮）停用。**输入框不会被填入任何内容**，你照常打字。
- **生效机制**：启用期间提示词内容注入 system prompt，你的每条输入按提示词意图处理；编辑启用中的提示词即时生效；停用后下一条消息起不再注入。
- **双栏可维护**：管理模式下左栏可新建/重命名/删除分类（分类行内联 ✎/🗑 操作；仅空分类可删除，默认分类「常用」不可删），右栏可新建/编辑/删除提示词，新建时保存到左栏当前选中的分类。
- **会话命令**：`/prompt list` 按分类列出全部提示词（● 标记启用中）、`/prompt on <名称>` 启用、`/prompt off` 停用。
- **持久化**：数据存在 `<DSH_HOME>/dsh-prompt-manager.json`（默认 `~/.dsh/dsh-prompt-manager.json`），跨会话共享。首次使用自动生成 3 条示例提示词；旧版（无分类）数据自动迁移到「常用」分类。

## 安装（profile 本地安装）

```powershell
# 1. 复制本目录到 profile 的 node_modules
Copy-Item -Recurse .\dsh-prompt-manager "$env:USERPROFILE\.dsh\profiles\desktop\node_modules\dsh-prompt-manager"

# 2. 在 profile 的 package.json 里注册（两处）
#    dependencies 加：  "dsh-prompt-manager": "1.0.0"
#    dsh.profile.bundles 加："dsh-prompt-manager"

# 3. 重启 DSH 应用
```

## 设计说明

- **host 半边**（`index.js`）：注入 `webServer` + `connection` + `systemPrompt`。注册 `/plugins/prompt-manager` 路由（同源 Cookie 鉴权）：GET 列表 + 启用态，POST save/delete/saveCategory/deleteCategory/activate/deactivate；启用期间通过 `systemPrompt.section` 注入提示词内容（text 回调每次组装重新求值，编辑即时生效）。另注册 `/prompt` 命令。
- **client 半边**（`client.js`）：注入 `conversation.input.left` 槽位，渲染 chip 与两栏面板（左分类右提示词，两边都可维护）；不触碰输入框草稿；面板经 `createPortal` 挂到 `document.body`，fixed 定位锚在 chip 上方，明暗主题自适应。
- 无任何 npm 依赖，纯原生 Node/JS。

## License

MIT
