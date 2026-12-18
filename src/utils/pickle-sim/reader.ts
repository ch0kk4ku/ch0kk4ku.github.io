import { PickleFailure } from "./errors";

interface Frame {
	index: number;
	/** 帧数据的绝对起点 */
	start: number;
	/** 声明的帧长度 */
	size: number;
	/** 实际可读到的帧末尾（EOF 时可能小于 start + size） */
	end: number;
	/** 帧内已消费字节 */
	offset: number;
}

/**
 * 逐字节复刻 CPython 3.12 pickle.py 的 _Unframer（Lib/pickle.py:257-311）。
 *
 * 关键点：
 * - read/readline 在帧内读剩 0 字节时，会退回文件流继续读（零长帧）；
 * - 帧内不足 n 字节直接报 "pickle exhausted before end of frame"；
 * - 帧内 readline 没有换行符也报同一个错；
 * - FRAME 在上一帧尚未读完时报 "beginning of a new frame before end of current frame"。
 */
export class ByteReader {
	readonly bytes: Uint8Array;
	/** 文件读指针（绝对偏移） */
	pos = 0;
	frame: Frame | null = null;
	frameCount = 0;

	constructor(bytes: Uint8Array) {
		this.bytes = bytes;
	}

	/** 当前逻辑位置（帧内时为帧起点 + 帧内偏移），与 pickletools 的 pos 一致 */
	get streamPos(): number {
		return this.frame ? this.frame.start + this.frame.offset : this.pos;
	}

	get frameIndex(): number {
		return this.frame ? this.frame.index : -1;
	}

	private fileRead(n: number): Uint8Array {
		const end = Math.min(this.pos + n, this.bytes.length);
		const data = this.bytes.subarray(this.pos, end);
		this.pos = end;
		return data;
	}

	private fileReadLine(): Uint8Array {
		const idx = this.bytes.indexOf(0x0a, this.pos);
		const end = idx === -1 ? this.bytes.length : idx + 1;
		const data = this.bytes.subarray(this.pos, end);
		this.pos = end;
		return data;
	}

	/** 对应 _Unframer.read；返回长度可能小于 n（仅当无帧且到达 EOF） */
	read(n: number): Uint8Array {
		const frame = this.frame;
		if (frame) {
			const remaining = frame.end - frame.offset;
			if (remaining === 0 && n !== 0) {
				this.frame = null;
				return this.fileRead(n);
			}
			if (remaining < n) {
				throw new PickleFailure(
					"UnpicklingError",
					"pickle exhausted before end of frame",
				);
			}
			const start = frame.start + frame.offset;
			frame.offset += n;
			return this.bytes.subarray(start, start + n);
		}
		return this.fileRead(n);
	}

	readInto(target: Uint8Array): number {
		const data = this.read(target.length);
		target.set(data.subarray(0, target.length));
		return data.length;
	}

	/** 对应 _Unframer.readline；帧内没有换行符时报错 */
	readLine(): Uint8Array {
		const frame = this.frame;
		if (frame) {
			const remaining = frame.end - frame.offset;
			if (remaining === 0) {
				this.frame = null;
				return this.fileReadLine();
			}
			const start = frame.start + frame.offset;
			const idx = this.bytes.indexOf(0x0a, start);
			if (idx === -1 || idx >= frame.end) {
				throw new PickleFailure(
					"UnpicklingError",
					"pickle exhausted before end of frame",
				);
			}
			frame.offset = idx + 1 - frame.start;
			return this.bytes.subarray(start, idx + 1);
		}
		return this.fileReadLine();
	}

	/** 对应 _Unframer.load_frame */
	loadFrame(size: number): void {
		if (this.frame && this.frame.end - this.frame.offset !== 0) {
			throw new PickleFailure(
				"UnpicklingError",
				"beginning of a new frame before end of current frame",
			);
		}
		const start = this.pos;
		const data = this.fileRead(size);
		if (data.length < size) {
			// CPython 的 C 实现在这里报截断；纯 Python 版要等到读帧内数据时才报
			throw new PickleFailure("UnpicklingError", "pickle data was truncated");
		}
		this.frame = {
			index: this.frameCount++,
			start,
			size,
			end: start + data.length,
			offset: 0,
		};
	}
}
