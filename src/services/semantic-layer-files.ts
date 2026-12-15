import type {
  CollectionCoverage,
  SemanticLayerCollection,
  SemanticLayerDescription,
} from './semantic-layer-manager';

import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  unlinkSync,
  writeFileSync,
} from 'fs';
import path from 'path';

import editDistance from '../utils/edit-distance';

export const DEFAULT_DIRECTORY = 'forest-semantic-layer';

export const MAX_DESCRIPTION_LENGTH = 2000;

export const PULL_STATE_FILE = '.pull-state.json';

const FILE_KEYS = ['collection', 'description', 'fields', 'actions', 'workflows'];

const WORKFLOW_KEYS = ['name', 'description'];

export type CollectionFile = {
  collection: string;
  description: string;
  fields: Record<string, string>;
  actions: Record<string, string>;
  workflows: Record<string, { name: string; description: string }>;
};

type PulledDescription = { versionId: number | null; text: string };

type PulledDescriptions = Record<string, PulledDescription>;

export type PullState = {
  projectId: number;
  collections: Record<string, PulledDescriptions>;
  // Kept apart from `collections`, which older CLIs read as the file's content.
  omitted?: Record<string, PulledDescriptions>;
};

export type PulledCollection = {
  name: string;
  layer: SemanticLayerCollection;
  isWritten?: (key: string) => boolean;
};

export type ElementType = 'collection' | 'field' | 'action' | 'workflow';

export type Element = {
  collection: string;
  type: ElementType;
  name: string;
  key: string;
  label: string;
};

export function closestName(name: string, candidates: string[]): string | undefined {
  const [best] = candidates
    .map(candidate => ({ candidate, distance: editDistance(name, candidate) }))
    .sort((left, right) => left.distance - right.distance);

  return best && best.distance <= 2 ? best.candidate : undefined;
}

function toElement(
  collection: string,
  type: ElementType,
  name: string,
  workflowName?: string,
): Element {
  if (type === 'collection') return { collection, type, name, key: type, label: collection };

  return {
    collection,
    type,
    name,
    key: `${type}/${name}`,
    label:
      type === 'workflow' && workflowName
        ? `${collection} › workflow ${workflowName} (${name})`
        : `${collection} › ${type} ${name}`,
  };
}

export function serverElements(
  collection: string,
  layer: SemanticLayerCollection,
): Array<{ element: Element; description: SemanticLayerDescription }> {
  return [
    { element: toElement(collection, 'collection', collection), description: layer.collection },
    ...Object.entries(layer.fields).map(([name, description]) => ({
      element: toElement(collection, 'field', name),
      description,
    })),
    ...Object.entries(layer.actions).map(([name, description]) => ({
      element: toElement(collection, 'action', name),
      description,
    })),
    ...layer.workflows.map(workflow => ({
      element: toElement(collection, 'workflow', workflow.id, workflow.name),
      description: workflow.description,
    })),
  ];
}

export function fileElements(file: CollectionFile): Array<{ element: Element; text: string }> {
  const { collection } = file;

  return [
    { element: toElement(collection, 'collection', collection), text: file.description },
    ...Object.entries(file.fields).map(([name, text]) => ({
      element: toElement(collection, 'field', name),
      text,
    })),
    ...Object.entries(file.actions).map(([name, text]) => ({
      element: toElement(collection, 'action', name),
      text,
    })),
    ...Object.entries(file.workflows).map(([id, workflow]) => ({
      element: toElement(collection, 'workflow', id, workflow.name),
      text: workflow.description,
    })),
  ];
}

export function isCollectionLeftToDo({ status }: CollectionCoverage): boolean {
  return status !== 'described';
}

export function elementsLeftToDo(
  coverage: CollectionCoverage,
  describedLocally: Set<string> = new Set(),
) {
  const isToDo = (type: ElementType, name: string, status: string) =>
    status === 'todo' && !describedLocally.has(toElement(coverage.name, type, name).key);

  return {
    fields: coverage.fields
      .filter(({ name, status }) => isToDo('field', name, status))
      .map(({ name }) => name),
    actions: coverage.actions
      .filter(({ name, status }) => isToDo('action', name, status))
      .map(({ name }) => name),
    workflows: coverage.workflows
      .filter(({ id, status }) => isToDo('workflow', id, status))
      .map(({ id, name }) => ({ id, name })),
  };
}

export function isLeftToDo(coverage: CollectionCoverage): (key: string) => boolean {
  const { fields, actions, workflows } = elementsLeftToDo(coverage);
  const keys = new Set([
    ...fields.map(name => toElement(coverage.name, 'field', name).key),
    ...actions.map(name => toElement(coverage.name, 'action', name).key),
    ...workflows.map(({ id }) => toElement(coverage.name, 'workflow', id).key),
  ]);

  return key => keys.has(key);
}

function keepWritten(
  collection: string,
  layer: SemanticLayerCollection,
  isWritten: (key: string) => boolean,
): SemanticLayerCollection {
  const keep = (type: ElementType, descriptions: Record<string, SemanticLayerDescription>) =>
    Object.fromEntries(
      Object.entries(descriptions).filter(([name]) =>
        isWritten(toElement(collection, type, name).key),
      ),
    );

  return {
    collection: layer.collection,
    fields: keep('field', layer.fields),
    actions: keep('action', layer.actions),
    workflows: layer.workflows.filter(({ id }) =>
      isWritten(toElement(collection, 'workflow', id).key),
    ),
  };
}

function toCollectionFile(collection: string, layer: SemanticLayerCollection): CollectionFile {
  const textsOf = (descriptions: Record<string, SemanticLayerDescription>) =>
    Object.fromEntries(
      Object.entries(descriptions).map(([name, description]) => [name, description.text ?? '']),
    );

  return {
    collection,
    description: layer.collection.text ?? '',
    fields: textsOf(layer.fields),
    actions: textsOf(layer.actions),
    workflows: Object.fromEntries(
      layer.workflows.map(workflow => [
        workflow.id,
        { name: workflow.name, description: workflow.description.text ?? '' },
      ]),
    ),
  };
}

function unknownKeyProblem(key: string, knownKeys: string[], where: string): string {
  const suggestion = closestName(key, knownKeys);

  return `Unknown key "${key}"${where}.${suggestion ? ` Did you mean "${suggestion}"?` : ''}`;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function textsProblems(value: unknown, key: string): string[] {
  if (!isObject(value)) return [`"${key}" must be an object.`];

  return Object.entries(value)
    .filter(([, text]) => typeof text !== 'string')
    .map(([name]) => `"${key}.${name}" must be a string.`);
}

function workflowsProblems(value: unknown): string[] {
  if (!isObject(value)) return ['"workflows" must be an object.'];

  return Object.entries(value).flatMap(([id, workflow]) => {
    if (!isObject(workflow)) return [`"workflows.${id}" must be an object.`];

    return [
      ...Object.keys(workflow)
        .filter(key => !WORKFLOW_KEYS.includes(key))
        .map(key => unknownKeyProblem(key, WORKFLOW_KEYS, ` in "workflows.${id}"`)),
      ...WORKFLOW_KEYS.filter(key => typeof workflow[key] !== 'string').map(
        key => `"workflows.${id}.${key}" must be a string.`,
      ),
    ];
  });
}

export function parseCollectionFile(
  collection: string,
  raw: string,
): { file: CollectionFile; problems: [] } | { file: null; problems: string[] } {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch (error) {
    return { file: null, problems: [`Invalid JSON: ${(error as Error).message}`] };
  }

  if (!isObject(value)) return { file: null, problems: ['The file must hold a JSON object.'] };

  const problems = [
    ...Object.keys(value)
      .filter(key => !FILE_KEYS.includes(key))
      .map(key => unknownKeyProblem(key, FILE_KEYS, '')),
    ...(value.collection === collection
      ? []
      : [`"collection" must be "${collection}", the name of the file.`]),
    ...(typeof value.description === 'string' ? [] : ['"description" must be a string.']),
    ...textsProblems(value.fields, 'fields'),
    ...textsProblems(value.actions, 'actions'),
    ...workflowsProblems(value.workflows),
  ];

  return problems.length
    ? { file: null, problems }
    : { file: value as CollectionFile, problems: [] };
}

export function holdsCollectionKey(raw: string): boolean {
  try {
    return JSON.parse(raw)?.collection !== undefined;
  } catch {
    return true;
  }
}

export function readCollectionFiles(directory: string): Array<{ collection: string; raw: string }> {
  if (!existsSync(directory)) return [];

  return readdirSync(directory)
    .filter(name => name.endsWith('.json') && !name.startsWith('.'))
    .sort()
    .map(name => ({
      collection: name.slice(0, -'.json'.length),
      raw: readFileSync(path.join(directory, name), 'utf8'),
    }));
}

export function readPullState(directory: string): PullState | null {
  const statePath = path.join(directory, PULL_STATE_FILE);
  if (!existsSync(statePath)) return null;

  let state: PullState;
  try {
    state = JSON.parse(readFileSync(statePath, 'utf8'));
  } catch {
    throw new Error(`${statePath} is not valid JSON.`);
  }

  if (
    !isObject(state) ||
    !Number.isInteger(state.projectId) ||
    !isObject(state.collections) ||
    (state.omitted !== undefined && !isObject(state.omitted))
  ) {
    throw new Error(`${statePath} is not a pull state.`);
  }

  // Collection names come from the server: `constructor` must not resolve on the prototype.
  return {
    ...state,
    collections: Object.assign(Object.create(null), state.collections),
    ...(state.omitted && { omitted: Object.assign(Object.create(null), state.omitted) }),
  };
}

export function findLinkedFiles(directory: string, pulledNames: string[]): string[] {
  return [PULL_STATE_FILE, ...pulledNames.map(name => `${name}.json`)]
    .map(name => path.join(directory, name))
    .filter(filePath => lstatSync(filePath, { throwIfNoEntry: false })?.isSymbolicLink());
}

export function isPlainFileName(name: string): boolean {
  return path.basename(name) === name && !name.startsWith('.');
}

function elementOfKey(collection: string, key: string): Element {
  if (key === 'collection') return toElement(collection, 'collection', collection);

  const separator = key.indexOf('/');

  return toElement(collection, key.slice(0, separator) as ElementType, key.slice(separator + 1));
}

export function baselineOf(
  pulled: PulledDescriptions,
  omitted: PulledDescriptions,
  key: string,
): PulledDescription | undefined {
  return pulled[key] ?? omitted[key];
}

export function findLocalChanges(
  file: CollectionFile,
  pulled: PulledDescriptions,
  omitted: PulledDescriptions = {},
): Element[] {
  const local = new Map(fileElements(file).map(entry => [entry.element.key, entry]));

  return [...new Set([...local.keys(), ...Object.keys(pulled)])]
    .filter(key => (local.get(key)?.text ?? '') !== (baselineOf(pulled, omitted, key)?.text ?? ''))
    .map(key => local.get(key)?.element ?? elementOfKey(file.collection, key));
}

export function namesReplacedByPull(
  previousState: PullState | null,
  pulledNames: string[],
  keptNames: string[],
): string[] {
  return [...new Set([...pulledNames, ...Object.keys(previousState?.collections ?? {})])].filter(
    name => !keptNames.includes(name),
  );
}

export function hasLocalChanges(
  directory: string,
  previousState: PullState | null,
  replacedNames: string[],
): boolean {
  // A case-insensitive filesystem writes "Orders.json" over "orders.json", and HFS+ lists names in NFD.
  const comparable = (name: string) => name.toLowerCase().normalize('NFC');
  const comparableReplacedNames = new Set(replacedNames.map(comparable));

  return readCollectionFiles(directory).some(({ collection, raw }) => {
    if (!comparableReplacedNames.has(comparable(collection))) return false;

    const pulled = previousState?.collections[collection];
    if (!pulled) return true;

    const { file } = parseCollectionFile(collection, raw);

    return !file || findLocalChanges(file, pulled, previousState.omitted?.[collection]).length > 0;
  });
}

export function toPulledDescription(description: SemanticLayerDescription): PulledDescription {
  return { versionId: description.versionId, text: description.text ?? '' };
}

export function recordPushed(
  state: PullState,
  element: { collection: string; key: string },
  description: SemanticLayerDescription,
): void {
  if (!state.collections[element.collection]) state.collections[element.collection] = {};
  state.collections[element.collection][element.key] = toPulledDescription(description);
  delete state.omitted?.[element.collection]?.[element.key];
}

export function writePullState(directory: string, state: PullState): void {
  writeFileSync(path.join(directory, PULL_STATE_FILE), `${JSON.stringify(state, null, 2)}\n`);
}

function toPulledDescriptions(
  entries: Array<{ element: Element; description: SemanticLayerDescription }>,
): PulledDescriptions {
  return Object.fromEntries(
    entries.map(({ element, description }) => [element.key, toPulledDescription(description)]),
  );
}

export function writePull(
  directory: string,
  projectId: number,
  collections: PulledCollection[],
  previousState: PullState | null,
  keptNames: string[],
): void {
  mkdirSync(directory, { recursive: true });

  const pulledNames = collections.map(({ name }) => name);
  namesReplacedByPull(previousState, pulledNames, keptNames)
    .filter(name => !pulledNames.includes(name) && isPlainFileName(name))
    .map(name => path.join(directory, `${name}.json`))
    .filter(filePath => existsSync(filePath))
    .forEach(filePath => unlinkSync(filePath));

  const state: PullState = { projectId, collections: Object.create(null) };
  const omitted: PullState['omitted'] = Object.create(null);
  keptNames.forEach(name => {
    state.collections[name] = previousState.collections[name];
    if (previousState.omitted?.[name]) omitted[name] = previousState.omitted[name];
  });

  collections.forEach(({ name, layer, isWritten = () => true }) => {
    const written = keepWritten(name, layer, isWritten);
    writeFileSync(
      path.join(directory, `${name}.json`),
      `${JSON.stringify(toCollectionFile(name, written), null, 2)}\n`,
    );
    state.collections[name] = toPulledDescriptions(serverElements(name, written));

    const left = serverElements(name, layer).filter(
      ({ element }) => element.type !== 'collection' && !isWritten(element.key),
    );
    if (left.length) omitted[name] = toPulledDescriptions(left);
  });

  writePullState(directory, Object.keys(omitted).length ? { ...state, omitted } : state);
}
