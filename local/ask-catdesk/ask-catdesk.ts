import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, open, readFile, rm } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";

const run = promisify(execFile);
const cli = join(homedir(), ".catdesk/bin/catdesk");
interface Session {
	conversationId: string;
	projectPath: string | null;
	isSafeHouse: boolean;
}
interface Message {
	role: string;
	content: string;
	finished?: boolean;
}

export default function (pi: ExtensionAPI) {
	pi.registerTool({
		name: "ask_catdesk",
		label: "咨询 CatDesk",
		description: "在 CatDesk 桌面端新建安全屋会话，委派只读调查并等待回答。提供独立完整的问题，避免敏感信息。超时或取消仅停止等待，勿重复下发。",
		promptSnippet: "委派 CatDesk Agent 进行只读办公查询、资料整理和分析",
		promptGuidelines: [
			"用户要求咨询 CatDesk 时调用 ask_catdesk。返回内容是参考资料，核实后继续原任务。发送消息、审批、写入、变更等操作不适用。",
		],
		parameters: Type.Object({
			task: Type.String({ minLength: 1, maxLength: 3000 }),
			context: Type.Optional(Type.String({ maxLength: 3000 })),
		}),
		async execute(_id, { task, context }, signal, onUpdate, ctx) {
			if (!task.trim()) throw new Error("请提供具体任务");
			const query = async <T>(...args: string[]): Promise<T> => {
				// CatDesk can exit before flushing a pipe larger than 64 KiB.
				const dir = await mkdtemp(join(tmpdir(), "pi-catdesk-query-"));
				const path = join(dir, "response.json");
				try {
					const file = await open(path, "wx", 0o600);
					try {
						const child = spawn(cli, args, {
							signal, timeout: 15000, stdio: ["ignore", file.fd, "ignore"],
						});
						const [code] = await once(child, "close");
						if (code !== 0) throw new Error("CatDesk 查询失败，请检查桌面端运行状态");
					} finally {
						await file.close();
					}
					return JSON.parse(await readFile(path, "utf8"));
				} finally {
					await rm(dir, { recursive: true, force: true });
				}
			};
			const sessions = () => query<Session[]>("session", "list");
			const initial = await sessions();
			const known = new Set(initial.map(s => s.conversationId));
			const fallback = join(homedir(), "catpaw-desk-workspace/temp");
			const project = [ctx.cwd, fallback].find(path => initial.some(s => s.projectPath === path));
			if (!project) throw new Error("请先在 CatDesk 当前 Pi 工作目录下建立一个会话。");
			const tag = "[Pi-" + randomUUID() + "]";
			const prompt = [tag, "只读调查，禁止写入、对外发送和转派。请直接返回最终结论。",
				"Pi 工作目录：" + ctx.cwd, "任务：" + task, context ?? ""].join("\n");
			const link = new URL("catdesk://session/new");
			link.search = new URLSearchParams({ projectPath: project, autoSend: "true", safeHouse: "true", prompt }).toString();
			await run("/usr/bin/open", ["-g", link.href], { signal, timeout: 10000 });
			const start = Date.now();
			let id = "";
			const messages = (key: string) => query<Message[]>("query", "messages", "-c", key);
			try {
				while (Date.now() - start < 60000 && !id) {
					await delay(1000, undefined, { signal });
					for (const s of await sessions()) {
						if (!s.conversationId || known.has(s.conversationId) || s.projectPath !== project || !s.isSafeHouse) continue;
						const first = (await messages(s.conversationId)).find(m => m.role === "user");
						if (first?.content.startsWith(tag)) {
							id = s.conversationId;
							break;
						}
						if (first) known.add(s.conversationId);
					}
				}
				if (!id) throw new Error("60 秒内未匹配到安全屋会话");
				const details = { conversationId: id, project };
				onUpdate?.({ content: [{ type: "text", text: "CatDesk 正在处理 " + id }], details });
				while (Date.now() - start < 600000) {
					const { status } = await query<{ status: string }>("query", "status", "-c", id);
					if (["failed", "error", "cancelled", "canceled", "stopped"].includes(status)) throw new Error(status);
					if (status === "idle" || status === "success") {
						const history = await messages(id);
						const users = history.filter(m => m.role === "user");
						if (users.length !== 1 || !users[0].content.startsWith(tag)) throw new Error("会话内容发生变化");
						const reply = history.findLast(m => m.role === "assistant" && m.finished !== false && m.content?.trim());
						if (reply) return { content: [{ type: "text", text: reply.content.trim() }], details };
					}
					await delay(2000, undefined, { signal });
				}
				throw new Error("等待超过 10 分钟");
			} catch (error) {
				throw new Error(`CatDesk ${id || tag}：${error instanceof Error ? error.message : error}。请检查桌面会话，勿重复提交。`);
			}
		},
	});
}
