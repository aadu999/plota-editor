/**
 * The content a new slide starts with, one per layout: neutral placeholders
 * that show what goes where ("Add slide", "Change layout", the layout picker's
 * thumbnails). Each is a valid, full-looking slide that passes the lint, so a
 * new slide is never broken and the user only replaces words.
 */
import type { LayoutName, SlideSpec } from './types.ts';

const S: Record<LayoutName, Record<string, unknown>> = {
  cover: { kicker: 'Team or project', title: 'Presentation title', subtitle: 'One sentence on what this deck is about and who it is for', byline: 'Presenter name\nDate' },
  section: { number: 1, title: 'Section title', subtitle: 'What this part of the deck covers', points: ['First topic', 'Second topic', 'Third topic'] },
  agenda: {
    kicker: 'Agenda', title: 'What we cover today',
    items: ['Context | Where we are and why it matters', 'Proposal | What we suggest and how it works', 'Plan | Steps, owners and dates', 'Decision | What we ask for today'],
  },
  statement: { kicker: 'Key message', statement: 'State the one idea the audience should remember, in a single sentence.', support: 'Add one line of evidence or context that makes the idea credible.' },
  bullets: {
    kicker: 'Topic', title: 'State the conclusion of this slide as a full sentence',
    points: ['First supporting point, in one line', 'Second supporting point, with a number if you have one', 'Third supporting point', 'Fourth supporting point'],
    callout: { title: 'Why it matters', body: 'One or two lines on the consequence for the audience.', kind: 'info' },
  },
  cards: {
    kicker: 'Topic', title: 'Three ideas carry the proposal',
    items: [
      { title: 'First idea', body: 'What it is and the result it brings, in one or two lines.', icon: 'check', color: 'accent' },
      { title: 'Second idea', body: 'What it is and the result it brings, in one or two lines.', icon: 'layers', color: 'blue' },
      { title: 'Third idea', body: 'What it is and the result it brings, in one or two lines.', icon: 'rocket', color: 'green' },
    ],
    takeaway: 'State the conclusion the audience should remember.',
  },
  kpis: {
    kicker: 'At a glance', title: 'Four numbers sum up the quarter',
    items: [
      { value: '120', label: 'Customers', note: 'Up from 95 last quarter', color: 'accent' },
      { value: '94%', label: 'Retention', note: 'Target 90%', color: 'green' },
      { value: '3.2 d', label: 'Lead time', note: 'Down from 5 days', color: 'blue' },
      { value: '2', label: 'Open risks', note: 'Both have an owner', color: 'amber' },
    ],
    takeaway: 'Say what the numbers mean together.',
  },
  metric: {
    kicker: 'Headline number', title: 'One number carries this slide',
    value: '72%', label: 'of the goal reached', body: 'Say where the number comes from and what it is compared with.', progress: 72,
    points: ['What drove it', 'What holds it back', 'What we do next'],
  },
  process: {
    kicker: 'How it works', title: 'Four stages turn a request into a result',
    steps: [
      { title: 'Request', body: 'What comes in and from whom', icon: 'file' },
      { title: 'Review', body: 'Who checks it and against what', icon: 'search' },
      { title: 'Build', body: 'What is made and how long it takes', icon: 'cogs' },
      { title: 'Deliver', body: 'What the customer receives', icon: 'check' },
    ],
    takeaway: 'Name the stage that decides the overall speed.',
  },
  steps: {
    kicker: 'Method', title: 'Four steps from a draft to a decision',
    steps: [
      { title: 'Write the draft', body: 'Put the proposal on one page, with the problem and the ask.' },
      { title: 'Gather feedback', body: 'Share it with the people it affects and collect their questions.' },
      { title: 'Revise', body: 'Answer every question in the document, not in a meeting.' },
      { title: 'Decide', body: 'The owner decides by a set date and writes the decision down.' },
    ],
  },
  timeline: {
    kicker: 'Milestones', title: 'Five milestones take the project to launch',
    events: [
      { date: 'Jan', title: 'Kick-off', body: 'Team, scope and goals agreed' },
      { date: 'Mar', title: 'First version', body: 'Used by a pilot group' },
      { date: 'May', title: 'Feedback round', body: 'Changes from the pilot' },
      { date: 'Jul', title: 'Ready', body: 'Tested and documented' },
      { date: 'Sep', title: 'Launch', body: 'Available to everyone' },
    ],
  },
  roadmap: {
    kicker: 'Plan', title: 'The plan by phase and workstream',
    phases: ['Now', 'Next', 'Later'], lanes: ['Product', 'Operations', 'Customers'],
    items: [
      { lane: 'Product', phase: 'Now', title: 'First release', status: 'now' },
      { lane: 'Product', phase: 'Next', title: 'Second release', status: 'next' },
      { lane: 'Operations', phase: 'Now', title: 'Support process', status: 'done' },
      { lane: 'Operations', phase: 'Later', title: 'Automation', status: 'later' },
      { lane: 'Customers', phase: 'Next', title: 'Pilot group', status: 'next' },
      { lane: 'Customers', phase: 'Later', title: 'General launch', status: 'later' },
    ],
  },
  comparison: {
    kicker: 'Before and after', title: 'What changes for the team',
    left: { label: 'Today', title: 'How it works now', items: ['First thing that is slow or hard', 'Second pain point', 'Third pain point'] },
    right: { label: 'Target', title: 'How it will work', items: ['What replaces the first one', 'What replaces the second', 'What replaces the third'] },
    takeaway: 'Name the one change that matters most.',
  },
  tradeoff: {
    kicker: 'Option', title: 'Weighing the proposed option', option: 'Option A',
    pros: ['First benefit', 'Second benefit', 'Third benefit'],
    cons: ['First cost or risk', 'Second cost or risk'],
    verdict: 'Recommend it: the benefits outweigh the costs, with one condition.',
  },
  table: {
    kicker: 'Overview', title: 'Three options compared on what matters',
    header: ['Option', 'Cost', 'Time', 'Risk'],
    rows: [['Option A', 'Low', '3 months', { text: 'Low', status: 'green' }], ['Option B', 'Medium', '2 months', { text: 'Medium', status: 'amber' }], ['Option C', 'High', '1 month', { text: 'High', status: 'red' }]],
    takeaway: 'Say which option you recommend and why.',
  },
  chart: {
    kicker: 'Trend', title: 'Sales grew every quarter this year',
    chart: { type: 'bar', data: { categories: ['Q1', 'Q2', 'Q3', 'Q4'], series: [{ name: 'Sales', values: [120, 150, 170, 210] }] }, unit: 'k' },
    takeaway: 'Say what the chart shows in one sentence.',
  },
  dashboard: {
    kicker: 'At a glance', title: 'The quarter on one page',
    kpis: [{ value: '210k', label: 'Sales' }, { value: '+18%', label: 'Growth', color: 'green' }, { value: '94%', label: 'Retention', color: 'blue' }],
    charts: [
      { type: 'line', title: 'Sales by month', data: { categories: ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun'], series: [{ name: 'Sales', values: [30, 34, 33, 38, 41, 44] }] } },
      { type: 'donut', title: 'Sales by region', data: { categories: ['North', 'South', 'East', 'West'], values: [40, 25, 20, 15] } },
    ],
  },
  matrix: {
    kicker: 'Priorities', title: 'Where each item sits by effort and value',
    rows: ['High value', 'Low value'], cols: ['Low effort', 'High effort'], x_label: 'Effort',
    items: [
      { id: 1, row: 'High value', col: 'Low effort', label: 'Quick win', color: 'green' },
      { id: 2, row: 'High value', col: 'High effort', label: 'Big project', color: 'blue' },
      { id: 3, row: 'Low value', col: 'Low effort', label: 'Small task', color: 'amber' },
      { id: 4, row: 'Low value', col: 'High effort', label: 'Avoid', color: 'red' },
    ],
  },
  architecture: {
    kicker: 'Architecture', title: 'Three parts work together',
    zones: [{ at: [0, 0, 8, 6], label: 'Platform', color: 'accent' }, { at: [8, 0, 4, 6], label: 'Users', color: 'blue' }],
    nodes: [
      { id: 'app', at: [0, 1, 4, 2], title: 'Application', sub: 'web and mobile', icon: 'laptop', color: 'accent' },
      { id: 'api', at: [4, 1, 4, 2], title: 'Service', sub: 'API', icon: 'api', color: 'accent' },
      { id: 'db', at: [4, 3, 4, 2], title: 'Data store', sub: 'records', icon: 'db', color: 'primary', variant: 'dark' },
      { id: 'user', at: [8, 1, 4, 2], title: 'Customer', sub: 'browser', icon: 'user', color: 'blue' },
    ],
    links: [{ from: 'user', to: 'api', sides: 'we' }, { from: 'app', to: 'api', label: 'calls' }, { from: 'api', to: 'db', sides: 'sn', label: 'reads' }],
  },
  diagram: {
    kicker: 'Flow', title: 'How a request moves through the system',
    mermaid: 'flowchart LR\n  A[Request] --> B{Valid?}\n  B -- yes --> C[Process]\n  B -- no --> D[Reject]\n  C --> E[(Store)]\n  C --> F[Notify]',
    points: ['Every request is checked first', 'Valid requests are processed and stored', 'The sender is told the result'],
  },
  sequence: {
    kicker: 'Interaction', title: 'What happens when a customer places an order',
    participants: [{ name: 'Customer', icon: 'user' }, { name: 'Shop', icon: 'laptop' }, { name: 'Payments', icon: 'money' }, { name: 'Warehouse', icon: 'box' }],
    messages: [
      { from: 'Customer', to: 'Shop', label: 'place order' },
      { from: 'Shop', to: 'Payments', label: 'charge card' },
      { from: 'Payments', to: 'Shop', label: 'approved', reply: true },
      { from: 'Shop', to: 'Warehouse', label: 'ship items' },
      { from: 'Shop', to: 'Customer', label: 'confirmation', reply: true },
    ],
  },
  code: {
    kicker: 'Example', title: 'A short example of the configuration', file: 'config.yaml',
    code: 'service:\n  name: orders\n  replicas: 3\n  port: 8080\n\ndatabase:\n  host: db.internal\n  pool: 20\n\nfeatures:\n  - fast-checkout\n  - gift-cards',
    notes: ['Explain the first important line', 'Explain the second', 'Say what to change for your case'],
  },
  team: {
    kicker: 'Team', title: 'The people behind the project',
    people: [
      { name: 'Name Surname', role: 'Project lead', body: 'Owns the plan and the decisions' },
      { name: 'Name Surname', role: 'Engineering', body: 'Builds and runs the system' },
      { name: 'Name Surname', role: 'Design', body: 'Shapes what customers see' },
      { name: 'Name Surname', role: 'Operations', body: 'Keeps it running day to day' },
    ],
  },
  image: {
    kicker: 'Screenshot', title: 'What the customer sees',
    caption: 'Replace with your screenshot or photo', body: 'Say what the picture shows and what to look at.',
    points: ['First thing to notice', 'Second thing to notice'],
  },
  quote: { quote: 'A short quote from a customer, an expert or a principle that supports the message.', author: 'Name Surname', role: 'Role, organisation' },
  closing: {
    title: 'Thank you',
    items: [{ title: 'Decision', body: 'What we ask for today.' }, { title: 'Owner', body: 'Who takes it forward.' }, { title: 'Next date', body: 'When we meet again.' }],
    byline: 'Questions and contact',
  },
};

/** The layout's placeholder slide (a fresh copy). */
export function layoutSample(layout: LayoutName): SlideSpec | undefined {
  const s = S[layout];
  return s ? (structuredClone({ layout, ...s }) as unknown as SlideSpec) : undefined;
}
