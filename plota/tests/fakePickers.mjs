/**
 * A fake `showSaveFilePicker` / `showOpenFilePicker` / `showDirectoryPicker`.
 *
 * Playwright cannot drive a native file dialog and `node --test` has no browser
 * at all, so the workspace takes its pickers as an argument (`WsPickerScope` in
 * src/workspace/types.ts) and this is what the tests hand it. The handles it
 * returns behave like the real ones in the ways that matter here: a writable
 * that only commits on close, a permission state that starts at `prompt` after
 * a "restart", and a name that is fixed once the user has chosen it.
 */

export function fakeFile(name = 'Diagram.json', text = '', options = {}) {
  const state = { name, text, permission: options.permission ?? 'granted', writes: 0 };
  return {
    kind: 'file',
    get name() { return state.name; },
    _state: state,
    _text() { return state.text; },
    async getFile() {
      return { text: async () => state.text, size: state.text.length, lastModified: state.lastModified ?? 0 };
    },
    async createWritable() {
      // Buffered exactly like the real FileSystemWritableFileStream: the file
      // on disk is unchanged until close(), and close() replaces it wholesale.
      let buf = '';
      return {
        async write(data) { buf += data; },
        async close() { state.text = buf; state.writes += 1; },
      };
    },
    async queryPermission() { return state.permission; },
    async requestPermission() {
      if (state.permission === 'prompt') state.permission = options.grantOnRequest === false ? 'denied' : 'granted';
      return state.permission;
    },
  };
}

/** `throws` makes every picker reject — that is how a browser refusal is tested. */
export function fakePickers({ file, directory, throws } = {}) {
  const calls = [];
  const reject = () => Promise.reject(throws);
  return {
    calls,
    showSaveFilePicker: (opts) => {
      calls.push(['save', opts]);
      return throws ? reject() : Promise.resolve(file ?? fakeFile(opts?.suggestedName ?? 'Diagram.json'));
    },
    showOpenFilePicker: (opts) => {
      calls.push(['open', opts]);
      return throws ? reject() : Promise.resolve([file ?? fakeFile()]);
    },
    showDirectoryPicker: (opts) => {
      calls.push(['directory', opts]);
      return throws ? reject() : Promise.resolve(directory);
    },
  };
}

export const domError = (name, message) => Object.assign(new Error(message), { name });
