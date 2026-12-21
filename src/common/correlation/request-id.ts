import { AsyncLocalStorage } from 'async_hooks';

export const REQUEST_ID_HEADER = 'x-request-id';

const storage = new AsyncLocalStorage<string>();

/** ID of the request being handled, or undefined outside of a request. */
export const getRequestId = (): string | undefined => storage.getStore();

export const runWithRequestId = <T>(requestId: string, fn: () => T): T =>
  storage.run(requestId, fn);
