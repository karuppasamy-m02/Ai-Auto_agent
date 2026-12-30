export type EngineStatus =
  | 'IDLE'
  | 'CONNECTING'
  | 'WAITING_LOGIN'
  | 'SCANNING'
  | 'RUNNING_VIDEO'
  | 'SCANNING_ASSESSMENTS'
  | 'PAUSED'
  | 'STOPPING'
  | 'COMPLETED'
  | 'ERROR';

export type BrowserStatus = 'DISCONNECTED' | 'CONNECTING' | 'CONNECTED' | 'ERROR';
export type LoginStatus = 'UNKNOWN' | 'LOGGED_OUT' | 'WAITING_AUTH' | 'LOGGED_IN';
export type VideoStatus = 'pending' | 'in_progress' | 'completed' | 'locked' | 'error';
export type AssessmentStatus = 'pending' | 'available' | 'in_progress' | 'completed' | 'locked';

export interface VideoItem {
  id: string;
  title: string;
  module: string;
  url: string;
  order: number;
  status: VideoStatus;
  durationSec: number;
  currentTimeSec: number;
  progressPct: number;
  playbackRate: number;
  lastAttemptAt?: string;
  completedAt?: string;
  error?: string;
}

export interface AssessmentOption {
  id: string;
  label: string;
  text: string;
}

export interface McqQuestion {
  id: string;
  assessmentId: string;
  assessmentTitle: string;
  index: number;
  prompt: string;
  options: AssessmentOption[];
  selectedOptionId?: string;
  reviewed: boolean;
  requiresUserAnswer: boolean;
  explanation: string;
  correctOptionId?: string;
  correctAnswerText?: string;
  lmsFeedback?: string;
  source: 'lms_dom' | 'lms_review';
}

export interface AssessmentItem {
  id: string;
  title: string;
  module: string;
  url: string;
  status: AssessmentStatus;
  questionCount: number;
  questions: McqQuestion[];
  lastScannedAt?: string;
}

export interface ActivityLogEntry {
  id: string;
  timestamp: string;
  level: 'info' | 'success' | 'warning' | 'error';
  message: string;
  detail?: string;
}

export interface DashboardStats {
  totalVideos: number;
  completedVideos: number;
  pendingVideos: number;
  totalAssessments: number;
  completedAssessments: number;
  pendingAssessments: number;
  totalMcqQuestions: number;
  availableQuestions: number;
  reviewedQuestions: number;
  questionsRequiringAnswer: number;
}

export interface CourseOption {
  id: string;
  name: string;
  url: string;
}

export interface DashboardState {
  courseUrl: string;
  courseName: string;
  courses: CourseOption[];
  engineStatus: EngineStatus;
  browserStatus: BrowserStatus;
  loginStatus: LoginStatus;
  currentOperation: string;
  lastCompletedActivity: string | null;
  lastError: string | null;
  currentVideoId: string | null;
  nextVideoId: string | null;
  videos: VideoItem[];
  assessments: AssessmentItem[];
  logs: ActivityLogEntry[];
  startedAt: string | null;
  updatedAt: string;
  reportSummary: string | null;
  activeTabs: number;
}

export interface DashboardSnapshot {
  state: DashboardState;
  stats: DashboardStats;
}
