/**
 * 浮动工具「收进右下角工具栏」的公共实现（chip 版）。
 *
 * 面板收起时飞向自己在浮动控件栏里的 chip；展开时从 chip 弹出。
 * 站点在 FloatingControls.astro 里放了 `#tool-dock`，没有时自动创建兜底容器。
 */

export const TOOL_DOCK_ID = "tool-dock";

export interface DockFlightTarget {
	x: number;
	y: number;
	size: number;
}

function createFallbackDock(): HTMLElement {
	const dock = document.createElement("div");
	dock.id = TOOL_DOCK_ID;
	dock.className = "tool-dock is-fallback";
	dock.setAttribute("aria-label", "已收起的小工具");
	dock.style.cssText = [
		"position:fixed",
		"z-index:999",
		"right:1rem",
		"bottom:4rem",
		"display:flex",
		"flex-direction:column-reverse",
		"gap:.5rem",
		"align-items:flex-end",
		"pointer-events:none",
	].join(";");
	document.body.appendChild(dock);
	return dock;
}

/** 取工具栏容器；没有就建一个兜底的（移动端同样固定在右下角）。 */
export function getToolDock(): HTMLElement {
	const existing = document.getElementById(TOOL_DOCK_ID);
	if (existing) return existing;
	return createFallbackDock();
}

/** Svelte action：把 chip 挂到工具栏里，卸载时自动移除。 */
export function portalToDock(node: HTMLElement): { destroy(): void } {
	const dock = getToolDock();
	dock.appendChild(node);
	return {
		destroy(): void {
			node.remove();
		},
	};
}

export function prefersReducedMotion(): boolean {
	return (
		typeof window !== "undefined" &&
		window.matchMedia("(prefers-reduced-motion: reduce)").matches
	);
}

export function nextFrame(): Promise<void> {
	return new Promise((resolve) => {
		requestAnimationFrame(() => resolve());
	});
}

/** 量出 chip 的中心与尺寸；chip 不可见/未挂载时返回 null。 */
export function measureElementTarget(
	element: HTMLElement | null,
): DockFlightTarget | null {
	if (!element) return null;
	const rect = element.getBoundingClientRect();
	// 尺寸用布局尺寸，避免 chip 入场时的 scale 过渡把落点算小
	const width = element.offsetWidth || rect.width;
	const height = element.offsetHeight || rect.height;
	if (width === 0 || height === 0) return null;
	return {
		x: rect.left + rect.width / 2,
		y: rect.top + rect.height / 2,
		size: Math.min(width, height),
	};
}

/** 工具栏整体位置兜底：没有 chip 可量时飞向右下角。 */
export function measureDockFallback(): DockFlightTarget {
	return {
		x: window.innerWidth - 40,
		y: window.innerHeight - 88,
		size: 32,
	};
}

/**
 * 面板 ↔ chip 之间的缩放位移动画。
 * 用 WAAPI 只改 transform/opacity，结束后 cancel 还原样式，不污染布局。
 */
export async function playDockFlight(
	panel: HTMLElement,
	target: DockFlightTarget,
	direction: "toDock" | "fromDock",
): Promise<void> {
	if (prefersReducedMotion()) return;
	const rect = panel.getBoundingClientRect();
	if (rect.width === 0 || rect.height === 0) return;

	const dx = target.x - (rect.left + rect.width / 2);
	const dy = target.y - (rect.top + rect.height / 2);
	const scale = Math.max(0.05, target.size / rect.width);

	const start = { transform: "translate(0px, 0px) scale(1)", opacity: 1 };
	const end = {
		transform: `translate(${dx}px, ${dy}px) scale(${scale})`,
		opacity: 0,
	};

	const animation = panel.animate(
		direction === "toDock" ? [start, end] : [end, start],
		{
			duration: 260,
			easing: "cubic-bezier(0.4, 0, 0.2, 1)",
			fill: "both",
		},
	);

	try {
		await animation.finished;
	} catch {
		// 动画被取消（组件提前卸载）时忽略
	} finally {
		animation.cancel();
	}
}
