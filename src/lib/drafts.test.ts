import { afterEach, beforeEach, expect, test } from 'bun:test';
import {
  clearDraft,
  clearDraftField,
  clearHandoff,
  editDraftField,
  finishSubmittedField,
  loadDrafts,
  loadHandoff,
  saveDraft,
  saveHandoff,
  stageHandoff,
  type FormDrafts
} from './drafts';

const originalStorage = Object.getOwnPropertyDescriptor(
  globalThis,
  'localStorage'
);

const installMemoryStorage = () => {
  const map = new Map<string, string>();
  const storage: Storage = {
    get length() {
      return map.size;
    },
    clear: () => map.clear(),
    getItem: (key) => map.get(key) ?? null,
    key: (index) => [...map.keys()][index] ?? null,
    removeItem: (key) => {
      map.delete(key);
    },
    setItem: (key, value) => {
      map.set(key, value);
    }
  };
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: storage
  });
  return map;
};

const installBlockedStorage = () => {
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    get() {
      throw new DOMException('Storage is blocked.', 'SecurityError');
    }
  });
};

beforeEach(() => {
  installMemoryStorage();
});

afterEach(() => {
  if (originalStorage) {
    Object.defineProperty(globalThis, 'localStorage', originalStorage);
  } else {
    Reflect.deleteProperty(globalThis, 'localStorage');
  }
});

test('typed text and link drafts persist and track the active draft', () => {
  expect(loadDrafts()).toEqual({ text: '', link: '', active: undefined });

  expect(saveDraft('text', 'Unfinished note')).toBe(true);
  expect(loadDrafts()).toEqual({
    text: 'Unfinished note',
    link: '',
    active: 'text'
  });

  expect(saveDraft('link', 'https://example.com/post')).toBe(true);
  expect(loadDrafts()).toEqual({
    text: 'Unfinished note',
    link: 'https://example.com/post',
    active: 'link'
  });

  clearDraft('link');
  expect(loadDrafts()).toEqual({
    text: 'Unfinished note',
    link: '',
    active: 'text'
  });

  clearDraft('text');
  expect(loadDrafts()).toEqual({ text: '', link: '', active: undefined });
});

test('staged handoffs persist independently of typed drafts until cleared', () => {
  saveDraft('text', 'Typed draft');
  expect(saveHandoff({ kind: 'link', url: 'https://example.com/shared' })).toBe(
    true
  );
  expect(loadHandoff()).toEqual({
    kind: 'link',
    url: 'https://example.com/shared'
  });
  expect(loadDrafts().text).toBe('Typed draft');

  clearHandoff();
  expect(loadHandoff()).toBeUndefined();
  expect(loadDrafts().text).toBe('Typed draft');
});

test('corrupt handoff JSON is ignored safely', () => {
  localStorage.setItem('clausewise:handoff', '{not-json');
  expect(loadHandoff()).toBeUndefined();
  localStorage.setItem(
    'clausewise:handoff',
    JSON.stringify({ kind: 'file', name: 'x' })
  );
  expect(loadHandoff()).toBeUndefined();
});

test('blocked localStorage never throws for drafts or handoffs', () => {
  installBlockedStorage();
  expect(loadDrafts()).toEqual({ text: '', link: '', active: undefined });
  expect(saveDraft('text', 'hello')).toBe(false);
  expect(() => clearDraft('text')).not.toThrow();
  expect(saveHandoff({ kind: 'text', text: 'shared' })).toBe(false);
  expect(loadHandoff()).toBeUndefined();
  expect(() => clearHandoff()).not.toThrow();
});

test('saving a staged text or link handoff preserves an existing typed draft and restores it', () => {
  saveDraft('text', 'Typed text draft');
  saveDraft('link', 'https://typed.example/post');
  saveHandoff({ kind: 'text', text: 'Shared text handoff' });

  let form: FormDrafts = {
    text: loadDrafts().text,
    link: loadDrafts().link,
    staged: undefined
  };
  form = stageHandoff(form, { kind: 'text', text: 'Shared text handoff' });
  expect(form.text).toBe('Shared text handoff');
  expect(loadDrafts().text).toBe('Typed text draft');

  const textResult = finishSubmittedField(
    form,
    'text',
    'Shared text handoff',
    true
  );
  expect(textResult.cleared).toBe(true);
  expect(textResult.drafts).toEqual({
    text: 'Typed text draft',
    link: 'https://typed.example/post',
    staged: undefined
  });
  expect(loadHandoff()).toBeUndefined();
  expect(loadDrafts().text).toBe('Typed text draft');

  saveHandoff({ kind: 'link', url: 'https://shared.example/article' });
  form = stageHandoff(textResult.drafts, {
    kind: 'link',
    url: 'https://shared.example/article'
  });
  const linkResult = finishSubmittedField(
    form,
    'link',
    'https://shared.example/article',
    true
  );
  expect(linkResult.cleared).toBe(true);
  expect(linkResult.drafts).toEqual({
    text: 'Typed text draft',
    link: 'https://typed.example/post',
    staged: undefined
  });
  expect(loadHandoff()).toBeUndefined();
  expect(loadDrafts().link).toBe('https://typed.example/post');
});

test('editing or clearing a staged handoff keeps the typed draft intact until the typed draft is cleared', () => {
  saveDraft('text', 'Typed text draft');
  saveHandoff({ kind: 'text', text: 'Shared text' });

  let form: FormDrafts = stageHandoff(
    { text: 'Typed text draft', link: '', staged: undefined },
    { kind: 'text', text: 'Shared text' }
  );

  form = editDraftField(form, 'text', 'Shared text fixed');
  expect(loadHandoff()).toEqual({ kind: 'text', text: 'Shared text fixed' });
  expect(loadDrafts().text).toBe('Typed text draft');

  form = clearDraftField(form, 'text');
  expect(loadHandoff()).toBeUndefined();
  expect(form).toEqual({
    text: 'Typed text draft',
    link: '',
    staged: undefined
  });
  expect(loadDrafts().text).toBe('Typed text draft');

  form = clearDraftField(form, 'text');
  expect(form).toEqual({ text: '', link: '', staged: undefined });
  expect(loadDrafts().text).toBe('');
});

test('staging a handoff of another kind restores the previously displaced draft field', () => {
  saveDraft('text', 'Typed text draft');
  saveDraft('link', 'https://typed.example/post');

  let form: FormDrafts = {
    text: 'Typed text draft',
    link: 'https://typed.example/post',
    staged: undefined
  };
  form = stageHandoff(form, { kind: 'text', text: 'Shared text' });
  form = stageHandoff(form, {
    kind: 'link',
    url: 'https://shared.example/article'
  });

  expect(form).toEqual({
    text: 'Typed text draft',
    link: 'https://shared.example/article',
    staged: { kind: 'link', retained: 'https://typed.example/post' }
  });
});
