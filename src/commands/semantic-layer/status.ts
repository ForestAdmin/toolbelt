import type { CollectionFile, Element, PullState } from '../../services/semantic-layer-files';
import type SemanticLayerManager from '../../services/semantic-layer-manager';
import type {
  SemanticLayerCollection,
  SemanticLayerDescription,
} from '../../services/semantic-layer-manager';

import { Flags } from '@oclif/core';

import AbstractSemanticLayerCommand from '../../abstract-semantic-layer-command';
import {
  DEFAULT_DIRECTORY,
  MAX_DESCRIPTION_LENGTH,
  closestName,
  fileElements,
  findLocalChanges,
  parseCollectionFile,
  readCollectionFiles,
  readPullState,
  serverElements,
} from '../../services/semantic-layer-files';
import mapInBatches from '../../utils/map-in-batches';

type Problem = { file: string; element?: Element; message: string };

type Change = { element: Element; description: SemanticLayerDescription };

type Report = { problems: Problem[]; changedInForest: Change[]; localChanges: Element[] };

function toJsonElement({ collection, type, name }: Element) {
  return { collection, type, name };
}

function authorOf({ author }: SemanticLayerDescription): string {
  return author ? `${author.firstName} ${author.lastName}` : 'unknown author';
}

function dateOf({ updatedAt }: SemanticLayerDescription): string {
  return updatedAt ? `${updatedAt.slice(0, 16).replace('T', ' ')} UTC` : 'unknown date';
}

function unknownElementProblem(file: string, element: Element, elements: Element[]): Problem {
  const suggestion = closestName(
    element.name,
    elements.filter(({ type }) => type === element.type).map(({ name }) => name),
  );

  return {
    file,
    element,
    message: `unknown ${element.type}.${suggestion ? ` Did you mean "${suggestion}"?` : ''}`,
  };
}

function holdsCollectionKey(raw: string): boolean {
  try {
    return JSON.parse(raw)?.collection !== undefined;
  } catch {
    return true;
  }
}

function compareWithForest(
  fileName: string,
  file: CollectionFile,
  layer: SemanticLayerCollection,
  pulled: PullState['collections'][string],
): Report {
  const report: Report = { problems: [], changedInForest: [], localChanges: [] };
  const current = serverElements(file.collection, layer);
  const currentByKey = new Map(current.map(entry => [entry.element.key, entry]));

  fileElements(file).forEach(({ element, text }) => {
    const server = currentByKey.get(element.key);
    if (!server) {
      report.problems.push(
        unknownElementProblem(
          fileName,
          element,
          current.map(entry => entry.element),
        ),
      );

      return;
    }

    if (text.length > MAX_DESCRIPTION_LENGTH) {
      report.problems.push({
        file: fileName,
        element,
        message: `${text.length} characters, over the limit of ${MAX_DESCRIPTION_LENGTH}.`,
      });
    }
  });

  const texts = new Map(fileElements(file).map(({ element, text }) => [element.key, text]));
  findLocalChanges(file, pulled)
    .filter(({ key }) => currentByKey.has(key))
    .forEach(element => {
      if (
        !(texts.get(element.key) ?? '').trim() &&
        currentByKey.get(element.key).description.text
      ) {
        report.problems.push({
          file: fileName,
          element,
          message: 'emptied while Forest has a description. The CLI does not remove descriptions.',
        });
      }

      report.localChanges.push(element);
    });

  report.changedInForest = current.filter(
    ({ element, description }) =>
      description.versionId !== (pulled[element.key]?.versionId ?? null),
  );

  return report;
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

    let state: ReturnType<typeof readPullState>;
    try {
      state = readPullState(flags.dir);
    } catch (error) {
      this.logger.error(`${(error as Error).message} Run semantic-layer:pull to write it again.`);
      this.exit(1);
    }

    if (!state) {
      this.logger.error(`No pull found in ${flags.dir}: run semantic-layer:pull first.`);
      this.exit(1);
    }

    const { manager } = await this.connectToProduction(flags.projectId ?? state.projectId);
    const reports = await mapInBatches(readCollectionFiles(flags.dir), ({ collection, raw }) =>
      this.checkFile(manager, state, collection, raw),
    );
    const report: Report = {
      problems: reports.flatMap(({ problems }) => problems),
      changedInForest: reports.flatMap(({ changedInForest }) => changedInForest),
      localChanges: reports.flatMap(({ localChanges }) => localChanges),
    };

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
            localChanges: report.localChanges.map(toJsonElement),
          },
          null,
          2,
        ),
      );
    } else {
      this.logSection(
        'Problems',
        report.problems.map(
          ({ file, element, message }) => `${element?.label ?? file}: ${message}`,
        ),
      );
      this.logSection(
        'Changed in Forest since your pull',
        report.changedInForest.map(
          ({ element, description }) =>
            `${element.label}, by ${authorOf(description)} on ${dateOf(description)}`,
        ),
      );
      this.logSection(
        'Local changes',
        report.localChanges.map(({ label }) => label),
      );
    }

    if (report.problems.length) this.exit(1);
  }

  private async checkFile(
    manager: SemanticLayerManager,
    state: PullState,
    collection: string,
    raw: string,
  ): Promise<Report> {
    const fileName = `${collection}.json`;
    const report: Report = { problems: [], changedInForest: [], localChanges: [] };
    if (!Object.keys(state.collections).includes(collection) && !holdsCollectionKey(raw)) {
      return report;
    }

    const { file, problems } = parseCollectionFile(collection, raw);
    if (!file) {
      report.problems = problems.map(message => ({ file: fileName, message }));

      return report;
    }

    let layer: SemanticLayerCollection;
    try {
      layer = await manager.getCollection(collection);
    } catch (error) {
      if ((error as { status?: number }).status !== 404) this.failOnApiError(error, '');

      const suggestion = closestName(
        collection,
        Object.keys(state.collections).filter(name => name !== collection),
      );
      report.problems.push({
        file: fileName,
        message: `unknown collection, or your role cannot reach it.${
          suggestion ? ` Did you mean "${suggestion}"?` : ''
        }`,
      });

      return report;
    }

    return compareWithForest(fileName, file, layer, state.collections[collection] ?? {});
  }

  private logSection(title: string, lines: string[]): void {
    this.log('');
    this.log(this.chalk.bold(title));
    (lines.length ? lines : ['None.']).forEach(line => this.log(`  ${line}`));
  }
}
