/**
 * Architecture prose → the services it names and the relations it states.
 *
 * Reported (MCP): `diagram_from_text` given "Users call API Gateway, which
 * invokes Lambda, which reads DynamoDB and writes files to S3. Cognito
 * authenticates users." drew one decision diamond holding the whole sentence,
 * an invented Start terminator and an invented "No" branch — and no icons. The
 * outline reader reads steps; a sentence about services is not a list of steps.
 *
 * This reader is deliberately literal. A node is a service the text names
 * (`services.ts`); a connector is a relation the text states, between a
 * subject and an object, labelled with the words that state it. Nothing is
 * added: no tiers, no terminators, no "missing" branch, no service the text did
 * not name. When the text states no relation it returns null and the caller
 * says so rather than guessing.
 *
 * The grammar it understands is the grammar such descriptions are written in:
 *   A calls B                         A → B  "Calls"
 *   A calls B, which invokes C        B → C  (a relative clause hangs off B)
 *   A reads B and writes files to C   A → C  "Writes files" (the subject carries)
 *   A reads B and C                   A → C  "Reads" (a list of objects)
 *   B is read by A                    A → B  "Reads" (passive)
 *   from A to B / A -> B              A → B
 */
import { findServices, serviceVendor, type ServiceMention, type ServiceName, type ServiceVendor } from './services.ts';

export interface ProseLink { from: string; to: string; label?: string }

export interface ProseArchitecture {
  vendor: ServiceVendor;
  /** services in the order the text first names them */
  services: ServiceName[];
  links: ProseLink[];
  notes: string[];
}

/** Verb stems a relation between two services is stated with. */
const VERB = /\b(call|invok|trigger|read|writ|stor|sav|persist|send|sent|publish|push|forward|rout|stream|feed|fed|consum|subscrib|poll|quer|fetch|load|serv|cach|authenticat|authoriz|authoris|log|notif|deliver|emit|hit|use|using|connect|talk|upload|download|process|updat|insert|put|get|retriev|index|sync|replicat|archiv|run|host|proxi|proxy|request|post|return|respond|repl|rais|alert|ingest|land|drop|enqueu|dequeu|schedul|start|kick|launch|sign|verif|validat|check|look|pull|pass|hand|record|fan|distribut|expos|power|back|front|sit|flow|mov|copi|copy|export|import|transform|enrich|aggregat|analy[sz]|visuali[sz]|monitor|track|scan|encrypt|decrypt|issu|grant|protect|filter|balanc|resolv|deploy|build|test|pick|accept|receiv|handl|emit|reach|access|call)\w*/i;
/** Words the stems above also begin that are only ever nouns here. */
const NOUNS = new Set(['service', 'services', 'server', 'servers', 'serverless', 'backend', 'backends', 'frontend', 'frontends', 'user', 'users', 'data', 'storage', 'requests', 'checkout', 'events', 'lookup', 'monitoring', 'analytics', 'deployment', 'balancer', 'balancers', 'backup', 'backups', 'logic', 'login', 'logins', 'useful', 'usage']);
/** Words that are a verb between two services but a noun elsewhere ("feeds", "streams"). */
const EITHER = /^(feeds?|streams?|runs?|stores?|caches?|index(?:es)?|tracks?|exports?|imports?|deploys?|posts?|filters?|starts?|flows?|records?|builds?|tests?|returns?|process(?:es)?|quer(?:y|ies)|access(?:es)?|logs?|hits?)$/i;
/** The first verb in a stretch of text; a word that is also a noun counts only when no plain verb is there. */
function verbIn(gap: string): RegExpExecArray | null {
  const re = new RegExp(VERB.source, 'gi');
  let either: RegExpExecArray | null = null;
  for (let m = re.exec(gap); m; m = re.exec(gap)) {
    const w = m[0].toLowerCase();
    if (NOUNS.has(w) || /ings$/.test(w)) continue;
    if (EITHER.test(w)) { either ??= m; continue; }
    return m;
  }
  return either;
}

const RELATIVE = /^\s*[,;:(]?\s*(?:which|that|who|where)\b/i;
const PASSIVE = /\b(?:is|are|was|were|gets?|being)\s+(\w+)\s+by\s*$/i;
const ARROW = /^\s*(?:to|into|->|-->|→|=>)\s*$/i;
const FILLER = new Set(['a', 'an', 'the', 'its', 'their', 'to', 'into', 'from', 'in', 'on', 'at', 'via', 'through', 'with', 'using', 'by', 'for', 'of', 'onto', 'and', 'then', 'also', 'which', 'that', 'who', 'it', 'they', 'both', 'all', 'each', 'some']);

/** "  and writes files to " → "Writes files". */
function labelOf(gap: string, verbAt: number): string | undefined {
  const words = gap.slice(verbAt).replace(/[,;:()]/g, ' ').split(/\s+/).filter(Boolean);
  while (words.length && FILLER.has(words[words.length - 1].toLowerCase())) words.pop();
  const kept = words.slice(0, 4).join(' ');
  return kept ? kept[0].toUpperCase() + kept.slice(1) : undefined;
}

const IRREGULAR: Record<string, string> = {
  written: 'Writes', read: 'Reads', sent: 'Sends', fed: 'Feeds', run: 'Runs', built: 'Builds',
  held: 'Holds', kept: 'Keeps', made: 'Makes', taken: 'Takes', given: 'Gives', fetched: 'Fetches',
};
/** "written" → "Writes": a passive relation is labelled as its subject does it. */
function active(participle: string): string {
  const w = participle.toLowerCase();
  if (IRREGULAR[w]) return IRREGULAR[w];
  let v = w;
  if (/ied$/.test(w)) v = w.replace(/ied$/, 'ies');
  else if (/(sh|ch|ss|x)ed$/.test(w)) v = w.replace(/ed$/, 'es');
  else if (/(at|iz|is|ok|or|um|v|ur|as|us|ag|ar|ad|od|ud|ic|ut|ib|ir|in|id)ed$/.test(w)) v = w.replace(/d$/, 's');
  else if (/ed$/.test(w)) v = w.replace(/ed$/, 's');
  return v[0].toUpperCase() + v.slice(1);
}

/** Split into sentences without breaking "Pub/Sub", "Node.js" or "e.g.". */
const sentences = (text: string): string[] =>
  text.replace(/\b(e\.g|i\.e|etc)\./gi, '$1').split(/(?<=[.!?;])\s+(?=[A-Z0-9"'(])|\n+/).map((s) => s.trim()).filter(Boolean);

/**
 * Read the services and relations out of architecture prose. Null when the
 * text names fewer than two services or states no relation between them.
 */
export function readArchitectureProse(text: string): ProseArchitecture | null {
  const vendor = serviceVendor(text);
  const services = new Map<string, ServiceName>();
  const links: ProseLink[] = [];
  const link = (a: ServiceMention, b: ServiceMention, label?: string): void => {
    if (a.service.key === b.service.key) return;
    if (links.some((l) => l.from === a.service.key && l.to === b.service.key)) return;
    links.push({ from: a.service.key, to: b.service.key, ...(label ? { label } : {}) });
  };

  for (const s of sentences(text)) {
    const ms = findServices(s, vendor);
    for (const m of ms) if (!services.has(m.service.key)) services.set(m.service.key, m.service);
    let subject: ServiceMention | undefined;
    let label: string | undefined;
    for (let i = 1; i < ms.length; i++) {
      const prev = ms[i - 1], cur = ms[i];
      const gap = s.slice(prev.end, cur.start);
      // "Orders are written to B by A": the verb sits before the object
      const before = /^\s*by\s+(?:the\s+|an?\s+)?$/i.test(gap) ? /\b(?:is|are|was|were|gets?|get)\s+(\w+)\s+(?:to|into|in|from|on|onto)?\s*$/i.exec(s.slice(0, prev.start)) : null;
      if (before) {
        link(cur, prev, active(before[1]));
        continue;
      }
      const passive = PASSIVE.exec(gap);
      if (passive) {
        // "B is read by A": the object came first
        link(cur, prev, active(passive[1]));
        subject = cur; label = active(passive[1]);
        continue;
      }
      const verb = verbIn(gap);
      if (verb) {
        const who = RELATIVE.test(gap) ? prev
          : /^\s*[,;]?\s*(?:and|then|,)\s/i.test(gap) && subject ? subject
            : prev;
        label = labelOf(gap, verb.index);
        link(who, cur, label);
        subject = who;
        continue;
      }
      if (ARROW.test(gap)) { link(prev, cur, label); continue; }
      // no verb between them: a list of objects ("reads A and B") — unless the
      // next stretch makes `cur` the subject of a clause of its own
      const next = ms[i + 1] ? s.slice(cur.end, ms[i + 1].start) : '';
      const startsClause = !!verbIn(next) && !RELATIVE.test(next) && !/^\s*[,;]?\s*and\s/i.test(next);
      if (subject && !startsClause && /^\s*(?:,|and|or|&|as well as|plus)?\s*(?:,|and|or)?\s*$/i.test(gap)) link(subject, cur, label);
    }
  }
  const named = [...services.values()];
  if (named.length < 2 || !links.length) return null;
  const linked = new Set(links.flatMap((l) => [l.from, l.to]));
  const loose = named.filter((n) => !linked.has(n.key));
  const vendorName = vendor === 'aws' ? 'AWS' : vendor === 'gcp' ? 'Google Cloud' : vendor === 'azure' ? 'Azure' : 'vendor-neutral';
  return {
    vendor,
    services: named,
    links,
    notes: [
      `Read as architecture prose (${vendorName}): ${named.length} services named, ${links.length} relations stated; nothing added.`,
      ...(loose.length ? [`Named but not related to anything: ${loose.map((n) => n.name).join(', ')} — drawn unconnected.`] : []),
    ],
  };
}

const q = (s: string): string => `"${s.replace(/"/g, '\\"')}"`;
const ident = (key: string): string => key.replace(/[^a-z0-9_]/gi, '_');

/**
 * The reading as DSL: one service tile per named service, one connector per
 * stated relation, laid out left to right. No groups — a tier frame is a
 * claim the text did not make.
 */
export function proseArchitectureDsl(p: ProseArchitecture, title?: string): string {
  const out = [`title: ${title ?? 'Architecture'}`, 'mode: cloud', 'direction: right', ''];
  for (const s of p.services) out.push(`${ident(s.key)} ${q(s.name)} [shape: cloudTile, icon: ${s.icon}]`);
  out.push('');
  for (const l of p.links) out.push(`${ident(l.from)} > ${ident(l.to)}${l.label ? `: ${l.label.replace(/[:\n]/g, ' ')}` : ''}`);
  return `${out.join('\n')}\n`;
}
