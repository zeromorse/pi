# local/

个人工具脚本,与 pi 仓库的构建/发布无关,不参与 CI 与 npm scripts。

结构:一个组件一个文件夹;脚本内跨组件引用按 `$SCRIPT_DIR/../<组件>` 定位;组件详情见各自目录内的 README。

自研 pi 用户级 skill 本体放在这里,经 `~/.pi/agent/skills/<名称>` 符号链接暴露为全局技能(parallel-dispatch、blog-sync-local、pi-usage-reflection)。

| 组件 | 说明 | 文档 |
|---|---|---|
| `agent-router/` | Pi 后台工具 dispatch_agents 接收 codex、catdesk 两个可选任务字符串。每次一批，独立工作结束后自动续答。需启用对应 ask 工具。退出、切换或重载会停止等待，CatDesk 桌面任务可能继续。 | [源码](agent-router/agent-router.ts) |
| `ask-catdesk/` | Pi 经 macOS 会话链接委派 CatDesk 安全屋只读任务并回传。优先匹配已有会话的当前目录，备用 ~/catpaw-desk-workspace/temp。通过 ~/.pi/agent/extensions/ask-catdesk.ts 软链加载，修改后 /reload。取消仅停止等待。 | [源码](ask-catdesk/ask-catdesk.ts) |
| `ask-codex/` | Pi 只读咨询 Codex，自动回传最终回答。每轮 2 次，每日 5 次（北京时间，按尝试计）。通过 ~/.pi/agent/extensions/ask-codex.ts 软链加载，修改后 /reload。 | [源码](ask-codex/ask-codex.ts) |
| `blog-sync-local/` | 博文同步本地 skill(远程文章存档为 Markdown,英文转英中对照) | [SKILL.md](blog-sync-local/SKILL.md) |
| `btw-extension/` | /btw 侧问扩展(agent 忙碌时独立 LLM 回答,不进会话历史;替代原 core 实现,免除 upstream 合并冲突) | [README.md](btw-extension/README.md) |
| `caffeinebar/` | macOS 菜单栏防休眠开关(原生 Swift) | [README.md](caffeinebar/README.md) |
| `notes/` | 使用经验笔记(VSCode 中文标点分词等) | [vscode-word-separators.md](notes/vscode-word-separators.md) |
| `parallel-dispatch/` | 并行分发工作流 skill(tmux/VSCode/清单三路线) | [SKILL.md](parallel-dispatch/SKILL.md) |
| `parallel-dispatch-vscode/` | 并行分发 VSCode 扩展(一键分发子 session) | [README.md](parallel-dispatch-vscode/README.md) |
| `pi-dashboard/` | 多 pi 进程全局看板 + pid 注册表扩展 | [README.md](pi-dashboard/README.md) |
| `pi-notify/` | macOS 通知小工具(Swift,UNUserNotification) | [README.md](pi-notify/README.md) |
| `pi-pacer/` | pi 会话配速员(停滞检测 + RPC 复活) | [README.md](pi-pacer/README.md) |
| `pi-sync/` | 定时 fork 同步 + 条件重建 | [README.md](pi-sync/README.md) |
| `pi-usage-reflection/` | pi 使用反思 skill(会话复盘报告) + 每日定时脚本 | [README.md](pi-usage-reflection/README.md) |
| `piw/` | pi 重启循环 wrapper(让 `/restart` 在 tmux 外可用) | [README.md](piw/README.md) |
| `sp/` | 保存并推送:stage + pi 生成 commit message + push | [README.md](sp/README.md) |
| `timerbar/` | macOS 菜单栏倒计时器(默认 5 分钟,到点 pi-notify 通知) | [README.md](timerbar/README.md) |
