import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import { WebSocket, WebSocketServer } from 'ws';
import { createApiApp } from './server/app.ts';
import { getDb } from './server/db.ts';
import { seedDemoDatabase } from './server/seed.ts';
import { TelemetrySimulator } from './server/simulator.ts';
import type { RealtimeEvent } from './server/types.ts';

async function startServer() {
  const PORT = Number(process.env.PORT) || 3000;
  const isProd = process.env.NODE_ENV === 'production';

  const db = getDb();
  const seedResult = seedDemoDatabase(db);
  if (seedResult.seeded) {
    console.log('[SIGNALMIND] Seeded SQLite database with simulated baseline, anomalies, incidents, and alerts.');
  }

  const wss = new WebSocketServer({ noServer: true });
  const broadcast = (event: RealtimeEvent) => {
    const encoded = JSON.stringify(event);
    for (const client of wss.clients) {
      if (client.readyState === WebSocket.OPEN) {
        client.send(encoded);
      }
    }
  };

  const getConnectedClients = () => {
    let count = 0;
    for (const client of wss.clients) {
      if (client.readyState === WebSocket.OPEN) count++;
    }
    return count;
  };

  const simulator = new TelemetrySimulator(db, broadcast);

  const app = createApiApp({
    db,
    simulator,
    broadcast,
    getConnectedClients,
  });

  // Frontend middleware (Vite in dev, dist/ static in prod)
  const distDir = path.resolve(process.cwd(), 'dist');
  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else if (fs.existsSync(distDir)) {
    app.use(express.static(distDir));
    app.get(/^(?!\/api|\/ws).*/, (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  const server = http.createServer(app);

  // Attach WebSocket upgrade handling strictly on /ws path
  server.on('upgrade', (req, socket, head) => {
    const reqUrl = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    if (reqUrl.pathname !== '/ws') {
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      wss.emit('connection', ws, req);
    });
  });

  wss.on('connection', (ws) => {
    const count = getConnectedClients();
    ws.send(
      JSON.stringify({
        type: 'connection:init',
        payload: {
          simulator: simulator.getState(),
          connectedClients: count,
          serverTime: new Date().toISOString(),
        },
      } satisfies RealtimeEvent)
    );
    broadcast({ type: 'presence:count', payload: { connectedClients: count } });

    ws.on('message', (raw) => {
      try {
        const msg = JSON.parse(raw.toString()) as { type?: string };
        if (msg.type === 'ping') {
          ws.send(JSON.stringify({ type: 'pong', payload: { time: new Date().toISOString() } }));
        }
      } catch {
        // Ignore malformed client frames
      }
    });

    ws.on('close', () => {
      broadcast({ type: 'presence:count', payload: { connectedClients: getConnectedClients() } });
    });
  });

  server.listen(PORT, '0.0.0.0', () => {
    console.log(`[SIGNALMIND] Server running on http://0.0.0.0:${PORT} (WebSocket at /ws)`);
  });
}

startServer().catch((err) => {
  console.error('[SIGNALMIND] Fatal startup error:', err);
  process.exit(1);
});
