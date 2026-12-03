import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_NAVIGATION_STATE,
  NAVIGATION_STATE_KEY,
  readNavigationState,
  writeNavigationState
} from '../src/lib/workspace/navigation-state.ts';

class MemoryStorage {
  values = new Map();

  getItem(key) {
    return this.values.get(key) ?? null;
  }

  setItem(key, value) {
    this.values.set(key, value);
  }
}

test('navigation state reads a strict, reference-only schema', () => {
  const storage = new MemoryStorage();
  storage.setItem(NAVIGATION_STATE_KEY, JSON.stringify({
    lastSongId: ' song-7 ',
    selectedSectionId: 'section-4',
    selectedProposalId: 'proposal-2',
    selectedTakeId: 'take-9',
    comparisonSource: 'suggestion',
    includeTransition: true,
    lyrics: 'must not be restored',
    plan: { notes: 'must not be restored' }
  }));

  assert.deepEqual(readNavigationState(storage), {
    lastSongId: 'song-7',
    selectedSectionId: 'section-4',
    selectedProposalId: 'proposal-2',
    selectedTakeId: 'take-9',
    comparisonSource: 'suggestion',
    includeTransition: true
  });
});

test('navigation state falls back safely for missing, malformed, and invalid values', () => {
  const storage = new MemoryStorage();
  assert.deepEqual(readNavigationState(storage), DEFAULT_NAVIGATION_STATE);

  storage.setItem(NAVIGATION_STATE_KEY, '{broken');
  assert.deepEqual(readNavigationState(storage), DEFAULT_NAVIGATION_STATE);

  storage.setItem(NAVIGATION_STATE_KEY, JSON.stringify({
    lastSongId: '  ',
    selectedSectionId: 42,
    selectedProposalId: null,
    selectedTakeId: { id: 'must be ignored' },
    comparisonSource: 'other',
    includeTransition: 'yes'
  }));
  assert.deepEqual(readNavigationState(storage), DEFAULT_NAVIGATION_STATE);
});

test('writes merge references without saving musical data and allow clearing selection', () => {
  const storage = new MemoryStorage();
  writeNavigationState({ lastSongId: 'song-7', selectedSectionId: 'section-4', selectedTakeId: 'take-9' }, storage);
  const next = writeNavigationState({
    selectedSectionId: null,
    selectedProposalId: 'proposal-2',
    selectedTakeId: null,
    comparisonSource: 'suggestion',
    includeTransition: true,
    lyrics: 'must be discarded'
  }, storage);

  assert.deepEqual(next, {
    lastSongId: 'song-7',
    selectedSectionId: null,
    selectedProposalId: 'proposal-2',
    selectedTakeId: null,
    comparisonSource: 'suggestion',
    includeTransition: true
  });
  assert.equal(storage.getItem(NAVIGATION_STATE_KEY), JSON.stringify(next));
});

test('storage failures do not prevent an in-memory navigation update', () => {
  const unavailable = {
    getItem() { throw new Error('storage disabled'); },
    setItem() { throw new Error('storage disabled'); }
  };

  assert.deepEqual(writeNavigationState({ lastSongId: 'song-7' }, unavailable), {
    ...DEFAULT_NAVIGATION_STATE,
    lastSongId: 'song-7'
  });
});
