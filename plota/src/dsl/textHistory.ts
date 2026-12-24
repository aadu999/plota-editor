/**
 * Undo history for the code editor's own text.
 *
 * The textarea is a controlled component whose value is owned by `dslStore`,
 * and the store rewrites that value from outside the editor — every "From
 * canvas" sync, every template load, every AI-generated program does it. A
 * programmatic value assignment clears the browser's own undo stack, so
 * `Ctrl+Z` in the code pane did *nothing at all*: not the text, not the
 * diagram, no history entry. Measured before this module: text unchanged,
 * node count unchanged, `past.length` unchanged.
 *
 * So the history is kept here instead, where it is deterministic and can be
 * tested without a DOM. It records what the user typed, not what the store
 * did: an external rewrite `reset`s the stack rather than becoming an entry,
 * because undoing your way back into a superseded generated program is not
 * something anybody asked for.
 */

export interface TextState {
  text: string;
  /** caret/selection at the time of the snapshot, so undo puts it back */
  start: number;
  end: number;
}

interface Entry extends TextState {
  at: number;
  /** this entry's own last change was a line break — see `continuesRun` */
  brk: boolean;
}

/** How long a run of typing keeps folding into one undo entry. */
export const COALESCE_MS = 550;
/** Cap the stack — a long session should not grow without bound. */
export const MAX_ENTRIES = 200;

/**
 * Whether `next` continues the same run of typing as `prev`.
 *
 * One entry per keystroke would make undo useless (twelve presses to remove
 * "authorisation"); one entry per session would make it dangerous. A run is
 * consecutive single-character edits at the caret, within `COALESCE_MS`, that
 * neither insert nor follow a line break — a newline is where a thought ends,
 * and it is where the user expects undo to stop. Both sides of that break
 * matter: an entry that *ended* with Enter must not absorb the line typed
 * after it, or "one⏎two" would collapse all the way back to "one" in one
 * press.
 */
function continuesRun(prev: Entry, next: TextState, now: number): boolean {
  if (prev.brk) return false;
  if (now - prev.at > COALESCE_MS) return false;
  const d = next.text.length - prev.text.length;
  if (Math.abs(d) !== 1) return false;
  const added = d > 0;
  const longer = added ? next.text : prev.text;
  const at = added ? next.start - 1 : next.start;
  if (longer[at] === '\n') return false;
  // the change has to be exactly at the caret the run had reached
  return added ? next.start === prev.start + 1 : next.start === prev.start - 1;
}

export interface TextHistory {
  /** Note an edit the user made. Coalesces into the current run when it can. */
  record(s: TextState): void;
  /** The state to go back to, or null when there is nothing to undo. */
  undo(current: TextState): TextState | null;
  /** The state to go forward to, or null when there is nothing to redo. */
  redo(): TextState | null;
  /** Forget everything and start again from `text` — for external rewrites. */
  reset(text: string): void;
  /** For tests and for enabling/disabling the buttons. */
  depth(): { past: number; future: number };
}

/** Did this edit insert a line break? */
function insertedBreak(prev: string, next: TextState): boolean {
  if (next.text.length !== prev.length + 1) return false;
  return next.text[next.start - 1] === '\n';
}

export function createTextHistory(initial: string, clock: () => number = Date.now): TextHistory {
  let past: Entry[] = [{ text: initial, start: initial.length, end: initial.length, at: 0, brk: false }];
  let future: TextState[] = [];

  return {
    record(s) {
      const top = past[past.length - 1];
      if (top && top.text === s.text) return;
      const now = clock();
      // a fresh edit invalidates anything the user had redone past
      future = [];
      const brk = top ? insertedBreak(top.text, s) : false;
      if (top && continuesRun(top, s, now)) {
        past[past.length - 1] = { ...s, at: now, brk };
        return;
      }
      past.push({ ...s, at: now, brk });
      if (past.length > MAX_ENTRIES) past = past.slice(past.length - MAX_ENTRIES);
    },
    undo(current) {
      // the newest entry is where we are now; step behind it
      if (past.length < 2) return null;
      const top = past[past.length - 1];
      // an in-flight run that has not been recorded yet still has to be undone
      if (top.text !== current.text) {
        future.push({ text: current.text, start: current.start, end: current.end });
        return { text: top.text, start: top.start, end: top.end };
      }
      past.pop();
      future.push({ text: top.text, start: top.start, end: top.end });
      const back = past[past.length - 1];
      return { text: back.text, start: back.start, end: back.end };
    },
    redo() {
      const next = future.pop();
      if (!next) return null;
      past.push({ ...next, at: clock(), brk: false });
      return next;
    },
    reset(text) {
      past = [{ text, start: text.length, end: text.length, at: clock(), brk: false }];
      future = [];
    },
    depth() {
      return { past: Math.max(0, past.length - 1), future: future.length };
    },
  };
}
