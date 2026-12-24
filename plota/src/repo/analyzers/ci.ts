/**
 * CI/CD pipelines: GitHub Actions workflows and GitLab CI → triggers, jobs,
 * job order (`needs`, stages), a one-line summary of each job's steps and
 * what it deploys to.
 */
import { isMap, parseYaml } from '../../ai/miniYaml.ts';
import type { YamlValue } from '../../ai/miniYaml.ts';
import type { RepoFiles } from '../files.ts';
import { baseOf, lineOf } from '../files.ts';
import type { CiJob, CiPipeline, RepoModel } from '../model.ts';

const TRIVIAL_ACTIONS = /^actions\/(checkout|setup-\w+|cache|upload-artifact|download-artifact)|^pnpm\/action-setup|^oven-sh\/setup-bun|^astral-sh\/setup-uv/;

/** Deploy targets named by a command or an action. */
const DEPLOY: [RegExp, string][] = [
  [/wrangler(-action)?\b.*\b(deploy|publish)|cloudflare\/(wrangler-action|pages-action)/i, 'Cloudflare'],
  [/\bterraform\s+apply|hashicorp\/setup-terraform/i, 'Terraform apply'],
  [/\bcdk\s+deploy/i, 'AWS CDK deploy'],
  [/\bsam\s+deploy|aws-actions\/|\baws\s+(s3|ecs|lambda|cloudformation|deploy)/i, 'AWS'],
  [/\bserverless\s+deploy|\bsls\s+deploy/i, 'AWS (Serverless)'],
  [/azure\/|\baz\s+(webapp|functionapp|deployment|acr|aks)/i, 'Azure'],
  [/google-github-actions\/|\bgcloud\s+(run|functions|app|builds)/i, 'Google Cloud'],
  [/\bkubectl\s+(apply|rollout|set)|\bhelm\s+(upgrade|install)|azure\/k8s-deploy/i, 'Kubernetes'],
  [/docker\/build-push-action|\bdocker\s+push/i, 'Container registry'],
  [/\bnpm\s+publish|\bpnpm\s+publish|JS-DevTools\/npm-publish/i, 'npm'],
  [/\bvercel\b.*(deploy|--prod)|amondnet\/vercel-action/i, 'Vercel'],
  [/\bnetlify\s+deploy|nwtgck\/actions-netlify/i, 'Netlify'],
  [/\bfirebase\s+deploy|FirebaseExtended\/action-hosting-deploy/i, 'Firebase'],
  [/\bfly\s+deploy|superfly\/flyctl-actions/i, 'Fly.io'],
  [/\brsync\b|\bscp\b|appleboy\/(ssh|scp)-action/i, 'Server (SSH)'],
  [/peaceiris\/actions-gh-pages|actions\/deploy-pages/i, 'GitHub Pages'],
  [/\btwine\s+upload|pypa\/gh-action-pypi-publish/i, 'PyPI'],
];

export function deployTarget(text: string): string | undefined {
  for (const [re, name] of DEPLOY) if (re.test(text)) return name;
  return undefined;
}

/** The gist of a shell step: its first meaningful command, short. */
function gist(run: string): string {
  const line = run.split('\n').map((l) => l.trim()).find((l) => l && !l.startsWith('#') && !/^(set -|echo |cd )/.test(l)) ?? run.trim().split('\n')[0];
  return line.replace(/\s+/g, ' ').slice(0, 48);
}

function triggersOf(on: YamlValue | undefined): string[] {
  if (typeof on === 'string') return [on];
  if (Array.isArray(on)) return on.map(String);
  if (on && typeof on === 'object' && isMap(on)) {
    return Object.entries(on).map(([k, v]) => {
      if (isMap(v) && Array.isArray(v.branches)) return `${k} (${v.branches.map(String).join(', ')})`;
      if (isMap(v) && Array.isArray(v.tags)) return `${k} (tags)`;
      if (k === 'schedule' && Array.isArray(v)) return `schedule (${v.map((x) => (isMap(x) ? String(x.cron) : String(x))).join('; ')})`;
      return k;
    });
  }
  return [];
}

const GITLAB_RESERVED = new Set(['stages', 'variables', 'default', 'include', 'workflow', 'image', 'services', 'before_script', 'after_script', 'cache', 'pages:deploy']);

export function analyzeCi(files: RepoFiles, model: RepoModel): void {
  for (const p of files.paths) {
    const gh = /^\.github\/workflows\/[^/]+\.ya?ml$/.test(p);
    const gl = baseOf(p) === '.gitlab-ci.yml';
    if (!gh && !gl) continue;
    const text = files.read(p) ?? '';
    let doc: YamlValue;
    try { doc = parseYaml(text); } catch { model.warnings.push(`${p}: not readable YAML`); continue; }
    if (!isMap(doc)) continue;
    const jobs: CiJob[] = [];
    if (gh) {
      const js = isMap(doc.jobs) ? doc.jobs : {};
      for (const [id, j] of Object.entries(js)) {
        if (!isMap(j)) continue;
        const steps: string[] = [];
        let deploys: string | undefined;
        if (typeof j.uses === 'string') { steps.push(`reusable: ${j.uses}`); deploys = deployTarget(j.uses); }
        for (const s of Array.isArray(j.steps) ? j.steps : []) {
          if (!isMap(s)) continue;
          const uses = typeof s.uses === 'string' ? s.uses : '';
          const run = typeof s.run === 'string' ? s.run : '';
          deploys ??= deployTarget(`${uses}\n${run}\n${typeof s.name === 'string' ? s.name : ''}`);
          if (uses && TRIVIAL_ACTIONS.test(uses)) continue;
          if (typeof s.name === 'string') steps.push(s.name.slice(0, 48));
          else if (run) steps.push(gist(run));
          else if (uses) steps.push(uses.split('@')[0]);
        }
        const needs = Array.isArray(j.needs) ? j.needs.map(String) : typeof j.needs === 'string' ? [j.needs] : [];
        jobs.push({ id, name: typeof j.name === 'string' && !j.name.includes('${{') ? j.name : id, needs, steps: steps.slice(0, 8), ...(deploys ? { deploys } : {}), evidence: [{ file: p, line: lineOf(text, new RegExp(`^\\s{2}${id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*:`, 'm')) }] });
      }
      model.ci.pipelines.push({ id: `gh-${baseOf(p).replace(/\.ya?ml$/, '')}`, provider: 'github', name: typeof doc.name === 'string' ? doc.name : baseOf(p), file: p, triggers: triggersOf(doc.on ?? doc.true), jobs });
    } else {
      const stages = Array.isArray(doc.stages) ? doc.stages.map(String) : ['build', 'test', 'deploy'];
      for (const [id, j] of Object.entries(doc)) {
        if (GITLAB_RESERVED.has(id) || id.startsWith('.') || !isMap(j)) continue;
        const script = [...(Array.isArray(j.script) ? j.script : typeof j.script === 'string' ? [j.script] : [])].map(String);
        const stage = typeof j.stage === 'string' ? j.stage : 'test';
        const needs = Array.isArray(j.needs) ? j.needs.map((n) => (isMap(n) ? String(n.job) : String(n))) : [];
        const deploys = deployTarget(script.join('\n') + (typeof j.environment === 'string' ? ` ${j.environment}` : '')) ?? (j.environment ? 'environment' : undefined);
        jobs.push({ id, name: id, needs, stage, steps: script.map(gist).slice(0, 8), ...(deploys ? { deploys } : {}), evidence: [{ file: p, line: lineOf(text, new RegExp(`^${id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*:`, 'm')) }] });
      }
      // no `needs`: a job waits for every job of the stage before it
      for (const j of jobs) {
        if (j.needs.length) continue;
        const i = stages.indexOf(j.stage ?? '');
        for (let k = i - 1; k >= 0; k--) {
          const prev = jobs.filter((x) => x.stage === stages[k]).map((x) => x.id);
          if (prev.length) { j.needs = prev; break; }
        }
      }
      const pipeline: CiPipeline = { id: 'gitlab-ci', provider: 'gitlab', name: 'GitLab CI', file: p, triggers: isMap(doc.workflow) ? ['workflow rules'] : ['push', 'merge request'], jobs };
      model.ci.pipelines.push(pipeline);
    }
  }
}
