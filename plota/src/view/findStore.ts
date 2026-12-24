/** Transient state for find-in-diagram (query, hit list, cursor). */
import { create } from 'zustand';
import type { FindHit } from './find';

interface FindState {
  query: string;
  hits: FindHit[];
  index: number;
  /** id of the object being pulsed right now */
  pulse: string | null;
  set(patch: Partial<FindState>): void;
  reset(): void;
}

export const useFind = create<FindState>((set) => ({
  query: '',
  hits: [],
  index: -1,
  pulse: null,
  set(patch) { set(patch); },
  reset() { set({ query: '', hits: [], index: -1, pulse: null }); },
}));
