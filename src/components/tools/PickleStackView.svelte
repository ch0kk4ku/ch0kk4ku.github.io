<script lang="ts">
import { untrack } from "svelte";
import type { NodeId, ValueNode } from "@/utils/pickle-sim";
import { nodeTypeName, reprOf } from "@/utils/pickle-sim";
import { computeStackDiff } from "@/utils/stack-diff";

interface Props {
	stack: NodeId[];
	frames: NodeId[][];
	nodes: ReadonlyMap<NodeId, ValueNode>;
	stepKey: number;
	direction: "forward" | "backward" | "jump";
	instruction: string;
	capacity?: number;
	/** 动画开始/结束时通知父组件，用于期间禁用步进/跳转 */
	onbusy?: (busy: boolean) => void;
}

let {
	stack,
	frames,
	nodes,
	stepKey,
	direction,
	instruction,
	capacity = 6,
	onbusy,
}: Props = $props();

interface Row {
	key: string;
	id: NodeId;
	slot: number;
	/** 跨列位移，单位：百分比（相对自身宽度） */
	dx: number;
	opacity: number;
	merging: boolean;
	/** 同一槽位重叠时的层叠顺序：承载体要在被消费项之上 */
	z: number;
	type: string;
	text: string;
}

const MERGE_OPS: ReadonlySet<string> = new Set([
	"TUPLE",
	"TUPLE1",
	"TUPLE2",
	"TUPLE3",
	"LIST",
	"DICT",
	"FROZENSET",
	"SETITEM",
	"SETITEMS",
	"APPEND",
	"APPENDS",
	"ADDITEMS",
	"REDUCE",
	"BUILD",
	"OBJ",
	"INST",
	"NEWOBJ",
	"NEWOBJ_EX",
]);

let stackRows = $state<Row[]>([]);
let metaRows = $state<Row[]>([]);
let stackCrossing = $state(false);
let metaCrossing = $state(false);
let crossFromMeta = false;
let initialised = false;
let rowSerial = 0;
let previousFrames: NodeId[][] = [];
let generation = 0;
let timers: number[] = [];

function clearTimers(): void {
	for (const id of timers) window.clearTimeout(id);
	timers = [];
}

function later(fn: () => void, ms: number, gen: number): void {
	const id = window.setTimeout(() => {
		timers = timers.filter((item) => item !== id);
		if (gen !== generation) return;
		fn();
	}, ms);
	timers.push(id);
}

/** 动画期间锁住父组件的步进/跳转入口 */
function markBusy(ms: number, gen: number): void {
	onbusy?.(true);
	later(
		() => {
			onbusy?.(false);
		},
		ms,
		gen,
	);
}

function nodeText(id: NodeId): { type: string; text: string } {
	const node = nodes.get(id);
	return {
		type: node ? nodeTypeName(node) : "?",
		text: node ? reprOf(nodes, id) : "<missing>",
	};
}

function frameText(
	frame: NodeId[],
	index: number,
): { type: string; text: string } {
	const top = frame[frame.length - 1];
	const detail = top === undefined ? "空帧" : reprOf(nodes, top);
	return {
		type: `帧 ${index + 1}`,
		text: `${frame.length} 项${frame.length > 0 ? ` / ${detail}` : ""}`,
	};
}

function visible(ids: NodeId[]): NodeId[] {
	return ids.slice(Math.max(0, ids.length - capacity));
}

function stackRow(id: NodeId, slot: number, opacity = 1): Row {
	return {
		key: `s:${id}:${++rowSerial}`,
		id,
		slot,
		dx: 0,
		opacity,
		merging: false,
		z: 1,
		...nodeText(id),
	};
}

function metaRow(
	frame: NodeId[],
	index: number,
	slot: number,
	opacity = 1,
): Row {
	return {
		key: `m:${index}:${++rowSerial}`,
		id: -1,
		slot,
		dx: 0,
		opacity,
		merging: false,
		z: 1,
		...frameText(frame, index),
	};
}

function initialise(nextStack: NodeId[], nextFrames: NodeId[][]): void {
	stackRows = visible(nextStack).map((id, index) => stackRow(id, index));
	metaRows = nextFrames.map((frame, index) => metaRow(frame, index, index));
}

function setStackSlot(id: NodeId, slot: number): void {
	stackRows = stackRows.map((row) => (row.id === id ? { ...row, slot } : row));
}

function removeStackIds(ids: NodeId[]): void {
	stackRows = stackRows.filter((row) => !ids.includes(row.id));
}

function setStackRows(rows: Row[]): void {
	stackRows = rows;
}

function setMetaRows(rows: Row[]): void {
	metaRows = rows;
}

function crossFade(
	nextStack: NodeId[],
	nextFrames: NodeId[][],
	gen: number,
): void {
	stackRows = stackRows.map((row) => ({ ...row, opacity: 0 }));
	metaRows = metaRows.map((row) => ({ ...row, opacity: 0 }));
	later(
		() => {
			initialise(nextStack, nextFrames);
			stackRows = stackRows.map((row) => ({ ...row, opacity: 0 }));
			metaRows = metaRows.map((row) => ({ ...row, opacity: 0 }));
			requestAnimationFrame(() => {
				if (gen !== generation) return;
				stackRows = stackRows.map((row) => ({ ...row, opacity: 1 }));
				metaRows = metaRows.map((row) => ({ ...row, opacity: 1 }));
			});
		},
		140,
		gen,
	);
}

function transitionStack(nextIds: NodeId[], gen: number): void {
	const current = stackRows;
	const currentIds = current.map((row) => row.id);
	const nextVisible = visible(nextIds);
	const entering = nextVisible.filter((id) => !currentIds.includes(id));
	const leaving = currentIds.filter((id) => !nextVisible.includes(id));
	const mergeOp = MERGE_OPS.has(instruction);

	// 反向：合并对象分裂回多个值
	if (mergeOp && direction === "backward") {
		transitionSplit(current, nextVisible, gen);
		return;
	}

	if (mergeOp) {
		transitionMerge(current, nextVisible, gen);
		return;
	}

	// 满栈 push：整体下移一格，新对象从上方进，底部被挤出
	if (
		entering.length === 1 &&
		leaving.length === 1 &&
		nextVisible[nextVisible.length - 1] === entering[0]
	) {
		setStackRows(current.map((row) => ({ ...row, slot: row.slot - 1 })));
		setStackRows([...stackRows, stackRow(entering[0], capacity, 1)]);
		requestAnimationFrame(() => {
			if (gen !== generation) return;
			setStackSlot(entering[0], capacity - 1);
		});
		later(
			() => {
				removeStackIds(leaving);
			},
			280,
			gen,
		);
		return;
	}

	// 出栈补位：顶部滑出，底部旧值从下沿滑入
	if (entering.length === 1 && leaving.length === 1) {
		setStackRows(
			current.map((row) => {
				if (row.id === leaving[0]) return { ...row, slot: capacity };
				if (row.id === entering[0]) return row;
				return { ...row, slot: row.slot + 1 };
			}),
		);
		if (!stackRows.some((row) => row.id === entering[0])) {
			setStackRows([...stackRows, stackRow(entering[0], -1, 1)]);
		}
		requestAnimationFrame(() => {
			if (gen !== generation) return;
			setStackSlot(entering[0], 0);
		});
		later(
			() => {
				removeStackIds(leaving);
			},
			280,
			gen,
		);
		return;
	}

	// 未满 push：新对象从框外上方滑到自己的槽位，其他不动
	if (entering.length === 1 && leaving.length === 0) {
		setStackRows([...current, stackRow(entering[0], capacity, 1)]);
		requestAnimationFrame(() => {
			if (gen !== generation) return;
			setStackSlot(entering[0], current.length);
		});
		return;
	}

	// 出栈且没有隐藏项：顶部向上滑出，其他不动
	if (entering.length === 0 && leaving.length === 1) {
		setStackRows(
			current.map((row) =>
				row.id === leaving[0] ? { ...row, slot: capacity } : row,
			),
		);
		later(
			() => {
				removeStackIds(leaving);
			},
			280,
			gen,
		);
		return;
	}

	// 兜底：淡出多余项，缺少项从 metastack 一侧飞入
	setStackRows(current.filter((row) => nextVisible.includes(row.id)));
	const added: Row[] = [];
	for (const id of entering) {
		const slot = nextVisible.indexOf(id);
		added.push({ ...stackRow(id, slot, 1), dx: 120 });
	}
	if (added.length > 0) {
		stackCrossing = true;
		setStackRows([...stackRows, ...added]);
		requestAnimationFrame(() => {
			if (gen !== generation) return;
			setStackRows(
				stackRows.map((row) =>
					entering.includes(row.id) ? { ...row, dx: 0 } : row,
				),
			);
		});
		later(
			() => {
				stackCrossing = false;
			},
			320,
			gen,
		);
	}
}

function transitionMerge(
	current: Row[],
	nextVisible: NodeId[],
	gen: number,
): void {
	const beforeIds = current.map((row) => row.id);
	const diff = computeStackDiff(beforeIds, nextVisible, true);
	const carrierId = nextVisible[nextVisible.length - 1];
	if (carrierId === undefined) return;
	const carrierRow = current.find((row) => row.id === carrierId);
	const carrierSlot = carrierRow ? carrierRow.slot : nextVisible.length - 1;
	const consumed = diff.consumed
		.map((index) => beforeIds[index])
		.filter((id): id is NodeId => id !== undefined);

	// 被消费的值平移到承载体槽位，放在承载体下面；到位后被承载体整块遮住，再移除
	setStackRows(
		current.map((row) => {
			if (consumed.includes(row.id))
				return { ...row, slot: carrierSlot, z: 2, opacity: 0.6 };
			if (row.id === carrierId) {
				return {
					...row,
					z: 3,
					merging: true,
					...nodeText(carrierId),
				};
			}
			return row;
		}),
	);

	// 承载体是新建的（TUPLE 等）：从上方框外滑到槽位，最终盖住移过来的值
	if (!carrierRow) {
		const row = { ...stackRow(carrierId, capacity, 1), z: 3, merging: true };
		const key = row.key;
		setStackRows([...stackRows, row]);
		requestAnimationFrame(() => {
			if (gen !== generation) return;
			setStackRows(
				stackRows.map((item) =>
					item.key === key ? { ...item, slot: carrierSlot } : item,
				),
			);
		});
	}

	// 同一个 MARK 恢复出来的前缀值从 metastack 一侧滑回
	const missingRows = nextVisible
		.filter((id) => id !== carrierId && !current.some((row) => row.id === id))
		.map((id) => {
			const base = stackRow(id, nextVisible.indexOf(id), 1);
			return crossFromMeta ? { ...base, dx: 120 } : base;
		});
	if (missingRows.length > 0) {
		const ids = missingRows.map((row) => row.id);
		setStackRows([...stackRows, ...missingRows]);
		if (crossFromMeta) {
			stackCrossing = true;
			requestAnimationFrame(() => {
				if (gen !== generation) return;
				setStackRows(
					stackRows.map((row) =>
						ids.includes(row.id) ? { ...row, dx: 0 } : row,
					),
				);
			});
			later(
				() => {
					stackCrossing = false;
				},
				320,
				gen,
			);
		}
	}

	later(
		() => {
			removeStackIds(consumed);
			setStackRows(
				stackRows.map((row) =>
					row.id === carrierId ? { ...row, merging: false } : row,
				),
			);
		},
		300,
		gen,
	);
}

function transitionSplit(
	current: Row[],
	nextVisible: NodeId[],
	gen: number,
): void {
	const carrier = current[current.length - 1];
	if (!carrier) return;
	const carrierSlot = carrier.slot;
	const keepCarrier = nextVisible.includes(carrier.id);
	const removed = current.filter((row) => !nextVisible.includes(row.id));
	if (removed.some((row) => row.key !== carrier.key)) stackCrossing = true;

	// 承载体在最上层；要分裂出来的值先藏在它下面
	setStackRows(
		current.map((row) => {
			if (row.key === carrier.key) return { ...row, z: 3, merging: true };
			if (!nextVisible.includes(row.id)) return { ...row, dx: 120, z: 2 };
			return row;
		}),
	);

	const missing = nextVisible.filter(
		(id) => id !== carrier.id && !current.some((row) => row.id === id),
	);
	setStackRows([
		...stackRows,
		...missing.map((id) => ({ ...stackRow(id, carrierSlot, 1), z: 2 })),
	]);

	requestAnimationFrame(() => {
		if (gen !== generation) return;
		setStackRows(
			stackRows.map((row) => {
				const index = nextVisible.indexOf(row.id);
				if (index !== -1 && row.id !== carrier.id) {
					return { ...row, slot: index, z: 1 };
				}
				if (row.key === carrier.key) {
					return keepCarrier ? { ...row, z: 1 } : { ...row, slot: -1, z: 2 };
				}
				return row;
			}),
		);
		stackCrossing = false;
	});

	later(
		() => {
			setStackRows(stackRows.filter((row) => nextVisible.includes(row.id)));
			setStackRows(
				stackRows.map((row) =>
					keepCarrier && row.id === carrier.id
						? { ...row, merging: false }
						: row,
				),
			);
		},
		320,
		gen,
	);
}

function transitionRestoreThenMerge(
	frameContents: NodeId[],
	nextStack: NodeId[],
	nextFrames: NodeId[][],
	gen: number,
): void {
	const targetVisible = visible(nextStack);
	const targetCarrier = targetVisible[targetVisible.length - 1];
	if (targetCarrier === undefined) return;
	const prefix = targetVisible.slice(0, -1);
	const items = stackRows.filter((row) => !targetVisible.includes(row.id));
	const carrierFromFrame = frameContents.includes(targetCarrier);

	// 第一拍：恢复 mark。帧向左飞走，空字典/列表从 metastack 一侧（右）飞回；
	// 前缀值也从右侧滑回，当前 items 先上移给前缀让出底部槽位。
	transitionFrames(nextFrames, gen);
	stackCrossing = true;
	setStackRows(
		stackRows.map((row) =>
			items.some((item) => item.key === row.key)
				? { ...row, slot: row.slot + prefix.length }
				: row,
		),
	);
	const incoming = [...prefix];
	if (carrierFromFrame) incoming.push(targetCarrier);
	const incomingRows = incoming
		.filter((id) => !stackRows.some((row) => row.id === id))
		.map((id) => {
			const index = id === targetCarrier ? prefix.length : prefix.indexOf(id);
			return {
				...stackRow(id, index, 1),
				dx: 120,
				z: id === targetCarrier ? 3 : 1,
			};
		});
	setStackRows([...stackRows, ...incomingRows]);
	requestAnimationFrame(() => {
		if (gen !== generation) return;
		setStackRows(
			stackRows.map((row) =>
				incoming.includes(row.id) ? { ...row, dx: 0 } : row,
			),
		);
	});
	later(
		() => {
			stackCrossing = false;
		},
		320,
		gen,
	);

	// 第二拍：items 平移到承载体，被遮住后移除；承载体闪烁。
	later(
		() => {
			const carrierSlot = prefix.length;
			if (!stackRows.some((row) => row.id === targetCarrier)) {
				const row = { ...stackRow(targetCarrier, capacity, 1), z: 4 };
				const key = row.key;
				setStackRows([...stackRows, row]);
				requestAnimationFrame(() => {
					if (gen !== generation) return;
					setStackRows(
						stackRows.map((item) =>
							item.key === key ? { ...item, slot: carrierSlot } : item,
						),
					);
				});
			}
			setStackRows(
				stackRows.map((row) => {
					if (items.some((item) => item.key === row.key)) {
						return {
							...row,
							slot: carrierSlot,
							z: 2,
							opacity: 0.6,
						};
					}
					if (row.id === targetCarrier) {
						return { ...row, slot: carrierSlot, z: 3, merging: true };
					}
					return row;
				}),
			);
			later(
				() => {
					setStackRows(
						stackRows.filter(
							(row) => !items.some((item) => item.key === row.key),
						),
					);
					setStackRows(
						stackRows.map((row) =>
							row.id === targetCarrier
								? { ...row, merging: false, ...nodeText(targetCarrier) }
								: row,
						),
					);
				},
				300,
				gen,
			);
		},
		340,
		gen,
	);
}
function transitionRestoreThenSplit(
	nextStack: NodeId[],
	nextFrames: NodeId[][],
	gen: number,
): void {
	const current = stackRows;
	const carrier = current[current.length - 1];
	if (!carrier) return;
	const targetVisible = visible(nextStack);
	const removals = current.filter(
		(row) => row.key !== carrier.key && !targetVisible.includes(row.id),
	);

	transitionFrames(nextFrames, gen);
	if (removals.length > 0) {
		stackCrossing = true;
		setStackRows(
			current.map((row) =>
				removals.includes(row) ? { ...row, dx: 120, z: 2 } : row,
			),
		);
	}

	later(
		() => {
			setStackRows(
				stackRows.filter(
					(row) => row.key === carrier.key || targetVisible.includes(row.id),
				),
			);
			transitionSplit(stackRows, targetVisible, gen);
			stackCrossing = false;
		},
		320,
		gen,
	);
}

function transitionFrames(nextFrames: NodeId[][], gen: number): void {
	const count = nextFrames.length;
	if (count > metaRows.length) {
		// MARK：新帧从上方滑入；满 6 帧时整列下移一格
		const full = metaRows.length >= capacity;
		if (full) {
			setMetaRows(metaRows.map((row) => ({ ...row, slot: row.slot - 1 })));
		}
		for (let index = metaRows.length; index < count; index++) {
			const targetSlot = full ? capacity - 1 : index;
			const row = metaRow(nextFrames[index], index, capacity);
			const key = row.key;
			setMetaRows([...metaRows, row]);
			requestAnimationFrame(() => {
				if (gen !== generation) return;
				setMetaRows(
					metaRows.map((item) =>
						item.key === key ? { ...item, slot: targetSlot } : item,
					),
				);
			});
		}
		later(
			() => {
				setMetaRows(metaRows.filter((row) => row.slot >= 0));
			},
			280,
			gen,
		);
		return;
	}
	if (count < metaRows.length) {
		// POP_MARK：顶部帧向左飞回 stack（跨列），落地后移除
		const leaving = metaRows.filter((row) => row.slot >= count);
		metaCrossing = true;
		setMetaRows(
			metaRows.map((row) => (row.slot >= count ? { ...row, dx: -220 } : row)),
		);
		later(
			() => {
				setMetaRows(
					metaRows.filter(
						(row) => !leaving.some((item) => item.key === row.key),
					),
				);
				metaCrossing = false;
			},
			300,
			gen,
		);
		return;
	}
	setMetaRows(nextFrames.map((frame, index) => metaRow(frame, index, index)));
}

function crossToMeta(gen: number): void {
	stackCrossing = true;
	setStackRows(stackRows.map((row) => ({ ...row, dx: 120 })));
	later(
		() => {
			setStackRows([]);
			stackCrossing = false;
		},
		260,
		gen,
	);
}

$effect(() => {
	const key = stepKey;
	const nextStack = [...stack];
	const nextFrames = frames.map((frame) => [...frame]);
	const mode = direction;
	const op = instruction;
	void key;

	// 所有读写都放进 untrack：这个 effect 只应依赖 stepKey/stack/frames/direction/instruction，
	// 否则 rows 的写入会反过来触发它，形成死循环。
	untrack(() => {
		if (!initialised) {
			initialise(nextStack, nextFrames);
			previousFrames = nextFrames;
			initialised = true;
			return;
		}

		const gen = ++generation;
		clearTimers();
		// 清掉上一次被打断、已经不可见/飞出容器的行
		stackCrossing = false;
		metaCrossing = false;
		setStackRows(
			stackRows.filter(
				(row) => row.opacity > 0 && row.slot >= 0 && row.slot < capacity,
			),
		);
		setMetaRows(
			metaRows.filter(
				(row) => row.opacity > 0 && row.slot >= 0 && row.slot < capacity,
			),
		);

		// 动画期间通知父组件禁用步进/跳转；没有实际变化的步骤不锁
		const framesChanged = nextFrames.length !== previousFrames.length;
		const framesIncreased = nextFrames.length > previousFrames.length;
		const framesDecreased = nextFrames.length < previousFrames.length;
		const currentIdsNow = stackRows.map((row) => row.id);
		const nextVisibleNow = visible(nextStack);
		const stackChanged =
			currentIdsNow.length !== nextVisibleNow.length ||
			currentIdsNow.some((id, index) => id !== nextVisibleNow[index]);
		const willAnimate =
			mode === "jump" || framesChanged || stackChanged || MERGE_OPS.has(op);
		const busyMs =
			mode === "jump"
				? 320
				: framesDecreased && MERGE_OPS.has(op)
					? 800
					: framesIncreased && MERGE_OPS.has(op)
						? 720
						: MERGE_OPS.has(op)
							? 480
							: 340;
		if (willAnimate) markBusy(busyMs, gen);

		if (mode === "jump") {
			crossFade(nextStack, nextFrames, gen);
		} else {
			const mergeOp = MERGE_OPS.has(op);
			crossFromMeta = framesDecreased;

			// 同一个 opcode 同时「恢复 mark + 合成」时，分两拍：先合成，再恢复帧
			const mergeThenRestore = framesDecreased && mergeOp;
			// 反向：先恢复 mark（帧压回 metastack），再分裂
			const restoreThenSplit = framesIncreased && mergeOp;

			if (framesChanged && !mergeThenRestore && !restoreThenSplit) {
				// 只有正向 MARK 才把 stack 整列飞进 metastack
				if (framesIncreased && op === "MARK") crossToMeta(gen);
				transitionFrames(nextFrames, gen);
			}

			if (mergeThenRestore) {
				const poppedFrame = previousFrames[previousFrames.length - 1] ?? [];
				transitionRestoreThenMerge(poppedFrame, nextStack, nextFrames, gen);
			} else if (restoreThenSplit) {
				transitionRestoreThenSplit(nextStack, nextFrames, gen);
			} else {
				// MARK 后 stack 已由 crossToMeta 负责飞走，不要再被 transitionStack 瞬间清空
				const markCleared =
					framesIncreased && op === "MARK" && nextStack.length === 0;
				if (!markCleared) transitionStack(nextStack, gen);
			}
			crossFromMeta = false;
		}

		previousFrames = nextFrames;
	});
});

$effect(() => {
	return () => clearTimers();
});
</script>

<div class="st-view">
	<section class="st-col is-stack">
		<header class="st-head">
			<span>stack</span>
			<span class="st-count">{stack.length}</span>
		</header>
		<div
			class="st-slots"
			class:is-crossing={stackCrossing}
			style={`--cap:${capacity}`}
			aria-label="数据栈"
		>
			{#each stackRows as row (row.key)}
				<div
					class="st-row"
					class:is-flash={row.merging}
					data-row-id={row.id}
					style={`--slot:${row.slot}; --dx:${row.dx}%; opacity:${row.opacity}; z-index:${row.z}`}
				>
					<span class="st-type">{row.type}</span>
					<span class="st-text" title={row.text}>{row.text}</span>
				</div>
			{/each}
		</div>
	</section>

	<section class="st-col is-meta">
		<header class="st-head">
			<span>metastack</span>
			<span class="st-count">{frames.length}</span>
		</header>
		<div
			class="st-slots"
			class:is-crossing={metaCrossing}
			style={`--cap:${capacity}`}
			aria-label="metastack（保存的栈帧）"
		>
			{#each metaRows as row (row.key)}
				<div
					class="st-row is-frame"
					style={`--slot:${row.slot}; --dx:${row.dx}%; opacity:${row.opacity}; z-index:${row.z}`}
				>
					<span class="st-type">{row.type}</span>
					<span class="st-text" title={row.text}>{row.text}</span>
				</div>
			{/each}
		</div>
	</section>
</div>

<style>
	.st-view {
		position: relative;
		overflow: hidden;
		display: grid;
		grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
		gap: 0.5rem;
		min-height: 0;
	}

	.st-col {
		position: relative;
		display: flex;
		flex-direction: column;
		gap: 0.3rem;
		min-width: 0;
	}

	/* 默认 metastack 在上，栈里飞出去的行会钻到它后面被遮住 */
	.st-col.is-stack {
		z-index: 1;
	}

	.st-col.is-meta {
		z-index: 2;
	}

	.st-head {
		display: flex;
		align-items: center;
		justify-content: space-between;
		font-size: 0.6875rem;
		font-weight: 600;
		color: var(--pst-text-dim);
	}

	.st-count {
		color: var(--pst-text-dim);
		font-size: 0.625rem;
		font-variant-numeric: tabular-nums;
	}

	/* 固定 6 格高度；对象一律从底部往上堆。背景必须不透明，
	   跨列飞行的行钻到另一列后面时才能被完全遮住（不用淡出）。 */
	.st-slots {
		position: relative;
		height: calc(var(--cap, 6) * var(--slot-h, 2.1rem));
		overflow: hidden;
		border: none;
		border-radius: var(--pst-radius-sm);
		background: var(--pst-surface-soft);
	}

	/* 跨列飞行时临时放开裁剪，对象才能看到飞向另一列 */
	.st-slots.is-crossing {
		overflow: visible;
	}

	.st-row {
		position: absolute;
		left: 0;
		right: 0;
		bottom: 0;
		height: var(--slot-h, 2.1rem);
		display: flex;
		align-items: center;
		gap: 0.4rem;
		padding: 0 0.5rem;
		box-sizing: border-box;
		background: var(--pst-surface-soft);
		border-top: 1px solid color-mix(in oklch, var(--pst-border) 60%, transparent);
		transform: translateX(var(--dx, 0%))
			translateY(calc(var(--slot, 0) * var(--slot-h, 2.1rem) * -1));
		transition:
			transform 240ms cubic-bezier(0.4, 0, 0.2, 1),
			opacity 200ms var(--ease-standard, ease);
		will-change: transform, opacity;
	}

	.st-row.is-frame {
		background: var(--pst-surface-soft);
		border-left: 2px solid color-mix(in oklch, var(--primary) 35%, transparent);
	}

	/* 合成时的闪烁：离散 steps，不做平滑渐变；承载体不变，光稍强 */
	.st-row.is-flash {
		animation: st-merge-flash 420ms steps(1, end) 1;
	}

	@keyframes st-merge-flash {
		0%,
		100% {
			background: var(--pst-surface-soft);
			box-shadow: none;
		}
		20%,
		60% {
			background: color-mix(in oklch, var(--primary) 55%, var(--pst-surface-soft));
			box-shadow:
				0 0 0 2px color-mix(in oklch, var(--primary) 50%, transparent),
				0 0 26px color-mix(in oklch, var(--primary) 45%, transparent);
		}
		40%,
		80% {
			background: var(--pst-surface-soft);
			box-shadow: none;
		}
	}

	.st-type {
		flex: none;
		max-width: 45%;
		padding: 0;
		color: var(--pst-text-dim);
		font-size: 0.625rem;
		font-weight: 500;
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}

	.st-text {
		min-width: 0;
		font-family: var(--pst-mono);
		font-size: 0.72rem;
		line-height: 1.35;
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}

	@media (max-width: 520px) {
		.st-view {
			--slot-h: 1.85rem;
			gap: 0.35rem;
		}

		.st-head {
			font-size: 0.625rem;
		}

		.st-row {
			padding: 0 0.35rem;
			gap: 0.25rem;
			font-size: 0.75rem;
		}

		.st-type {
			display: none;
		}
	}

	@media (prefers-reduced-motion: reduce) {
		.st-row {
			transition: none;
		}
	}
</style>
