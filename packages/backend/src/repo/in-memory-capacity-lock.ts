import { AsyncLocalStorage } from "node:async_hooks";

// In-memory admission awaits repository reads, so mutations must share its gate.
const capacityLockStorage = new AsyncLocalStorage<boolean>();
let pending: Promise<unknown> = Promise.resolve();

export async function withInMemoryCapacityLock<T>(
	operation: () => T | Promise<T>,
): Promise<T> {
	if (capacityLockStorage.getStore()) {
		return operation();
	}
	const previous = pending;
	let release!: () => void;
	pending = new Promise<void>((resolve) => {
		release = resolve;
	});
	await previous;
	try {
		return await capacityLockStorage.run(true, operation);
	} finally {
		release();
	}
}
