import fs from 'node:fs';
import path from 'node:path';
import type { DashboardState, DashboardStats } from './types.js';

export const DEFAULT_COURSE_URL =
  'https://app.agamlms.in/lms/student/#mcs%7C51%7CSPOKEN%20ENGLISH';

export const DATA_DIR = path.resolve(process.cwd(), 'data');
export const STATE_FILE = path.join(DATA_DIR, 'state.json');
export const PROFILE_DIR = path.join(DATA_DIR, 'chrome-profile');

const MAX_LOGS = 250;

export function createInitialState(): DashboardState {
  return {
    courseUrl: DEFAULT_COURSE_URL,
    courseName: 'Spoken English',
    engineStatus: 'IDLE',
    browserStatus: 'DISCONNECTED',
    loginStatus: 'UNKNOWN',
    currentOperation: 'Idle — ready to connect',
    lastCompletedActivity: null,
    lastError: null,
    currentVideoId: null,
    nextVideoId: null,
    videos: [],
    assessments: [],
    logs: [],
    startedAt: null,
    updatedAt: new Date().toISOString(),
    reportSummary: null,
    activeTabs: 0
  };
}

export function computeStats(state: DashboardState): DashboardStats {
  const totalVideos = state.videos.length;
  const completedVideos = state.videos.filter((v) => v.status === 'completed').length;
  const pendingVideos = totalVideos - completedVideos;

  const totalAssessments = state.assessments.length;
  const completedAssessments = state.assessments.filter((a) => a.status === 'completed').length;
  const pendingAssessments = totalAssessments - completedAssessments;

  const allQuestions = state.assessments.flatMap((a) => a.questions);
  const declaredQuestions = state.assessments.reduce(
    (sum, a) => sum + Math.max(a.questionCount, a.questions.length),
    0
  );
  const availableQuestions = allQuestions.length;
  const reviewedQuestions = allQuestions.filter((q) => q.reviewed).length;
  const questionsRequiringAnswer = allQuestions.filter(
    (q) => q.requiresUserAnswer && !q.selectedOptionId
  ).length;

  return {
    totalVideos,
    completedVideos,
    pendingVideos,
    totalAssessments,
    completedAssessments,
    pendingAssessments,
    totalMcqQuestions: declaredQuestions,
    availableQuestions,
    reviewedQuestions,
    questionsRequiringAnswer
  };
}

export class LocalStorage {
  private ensureDirs(): void {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.mkdirSync(PROFILE_DIR, { recursive: true });
  }

  load(): DashboardState {
    this.ensureDirs();
    if (!fs.existsSync(STATE_FILE)) {
      return createInitialState();
    }
    try {
      const raw = fs.readFileSync(STATE_FILE, 'utf-8');
      const parsed = JSON.parse(raw) as Partial<DashboardState>;
      const base = createInitialState();
      return {
        ...base,
        ...parsed,
        // Always reset transient runtime states on fresh server start
        engineStatus: 'IDLE',
        browserStatus: 'DISCONNECTED',
        loginStatus: 'UNKNOWN',
        currentOperation:
          parsed.videos && parsed.videos.length > 0
            ? 'Loaded saved session — click START to resume'
            : 'Idle — ready to connect',
        videos: Array.isArray(parsed.videos) ? parsed.videos : [],
        assessments: Array.isArray(parsed.assessments) ? parsed.assessments : [],
        logs: Array.isArray(parsed.logs) ? parsed.logs.slice(-MAX_LOGS) : [],
        updatedAt: new Date().toISOString()
      };
    } catch {
      return createInitialState();
    }
  }

  save(state: DashboardState): void {
    this.ensureDirs();
    state.updatedAt = new Date().toISOString();
    if (state.logs.length > MAX_LOGS) {
      state.logs = state.logs.slice(-MAX_LOGS);
    }
    const tmpPath = `${STATE_FILE}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(state, null, 2), 'utf-8');
    fs.renameSync(tmpPath, STATE_FILE);
  }
}
