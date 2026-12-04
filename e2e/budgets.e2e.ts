import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import { budgets, type Task } from './budgets.ts';
import {
  article,
  firstVisibleCharacter,
  laidOut,
  nextFrames,
  openText,
  paragraphs,
  settled
} from './reading.ts';
import { User } from './user.ts';

type Route = {
  readonly setup?: (page: Page) => Promise<unknown>;
  readonly run: (user: User, prepared: never) => Promise<void>;
};

const CHAPTER = readFileSync(
  new URL(
    '../src/lib/layout/corpus/chapter-scandal-in-bohemia.txt',
    import.meta.url
  ),
  'utf8'
);
const LONG = CHAPTER.split(/\n\s*\n/)
  .slice(0, 16)
  .join('\n\n');
const ARTICLE = readFileSync(
  new URL('fixtures/article.html', import.meta.url),
  'utf8'
);
const ARTICLE_URL = 'https://en.wikipedia.org/wiki/Clause';
const WORKER = 'https://clausewise-fetch.lawjaylee1.workers.dev/';
const FIRST = 'When the rain stopped, the children ran into the garden.';
const SECOND = 'She did not answer the letter that arrived on Monday.';
const NOTES = ['rain', 'letter', 'fire', 'window', 'garden'];
const CHANGED_SETTINGS = {
  size: '3xl',
  spacing: 'loose',
  width: 'narrow',
  font: 'serif',
  colors: false
};

test.use({ serviceWorkers: 'block' });

const button = (page: Page, name: string) =>
  page.getByRole('button', { name, exact: true });

const textBox = (page: Page) => page.getByRole('textbox', { name: 'Text' });

const linkBox = (page: Page) => page.getByRole('textbox', { name: 'Link' });

const saved = (page: Page, title: string) =>
  page.getByRole('main').getByRole('listitem').getByRole('button', {
    name: title,
    exact: true
  });

const sheet = (page: Page) =>
  page.getByRole('dialog', { name: 'Text settings' });

const copy = (page: Page, text: string) =>
  page.evaluate((copied) => navigator.clipboard.writeText(copied), text);

const routeArticle = async (page: Page) => {
  await page.route(`${ARTICLE_URL}*`, (route) => route.abort('failed'));
  await page.route(`${WORKER}**`, (route) => {
    expect(new URL(route.request().url()).searchParams.get('url')).toBe(
      ARTICLE_URL
    );
    return route.fulfill({
      status: 200,
      body: ARTICLE,
      headers: {
        'Content-Type': 'text/html; charset=utf-8',
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Expose-Headers': 'X-Final-URL',
        'X-Final-URL': ARTICLE_URL
      }
    });
  });
};

const savedEntries = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<number>((resolve, reject) => {
        const request = indexedDB.open('clausewise');
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          const database = request.result;
          const count = database
            .transaction('entries')
            .objectStore('entries')
            .count();
          count.onsuccess = () => {
            database.close();
            resolve(count.result);
          };
          count.onerror = () => {
            database.close();
            reject(count.error);
          };
        };
      })
  );

const saveNote = async (page: Page, name: string) => {
  await openText(page, `${name}.txt`, `The ${name} was quiet that morning.`);
  await button(page, 'Close').click();
  await expect(saved(page, name)).toBeVisible();
};

const readPasted = async (page: Page, text: string) => {
  await button(page, 'Paste text').click();
  await textBox(page).fill(text);
  await button(page, 'Read text').click();
  await expect(paragraphs(page).first()).toBeVisible();
};

const routes: { readonly [T in Task]: Route } = {
  'paste text and read': {
    setup: async (page) => {
      await page.goto('./');
      await copy(page, FIRST);
    },
    run: async (user) => {
      await user.tap(button(user.page, 'Paste text'));
      await user.paste(textBox(user.page));
      await user.tap(button(user.page, 'Read text'));
      await expect(paragraphs(user.page)).toHaveText([FIRST]);
    }
  },
  'paste a link and read': {
    setup: async (page) => {
      await routeArticle(page);
      await page.goto('./');
      await copy(page, ARTICLE_URL);
    },
    run: async (user) => {
      await user.tap(button(user.page, 'Open link'));
      await user.paste(linkBox(user.page));
      await user.tap(button(user.page, 'Read link'));
      await expect(
        article(user.page).getByRole('heading', { level: 1 })
      ).toHaveText('Clause');
    }
  },
  'review a long pasted text and read': {
    setup: async (page) => {
      await page.goto('./');
      await copy(page, LONG);
    },
    run: async (user) => {
      await user.tap(button(user.page, 'Paste text'));
      await user.paste(textBox(user.page));
      await user.reviewFromStart(textBox(user.page));
      await user.tap(button(user.page, 'Read text'));
      await expect(paragraphs(user.page)).toHaveCount(16);
      await expect(paragraphs(user.page).last()).toHaveText(
        LONG.split('\n\n').at(-1)!.replaceAll('\n', ' ')
      );
    }
  },
  'read a second pasted text': {
    setup: async (page) => {
      await page.goto('./');
      await readPasted(page, FIRST);
      await copy(page, SECOND);
    },
    run: async (user) => {
      await user.tap(button(user.page, 'Close'));
      await user.pasteOverAll(textBox(user.page));
      await user.tap(button(user.page, 'Read text'));
      await expect(paragraphs(user.page)).toHaveText([SECOND]);
    }
  },
  'open a saved document after a long paste': {
    setup: async (page) => {
      await saveNote(page, 'rain');
      await readPasted(page, LONG);
    },
    run: async (user) => {
      await user.tap(button(user.page, 'Close'));
      await user.tap(saved(user.page, 'rain'));
      await expect(paragraphs(user.page)).toHaveText([
        'The rain was quiet that morning.'
      ]);
    }
  },
  'clear a typed link': {
    setup: async (page) => {
      await page.goto('./');
      await button(page, 'Open link').click();
      await linkBox(page).fill(ARTICLE_URL);
    },
    run: async (user) => {
      await user.eraseAll(linkBox(user.page));
      await expect(linkBox(user.page)).toHaveValue('');
    }
  },
  'remove every saved document': {
    setup: async (page) => {
      for (const name of NOTES) await saveNote(page, name);
    },
    run: async (user) => {
      for (const name of NOTES.toReversed()) {
        await user.tap(saved(user.page, name));
        await user.tap(button(user.page, 'Remove'));
      }
      await expect(
        user.page.getByRole('main').getByRole('listitem')
      ).toHaveCount(0);
      await expect.poll(() => savedEntries(user.page)).toBe(0);
    }
  },
  'reset text settings': {
    setup: async (page) => {
      await page.goto('./');
      await page.evaluate(
        (stored) =>
          localStorage.setItem(
            'clausewise:reader-settings',
            JSON.stringify(stored)
          ),
        CHANGED_SETTINGS
      );
      await openText(page, 'rain.txt', FIRST);
    },
    run: async (user) => {
      const { page } = user;
      await user.tap(button(page, 'Text settings'));
      const smaller = sheet(page).getByRole('button', { name: 'Smaller text' });
      while (
        (await page.locator('[data-reader]').getAttribute('data-size')) !== 'lg'
      )
        await user.tap(smaller);
      for (const name of ['Normal', 'Medium', 'Sans', 'On'])
        await user.tap(sheet(page).getByRole('radio', { name, exact: true }));
      await user.tap(sheet(page).getByRole('button', { name: 'Close' }));
      await expect(sheet(page)).toHaveCount(0);
      await expect(page.locator('[data-reader]')).toHaveAttribute(
        'data-size',
        'lg'
      );
      const restored = await page.evaluate(() =>
        localStorage.getItem('clausewise:reader-settings')
      );
      expect(JSON.parse(restored!)).toEqual({
        size: 'lg',
        spacing: 'normal',
        width: 'medium',
        font: 'sans',
        colors: true
      });
    }
  },
  'resume reading after a quick reload': {
    setup: async (page) => {
      await openText(page, 'chapter.txt', CHAPTER);
      await laidOut(page);
      await settled(page);
      await page.evaluate(() => scrollBy(0, 4_000));
      await nextFrames(page);
      return firstVisibleCharacter(page);
    },
    run: async (user, place: number) => {
      await user.reload();
      await user.tap(saved(user.page, 'chapter'));
      await laidOut(user.page);
      await settled(user.page);
      await user.readsAt(place);
    }
  },
  'open a saved document': {
    setup: (page) => saveNote(page, 'rain'),
    run: async (user) => {
      await user.tap(saved(user.page, 'rain'));
      await expect(paragraphs(user.page)).toHaveText([
        'The rain was quiet that morning.'
      ]);
    }
  },
  'choose a file and read': {
    setup: (page) => page.goto('./'),
    run: async (user) => {
      await user.chooseFile(button(user.page, 'Choose file'), {
        name: 'rain.txt',
        mimeType: 'text/plain',
        buffer: Buffer.from(FIRST)
      });
      await expect(paragraphs(user.page)).toHaveText([FIRST]);
    }
  },
  'change the text size': {
    setup: (page) => openText(page, 'rain.txt', FIRST),
    run: async (user) => {
      await user.tap(button(user.page, 'Text settings'));
      await user.tap(
        sheet(user.page).getByRole('button', { name: 'Larger text' })
      );
      await user.tap(sheet(user.page).getByRole('button', { name: 'Close' }));
      await expect(sheet(user.page)).toHaveCount(0);
      await expect(user.page.locator('[data-reader]')).toHaveAttribute(
        'data-size',
        'xl'
      );
    }
  }
};

const overBudget = new Set<Task>([
  'paste text and read',
  'paste a link and read',
  'review a long pasted text and read',
  'read a second pasted text',
  'open a saved document after a long paste',
  'clear a typed link',
  'remove every saved document',
  'reset text settings',
  'resume reading after a quick reload'
]);

for (const [task, budget] of Object.entries(budgets) as [
  Task,
  (typeof budgets)[Task]
][]) {
  test(`${task} stays within its budget`, async ({ page, context }) => {
    await context.grantPermissions(['clipboard-read']);
    const user = await User.on(page);
    const route = routes[task];
    const prepared = await route.setup?.(page);
    await user.begin();
    await route.run(user, prepared as never);
    test.fail(overBudget.has(task), 'over budget on main');
    await user.expectWithin(task, budget);
  });
}
