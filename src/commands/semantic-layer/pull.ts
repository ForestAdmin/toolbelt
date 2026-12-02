import type { SemanticLayerCollection } from '../../services/semantic-layer-manager';
import type { Config } from '@oclif/core';

import { Flags } from '@oclif/core';

import AbstractSemanticLayerCommand from '../../abstract-semantic-layer-command';
import {
  DEFAULT_DIRECTORY,
  hasLocalChanges,
  isPlainFileName,
  readPullState,
  writePull,
} from '../../services/semantic-layer-files';
import mapInBatches from '../../utils/map-in-batches';

export default class SemanticLayerPullCommand extends AbstractSemanticLayerCommand {
  private readonly inquirer: { prompt(questions: unknown): Promise<{ confirm: boolean }> };

  static override description =
    'Write the descriptions of every collection you can reach in the production environment to one JSON file per collection.';

  static override flags = {
    projectId: Flags.integer({
      char: 'p',
      description: 'Forest project ID.',
    }),
    dir: Flags.string({
      description: 'Folder of the files.',
      default: DEFAULT_DIRECTORY,
    }),
    yes: Flags.boolean({
      char: 'y',
      description: 'Overwrite local changes not pushed yet without asking.',
    }),
    json: Flags.boolean({
      description: 'Print the result as JSON.',
    }),
  };

  constructor(argv: string[], config: Config, plan?) {
    super(argv, config, plan);
    const { assertPresent, inquirer } = this.context;
    assertPresent({ inquirer });
    this.inquirer = inquirer;
  }

  protected async runAuthenticated(): Promise<void> {
    const { flags } = await this.parse(SemanticLayerPullCommand);
    const interactive = Boolean(process.stdin.isTTY);
    const previousState = readPullState(flags.dir);
    const requestedProjectId = flags.projectId ?? previousState?.projectId;

    if (!interactive && requestedProjectId === undefined) {
      this.logger.error('Without a terminal, the CLI cannot ask for the project: pass -p.');
      this.exit(1);
    }

    if (!flags.yes && hasLocalChanges(flags.dir, previousState)) {
      if (!interactive) {
        this.logger.error(
          `${flags.dir} holds changes not pushed yet: pass --yes to overwrite them.`,
        );
        this.exit(1);
      }

      const { confirm } = await this.inquirer.prompt([
        {
          message: `${flags.dir} holds changes not pushed yet. Overwrite them?`,
          name: 'confirm',
          type: 'confirm',
          default: false,
        },
      ]);
      if (!confirm) {
        this.logger.info('Aborted: no file was written.');
        return;
      }
    }

    const { manager, productionName, projectId } = await this.connectToProduction(
      requestedProjectId,
    );
    let collections: Array<{ name: string; layer: SemanticLayerCollection }>;
    try {
      const coverage = await manager.getCoverage();
      collections = await mapInBatches(
        // Collection names become file names: one that is not a plain file name stays out.
        coverage.collections.filter(({ name }) => isPlainFileName(name)),
        async ({ name }) => ({ name, layer: await manager.getCollection(name) }),
      );
    } catch (error) {
      this.failOnApiError(
        error,
        'A collection was removed from the production environment during the pull: run the command again.',
      );
    }

    writePull(flags.dir, projectId, collections, previousState);

    if (flags.json) {
      this.log(
        JSON.stringify(
          { directory: flags.dir, collections: collections.map(({ name }) => name) },
          null,
          2,
        ),
      );
      return;
    }

    this.logger.success(
      `${collections.length} collections pulled from ${this.chalk.bold(productionName)} into ${
        flags.dir
      }.`,
    );
  }
}
