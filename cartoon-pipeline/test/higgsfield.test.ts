import { test } from 'node:test';
import assert from 'node:assert/strict';

process.env.HF_API_KEY = 'test-key';
process.env.HF_API_SECRET = 'test-secret';

const { submit, checkStatus, run, extractMediaUrl, uploadFile, higgsfieldCredentials } =
  await import('../src/art/higgsfield.ts');

interface Call { url: string; method: string; headers: Record<string, string>; body?: string }

const realFetch = globalThis.fetch;
function mockFetch(handler: (call: Call) => { status?: number; json?: unknown; body?: Buffer }) {
  const calls: Call[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const call: Call = {
      url: String(input),
      method: init?.method ?? 'GET',
      headers: (init?.headers ?? {}) as Record<string, string>,
      body: typeof init?.body === 'string' ? init.body : undefined,
    };
    calls.push(call);
    const res = handler(call);
    return {
      ok: (res.status ?? 200) < 400,
      status: res.status ?? 200,
      json: async () => res.json,
      text: async () => JSON.stringify(res.json ?? ''),
      arrayBuffer: async () => (res.body ?? Buffer.alloc(0)).buffer,
    };
  }) as typeof fetch;
  return { calls, restore: () => { globalThis.fetch = realFetch; } };
}

test('credentials combine key and secret', () => {
  assert.equal(higgsfieldCredentials(), 'test-key:test-secret');
});

test('submit posts to the application path with the Key auth scheme', async () => {
  const m = mockFetch(() => ({
    json: { request_id: 'req_1', status_url: '/requests/req_1/status', cancel_url: '/requests/req_1/cancel' },
  }));
  try {
    const res = await submit('bytedance/seedream/v4/text-to-image', { prompt: 'a lighthouse' });
    assert.equal(res.request_id, 'req_1');

    const call = m.calls[0]!;
    assert.equal(call.method, 'POST');
    assert.equal(call.url, 'https://platform.higgsfield.ai/bytedance/seedream/v4/text-to-image');
    // The SDK uses `Key <key>:<secret>`, not Bearer.
    assert.equal(call.headers['Authorization'], 'Key test-key:test-secret');
    assert.deepEqual(JSON.parse(call.body!), { prompt: 'a lighthouse' });
  } finally { m.restore(); }
});

test('submit url-encodes the webhook query parameter', async () => {
  const m = mockFetch(() => ({ json: { request_id: 'r', status_url: '/s', cancel_url: '/c' } }));
  try {
    await submit('some/model', {}, 'https://example.com/hook?a=1');
    assert.equal(
      m.calls[0]!.url,
      'https://platform.higgsfield.ai/some/model?hf_webhook=https%3A%2F%2Fexample.com%2Fhook%3Fa%3D1',
    );
  } finally { m.restore(); }
});

test('relative status urls are resolved against the base url', async () => {
  const m = mockFetch(() => ({ json: { status: 'queued' } }));
  try {
    await checkStatus('/requests/req_1/status');
    assert.equal(m.calls[0]!.url, 'https://platform.higgsfield.ai/requests/req_1/status');
  } finally { m.restore(); }
});

test('run polls until completed and returns the payload', async () => {
  let polls = 0;
  const m = mockFetch((call) => {
    if (call.method === 'POST') {
      return { json: { request_id: 'r', status_url: '/requests/r/status', cancel_url: '/requests/r/cancel' } };
    }
    polls++;
    if (polls < 3) return { json: { status: polls === 1 ? 'queued' : 'in_progress' } };
    return { json: { status: 'completed', videos: [{ url: 'https://cdn.example/clip.mp4' }] } };
  });
  try {
    const result = await run({ application: 'x/y', arguments: {}, pollMs: 1 });
    assert.equal(result.status, 'completed');
    assert.equal(polls, 3);
  } finally { m.restore(); }
});

test('run throws a specific error when a job is blocked as NSFW', async () => {
  const m = mockFetch((call) =>
    call.method === 'POST'
      ? { json: { request_id: 'r', status_url: '/s', cancel_url: '/c' } }
      : { json: { status: 'nsfw' } });
  try {
    await assert.rejects(
      () => run({ application: 'x/y', arguments: {}, pollMs: 1 }),
      /NSFW/,
    );
  } finally { m.restore(); }
});

test('extractMediaUrl finds urls at any depth and prefers the right kind', () => {
  const payload = {
    status: 'completed',
    result: { images: [{ url: 'https://cdn/x.png' }], videos: [{ url: 'https://cdn/x.mp4' }] },
  };
  assert.equal(extractMediaUrl(payload, 'video'), 'https://cdn/x.mp4');
  assert.equal(extractMediaUrl(payload, 'image'), 'https://cdn/x.png');
});

test('extractMediaUrl falls back to any url when there is no extension', () => {
  assert.equal(
    extractMediaUrl({ output: { url: 'https://cdn/asset/abc123' } }, 'video'),
    'https://cdn/asset/abc123',
  );
  assert.equal(extractMediaUrl({ status: 'completed' }, 'video'), null);
});

test('extractMediaUrl survives circular payloads', () => {
  const a: Record<string, unknown> = { url: 'https://cdn/a.mp4' };
  a['self'] = a;
  assert.equal(extractMediaUrl(a, 'video'), 'https://cdn/a.mp4');
});

test('uploadFile requests a presigned url then PUTs the bytes', async () => {
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const file = path.join(os.tmpdir(), `hf-upload-${Date.now()}.png`);
  fs.writeFileSync(file, Buffer.alloc(2048, 7));

  const m = mockFetch((call) =>
    call.url.endsWith('/files/generate-upload-url')
      ? { json: { public_url: 'https://cdn/public.png', upload_url: 'https://upload/signed' } }
      : { json: {} });
  try {
    const url = await uploadFile(file);
    assert.equal(url, 'https://cdn/public.png');
    assert.equal(m.calls[0]!.url, 'https://platform.higgsfield.ai/files/generate-upload-url');
    assert.deepEqual(JSON.parse(m.calls[0]!.body!), { content_type: 'image/png' });
    assert.equal(m.calls[1]!.method, 'PUT');
    assert.equal(m.calls[1]!.url, 'https://upload/signed');
  } finally { m.restore(); fs.unlinkSync(file); }
});
