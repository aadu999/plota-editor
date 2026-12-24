/**
 * Sequence prose → participants and messages, without a model.
 *
 * Reported 2026-10-22: `diagram_from_text` had no sequence reading. "the user
 * logs in to the API, the API queries the DB, the DB returns the row, the API
 * returns a token" became a flowchart of four boxes (or architecture tiles),
 * though every clause names who talks to whom. This reader takes the text a
 * clause at a time — sentences, then commas, "then" and "and" where what
 * follows is a clause of its own — and reads each as subject, verb, target:
 *
 *   to / from / with / into / in / on / against …   "logs in to the API"
 *   a party verb's object                             "queries the DB"
 *   a reply with no stated target goes back to the    "the DB returns the row"
 *   party that last sent the replier a message
 *
 * Participants come out in first-mention order; replies are marked so the
 * builder draws them dashed. Null when the text does not read as messages
 * between parties — `classifyInstruction` then decides as it always did.
 */

export interface SeqMessage { from: string; to: string; label: string; reply: boolean }
export interface SeqReading { participants: string[]; messages: SeqMessage[]; clauses: number }

/** Verbs whose object is the party addressed: "the API queries the DB". */
const PARTY_VERBS = new Set([
  'call', 'calls', 'invoke', 'invokes', 'query', 'queries', 'ask', 'asks', 'notify', 'notifies', 'contact', 'contacts',
  'ping', 'pings', 'poll', 'polls', 'hit', 'hits', 'message', 'messages', 'alert', 'alerts', 'inform', 'informs',
  'trigger', 'triggers', 'consult', 'consults', 'redirect', 'redirects', 'prompt', 'prompts', 'challenge', 'challenges',
  'answer', 'answers', 'tell', 'tells', 'pay', 'pays', 'charge', 'charges', 'authenticate', 'authenticates',
]);

/** Verbs that answer: with no stated target, the message goes back to the caller. */
const REPLY_VERBS = new Set([
  'return', 'returns', 'reply', 'replies', 'respond', 'responds', 'answer', 'answers', 'acknowledge', 'acknowledges',
  'ack', 'acks', 'confirm', 'confirms',
]);

/** Verbs a party does to itself when nothing names another party. */
const SELF_VERBS = new Set([
  'validate', 'validates', 'verify', 'verifies', 'check', 'checks', 'process', 'processes', 'generate', 'generates',
  'compute', 'computes', 'hash', 'hashes', 'log', 'logs', 'cache', 'caches', 'render', 'renders', 'parse', 'parses',
  'decrypt', 'decrypts', 'encrypt', 'encrypts', 'sign', 'signs', 'build', 'builds', 'prepare', 'prepares', 'wait', 'waits',
  'retry', 'retries', 'handle', 'handles', 'create', 'creates', 'update', 'updates', 'store', 'stores', 'save', 'saves',
]);

/** Every other verb a message clause is read by. */
const MESSAGE_VERBS = new Set([
  ...PARTY_VERBS, ...REPLY_VERBS, ...SELF_VERBS,
  'send', 'sends', 'submit', 'submits', 'post', 'posts', 'get', 'gets', 'fetch', 'fetches', 'request', 'requests',
  'issue', 'issues', 'forward', 'forwards', 'write', 'writes', 'read', 'reads', 'publish', 'publishes', 'emit', 'emits',
  'upload', 'uploads', 'download', 'downloads', 'open', 'opens', 'delete', 'deletes', 'pass', 'passes', 'hand', 'hands',
  'deliver', 'delivers', 'push', 'pushes', 'pull', 'pulls', 'load', 'loads', 'look', 'looks', 'retrieve', 'retrieves',
  'receive', 'receives', 'authorize', 'authorizes', 'authorise', 'authorises', 'connect', 'connects', 'subscribe', 'subscribes',
  'route', 'routes', 'relay', 'relays', 'put', 'puts', 'insert', 'inserts', 'persist', 'persists', 'register', 'registers',
  'transmit', 'transmits', 'dispatch', 'dispatches', 'show', 'shows', 'display', 'displays', 'serve', 'serves',
  'provide', 'provides', 'accept', 'accepts', 'reject', 'rejects', 'deny', 'denies', 'grant', 'grants', 'enqueue', 'enqueues',
  'consume', 'consumes', 'sync', 'syncs', 'exchange', 'exchanges', 'logs', 'signs', 'books',
  'places', 'emails', 'texts', 'streams', 'transfers',
  'reports', 'searches', 'finds', 'shares',
]);

/** The parties a "receives X from Y" clause reverses: Y sent the message. */
const RECEIVE_VERBS = new Set(['receive', 'receives', 'gets back', 'hears']);

/** Prepositions that name the other party, strongest first. */
const TARGET_PREPS = ['to', 'with', 'from', 'against', 'into', 'in', 'on', 'at'];

const LEAD = /^(?:(?:and|then|next|finally|first|afterwards|after that|so|now|later|once done|in turn)\b[\s,]*)+/i;
const ARTICLE = /^(?:the|a|an|its|their|our|his|her|this|that|each|every|some)\s+/i;
const STOP_WORDS = new Set(['with', 'and', 'then', 'to', 'from', 'for', 'via', 'using', 'over', 'into', 'in', 'on', 'at', 'against', 'by', 'as', 'containing', 'including']);

const words = (s: string): string[] => s.trim().split(/\s+/).filter(Boolean);

/** "the auth service" → "Auth service"; "API" stays "API". */
export function partyName(np: string): string {
  const w = words(np.replace(ARTICLE, '').replace(/[“”"'.,;:!?]/g, ''));
  if (!w.length) return '';
  return w.map((x, i) => (i === 0 && x === x.toLowerCase() ? x[0].toUpperCase() + x.slice(1) : x)).join(' ');
}

const key = (name: string): string => name.toLowerCase();

interface Clause {
  subject: string; verb: string; rest: string; text: string;
  /** "it" / "they": the party the last message reached (resolved when read in order) */
  pronoun?: boolean;
  /** passive voice, "the cache is queried by the API": what was acted on, as written */
  passive?: string;
}

const PRONOUN = /^(it|they|he|she|this|that)$/i;
/** "X is queried (to Y) by Z": X, the participle, what lies between, and the agent Z. */
const PASSIVE = /^(.{1,48}?)\s+(?:is|are|was|were|gets|get|has been|have been)\s+([a-z]+(?:ed|en)|sent|paid|told|read|held|made|found|given|taken|shown|built|sold|brought|caught)\b(.*?)\s+by\s+(.+)$/i;

/** The base form of a participle, as the verb sets list it: "queried" → "query", "invoked" → "invoke". */
function baseOf(p: string): string[] {
  const v = p.toLowerCase();
  if (v.endsWith('ied')) return [`${v.slice(0, -3)}y`];
  if (v.endsWith('ed')) return [v.slice(0, -2), v.slice(0, -1), v.slice(0, -3)];
  return [v];
}

/** Split a clause into subject, verb and the rest; null when no message verb follows a short noun phrase. */
function clauseOf(text: string, prevSubject: string): Clause | null {
  const t = text.replace(LEAD, '').trim();
  const w = words(t);
  if (!w.length) return null;
  // "Users call API Gateway, which invokes Lambda, which reads DynamoDB" is a
  // chain of services (architecture prose), not one message
  if (/,\s*which\b/i.test(t)) return null;
  // passive voice: the agent sends, what was acted on is the target when it is a party
  const pv = PASSIVE.exec(t);
  if (pv && !/^(if|when|once|while|unless|because|which|who|there)\b/i.test(pv[1])) {
    const agent = nounPhrase(words(pv[4]), 0);
    const subject = partyName(agent.np);
    if (subject) {
      const tail = words(pv[4]).slice(agent.end).join(' ');
      return { subject, verb: pv[2].toLowerCase(), rest: `${pv[3]} ${tail}`.trim(), text: t, passive: pv[1].trim() };
    }
  }
  // verb-first: "… and returns the rows" keeps the previous subject
  if (MESSAGE_VERBS.has(w[0].toLowerCase()) && /s$/i.test(w[0]) && prevSubject) {
    return { subject: prevSubject, verb: w[0].toLowerCase(), rest: w.slice(1).join(' '), text: t };
  }
  for (let i = 1; i <= Math.min(4, w.length - 1); i++) {
    const v = w[i].toLowerCase();
    if (!MESSAGE_VERBS.has(v)) continue;
    const np = w.slice(0, i).join(' ');
    if (/^(if|when|once|while|unless|because|which|who|that|there)\b/i.test(np)) return null;
    if (PRONOUN.test(np)) return { subject: np.toLowerCase(), verb: v, rest: w.slice(i + 1).join(' '), text: t, pronoun: true };
    const subject = partyName(np);
    if (!subject) return null;
    return { subject, verb: v, rest: w.slice(i + 1).join(' '), text: t };
  }
  return null;
}

/** The noun phrase starting at `w[i]`, up to a stop word or four words. */
function nounPhrase(w: string[], i: number): { np: string; end: number } {
  let j = i;
  while (j < w.length && j - i < 6 && !STOP_WORDS.has(w[j].toLowerCase().replace(/[,.;]$/, ''))) {
    const last = /[,.;]$/.test(w[j]);
    j++;
    if (last) break;
  }
  return { np: w.slice(i, j).join(' '), end: j };
}

/** The clauses of a text: sentences, then commas / "then" / "and" where what follows reads as a clause. */
function clausesOf(text: string): string[] {
  const out: string[] = [];
  for (const sentence of text.split(/\n+|[.;!?](?:\s+|$)/)) {
    const s = sentence.replace(/^\s*(?:\d+[.)]|[-*•])\s+/, '').trim();
    if (!s) continue;
    const parts = s.split(/\s*,\s*|\s+(?=then\b)|\s+(?=and\s)/i).filter((p) => p.trim());
    let cur = '';
    let prevSubject = '';
    for (const p of parts) {
      const c = clauseOf(p, prevSubject || 'x');
      if (cur && c) {
        out.push(cur);
        cur = p;
      } else {
        cur = cur ? `${cur}${/^\s*(and|then)\b/i.test(p) ? ' ' : ', '}${p}` : p;
      }
      const head = clauseOf(cur, prevSubject);
      if (head) prevSubject = head.subject;
    }
    if (cur) out.push(cur);
  }
  return out;
}

/** Read sequence prose; null unless it reads as at least `min` messages between two or more parties. */
export function readSequenceProse(text: string, opts: { min?: number } = {}): SeqReading | null {
  if (typeof text !== 'string' || !text.trim()) return null;
  if (/->|→|-->|=>/.test(text)) return null; // arrow syntax is the outline reader's
  const clauses = clausesOf(text);
  const parsed: Clause[] = [];
  let prevSubject = '';
  for (const c of clauses) {
    const x = clauseOf(c, prevSubject);
    if (!x) continue;
    parsed.push(x);
    prevSubject = x.subject;
  }
  if (!parsed.length) return null;

  // every subject is a party; so is anything named after "to"
  const parties = new Map<string, string>();
  const party = (name: string): string => {
    const n = partyName(name);
    const k = key(n);
    if (!parties.has(k)) parties.set(k, n);
    return parties.get(k)!;
  };
  const known = new Set(parsed.filter((c) => !c.pronoun && !PRONOUN.test(c.subject)).map((c) => key(c.subject)));
  const isKnown = (np: string): boolean => known.has(key(partyName(np)));

  const participants: string[] = [];
  const mention = (n: string): void => { if (!participants.includes(n)) participants.push(n); };
  const messages: SeqMessage[] = [];
  /** who is waiting on each party: a call pushes its sender, a reply pops it */
  const callers = new Map<string, string[]>();
  const waiting = (k: string): string[] => callers.get(k) ?? callers.set(k, []).get(k)!;

  for (const c of parsed) {
    // "it" / "they": the party the last message reached is the one acting now
    let from: string;
    if (c.pronoun || PRONOUN.test(c.subject)) {
      const last = messages[messages.length - 1];
      if (!last) continue;
      from = last.to;
    } else from = party(c.subject);
    const w = words(c.rest);
    let to = '';
    let cut: [number, number] | null = null;
    let reversed = false;
    // passive voice: "the cache is queried by the API" — the thing acted on is
    // the target when it is a party (known, or what a party verb acts on)
    let lead = c.verb;
    if (c.passive) {
      if (isKnown(c.passive) || baseOf(c.verb).some((b) => PARTY_VERBS.has(b))) to = party(c.passive);
      else lead = `${c.verb} ${c.passive.replace(/^(the|a|an)\s+/i, '')}`;
    }
    // a party verb's object: "queries the DB"
    if (!to && PARTY_VERBS.has(c.verb) && w.length) {
      const { np, end } = nounPhrase(w, 0);
      if (np) { to = party(np); cut = [0, end]; }
    }
    // a preposition naming a party: "to the API", "from the cache", "with the IdP"
    if (!to) {
      for (const prep of TARGET_PREPS) {
        for (let i = 0; i < w.length - 1; i++) {
          if (w[i].toLowerCase() !== prep) continue;
          const { np, end } = nounPhrase(w, i + 1);
          if (!np) continue;
          if (prep === 'to' || isKnown(np) || /^[A-Z]/.test(np.replace(ARTICLE, ''))) { to = party(np); cut = [i, end]; reversed = prep === 'from' && RECEIVE_VERBS.has(c.verb); break; }
        }
        if (to) break;
      }
    }
    // an object that is a known party: "the client calls Stripe" is caught above; "sends the DB a query"
    if (!to && w.length) {
      const { np, end } = nounPhrase(w, 0);
      if (np && isKnown(np) && key(partyName(np)) !== key(from)) { to = party(np); cut = [0, end]; }
    }
    const reply = REPLY_VERBS.has(c.verb);
    if (!to) {
      const last = messages[messages.length - 1];
      if (reply && waiting(key(from)).length) to = waiting(key(from))[waiting(key(from)).length - 1];
      else if (SELF_VERBS.has(c.verb)) to = from;
      else if (last) to = key(last.to) !== key(from) ? last.to : last.from;
      else continue; // a first clause naming nobody else is not a message
    }
    const kept = cut ? [...w.slice(0, cut[0]), ...w.slice(cut[1])] : w;
    const label = [lead, ...kept].join(' ').replace(/[,.;]+$/, '').replace(/\s+/g, ' ').trim();
    const m: SeqMessage = reversed ? { from: to, to: from, label, reply } : { from, to, label, reply };
    mention(m.from); mention(m.to);
    messages.push(m);
    if (m.from !== m.to) {
      if (reply) {
        // the answer to the latest call the replier was waiting to answer
        const q = waiting(key(m.from));
        const at = q.lastIndexOf(m.to);
        if (at >= 0) q.splice(at, 1);
      } else waiting(key(m.to)).push(m.from);
    }
  }
  const min = opts.min ?? 2;
  const between = messages.filter((m) => m.from !== m.to).length;
  if (messages.length < min || participants.length < 2 || !between) return null;
  // most of the text must read as messages, or it is something else with a verb in it
  if (opts.min === undefined && parsed.length < Math.ceil(clauses.length * 0.6)) return null;
  return { participants, messages, clauses: clauses.length };
}

/** The reading as the DSL's sequence mode: participants in first-mention order, replies dashed. */
export function sequenceDsl(reading: SeqReading, title: string): string {
  const used = new Set<string>();
  const ids = new Map<string, string>();
  for (const p of reading.participants) {
    let id = p.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '') || 'p';
    if (/^\d/.test(id)) id = `p_${id}`;
    let k = id, n = 2;
    while (used.has(k)) k = `${id}_${n++}`;
    used.add(k);
    ids.set(p, k);
  }
  const q = (s: string): string => `"${s.replace(/"/g, "'")}"`;
  const out = [`title: ${title}`, 'mode: sequence', ''];
  for (const p of reading.participants) {
    const person = /\b(user|customer|client|person|operator|admin|browser|shopper|buyer|visitor|member)s?\b/i.test(p);
    out.push(`${ids.get(p)} ${q(p)}${person ? ' [shape: user]' : ''}`);
  }
  out.push('');
  for (const m of reading.messages) {
    out.push(`${ids.get(m.from)} > ${ids.get(m.to)}: ${m.label.replace(/[\n:]/g, ' ')}${m.reply ? ' [style: return]' : ''}`);
  }
  return `${out.join('\n')}\n`;
}
