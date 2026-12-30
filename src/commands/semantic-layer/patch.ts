import type { SemanticLayerDescription } from '../../services/semantic-layer-manager';

import { Args, Flags } from '@oclif/core';

import AbstractSemanticLayerCommand from '../../abstract-semantic-layer-command';
import readStdin from '../../utils/read-stdin';
import { toVisibleLine, toVisibleText } from '../../utils/visible-text';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type ElementFlags = { collection?: string; field?: string; action?: string; workflow?: string };

type SemanticLayerElement = {
  type: 'collection' | 'field' | 'action' | 'workflow';
  collection: string | null;
  name: string;
  path: string;
  label: string;
};

function toElement({ collection, field, action, workflow }: ElementFlags): SemanticLayerElement {
  if (workflow) {
    return {
      type: 'workflow',
      collection: null,
      name: workflow,
      path: `workflows/${encodeURIComponent(workflow)}`,
      label: `Workflow "${workflow}"`,
    };
  }

  const collectionPath = `collections/${encodeURIComponent(collection)}`;

  if (field) {
    return {
      type: 'field',
      collection,
      name: field,
      path: `${collectionPath}/fields/${encodeURIComponent(field)}`,
      label: `Field "${field}" of collection "${collection}"`,
    };
  }

  if (action) {
    return {
      type: 'action',
      collection,
      name: action,
      path: `${collectionPath}/actions/${encodeURIComponent(action)}`,
      label: `Action "${action}" of collection "${collection}"`,
    };
  }

  return {
    type: 'collection',
    collection,
    name: collection,
    path: collectionPath,
    label: `Collection "${collection}"`,
  };
}

export default class SemanticLayerPatchCommand extends AbstractSemanticLayerCommand {
  static override description =
    'Write the description of one collection, field, action or workflow in the production environment.';

  static override args = {
    text: Args.string({
      description: 'The description text. Use "-" to read it from stdin, with -p.',
      // Stops oclif from filling a missing text from piped stdin: only an explicit `-` reads it.
      ignoreStdin: true,
      required: true,
    }),
  };

  static override flags = {
    collection: Flags.string({
      char: 'c',
      description: 'Collection name.',
      exactlyOne: ['collection', 'workflow'],
    }),
    field: Flags.string({
      description: 'Field name, in the collection.',
      dependsOn: ['collection'],
      exclusive: ['action'],
    }),
    action: Flags.string({
      description: 'Action name, in the collection.',
      dependsOn: ['collection'],
      exclusive: ['field'],
    }),
    workflow: Flags.string({
      description: 'Workflow UUID, as listed by semantic-layer:get.',
      exactlyOne: ['collection', 'workflow'],
    }),
    projectId: Flags.integer({
      char: 'p',
      description: 'Forest project ID.',
    }),
    json: Flags.boolean({
      description: 'Print the result as JSON.',
    }),
  };

  protected async runAuthenticated(): Promise<void> {
    const { args, flags } = await this.parse(SemanticLayerPatchCommand);

    const names = [flags.collection, flags.field, flags.action, flags.workflow];
    // An empty name is read as an absent flag, and `new URL` resolves "." and ".." as path
    // segments: all three would target the parent element.
    if (names.some(name => ['', '.', '..'].includes(name))) {
      this.logger.error('An element name cannot be empty, "." or "..".');
      this.exit(1);
    }

    if (flags.workflow !== undefined && !UUID.test(flags.workflow)) {
      this.logger.error('The workflow must be given by its UUID, as listed by semantic-layer:get.');
      this.exit(1);
    }

    if (args.text === '-' && flags.projectId === undefined) {
      this.logger.error('Reading the text from stdin disables the project prompt: pass -p.');
      this.exit(1);
    }

    const element = toElement(flags);

    const text = (await this.readText(args.text)).trim();
    if (!text) {
      this.logger.error('The description text is empty.');
      this.exit(1);
    }

    const { manager, productionName } = await this.connectToProduction(flags.projectId);
    let before: SemanticLayerDescription;
    let after: SemanticLayerDescription;
    try {
      before = await manager.getDescription(element.path);
      after = await manager.writeDescription(element.path, {
        baseVersionId: before.versionId,
        text,
      });
    } catch (error) {
      this.failOnApiError(
        error,
        `${toVisibleLine(
          element.label,
        )} not found in the production environment, or your role cannot reach it.`,
      );
    }

    if (flags.json) {
      this.log(
        JSON.stringify(
          {
            element: { type: element.type, collection: element.collection, name: element.name },
            before,
            after,
          },
          null,
          2,
        ),
      );
      return;
    }

    this.logger.success(
      `${toVisibleLine(element.label)} described in ${this.chalk.bold(productionName)}.`,
    );
    this.log(`Before: ${toVisibleText(before.text ?? '(none)', 8)}`);
    this.log(`After:  ${toVisibleText(after.text, 8)}`);
  }

  private async readText(text: string): Promise<string> {
    if (text !== '-') return text;

    if (process.stdin.isTTY) {
      this.logger.error(
        'No text piped on stdin. Example: echo "Order state" | forest semantic-layer:patch -p 1 -c orders --field status -',
      );
      this.exit(1);
    }

    return readStdin('Pipe the description text via stdin, or pass it as the last argument.');
  }
}
