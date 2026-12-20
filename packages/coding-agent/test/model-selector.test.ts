import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ModelsRefreshResult } from "@earendil-works/pi-ai";
import { setKeybindings, type TUI } from "@earendil-works/pi-tui";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { AuthStorage } from "../src/core/auth-storage.ts";
import { KeybindingsManager } from "../src/core/keybindings.ts";
import type { ModelRuntime } from "../src/core/model-runtime.ts";
import { ModelSelectorComponent } from "../src/modes/interactive/components/model-selector.ts";
import { initTheme } from "../src/modes/interactive/theme/theme.ts";
import { stripAnsi } from "../src/utils/ansi.ts";
import { createModelRegistry, getModelRuntime } from "./model-runtime-test-utils.ts";
import { createHarness, type Harness } from "./suite/harness.ts";

function createFakeTui(): TUI {
	return { requestRender: () => {} } as unknown as TUI;
}

function selectedModelId(selector: ModelSelectorComponent): string | undefined {
	const row = stripAnsi(selector.render(120).join("\n"))
		.split("\n")
		.find((line) => line.startsWith("→"));
	return row?.replace(/^→\s*(✓\s*)?/, "").split(" ")[0];
}

// The model rows, without the cursor and current-model columns.
function listedRows(selector: ModelSelectorComponent): string[] {
	return stripAnsi(selector.render(160).join("\n"))
		.split("\n")
		.filter((line) => /^(→ | {2})(✓ | {2})\S.* \[/.test(line))
		.map((line) => line.slice(4).trimEnd());
}

describe("model selector", () => {
	let harness: Harness | undefined;

	beforeAll(() => {
		initTheme("dark");
	});

	beforeEach(() => {
		setKeybindings(new KeybindingsManager());
	});

	afterEach(() => {
		harness?.cleanup();
		harness = undefined;
	});

	it("keeps the current model marked while browsing", async () => {
		harness = await createHarness({
			models: [
				{ id: "current-model", name: "Current Model", reasoning: true },
				{ id: "browsed-model", name: "Browsed Model", reasoning: true },
			],
		});
		const currentModel = harness.getModel("current-model")!;
		const selector = new ModelSelectorComponent(
			createFakeTui(),
			currentModel,
			harness.session.modelRuntime,
			[],
			() => {},
			() => {},
		);

		const getModelRow = (id: string): string | undefined =>
			stripAnsi(selector.render(120).join("\n"))
				.split("\n")
				.find((line) => line.includes(`${id} [`))
				?.trimEnd();

		expect(getModelRow("current-model")).toBe(`→ ✓ current-model [${currentModel.provider}]`);
		selector.handleInput("\x1b[B");
		expect(getModelRow("current-model")).toBe(`  ✓ current-model [${currentModel.provider}]`);
		expect(getModelRow("browsed-model")).toBe(`→   browsed-model [${currentModel.provider}]`);
		selector.dispose();
	});

	// #5916
	it("shows model names that differ from the ID", async () => {
		harness = await createHarness({
			models: [
				{ id: "minimax/minimax-m3", name: "MiniMax M3 [parasail]" },
				{ id: "claude-sonnet-4-5", name: "Claude Sonnet 4.5" },
			],
		});
		const provider = harness.getModel("minimax/minimax-m3")!.provider;
		const selector = new ModelSelectorComponent(
			createFakeTui(),
			undefined,
			harness.session.modelRuntime,
			[],
			() => {},
			() => {},
		);

		const rows = stripAnsi(selector.render(120).join("\n"))
			.split("\n")
			.map((line) => line.slice(4).trimEnd());
		expect(rows).toContain(`minimax/minimax-m3 (MiniMax M3 [parasail]) [${provider}]`);
		expect(rows).toContain(`claude-sonnet-4-5 [${provider}]`);
		selector.dispose();
	});

	it("shows model labels and finds models by them", async () => {
		harness = await createHarness({
			models: [
				{ id: "qwen3.8-27b", label: "preset" },
				{ id: "z-lab/Qwen3.8-27B-DFlash2-GGUF:Q4_K_M", label: "hf cache · draft for qwen3.8-27b", rank: 3 },
			],
		});
		const provider = harness.getModel("qwen3.8-27b")!.provider;
		const selector = new ModelSelectorComponent(
			createFakeTui(),
			undefined,
			harness.session.modelRuntime,
			[],
			() => {},
			() => {},
			"draft",
		);

		expect(listedRows(selector)).toEqual([
			`z-lab/Qwen3.8-27B-DFlash2-GGUF:Q4_K_M · hf cache · draft for qwen3.8-27b [${provider}]`,
		]);
		selector.dispose();
	});

	describe("orders search matches by rank", () => {
		// llama.cpp's entries for one preset: the preset, its model file from the cache, its draft.
		const models = [
			{ id: "z-lab/Qwen3.8-27B-DFlash2-GGUF:Q4_K_M", rank: 3 },
			{ id: "unsloth/Qwen3.8-27B-GGUF:Q4_K_M", rank: 2 },
			{ id: "bartowski/Llama-3.2-3B-Instruct-GGUF:Q4_K_M", rank: 1 },
			{ id: "qwen3.8-27b" },
			{ id: "gemma-3-12b" },
		];

		async function search(query: string): Promise<string[]> {
			harness = await createHarness({ models });
			const selector = new ModelSelectorComponent(
				createFakeTui(),
				undefined,
				harness.session.modelRuntime,
				[],
				() => {},
				() => {},
				query,
			);
			const ids = listedRows(selector).map((row) => row.split(" ")[0]!);
			selector.dispose();
			return ids;
		}

		it("puts the lower rank first among similar matches", async () => {
			// By score alone, the draft comes before the cached model file.
			expect(await search("27b")).toEqual([
				"qwen3.8-27b",
				"unsloth/Qwen3.8-27B-GGUF:Q4_K_M",
				"z-lab/Qwen3.8-27B-DFlash2-GGUF:Q4_K_M",
			]);
		});

		it("keeps a clearly better match of a higher rank first", async () => {
			// "3B" is a word in the Llama ID; the presets match only through a 3 and a later b.
			expect((await search("3b"))[0]).toBe("bartowski/Llama-3.2-3B-Instruct-GGUF:Q4_K_M");
		});
	});

	it("moves by one page with remapped selection page keys (#7629)", async () => {
		setKeybindings(new KeybindingsManager({ "tui.select.pageUp": "alt+v", "tui.select.pageDown": "ctrl+v" }));
		harness = await createHarness({
			models: Array.from({ length: 12 }, (_, index) => ({ id: `model-${String(index).padStart(2, "0")}` })),
		});
		const onSelect = vi.fn();
		const selector = new ModelSelectorComponent(
			createFakeTui(),
			undefined,
			harness.session.modelRuntime,
			[],
			onSelect,
			() => {},
		);

		selector.handleInput("\x16"); // Ctrl+V
		selector.handleInput("\x16");
		selector.handleInput("\x1bv"); // Alt+V
		selector.handleInput("\r");

		expect(onSelect).toHaveBeenCalledWith(expect.objectContaining({ id: "model-01" }));
		selector.dispose();
	});

	it("keeps the selection when a cursor key leaves the query unchanged", async () => {
		harness = await createHarness({
			models: [{ id: "alpha-1" }, { id: "alpha-2" }, { id: "alpha-3" }],
		});
		const selector = new ModelSelectorComponent(
			createFakeTui(),
			undefined,
			harness.session.modelRuntime,
			[],
			() => {},
			() => {},
		);

		for (const char of "alpha") selector.handleInput(char);
		selector.handleInput("\x1b[B");
		selector.handleInput("\x1b[B");
		const browsed = selectedModelId(selector);
		selector.handleInput("\x1b[D"); // Left
		selector.handleInput("\x1b[H"); // Home

		expect(selectedModelId(selector)).toBe(browsed);
		expect(browsed).not.toBe("alpha-1");
		selector.dispose();
	});

	// #12676
	it("continues the search term from /model <term> when typing", async () => {
		harness = await createHarness({
			models: [{ id: "alpha-1" }, { id: "alpha-2" }, { id: "beta-1" }],
		});
		const onSelect = vi.fn();
		const selector = new ModelSelectorComponent(
			createFakeTui(),
			undefined,
			harness.session.modelRuntime,
			[],
			onSelect,
			() => {},
			"alpha",
		);

		selector.handleInput("-");
		selector.handleInput("2");
		expect(selector.getSearchInput().getValue()).toBe("alpha-2");

		selector.handleInput("\r");
		expect(onSelect).toHaveBeenCalledWith(expect.objectContaining({ id: "alpha-2" }));
		selector.dispose();
	});

	it("uses the configured save binding", async () => {
		setKeybindings(new KeybindingsManager({ "app.models.save": "ctrl+r" }));
		harness = await createHarness();
		const currentModel = harness.getModel()!;
		const saveDefault = vi.fn();
		const selector = new ModelSelectorComponent(
			createFakeTui(),
			currentModel,
			harness.session.modelRuntime,
			[],
			() => {},
			() => {},
			undefined,
			saveDefault,
		);

		expect(stripAnsi(selector.render(120).join("\n"))).toContain("Ctrl+R to set as default");
		selector.handleInput("\x13");
		expect(saveDefault).not.toHaveBeenCalled();
		selector.handleInput("\x12");
		expect(saveDefault).toHaveBeenCalledWith(currentModel);
	});

	it("lists every catalog that failed to refresh", async () => {
		harness = await createHarness();
		vi.spyOn(harness.session.modelRuntime, "refresh").mockResolvedValue({
			aborted: false,
			errors: new Map([
				["openai", new Error("unavailable")],
				["anthropic", new Error("unavailable")],
			]),
		});

		const selector = new ModelSelectorComponent(
			createFakeTui(),
			harness.getModel(),
			harness.session.modelRuntime,
			[],
			() => {},
			() => {},
		);

		await vi.waitFor(() => {
			const rendered = stripAnsi(selector.render(120).join("\n"));
			expect(rendered).toContain("Could not refresh 2 model catalogs (openai, anthropic); showing cached models.");
		});
	});

	// #9109
	describe("when the catalog refresh lands", () => {
		// Opens the selector with the refresh in flight, so a test can browse first and then let it land.
		async function openWithPendingRefresh(): Promise<{
			activeHarness: Harness;
			selector: ModelSelectorComponent;
			finishRefresh: () => Promise<void>;
		}> {
			const activeHarness = await createHarness({
				models: [{ id: "alpha-1" }, { id: "alpha-2" }, { id: "alpha-3" }, { id: "beta-1" }],
			});
			harness = activeHarness;
			const { promise, resolve } = Promise.withResolvers<ModelsRefreshResult>();
			vi.spyOn(activeHarness.session.modelRuntime, "refresh").mockReturnValue(promise);
			const selector = new ModelSelectorComponent(
				createFakeTui(),
				activeHarness.getModel("alpha-1"),
				activeHarness.session.modelRuntime,
				[],
				() => {},
				() => {},
			);
			const finishRefresh = async () => {
				resolve({ aborted: false, errors: new Map() });
				await vi.waitFor(() => {
					expect(stripAnsi(selector.render(120).join("\n"))).toContain("Model catalogs refreshed.");
				});
			};
			return { activeHarness, selector, finishRefresh };
		}

		it("keeps the selection on the browsed model", async () => {
			const { selector, finishRefresh } = await openWithPendingRefresh();
			selector.handleInput("\x1b[B");
			selector.handleInput("\x1b[B");

			await finishRefresh();

			expect(selectedModelId(selector)).toBe("alpha-3");
			selector.dispose();
		});

		it("keeps the selection while a search query is active", async () => {
			const { selector, finishRefresh } = await openWithPendingRefresh();
			for (const char of "alpha") selector.handleInput(char);
			selector.handleInput("\x1b[B");
			const browsed = selectedModelId(selector);

			await finishRefresh();

			expect(selectedModelId(selector)).toBe(browsed);
			expect(browsed).not.toBe("alpha-1");
			selector.dispose();
		});

		it("follows the selected model when new rows shift its position", async () => {
			const { activeHarness, selector, finishRefresh } = await openWithPendingRefresh();
			selector.handleInput("\x1b[B");
			const modelRuntime = activeHarness.session.modelRuntime;
			const snapshot = modelRuntime.getAvailableSnapshot();
			vi.spyOn(modelRuntime, "getAvailableSnapshot").mockReturnValue([
				{ ...snapshot[0], id: "added-model" },
				...snapshot,
			]);

			await finishRefresh();

			expect(selectedModelId(selector)).toBe("alpha-2");
			selector.handleInput("\x1b[A");
			selector.handleInput("\x1b[A");
			expect(selectedModelId(selector)).toBe("alpha-1");
			selector.dispose();
		});

		it("falls back to the current model when the selected model disappears", async () => {
			const { activeHarness, selector, finishRefresh } = await openWithPendingRefresh();
			selector.handleInput("\x1b[B");
			const modelRuntime = activeHarness.session.modelRuntime;
			const remaining = modelRuntime.getAvailableSnapshot().filter((model) => model.id !== "alpha-2");
			vi.spyOn(modelRuntime, "getAvailableSnapshot").mockReturnValue(remaining);

			await finishRefresh();

			expect(selectedModelId(selector)).toBe("alpha-1");
			selector.dispose();
		});
	});
});

function providersModelsJson(providers: Record<string, Array<{ id: string; name?: string }>>): Record<string, unknown> {
	return {
		providers: Object.fromEntries(
			Object.entries(providers).map(([name, models]) => [
				name,
				{
					baseUrl: "https://example.test/v1",
					api: "openai-completions",
					apiKey: "test-key",
					models,
				},
			]),
		),
	};
}

async function runtimeWithModels(
	models: Record<string, Array<{ id: string; name?: string }>>,
): Promise<{ runtime: ModelRuntime; tempDir: string }> {
	const tempDir = mkdtempSync(join(tmpdir(), "pi-model-selector-two-level-"));
	const modelsPath = join(tempDir, "models.json");
	writeFileSync(modelsPath, JSON.stringify(providersModelsJson(models)));
	const runtime = getModelRuntime(await createModelRegistry(AuthStorage.inMemory(), modelsPath));
	// Do not hit the network while refreshing model catalogs in tests.
	vi.spyOn(runtime, "refresh").mockResolvedValue({ aborted: false, errors: new Map() });
	return { runtime, tempDir };
}

function renderLines(selector: ModelSelectorComponent): string[] {
	return stripAnsi(selector.render(120).join("\n")).split("\n");
}

/** Returns the id of the highlighted model row, or undefined if none is highlighted. */
function highlightedId(lines: string[]): string | undefined {
	const line = lines.find((l) => l.startsWith("→ "));
	if (!line) return undefined;
	// Row shape: "→ [✓ ]<id>[ (Name)] [provider] · badges". Strip the optional
	// distinct-name part before the provider badge.
	const rest = line.replace(/^→\s*/, "").replace(/^✓\s*/, "");
	return rest.split(/ [([]/)[0]?.trim() || undefined;
}

describe("two-level provider → model navigation", () => {
	const tempDirs: string[] = [];

	beforeAll(() => {
		initTheme("dark");
	});

	beforeEach(() => {
		setKeybindings(new KeybindingsManager());
	});

	afterEach(() => {
		while (tempDirs.length > 0) {
			rmSync(tempDirs.pop()!, { recursive: true, force: true });
		}
	});

	it("shows the provider list first and drills into a provider on Enter", async () => {
		const { runtime, tempDir } = await runtimeWithModels({
			alpha: [
				{ id: "alpha-1", name: "Alpha One" },
				{ id: "alpha-2", name: "Alpha Two" },
			],
			beta: [
				{ id: "beta-1", name: "Beta One" },
				{ id: "beta-2", name: "Beta Two" },
			],
		});
		tempDirs.push(tempDir);

		let cancelled = false;
		let selected: string | undefined;
		const current = runtime.getModel("alpha", "alpha-1");
		const selector = new ModelSelectorComponent(
			createFakeTui(),
			current,
			runtime,
			[],
			(model) => {
				selected = model.id;
			},
			() => {
				cancelled = true;
			},
		);

		await vi.waitFor(() => {
			expect(stripAnsi(selector.render(120).join("\n"))).toContain("Model catalogs refreshed.");
		});

		// Provider list: both providers with their model counts, current provider first.
		let lines = renderLines(selector);
		expect(lines.some((l) => l.includes("alpha (2)"))).toBe(true);
		expect(lines.some((l) => l.includes("beta (2)"))).toBe(true);
		// No model rows are rendered while browsing providers.
		expect(lines.some((l) => l.includes("alpha-1"))).toBe(false);
		expect(lines.some((l) => l.includes("beta-1"))).toBe(false);

		// Enter on the highlighted provider (alpha) opens its model list.
		selector.handleInput("\r");
		lines = renderLines(selector);
		expect(highlightedId(lines)).toBe("alpha-1");
		expect(lines.some((l) => l.includes("alpha-2 (Alpha Two) [alpha]"))).toBe(true);
		expect(lines.some((l) => l.includes("beta-1"))).toBe(false);

		// Enter selects the current model.
		selector.handleInput("\r");
		expect(selected).toBe("alpha-1");
		selector.dispose();
		expect(cancelled).toBe(false);
	});

	it("Esc returns from a provider's models to the provider list; Backspace does too", async () => {
		const { runtime, tempDir } = await runtimeWithModels({
			alpha: [{ id: "alpha-1", name: "Alpha One" }],
			beta: [{ id: "beta-1", name: "Beta One" }],
		});
		tempDirs.push(tempDir);

		let cancelled = false;
		const selector = new ModelSelectorComponent(
			createFakeTui(),
			undefined,
			runtime,
			[],
			() => {},
			() => {
				cancelled = true;
			},
		);

		// Move down to beta and drill in.
		selector.handleInput("\x1b[B");
		selector.handleInput("\r");
		expect(renderLines(selector).some((l) => l.includes("beta-1 (Beta One) [beta]"))).toBe(true);

		// Esc while browsing a provider's models returns to the provider list.
		selector.handleInput("\x1b");
		expect(renderLines(selector).some((l) => l.includes("beta (1)"))).toBe(true);
		expect(cancelled).toBe(false);

		// Drill into beta again, then Backspace on the empty search returns.
		selector.handleInput("\r");
		expect(renderLines(selector).some((l) => l.includes("beta-1 (Beta One) [beta]"))).toBe(true);
		selector.handleInput("\x7f");
		expect(renderLines(selector).some((l) => l.includes("beta (1)"))).toBe(true);
		expect(cancelled).toBe(false);

		// Esc on the provider list closes the selector.
		selector.handleInput("\x1b");
		expect(cancelled).toBe(true);
	});

	it("typing in the provider list switches to a global model search", async () => {
		const { runtime, tempDir } = await runtimeWithModels({
			alpha: [
				{ id: "alpha-1", name: "Alpha One" },
				{ id: "alpha-2", name: "Alpha Two" },
			],
			beta: [
				{ id: "beta-1", name: "Beta One" },
				{ id: "beta-2", name: "Beta Two" },
			],
		});
		tempDirs.push(tempDir);

		const selector = new ModelSelectorComponent(
			createFakeTui(),
			undefined,
			runtime,
			[],
			() => {},
			() => {},
		);

		// Start from the provider list and type a model id: results cross providers.
		expect(renderLines(selector).some((l) => l.includes("alpha (2)"))).toBe(true);
		for (const char of "alpha-2") {
			selector.handleInput(char);
		}
		let lines = renderLines(selector);
		expect(lines.some((l) => l.includes("alpha-2 (Alpha Two) [alpha]"))).toBe(true);
		expect(lines.some((l) => l.includes("beta-1"))).toBe(false);

		// Clearing the query with Esc returns to the provider list.
		selector.handleInput("\x1b");
		lines = renderLines(selector);
		expect(lines.some((l) => l.includes("alpha (2)"))).toBe(true);
		expect(lines.some((l) => l.includes("alpha-2"))).toBe(false);
		selector.dispose();
	});

	it("skips the provider list when only one provider is available", async () => {
		const { runtime, tempDir } = await runtimeWithModels({
			solo: [
				{ id: "model-1", name: "One" },
				{ id: "model-2", name: "Two" },
			],
		});
		tempDirs.push(tempDir);

		let cancelled = false;
		const selector = new ModelSelectorComponent(
			createFakeTui(),
			runtime.getModel("solo", "model-1"),
			runtime,
			[],
			() => {},
			() => {
				cancelled = true;
			},
		);

		let lines = renderLines(selector);
		// Models are listed immediately, with no provider-list row in between.
		expect(lines.some((l) => l.includes("model-1 (One) [solo]"))).toBe(true);
		expect(lines.some((l) => l.includes("solo (2)"))).toBe(false);

		// Backspace on the empty search stays on the model list (no hidden
		// one-provider list to step back to).
		selector.handleInput("\x7f");
		lines = renderLines(selector);
		expect(lines.some((l) => l.includes("model-1 (One) [solo]"))).toBe(true);
		expect(lines.some((l) => l.includes("solo (2)"))).toBe(false);

		// Esc closes directly instead of stepping back to a skipped provider list.
		selector.handleInput("\x1b");
		expect(cancelled).toBe(true);
		selector.dispose();
	});

	it("shows the provider list even when a provider has a single model", async () => {
		const { runtime, tempDir } = await runtimeWithModels({
			alpha: [{ id: "alpha-1", name: "Alpha One" }],
			beta: [
				{ id: "beta-1", name: "Beta One" },
				{ id: "beta-2", name: "Beta Two" },
			],
		});
		tempDirs.push(tempDir);

		// The current model belongs to beta (multi-model); alpha is a
		// single-model provider that must still be reached through the
		// provider list.
		const selector = new ModelSelectorComponent(
			createFakeTui(),
			runtime.getModel("beta", "beta-1"),
			runtime,
			[],
			() => {},
			() => {},
		);

		const lines = renderLines(selector);
		// Selection is strictly two-level: the provider list is shown first,
		// even when exactly one provider has a single model.
		expect(lines.some((l) => l.includes("alpha (1)"))).toBe(true);
		expect(lines.some((l) => l.includes("beta (2)"))).toBe(true);
		expect(lines.some((l) => l.includes("alpha-1"))).toBe(false);

		// Enter on the single-model provider still drills into its model.
		selector.handleInput("\x1b[B"); // move to alpha
		selector.handleInput("\r");
		const drilled = renderLines(selector);
		expect(drilled.some((l) => l.includes("alpha-1 (Alpha One) [alpha]"))).toBe(true);
		selector.dispose();
	});

	it("marks default and flash models with badges and sorts them first", async () => {
		const { runtime, tempDir } = await runtimeWithModels({
			solo: [
				{ id: "model-1", name: "One" },
				{ id: "model-2", name: "Two" },
				{ id: "model-3", name: "Three" },
			],
		});
		tempDirs.push(tempDir);

		// Single provider: the model list is shown directly.
		const selector = new ModelSelectorComponent(
			createFakeTui(),
			undefined,
			runtime,
			[],
			() => {},
			() => {},
			undefined,
			undefined,
			{ provider: "solo", id: "model-2" },
			{ provider: "solo", id: "model-3" },
		);

		const lines = renderLines(selector);
		// Default sorts first, flash second, remaining models after.
		expect(highlightedId(lines)).toBe("model-2");
		expect(lines.findIndex((l) => l.includes("model-2 (Two) [solo]"))).toBeLessThan(
			lines.findIndex((l) => l.includes("model-3 (Three) [solo]")),
		);
		expect(lines.findIndex((l) => l.includes("model-3 (Three) [solo]"))).toBeLessThan(
			lines.findIndex((l) => l.includes("model-1 (One) [solo]")),
		);
		// Badge text on the marked rows only.
		expect(lines.some((l) => l.includes("model-2 (Two) [solo] · default"))).toBe(true);
		expect(lines.some((l) => l.includes("model-3 (Three) [solo] · default-flash"))).toBe(true);
		const unmarked = lines.find((l) => l.includes("model-1 (One) [solo]"));
		expect(unmarked?.includes("default")).toBe(false);
		selector.dispose();
	});

	it("marks providers containing the default or flash model", async () => {
		const { runtime, tempDir } = await runtimeWithModels({
			alpha: [
				{ id: "alpha-1", name: "Alpha One" },
				{ id: "alpha-2", name: "Alpha Two" },
				{ id: "alpha-3", name: "Alpha Three" },
			],
			beta: [{ id: "beta-1", name: "Beta One" }],
		});
		tempDirs.push(tempDir);

		const selector = new ModelSelectorComponent(
			createFakeTui(),
			undefined,
			runtime,
			[],
			() => {},
			() => {},
			undefined,
			undefined,
			{ provider: "alpha", id: "alpha-1" },
			{ provider: "alpha", id: "alpha-2" },
		);

		const lines = renderLines(selector);
		expect(lines.some((l) => l.includes("alpha (3) · default · default-flash"))).toBe(true);
		const betaLine = lines.find((l) => l.includes("beta (1)"));
		expect(betaLine?.includes("default")).toBe(false);
		selector.dispose();
	});
});
