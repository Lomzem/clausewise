export type Budget = {
  readonly taps: number;
  readonly screens: number;
  readonly scroll: 0;
};

export const budgets = {
  'paste text and read': { taps: 2, screens: 1, scroll: 0 },
  'paste a link and read': { taps: 2, screens: 1, scroll: 0 },
  'review a long pasted text and read': { taps: 5, screens: 2, scroll: 0 },
  'read a second pasted text': { taps: 3, screens: 2, scroll: 0 },
  'open a saved document after a long paste': {
    taps: 2,
    screens: 2,
    scroll: 0
  },
  'clear a typed link': { taps: 1, screens: 0, scroll: 0 },
  'remove every saved document': { taps: 4, screens: 3, scroll: 0 },
  'reset text settings': { taps: 3, screens: 2, scroll: 0 },
  'resume reading after a quick reload': { taps: 0, screens: 0, scroll: 0 },
  'open a saved document': { taps: 1, screens: 1, scroll: 0 },
  'choose a file and read': { taps: 2, screens: 2, scroll: 0 },
  'change the text size': { taps: 3, screens: 2, scroll: 0 }
} as const satisfies Record<string, Budget>;

export type Task = keyof typeof budgets;
