import type { NodeId } from "./pickle-sim/types";

export interface StackDiff {
	/** before / after 的公共前缀长度（按节点 id 比较） */
	prefix: number;
	/** 被消费掉的节点在 before 里的下标（从栈底数） */
	consumed: number[];
	/** 合成目标在 after 里的下标；纯出栈时为 null */
	targetIndex: number | null;
}

/**
 * 计算一次栈变化的「合成 / 出栈」语义。
 *
 * 例：
 * - TUPLE：before [p, a, b]、after [p, t] → prefix=1，consumed=[1,2]，target=1
 * - BUILD：before [p, inst, state]、after [p, inst] → prefix=2，consumed=[2]，target=1
 * - POP：  before [p, x]、after [p]      → consumed=[1]，target=null
 */
export function computeStackDiff(
	before: NodeId[],
	after: NodeId[],
	isMergeOp: boolean,
): StackDiff {
	const limit = Math.min(before.length, after.length);
	let prefix = 0;
	while (prefix < limit && before[prefix] === after[prefix]) prefix++;

	const consumed: number[] = [];
	for (let index = prefix; index < before.length; index++) consumed.push(index);

	const targetIndex =
		isMergeOp && after.length > 0 ? Math.min(prefix, after.length - 1) : null;

	return { prefix, consumed, targetIndex };
}
