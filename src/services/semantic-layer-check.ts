import type { CollectionFile, Element, PullState } from './semantic-layer-files';
import type { SemanticLayerCollection, SemanticLayerDescription } from './semantic-layer-manager';

import {
  MAX_DESCRIPTION_LENGTH,
  baselineOf,
  closestName,
  fileElements,
  findLocalChanges,
  serverElements,
} from './semantic-layer-files';

export type Problem = { file: string; element?: Element; message: string };

export type Change = { element: Element; description: SemanticLayerDescription };

export type LocalChange = Change & { text: string; pulledVersionId: number | null };

export type Report = {
  problems: Problem[];
  changedInForest: Change[];
  localChanges: LocalChange[];
};

export const emptyReport = (): Report => ({ problems: [], changedInForest: [], localChanges: [] });

export function mergeReports(reports: Report[]): Report {
  return {
    problems: reports.flatMap(({ problems }) => problems),
    changedInForest: reports.flatMap(({ changedInForest }) => changedInForest),
    localChanges: reports.flatMap(({ localChanges }) => localChanges),
  };
}

export function toJsonElement({ collection, type, name }: Element) {
  return { collection, type, name };
}

export function describeChange({ element, description }: Change): string {
  const author = description.author
    ? `${description.author.firstName} ${description.author.lastName}`
    : 'unknown author';
  const date = description.updatedAt
    ? `${description.updatedAt.slice(0, 16).replace('T', ' ')} UTC`
    : 'unknown date';

  return `${element.label}, by ${author} on ${date}`;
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

export function compareWithForest(
  fileName: string,
  file: CollectionFile,
  layer: SemanticLayerCollection,
  pulled: PullState['collections'][string],
  omitted: PullState['collections'][string],
): Report {
  const report = emptyReport();
  const current = serverElements(file.collection, layer);
  const currentByKey = new Map(current.map(entry => [entry.element.key, entry]));

  fileElements(file).forEach(({ element }) => {
    if (!currentByKey.has(element.key)) {
      report.problems.push(
        unknownElementProblem(
          fileName,
          element,
          current.map(entry => entry.element),
        ),
      );
    }
  });

  const texts = new Map(fileElements(file).map(({ element, text }) => [element.key, text]));
  findLocalChanges(file, pulled, omitted)
    .filter(({ key }) => currentByKey.has(key))
    .forEach(element => {
      const text = texts.get(element.key) ?? '';
      const { description } = currentByKey.get(element.key);
      if (!text.trim() && description.text) {
        report.problems.push({
          file: fileName,
          element,
          message: `${
            texts.has(element.key) ? 'emptied' : 'removed from the file'
          } while Forest has a description. The CLI does not remove descriptions.`,
        });
      }

      if (text.length > MAX_DESCRIPTION_LENGTH) {
        report.problems.push({
          file: fileName,
          element,
          message: `${text.length} characters, over the limit of ${MAX_DESCRIPTION_LENGTH}.`,
        });
      }

      report.localChanges.push({
        element,
        description,
        text,
        pulledVersionId: baselineOf(pulled, omitted, element.key)?.versionId ?? null,
      });
    });

  report.changedInForest = current.filter(
    ({ element, description }) =>
      description.versionId !== (baselineOf(pulled, omitted, element.key)?.versionId ?? null),
  );

  return report;
}
