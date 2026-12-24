/**
 * A stand-in for the Ollama daemon: /api/version, /api/tags and a streaming
 * /api/chat that emits NDJSON one token at a time.
 *
 * Used by tests/aiOllama.test.mjs (node fetch) and by the Playwright harness in
 * /home/claude/tool/scratch, including a `cors: false` variant that answers
 * every request but sends no Access-Control-Allow-Origin — exactly what a
 * default `ollama serve` does to a browser page.
 */
import http from 'node:http';

export const DEFAULT_MODELS = [
  {
    name: 'llama3.2:3b',
    model: 'llama3.2:3b',
    size: 2019393189,
    details: { family: 'llama', parameter_size: '3.2B', quantization_level: 'Q4_K_M' },
  },
  {
    name: 'qwen2.5:7b-instruct',
    model: 'qwen2.5:7b-instruct',
    size: 4683087519,
    details: { family: 'qwen2', parameter_size: '7.6B', quantization_level: 'Q4_K_M' },
  },
  {
    name: 'nomic-embed-text:latest',
    model: 'nomic-embed-text:latest',
    size: 274302450,
    details: { family: 'nomic-bert', parameter_size: '137M', quantization_level: 'F16' },
  },
];

/** Chop a string into believable token-sized pieces. */
export const tokenise = (text, size = 12) => {
  const out = [];
  for (let i = 0; i < text.length; i += size) out.push(text.slice(i, i + size));
  return out;
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * @param {object} opts
 * @param {number} [opts.port]            0 for an ephemeral port
 * @param {string} [opts.host]            bind address ('::' also answers on ::1, which is what "localhost" resolves to in Chromium)
 * @param {boolean} [opts.cors]           false ⇒ never send CORS headers (the default daemon)
 * @param {string} [opts.origins]         value echoed as Access-Control-Allow-Origin when cors is true
 * @param {string} [opts.version]         reported by /api/version ('' ⇒ 404, like very old builds)
 * @param {Array} [opts.models]
 * @param {string|function} [opts.reply]  the assistant text, or (body) => text
 * @param {string|function} [opts.thinking] chain-of-thought text, or (body) => text.
 *        Emitted as chunks whose `message.content` is "" and whose
 *        `message.thinking` carries the token — the exact shape a reasoning
 *        model such as gemma4-q6 puts on the wire.
 * @param {boolean} [opts.rejectThink]    answer 400 "json: unknown field \"think\""
 *        whenever the request carries a `think` field, the way a pre-0.9 daemon does
 * @param {number} [opts.tokenDelayMs]
 * @param {boolean} [opts.failChat]       answer /api/chat with HTTP 500
 */
export async function startFakeOllama(opts = {}) {
  const {
    port = 0,
    host = '127.0.0.1',
    cors = true,
    origins = '*',
    version = '0.5.7',
    models = DEFAULT_MODELS,
    reply = '{"note":"ok","ops":[]}',
    thinking = '',
    rejectThink = false,
    tokenDelayMs = 5,
    failChat = false,
  } = opts;

  const requests = [];

  const setCors = (res) => {
    if (!cors) return;
    res.setHeader('access-control-allow-origin', origins);
    res.setHeader('access-control-allow-headers', 'content-type, authorization');
    res.setHeader('access-control-allow-methods', 'GET, POST, OPTIONS');
  };

  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost');
    requests.push({ method: req.method, path: url.pathname });
    setCors(res);

    if (req.method === 'OPTIONS') {
      res.writeHead(cors ? 204 : 403);
      res.end();
      return;
    }

    if (url.pathname === '/api/version') {
      if (!version) { res.writeHead(404); res.end('not found'); return; }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ version }));
      return;
    }

    if (url.pathname === '/api/tags') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ models }));
      return;
    }

    if (url.pathname === '/api/chat' && req.method === 'POST') {
      let raw = '';
      req.on('data', (c) => { raw += c; });
      req.on('end', () => {
        let body = {};
        try { body = JSON.parse(raw); } catch { /* keep {} */ }
        requests[requests.length - 1].body = body;

        if (failChat) {
          res.writeHead(500, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ error: `model "${body.model}" not found, try pulling it first` }));
          return;
        }

        // An Ollama older than 0.9 does not know the field and rejects the
        // whole request rather than ignoring it.
        if (rejectThink && body.think !== undefined) {
          res.writeHead(400, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ error: 'json: unknown field "think"' }));
          return;
        }

        const text = typeof reply === 'function' ? reply(body) : reply;
        const think = typeof thinking === 'function' ? thinking(body) : thinking;
        res.writeHead(200, { 'content-type': 'application/x-ndjson' });
        void (async () => {
          // Reasoning first, in the separate channel, with content held at "".
          for (const tok of tokenise(think)) {
            res.write(JSON.stringify({
              model: body.model ?? 'unknown',
              created_at: new Date().toISOString(),
              message: { role: 'assistant', content: '', thinking: tok },
              done: false,
            }) + '\n');
            if (tokenDelayMs) await sleep(tokenDelayMs);
          }
          for (const tok of tokenise(text)) {
            res.write(JSON.stringify({
              model: body.model ?? 'unknown',
              created_at: new Date().toISOString(),
              message: { role: 'assistant', content: tok },
              done: false,
            }) + '\n');
            if (tokenDelayMs) await sleep(tokenDelayMs);
          }
          res.write(JSON.stringify({
            model: body.model ?? 'unknown',
            message: { role: 'assistant', content: '' },
            done: true,
            done_reason: 'stop',
            total_duration: 1234567890,
            eval_count: 42,
          }) + '\n');
          res.end();
        })();
      });
      return;
    }

    res.writeHead(404, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: 'not found' }));
  });

  await new Promise((resolve) => server.listen(port, host, resolve));
  const actual = server.address().port;
  return {
    port: actual,
    url: `http://127.0.0.1:${actual}`,
    requests,
    close: () => new Promise((r) => server.close(() => r())),
  };
}
