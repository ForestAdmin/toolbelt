import type { PullState, PulledCollection } from '../../services/semantic-layer-files';
import type SemanticLayerManager from '../../services/semantic-layer-manager';
import type { CollectionCoverage } from '../../services/semantic-layer-manager';
import type { Config } from '@oclif/core';

import { Flags } from '@oclif/core';
import path from 'path';

import AbstractSemanticLayerCommand from '../../abstract-semantic-layer-command';
import {
  DEFAULT_DIRECTORY,
  PULL_STATE_FILE,
  closestName,
  findLinkedFiles,
  hasLocalChanges,
  holdsCollectionKey,
  isCollectionLeftToDo,
  isLeftToDo,
  isPlainFileName,
  namesReplacedByPull,
  readCollectionFiles,
  readPullState,
  writePull,
} from '../../services/semantic-layer-files';
import mapInBatches from '../../utils/map-in-batches';

function namesKeptFrom(
  previousState: PullState | null,
  projectId: number,
  pulledNames: string[],
  requestedNames?: string[],
): string[] {
  if (!requestedNames || previousState?.projectId !== projectId) return [];

  return Object.keys(previousState.collections).filter(name => !pulledNames.includes(name));
}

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
    todo: Flags.boolean({
      description:
        'Write only the elements with no description, and the description of each collection.',
    }),
    collection: Flags.string({
      description: 'Write only this collection. Repeatable.',
      multiple: true,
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
    const isPartialPull = Boolean(flags.collection) || flags.todo;
    const previousState = this.readPreviousState(flags.dir, isPartialPull);
    if (isPartialPull) this.exitIfAnotherProject(flags.dir, previousState, flags.projectId);

    const requestedProjectId = flags.projectId ?? previousState?.projectId;

    if (!interactive && requestedProjectId === undefined) {
      this.logger.error('Without a terminal, the CLI cannot ask for the project: pass -p.');
      this.exit(1);
    }

    const { manager, productionName, projectId } = await this.connectToProduction(
      requestedProjectId,
    );
    const { collections, skippedNames, describedNames } = await this.readCollections(
      manager,
      flags,
    );

    const pulledNames = collections.map(({ name }) => name);
    this.exitIfPullStateMissing(flags.dir, previousState, pulledNames, isPartialPull);
    const keptNames = namesKeptFrom(previousState, projectId, pulledNames, flags.collection);
    const linkedFiles = findLinkedFiles(flags.dir, pulledNames);
    if (linkedFiles.length) {
      this.logger.error(
        `The pull writes regular files only. Replace these symbolic links: ${linkedFiles.join(
          ', ',
        )}.`,
      );
      this.exit(1);
    }

    const replacedNames = namesReplacedByPull(previousState, pulledNames, keptNames);
    if (!flags.yes && hasLocalChanges(flags.dir, previousState, replacedNames)) {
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

    writePull(flags.dir, projectId, collections, previousState, keptNames);

    if (flags.json) {
      this.log(
        JSON.stringify(
          {
            directory: flags.dir,
            collections: pulledNames,
            skipped: skippedNames,
            described: describedNames,
          },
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
    if (skippedNames.length) {
      this.logger.warn(
        `Not pulled, as their names cannot be file names: ${skippedNames.join(', ')}.`,
      );
    }
    if (describedNames.length) {
      this.logger.info(`Not pulled, as fully described: ${describedNames.join(', ')}.`);
    }
  }

  private readPreviousState(directory: string, isPartialPull: boolean): PullState | null {
    let previousState: PullState | null;
    try {
      previousState = readPullState(directory);
    } catch (error) {
      if (isPartialPull) {
        this.logger.error(
          `${
            (error as Error).message
          } Pull every collection, without --collection or --todo, to write it again.`,
        );
        this.exit(1);
      }

      // Without a baseline every existing file counts as a local change, so nothing is lost.
      this.logger.warn(
        `${
          (error as Error).message
        } It is ignored: the files of collections removed since your last pull stay in the folder.`,
        { std: 'err' },
      );

      return null;
    }

    return previousState;
  }

  private exitIfAnotherProject(
    directory: string,
    previousState: PullState | null,
    projectId: number | undefined,
  ): void {
    if (previousState && projectId !== undefined && projectId !== previousState.projectId) {
      this.logger.error(
        `${directory} holds a pull of project #${previousState.projectId}: pull project #${projectId} into another folder.`,
      );
      this.exit(1);
    }
  }

  private exitIfPullStateMissing(
    directory: string,
    previousState: PullState | null,
    pulledNames: string[],
    isPartialPull: boolean,
  ): void {
    // Without a pull state, a partial pull records only the collections it writes, so every
    // text in the files of the others would then read as a local change.
    if (
      !previousState &&
      isPartialPull &&
      readCollectionFiles(directory).some(
        ({ collection, raw }) => !pulledNames.includes(collection) && holdsCollectionKey(raw),
      )
    ) {
      this.logger.error(
        `${path.join(
          directory,
          PULL_STATE_FILE,
        )} is missing. Pull every collection, without --collection or --todo, to write it again.`,
      );
      this.exit(1);
    }
  }

  private async readCollections(
    manager: SemanticLayerManager,
    { todo, collection: requestedNames }: { todo: boolean; collection?: string[] },
  ): Promise<{
    collections: PulledCollection[];
    skippedNames: string[];
    describedNames: string[];
  }> {
    const removedDuringPullMessage =
      'A collection was removed from the production environment during the pull: run the command again.';
    let coverage: CollectionCoverage[];
    try {
      ({ collections: coverage } = await manager.getCoverage());
    } catch (error) {
      this.failOnApiError(error, removedDuringPullMessage);
    }

    const inScope = requestedNames
      ? this.findRequestedCollections(coverage, requestedNames)
      : coverage;
    const isPulled = (collectionCoverage: CollectionCoverage) =>
      !todo || isCollectionLeftToDo(collectionCoverage);
    try {
      return {
        // Collection names become file names: one that is not a plain file name stays out.
        skippedNames: inScope.map(({ name }) => name).filter(name => !isPlainFileName(name)),
        describedNames: requestedNames
          ? inScope
              .filter(collectionCoverage => !isPulled(collectionCoverage))
              .map(({ name }) => name)
          : [],
        collections: await mapInBatches(
          inScope.filter(
            collectionCoverage =>
              isPlainFileName(collectionCoverage.name) && isPulled(collectionCoverage),
          ),
          async collectionCoverage => ({
            name: collectionCoverage.name,
            layer: await manager.getCollection(collectionCoverage.name),
            isWritten: todo ? isLeftToDo(collectionCoverage) : undefined,
          }),
        ),
      };
    } catch (error) {
      return this.failOnApiError(error, removedDuringPullMessage);
    }
  }

  private findRequestedCollections(
    coverage: CollectionCoverage[],
    requestedNames: string[],
  ): CollectionCoverage[] {
    const coverageNames = coverage.map(({ name }) => name);
    requestedNames.forEach(name => {
      if (!coverageNames.includes(name)) {
        const suggestion = closestName(name, coverageNames);
        this.logger.error(
          `Unknown collection "${name}", or your role cannot reach it.${
            suggestion ? ` Did you mean "${suggestion}"?` : ''
          }`,
        );
        this.exit(1);
      }

      if (!isPlainFileName(name)) {
        this.logger.error(
          `Collection "${name}" cannot be pulled, as its name cannot be a file name.`,
        );
        this.exit(1);
      }
    });

    return coverage.filter(({ name }) => requestedNames.includes(name));
  }
}
