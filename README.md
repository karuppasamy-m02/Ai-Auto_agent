# AGAM LMS Autopilot

**Single-Page Autonomous Learning Dashboard** for AGAM LMS (`Spoken English`), built with React, TypeScript, Node.js, Playwright, Google Chrome, and local JSON storage.

> **Author & Creator:** **KARUPPASAMY M**  
> **Repository:** https://github.com/karuppasamy-m02/Ai-Auto_agent

---

## Features

- **Single-Page Minimal Dashboard** — Clean Apple-inspired white UI showing live browser/login status, course statistics, video progress, MCQ review assistant, and activity log.
- **Automatic Video Controller** — Discovers course videos and assessments directly from AGAM LMS's Course Structure sidebar, skips already-completed (`100%`) items, tracks real playback progress (`currentTime / duration` and `%`), and auto-dismisses `"Activity is not completed"` popups cleanly.
- **Multi-Tab Mode (`START MULTI (10 TABS)`)** — Opens up to 10 tabs inside the same isolated Chrome session with independent live progress cards (`Tab 1` – `Tab 10`) and real-time `1.5s` updates.
- **Read-Only MCQ Assessment Assistant** — Detects assessment metadata (`Total Grade` / question counts), provides practice mode, explanations, LMS feedback where published, and review tracking. **Never automatically starts, answers, or submits graded assessments.**
- **Local & Private** — Uses an isolated Chrome profile (`data/chrome-profile`) and atomic local JSON state (`data/state.json`). Never stores passwords or requires paid APIs.

---

## Windows Quick Setup (For Friends)

### Prerequisites
- [Node.js LTS](https://nodejs.org/) (v20+ recommended)
- [Google Chrome](https://www.google.com/chrome/)

### 1. Setup (One Time)
Download or clone this repository, then **double-click `setup.bat`**.

It automatically:
1. Verifies Node.js and Google Chrome.
2. Runs `npm install`.
3. Builds the React frontend and TypeScript backend (`npm run build`).

### 2. Run
**Double-click `start.bat`** — it launches the local server and opens **http://127.0.0.1:3456** in your browser.

Or run manually from PowerShell / Terminal:
```bash
npm install
npm run build
npm start
```

---

## How to Use

1. Open **http://127.0.0.1:3456**.
2. Click **`START`** (single tab) or **`START MULTI (10 TABS)`** (up to 10 unlocked videos concurrently).
3. Sign in to `https://app.agamlms.in` inside the newly opened isolated Chrome window (your password is never read or saved).
4. Once logged in, Autopilot automatically scans your course, skips completed videos, plays unlocked eligible videos at the speed explicitly permitted by the LMS, and pauses cleanly if AGAM LMS enforces a prerequisite assessment.

---

## Security & Safety

- Passwords, cookies, and local session data (`data/`) are **never** stored in code or committed to Git.
- Isolated Chrome profile keeps automation separate from your personal browser.
- Strictly respects LMS activity restrictions and never auto-submits graded assessments or fakes attendance/completion records.

---

**Created by KARUPPASAMY M**
