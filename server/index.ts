import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import { WebSocketServer, WebSocket } from 'ws';
import { AutopilotEngine } from './engine.js';

const PORT = Number(process.env.PORT || 3456);
const app = express();
app.use(express.json());

const engine = new AutopilotEngine();

app.get('/api/health', (_req, res) => {
  res.json({ ok: true, service: 'agam-lms-autopilot' });
});

app.get('/api/state', (_req, res) => {
  res.json(engine.getSnapshot());
});

app.post('/api/control/start', async (_req, res) => {
  await engine.start(1);
  res.json({ ok: true, ...engine.getSnapshot() });
});

app.post('/api/control/start-multi', async (req, res) => {
  const { tabs } = (req.body || {}) as { tabs?: number };
  await engine.start(typeof tabs === 'number' ? tabs : 10);
  res.json({ ok: true, ...engine.getSnapshot() });
});

app.post('/api/control/pause', async (_req, res) => {
  await engine.pause();
  res.json({ ok: true, ...engine.getSnapshot() });
});

app.post('/api/control/resume', async (_req, res) => {
  await engine.resume();
  res.json({ ok: true, ...engine.getSnapshot() });
});

app.post('/api/control/stop', async (_req, res) => {
  await engine.stop();
  res.json({ ok: true, ...engine.getSnapshot() });
});

app.post('/api/assessments/answer', (req, res) => {
  const { questionId, optionId } = req.body as { questionId?: string; optionId?: string };
  if (!questionId || !optionId) {
    res.status(400).json({ error: 'questionId and optionId are required' });
    return;
  }
  engine.selectAnswer(questionId, optionId);
  res.json({ ok: true, ...engine.getSnapshot() });
});

app.post('/api/assessments/review', (req, res) => {
  const { questionId, reviewed } = req.body as { questionId?: string; reviewed?: boolean };
  if (!questionId || typeof reviewed !== 'boolean') {
    res.status(400).json({ error: 'questionId and reviewed (boolean) are required' });
    return;
  }
  engine.markQuestionReviewed(questionId, reviewed);
  res.json({ ok: true, ...engine.getSnapshot() });
});

app.post('/api/logs/clear', (_req, res) => {
  engine.clearLogs();
  res.json({ ok: true, ...engine.getSnapshot() });
});

app.post('/api/course/switch', async (req, res) => {
  try {
    const { courseUrl, courseName } = (req.body || {}) as {
      courseUrl?: string;
      courseName?: string;
    };
    if (!courseUrl) {
      res.status(400).json({ error: 'courseUrl is required' });
      return;
    }
    await engine.switchCourse(courseUrl, courseName);
    res.json({ ok: true, ...engine.getSnapshot() });
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

app.post('/api/courses/scan', async (_req, res) => {
  try {
    await engine.scanCourses();
    res.json({ ok: true, ...engine.getSnapshot() });
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

app.post('/api/courses/add', (req, res) => {
  try {
    const { courseUrl, courseName } = (req.body || {}) as {
      courseUrl?: string;
      courseName?: string;
    };
    if (!courseUrl) {
      res.status(400).json({ error: 'courseUrl is required' });
      return;
    }
    engine.addCourse(courseUrl, courseName);
    res.json({ ok: true, ...engine.getSnapshot() });
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

app.get('/api/debug/dom', async (_req, res) => {
  res.json(await engine.inspectDom());
});

// Serve built frontend static files when present
const distDir = path.resolve(process.cwd(), 'dist');
if (fs.existsSync(distDir)) {
  app.use(express.static(distDir));
  app.get('*', (_req, res) => {
    res.sendFile(path.join(distDir, 'index.html'));
  });
}

const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: '/ws' });

wss.on('connection', (ws: WebSocket) => {
  const unsubscribe = engine.subscribe((payload) => {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(payload));
    }
  });
  ws.on('close', () => unsubscribe());
  ws.on('error', () => unsubscribe());
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`AGAM LMS Autopilot server running at http://127.0.0.1:${PORT}`);
});
