import { randomUUID } from 'node:crypto';
import { BrowserManager } from './browser.js';
import {
  checkLoginStatus,
  clickCourseItemByTitle,
  dismissAccessRestrictionPopup,
  getCourseItemProgress,
  inspectDomSummary,
  inspectVideoPlayback,
  openCourse,
  pauseActiveVideo,
  scanAssessmentQuestions,
  scanCourseActivities,
  scanEnrolledCourses,
  startAndApplyPermittedSpeed,
  verifyCompletionIndicator
} from './lms.js';
import { LocalStorage, computeStats, mergeCourses } from './storage.js';
import type { ActivityLogEntry, CourseOption, DashboardState, DashboardStats, VideoItem } from './types.js';

export type StateListener = (payload: { state: DashboardState; stats: DashboardStats }) => void;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export class AutopilotEngine {
  private readonly storage = new LocalStorage();
  private readonly browser = new BrowserManager();
  private readonly listeners = new Set<StateListener>();

  private state: DashboardState;
  private runningLoop = false;
  private stopRequested = false;
  private paused = false;

  constructor() {
    this.state = this.storage.load();
    this.browser.setDisconnectHandler(() => {
      this.state.browserStatus = 'DISCONNECTED';
      this.state.loginStatus = 'UNKNOWN';
      if (this.runningLoop && !this.stopRequested) {
        this.log('warning', 'Chrome window was closed. Pausing session.');
        this.state.engineStatus = 'PAUSED';
        this.state.currentOperation = 'Chrome disconnected — click START to reconnect';
        this.paused = true;
      }
      this.persistAndEmit();
    });
  }

  subscribe(listener: StateListener): () => void {
    this.listeners.add(listener);
    listener({ state: this.state, stats: computeStats(this.state) });
    return () => this.listeners.delete(listener);
  }

  getSnapshot(): { state: DashboardState; stats: DashboardStats } {
    return { state: this.state, stats: computeStats(this.state) };
  }

  private log(level: ActivityLogEntry['level'], message: string, detail?: string): void {
    this.state.logs.push({
      id: randomUUID(),
      timestamp: new Date().toISOString(),
      level,
      message,
      detail
    });
    if (level === 'error') {
      this.state.lastError = message;
    }
  }

  private persistAndEmit(): void {
    this.storage.save(this.state);
    const snapshot = this.getSnapshot();
    for (const listener of this.listeners) {
      try {
        listener(snapshot);
      } catch {
        // Ignore broken listener
      }
    }
  }

  private updateNextVideoPointer(): void {
    const next = this.state.videos.find(
      (v) => v.id !== this.state.currentVideoId && (v.status === 'pending' || v.status === 'in_progress')
    );
    this.state.nextVideoId = next ? next.id : null;
  }

  async start(tabCount = 1): Promise<void> {
    if (this.runningLoop) {
      if (this.paused) {
        await this.resume();
      }
      return;
    }

    const safeTabs = Math.max(1, Math.min(10, Math.floor(tabCount) || 1));
    this.stopRequested = false;
    this.paused = false;
    this.runningLoop = true;
    this.state.lastError = null;
    this.state.reportSummary = null;
    this.state.activeTabs = safeTabs;
    this.state.startedAt = this.state.startedAt ?? new Date().toISOString();

    void this.runPipeline(safeTabs);
  }

  async pause(): Promise<void> {
    if (!this.runningLoop) return;
    this.paused = true;
    this.state.engineStatus = 'PAUSED';
    this.state.currentOperation = 'Paused by user';
    this.log('info', 'Automation paused by user.');

    const pages = this.browser.getAllPages();
    await Promise.allSettled(pages.map((p) => pauseActiveVideo(p)));
    this.persistAndEmit();
  }

  async resume(): Promise<void> {
    if (!this.runningLoop) {
      await this.start();
      return;
    }
    if (!this.browser.isConnected()) {
      this.paused = false;
      this.runningLoop = false;
      await this.start();
      return;
    }
    this.paused = false;
    this.state.engineStatus = 'RUNNING_VIDEO';
    this.state.currentOperation = 'Resuming automation...';
    this.log('info', 'Automation resumed.');
    this.persistAndEmit();
  }

  async stop(): Promise<void> {
    this.stopRequested = true;
    this.paused = false;
    this.state.engineStatus = 'STOPPING';
    this.state.currentOperation = 'Stopping safely and saving progress...';
    this.log('warning', 'Stop requested — shutting down automation.');
    this.persistAndEmit();

    const pages = this.browser.getAllPages();
    await Promise.allSettled(pages.map((p) => pauseActiveVideo(p)));
    await this.browser.closeWorkerTabs();

    await sleep(300);
    this.state.activeTabs = 0;
    this.state.engineStatus = 'IDLE';
    this.state.currentOperation = 'Stopped — progress saved locally';
    this.persistAndEmit();
  }

  selectAnswer(questionId: string, optionId: string): void {
    for (const assessment of this.state.assessments) {
      const q = assessment.questions.find((item) => item.id === questionId);
      if (q) {
        q.selectedOptionId = optionId;
        q.reviewed = true;
        q.requiresUserAnswer = false;
        this.log('info', `Answer recorded for "${assessment.title}" Q${q.index}.`);
        this.persistAndEmit();
        return;
      }
    }
  }

  markQuestionReviewed(questionId: string, reviewed: boolean): void {
    for (const assessment of this.state.assessments) {
      const q = assessment.questions.find((item) => item.id === questionId);
      if (q) {
        q.reviewed = reviewed;
        this.persistAndEmit();
        return;
      }
    }
  }

  clearLogs(): void {
    this.state.logs = [];
    this.state.lastError = null;
    this.persistAndEmit();
  }

  async switchCourse(courseUrl: string, courseName?: string): Promise<void> {
    if (!courseUrl.startsWith('https://app.agamlms.in/lms/student/')) {
      throw new Error('Only AGAM LMS student course URLs are supported.');
    }

    if (this.runningLoop) {
      await this.stop();
    }

    let resolvedName = courseName?.trim();
    if (!resolvedName) {
      try {
        const decoded = decodeURIComponent(courseUrl);
        const m = decoded.match(/#mcs\|[^|]+\|(.+)$/i);
        resolvedName = m ? m[1].trim() : 'Selected Course';
      } catch {
        resolvedName = 'Selected Course';
      }
    }

    this.state.courseUrl = courseUrl;
    this.state.courseName = resolvedName;
    this.state.courses = mergeCourses(this.state.courses, [this.parseCourseOption(courseUrl, resolvedName)]);
    this.state.videos = [];
    this.state.assessments = [];
    this.state.currentVideoId = null;
    this.state.nextVideoId = null;
    this.state.lastCompletedActivity = null;
    this.state.reportSummary = null;
    this.state.lastError = null;
    this.state.engineStatus = 'IDLE';
    this.state.currentOperation = `Switched to ${resolvedName} — click START or START MULTI (10 TABS)`;
    this.log('info', `Switched course to: ${resolvedName}`, courseUrl);
    this.persistAndEmit();
  }

  private parseCourseOption(courseUrl: string, courseName?: string): CourseOption {
    let id = '';
    let parsedName = courseName?.trim() || '';
    try {
      const decoded = decodeURIComponent(courseUrl);
      const m = decoded.match(/#mcs\|([^|]+)\|([^#?]+)/i);
      if (m) {
        id = m[1].trim();
        if (!parsedName) parsedName = m[2].trim();
      }
    } catch {
      // Fallback below
    }
    if (!id) {
      id = courseUrl.replace(/[^a-zA-Z0-9]/g, '').slice(-10) || 'custom';
    }
    if (!parsedName) {
      parsedName = 'Custom Course';
    }
    return { id, name: parsedName, url: courseUrl.trim() };
  }

  addCourse(courseUrl: string, courseName?: string): void {
    const trimmed = courseUrl.trim();
    if (!trimmed.startsWith('https://app.agamlms.in/lms/student/')) {
      throw new Error('Only AGAM LMS student course URLs are supported.');
    }
    const option = this.parseCourseOption(trimmed, courseName);
    this.state.courses = mergeCourses(this.state.courses, [option]);
    this.log('success', `Added course tag: ${option.name}`, option.url);
    this.persistAndEmit();
  }

  async scanCourses(): Promise<void> {
    if (this.runningLoop) {
      throw new Error('Pause or stop the active run before scanning all courses.');
    }

    this.state.engineStatus = 'SCANNING';
    this.state.browserStatus = this.browser.isConnected() ? 'CONNECTED' : 'CONNECTING';
    this.state.currentOperation = 'Scanning enrolled courses from AGAM LMS...';
    this.log('info', 'Scanning all enrolled courses from https://app.agamlms.in/ ...');
    this.persistAndEmit();

    try {
      const page = await this.browser.connect();
      this.state.browserStatus = 'CONNECTED';

      const prevUrl = page.url();
      await page.goto('https://app.agamlms.in/lms/student/', {
        waitUntil: 'domcontentloaded',
        timeout: 30_000
      });
      await sleep(2000);

      const loginCheck = await checkLoginStatus(page);
      if (!loginCheck.loggedIn) {
        this.state.loginStatus = loginCheck.needsCaptchaOrSecurity ? 'WAITING_AUTH' : 'LOGGED_OUT';
        this.state.engineStatus = 'IDLE';
        this.state.currentOperation = loginCheck.reason;
        this.log('warning', loginCheck.reason);
        this.persistAndEmit();
        return;
      }

      this.state.loginStatus = 'LOGGED_IN';
      const found = await scanEnrolledCourses(page);
      this.state.courses = mergeCourses(this.state.courses, found);

      if (prevUrl && prevUrl.startsWith('https://app.agamlms.in/lms/student/#mcs')) {
        await page.goto(prevUrl, { waitUntil: 'domcontentloaded', timeout: 30_000 }).catch(() => {});
      }

      this.state.engineStatus = 'IDLE';
      this.state.currentOperation =
        found.length > 0
          ? `Found ${found.length} course(s) on AGAM LMS (${this.state.courses.length} total tags).`
          : `No extra courses detected on dashboard — showing ${this.state.courses.length} saved tag(s).`;
      this.log('success', this.state.currentOperation);
      this.persistAndEmit();
    } catch (err) {
      const msg = (err as Error).message || 'Failed to scan courses';
      this.state.engineStatus = 'IDLE';
      this.state.currentOperation = `Course scan failed: ${msg}`;
      this.log('error', msg);
      this.persistAndEmit();
    }
  }

  async inspectDom(): Promise<unknown> {
    const page = this.browser.getPage();
    if (!page) {
      return { error: 'Browser is not connected' };
    }
    return inspectDomSummary(page);
  }

  private async waitIfPaused(): Promise<boolean> {
    while (this.paused && !this.stopRequested) {
      await sleep(400);
    }
    return this.stopRequested;
  }

  private async runPipeline(tabCount = 1): Promise<void> {
    try {
      // 1. Connect to Chrome with isolated persistent profile
      this.state.engineStatus = 'CONNECTING';
      this.state.browserStatus = 'CONNECTING';
      this.state.currentOperation = 'Launching Chrome with isolated profile...';
      this.log('info', 'Connecting to Google Chrome...');
      this.persistAndEmit();

      const page = await this.browser.connect();
      this.state.browserStatus = 'CONNECTED';
      this.log('success', 'Connected to isolated Chrome session.');
      this.persistAndEmit();

      if (await this.waitIfPaused()) return;

      // 2. Navigate to LMS and verify authorized session
      this.state.currentOperation = 'Checking LMS login status...';
      this.persistAndEmit();

      if (!page.url().startsWith('https://app.agamlms.in')) {
        await page.goto(this.state.courseUrl, { waitUntil: 'domcontentloaded', timeout: 30_000 });
        await sleep(1500);
      }

      let loginVerified = false;
      while (!loginVerified && !this.stopRequested) {
        if (await this.waitIfPaused()) return;

        const check = await checkLoginStatus(page);
        if (check.loggedIn) {
          loginVerified = true;
          this.state.loginStatus = 'LOGGED_IN';
          this.log('success', 'Authorized LMS session verified.');
          this.persistAndEmit();
          break;
        }

        this.state.engineStatus = 'WAITING_LOGIN';
        this.state.loginStatus = check.needsCaptchaOrSecurity ? 'WAITING_AUTH' : 'LOGGED_OUT';
        this.state.currentOperation = check.reason;
        this.persistAndEmit();
        await sleep(2500);
      }

      if (this.stopRequested) return;

      // 3. Opportunistically discover any extra enrolled courses visible on the LMS page
      const discoveredCourses = await scanEnrolledCourses(page);
      if (discoveredCourses.length > 0) {
        this.state.courses = mergeCourses(this.state.courses, discoveredCourses);
        this.persistAndEmit();
      }

      // 4. Open the selected course
      this.state.engineStatus = 'SCANNING';
      this.state.currentOperation = `Opening ${this.state.courseName} course...`;
      this.log('info', `Navigating to ${this.state.courseName} course.`);
      this.persistAndEmit();

      await openCourse(page, this.state.courseUrl);

      if (await this.waitIfPaused()) return;

      // 4. Scan eligible activities & build video queue
      this.state.currentOperation = 'Scanning course videos and assessments...';
      this.persistAndEmit();

      const scanned = await scanCourseActivities(
        page,
        this.state.videos,
        this.state.assessments
      );

      this.state.videos = scanned.videos;
      this.state.assessments = scanned.assessments;
      this.updateNextVideoPointer();

      this.log(
        'info',
        `Discovered ${scanned.videos.length} video(s) and ${scanned.assessments.length} assessment(s).`
      );
      this.persistAndEmit();

      // 5. Process videos sequentially (1 tab) or in parallel across up to 10 Chrome tabs
      // Stop spamming locked videos when AGAM LMS enforces a prerequisite assessment gate
      let consecutiveLocked = 0;
      let hitPrerequisiteGate = false;

      if (tabCount <= 1) {
        for (const video of this.state.videos) {
          if (await this.waitIfPaused()) return;
          if (video.status === 'completed' || video.status === 'locked') continue;

          await this.processVideo(video, page);
          this.persistAndEmit();

          const updatedStatus: string = video.status;
          if (updatedStatus === 'locked') {
            consecutiveLocked += 1;
            if (consecutiveLocked >= 2) {
              hitPrerequisiteGate = true;
              const blocking = this.state.assessments
                .filter((a) => a.status === 'pending' || a.status === 'available')
                .slice(0, 3)
                .map((a) => a.title);
              const msg =
                blocking.length > 0
                  ? `Next videos are locked by AGAM LMS prerequisite. Complete pending assessment(s) first: ${blocking.join(', ')}`
                  : 'Next videos are locked by AGAM LMS prerequisite ("Activity is not completed"). Complete the previous activity in Chrome first.';
              this.log('warning', msg);
              this.state.currentOperation = msg;
              this.persistAndEmit();
              break;
            }
          } else {
            consecutiveLocked = 0;
          }
        }
      } else {
        const eligible = this.state.videos.filter(
          (v) => v.status === 'pending' || v.status === 'in_progress'
        );
        const workerCount = Math.min(tabCount, eligible.length);
        if (workerCount > 0) {
          this.log('info', `Starting multi-tab playback across ${workerCount} Chrome tab(s).`);
          const tabPages = [page];
          for (let t = 1; t < workerCount; t++) {
            const extra = await this.browser.openWorkerTab();
            await openCourse(extra, this.state.courseUrl);
            tabPages.push(extra);
          }
          this.state.activeTabs = tabPages.length;
          this.persistAndEmit();

          let nextIdx = 0;
          let gateTriggered = false;
          const claimNext = (): VideoItem | null => {
            if (gateTriggered || this.stopRequested) return null;
            while (nextIdx < eligible.length) {
              const candidate = eligible[nextIdx++];
              if (candidate.status !== 'completed' && candidate.status !== 'locked') {
                return candidate;
              }
            }
            return null;
          };

          await Promise.allSettled(
            tabPages.map(async (tabPage, workerIndex) => {
              while (!this.stopRequested && !gateTriggered) {
                if (await this.waitIfPaused()) return;
                const video = claimNext();
                if (!video) return;

                this.log('info', `[Tab ${workerIndex + 1}] Processing: ${video.title}`);
                await this.processVideo(video, tabPage, workerIndex + 1);
                this.persistAndEmit();

                const updatedStatus: string = video.status;
                if (updatedStatus === 'locked') {
                  consecutiveLocked += 1;
                  if (consecutiveLocked >= workerCount) {
                    gateTriggered = true;
                    hitPrerequisiteGate = true;
                    const blocking = this.state.assessments
                      .filter((a) => a.status === 'pending' || a.status === 'available')
                      .slice(0, 3)
                      .map((a) => a.title);
                    const msg =
                      blocking.length > 0
                        ? `Multi-tab paused: next videos are locked by AGAM LMS prerequisite. Complete first: ${blocking.join(', ')}`
                        : 'Multi-tab paused: next videos are locked by AGAM LMS prerequisite ("Activity is not completed").';
                    this.log('warning', msg);
                    this.state.currentOperation = msg;
                    this.persistAndEmit();
                    return;
                  }
                } else {
                  consecutiveLocked = 0;
                }
              }
            })
          );

          await this.browser.closeWorkerTabs();
          this.state.activeTabs = 1;
          this.persistAndEmit();
        }
      }

      if (this.stopRequested) return;

      // 6. Detect MCQ assessments and prepare read-only review material
      if (this.state.assessments.length > 0) {
        this.state.engineStatus = 'SCANNING_ASSESSMENTS';
        this.state.currentOperation = 'Inspecting available MCQ assessments...';
        this.log('info', 'Scanning assessments in read-only review mode.');
        this.persistAndEmit();

        let consecutiveLockedAssessments = 0;
        for (let i = 0; i < this.state.assessments.length; i++) {
          if (await this.waitIfPaused()) return;
          const assessment = this.state.assessments[i];
          if (assessment.status === 'locked' || assessment.status === 'completed') continue;

          this.state.currentOperation = `Inspecting assessment: ${assessment.title}`;
          this.persistAndEmit();

          const updated = await scanAssessmentQuestions(page, assessment);
          this.state.assessments[i] = updated;
          this.persistAndEmit();

          if (updated.status === 'locked') {
            consecutiveLockedAssessments += 1;
            if (consecutiveLockedAssessments >= 2) {
              this.log(
                'warning',
                'Stopped scanning locked assessments — complete earlier pending assessments first.'
              );
              break;
            }
          } else {
            consecutiveLockedAssessments = 0;
          }
        }
      }

      // 7. Final report
      const stats = computeStats(this.state);
      const nextBlocking = this.state.assessments
        .filter((a) => a.status === 'pending' || a.status === 'available')
        .slice(0, 3)
        .map((a) => a.title);

      this.state.currentVideoId = null;
      this.state.nextVideoId = null;
      this.state.engineStatus = 'COMPLETED';
      this.state.reportSummary = hitPrerequisiteGate
        ? `Completed ${stats.completedVideos}/${stats.totalVideos} videos and ${stats.completedAssessments}/${stats.totalAssessments} assessments. Remaining videos are locked until you complete: ${nextBlocking.join(', ')}. (Click START after completing them to continue automatically.)`
        : `Completed ${stats.completedVideos}/${stats.totalVideos} videos. Found ${stats.totalAssessments} assessment(s) with ${stats.availableQuestions} reviewable MCQ question(s). ${stats.questionsRequiringAnswer} question(s) await your answer.`;
      this.state.currentOperation = hitPrerequisiteGate
        ? `Waiting on prerequisite assessment(s): ${nextBlocking[0] ?? 'check LMS'}`
        : 'All eligible activities processed.';
      this.log(
        hitPrerequisiteGate ? 'warning' : 'success',
        hitPrerequisiteGate ? 'Paused at LMS prerequisite gate.' : 'Course run completed.',
        this.state.reportSummary
      );
      this.persistAndEmit();
    } catch (err) {
      const msg = (err as Error).message || 'Unexpected automation error';
      this.state.engineStatus = 'ERROR';
      this.state.currentOperation = `Error: ${msg}`;
      this.log('error', msg);
      this.persistAndEmit();
    } finally {
      await this.browser.closeWorkerTabs();
      this.state.activeTabs = this.browser.isConnected() ? 1 : 0;
      this.runningLoop = false;
      this.paused = false;
      this.stopRequested = false;
    }
  }

  private async processVideo(
    video: VideoItem,
    targetPage?: import('playwright-core').Page,
    tabLabel?: number
  ): Promise<void> {
    const page = targetPage ?? this.browser.getPage();
    if (!page || page.isClosed()) return;
    const prefix = tabLabel ? `[Tab ${tabLabel}] ` : '';

    this.state.engineStatus = 'RUNNING_VIDEO';
    if (!tabLabel || tabLabel === 1) {
      this.state.currentVideoId = video.id;
      this.updateNextVideoPointer();
    }
    video.status = 'in_progress';
    video.lastAttemptAt = new Date().toISOString();
    this.state.currentOperation = `${prefix}Opening video: ${video.title}`;
    this.log('info', `${prefix}Opening video: ${video.title}`);
    this.persistAndEmit();

    let navAttempts = 0;
    while (navAttempts < 2 && !this.stopRequested) {
      try {
        if (video.url.startsWith('agam://')) {
          const clicked = await clickCourseItemByTitle(page, video.title);
          if (!clicked) {
            throw new Error(`Could not find "${video.title}" in Course Structure sidebar`);
          }
          await sleep(1000);
        } else if (page.url() !== video.url) {
          await page.goto(video.url, { waitUntil: 'domcontentloaded', timeout: 30_000 });
          await sleep(1500);
        }
        break;
      } catch (err) {
        navAttempts += 1;
        if (navAttempts >= 2) {
          video.status = 'error';
          video.error = `Navigation failed: ${(err as Error).message}`;
          this.log('error', `Failed to open "${video.title}"`, video.error);
          return;
        }
        this.log('warning', `Network glitch opening "${video.title}", retrying...`);
        await sleep(2500);
      }
    }

    // Auto-dismiss prerequisite restriction popup ("Activity is not completed" -> OK)
    const restriction = await dismissAccessRestrictionPopup(page);
    if (restriction) {
      video.status = 'locked';
      video.error = restriction;
      this.log('warning', `Auto-clicked OK on locked video: ${video.title}`, restriction);
      return;
    }

    // Check if already completed on LMS (sidebar % or page badge)
    const initialSidebarPct = await getCourseItemProgress(page, video.title);
    if ((initialSidebarPct !== null && initialSidebarPct >= 100) || (await verifyCompletionIndicator(page))) {
      video.status = 'completed';
      video.progressPct = 100;
      video.completedAt = new Date().toISOString();
      this.state.lastCompletedActivity = video.title;
      this.log('success', `Already completed on LMS: ${video.title}`);
      return;
    }

    // Re-check login expiration
    const login = await checkLoginStatus(page);
    if (!login.loggedIn) {
      this.state.loginStatus = login.needsCaptchaOrSecurity ? 'WAITING_AUTH' : 'LOGGED_OUT';
      this.state.engineStatus = 'WAITING_LOGIN';
      this.state.currentOperation = login.reason;
      this.log('warning', login.reason);
      this.persistAndEmit();
      while (!this.stopRequested) {
        if (await this.waitIfPaused()) return;
        const recheck = await checkLoginStatus(page);
        if (recheck.loggedIn) {
          this.state.loginStatus = 'LOGGED_IN';
          this.state.engineStatus = 'RUNNING_VIDEO';
          break;
        }
        await sleep(2500);
      }
    }

    // Start normal playback & apply highest speed explicitly offered by LMS
    let snap = await startAndApplyPermittedSpeed(page);
    if (!snap.found) {
      // Wait up to 8 seconds for lazy player mount
      for (let w = 0; w < 4 && !snap.found && !this.stopRequested; w++) {
        await sleep(2000);
        snap = await startAndApplyPermittedSpeed(page);
      }
    }

    if (!snap.found) {
      const lateRestriction = await dismissAccessRestrictionPopup(page);
      if (lateRestriction) {
        video.status = 'locked';
        video.error = lateRestriction;
        this.log('warning', `Auto-clicked OK on locked video: ${video.title}`, lateRestriction);
        return;
      }
      this.log(
        'warning',
        `No HTML5 video element detected on "${video.title}". Verifying completion indicator only.`
      );
      if (await verifyCompletionIndicator(page)) {
        video.status = 'completed';
        video.progressPct = 100;
        video.completedAt = new Date().toISOString();
        this.state.lastCompletedActivity = video.title;
      } else {
        video.status = 'pending';
        video.error = 'No embedded video player detected automatically.';
      }
      return;
    }

    this.state.currentOperation = `Playing: ${video.title} (${snap.playbackRate.toFixed(2)}x)`;
    this.persistAndEmit();

    let stallCount = 0;
    let lastTime = snap.currentTimeSec;

    while (!this.stopRequested) {
      if (await this.waitIfPaused()) {
        await pauseActiveVideo(page);
        return;
      }

      await sleep(1500);
      snap = await inspectVideoPlayback(page);

      if (!snap.found) {
        // Player might have auto-transitioned or completed
        if (await verifyCompletionIndicator(page)) {
          video.status = 'completed';
          video.progressPct = 100;
          video.completedAt = new Date().toISOString();
          this.state.lastCompletedActivity = video.title;
          this.log('success', `Verified completion: ${video.title}`);
          return;
        }
        stallCount += 1;
        if (stallCount > 10) {
          video.status = 'error';
          video.error = 'Video player disappeared unexpectedly.';
          this.log('error', `Lost video player on "${video.title}".`);
          return;
        }
        continue;
      }

      video.durationSec = snap.durationSec;
      video.currentTimeSec = snap.currentTimeSec;
      video.playbackRate = snap.playbackRate;
      video.progressPct =
        snap.durationSec > 0
          ? Math.min(100, Math.round((snap.currentTimeSec / snap.durationSec) * 100))
          : 0;

      this.state.currentOperation = `Playing: ${video.title} — ${video.progressPct}% (${snap.playbackRate.toFixed(2)}x)`;
      this.persistAndEmit();

      // Resume if unintentionally paused (e.g., transient buffering)
      if (snap.paused && !snap.ended && !this.paused) {
        await startAndApplyPermittedSpeed(page);
      }

      // Check real completion conditions (video ended OR sidebar hit 100%)
      const sidebarPct = await getCourseItemProgress(page, video.title);
      const finishedPlayback =
        snap.ended ||
        (snap.durationSec > 0 && snap.currentTimeSec >= snap.durationSec - 1.5) ||
        (sidebarPct !== null && sidebarPct >= 100);
      const badgeDone =
        (sidebarPct !== null && sidebarPct >= 100) || (await verifyCompletionIndicator(page));

      if (finishedPlayback || badgeDone) {
        // Wait briefly for LMS beacon to record completion
        if (!badgeDone) {
          await sleep(2500);
        }
        const confirmed = badgeDone || (await verifyCompletionIndicator(page));
        video.status = 'completed';
        video.progressPct = 100;
        video.completedAt = new Date().toISOString();
        this.state.lastCompletedActivity = video.title;
        this.log(
          'success',
          confirmed
            ? `Completed and verified: ${video.title}`
            : `Playback finished: ${video.title} (LMS completion badge pending)`
        );
        return;
      }

      if (Math.abs(snap.currentTimeSec - lastTime) < 0.25) {
        stallCount += 1;
        if (stallCount >= 15) {
          this.log('warning', `Buffering stall on "${video.title}", attempting playback resume...`);
          await startAndApplyPermittedSpeed(page);
          stallCount = 0;
        }
      } else {
        stallCount = 0;
        lastTime = snap.currentTimeSec;
      }
    }
  }
}
