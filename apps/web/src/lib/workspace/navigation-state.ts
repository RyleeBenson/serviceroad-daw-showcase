export type ComparisonSource = 'original' | 'suggestion';

export type NavigationState = {
  lastSongId: string | null;
  selectedSectionId: string | null;
  selectedProposalId: string | null;
  selectedTakeId: string | null;
  comparisonSource: ComparisonSource;
  includeTransition: boolean;
};

export type NavigationStatePatch = Partial<NavigationState>;

export type NavigationStateStorage = {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
};

export const NAVIGATION_STATE_KEY = 'service-road-song-navigation-v1';

export const DEFAULT_NAVIGATION_STATE: NavigationState = {
  lastSongId: null,
  selectedSectionId: null,
  selectedProposalId: null,
  selectedTakeId: null,
  comparisonSource: 'original',
  includeTransition: false
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function reference(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function browserStorage(): NavigationStateStorage | undefined {
  try {
    return typeof globalThis.localStorage === 'undefined' ? undefined : globalThis.localStorage;
  } catch {
    return undefined;
  }
}

function normalize(value: unknown): NavigationState {
  if (!isRecord(value)) return { ...DEFAULT_NAVIGATION_STATE };

  return {
    lastSongId: reference(value.lastSongId),
    selectedSectionId: reference(value.selectedSectionId),
    selectedProposalId: reference(value.selectedProposalId),
    selectedTakeId: reference(value.selectedTakeId),
    comparisonSource: value.comparisonSource === 'suggestion' ? 'suggestion' : 'original',
    includeTransition: value.includeTransition === true
  };
}

/** Read only navigation references; musical documents and proposal content are never stored here. */
export function readNavigationState(storage?: NavigationStateStorage): NavigationState {
  const target = storage ?? browserStorage();
  if (!target) return { ...DEFAULT_NAVIGATION_STATE };

  try {
    const saved = target.getItem(NAVIGATION_STATE_KEY);
    return saved ? normalize(JSON.parse(saved) as unknown) : { ...DEFAULT_NAVIGATION_STATE };
  } catch {
    return { ...DEFAULT_NAVIGATION_STATE };
  }
}

/** Merge navigation references and persist only the allowlisted fields. */
export function writeNavigationState(
  patch: NavigationStatePatch,
  storage?: NavigationStateStorage
): NavigationState {
  const target = storage ?? browserStorage();
  const previous = readNavigationState(target);
  const next = normalize({ ...previous, ...patch });

  try {
    target?.setItem(NAVIGATION_STATE_KEY, JSON.stringify(next));
  } catch {
    // Navigation still works for this page load when browser storage is unavailable.
  }

  return next;
}
