import type { LocalChange, Problem } from '../../services/semantic-layer-check';
import type { PullState } from '../../services/semantic-layer-files';
import type SemanticLayerManager from '../../services/semantic-layer-manager';
import type {
  SemanticLayerElement,
  SemanticLayerWrite,
} from '../../services/semantic-layer-manager';
import type { Config } from '@oclif/core';

import { Flags } from '@oclif/core';

import AbstractSemanticLayerCommand from '../../abstract-semantic-layer-command';
import { describeChange, toJsonElement } from '../../services/semantic-layer-check';
import {
  DEFAULT_DIRECTORY,
  MAX_DESCRIPTION_LENGTH,
  recordPushed,
  writePullState,
} from '../../services/semantic-layer-files';
import { toVisibleLine, toVisibleText } from '../../utils/visible-text';

const MAX_BATCH_WRITES = 1000;

type BatchConflict = {
  element: SemanticLayerElement;
  author: { firstName: string; lastName: string } | null;
  updatedAt: string | null;
};

function toServerElement({ element }: LocalChange): SemanticLayerElement {
  if (element.type === 'collection') {
    return { type: 'collection', collectionName: element.collection, elementName: null };
  }

  if (element.type === 'workflow') {
    return { type: 'workflow', collectionName: null, elementName: element.name };
  }

  return { type: element.type, collectionName: element.collection, elementName: element.name };
}

function isSameElement(left: SemanticLayerElement, right: SemanticLayerElement): boolean {
  return (
    left.type === right.type &&
    left.collectionName === right.collectionName &&
    left.elementName === right.elementName
  );
}

type InvalidWrite = { element: SemanticLayerElement; reason: string };

const INVALID_WRITE_MESSAGES: Record<string, string> = {
  notFound: 'not found in the production environment, or your role cannot reach it.',
  emptyText: 'empty description.',
  tooLong: `over the limit of ${MAX_DESCRIPTION_LENGTH} characters.`,
  duplicate: 'written twice in the same push.',
};

function errorMetaOf(
  error: unknown,
): { conflicts?: BatchConflict[]; invalid?: InvalidWrite[] } | undefined {
  const { response } = error as {
    response?: {
      body?: {
        errors?: Array<{ meta?: { conflicts?: BatchConflict[]; invalid?: InvalidWrite[] } }>;
      };
    };
  };

  return response?.body?.errors?.[0]?.meta;
}

function invalidWriteProblems(
  error: unknown,
  batch: LocalChange[],
  writes: SemanticLayerWrite[],
): Problem[] {
  return (errorMetaOf(error)?.invalid ?? []).map(({ element, reason }) => {
    const change = batch[writes.findIndex(write => isSameElement(write.element, element))];
    const message = INVALID_WRITE_MESSAGES[reason] ?? reason;
    if (!change) return { file: element.elementName ?? element.collectionName, message };

    return { file: `${change.element.collection}.json`, element: change.element, message };
  });
}

function batchConflictsOf(error: unknown): BatchConflict[] | undefined {
  return errorMetaOf(error)?.conflicts;
}

function refusedChanges(
  error: unknown,
  batch: LocalChange[],
  writes: SemanticLayerWrite[],
): LocalChange[] {
  return (batchConflictsOf(error) ?? []).flatMap(conflict => {
    const index = writes.findIndex(write => isSameElement(write.element, conflict.element));
    if (index < 0) return [];

    const change = batch[index];

    return [
      {
        ...change,
        description: {
          ...change.description,
          author: conflict.author && { ...change.description.author, ...conflict.author },
          updatedAt: conflict.updatedAt,
        },
      },
    ];
  });
}

function isConflict({ text, pulledVersionId, description }: LocalChange): boolean {
  return description.versionId !== pulledVersionId && description.text !== text;
}

function recordEmptiedOnBothSides(
  directory: string,
  state: PullState,
  localChanges: LocalChange[],
  dryRun: boolean,
): void {
  if (dryRun) return;

  const emptiedOnBothSides = localChanges.filter(
    ({ text, description }) => !text.trim() && !description.text,
  );
  if (!emptiedOnBothSides.length) return;

  emptiedOnBothSides.forEach(({ element, description, text }) =>
    recordPushed(state, element, { ...description, text }),
  );
  writePullState(directory, state);
}

export default class SemanticLayerPushCommand extends AbstractSemanticLayerCommand {
  private readonly inquirer: { prompt(questions: unknown): Promise<{ confirm: boolean }> };

  static override description =
    'Write the descriptions changed in the files of semantic-layer:pull to the production environment.';

  static override flags = {
    projectId: Flags.integer({
      char: 'p',
      description: 'Forest project ID. Defaults to the project of the pull.',
    }),
    dir: Flags.string({
      description: 'Folder of the files.',
      default: DEFAULT_DIRECTORY,
    }),
    'dry-run': Flags.boolean({
      description: 'Show what would be pushed, and write nothing.',
    }),
    yes: Flags.boolean({
      char: 'y',
      description:
        'Push without asking. Descriptions changed in Forest since the pull are never overwritten: in a terminal they are skipped, without one nothing is pushed.',
    }),
    json: Flags.boolean({
      description: 'Print the result as JSON.',
    }),
  };

  private json = false;

  private changes: LocalChange[] = [];

  constructor(argv: string[], config: Config, plan?) {
    super(argv, config, plan);
    const { assertPresent, inquirer } = this.context;
    assertPresent({ inquirer });
    this.inquirer = inquirer;
  }

  protected async runAuthenticated(): Promise<void> {
    const { flags } = await this.parse(SemanticLayerPushCommand);
    const dryRun = Boolean(flags['dry-run']);
    const interactive = Boolean(process.stdin.isTTY);
    this.logger.reserveStdout = Boolean(flags.json);
    const { manager, productionName, state, report } = await this.checkPull(
      flags.dir,
      flags.projectId,
    );

    if (report.problems.length) this.exitOnProblems(flags.json, dryRun, report.problems);

    recordEmptiedOnBothSides(flags.dir, state, report.localChanges, dryRun);

    // An emptied description is either a problem above or one Forest never had: nothing to send.
    const changes = report.localChanges.filter(({ text }) => text.trim());
    if (!changes.length) {
      this.reportNoChange(flags.json, dryRun);
      return;
    }

    this.json = Boolean(flags.json);
    this.changes = changes;
    const conflicts = changes.filter(isConflict);
    if (!flags.json) this.logChanges(changes, conflicts);

    if (conflicts.length && (dryRun || !interactive)) {
      this.exitOnConflicts(flags.json, dryRun, changes, conflicts);
    }

    if (dryRun) {
      this.reportDryRun(flags.json, changes, conflicts);
      return;
    }

    if (!flags.yes && !(await this.confirmPush(changes.length, interactive))) {
      this.logger.info('Aborted: nothing was pushed.');
      return;
    }

    const overwrite =
      !flags.yes && conflicts.length > 0 && (await this.askToConfirm('Overwrite them?'));
    const skipped = overwrite ? [] : conflicts;
    const toPush = changes.filter(change => !skipped.includes(change));

    const batchIds = await this.pushInBatches(manager, flags.dir, state, toPush, overwrite);

    if (flags.json) {
      this.logResultAsJson({ dryRun, changes, conflicts, pushed: toPush, skipped, batchIds });
      return;
    }

    if (toPush.length) {
      this.logger.success(
        `${toPush.length} descriptions pushed to ${this.chalk.bold(productionName)}.`,
      );
    } else {
      this.logger.warn('Nothing was pushed.');
    }
    if (skipped.length) {
      this.logger.warn('Skipped, changed in Forest since your pull:');
      skipped.forEach(change => this.log(`  ${toVisibleLine(describeChange(change))}`));
    }
  }

  private async pushInBatches(
    manager: SemanticLayerManager,
    directory: string,
    state: PullState,
    changes: LocalChange[],
    overwrite: boolean,
  ): Promise<string[]> {
    const batchIds: string[] = [];

    for (let start = 0; start < changes.length; start += MAX_BATCH_WRITES) {
      const batch = changes.slice(start, start + MAX_BATCH_WRITES);
      const writes: SemanticLayerWrite[] = batch.map(change => ({
        element: toServerElement(change),
        baseVersionId: change.pulledVersionId,
        text: change.text,
        ...(overwrite && isConflict(change) ? { overwrite: true } : {}),
      }));

      let result: Awaited<ReturnType<SemanticLayerManager['writeDescriptions']>>;
      try {
        // eslint-disable-next-line no-await-in-loop
        result = await manager.writeDescriptions(writes);
      } catch (error) {
        if (this.json) {
          this.logResultAsJson({
            dryRun: false,
            changes,
            problems: invalidWriteProblems(error, batch, writes),
            conflicts: refusedChanges(error, batch, writes),
            pushed: changes.slice(0, start),
            batchIds,
          });
        }

        this.failOnBatchError(error, batch, writes, start);
      }

      result.descriptions.forEach((description, index) =>
        recordPushed(state, batch[index].element, description),
      );
      writePullState(directory, state);
      if (result.batchId) batchIds.push(result.batchId);
    }

    return batchIds;
  }

  private failOnBatchError(
    error: unknown,
    batch: LocalChange[],
    writes: SemanticLayerWrite[],
    pushedBefore: number,
  ): never {
    const { status } = error as { status?: number };
    const conflicts = batchConflictsOf(error);
    if (status !== 409 || !conflicts) {
      if (pushedBefore)
        this.logger.warn(`${pushedBefore} descriptions were pushed before this error.`);
      invalidWriteProblems(error, batch, writes).forEach(({ file, element, message }) =>
        this.logger.error(toVisibleLine(`${element?.label ?? file}: ${message}`)),
      );
      return this.failOnApiError(error, 'An element was removed from the production environment.');
    }

    this.logger.error(
      `${
        pushedBefore
          ? `Only the first ${pushedBefore} descriptions were pushed`
          : 'Nothing was pushed'
      }: changed in Forest during the push, run the command again.`,
    );
    refusedChanges(error, batch, writes).forEach(change =>
      this.logger.error(toVisibleLine(describeChange(change))),
    );

    return this.exit(1);
  }

  private logChanges(changes: LocalChange[], conflicts: LocalChange[]): void {
    this.log('');
    this.log(this.chalk.bold('Changes'));
    changes.forEach(({ element, description, text }) => {
      this.log(`  ${toVisibleLine(element.label)}`);
      if (description.text) this.log(this.chalk.red(`    - ${toVisibleText(description.text, 6)}`));
      this.log(this.chalk.green(`    + ${toVisibleText(text, 6)}`));
    });

    if (conflicts.length)
      this.logListSection('Changed in Forest since your pull', conflicts.map(describeChange));
  }

  private logResultAsJson({
    dryRun,
    problems = [],
    changes = [],
    conflicts = [],
    pushed = [],
    skipped = [],
    batchIds = [],
  }: {
    dryRun: boolean;
    problems?: Problem[];
    changes?: LocalChange[];
    conflicts?: LocalChange[];
    pushed?: LocalChange[];
    skipped?: LocalChange[];
    batchIds?: string[];
  }): void {
    this.log(
      JSON.stringify(
        {
          dryRun,
          problems: problems.map(({ file, element, message }) => ({
            file,
            element: element && toJsonElement(element),
            message,
          })),
          batchIds,
          changes: changes.map(({ element, description, text }) => ({
            ...toJsonElement(element),
            before: description.text,
            after: text,
          })),
          conflicts: conflicts.map(({ element, description }) => ({
            ...toJsonElement(element),
            author: description.author,
            updatedAt: description.updatedAt,
          })),
          pushed: pushed.map(({ element }) => toJsonElement(element)),
          skipped: skipped.map(({ element }) => toJsonElement(element)),
        },
        null,
        2,
      ),
    );
  }

  private exitOnProblems(json: boolean, dryRun: boolean, problems: Problem[]): never {
    if (json) this.logResultAsJson({ dryRun, problems });
    else this.logProblems(problems);
    this.logger.error('Nothing was pushed: fix the problems above first.');

    return this.exit(1);
  }

  private exitOnConflicts(
    json: boolean,
    dryRun: boolean,
    changes: LocalChange[],
    conflicts: LocalChange[],
  ): never {
    if (json) this.logResultAsJson({ dryRun, changes, conflicts });
    this.logger.error(
      `Nothing was pushed: ${conflicts.length} description changed in Forest since your pull.`,
    );

    return this.exit(1);
  }

  private reportNoChange(json: boolean, dryRun: boolean): void {
    if (json) this.logResultAsJson({ dryRun });
    else this.logger.info('No local change to push.');
  }

  private reportDryRun(json: boolean, changes: LocalChange[], conflicts: LocalChange[]): void {
    if (json) {
      this.logResultAsJson({ dryRun: true, changes, conflicts });
      return;
    }

    this.logger.info(
      `Dry run: ${changes.length} descriptions would be pushed, nothing was written.`,
    );
  }

  private async confirmPush(count: number, interactive: boolean): Promise<boolean> {
    // Under --json the question would land in the JSON on stdout.
    if (!interactive || this.json) {
      if (this.json) this.logResultAsJson({ dryRun: false, changes: this.changes });
      this.logger.error(
        `${
          this.json ? 'With --json' : 'Without a terminal'
        }, the CLI cannot ask to confirm: pass --yes.`,
      );
      this.exit(1);
    }

    return this.askToConfirm(`Push ${count} descriptions?`);
  }

  private async askToConfirm(message: string): Promise<boolean> {
    const { confirm } = await this.inquirer.prompt([
      { message, name: 'confirm', type: 'confirm', default: false },
    ]);

    return confirm;
  }
}
