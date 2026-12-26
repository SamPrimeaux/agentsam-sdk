import { confirm, intro, isCancel, multiselect, note, outro, select } from '@clack/prompts';
import { usageError } from '../../packages/agentsam-errors/src/cli.js';
import { getSkill, listSkills, loadSkill } from '../skills/catalog.js';
import { detectAgents, executeSetup, planSetup } from '../skills/setup.js';
import { resolveNpmSkillPackage } from './skill.js';

/**
 * Person-facing skills surface. Presentation only: the generated catalog
 * (src/skills/catalog-generator.js) owns what is offered, local-store owns
 * what is installed, setup.js owns installing. This file renders states
 * truthfully and never dumps the wall.
 */

const STATE_LABEL = {
  included: 'included',
  available: 'available',
  installed: 'installed',
  'update-available': 'update',
};
const STATE_MARK = { included: '●', available: '○', installed: '✓', 'update-available': '↑' };

function truncate(text, max) {
  const value = String(text || '');
  if (value.length <= max) return value;
  return `${value.slice(0, Math.max(0, max - 1))}…`;
}

export function filterSkills(skills, query) {
  if (!query) return skills;
  const needle = query.toLowerCase();
  return skills.filter((s) => [s.id, s.title, s.description, s.group, ...(s.aliases || [])]
    .some((field) => String(field || '').toLowerCase().includes(needle)));
}

export function renderSkillsList(skills, { width = 100, verbose = false, query = '' } = {}) {
  const counts = { included: 0, available: 0, installed: 0, 'update-available': 0 };
  for (const skill of skills) counts[skill.state] = (counts[skill.state] || 0) + 1;
  const lines = [
    `AgentSam skills · ${skills.length} offered`
      + ` · ${counts.included} included · ${counts.available} available`
      + ` · ${counts.installed} installed`
      + (counts['update-available'] ? ` · ${counts['update-available']} update available` : ''),
    query ? `Matching "${query}"` : 'Every skill the SDK offers, with its state on this machine.',
    '',
  ];
  const idWidth = width >= 120 ? 36 : width >= 100 ? 32 : 27;
  let currentGroup = null;
  for (const skill of skills) {
    if (skill.group !== currentGroup) {
      currentGroup = skill.group;
      lines.push(currentGroup);
    }
    const state = STATE_LABEL[skill.state] || skill.state;
    const descMax = Math.max(12, width - idWidth - 16);
    lines.push(
      `  ${STATE_MARK[skill.state] || '·'} ${truncate(skill.id, idWidth).padEnd(idWidth)} ${state.padEnd(9)} ${truncate(skill.short_description || skill.description, descMax)}`,
    );
    if (verbose) {
      if (skill.aliases?.length) lines.push(`      aliases: ${skill.aliases.join(', ')}`);
      lines.push(`      ${skill.package_name}@${skill.package_version} · ${skill.file_count} files · ${skill.state === 'available' ? `install: agentsam skills setup --skill ${skill.id}` : `open: agentsam skills ${skill.id}`}`);
    }
  }
  lines.push(
    '',
    'Next:',
    truncate('  agentsam skills browse             interactive catalog', width),
    truncate('  agentsam skills setup              choose skills to install into ~/.agentsam/skills', width),
    truncate('  agentsam skills info <id>          details for one skill', width),
    truncate('  agentsam skills <search>           filter the list', width),
    '',
  );
  return lines.join('\n');
}

export function renderSkillInfo(skill) {
  const lines = [
    `${skill.title} (${skill.id})`,
    '',
    skill.description,
    '',
    `  state      ${skill.state}`,
    `  group      ${skill.group}`,
    `  owner      ${skill.package_name}@${skill.package_version}`,
    `  files      ${skill.file_count}`,
  ];
  if (skill.aliases?.length) lines.push(`  aliases    ${skill.aliases.join(', ')}`);
  if (skill.slash) lines.push(`  trigger    ${skill.slash}`);
  lines.push(
    '',
    skill.state === 'available'
      ? `Install:  agentsam skills setup --skill ${skill.id}`
      : `Open:     agentsam skills ${skill.id}`,
    '',
  );
  return lines.join('\n');
}

function parseListArgs(argv) {
  const out = { json: false, verbose: false, references: false, query: '', id: '' };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--json') out.json = true;
    else if (arg === '--verbose' || arg === '--full') out.verbose = true;
    else if (arg === '--references') out.references = true;
    else if (arg === '--search') out.query = argv[++i] || '';
    else if (arg.startsWith('-')) throw usageError(`Unknown skills option: ${arg}`, { command: 'agentsam skills' });
    else if (!out.id) out.id = arg;
    else out.query = `${out.query} ${arg}`.trim();
  }
  return out;
}

function parseSetupArgs(argv) {
  const out = { all: false, skills: [], scope: null, agents: null, method: null, yes: false, json: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--all') out.all = true;
    else if (arg === '--skill') out.skills.push(...String(argv[++i] || '').split(',').filter(Boolean));
    else if (arg === '--global' || arg === '-g') out.scope = 'global';
    else if (arg === '--project') out.scope = 'project';
    else if (arg === '--agent') out.agents = [...(out.agents || []), ...String(argv[++i] || '').split(',').filter(Boolean)];
    else if (arg === '--method') out.method = argv[++i];
    else if (arg === '--yes' || arg === '-y') out.yes = true;
    else if (arg === '--json') out.json = true;
    else if (arg === '--copy') out.method = 'copy';
    else if (arg === '--symlink') out.method = 'symlink';
    else throw usageError(`Unknown skills setup option: ${arg}`, { command: 'agentsam skills' });
  }
  return out;
}

function help() {
  return [
    'AgentSam · skills',
    '  agentsam skills                         browse all offers in an interactive terminal',
    '  agentsam skills list                    grouped, non-interactive catalog',
    '  agentsam skills browse [--search <q>]   choose a group, inspect, install or update',
    '  agentsam skills <search>                filter by name, alias, or topic',
    '  agentsam skills info <id>               details for one skill',
    '  agentsam skills <id> [--references]     print skill instructions',
    '  agentsam skills setup                   choose skills to install (interactive)',
    '  agentsam skills setup --all -y          install everything, no prompts',
    '  agentsam skills setup --skill <id> -y   install one skill, no prompts',
    '      [--global|--project] [--agent universal,claude-code] [--method symlink|copy] [--json]',
    '',
    'Skills install into ~/.agentsam/skills; other agents symlink from there.',
    '',
  ].join('\n');
}

async function runSetup(argv, options) {
  const write = options.write;
  const opts = parseSetupArgs(argv);
  const offered = listSkills(options);
  const interactive = options.interactive
    ?? Boolean(process.stdin.isTTY && process.stdout.isTTY && !opts.yes && !opts.json);
  const prompts = options.prompts || { intro, outro, multiselect, select, confirm, note, isCancel };

  let selected = null;
  if (opts.all) selected = offered;
  else if (opts.skills.length) {
    selected = opts.skills.map((id) => {
      const skill = getSkill(id, options);
      if (!skill) throw usageError(`Unknown skill: ${id}. Run agentsam skills to see every offered skill.`, { command: 'agentsam skills' });
      return skill;
    });
  }

  let scope = opts.scope;
  let agents = opts.agents;
  let method = opts.method;

  if (interactive) {
    prompts.intro('AgentSam skills setup');
    write(`  Source: AgentSam catalog\n  Found ${offered.length} skills\n`);
    if (!selected) {
      const picked = await prompts.multiselect({
        message: 'Select skills to install',
        options: [
          { value: '__all__', label: `Select all (${offered.length})` },
          ...offered.map((s) => ({
            value: s.id,
            label: s.id,
            hint: `${s.group} · ${STATE_LABEL[s.state]}`,
          })),
        ],
        required: true,
      });
      if (prompts.isCancel(picked)) { write('  Installation cancelled — nothing was installed.\n'); return { cancelled: true }; }
      selected = picked.includes('__all__')
        ? offered
        : offered.filter((s) => picked.includes(s.id));
    }
    if (!scope) {
      scope = await prompts.select({
        message: 'Installation scope',
        options: [
          { value: 'global', label: 'Global', hint: '~/.agentsam/skills' },
          { value: 'project', label: 'Project', hint: './.agentsam/skills' },
        ],
      });
      if (prompts.isCancel(scope)) { write('  Installation cancelled — nothing was installed.\n'); return { cancelled: true }; }
    }
    if (!agents) {
      const detected = detectAgents(options);
      write(`  Detected agents: ${detected.filter((a) => a.detected).map((a) => a.label).join(', ') || 'none'}\n`);
      agents = await prompts.multiselect({
        message: 'Which agents should link to these skills?',
        options: detected.map((a) => ({
          value: a.id,
          label: a.label,
          hint: a.detected ? 'detected' : 'not detected',
        })),
        initialValues: detected.filter((a) => a.detected).map((a) => a.id),
        required: false,
      });
      if (prompts.isCancel(agents)) { write('  Installation cancelled — nothing was installed.\n'); return { cancelled: true }; }
    }
    if (!method) {
      method = await prompts.select({
        message: 'Installation method',
        options: [
          { value: 'symlink', label: 'Symlink (Recommended)', hint: 'other agents point at ~/.agentsam/skills' },
          { value: 'copy', label: 'Copy', hint: 'independent copies per agent' },
        ],
      });
      if (prompts.isCancel(method)) { write('  Installation cancelled — nothing was installed.\n'); return { cancelled: true }; }
    }
  }

  if (!selected) {
    throw usageError('Choose skills with --all or --skill <id>, or run agentsam skills setup in a terminal for the guided flow.', { command: 'agentsam skills' });
  }
  scope = scope || 'global';
  method = method || 'symlink';
  if (!agents) agents = detectAgents(options).filter((a) => a.detected).map((a) => a.id);

  const plan = planSetup(selected, { ...options, scope, agents, method });
  const summary = [
    'Installation summary',
    `  ${plan.destination}`,
    ...plan.items.map((item) => `    ${item.skill.id}  (${item.fileCount} files · ${item.source})`),
    `  scope: ${plan.scope} · method: ${plan.method}`
      + (plan.agents.length ? ` · links: ${plan.agents.map((a) => a.label).join(', ')}` : ' · no agent links'),
  ].join('\n');

  if (interactive && !opts.yes) {
    prompts.note(summary, 'Summary');
    const proceed = await prompts.confirm({ message: 'Proceed with installation?' });
    if (prompts.isCancel(proceed) || !proceed) {
      write('  Installation cancelled — nothing was installed.\n');
      return { cancelled: true };
    }
  } else if (!opts.json) {
    write(`${summary}\n`);
  }

  const result = await executeSetup(plan, {
    ...options,
    downloadPackage: options.downloadPackage
      || ((spec) => resolveNpmSkillPackage(spec, options)),
  });

  if (opts.json) {
    write(`${JSON.stringify(result, null, 2)}\n`);
    return result;
  }
  if (result.installed.length) {
    write(`\nInstalled ${result.installed.length} skill${result.installed.length === 1 ? '' : 's'}\n  ${result.destination}\n`);
    for (const item of result.installed) {
      write(`  ✓ ${item.id}${item.linked.length ? `  (linked: ${item.linked.join(', ')})` : ''}\n`);
    }
  }
  for (const failure of result.failed) write(`  ✗ ${failure.id}: ${failure.error}\n`);
  for (const warning of result.warnings) write(`  ! ${warning}\n`);
  const updates = listSkills(options).filter((s) => s.state === 'update-available');
  if (updates.length) write(`\n${updates.length} installed skill(s) have updates. Run agentsam skills setup --all -y to refresh them.\n`);
  write('\nDone. Review skills before use; they run with full agent permissions.\n');
  if (interactive) prompts.outro('Skills ready');
  return result;
}

/** Browse the same shipped offer catalog as list/setup. No network, database,
 * account mutation or installation occurs before the existing setup flow. */
async function runBrowse(argv, options) {
  const parsed = parseListArgs(argv);
  if (parsed.id) throw usageError('Use --search <query> to filter the skill browser.', { command: 'agentsam skills browse' });
  const offered = filterSkills(listSkills(options), parsed.query);
  const interactive = options.interactive ?? Boolean(process.stdin.isTTY && process.stdout.isTTY);
  if (!interactive || parsed.json) {
    options.write(parsed.json ? JSON.stringify(offered, null, 2)+'\n'
      : renderSkillsList(offered, { width: options.width || process.stdout.columns || 100, query: parsed.query, verbose: parsed.verbose }));
    return offered;
  }
  const prompts = options.prompts || { intro, outro, select, isCancel };
  const done = value => prompts.isCancel(value) || value === '__exit__';
  prompts.intro('AgentSam · Browse skills');
  if (!offered.length) { prompts.outro('No matching skills'); return offered; }
  const groups = [...new Set(offered.map(s => s.group))];
  while (true) {
    const group = await prompts.select({
      message: parsed.query ? 'Matching '+parsed.query : 'Choose a skill group',
      options: [
        { value: '__all__', label: 'All skills', hint: String(offered.length)+' offered' },
        ...groups.map(g=>({value:g,label:g,hint:String(offered.filter(s=>s.group===g).length)+' skills'})),
        {value:'__exit__',label:'Exit'},
      ],
      maxItems:12,
    });
    if (done(group)) { prompts.outro('Skills browser closed'); return {cancelled:true}; }
    const choices = group==='__all__'?offered:offered.filter(s=>s.group===group);
    const id = await prompts.select({
      message: group==='__all__'?'All skills':group,
      options: [
        ...choices.map(s=>({value:s.id,label:STATE_MARK[s.state]+' '+s.id,
          hint:STATE_LABEL[s.state]+' · '+truncate(s.short_description||s.description,72)})),
        {value:'__back__',label:'Back to groups'},
        {value:'__exit__',label:'Exit'},
      ],
      maxItems:12,
    });
    if (done(id)) { prompts.outro('Skills browser closed'); return {cancelled:true}; }
    if (id==='__back__') continue;
    const skill=getSkill(id, options);
    options.write(renderSkillInfo(skill));
    const action=await prompts.select({
      message: 'What would you like to do?',
      options:[
        ...(skill.state!=='available'?[{value:'open',label:'Read instructions'}]:[]),
        {value:'install',label:skill.state==='update-available'?'Update skill':
          skill.state==='installed'?'Reinstall / link to other agents':'Install skill',hint:'Review scope and links before confirming'},
        {value:'__back__',label:'Back to groups'},
        {value:'__exit__',label:'Exit'},
      ],
    });
    if (done(action)) { prompts.outro('Skills browser closed'); return {cancelled:true}; }
    if(action==='__back__') continue;
    if(action==='install') return runSetup(['--skill',id],options);
    if(action==='open') return runSkills([id],options);
  }
}

export async function runSkills(argv = [], options = {}) {
  const write = options.write || ((t) => process.stdout.write(t));
  const opts = { ...options, write };
  const [first, ...rest] = argv;

  if (first === '--help' || first === '-h' || first === 'help') {
    write(help());
    return null;
  }
  if (first === 'browse' || (!first && (options.interactive ?? Boolean(process.stdin.isTTY && process.stdout.isTTY)))) return runBrowse(rest, opts);
  if (first === 'list') return runBrowse(rest, { ...opts, interactive:false });
  if (first === 'setup' || first === 'add') return runSetup(rest, opts);
  if (first === 'info') {
    const parsed = parseListArgs(rest);
    const skill = parsed.id ? getSkill(parsed.id, opts) : null;
    if (!skill) throw usageError(`Unknown skill: ${parsed.id || '(none)'}. Run agentsam skills to see every offered skill.`, { command: 'agentsam skills' });
    write(parsed.json ? `${JSON.stringify(skill, null, 2)}\n` : renderSkillInfo(skill));
    return skill;
  }

  const parsed = parseListArgs(argv);
  const width = options.width || process.stdout.columns || 100;

  // A bare word that is not a skill id/alias is a search, not an error.
  if (parsed.id && !getSkill(parsed.id, opts) && !parsed.json) {
    const matches = filterSkills(listSkills(opts), parsed.id);
    write(renderSkillsList(matches, { width, verbose: parsed.verbose, query: parsed.id }));
    return matches;
  }

  if (!parsed.id) {
    const skills = filterSkills(listSkills(opts), parsed.query);
    write(parsed.json
      ? `${JSON.stringify(skills, null, 2)}\n`
      : renderSkillsList(skills, { width, verbose: parsed.verbose, query: parsed.query }));
    return skills;
  }

  let loaded;
  try {
    loaded = loadSkill(parsed.id, { ...opts, references: parsed.references });
  } catch (error) {
    if (error.code !== 'SKILL_NOT_INSTALLED') throw error;
    const interactive = options.interactive ?? Boolean(process.stdin.isTTY && process.stdout.isTTY);
    if (!interactive || parsed.json) throw error;
    const prompts = options.prompts || { confirm, isCancel };
    const install = await prompts.confirm({
      message: `${error.skillId} is offered but not installed yet. Install it into ~/.agentsam/skills?`,
    });
    if (prompts.isCancel(install) || !install) {
      write('  Not installed. Run agentsam skills setup when ready.\n');
      return null;
    }
    await runSetup(['--skill', error.skillId, '-y'], opts);
    loaded = loadSkill(parsed.id, { ...opts, references: parsed.references });
  }
  if (parsed.json) {
    write(`${JSON.stringify(loaded, null, 2)}\n`);
    return loaded;
  }
  write(`${loaded.instructions.trimEnd()}\n`);
  for (const reference of loaded.references || []) {
    write(`\n---\nReference: ${reference.path}\n---\n\n${reference.content.trimEnd()}\n`);
  }
  return loaded;
}
