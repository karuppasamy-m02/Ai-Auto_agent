import crypto from 'node:crypto';
import type { Frame, Page } from 'playwright-core';
import type {
  AssessmentItem,
  AssessmentOption,
  AssessmentStatus,
  CourseOption,
  McqQuestion,
  VideoItem,
  VideoStatus
} from './types.js';

export interface LoginCheckResult {
  loggedIn: boolean;
  needsCaptchaOrSecurity: boolean;
  reason: string;
}

export interface VideoPlaybackSnapshot {
  found: boolean;
  currentTimeSec: number;
  durationSec: number;
  paused: boolean;
  ended: boolean;
  playbackRate: number;
  maxPermittedRate: number;
  readyState: number;
}

function stableId(prefix: string, input: string): string {
  const hash = crypto.createHash('sha1').update(input).digest('hex').slice(0, 12);
  return `${prefix}_${hash}`;
}

export async function checkLoginStatus(page: Page): Promise<LoginCheckResult> {
  try {
    const url = page.url();
    const state = await page.evaluate(() => {
      const bodyText = (document.body?.innerText || '').toLowerCase();
      const hasPasswordInput = Boolean(
        document.querySelector('input[type="password"]:not([disabled])')
      );
      const hasCaptcha = Boolean(
        document.querySelector(
          'iframe[src*="recaptcha"], iframe[src*="hcaptcha"], iframe[src*="turnstile"], .g-recaptcha, .h-captcha'
        )
      );
      const hasLoginForm =
        hasPasswordInput ||
        /\/login/i.test(window.location.pathname) ||
        (/sign in|log in/i.test(document.title) && bodyText.includes('password'));

      const hasStudentChrome = Boolean(
        document.querySelector(
          '[href*="logout"], a[title*="Log out" i], .usermenu, .course-content, [id*="course"], .navbar, .student-dashboard'
        )
      );

      const looksLikeCoursePage =
        window.location.hash.includes('mcs') ||
        bodyText.includes('spoken english') ||
        bodyText.includes('logout') ||
        bodyText.includes('log out') ||
        bodyText.includes('my courses');

      return {
        hasPasswordInput,
        hasCaptcha,
        hasLoginForm,
        hasStudentChrome,
        looksLikeCoursePage,
        textLength: bodyText.trim().length
      };
    });

    if (state.hasCaptcha) {
      return {
        loggedIn: false,
        needsCaptchaOrSecurity: true,
        reason: 'Security verification (CAPTCHA) detected — please complete it in Chrome.'
      };
    }

    if (state.hasLoginForm || /login|signin|auth/i.test(url)) {
      return {
        loggedIn: false,
        needsCaptchaOrSecurity: false,
        reason: 'LMS login required — please sign in inside the opened Chrome window.'
      };
    }

    if (state.hasStudentChrome || state.looksLikeCoursePage) {
      return {
        loggedIn: true,
        needsCaptchaOrSecurity: false,
        reason: 'Authorized LMS session verified.'
      };
    }

    if (state.textLength < 20) {
      return {
        loggedIn: false,
        needsCaptchaOrSecurity: false,
        reason: 'Waiting for LMS page to finish loading...'
      };
    }

    return {
      loggedIn: false,
      needsCaptchaOrSecurity: false,
      reason: 'Verifying LMS session — please ensure you are logged into your student dashboard.'
    };
  } catch (err) {
    return {
      loggedIn: false,
      needsCaptchaOrSecurity: false,
      reason: `Session check failed: ${(err as Error).message}`
    };
  }
}

function withTimeout<T>(promise: Promise<T>, ms: number, fallback: T): Promise<T> {
  return Promise.race([
    promise,
    new Promise<T>((resolve) => setTimeout(() => resolve(fallback), ms))
  ]);
}

function parseCourseMeta(courseUrl: string): { id: string; name: string } {
  try {
    const decoded = decodeURIComponent(courseUrl);
    const match = decoded.match(/#mcs\|([^|]+)\|(.+)$/i);
    if (match) {
      return { id: match[1].trim(), name: match[2].trim() };
    }
  } catch {
    // Fallback below
  }
  return { id: '51', name: 'SPOKEN ENGLISH' };
}

export async function openCourse(page: Page, courseUrl: string): Promise<void> {
  const { id: courseId, name: courseName } = parseCourseMeta(courseUrl);
  const currentUrl = page.url();
  const decodedCurrent = (() => {
    try {
      return decodeURIComponent(currentUrl);
    } catch {
      return currentUrl;
    }
  })();

  const onTargetCourse = decodedCurrent.toLowerCase().includes(`#mcs|${courseId.toLowerCase()}|`);
  if (!currentUrl.startsWith('https://app.agamlms.in') || !onTargetCourse) {
    await page.goto(courseUrl, { waitUntil: 'domcontentloaded', timeout: 30_000 });
  }

  // Give SPA hash routing a brief moment to hydrate (avoid slow networkidle on YouTube streams)
  await page.waitForTimeout(1500);

  // Check if AGAM Course Structure (div.card.cs) is already visible
  const hasCourseStructure = await withTimeout(
    page.evaluate(() => document.querySelectorAll('div.card.cs').length > 0).catch(() => false),
    3000,
    false
  );

  if (!hasCourseStructure) {
    const nameRegex = new RegExp(`^${courseName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i');
    const courseLink = page
      .locator('a.card-name-element, a, button')
      .filter({ hasText: nameRegex })
      .first();
    if ((await courseLink.count()) > 0) {
      await courseLink.click().catch(() => {});
      await page.waitForTimeout(1800);
    }
  }
}

export async function clickCourseItemByTitle(page: Page, title: string): Promise<boolean> {
  try {
    // Check if the item is already open in the page header to avoid unnecessary re-click
    const alreadyOpen = await withTimeout(
      page
        .evaluate((targetTitle: string) => {
          const clean = (s: string | null | undefined) => (s || '').replace(/\s+/g, ' ').trim();
          const t = clean(targetTitle).toLowerCase();
          const headerText = clean(
            document.querySelector('header, .top-bar, .page-title, .video-header')?.textContent ||
              document.body?.innerText?.slice(0, 300)
          ).toLowerCase();
          return headerText.includes(t);
        }, title)
        .catch(() => false),
      2000,
      false
    );

    if (alreadyOpen) {
      return true;
    }

    const clicked = await withTimeout(
      page.evaluate((targetTitle: string) => {
        const clean = (s: string | null | undefined) => (s || '').replace(/\s+/g, ' ').trim();
        const target = clean(targetTitle).toLowerCase();

        const cards = Array.from(document.querySelectorAll<HTMLElement>('div.card.cs'));
        for (const card of cards) {
          const links = Array.from(card.querySelectorAll<HTMLElement>('a.card-name-element'));
          for (const link of links) {
            if (clean(link.textContent).toLowerCase() === target) {
              link.scrollIntoView({ block: 'center' });
              link.click();
              return true;
            }
          }
        }

        // Fallback: any a.card-name-element with matching text
        const allLinks = Array.from(document.querySelectorAll<HTMLElement>('a.card-name-element'));
        for (const link of allLinks) {
          if (clean(link.textContent).toLowerCase() === target) {
            link.scrollIntoView({ block: 'center' });
            link.click();
            return true;
          }
        }
        return false;
      }, title),
      4000,
      false
    );

    if (clicked) {
      // Short deterministic wait for SPA swap (never block on YouTube networkidle)
      await page.waitForTimeout(1000);
    }
    return clicked;
  } catch {
    return false;
  }
}

export async function dismissAccessRestrictionPopup(page: Page): Promise<string | null> {
  try {
    const result = await withTimeout(
      page.evaluate(() => {
        const clean = (s: string | null | undefined) => (s || '').replace(/\s+/g, ' ').trim();

        // Check common modal / dialog / alert containers
        const modalSelectors = [
          '.modal.show',
          '.modal.open',
          '.modal[style*="display: block"]',
          '.swal2-popup',
          '.sweet-alert',
          '.bootbox',
          '[role="dialog"]',
          '[role="alertdialog"]',
          '.ui-dialog',
          '.dialog',
          '.popup'
        ];

        const modals: HTMLElement[] = [];
        for (const sel of modalSelectors) {
          for (const el of Array.from(document.querySelectorAll<HTMLElement>(sel))) {
            const style = window.getComputedStyle(el);
            if (style.display !== 'none' && style.visibility !== 'hidden') {
              modals.push(el);
            }
          }
        }

        for (const modal of modals) {
          const text = clean(modal.innerText || modal.textContent);
          const lower = text.toLowerCase();
          if (
            lower.includes('can not be accesed') ||
            lower.includes('cannot be accessed') ||
            lower.includes('can not be accessed') ||
            lower.includes('activity is not completed') ||
            lower.includes('following reason')
          ) {
            const buttons = Array.from(
              modal.querySelectorAll<HTMLElement>('button, a, input[type="button"], input[type="submit"], [role="button"]')
            );
            const okBtn = buttons.find((b) => {
              const label = clean(b.innerText || b.textContent || (b as HTMLInputElement).value).toLowerCase();
              return label === 'ok' || label === 'okay' || label === 'close' || label === 'got it';
            });
            if (okBtn) {
              okBtn.click();
              return text.slice(0, 200);
            }
          }
        }

        // Fallback: look for any visible standalone OK button next to restriction text on body
        const bodyLower = (document.body?.innerText || '').toLowerCase();
        if (
          bodyLower.includes('activity is not completed') ||
          bodyLower.includes('can not be accesed') ||
          bodyLower.includes('cannot be accessed')
        ) {
          const okBtn = Array.from(
            document.querySelectorAll<HTMLElement>('button, a.btn, [role="button"]')
          ).find((b) => {
            const rect = b.getBoundingClientRect();
            if (rect.width === 0 || rect.height === 0) return false;
            const label = clean(b.innerText || b.textContent).toLowerCase();
            return label === 'ok' || label === 'okay';
          });
          if (okBtn) {
            okBtn.click();
            return 'Activity is not completed';
          }
        }

        return null;
      }),
      2500,
      null
    );

    if (result) {
      await page.waitForTimeout(400);
    }
    return result;
  } catch {
    return null;
  }
}

export async function getCourseItemProgress(page: Page, title: string): Promise<number | null> {
  try {
    return await withTimeout(
      page.evaluate((targetTitle: string) => {
        const clean = (s: string | null | undefined) => (s || '').replace(/\s+/g, ' ').trim();
        const target = clean(targetTitle).toLowerCase();

        const findExactRowPct = (link: Element): number | null => {
          let cur: Element | null = link;
          for (let depth = 0; depth < 6 && cur; depth++) {
            // Never climb into a container holding more than one activity link
            if (cur.querySelectorAll('a.card-name-element').length > 1) {
              break;
            }
            const txt = clean(cur.textContent);
            const m = txt.match(/(\d{1,3})\s*%/);
            if (m) return Math.min(100, Number(m[1]));
            cur = cur.parentElement;
          }
          return null;
        };

        const cards = Array.from(document.querySelectorAll<HTMLElement>('div.card.cs'));
        for (const card of cards) {
          const links = Array.from(card.querySelectorAll<HTMLElement>('a.card-name-element'));
          for (const link of links) {
            if (clean(link.textContent).toLowerCase() === target) {
              return findExactRowPct(link);
            }
          }
        }
        return null;
      }, title),
      2500,
      null
    );
  } catch {
    return null;
  }
}

export interface ScannedCourseData {
  videos: VideoItem[];
  assessments: AssessmentItem[];
}

export async function inspectDomSummary(page: Page): Promise<unknown> {
  const framesData = [];
  for (const frame of page.frames()) {
    try {
      const info = await frame.evaluate(() => {
        const clean = (s: string | null | undefined) => (s || '').replace(/\s+/g, ' ').trim();
        const headings = Array.from(document.querySelectorAll('h1,h2,h3,h4,h5'))
          .slice(0, 40)
          .map((el) => ({ tag: el.tagName, cls: el.className, text: clean(el.textContent).slice(0, 120) }));

        const clickables = Array.from(
          document.querySelectorAll<HTMLElement>(
            'a, button, [role="button"], [onclick], .card, .list-group-item, .nav-link, li, tr'
          )
        )
          .map((el) => ({
            tag: el.tagName,
            cls: typeof el.className === 'string' ? el.className.slice(0, 120) : '',
            href: (el as HTMLAnchorElement).getAttribute?.('href') || '',
            id: el.id || '',
            onclick: el.getAttribute('onclick') ? el.getAttribute('onclick')!.slice(0, 80) : '',
            text: clean(el.textContent).slice(0, 140)
          }))
          .filter((x) => x.text.length > 2)
          .slice(0, 120);

        const mediaCount = {
          videos: document.querySelectorAll('video').length,
          iframes: Array.from(document.querySelectorAll('iframe')).map((f) => ({
            src: f.getAttribute('src')?.slice(0, 160) || '',
            title: f.getAttribute('title') || ''
          })),
          inputs: Array.from(document.querySelectorAll('input[type="radio"], input[type="checkbox"]')).length
        };

        return {
          url: window.location.href,
          title: document.title,
          headings,
          mediaCount,
          clickables,
          bodySnippet: clean(document.body?.innerText).slice(0, 2000)
        };
      });
      framesData.push(info);
    } catch (e) {
      framesData.push({ url: frame.url(), error: (e as Error).message });
    }
  }
  return { mainUrl: page.url(), frames: framesData };
}

export async function scanCourseActivities(
  page: Page,
  existingVideos: VideoItem[],
  existingAssessments: AssessmentItem[]
): Promise<ScannedCourseData> {
  // Expand collapsed Moodle / AGAM sections if present
  await page
    .evaluate(() => {
      const toggles = Array.from(
        document.querySelectorAll<HTMLElement>(
          '.section-collapse-toggle[aria-expanded="false"], .accordion-button.collapsed, button[aria-expanded="false"]'
        )
      );
      for (const el of toggles.slice(0, 30)) {
        const text = (el.innerText || el.getAttribute('aria-label') || '').toLowerCase();
        if (
          text.includes('unit') ||
          text.includes('module') ||
          text.includes('week') ||
          text.includes('section') ||
          text.includes('lesson') ||
          text.includes('chapter') ||
          el.classList.contains('accordion-button')
        ) {
          el.click();
        }
      }
    })
    .catch(() => {});

  await page.waitForTimeout(800);

  const rawItems = await page.evaluate(() => {
    interface RawActivity {
      title: string;
      module: string;
      url: string;
      kind: 'video' | 'assessment';
      completed: boolean;
      locked: boolean;
      progressPct: number;
      questionCount: number;
    }

    const results: RawActivity[] = [];
    const seen = new Set<string>();

    const clean = (s: string | null | undefined) =>
      (s || '').replace(/\s+/g, ' ').trim();

    const extractPct = (text: string): number => {
      const m = text.match(/(\d{1,3})\s*%/);
      return m ? Math.min(100, Number(m[1])) : 0;
    };

    const detectModule = (el: Element): string => {
      const container = el.closest(
        'div.card.cs, section, .section, .course-section, .accordion-item, .card, li.section, [data-sectionid]'
      );
      if (container) {
        const heading = container.querySelector(
          'h2, h1, h3, h4, .sectionname, .accordion-header, .card-header, .section-title'
        );
        const hText = clean(heading?.textContent).replace(/keyboard_arrow_(up|down)/gi, '').trim();
        if (hText && hText.length < 140) return hText;
      }
      return 'Course Content';
    };

    // PRIMARY PATH: AGAM LMS Course Structure (div.card.cs -> a.card-name-element)
    const agamCards = Array.from(document.querySelectorAll<HTMLElement>('div.card.cs'));
    if (agamCards.length > 0) {
      for (const card of agamCards) {
        const moduleHeading = clean(
          card.querySelector('h2, h3, h4, .card-header')?.textContent
        )
          .replace(/keyboard_arrow_(up|down)/gi, '')
          .trim() || 'Course Content';

        const links = Array.from(card.querySelectorAll<HTMLElement>('a.card-name-element'));
        for (const link of links) {
          const title = clean(link.textContent);
          if (!title || title.length < 2) continue;
          const lower = title.toLowerCase();
          if (lower === 'my quizes & assignments' || lower === 'my quizzes & assignments') {
            continue;
          }

          // Find the smallest ancestor containing ONLY this single activity link so % NEVER bleeds across rows
          let row: Element | null = link;
          let pct = 0;
          let locked = false;
          for (let depth = 0; depth < 6 && row; depth++) {
            if (row.querySelectorAll('a.card-name-element').length > 1) {
              break;
            }
            const txt = clean(row.textContent);
            const m = txt.match(/(\d{1,3})\s*%/);
            if (m) {
              pct = Math.min(100, Number(m[1]));
            }
            if (row.querySelector('.fa-lock, [aria-disabled="true"]')) {
              locked = true;
            }
            if (m) break;
            row = row.parentElement;
          }
          const completed = pct >= 100;

          const isVideo = /\bvideo\b|-video-/i.test(title);
          const kind: 'video' | 'assessment' = isVideo ? 'video' : 'assessment';
          const virtualUrl = `agam://item/${encodeURIComponent(moduleHeading)}/${encodeURIComponent(title)}`;
          const key = `${kind}:${moduleHeading}:${lower}`;
          if (seen.has(key)) continue;
          seen.add(key);

          results.push({
            title,
            module: moduleHeading,
            url: virtualUrl,
            kind,
            completed,
            locked,
            progressPct: pct,
            questionCount: 0
          });
        }
      }
      return results;
    }

    const isCompleted = (el: Element): boolean => {
      const text = clean(el.textContent).toLowerCase();
      if (
        el.querySelector(
          '.completion-done, .badge-success, .text-success, img[alt*="Completed" i], img[title*="Completed" i], .fa-check-circle, .fa-check, [aria-checked="true"], .completed'
        )
      ) {
        return true;
      }
      return /\b(completed|done|100%)\b/.test(text);
    };

    const isLocked = (el: Element): boolean => {
      const text = clean(el.textContent).toLowerCase();
      return (
        el.classList.contains('dimmed') ||
        el.classList.contains('disabled') ||
        Boolean(el.querySelector('.fa-lock, [aria-disabled="true"]')) ||
        /\brestricted\b|\bnot available unless\b/.test(text)
      );
    };

    const extractQuestionCount = (text: string): number => {
      const m = text.match(/(\d+)\s*(?:questions?|mcqs?|items?)/i);
      return m ? Number(m[1]) : 0;
    };

    // FALLBACK PATH: Standard Moodle links & activity cards
    const candidates = Array.from(
      document.querySelectorAll<HTMLElement>(
        'li.activity, .activity-item, .modtype_quiz, .modtype_url, .modtype_page, .modtype_resource, .modtype_hvp, .modtype_scorm, .list-group-item, a[href]'
      )
    );

    for (const el of candidates) {
      const anchor = el.tagName === 'A' ? (el as HTMLAnchorElement) : el.querySelector<HTMLAnchorElement>('a[href]');
      const href = anchor?.href || '';
      const rawTitle = clean(
        el.querySelector('.instancename, .activityname, .title, h5, h4')?.textContent ||
          anchor?.innerText ||
          el.getAttribute('aria-label')
      );

      if (!rawTitle || rawTitle.length < 3 || rawTitle.length > 200) continue;
      if (!href || href.startsWith('javascript:')) continue;

      const lower = `${rawTitle} ${href} ${el.className}`.toLowerCase();
      if (
        lower.includes('logout') ||
        lower.includes('profile') ||
        lower.includes('dashboard') ||
        lower.includes('calendar') ||
        lower.includes('notification') ||
        lower.includes('message') ||
        lower.includes('settings')
      ) {
        continue;
      }

      const isQuiz =
        lower.includes('modtype_quiz') ||
        lower.includes('/mod/quiz/') ||
        lower.includes('quiz') ||
        lower.includes('assessment') ||
        lower.includes('mcq') ||
        lower.includes('test') ||
        lower.includes('exam') ||
        lower.includes('assignment');

      const isVideo =
        !isQuiz &&
        (lower.includes('video') ||
          lower.includes('lecture') ||
          lower.includes('recording') ||
          lower.includes('lesson') ||
          lower.includes('session') ||
          lower.includes('watch') ||
          lower.includes('mp4') ||
          lower.includes('modtype_hvp') ||
          lower.includes('modtype_scorm') ||
          lower.includes('/mod/url/') ||
          lower.includes('/mod/page/') ||
          Boolean(el.querySelector('video, .fa-play, .fa-play-circle, .fa-video-camera')));

      if (!isQuiz && !isVideo) continue;

      const key = `${isQuiz ? 'q' : 'v'}:${href}:${rawTitle.toLowerCase()}`;
      if (seen.has(key)) continue;
      seen.add(key);

      const containerText = clean(el.textContent);
      const pct = extractPct(containerText);
      results.push({
        title: rawTitle.replace(/\s+(Video|Quiz|File|Page|URL)$/i, '').trim(),
        module: detectModule(el),
        url: href,
        kind: isQuiz ? 'assessment' : 'video',
        completed: isCompleted(el) || pct >= 100,
        locked: isLocked(el),
        progressPct: pct,
        questionCount: isQuiz ? extractQuestionCount(containerText) : 0
      });
    }

    return results;
  });

  const existingVideoMap = new Map(existingVideos.map((v) => [v.id, v]));
  const existingAssessmentMap = new Map(existingAssessments.map((a) => [a.id, a]));

  const videos: VideoItem[] = [];
  const assessments: AssessmentItem[] = [];

  for (const item of rawItems) {
    if (item.kind === 'video') {
      const id = stableId('vid', `${item.url}|${item.title}`);
      const prev = existingVideoMap.get(id);
      // Always trust live LMS completion percentage over stale cached status
      const status: VideoStatus = item.completed
        ? 'completed'
        : item.locked
          ? 'locked'
          : item.progressPct > 0
            ? 'in_progress'
            : 'pending';

      videos.push({
        id,
        title: item.title,
        module: item.module,
        url: item.url,
        order: videos.length + 1,
        status,
        durationSec: prev?.durationSec ?? 0,
        currentTimeSec: status === 'completed' ? (prev?.durationSec ?? 0) : 0,
        progressPct: status === 'completed' ? 100 : item.progressPct,
        playbackRate: prev?.playbackRate ?? 1,
        lastAttemptAt: prev?.lastAttemptAt,
        completedAt:
          status === 'completed'
            ? (prev?.completedAt ?? new Date().toISOString())
            : undefined
      });
    } else {
      const id = stableId('asm', `${item.url}|${item.title}`);
      const prev = existingAssessmentMap.get(id);
      const status: AssessmentStatus = item.completed
        ? 'completed'
        : item.locked
          ? 'locked'
          : prev?.questions.length
            ? 'available'
            : 'pending';

      assessments.push({
        id,
        title: item.title,
        module: item.module,
        url: item.url,
        status,
        questionCount: Math.max(item.questionCount, prev?.questionCount ?? 0, prev?.questions.length ?? 0),
        questions: prev?.questions ?? [],
        lastScannedAt: prev?.lastScannedAt
      });
    }
  }

  return { videos, assessments };
}

async function findVideoFrame(page: Page): Promise<{ frame: Frame; snapshot: VideoPlaybackSnapshot } | null> {
  const frames = page.frames();
  for (const frame of frames) {
    try {
      const snapshot = await withTimeout(
        frame.evaluate((): VideoPlaybackSnapshot => {
          const video = document.querySelector<HTMLVideoElement>('video');
          if (!video) {
            return {
              found: false,
              currentTimeSec: 0,
              durationSec: 0,
              paused: true,
              ended: false,
              playbackRate: 1,
              maxPermittedRate: 1,
              readyState: 0
            };
          }

          // Detect highest playback speed EXPLICITLY permitted by the LMS player UI
          let maxRate = 1;
          const speedSelectors = [
            '.vjs-playback-rate .vjs-menu-item',
            '.plyr__menu__container [data-plyr="speed"]',
            '[class*="speed"] button',
            '[class*="speed"] li',
            '[class*="rate"] option',
            'select[aria-label*="speed" i] option',
            '[role="menuitemradio"]'
          ];
          for (const sel of speedSelectors) {
            const els = Array.from(document.querySelectorAll(sel));
            for (const el of els) {
              const txt = (el.textContent || el.getAttribute('value') || '').trim();
              const m = txt.match(/(\d+(?:\.\d+)?)\s*x?/i);
              if (m) {
                const rate = Number(m[1]);
                if (Number.isFinite(rate) && rate >= 0.5 && rate <= 2.5) {
                  if (rate > maxRate) maxRate = rate;
                }
              }
            }
          }

          return {
            found: true,
            currentTimeSec: Number.isFinite(video.currentTime) ? video.currentTime : 0,
            durationSec: Number.isFinite(video.duration) ? video.duration : 0,
            paused: video.paused,
            ended: video.ended,
            playbackRate: video.playbackRate || 1,
            maxPermittedRate: maxRate,
            readyState: video.readyState
          };
        }),
        3000,
        {
          found: false,
          currentTimeSec: 0,
          durationSec: 0,
          paused: true,
          ended: false,
          playbackRate: 1,
          maxPermittedRate: 1,
          readyState: 0
        }
      );

      if (snapshot.found) {
        return { frame, snapshot };
      }
    } catch {
      // Cross-origin frame — skip cleanly
    }
  }
  return null;
}

export async function inspectVideoPlayback(page: Page): Promise<VideoPlaybackSnapshot> {
  const result = await findVideoFrame(page);
  const snap: VideoPlaybackSnapshot = result
    ? { ...result.snapshot }
    : {
        found: false,
        currentTimeSec: 0,
        durationSec: 0,
        paused: true,
        ended: false,
        playbackRate: 1,
        maxPermittedRate: 1,
        readyState: 0
      };

  // AGAM LMS displays the real "MM:SS/MM:SS" playback clock right in the page header.
  // Use it when the embedded YouTube <video> reports 0s before metadata loads.
  try {
    const agamClock = await withTimeout(
      page.evaluate(() => {
        const text = (document.body?.innerText || '').slice(0, 600);
        const m = text.match(/(\d{1,2}):(\d{2})\s*\/\s*(\d{1,2}):(\d{2})/);
        if (!m) return null;
        const cur = Number(m[1]) * 60 + Number(m[2]);
        const dur = Number(m[3]) * 60 + Number(m[4]);
        return { cur, dur };
      }),
      1500,
      null
    );
    if (agamClock && agamClock.dur > 0) {
      snap.found = true;
      if (snap.durationSec <= 0) snap.durationSec = agamClock.dur;
      if (snap.currentTimeSec <= 0 && agamClock.cur > 0) snap.currentTimeSec = agamClock.cur;
    }
  } catch {
    // Ignore transient DOM reads
  }

  return snap;
}

export async function startAndApplyPermittedSpeed(page: Page): Promise<VideoPlaybackSnapshot> {
  const found = await findVideoFrame(page);

  if (found) {
    const { frame, snapshot } = found;
    try {
      await withTimeout(
        frame.evaluate((targetRate: number) => {
          const video = document.querySelector<HTMLVideoElement>('video');
          if (!video) return;

          if (targetRate > 1 && video.playbackRate !== targetRate) {
            video.playbackRate = targetRate;
          }

          if (video.paused && !video.ended) {
            video.muted = true;
            try {
              const playPromise = video.play();
              if (playPromise && typeof playPromise.catch === 'function') {
                playPromise.catch(() => {
                  const btn = document.querySelector<HTMLElement>(
                    '.ytp-large-play-button, .vjs-big-play-button, .plyr__control--overlaid, button[aria-label*="play" i]'
                  );
                  btn?.click();
                });
              }
            } catch {
              const btn = document.querySelector<HTMLElement>(
                '.ytp-large-play-button, .vjs-big-play-button, .plyr__control--overlaid, button[aria-label*="play" i]'
              );
              btn?.click();
            }
          }
        }, snapshot.maxPermittedRate),
        3000,
        undefined
      );
    } catch {
      // Ignore transient DOM detachment
    }
  }

  // Also trigger YouTube's own official IFrame API (enabled by AGAM LMS via enablejsapi=1)
  // so normal 1.00x playback starts reliably even in background tabs
  await withTimeout(
    page
      .evaluate(() => {
        const iframes = Array.from(
          document.querySelectorAll<HTMLIFrameElement>('iframe[src*="youtube.com/embed"]')
        );
        for (const iframe of iframes) {
          try {
            iframe.contentWindow?.postMessage(
              JSON.stringify({ event: 'command', func: 'mute', args: [] }),
              '*'
            );
            iframe.contentWindow?.postMessage(
              JSON.stringify({ event: 'command', func: 'playVideo', args: [] }),
              '*'
            );
          } catch {
            // Ignore cross-origin messaging errors
          }
        }
      })
      .catch(() => {}),
    2000,
    undefined
  );

  // Real user-gesture click on the YouTube embed iframe center if still paused
  const after = await inspectVideoPlayback(page);
  if (!after.found || (after.paused && !after.ended)) {
    const ytIframe = page.locator('iframe[src*="youtube.com/embed"]').first();
    if ((await ytIframe.count().catch(() => 0)) > 0) {
      await ytIframe.click({ timeout: 2500 }).catch(() => {});
    } else if (found) {
      await found.frame
        .locator('.ytp-large-play-button, .vjs-big-play-button, .plyr__control--overlaid')
        .first()
        .click({ timeout: 2500 })
        .catch(() => {});
    }
  }

  return inspectVideoPlayback(page);
}

export async function pauseActiveVideo(page: Page): Promise<void> {
  const found = await findVideoFrame(page);
  if (!found) return;
  try {
    await found.frame.evaluate(() => {
      const video = document.querySelector<HTMLVideoElement>('video');
      if (video && !video.paused) {
        video.pause();
      }
    });
  } catch {
    // Ignore
  }
}

export async function verifyCompletionIndicator(page: Page): Promise<boolean> {
  try {
    return await page.evaluate(() => {
      const text = (document.body?.innerText || '').toLowerCase();
      const hasDoneBadge = Boolean(
        document.querySelector(
          '.completion-done, .badge-success, .completed-badge, [data-completion="complete"], .activity-completion .fa-check, .btn-success:disabled'
        )
      );
      if (hasDoneBadge) return true;
      return /\b(video completed|activity completed|marked as done|100%\s*completed)\b/.test(text);
    });
  } catch {
    return false;
  }
}

export async function scanAssessmentQuestions(
  page: Page,
  assessment: AssessmentItem
): Promise<AssessmentItem> {
  const updated: AssessmentItem = {
    ...assessment,
    lastScannedAt: new Date().toISOString()
  };

  try {
    if (assessment.url.startsWith('agam://')) {
      const clicked = await clickCourseItemByTitle(page, assessment.title);
      if (!clicked) {
        return updated;
      }
      await page.waitForTimeout(1800);
    } else {
      await page.goto(assessment.url, { waitUntil: 'domcontentloaded', timeout: 25_000 });
      await page.waitForTimeout(1500);
    }

    // Check sidebar completion percentage for AGAM items
    const restrictionMsg = await dismissAccessRestrictionPopup(page);
    if (restrictionMsg) {
      updated.status = 'locked';
      return updated;
    }

    const sidebarPct = await getCourseItemProgress(page, assessment.title);
    if (sidebarPct !== null && sidebarPct >= 100) {
      updated.status = 'completed';
    }

    // STRICT SAFETY RULE:
    // Never click "Submit", "Finish attempt", or "Start attempt" on graded quizzes.
    // Only inspect questions already visible on the page or inside a child frame.
    const frames = [page.mainFrame(), ...page.frames().filter((f) => f !== page.mainFrame())];
    let extracted: {
      isCompleted: boolean;
      declaredCount: number;
      questions: Array<{
        prompt: string;
        options: Array<{ label: string; text: string }>;
        feedback: string;
        correctText: string;
      }>;
    } = { isCompleted: false, declaredCount: 0, questions: [] };

    for (const frame of frames) {
      try {
        const res = await frame.evaluate(() => {
          const clean = (s: string | null | undefined) =>
            (s || '').replace(/\s+/g, ' ').trim();

          const bodyText = clean(document.body?.innerText);
          // Avoid falsely marking a quiz completed because the Course Structure sidebar contains "100%"
          const mainText = clean(
            document.querySelector('main, .quiz-content, .content-area, .card-body')?.textContent ||
              bodyText.split(/course\s*stucture|course\s*structure/i)[0]
          );
          const isCompleted =
            /\b(finished|submitted|graded|review your attempt|quiz completed)\b/i.test(mainText) &&
            !/\bstart quiz\b/i.test(mainText);

          const qNodes = Array.from(
            document.querySelectorAll<HTMLElement>(
              '.que, .question, .mcq-question, [data-question-id], .quiz-question, .card:has(input[type="radio"])'
            )
          );

          interface RawQ {
            prompt: string;
            options: Array<{ label: string; text: string }>;
            feedback: string;
            correctText: string;
          }

          const questions: RawQ[] = [];

          for (const node of qNodes) {
            const promptEl = node.querySelector(
              '.qtext, .question-text, .prompt, legend, h4, h5, p'
            );
            const prompt = clean(promptEl?.textContent);
            if (!prompt || prompt.length < 5) continue;

            const optionEls = Array.from(
              node.querySelectorAll<HTMLElement>(
                '.answer label, .answer .r0, .answer .r1, .option, .choice, label'
              )
            );

            const options: Array<{ label: string; text: string }> = [];
            const seenOpt = new Set<string>();
            const letters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';

            for (const opt of optionEls) {
              const text = clean(opt.textContent);
              if (!text || text === prompt || seenOpt.has(text.toLowerCase())) continue;
              seenOpt.add(text.toLowerCase());
              options.push({
                label: letters[options.length] || String(options.length + 1),
                text: text.replace(/^[A-D][.)]\s*/i, '').trim()
              });
              if (options.length >= 6) break;
            }

            const feedback = clean(
              node.querySelector('.feedback, .generalfeedback, .specificfeedback')?.textContent
            );
            const rightAnswer = clean(node.querySelector('.rightanswer')?.textContent);

            questions.push({
              prompt,
              options,
              feedback,
              correctText: rightAnswer
            });
          }

          const countMatch =
            bodyText.match(/(\d+)\s*(?:questions?|mcqs?)/i) ||
            bodyText.match(/total\s*grade\s*:\s*(\d+)/i);
          const declaredCount = countMatch ? Number(countMatch[1]) : 0;

          return {
            isCompleted,
            declaredCount,
            questions
          };
        });

        if (res.questions.length > extracted.questions.length) {
          extracted = res;
        } else {
          extracted.isCompleted = extracted.isCompleted || res.isCompleted;
          extracted.declaredCount = Math.max(extracted.declaredCount, res.declaredCount);
        }
      } catch {
        // Cross-origin frame — skip cleanly
      }
    }

    if (extracted.isCompleted) {
      updated.status = 'completed';
    }

    const prevMap = new Map(assessment.questions.map((q) => [q.id, q]));
    const mapped: McqQuestion[] = extracted.questions.map((q, idx) => {
      const qId = stableId('q', `${assessment.id}|${q.prompt}`);
      const prev = prevMap.get(qId);
      const options: AssessmentOption[] = q.options.map((o, oi) => ({
        id: `${qId}_opt_${oi}`,
        label: o.label,
        text: o.text
      }));

      let correctOptionId: string | undefined;
      if (q.correctText) {
        const lowerCorrect = q.correctText.toLowerCase();
        const hit = options.find((o) => lowerCorrect.includes(o.text.toLowerCase()));
        correctOptionId = hit?.id;
      }

      const explanation = q.feedback
        ? q.feedback
        : q.correctText
          ? `LMS feedback indicates: ${q.correctText}. Review why this option directly answers the prompt.`
          : 'No LMS feedback is published yet for this question. Read the prompt carefully, eliminate options that change tense or meaning, and verify grammar/context before selecting your answer.';

      return {
        id: qId,
        assessmentId: assessment.id,
        assessmentTitle: assessment.title,
        index: idx + 1,
        prompt: q.prompt,
        options,
        selectedOptionId: prev?.selectedOptionId,
        reviewed: prev?.reviewed ?? false,
        requiresUserAnswer: !q.correctText && options.length > 0,
        explanation,
        correctOptionId,
        correctAnswerText: q.correctText || undefined,
        lmsFeedback: q.feedback || undefined,
        source: q.correctText || q.feedback ? 'lms_review' : 'lms_dom'
      };
    });

    if (mapped.length > 0) {
      updated.questions = mapped;
      updated.status = extracted.isCompleted ? 'completed' : 'available';
    }

    updated.questionCount = Math.max(
      extracted.declaredCount,
      updated.questionCount,
      updated.questions.length
    );
  } catch {
    // Preserve previous assessment data if navigation fails transiently
  }

  return updated;
}

export async function scanEnrolledCourses(page: Page): Promise<CourseOption[]> {
  try {
    const found = await withTimeout(
      page.evaluate(() => {
        const clean = (s: string | null | undefined) => (s || '').replace(/\s+/g, ' ').trim();
        const results: Array<{ id: string; name: string; url: string }> = [];
        const seen = new Set<string>();

        const addCourse = (id: string, name: string, rawHref?: string) => {
          const cleanId = clean(id);
          const cleanName = clean(name);
          if (!cleanId || !cleanName || seen.has(cleanId)) return;
          seen.add(cleanId);
          const encodedHash = `#mcs%7C${encodeURIComponent(cleanId)}%7C${encodeURIComponent(cleanName)}`;
          const url =
            rawHref && rawHref.startsWith('https://app.agamlms.in/lms/student/#mcs')
              ? rawHref
              : `https://app.agamlms.in/lms/student/${encodedHash}`;
          results.push({ id: cleanId, name: cleanName, url });
        };

        // 1. Scan anchor links pointing to #mcs|<id>|<name>
        const anchors = Array.from(document.querySelectorAll<HTMLAnchorElement>('a[href*="#mcs"]'));
        for (const a of anchors) {
          const href = a.getAttribute('href') || a.href || '';
          let decoded = href;
          try {
            decoded = decodeURIComponent(href);
          } catch {
            // keep raw
          }
          const match = decoded.match(/#mcs\|([^|]+)\|([^#?]+)/i);
          if (match) {
            addCourse(match[1], match[2], a.href);
          }
        }

        // 2. Scan elements with onclick/data attributes referencing mcs|<id>|<name>
        const interactive = Array.from(
          document.querySelectorAll<HTMLElement>('[onclick*="mcs"], [data-url*="mcs"], [data-href*="mcs"]')
        );
        for (const el of interactive) {
          const blob = [
            el.getAttribute('onclick') || '',
            el.getAttribute('data-url') || '',
            el.getAttribute('data-href') || ''
          ].join(' ');
          let decoded = blob;
          try {
            decoded = decodeURIComponent(blob);
          } catch {
            // keep raw
          }
          const match = decoded.match(/#?mcs\|([^|'"\\)]+)\|([^|'"\\)#?]+)/i);
          if (match) {
            addCourse(match[1], match[2]);
          }
        }

        return results;
      }),
      5000,
      []
    );

    return found;
  } catch {
    return [];
  }
}
