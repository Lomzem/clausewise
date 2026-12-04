import { expect, type Locator, type Page } from '@playwright/test';
import type { Budget } from './budgets.ts';

const SCREENS = 'budget-screens';

const recordScreens = (key: string) => {
  if (window !== window.top) return;
  const visible = (element: Element | null) =>
    element !== null &&
    element.checkVisibility({
      checkOpacity: true,
      checkVisibilityCSS: true,
      opacityProperty: true,
      visibilityProperty: true
    });
  const screen = () => {
    const dialog = [...document.querySelectorAll('[role="dialog"]')].find(
      visible
    );
    if (dialog !== undefined) {
      const label = dialog.getAttribute('aria-labelledby');
      return `dialog ${(label && document.getElementById(label)?.textContent) ?? ''}`;
    }
    if (visible(document.querySelector('[data-reader]'))) return 'reader';
    const home = document.querySelector('main');
    if (home === null || !visible(home)) return undefined;
    const open = [...home.querySelectorAll('[aria-expanded="true"]')]
      .map((control) => control.textContent?.trim())
      .join(' ');
    const editing = home.querySelector('[role="checkbox"]') ? ' editing' : '';
    return `home ${open}${editing}`;
  };
  const seen: string[] = JSON.parse(sessionStorage.getItem(key) ?? '[]');
  const note = () => {
    const now = screen();
    if (now === undefined || now === seen.at(-1)) return;
    seen.push(now);
    sessionStorage.setItem(key, JSON.stringify(seen));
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
    const outside = (
      { top, bottom }: DOMRect,
      { top: from, bottom: to }: { top: number; bottom: number }
    ) => Math.max(0, bottom - to) + Math.max(0, from - top);
    const box = element.getBoundingClientRect();
    let distance = outside(box, { top: 0, bottom: innerHeight });
    for (
      let parent = element.parentElement;
      parent !== null;
      parent = parent.parentElement
    ) {
      const { overflowY } = getComputedStyle(parent);
      if (overflowY !== 'auto' && overflowY !== 'scroll') continue;
      const top = parent.getBoundingClientRect().top + parent.clientTop;
      distance += outside(box, { top, bottom: top + parent.clientHeight });
    }
    return distance;
  });

export class User {
  #taps = 0;
  #scroll = 0;
  #pickers = 0;
  #from = 0;

  private constructor(readonly page: Page) {}

  static async on(page: Page) {
    await page.addInitScript(recordScreens, SCREENS);
    return new User(page);
  }

  #seen() {
    return this.page.evaluate(
      (key) => JSON.parse(sessionStorage.getItem(key) ?? '[]') as string[],
      SCREENS
    );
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

  async paste(field: Locator) {
    await this.#reach(field);
    this.#taps += 2;
    await field.focus();
    await this.page.keyboard.press('ControlOrMeta+V');
  }

  async pasteOverAll(field: Locator) {
    await this.#reach(field);
    this.#taps += 3;
    await field.selectText();
    await this.page.keyboard.press('ControlOrMeta+V');
  }

  async reviewFromStart(field: Locator) {
    await field.press('ControlOrMeta+Home');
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
                (bottom > line ? 0 : line - bottom + 1) +
                Math.max(0, top - innerHeight)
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
