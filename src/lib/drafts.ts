export type DraftKind = 'text' | 'link';

export type PendingHandoff =
  | { readonly kind: 'text'; readonly text: string }
  | { readonly kind: 'link'; readonly url: string };

export interface Drafts {
  readonly text: string;
  readonly link: string;
  readonly active: DraftKind | undefined;
}

export interface StagedHandoff {
  readonly kind: DraftKind;
  readonly retained: string;
}

export interface FormDrafts {
  readonly text: string;
  readonly link: string;
  readonly staged: StagedHandoff | undefined;
}

const DRAFT_KEYS: Record<DraftKind, string> = {
  text: 'clausewise:draft:text',
  link: 'clausewise:draft:link'
};
const ACTIVE_KEY = 'clausewise:draft:active';
const HANDOFF_KEY = 'clausewise:handoff';

const EMPTY_DRAFTS: Drafts = { text: '', link: '', active: undefined };

export const loadDrafts = (): Drafts => {
  try {
    const text = localStorage.getItem(DRAFT_KEYS.text) ?? '';
    const link = localStorage.getItem(DRAFT_KEYS.link) ?? '';
    const storedActive = localStorage.getItem(ACTIVE_KEY);
    const active: DraftKind | undefined =
      storedActive === 'text' && text !== ''
        ? 'text'
        : storedActive === 'link' && link !== ''
          ? 'link'
          : text !== ''
            ? 'text'
            : link !== ''
              ? 'link'
              : undefined;
    return { text, link, active };
  } catch {
    return EMPTY_DRAFTS;
  }
};

export const saveDraft = (kind: DraftKind, value: string): boolean => {
  try {
    if (value === '') {
      localStorage.removeItem(DRAFT_KEYS[kind]);
      if (localStorage.getItem(ACTIVE_KEY) === kind) {
        localStorage.removeItem(ACTIVE_KEY);
      }
      return true;
    }
    localStorage.setItem(DRAFT_KEYS[kind], value);
    localStorage.setItem(ACTIVE_KEY, kind);
    return true;
  } catch {
    return false;
  }
};

export const clearDraft = (kind: DraftKind): void => {
  saveDraft(kind, '');
};

export const saveHandoff = (source: PendingHandoff): boolean => {
  try {
    localStorage.setItem(HANDOFF_KEY, JSON.stringify(source));
    return true;
  } catch {
    return false;
  }
};

export const loadHandoff = (): PendingHandoff | undefined => {
  try {
    const raw = localStorage.getItem(HANDOFF_KEY);
    if (raw === null) return undefined;
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null) return undefined;
    const { kind, text, url } = parsed as Record<string, unknown>;
    if (kind === 'text' && typeof text === 'string') return { kind, text };
    if (kind === 'link' && typeof url === 'string') return { kind, url };
    return undefined;
  } catch {
    return undefined;
  }
};

export const clearHandoff = (): void => {
  try {
    localStorage.removeItem(HANDOFF_KEY);
  } catch {
    return;
  }
};

const fieldValue = (drafts: FormDrafts, kind: DraftKind) =>
  kind === 'text' ? drafts.text : drafts.link;

const withField = (
  drafts: FormDrafts,
  kind: DraftKind,
  value: string
): FormDrafts =>
  kind === 'text' ? { ...drafts, text: value } : { ...drafts, link: value };

export const unstageHandoff = (drafts: FormDrafts): FormDrafts => {
  if (drafts.staged === undefined) return drafts;
  const { kind, retained } = drafts.staged;
  return { ...withField(drafts, kind, retained), staged: undefined };
};

export const stageHandoff = (
  drafts: FormDrafts,
  source: PendingHandoff
): FormDrafts => {
  const base = unstageHandoff(drafts);
  const retained = fieldValue(base, source.kind);
  const value = source.kind === 'text' ? source.text : source.url;
  return {
    ...withField(base, source.kind, value),
    staged: { kind: source.kind, retained }
  };
};

export const editDraftField = (
  drafts: FormDrafts,
  kind: DraftKind,
  value: string
): FormDrafts => {
  const next = withField(drafts, kind, value);
  if (drafts.staged?.kind === kind) {
    if (value === '') {
      clearHandoff();
      return { ...next, staged: undefined };
    }
    saveHandoff(
      kind === 'text'
        ? { kind: 'text', text: value }
        : { kind: 'link', url: value }
    );
    return next;
  }
  saveDraft(kind, value);
  return next;
};

export const clearDraftField = (
  drafts: FormDrafts,
  kind: DraftKind
): FormDrafts => {
  if (drafts.staged?.kind === kind) {
    clearHandoff();
    return unstageHandoff(drafts);
  }
  clearDraft(kind);
  return withField(drafts, kind, '');
};

export const finishSubmittedField = (
  drafts: FormDrafts,
  kind: DraftKind,
  submitted: string,
  fromHandoff: boolean
): { readonly drafts: FormDrafts; readonly cleared: boolean } => {
  if (fromHandoff) {
    clearHandoff();
    if (drafts.staged?.kind === kind && fieldValue(drafts, kind) === submitted)
      return { drafts: unstageHandoff(drafts), cleared: true };
    return { drafts, cleared: false };
  }
  if (fieldValue(drafts, kind) !== submitted) return { drafts, cleared: false };
  clearDraft(kind);
  return { drafts: withField(drafts, kind, ''), cleared: true };
};
