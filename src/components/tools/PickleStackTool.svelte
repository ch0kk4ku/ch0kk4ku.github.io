<script lang="ts">
import type {
	Analysis,
	Instruction,
	NodeId,
	ValueNode,
} from "@/utils/pickle-sim";
import {
	analyze,
	formatHex,
	opcodeMeta,
	PRESET_MAP,
	PRESETS,
	pyFloatRepr,
	pyStrRepr,
	reprOf,
} from "@/utils/pickle-sim";
import type { DockFlightTarget } from "@/utils/tool-dock";
import {
	measureDockFallback,
	measureElementTarget,
	nextFrame,
	playDockFlight,
	portalToDock,
	prefersReducedMotion,
} from "@/utils/tool-dock";
import PickleStackView from "./PickleStackView.svelte";

interface Props {
	title?: string;
	label?: string;
	preset?: string;
	defaultOpen?: boolean;
	payload?: string;
}

let {
	title = "pickle 反序列化栈",
	label = "打开栈机演示",
	preset = "basic",
	defaultOpen = false,
	payload,
}: Props = $props();

type Loaded = { ok: true; analysis: Analysis } | { ok: false; error: string };

let open = $state(defaultOpen);
/** 收起进工具栏后，面板卸载、只留 dock 上的 chip */
let docked = $state(false);
/** 从 chip 展开时先隐藏面板，量完位置再开始飞入，避免闪一下 */
let restoring = $state(false);
/** 收起飞行期间 chip 先不可见，落地前再淡入 */
let chipVisible = $state(false);
let closing = $state(false);
let playing = $state(false);
let speed = $state(1);
let cursor = $state(0);
let presetKey = $state(PRESET_MAP.has(preset) ? preset : PRESETS[0].key);
let customHex = $state<string | null>(payload ?? null);
let hexDraft = $state("");
let hexError = $state("");
let showHexEditor = $state(false);
let panel = $state<HTMLElement | null>(null);
let launcher = $state<HTMLButtonElement | null>(null);
let chipEl = $state<HTMLButtonElement | null>(null);
let listEl = $state<HTMLElement | null>(null);
let stepDirection = $state<"forward" | "backward" | "jump">("forward");
/** 本次变化对应的操作码：前进=刚执行的指令，后退=被撤销的那条指令 */
let stepInstruction = $state("");
/** 栈动画播放中：禁用步进/跳转/预设切换，避免动画叠在一起 */
let animating = $state(false);
let pos = $state({ x: 0, y: 0 });
let placed = $state(false);
let dragging = $state(false);
let docking = $state(false);
let dragStart = { x: 0, y: 0, px: 0, py: 0 };

/* ---------------- 数据：只依赖核心层，UI 不碰字节 ---------------- */

const sourceHex = $derived(
	customHex ?? PRESET_MAP.get(presetKey)?.hex ?? PRESETS[0].hex,
);

const loaded = $derived.by<Loaded>(() => {
	try {
		return { ok: true, analysis: analyze(sourceHex) };
	} catch (error) {
		return {
			ok: false,
			error: error instanceof Error ? error.message : String(error),
		};
	}
});

const analysis = $derived(loaded.ok ? loaded.analysis : null);
const steps = $derived(analysis?.steps ?? []);
const stepCount = $derived(steps.length);
const instructions = $derived(analysis?.instructions ?? []);

const state = $derived.by(() => {
	if (!analysis) return null;
	if (cursor <= 0) return analysis.initial;
	return steps[Math.min(cursor, steps.length) - 1]?.after ?? analysis.initial;
});

const nodes = $derived.by<ReadonlyMap<NodeId, ValueNode>>(() => {
	if (!analysis) return new Map();
	if (cursor <= 0) return analysis.initialNodes;
	return (
		steps[Math.min(cursor, steps.length) - 1]?.nodes ?? analysis.initialNodes
	);
});

const stackIds = $derived(state?.stack ?? []);

const memoRows = $derived(
	(state?.memo ?? [])
		.map((id, index) => ({ index, id }))
		.filter((row): row is { index: number; id: NodeId } => row.id !== null),
);

const currentStep = $derived(cursor > 0 ? (steps[cursor - 1] ?? null) : null);
const currentInstr = $derived(currentStep?.instruction ?? null);
const currentMeta = $derived(
	currentInstr ? opcodeMeta(currentInstr.name) : null,
);

const errorStepIndex = $derived(
	steps.findIndex((step) => step.error !== undefined),
);
const activeError = $derived.by(() => {
	if (!analysis?.error) return null;
	// 解码阶段就失败（没有对应 Step）时一直显示；执行阶段失败则走到那一步才显示
	if (errorStepIndex === -1) return analysis.error;
	return cursor >= errorStepIndex + 1 ? analysis.error : null;
});

const resultId = $derived(
	cursor >= stepCount && stepCount > 0 ? (analysis?.result ?? null) : null,
);

/* 当前行：cursor=0 时高亮第一条待执行指令，之后高亮刚执行的那条 */
const activeIndex = $derived(cursor === 0 ? 0 : cursor - 1);

const progress = $derived(stepCount > 0 ? cursor / stepCount : 0);
const atEnd = $derived(cursor >= stepCount && stepCount > 0);

/* ---------------- 行为 ---------------- */

function reset(): void {
	playing = false;
	setCursor(0);
}

function stepBy(delta: number): void {
	playing = false;
	setCursor(cursor + delta);
}

function jumpTo(index: number): void {
	playing = false;
	setCursor(index + 1);
}

function togglePlay(): void {
	if (stepCount === 0 || animating) return;
	if (atEnd) setCursor(0);
	playing = !playing;
}

function setCursor(next: number): void {
	if (animating) return;
	const clamped = Math.max(0, Math.min(stepCount, next));
	if (clamped === cursor) return;
	const forward = clamped > cursor;
	stepDirection = forward
		? clamped - cursor > 1
			? "jump"
			: "forward"
		: cursor - clamped > 1
			? "jump"
			: "backward";
	// 前进：取刚执行的那条；后退：取被撤销的那条（旧 cursor - 1）
	stepInstruction = forward
		? (steps[clamped - 1]?.instruction.name ?? "")
		: (steps[cursor - 1]?.instruction.name ?? "");
	cursor = clamped;
}

function choosePreset(key: string): void {
	presetKey = key;
	customHex = null;
	hexError = "";
	showHexEditor = false;
}

function applyHex(): void {
	try {
		const next = hexDraft.trim();
		if (!next) {
			hexError = "先粘贴十六进制字节";
			return;
		}
		analyze(next);
		customHex = next;
		hexError = "";
		showHexEditor = false;
	} catch (error) {
		hexError = error instanceof Error ? error.message : String(error);
	}
}

function openHexEditor(): void {
	hexDraft = customHex ?? PRESET_MAP.get(presetKey)?.hex ?? "";
	hexError = "";
	showHexEditor = !showHexEditor;
}

/* 播放：每次只排一个 setTimeout，cursor 变化时重排，速度立即生效 */
$effect(() => {
	if (!playing) return;
	if (animating) return;
	if (cursor >= stepCount) {
		playing = false;
		return;
	}
	const delay = Math.max(70, 760 / speed);
	const timer = setTimeout(() => {
		setCursor(cursor + 1);
	}, delay);
	return () => clearTimeout(timer);
});

/* 数据源变化时回到第一步。
   注意：这里只能直接赋值，不能调 setCursor()——setCursor 会读 cursor/stepCount，
   在 $effect 里调用会把它们变成依赖，导致每次单步都被这个 effect 重置回 0。 */
let sourceInitialised = false;
$effect(() => {
	const hex = sourceHex;
	// 首次挂载只是初始化，不要制造一次额外的 jump 动画
	if (!sourceInitialised) {
		sourceInitialised = true;
		return;
	}
	void hex;
	cursor = 0;
	stepDirection = "jump";
	stepInstruction = "";
	playing = false;
});

/* 首次打开时把面板放到视口中间偏上 */
$effect(() => {
	if (!open || placed || !panel) return;
	const rect = panel.getBoundingClientRect();
	const maxX = Math.max(8, window.innerWidth - rect.width - 8);
	const maxY = Math.max(8, window.innerHeight - rect.height - 8);
	pos = {
		x: Math.min(maxX, Math.max(8, (window.innerWidth - rect.width) / 2)),
		y: Math.min(maxY, Math.max(8, Math.round(window.innerHeight * 0.1))),
	};
	placed = true;
});

/* 视口变化时把面板拉回可见区域 */
$effect(() => {
	const onResize = (): void => clampTo(pos);
	window.addEventListener("resize", onResize);
	return () => window.removeEventListener("resize", onResize);
});

/*
 * Swup 只替换 #swup-container 的 HTML，不会走 Svelte 的卸载流程。
 * 面板被 portal 到 body 上，若不主动检查就会残留到下一页，
 * 所以换页后确认启动按钮还在文档里，否则关掉面板（触发 portal 清理）。
 */
$effect(() => {
	const check = (): void => {
		requestAnimationFrame(() => {
			if (launcher && document.contains(launcher)) return;
			// 工具所在的文章 DOM 已被换走：面板和 dock chip 一起清掉
			open = false;
			docked = false;
		});
	};
	document.addEventListener("swup:contentReplaced", check);
	document.addEventListener("astro:page-load", check);
	return () => {
		document.removeEventListener("swup:contentReplaced", check);
		document.removeEventListener("astro:page-load", check);
	};
});

/* 当前指令行滚进视野（只滚列表，不带动整页） */
$effect(() => {
	const index = activeIndex;
	if (!open || !listEl) return;
	const row = listEl.querySelector<HTMLElement>(`[data-step="${index}"]`);
	if (!row) return;
	const top = row.offsetTop;
	const bottom = top + row.offsetHeight;
	if (top < listEl.scrollTop) listEl.scrollTop = Math.max(0, top - 6);
	else if (bottom > listEl.scrollTop + listEl.clientHeight) {
		listEl.scrollTop = bottom - listEl.clientHeight + 6;
	}
});

/* 打开时按 Esc 关闭 */
function onWindowKeydown(event: KeyboardEvent): void {
	if (!open || event.key !== "Escape") return;
	closePanel();
}

function closePanel(): void {
	if (!open || closing) return;
	void playCloseAnimation();
}

/** 关闭也给一段短收缩动画，避免“啪”一下消失。 */
async function playCloseAnimation(): Promise<void> {
	const element = panel;
	closing = true;
	playing = false;
	if (element && !prefersReducedMotion()) {
		try {
			const animation = element.animate(
				[
					{ opacity: 1, transform: "scale(1)" },
					{ opacity: 0, transform: "scale(0.96)" },
				],
				{
					duration: 160,
					easing: "cubic-bezier(0.4, 0, 0.2, 1)",
					fill: "both",
				},
			);
			await animation.finished;
			animation.cancel();
		} catch {
			// 组件提前卸载时动画会被取消，忽略即可
		}
	}
	docked = false;
	open = false;
	closing = false;
	requestAnimationFrame(() => launcher?.focus({ preventScroll: true }));
}

/**
 * 最小化：面板飞向自己在右下角工具栏里的 chip，落地后面板卸载、chip 亮起。
 * 工具栏由 FloatingControls 提供（桌面/移动端都可见），没有时用兜底 dock。
 */
async function dockTool(): Promise<void> {
	if (!open || docked || docking || closing || !panel) return;
	const element = panel;
	docking = true;
	playing = false;
	chipVisible = false;
	docked = true;
	let revealTimer = 0;
	try {
		await nextFrame();
		const target: DockFlightTarget =
			measureElementTarget(chipEl) ?? measureDockFallback();
		// 面板飞到一半时 chip 开始淡入，落地时刚好接上
		revealTimer = window.setTimeout(() => {
			chipVisible = true;
		}, 170);
		await playDockFlight(element, target, "toDock");
	} finally {
		window.clearTimeout(revealTimer);
		chipVisible = true;
		open = false;
		docking = false;
	}
	requestAnimationFrame(() => chipEl?.focus({ preventScroll: true }));
}

/** 从工具栏 chip 展开：面板先隐藏量位置，再从 chip 的位置放大回原位。 */
async function restoreFromDock(): Promise<void> {
	if (!docked) return;
	const target: DockFlightTarget =
		measureElementTarget(chipEl) ?? measureDockFallback();
	docked = false;
	restoring = true;
	open = true;
	try {
		await nextFrame();
		await nextFrame();
		const element = panel;
		restoring = false;
		if (element) {
			await playDockFlight(element, target, "fromDock");
			element.focus({ preventScroll: true });
		}
	} finally {
		restoring = false;
	}
}

/* 打开后把焦点移进面板，方向键/空格才立即生效 */
$effect(() => {
	if (!open) return;
	const frame = requestAnimationFrame(() =>
		panel?.focus({ preventScroll: true }),
	);
	return () => cancelAnimationFrame(frame);
});

function onPanelKeydown(event: KeyboardEvent): void {
	const target = event.target as HTMLElement | null;
	if (target?.closest("textarea, input, select")) return;
	if (animating) return;
	switch (event.key) {
		case "ArrowRight":
		case "ArrowDown":
			event.preventDefault();
			stepBy(1);
			break;
		case "ArrowLeft":
		case "ArrowUp":
			event.preventDefault();
			stepBy(-1);
			break;
		case " ":
			event.preventDefault();
			togglePlay();
			break;
		case "Home":
			event.preventDefault();
			reset();
			break;
		case "End":
			event.preventDefault();
			playing = false;
			setCursor(stepCount);
			break;
		default:
			break;
	}
}

/* ---------------- 拖拽 ---------------- */

function clampTo(next: { x: number; y: number }): void {
	const el = panel;
	if (!el) {
		pos = next;
		return;
	}
	const rect = el.getBoundingClientRect();
	const maxX = Math.max(8, window.innerWidth - rect.width - 8);
	const maxY = Math.max(8, window.innerHeight - 44);
	pos = {
		x: Math.min(maxX, Math.max(8, next.x)),
		y: Math.min(maxY, Math.max(8, next.y)),
	};
}

function onHeadPointerDown(event: PointerEvent): void {
	if (event.button !== 0) return;
	const target = event.target as HTMLElement;
	if (target.closest("button, select, input, textarea, a")) return;
	dragging = true;
	dragStart = { x: pos.x, y: pos.y, px: event.clientX, py: event.clientY };
	(event.currentTarget as HTMLElement).setPointerCapture?.(event.pointerId);
	event.preventDefault();
}

function onHeadPointerMove(event: PointerEvent): void {
	if (!dragging) return;
	clampTo({
		x: dragStart.x + event.clientX - dragStart.px,
		y: dragStart.y + event.clientY - dragStart.py,
	});
}

function onHeadPointerUp(event: PointerEvent): void {
	if (!dragging) return;
	dragging = false;
	(event.currentTarget as HTMLElement).releasePointerCapture?.(event.pointerId);
}

/** 把面板挂到 body，脱离正文的 transform / overflow 上下文，fixed 定位才可靠 */
function portal(node: HTMLElement) {
	document.body.appendChild(node);
	return {
		destroy() {
			node.remove();
		},
	};
}

/* ---------------- 展示辅助 ---------------- */

function rawHex(instr: Instruction): string {
	if (instr.raw.length <= 6) return formatHex(instr.raw);
	return `${formatHex(instr.raw.subarray(0, 6))} …`;
}

function argText(instr: Instruction): string {
	const arg = instr.arg;
	switch (arg.kind) {
		case "none":
			return "";
		case "uint":
			return String(arg.value);
		case "int":
			return arg.pyBool === undefined
				? arg.value.toString()
				: arg.pyBool
					? "True"
					: "False";
		case "float":
			return pyFloatRepr(arg.value);
		case "str":
		case "line":
			return pyStrRepr(arg.value);
		case "bytes":
			return `b"${formatHex(arg.value.subarray(0, 8))}${arg.value.length > 8 ? " …" : ""}"`;
		case "lines":
			return `${arg.value[0]}.${arg.value[1]}`;
		case "extcode":
			return `code=${arg.value}`;
	}
}

function shorten(text: string, max = 96): string {
	return text.length > max ? `${text.slice(0, max)}…` : text;
}

function offsetHex(value: number): string {
	return `0x${value.toString(16).padStart(4, "0")}`;
}
</script>

<svelte:window onkeydown={onWindowKeydown} />

<button
	class="pst-launch"
	type="button"
	bind:this={launcher}
	data-pagefind-ignore
	onclick={() => {
		if (closing) return;
		docked = false;
		open = true;
	}}
>
	{label}
</button>

{#if open}
	<section
		class="pst-panel card-base"
		class:is-dragging={dragging}
		class:is-restoring={restoring}
		class:is-placed={placed}
		use:portal
		bind:this={panel}
		data-pagefind-ignore
		style="left:{pos.x}px; top:{pos.y}px;"
		role="dialog"
		aria-label={title}
		aria-modal="false"
		tabindex="-1"
		onkeydown={onPanelKeydown}
	>
		<header
			class="pst-head"
			onpointerdown={onHeadPointerDown}
			onpointermove={onHeadPointerMove}
			onpointerup={onHeadPointerUp}
			onpointercancel={onHeadPointerUp}
			ondblclick={dockTool}
		>
			<div class="pst-head-text">
				<strong>{title}</strong>
				<span class="pst-head-sub">
					{analysis ? `proto ${analysis.proto}` : "字节解析"}
					<span class="pst-sep">/</span>
					{analysis?.bytes.length ?? 0} B
					<span class="pst-sep">/</span>
					{cursor}/{stepCount} 步
				</span>
			</div>
			<div class="pst-head-actions">
				<button
					class="pst-icon-btn"
					type="button"
					aria-label="收起到右下角工具栏"
					title="收起（双击标题栏同效）"
					onclick={dockTool}
				>
					<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 12h12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" /></svg>
				</button>
				<button class="pst-icon-btn" type="button" aria-label="关闭" title="关闭" onclick={closePanel}>
					<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" /></svg>
				</button>
			</div>
		</header>

		<div class="pst-body">
			<div class="pst-toolbar">
					<label class="pst-select-wrap">
						<span class="pst-visually-hidden">示例载荷</span>
						<select
							class="pst-select"
							value={presetKey}
							disabled={customHex !== null || animating}
							onchange={(event) => choosePreset((event.currentTarget as HTMLSelectElement).value)}
						>
							{#each PRESETS as item (item.key)}
								<option value={item.key}>{item.label}</option>
							{/each}
						</select>
					</label>

					{#if customHex !== null}
						<button
							class="pst-btn is-text"
							type="button"
							title="放弃自定义字节，回到预设"
							disabled={animating}
							onclick={() => (customHex = null)}
						>
							自定义
						</button>
					{/if}

					<div class="pst-transport">
						<button class="pst-btn" type="button" onclick={reset} disabled={(cursor === 0 && !playing) || animating} title="回到起点（Home）" aria-label="回到起点">
							<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 5v14M19 5l-9 7 9 7V5z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" /></svg>
						</button>
						<button class="pst-btn" type="button" onclick={() => stepBy(-1)} disabled={cursor === 0 || animating} title="上一步（←）" aria-label="上一步">
							<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M14 6l-6 6 6 6" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" /></svg>
						</button>
						<button class="pst-btn is-primary" type="button" onclick={togglePlay} disabled={stepCount === 0 || animating} title="播放 / 暂停（空格）" aria-label={playing ? "暂停" : "播放"}>
							{#if playing}
								<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5v14M16 5v14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" /></svg>
							{:else}
								<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5l11 7-11 7V5z" fill="currentColor" /></svg>
							{/if}
						</button>
						<button class="pst-btn" type="button" onclick={() => stepBy(1)} disabled={atEnd || animating} title="下一步（→）" aria-label="下一步">
							<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M10 6l6 6-6 6" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" /></svg>
						</button>
					</div>

					<label class="pst-speed">
						<span class="pst-visually-hidden">播放速度</span>
						<select class="pst-select is-compact" bind:value={speed} disabled={animating}>
							<option value={0.5}>0.5×</option>
							<option value={1}>1×</option>
							<option value={2}>2×</option>
							<option value={4}>4×</option>
						</select>
					</label>

					<button class="pst-btn is-ghost" type="button" disabled={animating} onclick={openHexEditor} title="粘贴自定义字节" aria-label="粘贴自定义字节">
					<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 7l-5 5 5 5M15 7l5 5-5 5" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" /></svg>
					</button>

					<div class="pst-progress" aria-hidden="true">
						<span style="transform:scaleX({progress});"></span>
					</div>
				</div>

				{#if showHexEditor}
					<div class="pst-hex-editor">
						<label class="pst-hex-label" for={`pst-hex-${presetKey}`}>十六进制字节（空格 / 0x / \x 均可）</label>
						<textarea
							id={`pst-hex-${presetKey}`}
							class="pst-hex-input"
							rows="3"
							spellcheck="false"
							bind:value={hexDraft}
							placeholder="80 04 95 06 00 00 00 00 00 00 00 5d 94 68 00 61 2e"
						></textarea>
						<div class="pst-hex-actions">
							<button class="pst-btn is-primary is-text" type="button" disabled={animating} onclick={applyHex}>载入</button>
							<button class="pst-btn is-text" type="button" onclick={() => (showHexEditor = false)}>取消</button>
							{#if hexError}<span class="pst-hex-error">{hexError}</span>{/if}
						</div>
					</div>
				{/if}

				{#if !loaded.ok}
					<div class="pst-alert is-error">
						<strong>载荷无法解析</strong>
						<span>{loaded.error}</span>
					</div>
				{:else}
					<div class="pst-main">
						<div class="pst-pane pst-instr-pane">
							<div class="pst-pane-head">
								<span>字节 / 指令</span>
								{#if currentInstr}
									<span class="pst-offset">{offsetHex(currentInstr.offset)}–{offsetHex(currentInstr.end)}</span>
								{/if}
							</div>
							<ol class="pst-instr-list" bind:this={listEl} aria-label="指令流">
								{#each instructions as instr, index (index)}
									<li
										class="pst-instr-row"
										class:is-done={index < cursor}
										class:is-current={index === activeIndex}
										data-step={index}
									>
										<button type="button" disabled={animating} onclick={() => jumpTo(index)} title={`跳到第 ${index + 1} 步`}>
											<span class="pst-instr-offset">{offsetHex(instr.offset)}</span>
											<span class="pst-instr-hex">{rawHex(instr)}</span>
											<span class="pst-instr-name">{instr.name}</span>
											<span class="pst-instr-arg">{argText(instr)}</span>
										</button>
									</li>
								{:else}
									<li class="pst-empty-row">没有解析出任何指令</li>
								{/each}
							</ol>
						</div>

						<div class="pst-pane pst-state-pane">
							<div class="pst-block">
								<PickleStackView
									stack={stackIds}
									frames={state?.metastack ?? []}
									nodes={nodes}
									stepKey={cursor}
									direction={stepDirection}
									instruction={stepInstruction}
									onbusy={(busy) => (animating = busy)}
								/>
							</div>

							<div class="pst-block pst-memo-block">
								<div class="pst-block-head">
									<span>memo</span>
									<span class="pst-badge">{memoRows.length} 项</span>
								</div>
								<div class="pst-memo">
									{#each memoRows as row (row.index)}
										<span class="pst-memo-chip" title={`memo[${row.index}] = ${reprOf(nodes, row.id)}`}>
											<b>{row.index}</b>{shorten(reprOf(nodes, row.id), 42)}
										</span>
									{:else}
										<span class="pst-memo-empty">还没有对象被 memo 记住</span>
									{/each}
								</div>
							</div>

							<div class="pst-note" aria-live="polite">
								{#if currentStep}
									<div class="pst-note-head">
										<code>{currentInstr?.name}</code>
										<span>{currentStep.note}</span>
									</div>
									{#if currentMeta}
										<p>{currentMeta.doc}</p>
										<p class="pst-effect">栈效果：{currentMeta.effect}</p>
									{/if}
								{:else}
									<div class="pst-note-head">
										<code>READY</code>
										<span>还没有执行任何指令，按 → 或播放开始单步</span>
									</div>
									<p>每条指令都会显示：字节偏移、栈变化、memo 变化，以及这一步为什么这样变。</p>
								{/if}
							</div>
						</div>
					</div>

					{#if activeError}
						<div class="pst-alert is-error" role="alert">
							<strong>{activeError.type}</strong>
							<span>{activeError.message}</span>
							{#if activeError.offset !== undefined}
								<span class="pst-alert-offset">@ {offsetHex(activeError.offset)}</span>
							{/if}
						</div>
					{/if}

					<footer class="pst-foot">
						{#if resultId !== null}
							<span class="pst-result">
								<span class="pst-result-label">结果</span>
								<code>{shorten(reprOf(nodes, resultId), 120)}</code>
							</span>
						{:else if atEnd && activeError}
							<span class="pst-result is-error">执行中断，查看上方错误</span>
						{:else}
							<span class="pst-result is-muted">{atEnd ? "已到末尾" : "逐步执行以观察栈的变化"}</span>
						{/if}
						{#if analysis && analysis.trailing > 0}
							<span class="pst-trailing">STOP 之后还有 {analysis.trailing} 字节未执行</span>
						{/if}
					</footer>
				{/if}
		</div>
	</section>
{/if}

{#if docked}
	<button
		class="pst-dock-chip"
		class:is-visible={chipVisible}
		use:portalToDock
		bind:this={chipEl}
		type="button"
		title={`展开 ${title}`}
		aria-label={`展开 ${title}`}
		data-pagefind-ignore
		onclick={restoreFromDock}
	>
		<svg viewBox="0 0 24 24" aria-hidden="true">
			<path d="M12 3 3 8l9 5 9-5-9-5Z" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round" />
			<path d="m3 12 9 5 9-5M3 16l9 5 9-5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round" />
		</svg>
		<span class="pst-dock-label">{title}</span>
	</button>
{/if}

<style>
	/* ==========================================================================
	   主题令牌（换博客 UI 时只改这一段）
	   - 全部映射到站点已有变量：--card-bg / --btn-regular-bg / --primary / ...
	   - 面板本体用 .card-base，自动继承圆角、壁纸透明模式与 enable-card-border
	   ========================================================================== */
	.pst-panel {
		--pst-surface-soft: var(--btn-regular-bg);
		--pst-surface-soft-hover: var(--btn-regular-bg-hover);
		--pst-surface-soft-active: var(--btn-regular-bg-active);
		--pst-border: var(--line-divider);
		--pst-border-strong: var(--line-color);
		--pst-text: oklch(0.32 0.02 var(--hue));
		--pst-text-dim: rgba(0, 0, 0, 0.45);
		--pst-accent: var(--primary);
		--pst-accent-soft: color-mix(in oklch, var(--primary) 16%, transparent);
		--pst-accent-text: var(--btn-content);
		--pst-code-bg: var(--codeblock-bg);
		--pst-code-fg: oklch(0.93 0.012 var(--hue));
		--pst-danger: oklch(0.6 0.19 25);
		--pst-danger-soft: color-mix(in oklch, oklch(0.6 0.19 25) 12%, transparent);
		--pst-radius: var(--radius-large);
		--pst-radius-sm: calc(var(--radius-large) - 0.5rem);
		--pst-mono: var(--font-code, ui-monospace, SFMono-Regular, Menlo, Consolas, monospace);
		--pst-shadow: 0 28px 70px -24px rgba(0, 0, 0, 0.45), 0 10px 24px -16px rgba(0, 0, 0, 0.35);
		--pst-anim: var(--duration-normal) var(--ease-standard);
	}

	:global(:root.dark) .pst-panel {
		--pst-text: oklch(0.92 0.012 var(--hue));
		--pst-text-dim: rgba(255, 255, 255, 0.5);
		--pst-surface-soft: var(--btn-regular-bg);
		--pst-surface-soft-hover: var(--btn-regular-bg-hover);
		--pst-surface-soft-active: var(--btn-regular-bg-active);
	}

	.pst-panel :where(button, select, textarea, input, a):focus,
	.pst-panel :where(button, select, textarea, input, a):focus-visible {
		outline: none;
	}

	/* ---------------- 启动按钮 ---------------- */

	.pst-launch {
		display: inline-flex;
		align-items: center;
		gap: 0.5rem;
		margin: 0.25rem 0.25rem 0.25rem 0;
		padding: 0.5rem 0.9rem;
		border-radius: var(--pst-radius-sm, 0.75rem);
		border: 0;
		background: var(--btn-regular-bg);
		color: var(--btn-content);
		font-size: 0.8125rem;
		font-weight: 600;
		line-height: 1.2;
		cursor: pointer;
		transition:
			background-color var(--duration-normal) var(--ease-standard),
			transform var(--duration-normal) var(--ease-standard),
			border-color var(--duration-normal) var(--ease-standard);
	}

	.pst-launch:hover {
		background: var(--btn-regular-bg-hover);
		border-color: var(--line-color);
	}

	.pst-launch:active {
		transform: scale(0.98);
		background: var(--btn-regular-bg-active);
	}

	.pst-launch:focus-visible {
		outline: none;
	}

	.pst-launch-dot {
		display: none;
	}

	.pst-launch-icon {
		display: none;
	}

	/* ---------------- 面板骨架 ---------------- */

	.pst-panel {
		position: fixed;
		z-index: 1002;
		display: flex;
		flex-direction: column;
		width: min(780px, calc(100vw - 16px));
		height: min(600px, calc(100vh - 16px));
		max-height: min(620px, calc(100vh - 16px));
		border: 0;
		color: var(--pst-text);
		box-shadow: 0 12px 32px -22px rgba(0, 0, 0, 0.4);
	}

	/* 去掉面板外框（card-base 在开启 enable-card-border 时会加边框） */
	.pst-panel.card-base {
		border: 0;
	}

	/* 首次测量位置前先隐藏，避免从 0,0 跳一下 */
	.pst-panel:not(.is-placed) {
		opacity: 0;
		pointer-events: none;
	}

	.pst-panel.is-restoring {
		visibility: hidden;
	}

	.pst-head {
		display: flex;
		align-items: center;
		gap: 0.6rem;
		padding: 0.6rem 0.6rem 0.6rem 0.85rem;
		border-bottom: 1px solid var(--pst-border);
		background: transparent;
		cursor: grab;
		touch-action: none;
		user-select: none;
	}

	.pst-panel.is-dragging .pst-head {
		cursor: grabbing;
	}

	.pst-dot {
		display: none;
	}

	.pst-head-text {
		display: flex;
		flex-direction: column;
		gap: 0.1rem;
		min-width: 0;
		flex: 1;
	}

	.pst-head-text strong {
		font-size: 0.8125rem;
		font-weight: 700;
		letter-spacing: 0.01em;
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}

	.pst-head-sub {
		display: inline-flex;
		align-items: center;
		gap: 0.3rem;
		font-size: 0.6875rem;
		color: var(--pst-text-dim);
		font-variant-numeric: tabular-nums;
	}

	.pst-sep {
		opacity: 0.45;
	}

	.pst-head-actions {
		display: flex;
		align-items: center;
		gap: 0.25rem;
		flex: none;
	}

	.pst-icon-btn {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		width: 1.85rem;
		height: 1.85rem;
		border: none;
		border-radius: 0.6rem;
		background: transparent;
		color: var(--btn-content);
		cursor: pointer;
		transition: background-color var(--pst-anim);
	}

	.pst-icon-btn:hover {
		background: var(--pst-surface-soft-hover);
	}

	.pst-icon-btn:active {
		background: var(--pst-surface-soft-active);
	}

	.pst-icon-btn svg {
		width: 1rem;
		height: 1rem;
	}

	/* ---------------- 主体容器 ---------------- */

	.pst-body {
		display: flex;
		flex-direction: column;
		min-height: 0;
		overflow: hidden;
		flex: 1;
	}

	.pst-toolbar {
		position: relative;
		display: flex;
		align-items: center;
		gap: 0.5rem;
		padding: 0.5rem 0.65rem;
		border-bottom: 1px solid var(--pst-border);
		flex-wrap: wrap;
	}

	.pst-select-wrap {
		position: relative;
		min-width: 0;
	}

	.pst-select {
		appearance: none;
		border: 1px solid var(--pst-border);
		border-radius: 0.55rem;
		background: var(--pst-surface-soft);
		color: var(--pst-text);
		font-size: 0.75rem;
		font-weight: 600;
		padding: 0.34rem 1.5rem 0.34rem 0.55rem;
		max-width: 15rem;
		cursor: pointer;
		background-image: linear-gradient(45deg, transparent 50%, currentColor 50%),
			linear-gradient(135deg, currentColor 50%, transparent 50%);
		background-position:
			calc(100% - 0.85rem) 55%,
			calc(100% - 0.6rem) 55%;
		background-size: 4px 4px, 4px 4px;
		background-repeat: no-repeat;
		transition: background-color var(--pst-anim);
	}

	.pst-select:hover:not(:disabled) {
		background-color: var(--pst-surface-soft-hover);
	}

	.pst-select:disabled {
		opacity: 0.6;
		cursor: not-allowed;
	}

	.pst-select.is-compact {
		max-width: 4.5rem;
		padding-right: 1.3rem;
	}

	.pst-transport {
		display: flex;
		align-items: center;
		gap: 0.2rem;
		padding: 0.15rem;
		border-radius: 0.65rem;
		background: color-mix(in oklch, var(--pst-surface-soft) 60%, transparent);
	}

	.pst-btn {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		gap: 0.3rem;
		min-width: 1.9rem;
		height: 1.9rem;
		padding: 0 0.4rem;
		border: none;
		border-radius: 0.55rem;
		background: transparent;
		color: var(--btn-content);
		font-size: 0.75rem;
		font-weight: 600;
		cursor: pointer;
		transition:
			background-color var(--pst-anim),
			color var(--pst-anim),
			transform var(--pst-anim);
	}

	.pst-btn svg {
		width: 1rem;
		height: 1rem;
	}

	.pst-btn:hover:not(:disabled) {
		background: var(--pst-surface-soft-hover);
	}

	.pst-btn:active:not(:disabled) {
		transform: scale(0.95);
	}

	.pst-btn:disabled {
		opacity: 0.35;
		cursor: not-allowed;
	}

	.pst-btn.is-primary {
		background: var(--primary);
		color: white;
	}

	:global(:root.dark) .pst-btn.is-primary {
		color: oklch(0.22 0.02 var(--hue));
	}

	.pst-btn.is-primary:hover:not(:disabled) {
		background: color-mix(in oklch, var(--primary) 86%, black);
	}

	.pst-btn.is-ghost {
		background: transparent;
	}

	.pst-btn.is-text {
		width: auto;
		padding: 0 0.65rem;
		background: var(--pst-surface-soft);
	}

	.pst-speed {
		display: inline-flex;
		align-items: center;
	}

	.pst-progress {
		position: absolute;
		left: 0;
		right: 0;
		bottom: -1px;
		height: 2px;
		background: transparent;
		overflow: hidden;
		pointer-events: none;
	}

	.pst-progress span {
		display: block;
		width: 100%;
		height: 100%;
		background: var(--primary);
		transform-origin: left center;
		transition: transform 180ms var(--ease-standard, ease);
	}

	/* ---------------- 自定义字节 ---------------- */

	.pst-hex-editor {
		display: flex;
		flex-direction: column;
		gap: 0.35rem;
		padding: 0.55rem 0.65rem;
		border-bottom: 1px solid var(--pst-border);
		background: color-mix(in oklch, var(--pst-surface-soft) 35%, transparent);
	}

	.pst-hex-label {
		font-size: 0.6875rem;
		color: var(--pst-text-dim);
	}

	.pst-hex-input {
		width: 100%;
		resize: vertical;
		border: 1px solid var(--pst-border);
		border-radius: 0.55rem;
		background: var(--pst-code-bg);
		color: var(--pst-code-fg);
		font-family: var(--pst-mono);
		font-size: 0.75rem;
		line-height: 1.5;
		padding: 0.45rem 0.55rem;
	}

	.pst-hex-input:focus-visible {
		outline: none;
		border-color: var(--primary);
	}

	.pst-hex-actions {
		display: flex;
		align-items: center;
		gap: 0.4rem;
		flex-wrap: wrap;
	}

	.pst-hex-error {
		font-size: 0.6875rem;
		color: var(--pst-danger);
	}

	/* ---------------- 主体 ---------------- */

	.pst-main {
		display: grid;
		grid-template-columns: minmax(0, 1.02fr) minmax(0, 1fr);
		min-height: 0;
		flex: 1;
		overflow: hidden;
	}

	.pst-pane {
		display: flex;
		flex-direction: column;
		min-height: 0;
		min-width: 0;
	}

	.pst-instr-pane {
		border-right: 1px solid var(--pst-border);
		background: color-mix(in oklch, var(--pst-surface-soft) 22%, transparent);
	}

	.pst-pane-head {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 0.5rem;
		padding: 0.45rem 0.65rem;
		font-size: 0.6875rem;
		font-weight: 600;
		color: var(--pst-text-dim);
	}

	.pst-offset {
		font-family: var(--pst-mono);
		font-weight: 500;
		text-transform: none;
	}

	.pst-instr-list {
		position: relative;
		list-style: none;
		margin: 0;
		padding: 0 0.35rem 0.45rem;
		overflow-y: auto;
		overscroll-behavior: contain;
		flex: 1;
		min-height: 0;
		scrollbar-width: thin;
	}

	.pst-instr-row > button {
		display: grid;
		grid-template-columns: 3.6rem 5.6rem minmax(4.6rem, auto) minmax(0, 1fr);
		align-items: center;
		gap: 0.4rem;
		width: 100%;
		padding: 0.28rem 0.4rem;
		border: none;
		border-radius: 0.45rem;
		background: transparent;
		color: var(--pst-text-dim);
		font-family: var(--pst-mono);
		font-size: 0.6875rem;
		text-align: left;
		cursor: pointer;
		transition:
			background-color var(--pst-anim),
			color var(--pst-anim);
	}

	.pst-instr-row > button:hover {
		background: var(--pst-surface-soft-hover);
		color: var(--pst-text);
	}

	.pst-instr-row > button:disabled {
		opacity: 0.45;
		cursor: not-allowed;
	}

	.pst-instr-row.is-done > button {
		color: color-mix(in oklch, var(--pst-text) 62%, transparent);
	}

	.pst-instr-row.is-current > button {
		background: var(--pst-accent-soft);
		color: var(--pst-text);
		box-shadow: inset 2px 0 0 var(--primary);
	}

	.pst-instr-offset,
	.pst-instr-hex {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		font-variant-numeric: tabular-nums;
	}

	.pst-instr-hex {
		opacity: 0.7;
	}

	.pst-instr-name {
		font-weight: 700;
		color: var(--btn-content);
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.pst-instr-row.is-current .pst-instr-name {
		color: var(--primary);
	}

	.pst-instr-arg {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.pst-empty-row {
		padding: 0.6rem;
		font-size: 0.75rem;
		color: var(--pst-text-dim);
	}

	/* ---------------- 栈 / memo / 说明 ---------------- */

	.pst-state-pane {
		overflow-y: auto;
		overscroll-behavior: contain;
		padding: 0.55rem 0.65rem 0.65rem;
		gap: 0.55rem;
		scrollbar-width: thin;
	}

	.pst-block {
		display: flex;
		flex-direction: column;
		gap: 0.35rem;
		min-width: 0;
	}

	.pst-block-head {
		display: flex;
		align-items: center;
		gap: 0.4rem;
		font-size: 0.6875rem;
		font-weight: 600;
		color: var(--pst-text-dim);
	}

	.pst-badge {
		font-size: 0.625rem;
		font-weight: 500;
		color: var(--pst-text-dim);
		font-variant-numeric: tabular-nums;
	}

	.pst-memo {
		display: flex;
		flex-wrap: wrap;
		gap: 0.25rem;
		min-height: 1.6rem;
		max-height: 6.5rem;
		overflow-y: auto;
		scrollbar-width: thin;
	}

	.pst-memo-chip {
		display: inline-flex;
		align-items: baseline;
		gap: 0.25rem;
		max-width: 100%;
		padding: 0.16rem 0.42rem;
		border-radius: 0.4rem;
		border: 1px solid var(--pst-border);
		background: var(--pst-surface-soft);
		font-family: var(--pst-mono);
		font-size: 0.6875rem;
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}

	.pst-memo-chip b {
		color: var(--primary);
		font-weight: 700;
	}

	.pst-memo-empty {
		font-size: 0.6875rem;
		color: var(--pst-text-dim);
	}

	.pst-note {
		display: flex;
		flex-direction: column;
		gap: 0.2rem;
		padding: 0.55rem 0.6rem;
		border-radius: var(--pst-radius-sm);
		border: 1px solid var(--pst-border);
		background: color-mix(in oklch, var(--pst-surface-soft) 30%, transparent);
		font-size: 0.75rem;
		line-height: 1.5;
	}

	.pst-note-head {
		display: flex;
		align-items: baseline;
		gap: 0.4rem;
		min-width: 0;
	}

	.pst-note-head code {
		font-family: var(--pst-mono);
		font-size: 0.6875rem;
		font-weight: 700;
		color: var(--primary);
		white-space: nowrap;
	}

	.pst-note-head span {
		min-width: 0;
	}

	.pst-note p {
		margin: 0;
		color: var(--pst-text-dim);
		font-size: 0.6875rem;
	}

	.pst-note .pst-effect {
		color: var(--btn-content);
	}

	/* ---------------- 错误 / 页脚 ---------------- */

	.pst-alert {
		display: flex;
		flex-wrap: wrap;
		align-items: baseline;
		gap: 0.35rem;
		margin: 0.5rem 0.65rem 0;
		padding: 0.45rem 0.55rem;
		border-radius: 0.55rem;
		font-size: 0.75rem;
		border: 1px solid transparent;
	}

	.pst-alert.is-error {
		background: var(--pst-danger-soft);
		border-color: color-mix(in oklch, var(--pst-danger) 40%, transparent);
		color: var(--pst-danger);
	}

	.pst-alert strong {
		font-family: var(--pst-mono);
		font-size: 0.6875rem;
	}

	.pst-alert-offset {
		font-family: var(--pst-mono);
		opacity: 0.8;
	}

	.pst-foot {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 0.5rem;
		padding: 0.45rem 0.65rem;
		border-top: 1px solid var(--pst-border);
		font-size: 0.6875rem;
		color: var(--pst-text-dim);
		flex-wrap: wrap;
	}

	.pst-result {
		display: inline-flex;
		align-items: center;
		gap: 0.4rem;
		min-width: 0;
	}

	.pst-result code {
		font-family: var(--pst-mono);
		font-size: 0.75rem;
		color: var(--pst-text);
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}

	.pst-result-label {
		padding: 0.05rem 0.35rem;
		border-radius: 0.35rem;
		background: var(--pst-accent-soft);
		color: var(--btn-content);
		font-weight: 700;
		font-size: 0.625rem;
	}

	.pst-result.is-error {
		color: var(--pst-danger);
	}

	.pst-result.is-muted {
		opacity: 0.75;
	}

	.pst-trailing {
		white-space: nowrap;
	}

	.pst-visually-hidden {
		position: absolute;
		width: 1px;
		height: 1px;
		padding: 0;
		margin: -1px;
		overflow: hidden;
		clip: rect(0, 0, 0, 0);
		white-space: nowrap;
		border: 0;
	}

	/* ---------------- 收起到右下角工具栏 ---------------- */

	.pst-dock-chip {
		position: relative;
		display: inline-flex;
		align-items: center;
		justify-content: center;
		width: 3rem;
		height: 3rem;
		flex-shrink: 0;
		border-radius: 1rem;
		border: 1px solid var(--line-divider);
		background: var(--card-bg);
		color: var(--primary);
		backdrop-filter: blur(12px);
		-webkit-backdrop-filter: blur(12px);
		box-shadow: 0 8px 20px -12px rgba(0, 0, 0, 0.35);
		cursor: pointer;
		opacity: 0;
		transform: scale(0.86);
		pointer-events: none;
		transition:
			background-color 0.2s var(--ease-standard, ease),
			transform 0.2s var(--ease-standard, ease),
			opacity 0.2s var(--ease-standard, ease),
			border-color 0.2s var(--ease-standard, ease);
	}

	.pst-dock-chip.is-visible {
		opacity: 1;
		transform: none;
		pointer-events: auto;
	}

	.pst-dock-chip:hover {
		background: var(--btn-card-bg-hover);
		border-color: var(--line-color);
		transform: translateY(-2px);
	}

	.pst-dock-chip:active {
		transform: scale(0.94);
	}

	.pst-dock-chip:focus-visible {
		outline: none;
	}

	.pst-dock-chip svg {
		width: 1.35rem;
		height: 1.35rem;
	}

	.pst-dock-label {
		position: absolute;
		right: calc(100% + 0.55rem);
		top: 50%;
		transform: translateY(-50%) translateX(4px);
		padding: 0.22rem 0.5rem;
		border-radius: 0.5rem;
		border: 1px solid var(--line-divider);
		background: var(--card-bg);
		color: var(--btn-content);
		font-size: 0.6875rem;
		font-weight: 600;
		white-space: nowrap;
		opacity: 0;
		pointer-events: none;
		transition:
			opacity 0.18s var(--ease-standard, ease),
			transform 0.18s var(--ease-standard, ease);
	}

	.pst-dock-chip:hover .pst-dock-label,
	.pst-dock-chip:focus-visible .pst-dock-label {
		opacity: 1;
		transform: translateY(-50%) translateX(0);
	}

	/* ---------------- 窄屏 ---------------- */

	@media (max-width: 760px) {
		.pst-panel {
			width: calc(100vw - 12px);
			height: min(600px, calc(100vh - 8px));
			height: min(600px, calc(100dvh - 8px));
			max-height: calc(100vh - 12px);
			max-height: calc(100dvh - 12px);
		}

		.pst-main {
			grid-template-columns: minmax(0, 1fr);
			overflow-y: auto;
		}

		.pst-instr-pane {
			border-right: none;
			border-bottom: 1px solid var(--pst-border);
			max-height: 11rem;
		}

		.pst-state-pane {
			overflow: visible;
		}

		.pst-instr-row > button {
			grid-template-columns: 3.2rem 4.6rem minmax(4rem, auto) minmax(0, 1fr);
		}
	}

	@media (max-width: 520px) {
		.pst-head {
			padding: 0.5rem 0.5rem 0.5rem 0.7rem;
		}

		.pst-toolbar {
			gap: 0.35rem;
			padding: 0.4rem 0.5rem;
		}

		.pst-instr-pane {
			max-height: 9rem;
		}

		.pst-instr-row > button {
			grid-template-columns: 2.6rem 3.8rem minmax(3.2rem, auto) minmax(0, 1fr);
			font-size: 0.7rem;
		}
	}

	@media (prefers-reduced-motion: reduce) {
		.pst-panel,
		.pst-panel * {
			animation-duration: 1ms !important;
			transition-duration: 1ms !important;
		}
	}
</style>
