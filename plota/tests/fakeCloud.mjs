/**
 * Stand-ins for the three hosted APIs, on loopback.
 *
 * NO REAL API IS EVER CALLED by these tests: there is no key in this container
 * and the egress proxy blocks the vendors' hosts. These servers record the
 * exact request the transport built (method, path, query, headers, parsed body)
 * and answer with a byte-shape copied from each vendor's documented response,
 * which is the half of the contract that can be proved offline.
 */
import http from 'node:http';

const sse = (res, frames, { event = false } = {}) => {
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
  for (const f of frames) {
    if (event && f.type) res.write(`event: ${f.type}\n`);
    res.write(`data: ${JSON.stringify(f)}\n\n`);
  }
  res.end();
};

/**
 * @param {(ctx:{req:import('node:http').IncomingMessage, url:URL, body:any, res:import('node:http').ServerResponse, sse:Function}) => void} handler
 */
async function start(handler) {
  const requests = [];
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      const url = new URL(req.url, 'http://x');
      let body;
      try { body = raw ? JSON.parse(raw) : undefined; } catch { body = { __unparseable: raw }; }
      requests.push({
        method: req.method,
        path: url.pathname,
        query: Object.fromEntries(url.searchParams),
        headers: req.headers,
        body,
      });
      handler({ req, url, body, res, sse: (frames, o) => sse(res, frames, o) });
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  return {
    origin: `http://127.0.0.1:${port}`,
    requests,
    last: () => requests[requests.length - 1],
    close: () => new Promise((r) => server.close(() => r())),
  };
}

/** Text chopped into believable token-sized pieces. */
export const pieces = (text, size = 4) => text.match(new RegExp(`.{1,${size}}`, 'gs')) ?? [];

/**
 * Anthropic /v1/messages + /v1/models.
 * @param {object} o
 * @param {string} [o.reply]      the text the model "generates"
 * @param {string} [o.thinking]   emitted as thinking_delta frames before the text
 * @param {number} [o.status]     answer /v1/messages with this HTTP status instead
 * @param {string} [o.errorBody]  body for that status
 * @param {object} [o.midStreamError] an {type:'error'} frame emitted after a 200
 */
export const startFakeAnthropic = (o = {}) => start(({ url, res, sse }) => {
  if (url.pathname === '/v1/models') {
    if (o.status) { res.writeHead(o.status, { 'content-type': 'application/json' }); res.end(o.errorBody ?? '{}'); return; }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({
      data: [
        { type: 'model', id: 'claude-sonnet-4-5', display_name: 'Claude Sonnet 4.5' },
        { type: 'model', id: 'claude-haiku-4-5', display_name: 'Claude Haiku 4.5' },
      ],
      has_more: false,
    }));
    return;
  }
  if (url.pathname !== '/v1/messages') { res.writeHead(404); res.end('{}'); return; }
  if (o.status) {
    res.writeHead(o.status, { 'content-type': 'application/json' });
    res.end(o.errorBody ?? JSON.stringify({ type: 'error', error: { type: 'x', message: 'nope' } }));
    return;
  }
  const frames = [{ type: 'message_start', message: { id: 'msg_1', model: 'claude-sonnet-4-5' } }];
  if (o.thinking) {
    frames.push({ type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '' } });
    for (const p of pieces(o.thinking)) frames.push({ type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: p } });
    frames.push({ type: 'content_block_stop', index: 0 });
  }
  const text = o.reply ?? 'ready';
  if (text) {
    frames.push({ type: 'content_block_start', index: 1, content_block: { type: 'text', text: '' } });
    for (const p of pieces(text)) frames.push({ type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: p } });
    frames.push({ type: 'content_block_stop', index: 1 });
  }
  if (o.midStreamError) frames.push({ type: 'error', error: { type: 'overloaded_error', message: o.midStreamError } });
  frames.push({ type: 'message_delta', delta: { stop_reason: 'end_turn' } }, { type: 'message_stop' });
  sse(frames, { event: true });
});

/**
 * Gemini /v1beta/models and :streamGenerateContent.
 */
export const startFakeGemini = (o = {}) => start(({ url, res, sse }) => {
  if (url.pathname === '/v1beta/models') {
    if (o.status) { res.writeHead(o.status, { 'content-type': 'application/json' }); res.end(o.errorBody ?? '{}'); return; }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({
      models: [
        { name: 'models/gemini-2.5-flash', supportedGenerationMethods: ['generateContent', 'streamGenerateContent'] },
        { name: 'models/gemini-2.5-pro', supportedGenerationMethods: ['generateContent'] },
        { name: 'models/text-embedding-004', supportedGenerationMethods: ['embedContent'] },
      ],
    }));
    return;
  }
  if (!url.pathname.includes(':streamGenerateContent')) { res.writeHead(404); res.end('{}'); return; }
  if (o.status) {
    res.writeHead(o.status, { 'content-type': 'application/json' });
    res.end(o.errorBody ?? JSON.stringify({ error: { code: o.status, message: 'nope', status: 'INVALID_ARGUMENT' } }));
    return;
  }
  const frames = [];
  if (o.thinking) {
    for (const p of pieces(o.thinking)) frames.push({ candidates: [{ content: { role: 'model', parts: [{ text: p, thought: true }] } }] });
  }
  for (const p of pieces(o.reply ?? 'ready')) {
    frames.push({ candidates: [{ content: { role: 'model', parts: [{ text: p }] } }] });
  }
  frames.push({
    candidates: [{ content: { role: 'model', parts: [] }, finishReason: o.finishReason ?? 'STOP' }],
    usageMetadata: { totalTokenCount: 42 },
  });
  sse(frames);
});

/** OpenAI / Groq — one shape, two hosts. */
export const startFakeOpenAiCloud = (o = {}) => start(({ url, res, sse }) => {
  if (url.pathname.endsWith('/models')) {
    if (o.status) { res.writeHead(o.status, { 'content-type': 'application/json' }); res.end(o.errorBody ?? '{}'); return; }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ object: 'list', data: (o.models ?? ['gpt-4o', 'gpt-5.1']).map((id) => ({ id, object: 'model' })) }));
    return;
  }
  if (!url.pathname.endsWith('/chat/completions')) { res.writeHead(404); res.end('{}'); return; }
  if (o.status) {
    res.writeHead(o.status, { 'content-type': 'application/json' });
    res.end(o.errorBody ?? JSON.stringify({ error: { message: 'nope', type: 'invalid_request_error' } }));
    return;
  }
  const frames = pieces(o.reply ?? 'ready').map((p) => ({ choices: [{ index: 0, delta: { content: p } }] }));
  frames.push({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] });
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  for (const f of frames) res.write(`data: ${JSON.stringify(f)}\n\n`);
  res.write('data: [DONE]\n\n');
  res.end();
});

/** A port with nothing on it — what an unreachable host looks like to fetch. */
export async function deadOrigin() {
  const s = await start(({ res }) => { res.writeHead(200); res.end('{}'); });
  const origin = s.origin;
  await s.close();
  return origin;
}
