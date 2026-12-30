import fs from 'node:fs';
import { chromium, type BrowserContext, type Page } from 'playwright-core';
import { PROFILE_DIR } from './storage.js';

function detectChromeExecutable(): string | undefined {
  const candidates = [
    process.env.CHROME_PATH,
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser'
  ].filter((p): p is string => Boolean(p));

  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return undefined;
}

export class BrowserManager {
  private context: BrowserContext | null = null;
  private page: Page | null = null;
  private workerPages: Page[] = [];
  private onDisconnect?: () => void;

  setDisconnectHandler(handler: () => void): void {
    this.onDisconnect = handler;
  }

  isConnected(): boolean {
    return this.context !== null && this.page !== null && !this.page.isClosed();
  }

  getPage(): Page | null {
    if (!this.page || this.page.isClosed()) {
      return null;
    }
    return this.page;
  }

  getAllPages(): Page[] {
    const pages: Page[] = [];
    if (this.page && !this.page.isClosed()) {
      pages.push(this.page);
    }
    for (const tab of this.workerPages) {
      if (!tab.isClosed()) {
        pages.push(tab);
      }
    }
    return pages;
  }

  async connect(): Promise<Page> {
    if (this.isConnected() && this.page) {
      return this.page;
    }

    fs.mkdirSync(PROFILE_DIR, { recursive: true });
    const executablePath = detectChromeExecutable();

    if (!executablePath) {
      throw new Error(
        'Google Chrome executable was not found. Install Chrome or set the CHROME_PATH environment variable.'
      );
    }

    this.context = await chromium.launchPersistentContext(PROFILE_DIR, {
      executablePath,
      headless: false,
      viewport: { width: 1280, height: 800 },
      args: [
        '--disable-blink-features=AutomationControlled',
        '--no-default-browser-check',
        '--disable-infobars',
        '--autoplay-policy=no-user-gesture-required',
        '--disable-background-timer-throttling',
        '--disable-renderer-backgrounding',
        '--disable-backgrounding-occluded-windows'
      ]
    });

    this.context.on('close', () => {
      this.context = null;
      this.page = null;
      this.workerPages = [];
      this.onDisconnect?.();
    });

    const pages = this.context.pages();
    this.page = pages.length > 0 ? pages[0] : await this.context.newPage();
    this.page.setDefaultTimeout(20_000);

    return this.page;
  }

  async openWorkerTab(): Promise<Page> {
    if (!this.context) {
      throw new Error('Browser context is not connected.');
    }
    const tab = await this.context.newPage();
    tab.setDefaultTimeout(20_000);
    this.workerPages.push(tab);
    return tab;
  }

  async closeWorkerTabs(): Promise<void> {
    const tabs = [...this.workerPages];
    this.workerPages = [];
    for (const tab of tabs) {
      if (!tab.isClosed()) {
        await tab.close().catch(() => {});
      }
    }
  }

  async close(): Promise<void> {
    await this.closeWorkerTabs();
    const ctx = this.context;
    this.context = null;
    this.page = null;
    if (ctx) {
      try {
        await ctx.close();
      } catch {
        // Ignore close errors if browser already exited
      }
    }
  }
}
