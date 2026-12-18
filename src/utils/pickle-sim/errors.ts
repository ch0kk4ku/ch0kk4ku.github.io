import type { ErrorType, SimError } from "./types";

/**
 * 内部失败信号。decode / execute 内部一律抛这个，边界处转成 SimError，
 * 这样 UI 只看到可序列化的错误对象，调试时也能直接从栈里看出是哪条指令崩的。
 */
export class PickleFailure extends Error {
	readonly type: ErrorType;
	offset: number | undefined;

	constructor(type: ErrorType, message: string, offset?: number) {
		super(message);
		this.name = type;
		this.type = type;
		this.offset = offset;
	}

	toSimError(): SimError {
		return { type: this.type, message: this.message, offset: this.offset };
	}
}
