/**
 * Test helper: relays a real MP3 stream, then misbehaves on cue, to simulate network failures.
 *
 *   npm run flaky-proxy                 # listens on http://127.0.0.1:8765
 *   http://127.0.0.1:8765/?mode=stall&after=6&url=<upstream>   # relay 6 s, then keep the socket open but send nothing
 *   http://127.0.0.1:8765/?mode=close&after=6&url=<upstream>   # relay 6 s, then end the response
 *   http://127.0.0.1:8765/?mode=reset&after=6&url=<upstream>   # relay 6 s, then destroy the socket
 */
import { createServer } from 'node:http';

const PORT = Number(process.env.PORT ?? 8765);
const DEFAULT_UPSTREAM = 'https://st01.sslstream.dlf.de/dlf/01/128/mp3/stream.mp3';

const server = createServer(async (req, res) => {
  const q = new URL(req.url ?? '/', `http://127.0.0.1:${PORT}`).searchParams;
  const mode = q.get('mode') ?? 'stall';
  const afterMs = Number(q.get('after') ?? 6) * 1000;
  const upstreamUrl = q.get('url') ?? DEFAULT_UPSTREAM;
  const abort = new AbortController();
  const t0 = Date.now();
  const log = (m: string) => console.log(`[proxy ${((Date.now() - t0) / 1000).toFixed(1)}s] ${m}`);

  req.on('close', () => abort.abort());
  try {
    const upstream = await fetch(upstreamUrl, { signal: abort.signal });
    res.writeHead(upstream.status, { 'content-type': upstream.headers.get('content-type') ?? 'audio/mpeg' });
    log(`relaying ${upstreamUrl} (${mode} after ${afterMs / 1000}s)`);
    for await (const chunk of upstream.body!) {
      if (Date.now() - t0 >= afterMs) break;
      res.write(chunk);
    }
    abort.abort(); // stop reading upstream
    if (mode === 'close') { log('ending response'); res.end(); }
    else if (mode === 'reset') { log('destroying socket'); req.socket.destroy(); }
    else log('stalling (socket stays open, no data)');
  } catch (err) {
    if (!abort.signal.aborted) { log(`upstream error: ${(err as Error).message}`); res.destroy(); }
  }
});

server.listen(PORT, '127.0.0.1', () => console.log(`flaky proxy on http://127.0.0.1:${PORT}`));
