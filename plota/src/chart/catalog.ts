/**
 * The chart catalogue: what each type is called, which question it answers,
 * the data shape it reads and a small sample of real-looking data. The Charts
 * panel draws its gallery from it, the inspector names types with it, and the
 * tests and the skill's recipes use the same samples. Plain data, no ECharts.
 */
import type { ChartSpec, ChartType } from './types.ts';

export { TYPE_LABEL, CHART_HINT, PRESET_LABEL } from './labels.ts';

/** What the reader asks; the gallery's groups, in order. */
export const CHART_PURPOSES: { id: string; title: string; hint: string; items: { type: ChartType; variant?: Partial<ChartSpec>; label?: string }[] }[] = [
  { id: 'compare', title: 'Compare', hint: 'Which is bigger?', items: [
    { type: 'bar' }, { type: 'bar', variant: { horizontal: true }, label: 'Ranked bars' }, { type: 'lollipop' }, { type: 'radar' }, { type: 'bullet' },
  ] },
  { id: 'trend', title: 'Trend', hint: 'How did it change?', items: [
    { type: 'line' }, { type: 'area' }, { type: 'slope' }, { type: 'combo' }, { type: 'candlestick' },
  ] },
  { id: 'part', title: 'Part to whole', hint: 'What is it made of?', items: [
    { type: 'donut' }, { type: 'pie' }, { type: 'bar', variant: { stacked: 'percent' }, label: 'Stacked 100%' }, { type: 'treemap' }, { type: 'sunburst' }, { type: 'waterfall' },
  ] },
  { id: 'distribution', title: 'Distribution', hint: 'How is it spread?', items: [
    { type: 'scatter' }, { type: 'heatmap' },
  ] },
  { id: 'flow', title: 'Flow', hint: 'Where does it go?', items: [
    { type: 'sankey' }, { type: 'funnel' },
  ] },
  { id: 'kpi', title: 'KPI', hint: 'One number that matters', items: [
    { type: 'kpi' }, { type: 'gauge' }, { type: 'bullet', label: 'Actual vs target' },
  ] },
];

/** A sample per type: what the gallery draws and what a fresh chart of that type starts with. */
export const CHART_SAMPLES: Record<ChartType, ChartSpec> = {
  bar: { type: 'bar', title: 'APAC grew fastest in 2026', unit: '$', data: { categories: ['EMEA', 'APAC', 'Americas', 'LATAM'], series: [{ name: '2025', values: [42, 31, 58, 18] }, { name: '2026', values: [51, 44, 63, 22] }] } },
  line: { type: 'line', title: 'Weekly active users doubled', data: { categories: ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug'], series: [{ name: 'Web', values: [12, 14, 15, 19, 22, 24, 27, 31] }, { name: 'Mobile', values: [8, 9, 11, 12, 15, 17, 18, 21] }] } },
  area: { type: 'area', title: 'Storage keeps climbing', unit: 'TB', data: { categories: ['Q1', 'Q2', 'Q3', 'Q4', 'Q5', 'Q6'], values: [3.1, 3.8, 4.6, 5.9, 7.2, 8.8] } },
  pie: { type: 'pie', title: 'Most traffic is organic', data: { categories: ['Organic', 'Paid', 'Referral', 'Social'], values: [48, 24, 17, 11] } },
  donut: { type: 'donut', title: 'Compute is 61% of spend', unit: '$', data: { categories: ['Compute', 'Storage', 'Network', 'Other'], series: [{ name: 'Monthly spend', values: [61000, 21000, 12000, 6000] }] } },
  scatter: { type: 'scatter', title: 'Bigger teams ship more', data: { rows: [['Team', 'Engineers', 'Deploys / wk', 'Services'], ['Web', 12, 34, 9], ['Data', 8, 18, 6], ['Core', 20, 41, 14], ['Mobile', 9, 22, 5], ['SRE', 6, 30, 11], ['ML', 7, 12, 4]] } },
  radar: { type: 'radar', title: 'Option B wins on scale', data: { categories: ['Cost', 'Speed', 'Scale', 'Security', 'Support'], series: [{ name: 'Option A', values: [80, 70, 55, 72, 60] }, { name: 'Option B', values: [62, 75, 90, 80, 70] }] } },
  funnel: { type: 'funnel', title: '9% of visitors pay', data: { categories: ['Visit', 'Sign up', 'Activate', 'Pay'], values: [10000, 3200, 1700, 900] } },
  gauge: { type: 'gauge', title: 'Uptime this quarter', unit: '%', data: { value: 99.2, min: 95, max: 100, target: 99.5 } },
  heatmap: { type: 'heatmap', title: 'Load peaks midday', data: { rows: [['', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri'], ['9am', 12, 18, 15, 20, 11], ['12pm', 34, 41, 38, 44, 29], ['3pm', 25, 30, 28, 33, 21], ['6pm', 14, 16, 12, 19, 9]] } },
  treemap: { type: 'treemap', title: 'Eng holds most data', unit: 'GB', data: { rows: [['Org', 'Team', 'GB'], ['Eng', 'Web', 40], ['Eng', 'Data', 64], ['Eng', 'ML', 30], ['Ops', 'SRE', 22], ['Ops', 'IT', 14], ['Sales', 'CRM', 18]] } },
  sankey: { type: 'sankey', title: 'Where signups come from', data: { links: [{ source: 'Ads', target: 'Landing', value: 40 }, { source: 'Search', target: 'Landing', value: 60 }, { source: 'Landing', target: 'Trial', value: 55 }, { source: 'Landing', target: 'Bounce', value: 45 }, { source: 'Trial', target: 'Paid', value: 21 }, { source: 'Trial', target: 'Churned', value: 34 }] } },
  sunburst: { type: 'sunburst', title: 'Spend by team', data: { rows: [['Org', 'Team', 'k$'], ['Eng', 'Web', 40], ['Eng', 'Data', 64], ['Ops', 'SRE', 22], ['Ops', 'IT', 14], ['Sales', 'CRM', 18]] } },
  candlestick: { type: 'candlestick', title: 'A volatile week', data: { rows: [['Day', 'Open', 'Close', 'Low', 'High'], ['Mon', 20, 34, 18, 36], ['Tue', 34, 30, 27, 38], ['Wed', 30, 38, 29, 41], ['Thu', 38, 33, 31, 40], ['Fri', 33, 44, 32, 46]] } },
  waterfall: { type: 'waterfall', title: 'Price rise outran churn', unit: '$', data: { categories: ['Start', 'New', 'Upsell', 'Churn', 'Price', 'Total'], values: [120, 34, 18, -26, 12, null] } },
  combo: { type: 'combo', title: 'Orders up, conversion up', data: { categories: ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun'], series: [{ name: 'Orders', values: [1200, 1350, 1500, 1620, 1750, 1900] }, { name: 'Conversion %', values: [2.1, 2.3, 2.5, 2.6, 2.8, 3.0] }] } },
  lollipop: { type: 'lollipop', title: 'Checkout is the slowest step', unit: 'ms', data: { categories: ['Checkout', 'Search', 'Cart', 'Login', 'Home'], values: [820, 540, 410, 260, 180], highlight: ['Checkout'] } },
  slope: { type: 'slope', title: 'Latency fell everywhere but EU', unit: 'ms', data: { rows: [['Region', '2025', '2026'], ['US', 180, 120], ['EU', 140, 165], ['APAC', 240, 150], ['LATAM', 260, 190]] } },
  bullet: { type: 'bullet', title: 'Two of three goals met', unit: '%', data: { rows: [['Measure', 'Actual', 'Target'], ['Revenue', 92, 85], ['Margin', 71, 75], ['NPS', 64, 60]] } },
  kpi: { type: 'kpi', title: 'Monthly recurring revenue', unit: '$', data: { categories: ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul'], series: [{ name: 'MRR', values: [182000, 188000, 195000, 201000, 214000, 226000, 241000] }] } },
};
