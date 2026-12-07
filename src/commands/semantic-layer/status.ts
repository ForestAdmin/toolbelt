import type { CollectionCoverage } from '../../services/semantic-layer-manager';

import { Flags } from '@oclif/core';

import AbstractSemanticLayerCommand from '../../abstract-semantic-layer-command';
import { describeChange, toJsonElement } from '../../services/semantic-layer-check';
import {
  DEFAULT_DIRECTORY,
  elementsLeftToDo,
  isCollectionLeftToDo,
} from '../../services/semantic-layer-files';

const STATUS_LABELS = { todo: 'To do', partial: 'Partly described' };

function toLeftToDo(coverage: CollectionCoverage) {
  return {
    collection: coverage.name,
    status: coverage.status,
    fields: coverage.counts.fields,
    todo: {
      description: coverage.counts.collection.described === 0,
      ...elementsLeftToDo(coverage),
    },
  };
}

type LeftToDo = ReturnType<typeof toLeftToDo>;

function describeLeftToDo({ collection, status, fields, todo }: LeftToDo): string[] {
  return [
    `${collection}: ${STATUS_LABELS[status]}, ${fields.described} of ${fields.total} fields described`,
    ...(todo.description ? ['  description'] : []),
    ...todo.actions.map(name => `  action ${name}`),
    ...todo.workflows.map(({ id, name }) => `  workflow ${name} (${id})`),
  ];
}

export default class SemanticLayerStatusCommand extends AbstractSemanticLayerCommand {
  static override description =
    'Compare the files written by semantic-layer:pull with the pull and with the production environment now.';

  static override flags = {
    projectId: Flags.integer({
      char: 'p',
      description: 'Forest project ID. Defaults to the project of the pull.',
    }),
    dir: Flags.string({
      description: 'Folder of the files.',
      default: DEFAULT_DIRECTORY,
    }),
    json: Flags.boolean({
      description: 'Print the result as JSON.',
    }),
  };

  protected async runAuthenticated(): Promise<void> {
    const { flags } = await this.parse(SemanticLayerStatusCommand);
    const { manager, report } = await this.checkPull(flags.dir, flags.projectId);
    let coverage: CollectionCoverage[];
    try {
      ({ collections: coverage } = await manager.getCoverage());
    } catch (error) {
      this.failOnApiError(error, 'The production environment was removed: run the command again.');
    }

    const leftToDo = coverage.filter(isCollectionLeftToDo).map(toLeftToDo);

    if (flags.json) {
      this.log(
        JSON.stringify(
          {
            problems: report.problems.map(({ file, element, message }) => ({
              file,
              element: element && toJsonElement(element),
              message,
            })),
            changedInForest: report.changedInForest.map(({ element, description }) => ({
              ...toJsonElement(element),
              author: description.author,
              updatedAt: description.updatedAt,
            })),
            localChanges: report.localChanges.map(({ element }) => toJsonElement(element)),
            leftToDo,
          },
          null,
          2,
        ),
      );
    } else {
      this.logProblems(report.problems);
      this.logListSection(
        'Changed in Forest since your pull',
        report.changedInForest.map(describeChange),
      );
      this.logListSection(
        'Local changes',
        report.localChanges.map(({ element }) => element.label),
      );
      this.logListSection('Left to do', leftToDo.flatMap(describeLeftToDo));
    }

    if (report.problems.length) this.exit(1);
  }
}
