import type { DashboardSnapshot } from './types';

async function postJson<T>(url: string, body?: unknown): Promise<T> {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined
  });
  if (!res.ok) {
    throw new Error(`Request failed (${res.status})`);
  }
  return (await res.json()) as T;
}

export const api = {
  getState: async (): Promise<DashboardSnapshot> => {
    const res = await fetch('/api/state');
    if (!res.ok) throw new Error(`Failed to load state (${res.status})`);
    return (await res.json()) as DashboardSnapshot;
  },
  start: () => postJson<DashboardSnapshot>('/api/control/start'),
  startMulti: (tabs = 10) => postJson<DashboardSnapshot>('/api/control/start-multi', { tabs }),
  pause: () => postJson<DashboardSnapshot>('/api/control/pause'),
  resume: () => postJson<DashboardSnapshot>('/api/control/resume'),
  stop: () => postJson<DashboardSnapshot>('/api/control/stop'),
  selectAnswer: (questionId: string, optionId: string) =>
    postJson<DashboardSnapshot>('/api/assessments/answer', { questionId, optionId }),
  markReviewed: (questionId: string, reviewed: boolean) =>
    postJson<DashboardSnapshot>('/api/assessments/review', { questionId, reviewed }),
  clearLogs: () => postJson<DashboardSnapshot>('/api/logs/clear'),
  switchCourse: (courseUrl: string, courseName?: string) =>
    postJson<DashboardSnapshot>('/api/course/switch', { courseUrl, courseName }),
  scanCourses: () => postJson<DashboardSnapshot>('/api/courses/scan'),
  addCourse: (courseUrl: string, courseName?: string) =>
    postJson<DashboardSnapshot>('/api/courses/add', { courseUrl, courseName })
};

export function connectLiveSocket(onSnapshot: (snap: DashboardSnapshot) => void): () => void {
  const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  const wsUrl = `${protocol}//${window.location.host}/ws`;
  let ws: WebSocket | null = null;
  let closed = false;
  let retryTimer: number | undefined;

  const open = () => {
    if (closed) return;
    ws = new WebSocket(wsUrl);
    ws.onmessage = (event) => {
      try {
        const data = JSON.parse(event.data) as DashboardSnapshot;
        onSnapshot(data);
      } catch {
        // Ignore malformed messages
      }
    };
    ws.onclose = () => {
      if (!closed) {
        retryTimer = window.setTimeout(open, 2000);
      }
    };
  };

  open();

  return () => {
    closed = true;
    if (retryTimer) window.clearTimeout(retryTimer);
    ws?.close();
  };
}
