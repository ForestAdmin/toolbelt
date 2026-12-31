import type {
  Agent,
  Manifest,
  PluginAgent,
  PluginInstallResult,
} from '../../services/skills/skills-manager';

import { Flags } from '@oclif/core';

import AbstractCommand from '../../abstract-command';
import {
  AGENT_LABELS,
  ALL_AGENTS,
  MARKETPLACE_REPO,
  SKILLS_DIR,
  contextFileGroups,
  detectAgents,
  fetchMarketplace,
  forestBlock,
  hasPluginCli,
  installPlugins,
  installSkills,
  isPluginAgent,
  manifestAgents,
  manifestRefs,
  mergeBlock,
  parseMarketplaceRef,
  pluginInstallCommand,
  readManifest,
  refsAfter,
  removeStaleSkillFiles,
  skillDirEntries,
  writeManifest,
} from '../../services/skills/skills-manager';

export default class SkillsInitCommand extends AbstractCommand {
  static override description =
    'Give your coding agent the Forest skills: installs the Forest plugin (Claude Code, Codex) or copies the skills into the repo (Cursor, OpenCode, …).';

  static override flags = {
    agent: Flags.string({
      description: `Coding agent(s) to set up: ${ALL_AGENTS.join(
        ', ',
      )}. Repeatable. Skips the prompt; without it, the agents this repo or this machine points to are detected and used. Required only when nothing is detected.`,
      multiple: true,
      options: [...ALL_AGENTS],
    }),
    ref: Flags.string({
      description: 'Marketplace version: a branch, a tag, or a commit SHA of the main branch.',
      default: 'main',
      parse: parseMarketplaceRef,
    }),
    force: Flags.boolean({
      description: 'Overwrite skill files already installed by a previous run (copy route only).',
      default: false,
    }),
  };

  async run(): Promise<void> {
    const { flags } = await this.parse(SkillsInitCommand);
    const agents = await this.resolveAgents(flags.agent as Agent[] | undefined);

    const pluginAgents = agents.filter(isPluginAgent);
    const copyAgents = agents.filter(agent => !isPluginAgent(agent));
    const previous = readManifest();

    // Plugin route first: it touches nothing in the repo beyond `.claude/settings.json`, so a
    // failure here leaves the working tree as it was.
    const pluginOk = pluginAgents.filter(agent => this.installPluginFor(agent, flags.ref));

    // A copy route that fails leaves the files an earlier run recorded exactly where they were.
    const copied = copyAgents.length
      ? await this.copySkills(flags.ref, flags.force, previous)
      : null;
    const copyOk = copied ? copyAgents : [];

    // Only what actually got set up: a plugin agent whose CLI is missing was skipped, so claiming
    // it in the manifest would have `skills:update` refresh a plugin that was never installed, and
    // its context file would tell the agent about a plugin it does not have.
    const installed = [...pluginOk, ...copyOk];
    if (!installed.length) {
      this.logger.error('Nothing was installed, so nothing was recorded.');
      this.exit(1);

      return;
    }

    const files = copied ?? skillDirEntries(previous?.files ?? []);

    // An earlier run's agents stay recorded: this run adds to the install, it does not replace it,
    // or the skills copied for an agent it did not name would never be refreshed again.
    const recorded = [...new Set([...installed, ...(previous ? manifestAgents(previous) : [])])];
    const groups = contextFileGroups(recorded);
    // One merged block per FILE, not per agent: AGENTS.md serves Codex, Cursor and OpenCode alike,
    // and a second merge would replace the first instead of adding to it.
    groups.forEach((groupAgents, file) => mergeBlock(file, forestBlock(groupAgents)));

    writeManifest({
      ref: flags.ref,
      installedAt: new Date().toISOString(),
      agents: recorded,
      refs: refsAfter(previous ? manifestRefs(previous) : {}, installed, recorded, flags.ref),
      files: [...files, ...groups.keys()],
    });

    this.logNextSteps(pluginOk, copyOk);
  }

  /** Explicit `--agent` wins; otherwise detect, and only ask when there's a terminal to ask in. */
  private async resolveAgents(fromFlag?: Agent[]): Promise<Agent[]> {
    if (fromFlag?.length) return [...new Set(fromFlag)];

    const detected = detectAgents();
    const { inquirer, process: proc } = this.context;
    const interactive = proc?.stdout?.isTTY ?? process.stdout.isTTY;

    if (!interactive) {
      if (!detected.length) {
        throw new Error(
          `No coding agent detected and no --agent given. Re-run with --agent <${ALL_AGENTS.join(
            '|',
          )}>.`,
        );
      }
      this.logger.info(`Detected ${detected.map(a => AGENT_LABELS[a]).join(', ')}.`);

      return detected;
    }

    const { chosen } = await inquirer.prompt([
      {
        type: 'checkbox',
        name: 'chosen',
        // The hint lives in the message, not in inquirer's own one — that one is appended to the
        // first render only and vanishes on the first keypress, right when it is needed most.
        // Arrow keys move without selecting, so "press space" is the one thing users must know.
        message: 'Which coding agent(s) do you use? (space to select, enter to confirm)',
        choices: ALL_AGENTS.map(agent => ({
          name: AGENT_LABELS[agent],
          value: agent,
          checked: detected.includes(agent),
        })),
        validate: (picked: string[]) => picked.length > 0 || 'Pick at least one agent.',
      },
    ]);

    return chosen;
  }

  /** Drive the agent's own plugin CLI. Returns false (and warns) when it can't be used. */
  private installPluginFor(agent: PluginAgent, ref: string): boolean {
    if (!hasPluginCli(agent)) {
      this.logger.warn(
        `${AGENT_LABELS[agent]} selected but its CLI isn't on your PATH — skipping. ` +
          `Install it, then re-run \`forest skills:init --agent ${agent}\`.`,
      );

      return false;
    }

    let result: PluginInstallResult;
    try {
      result = installPlugins(agent, ref);
    } catch (error) {
      // One agent's CLI failing must not cost the others their install, nor the run its manifest.
      this.logger.warn(`${AGENT_LABELS[agent]}: ${error.message}`);

      return false;
    }

    const { installed, failed } = result;
    if (installed.length) {
      this.logger.success(
        `${AGENT_LABELS[agent]}: installed the Forest plugin${
          installed.length > 1 ? 's' : ''
        } (${installed.join(', ')}).`,
        { lineColor: 'green' },
      );
    }
    if (failed.length) {
      this.logger.warn(
        `${AGENT_LABELS[agent]}: could not install ${failed.join(', ')}. Retry by hand with ${failed
          .map(plugin => `\`${pluginInstallCommand(agent, plugin)}\``)
          .join(' and ')}.`,
      );
    }

    return installed.length > 0;
  }

  /**
   * Copy the curated skills into `.agents/skills/` for the agents that only read SKILL.md files.
   * Returns null, having warned, when the route fails: the plugin route may already have installed,
   * and throwing here would leave that install out of the manifest and the context files.
   */
  private async copySkills(
    ref: string,
    force: boolean,
    previous: Manifest | null,
  ): Promise<string[] | null> {
    try {
      return await this.copySkillsFromMarketplace(ref, force, previous);
    } catch (error) {
      this.logger.warn(`Could not copy the Forest skills into ${SKILLS_DIR}/: ${error.message}`);

      return null;
    }
  }

  private async copySkillsFromMarketplace(
    ref: string,
    force: boolean,
    previous: Manifest | null,
  ): Promise<string[]> {
    this.logger.info(`Fetching Forest skills from ${this.chalk.bold(MARKETPLACE_REPO)}@${ref}…`);
    const { root: srcRoot, cleanup } = await fetchMarketplace(ref);
    try {
      const { written, skipped } = installSkills(srcRoot, force, previous?.files ?? null);

      // Prune only Forest-managed skill files that were installed before and are no longer in the
      // bundle (manifest-scoped) — user-added files in the skill dirs are left untouched.
      if (previous) removeStaleSkillFiles(skillDirEntries(previous.files), written);

      this.logger.success(`Forest skills copied to ${SKILLS_DIR}/`, { lineColor: 'green' });
      if (skipped.length) {
        this.logger.warn(
          `Kept your own version of ${skipped.length} file(s) we've never written: ${skipped.join(
            ', ',
          )}. Delete them and re-run to take the Forest version.`,
        );
      }

      return written;
    } finally {
      cleanup();
    }
  }

  private logNextSteps(pluginAgents: PluginAgent[], copyAgents: Agent[]): void {
    if (pluginAgents.length) {
      this.logger.info(
        `Restart ${pluginAgents
          .map(a => AGENT_LABELS[a])
          .join(' / ')} to load the plugin — then try \`/forest:start\`.`,
      );
    }
    if (pluginAgents.includes('claude')) {
      this.logger.info(
        'Commit `.claude/settings.json` so your teammates get the same plugin (they run `claude plugin install forest@forest-admin-ai` once).',
      );
    }
    if (copyAgents.length) {
      this.logger.info(
        `Commit \`${SKILLS_DIR}/\` so your teammates get the skills at clone. Refresh later with \`forest skills:update\`.`,
      );
    }
  }
}
