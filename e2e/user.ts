import { expect, type Locator, type Page } from '@playwright/test';
import type { Budget } from './budgets.ts';

declare global {
  interface Window {
    readonly screensSeen: string[];
  }
}

const recordScreens = () => {
  const screen = () => {
    const dialog = document.querySelector('[role="dialog"]');
    if (dialog !== null) {
      const label = dialog.getAttribute('aria-labelledby');
      return `dialog ${(label && document.getElementById(label)?.textContent) ?? ''}`;
    }
    if (document.querySelector('[data-reader]')?.checkVisibility())
      return 'reader';
    const home = document.querySelector('main');
    if (home === null || !home.checkVisibility()) return undefined;
    const open = [...home.querySelectorAll('[aria-expanded="true"]')]
      .map((control) => control.textContent?.trim())
      .join(' ');
    const editing = home.querySelector('[role="checkbox"]') ? ' editing' : '';
    return `home ${open}${editing}`;
  };
  const seen: string[] = [];
  Object.defineProperty(window, 'screensSeen', { value: seen });
  const note = () => {
    const now = screen();
    if (now !== undefined && now !== seen.at(-1)) seen.push(now);
  };
  new MutationObserver(note).observe(document, {
    subtree: true,
    childList: true,
    attributes: true,
    attributeFilter: ['aria-expanded', 'role', 'class', 'style', 'hidden']
  });
};

const distanceIntoView = (locator: Locator) =>
  locator.evaluate((element) => {
    const { top, bottom } = element.getBoundingClientRect();
    return Math.max(0, bottom - innerHeight) + Math.max(0, -top);
  });

export class User {
  #taps = 0;
  #scroll = 0;
  #pickers = 0;
  #earlier: string[] = [];
  #from = 0;

  private constructor(readonly page: Page) {}

  static async on(page: Page) {
    await page.addInitScript(recordScreens);
    return new User(page);
  }

  async #seen() {
    return [
      ...this.#earlier,
      ...(await this.page.evaluate(() => [...window.screensSeen]))
    ].filter((screen, at, all) => screen !== all[at - 1]);
  }

  async begin() {
    this.#taps = 0;
    this.#scroll = 0;
    this.#pickers = 0;
    this.#from = (await this.#seen()).length - 1;
  }

  async #reach(target: Locator) {
    await expect(target).toBeVisible();
    this.#scroll += await distanceIntoView(target);
  }

  async tap(target: Locator) {
    await this.#reach(target);
    this.#taps += 1;
    await target.tap();
  }

  async tapAndPasteFromCallout(target: Locator) {
    await this.tap(target);
    this.#taps += 1;
  }

  async paste(field: Locator, text: string) {
    await this.#reach(field);
    this.#taps += 2;
    await field.focus();
    await this.page.keyboard.insertText(text);
  }

  async pasteOverAll(field: Locator, text: string) {
    await this.#reach(field);
    this.#taps += 3;
    await field.selectText();
    await this.page.keyboard.insertText(text);
  }

  async eraseAll(field: Locator) {
    await this.#reach(field);
    this.#taps += 3;
    await field.selectText();
    await this.page.keyboard.press('Backspace');
  }

  async chooseFile(
    target: Locator,
    file: { name: string; mimeType: string; buffer: Buffer }
  ) {
    const chooser = this.page.waitForEvent('filechooser');
    await this.tap(target);
    this.#taps += 1;
    this.#pickers += 1;
    await (await chooser).setFiles(file);
  }

  async reload() {
    this.#earlier = await this.#seen();
    await this.page.reload();
  }

  async readsAt(character: number) {
    this.#scroll += await this.page.evaluate((wanted) => {
      const line = document
        .querySelector('header')!
        .getBoundingClientRect().bottom;
      const range = document.createRange();
      let count = 0;
      for (const paragraph of document.querySelectorAll('article p')) {
        const walker = document.createTreeWalker(
          paragraph,
          NodeFilter.SHOW_TEXT
        );
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
          const text = node.textContent ?? '';
          for (let at = 0; at < text.length; at += 1) {
            if (/\s/.test(text[at]!)) continue;
            if (count === wanted) {
              range.setStart(node, at);
              range.setEnd(node, at + 1);
              const { top, bottom } = range.getBoundingClientRect();
              return (
                Math.max(0, bottom - innerHeight) + Math.max(0, line - top)
              );
            }
            count += 1;
          }
        }
      }
      return Infinity;
    }, character);
  }

  async expectWithin(task: string, budget: Budget) {
    const used = {
      taps: this.#taps,
      screens: (await this.#seen()).length - 1 - this.#from + this.#pickers,
      scroll: Math.round(this.#scroll)
    };
    console.log(
      `budget ${task}: taps ${used.taps}/${budget.taps}, screens ${used.screens}/${budget.screens}, scroll ${used.scroll}/${budget.scroll} px`
    );
    expect(
      {
        taps: used.taps <= budget.taps,
        screens: used.screens <= budget.screens,
        scroll: used.scroll <= budget.scroll
      },
      `${task} used ${JSON.stringify(used)} within ${JSON.stringify(budget)}`
    ).toEqual({ taps: true, screens: true, scroll: true });
  }
}
