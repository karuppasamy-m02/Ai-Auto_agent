import { useEffect, useMemo, useState } from 'react';
import { Pause, Play, Plus, RefreshCw, RotateCcw, Square } from 'lucide-react';
import { api, connectLiveSocket } from './api';
import type { DashboardSnapshot, McqQuestion } from './types';

function formatDuration(sec: number): string {
  if (!Number.isFinite(sec) || sec <= 0) return '0:00';
  const total = Math.floor(sec);
  const mins = Math.floor(total / 60);
  const rem = total % 60;
  return `${mins}:${rem.toString().padStart(2, '0')}`;
}

function formatTime(iso: string): string {
  try {
    return new Date(iso).toLocaleTimeString([], {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit'
    });
  } catch {
    return '';
  }
}

export default function App() {
  const [snapshot, setSnapshot] = useState<DashboardSnapshot | null>(null);
  const [actionBusy, setActionBusy] = useState(false);
  const [uiError, setUiError] = useState<string | null>(null);
  const [practiceMode, setPracticeMode] = useState(false);
  const [showAddCourse, setShowAddCourse] = useState(false);
  const [newCourseUrl, setNewCourseUrl] = useState('');
  const [newCourseName, setNewCourseName] = useState('');

  useEffect(() => {
    let active = true;
    api
      .getState()
      .then((snap) => {
        if (active) setSnapshot(snap);
      })
      .catch((err: Error) => {
        if (active) setUiError(err.message);
      });

    const disconnect = connectLiveSocket((snap) => {
      if (active) {
        setSnapshot(snap);
        setUiError(null);
      }
    });

    return () => {
      active = false;
      disconnect();
    };
  }, []);

  const state = snapshot?.state;
  const stats = snapshot?.stats;

  const currentVideo = useMemo(() => {
    if (!state) return null;
    return (
      state.videos.find((v) => v.id === state.currentVideoId) ??
      state.videos.find((v) => v.status === 'in_progress') ??
      null
    );
  }, [state]);

  const nextVideo = useMemo(() => {
    if (!state) return null;
    return (
      state.videos.find((v) => v.id === state.nextVideoId) ??
      state.videos.find((v) => v.id !== currentVideo?.id && v.status === 'pending') ??
      null
    );
  }, [state, currentVideo]);

  const activeVideos = useMemo(() => {
    if (!state) return [];
    const inProg = state.videos.filter((v) => v.status === 'in_progress');
    if (inProg.length > 0) return inProg.slice(0, 10);
    if (currentVideo) return [currentVideo];
    return [];
  }, [state, currentVideo]);

  const allQuestions = useMemo<McqQuestion[]>(() => {
    if (!state) return [];
    const list = state.assessments.flatMap((a) => a.questions);
    return practiceMode ? list.filter((q) => !q.reviewed || q.requiresUserAnswer) : list;
  }, [state, practiceMode]);

  const courses = useMemo(() => {
    if (!state) return [];
    if (Array.isArray(state.courses) && state.courses.length > 0) return state.courses;
    return [
      {
        id: '51',
        name: 'SPOKEN ENGLISH',
        url: 'https://app.agamlms.in/lms/student/#mcs%7C51%7CSPOKEN%20ENGLISH'
      },
      {
        id: '53',
        name: 'LIFE SKILLS',
        url: 'https://app.agamlms.in/lms/student/#mcs%7C53%7CLIFE%20SKILLS'
      }
    ];
  }, [state]);

  const runAction = async (fn: () => Promise<DashboardSnapshot>) => {
    setActionBusy(true);
    setUiError(null);
    try {
      const next = await fn();
      setSnapshot(next);
    } catch (err) {
      setUiError((err as Error).message);
    } finally {
      setActionBusy(false);
    }
  };

  if (!state || !stats) {
    return (
      <div className="page">
        <header className="header">
          <div className="brand">
            <h1>AGAM LMS AUTOPILOT</h1>
            <p>Connecting to local automation server...</p>
          </div>
        </header>
        {uiError ? <div className="notice-box error">{uiError}</div> : null}
      </div>
    );
  }

  const isRunning =
    state.engineStatus === 'CONNECTING' ||
    state.engineStatus === 'WAITING_LOGIN' ||
    state.engineStatus === 'SCANNING' ||
    state.engineStatus === 'RUNNING_VIDEO' ||
    state.engineStatus === 'SCANNING_ASSESSMENTS';
  const isPaused = state.engineStatus === 'PAUSED';
  const isStopping = state.engineStatus === 'STOPPING';

  const browserPillClass =
    state.browserStatus === 'CONNECTED'
      ? 'ok'
      : state.browserStatus === 'CONNECTING'
        ? 'warn'
        : state.browserStatus === 'ERROR'
          ? 'err'
          : '';

  const loginPillClass =
    state.loginStatus === 'LOGGED_IN'
      ? 'ok'
      : state.loginStatus === 'WAITING_AUTH'
        ? 'warn'
        : state.loginStatus === 'LOGGED_OUT'
          ? 'err'
          : '';

  const isCourseActive = (course: { id: string; url: string }) => {
    if (!state) return false;
    if (state.courseUrl === course.url) return true;
    try {
      return decodeURIComponent(state.courseUrl).includes(`#mcs|${course.id}|`);
    } catch {
      return false;
    }
  };

  const handleAddCourse = async (e: React.FormEvent) => {
    e.preventDefault();
    const url = newCourseUrl.trim();
    if (!url) return;
    await runAction(() => api.addCourse(url, newCourseName.trim() || undefined));
    setNewCourseUrl('');
    setNewCourseName('');
    setShowAddCourse(false);
  };

  return (
    <div className="page">
      {/* HEADER */}
      <header className="header">
        <div className="brand">
          <h1>AGAM LMS AUTOPILOT</h1>
          <p>{state.courseName} — Single-Page Autonomous Learning Dashboard</p>
        </div>
        <div className="status-group">
          <span className={`pill ${browserPillClass}`}>
            <span className="dot" />
            Browser: {state.browserStatus}
          </span>
          <span className={`pill ${loginPillClass}`}>
            <span className="dot" />
            LMS Login: {state.loginStatus.replace('_', ' ')}
          </span>
        </div>
      </header>

      {/* COURSE TAG SELECTOR */}
      <section className="course-bar" aria-label="Course Selector">
        <div className="course-bar-row">
          <span className="course-bar-label">Courses</span>
          <div className="course-tags">
            {courses.map((course) => {
              const active = isCourseActive(course);
              return (
                <button
                  key={course.id}
                  className={`course-tag ${active ? 'active' : ''}`}
                  disabled={actionBusy || isRunning || isStopping}
                  onClick={() => runAction(() => api.switchCourse(course.url, course.name))}
                  title={course.url}
                >
                  {course.name}
                </button>
              );
            })}
          </div>
          <div className="course-actions">
            <button
              className="btn btn-sm"
              disabled={actionBusy || isRunning || isStopping}
              onClick={() => runAction(api.scanCourses)}
              title="Scan all enrolled courses from https://app.agamlms.in/"
            >
              <RefreshCw size={12} /> Scan All
            </button>
            <button
              className="btn btn-sm"
              disabled={actionBusy || isRunning || isStopping}
              onClick={() => setShowAddCourse((v) => !v)}
              title="Add a course URL tag manually"
            >
              <Plus size={12} /> Add
            </button>
          </div>
        </div>

        {showAddCourse ? (
          <form className="add-course-form" onSubmit={handleAddCourse}>
            <input
              type="text"
              className="course-input"
              placeholder="Course name (optional, auto-detected from URL)"
              value={newCourseName}
              onChange={(e) => setNewCourseName(e.target.value)}
            />
            <input
              type="url"
              className="course-input url"
              placeholder="https://app.agamlms.in/lms/student/#mcs%7C..."
              value={newCourseUrl}
              onChange={(e) => setNewCourseUrl(e.target.value)}
              required
            />
            <button type="submit" className="btn btn-sm btn-primary" disabled={actionBusy}>
              Save Tag
            </button>
          </form>
        ) : null}
      </section>

      {uiError ? <div className="notice-box error">{uiError}</div> : null}

      {/* STATISTICS */}
      <section className="stats-grid" aria-label="Course Statistics">
        <div className="stat-card">
          <div className="stat-label">Total Videos</div>
          <div className="stat-value">{stats.totalVideos}</div>
        </div>
        <div className="stat-card">
          <div className="stat-label">Completed Videos</div>
          <div className="stat-value">{stats.completedVideos}</div>
        </div>
        <div className="stat-card">
          <div className="stat-label">Pending Videos</div>
          <div className="stat-value">{stats.pendingVideos}</div>
        </div>
        <div className="stat-card">
          <div className="stat-label">Total Assessments</div>
          <div className="stat-value">{stats.totalAssessments}</div>
        </div>
        <div className="stat-card">
          <div className="stat-label">Completed Assessments</div>
          <div className="stat-value">{stats.completedAssessments}</div>
        </div>
        <div className="stat-card">
          <div className="stat-label">Pending Assessments</div>
          <div className="stat-value">{stats.pendingAssessments}</div>
        </div>
      </section>

      {/* MAIN CONTROL */}
      <section className="control-bar" aria-label="Automation Controls">
        <div className="controls">
          <button
            className="btn btn-primary"
            disabled={actionBusy || isRunning || isStopping}
            onClick={() => runAction(api.start)}
          >
            <Play size={14} /> START
          </button>
          <button
            className="btn"
            disabled={actionBusy || isRunning || isStopping}
            onClick={() => runAction(() => api.startMulti(10))}
            title="Opens up to 10 Chrome tabs to play unlocked eligible videos concurrently"
          >
            <Play size={14} /> START MULTI (10 TABS)
          </button>
          <button
            className="btn"
            disabled={actionBusy || !isRunning}
            onClick={() => runAction(api.pause)}
          >
            <Pause size={14} /> PAUSE
          </button>
          <button
            className="btn"
            disabled={actionBusy || !isPaused}
            onClick={() => runAction(api.resume)}
          >
            <RotateCcw size={14} /> RESUME
          </button>
          <button
            className="btn btn-danger"
            disabled={actionBusy || (!isRunning && !isPaused)}
            onClick={() => runAction(api.stop)}
          >
            <Square size={14} /> STOP
          </button>
        </div>
        <div className="engine-status">
          <span className="engine-badge">{state.engineStatus.replace(/_/g, ' ')}</span>
          {state.activeTabs > 1 ? (
            <span className="status-tag">{state.activeTabs} tabs</span>
          ) : null}
          <span>{state.currentOperation}</span>
        </div>
      </section>

      {/* VIDEO & ASSESSMENT SECTIONS */}
      <section className="panels">
        {/* VIDEO SECTION */}
        <div className="card">
          <div className="card-header">
            <h2>Video Controller</h2>
            <span className="status-tag">
              {stats.completedVideos}/{stats.totalVideos} completed
            </span>
          </div>
          <div className="card-body">
            <div className="kv-grid">
              <div className="kv-item">
                <div className="kv-label">Current Video</div>
                <div className="kv-value">{currentVideo?.title ?? 'None active'}</div>
              </div>
              <div className="kv-item">
                <div className="kv-label">Current Module</div>
                <div className="kv-value">{currentVideo?.module ?? '—'}</div>
              </div>
              <div className="kv-item">
                <div className="kv-label">Completion Status</div>
                <div className="kv-value">
                  {currentVideo ? currentVideo.status.replace('_', ' ') : 'Idle'}
                </div>
              </div>
              <div className="kv-item">
                <div className="kv-label">Next Detected Video</div>
                <div className="kv-value">{nextVideo?.title ?? 'None queued'}</div>
              </div>
            </div>

            <div className="progress-wrap">
              <div className="progress-meta">
                <span>
                  Actual Playback Progress{' '}
                  {activeVideos.length > 1 ? `(${activeVideos.length} videos live)` : ''}
                </span>
                <span>
                  {activeVideos.length === 1
                    ? `${formatDuration(activeVideos[0].currentTimeSec)} / ${formatDuration(activeVideos[0].durationSec)} (${activeVideos[0].progressPct}%)`
                    : activeVideos.length > 1
                      ? `${Math.round(activeVideos.reduce((s, v) => s + v.progressPct, 0) / activeVideos.length)}% avg`
                      : '0:00 / 0:00 (0%)'}
                </span>
              </div>

              {activeVideos.length <= 1 ? (
                <div className="progress-track">
                  <div
                    className="progress-fill"
                    style={{ width: `${activeVideos[0]?.progressPct ?? 0}%` }}
                  />
                </div>
              ) : (
                <div className="multi-progress-grid">
                  {activeVideos.map((v, idx) => (
                    <div key={v.id} className="tab-progress-card">
                      <div className="tab-progress-head">
                        <span className="tab-badge">Tab {idx + 1}</span>
                        <span className={`status-tag ${v.status}`}>
                          {v.progressPct}%
                        </span>
                      </div>
                      <div className="tab-video-title" title={v.title}>
                        {v.order}. {v.title}
                      </div>
                      <div className="progress-track">
                        <div className="progress-fill" style={{ width: `${v.progressPct}%` }} />
                      </div>
                      <div className="tab-video-meta">
                        <span>
                          {formatDuration(v.currentTimeSec)} / {formatDuration(v.durationSec)}
                        </span>
                        <span>{v.playbackRate.toFixed(2)}x</span>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {state.videos.length === 0 ? (
              <div className="empty-state">
                No videos scanned yet. Click START to connect to Chrome, sign in to AGAM LMS, and
                discover the {state.courseName} video queue.
              </div>
            ) : (
              <div className="list-scroll">
                {state.videos.map((video) => (
                  <div
                    key={video.id}
                    className={`video-row ${video.id === currentVideo?.id ? 'active' : ''}`}
                  >
                    <div>
                      <div className="video-row-title">
                        {video.order}. {video.title}
                      </div>
                      <div className="video-row-sub">
                        {video.module} · {video.progressPct}%
                      </div>
                    </div>
                    <span className={`status-tag ${video.status}`}>
                      {video.status.replace('_', ' ')}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>

        {/* ASSESSMENT SECTION */}
        <div className="card">
          <div className="card-header">
            <h2>MCQ Assessment Assistant</h2>
            <label className="toggle-label">
              <input
                type="checkbox"
                checked={practiceMode}
                onChange={(e) => setPracticeMode(e.target.checked)}
              />
              Practice mode
            </label>
          </div>
          <div className="card-body">
            <div className="mini-metrics">
              <div className="mini-metric">
                <div className="num">{stats.totalMcqQuestions}</div>
                <div className="lbl">Total MCQs</div>
              </div>
              <div className="mini-metric">
                <div className="num">{stats.availableQuestions}</div>
                <div className="lbl">Available</div>
              </div>
              <div className="mini-metric">
                <div className="num">{stats.reviewedQuestions}</div>
                <div className="lbl">Reviewed</div>
              </div>
              <div className="mini-metric">
                <div className="num">{stats.questionsRequiringAnswer}</div>
                <div className="lbl">Need Answer</div>
              </div>
            </div>

            <div className="notice-box">
              Read-only safety mode: Autopilot never completes or submits graded assessments.
              Review explanations, practice, and choose your answers below.
            </div>

            {allQuestions.length === 0 ? (
              <div className="empty-state">
                {state.assessments.length === 0
                  ? 'No assessments discovered yet. Click START to scan the course.'
                  : practiceMode
                    ? 'No unreviewed practice questions remaining.'
                    : 'Assessments detected, waiting for question review pages to become available in the LMS.'}
              </div>
            ) : (
              <div className="list-scroll" style={{ maxHeight: 360 }}>
                {allQuestions.map((q) => (
                  <div key={q.id} className="question-card">
                    <div className="question-meta">
                      <span>
                        {q.assessmentTitle} · Q{q.index}
                      </span>
                      <button
                        className="btn btn-sm"
                        onClick={() => runAction(() => api.markReviewed(q.id, !q.reviewed))}
                      >
                        {q.reviewed ? 'Reviewed' : 'Mark Reviewed'}
                      </button>
                    </div>
                    <div className="question-prompt">{q.prompt}</div>
                    <div className="options-list">
                      {q.options.map((opt) => {
                        const isSelected = q.selectedOptionId === opt.id;
                        const isCorrect = q.correctOptionId === opt.id;
                        return (
                          <button
                            key={opt.id}
                            className={`option-btn ${isSelected ? 'selected' : ''} ${isCorrect ? 'correct' : ''}`}
                            onClick={() => runAction(() => api.selectAnswer(q.id, opt.id))}
                          >
                            <strong>{opt.label}.</strong>
                            <span>{opt.text}</span>
                          </button>
                        );
                      })}
                    </div>
                    <div className="explanation-box">
                      <strong>Explanation:</strong> {q.explanation}
                      {q.correctAnswerText ? (
                        <div style={{ marginTop: 4 }}>
                          <strong>LMS Correct Answer:</strong> {q.correctAnswerText}
                        </div>
                      ) : null}
                      {q.lmsFeedback ? (
                        <div style={{ marginTop: 4 }}>
                          <strong>LMS Feedback:</strong> {q.lmsFeedback}
                        </div>
                      ) : null}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </section>

      {/* ACTIVITY LOG */}
      <section className="card" aria-label="Activity Log">
        <div className="card-header">
          <h2>Activity Log & Completion Report</h2>
          <button
            className="btn btn-sm"
            disabled={actionBusy || state.logs.length === 0}
            onClick={() => runAction(api.clearLogs)}
          >
            Clear Log
          </button>
        </div>
        <div className="card-body">
          <div className="kv-grid">
            <div className="kv-item">
              <div className="kv-label">Current Operation</div>
              <div className="kv-value">{state.currentOperation}</div>
            </div>
            <div className="kv-item">
              <div className="kv-label">Last Completed Activity</div>
              <div className="kv-value">{state.lastCompletedActivity ?? 'None yet'}</div>
            </div>
          </div>

          {state.lastError ? (
            <div className="notice-box error">
              <strong>Last Error:</strong> {state.lastError}
            </div>
          ) : null}

          {state.reportSummary ? (
            <div className="notice-box success">
              <strong>Completion Report:</strong> {state.reportSummary}
            </div>
          ) : null}

          {state.logs.length === 0 ? (
            <div className="empty-state">No activity recorded yet.</div>
          ) : (
            <div className="log-list">
              {[...state.logs].reverse().map((entry) => (
                <div key={entry.id} className={`log-row ${entry.level}`}>
                  <span className="log-time">{formatTime(entry.timestamp)}</span>
                  <span>
                    {entry.message}
                    {entry.detail ? ` — ${entry.detail}` : ''}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      </section>
      {/* FOOTER */}
      <footer style={{ textAlign: 'center', fontSize: 12, color: '#6b7280', paddingTop: 6 }}>
        AGAM LMS Autopilot · Created by <strong>KARUPPASAMY M</strong>
      </footer>
    </div>
  );
}
