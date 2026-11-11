import http, { type IncomingMessage, type ServerResponse, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

export interface LocalTestServer {
  server: Server;
  port: number;
  origin: string;
  close(): Promise<void>;
}

/**
 * Creates and starts a local HTTP test server providing the 10 scenario endpoints.
 */
export async function createLocalTestServer(): Promise<LocalTestServer> {
  const openSockets = new Set<import('node:net').Socket>();

  const server = http.createServer((req: IncomingMessage, res: ServerResponse) => {
    const parsedUrl = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`);
    const pathname = parsedUrl.pathname;

    // Set standard CORS headers for browser fetch support
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');

    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }

    // 1. Root Test Page
    if (pathname === '/') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(`<!DOCTYPE html>
<html>
<head><title>Luxray Test Page</title></head>
<body>
  <h1>Luxray Browser Traffic Capture Test Harness</h1>
  <div id="output">Ready</div>
  <script>
    window.__luxray_done = false;
    window.__luxray_results = {};

    window.triggerJson = () => fetch('/api/json').then(r => r.json());
    window.triggerHtml = () => fetch('/api/html').then(r => r.text());
    window.triggerPost = (data) => fetch('/api/post', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data || { name: 'luxray', test: true })
    }).then(r => r.json());
    window.triggerNotFound = () => fetch('/api/not-found');
    window.triggerDelayed = () => fetch('/api/delayed').then(r => r.json());
    window.triggerRedirect = () => fetch('/api/redirect').then(r => r.json());
    window.triggerFailed = () => fetch('/api/abort').catch(err => ({ error: err.message }));
    window.triggerConcurrent = (count) => {
      const promises = [];
      for (let i = 0; i < count; i++) {
        promises.push(fetch('/api/concurrent?id=' + i).then(r => r.json()));
      }
      return Promise.all(promises);
    };
    window.triggerEmpty = () => fetch('/api/empty');
    window.triggerLarge = () => fetch('/api/large').then(r => r.json());
  </script>
</body>
</html>`);
      return;
    }

    // 2. Scenario 1: JSON response
    if (pathname === '/api/json') {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ status: 'ok', message: 'hello luxray', count: 42 }));
      return;
    }

    // 3. Scenario 2: HTML response
    if (pathname === '/api/html') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end('<!DOCTYPE html><html><body><h1>API Documentation Snapshot</h1></body></html>');
      return;
    }

    // 4. Scenario 3: POST request with JSON body
    if (pathname === '/api/post' && req.method === 'POST') {
      let body = '';
      req.on('data', (chunk) => {
        body += chunk;
      });
      req.on('end', () => {
        try {
          const parsed = JSON.parse(body);
          res.writeHead(201, { 'Content-Type': 'application/json; charset=utf-8' });
          res.end(JSON.stringify({ created: true, received: parsed }));
        } catch {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'invalid json' }));
        }
      });
      return;
    }

    // 5. Scenario 4: HTTP 404
    if (pathname === '/api/not-found') {
      res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: 'Endpoint not found', code: 404 }));
      return;
    }

    // 6. Scenario 5: Delayed response
    if (pathname === '/api/delayed') {
      setTimeout(() => {
        if (!res.writableEnded) {
          res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
          res.end(JSON.stringify({ delayed: true, durationMs: 100 }));
        }
      }, 100);
      return;
    }

    // 7. Scenario 6: Redirect (302)
    if (pathname === '/api/redirect') {
      res.writeHead(302, {
        Location: '/api/json',
        'Content-Type': 'text/plain',
      });
      res.end('Redirecting to /api/json');
      return;
    }

    // 8. Scenario 7: Failed request (Socket destroyed immediately without response)
    if (pathname === '/api/abort') {
      // Intentionally destroy the underlying TCP socket to induce network failure
      req.socket.destroy();
      return;
    }

    // 9. Scenario 8: Multiple concurrent requests
    if (pathname === '/api/concurrent') {
      const id = parsedUrl.searchParams.get('id') ?? '0';
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ concurrentId: id, timestamp: Date.now() }));
      return;
    }

    // 10. Scenario 9: Empty response body (204 No Content)
    if (pathname === '/api/empty') {
      res.writeHead(204);
      res.end();
      return;
    }

    // 11. Scenario 10: Large response body (~120KB JSON payload)
    if (pathname === '/api/large') {
      const largeArray: Array<{ id: number; guid: string; text: string }> = [];
      for (let i = 0; i < 1200; i++) {
        largeArray.push({
          id: i,
          guid: `item-${i}-${'abcdef0123456789'.repeat(4)}`,
          text: `Sample payload content index ${i} with extended metadata attributes`,
        });
      }
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify(largeArray));
      return;
    }

    // Default fallback
    res.writeHead(404);
    res.end('Not Found');
  });

  server.on('connection', (socket) => {
    openSockets.add(socket);
    socket.once('close', () => {
      openSockets.delete(socket);
    });
  });

  await new Promise<void>((resolve, reject) => {
    server.listen(0, '127.0.0.1', () => {
      resolve();
    });
    server.once('error', reject);
  });

  const address = server.address() as AddressInfo;
  const port = address.port;
  const origin = `http://127.0.0.1:${port}`;

  return {
    server,
    port,
    origin,
    close: async () => {
      for (const socket of openSockets) {
        socket.destroy();
      }
      openSockets.clear();
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
      });
    },
  };
}

