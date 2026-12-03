import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  jest,
  mock,
  spyOn,
} from 'bun:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { setImmediate } from 'node:timers/promises';
import { ChromeWebStoreUploadStateError } from '../stores/chrome-web-store-v1.1';
import { ChromeWebStoreV2 } from '../stores/chrome-web-store-v2';
import type { ChromeWebStoreV2Options } from '../utils/config-schema';

const ITEM = '/v2/publishers/test-publisher/items/test-extension';
const FETCH_STATUS = `GET ${ITEM}:fetchStatus`;
const UPLOAD = `POST /upload${ITEM}:upload`;
const PUBLISH = `POST ${ITEM}:publish`;

describe('ChromeWebStoreV2', () => {
  let directory: string;
  let options: ChromeWebStoreV2Options;

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'publish-browser-extension-'));
    const zip = join(directory, 'extension.zip');
    await writeFile(zip, 'zip');
    options = {
      apiVersion: 'v2',
      zip,
      extensionId: 'test-extension',
      publisherId: 'test-publisher',
      serviceAccountAccessToken: 'test-token',
      skipSubmitReview: false,
      cancelPending: false,
    };
  });

  afterEach(async () => {
    jest.useRealTimers();
    mock.restore();
    await rm(directory, { recursive: true, force: true });
  });

  it('publishes right after an upload the store processed synchronously', async () => {
    const fetchMock = mockStore({ uploadState: 'SUCCEEDED' }, [{}]);

    await new ChromeWebStoreV2(options).submit();

    expect(requestsOf(fetchMock)).toEqual([FETCH_STATUS, UPLOAD, PUBLISH]);
  });

  it('keeps polling while an asynchronous upload is in progress, then publishes', async () => {
    const fetchMock = mockStore({ uploadState: 'IN_PROGRESS' }, [
      {},
      { lastAsyncUploadState: 'IN_PROGRESS' },
      { lastAsyncUploadState: 'SUCCEEDED' },
    ]);
    jest.useFakeTimers();

    const submit = new ChromeWebStoreV2(options).submit();
    await setImmediate();
    expect(requestsOf(fetchMock)).toEqual([FETCH_STATUS, UPLOAD]);

    jest.advanceTimersByTime(5000);
    await setImmediate();
    expect(requestsOf(fetchMock)).toEqual([FETCH_STATUS, UPLOAD, FETCH_STATUS]);

    jest.advanceTimersByTime(5000);
    await submit;

    expect(requestsOf(fetchMock)).toEqual([
      FETCH_STATUS,
      UPLOAD,
      FETCH_STATUS,
      FETCH_STATUS,
      PUBLISH,
    ]);
    expect(jest.getTimerCount()).toBe(0);
  });

  it('fails without publishing when an asynchronous upload fails', async () => {
    const fetchMock = mockStore({ uploadState: 'IN_PROGRESS' }, [
      {},
      { lastAsyncUploadState: 'FAILED' },
    ]);
    jest.useFakeTimers();

    const failure = new ChromeWebStoreV2(options).submit().catch(e => e);
    await setImmediate();
    jest.advanceTimersByTime(5000);
    const error = await failure;

    expect(error).toBeInstanceOf(ChromeWebStoreUploadStateError);
    expect(error.message).toContain('FAILED');
    expect(requestsOf(fetchMock)).toEqual([FETCH_STATUS, UPLOAD, FETCH_STATUS]);
    expect(jest.getTimerCount()).toBe(0);
  });

  it('fails with Timeout, without publishing, when the asynchronous upload outlasts uploadTimeout', async () => {
    const fetchMock = mockStore({ uploadState: 'IN_PROGRESS' }, [
      {},
      { lastAsyncUploadState: 'IN_PROGRESS' },
    ]);
    jest.useFakeTimers();

    const failure = new ChromeWebStoreV2({ ...options, uploadTimeout: 7 })
      .submit()
      .catch(e => e);
    await setImmediate();
    jest.advanceTimersByTime(5000);
    await setImmediate();
    expect(Bun.peek.status(failure)).toBe('pending');
    jest.advanceTimersByTime(5000);
    const error = await failure;

    expect(error.message).toBe('Timeout');
    expect(requestsOf(fetchMock)).toEqual([FETCH_STATUS, UPLOAD, FETCH_STATUS]);
    expect(jest.getTimerCount()).toBe(0);
  });

  it('fails at once, keeping the upload response, when the upload fails synchronously', async () => {
    const fetchMock = mockStore(
      { uploadState: 'FAILED', itemId: 'test-extension' },
      [{}],
    );

    const error = await new ChromeWebStoreV2(options).submit().catch(e => e);

    expect(error).toBeInstanceOf(ChromeWebStoreUploadStateError);
    expect(error.cause).toEqual({
      uploadState: 'FAILED',
      itemId: 'test-extension',
    });
    expect(requestsOf(fetchMock)).toEqual([FETCH_STATUS, UPLOAD]);
  });
});

/**
 * Answers every store request: `upload` with `uploadResponse`, each
 * `fetchStatus` with the next entry of `statusResponses`, `publish` with a
 * pending review. A request the fixture has no answer for fails the test.
 */
function mockStore(uploadResponse: unknown, statusResponses: unknown[]) {
  const answer = async (
    input: string | URL | Request,
    init: RequestInit = {},
  ): Promise<Response> => {
    const action = new URL(String(input)).pathname.split(':').pop();
    switch (action) {
      case 'fetchStatus':
        if (statusResponses.length === 0)
          throw new Error(`No status response left for ${String(input)}`);
        return Response.json(statusResponses.shift());
      case 'upload':
        if (init.body instanceof Readable) init.body.destroy();
        return Response.json(uploadResponse);
      case 'publish':
        return Response.json({ state: 'PENDING_REVIEW' });
      default:
        throw new Error(
          `Unexpected request: ${init.method ?? 'GET'} ${String(input)}`,
        );
    }
  };
  return spyOn(globalThis, 'fetch').mockImplementation(
    answer as unknown as typeof fetch,
  );
}

/** The requests the mock saw, as `METHOD path`, in order. */
function requestsOf(fetchMock: ReturnType<typeof mockStore>): string[] {
  return fetchMock.mock.calls.map(
    ([input, init]) =>
      `${init?.method ?? 'GET'} ${new URL(String(input)).pathname}`,
  );
}
