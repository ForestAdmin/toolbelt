import type { Report } from '../../services/semantic-layer-check';
import type {
  CollectionCoverage,
  Coverage,
  LookAlike,
  PriorityReasons,
} from '../../services/semantic-layer-manager';

import { Flags } from '@oclif/core';

import AbstractSemanticLayerCommand from '../../abstract-semantic-layer-command';
import { describeChange, toJsonElement } from '../../services/semantic-layer-check';
import {
  DEFAULT_DIRECTORY,
  elementsLeftToDo,
  isCollectionLeftToDo,
} from '../../services/semantic-layer-files';

const STATUS_LABELS = { todo: 'To do', partial: 'Partly described' };

function toLeftToDo(coverage: CollectionCoverage, describedLocally: Set<string>) {
  const { counts } = coverage;
  const description = counts.collection.described === 0 && !describedLocally.has('collection');
  const elements = elementsLeftToDo(coverage, describedLocally);
  const left =
    Number(description) +
    elements.fields.length +
    elements.actions.length +
    elements.workflows.length;
  const total = Object.values(counts).reduce((sum, count) => sum + count.total, 0);

  return {
    collection: coverage.name,
    status: left === total ? ('todo' as const) : ('partial' as const),
    fields: {
      described:
        counts.fields.described + elementsLeftToDo(coverage).fields.length - elements.fields.length,
      total: counts.fields.total,
    },
    todo: { description, ...elements },
  };
}

type LeftToDo = ReturnType<typeof toLeftToDo>;

function hasSomethingLeft({ todo }: LeftToDo): boolean {
  return todo.description || todo.fields.length + todo.actions.length + todo.workflows.length > 0;
}

function describedLocallyIn(report: Report, collection: string): Set<string> {
  return new Set(
    report.localChanges
      .filter(change => change.element.collection === collection && change.text.trim())
      .map(({ element }) => element.key),
  );
}

function describeLeftToDo({ collection, status, fields, todo }: LeftToDo): string[] {
  return [
    `${collection}: ${STATUS_LABELS[status]}, ${fields.described} of ${fields.total} fields described`,
    ...(todo.description ? ['  description'] : []),
    ...todo.actions.map(name => `  action ${name}`),
    ...todo.workflows.map(({ id, name }) => `  workflow ${name} (${id})`),
  ];
}

type PriorityElement = {
  collection: string;
  type: 'collection' | 'action' | 'workflow';
  name: string;
  id?: string;
};

const isPriority = ({ usedEveryDay, lookAlikes }: PriorityReasons) =>
  usedEveryDay === true || Boolean(lookAlikes?.length);

type PriorityCandidate = { reasons: PriorityReasons; element: PriorityElement };

const byName = new Intl.Collator(undefined, { sensitivity: 'base', numeric: true });

const keyOf = ({ collection, type, name, id }: PriorityElement) =>
  type === 'workflow' ? `workflow/${id}` : `${type}/${type === 'action' ? collection : ''}/${name}`;

const lookAlikeKey = (type: PriorityElement['type'], lookAlike: LookAlike) =>
  type === 'workflow'
    ? `workflow/${lookAlike.workflowId}`
    : `${type}/${type === 'action' ? lookAlike.collectionName : ''}/${lookAlike.name}`;

const looksLike = (candidate: PriorityCandidate, other: PriorityCandidate) =>
  (candidate.reasons.lookAlikes ?? []).some(
    lookAlike => lookAlikeKey(candidate.element.type, lookAlike) === keyOf(other.element),
  );

function withLookAlikesNext(candidates: PriorityCandidate[]): PriorityCandidate[] {
  const placed = new Set<PriorityCandidate>();

  candidates.forEach(candidate => {
    const group = [candidate];

    for (let index = 0; index < group.length; index += 1) {
      const current = group[index];

      if (!placed.has(current)) {
        placed.add(current);
        group.push(
          ...candidates.filter(
            other => !placed.has(other) && (looksLike(current, other) || looksLike(other, current)),
          ),
        );
      }
    }
  });

  return [...placed];
}

function priorityElements(coverage: Coverage, report: Report): PriorityElement[] | null {
  if (!coverage.canWriteDescriptions || !coverage.usageReady) return null;

  const ranked = coverage.collections
    .flatMap(collectionCoverage => {
      const { name: collection } = collectionCoverage;
      const describedLocally = describedLocallyIn(report, collection);
      const left = elementsLeftToDo(collectionCoverage, describedLocally);
      const isCollectionToDo =
        collectionCoverage.status === 'todo' && !describedLocally.has('collection');
      const candidates: PriorityCandidate[] = [
        ...(isCollectionToDo
          ? [
              {
                reasons: collectionCoverage,
                element: { collection, type: 'collection' as const, name: collection },
              },
            ]
          : []),
        ...collectionCoverage.actions
          .filter(({ name }) => left.actions.includes(name))
          .map(action => ({
            reasons: action,
            element: { collection, type: 'action' as const, name: action.name },
          })),
        ...collectionCoverage.workflows
          .filter(({ id }) => left.workflows.some(workflow => workflow.id === id))
          .map(workflow => ({
            reasons: workflow,
            element: {
              collection,
              type: 'workflow' as const,
              name: workflow.name,
              id: workflow.id,
            },
          })),
      ];

      return candidates.filter(({ reasons }) => isPriority(reasons));
    })
    .sort(
      (a, b) =>
        (b.reasons.usage ?? 0) - (a.reasons.usage ?? 0) ||
        byName.compare(a.element.name, b.element.name),
    );

  return withLookAlikesNext(ranked).map(({ element }) => element);
}

function describePriority(priority: PriorityElement[] | null, coverage: Coverage): string[] {
  if (!priority) {
    return [
      coverage.canWriteDescriptions
        ? 'Priority unavailable: usage is not ready yet'
        : 'Priority unavailable: you cannot write descriptions',
    ];
  }

  if (!priority.length) return [];

  return [
    'Priority',
    ...priority.map(({ collection, type, name, id }) =>
      type === 'collection'
        ? `  collection ${name}`
        : `  ${type} ${collection}.${name}${id ? ` (${id})` : ''}`,
    ),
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
    let fullCoverage: Coverage;
    try {
      fullCoverage = await manager.getCoverage();
    } catch (error) {
      this.failOnApiError(error, 'The production environment was removed: run the command again.');
    }

    const priority = priorityElements(fullCoverage, report);
    const leftToDo = fullCoverage.collections
      .filter(isCollectionLeftToDo)
      .map(collectionCoverage =>
        toLeftToDo(collectionCoverage, describedLocallyIn(report, collectionCoverage.name)),
      )
      .filter(hasSomethingLeft);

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
            priority,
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
      this.logListSection(
        'Left to do',
        leftToDo.length
          ? [...describePriority(priority, fullCoverage), ...leftToDo.flatMap(describeLeftToDo)]
          : [],
      );
    }

    if (report.problems.length) this.exit(1);
  }
}
