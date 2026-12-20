import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";

// Atomic slot creation shares the daily limit across concurrent Pi processes.
async function reserveCall() {
	const day = new Date().toLocaleDateString("sv-SE", { timeZone: "Asia/Shanghai" });
	const dir = join(homedir(), ".pi", "agent", "ask-codex-usage", day);
	await mkdir(dir, { recursive: true, mode: 0o700 });
	for (let slot = 1; slot <= 5; slot++) {
		try {
			await mkdir(join(dir, String(slot)));
			return slot;
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
		}
	}
	throw new Error("ask_codex 今日已达到 5 次调用上限。请自行处理。");
}

export default function (pi: ExtensionAPI) {
	let calls = 0;
	pi.on("before_agent_start", () => { calls = 0; });
	pi.registerTool({
		name: "ask_codex",
		label: "咨询 Codex",
		description: "请求 Codex 在当前项目中只读分析，返回最终回答。每次独立会话，需提供必要背景。每轮最多 2 次，每日共 5 次。",
		promptSnippet: "咨询 Codex 进行复杂推理、方案权衡或独立审查",
		promptGuidelines: [
			"用户明确要求咨询 Codex 时调用 ask_codex。复杂决策或两次排查未果时可主动调用。常规任务自行完成。只提供必要信息，排除凭证及敏感数据。核实回答后继续原任务。",
		],
		parameters: Type.Object({
			task: Type.String({ minLength: 1, maxLength: 4000 }),
			context: Type.Optional(Type.String({ maxLength: 12000 })),
		}),
		async execute(_id, { task, context }, signal, onUpdate, ctx) {
			signal?.throwIfAborted();
			if (!task.trim()) throw new Error("请提供具体问题。");
			if (calls >= 2) throw new Error("本轮已调用 ask_codex 两次，请自行处理。");
			calls++;
			const dir = await mkdtemp(join(tmpdir(), "pi-ask-codex-"));
			try {
				const output = join(dir, "answer.txt");
				const bundled = "/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex";
				const slot = await reserveCall();
				onUpdate?.({ content: [{ type: "text", text: "正在咨询 Codex…" }], details: { slot } });
				const args = [
					"exec", "--ephemeral", "--no-subagents", "--ignore-user-config", "--skip-git-repo-check",
					"--sandbox", "read-only", "--output-last-message", output, "-",
				];
				await new Promise<void>((resolve, reject) => {
					const child = execFile(existsSync(bundled) ? bundled : "codex", args, {
						cwd: ctx.cwd, signal, timeout: 600000, killSignal: "SIGKILL", maxBuffer: 8 * 1024 * 1024,
					}, (error, _stdout, stderr) => {
						if (!error) return resolve();
						if (signal?.aborted) return reject(signal.reason);
						const reason = error.killed ? "超时或输出超限" : error.code;
						const diagnostic = stderr.split("\n").filter(line => /^ERROR:/i.test(line)).at(-1);
						reject(new Error(`Codex 执行失败 (${reason}) ${diagnostic?.slice(0, 300) ?? "请检查 codex login status 和网络连接"}`));
					});
					child.stdin?.on("error", reject);
					child.stdin?.end(`你是 Pi 的只读顾问。仅分析和回答，禁止变更、对外操作或委派。给出可核验的结论。\n问题：${task}\n背景：${context ?? ""}`);
				});
				const answer = (await readFile(output, "utf8")).trim();
				if (!answer) throw new Error("Codex 未返回有效回答。");
				return { content: [{ type: "text", text: answer }], details: { slot } };
			} finally {
				await rm(dir, { recursive: true, force: true });
			}
		},
	});
}
