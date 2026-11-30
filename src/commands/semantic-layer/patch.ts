import type { SemanticLayerDescription } from '../../services/semantic-layer-manager';
import type { Config } from '@oclif/core';

import { Args, Flags } from '@oclif/core';

import AbstractAuthenticatedCommand from '../../abstract-authenticated-command';
import EnvironmentManager from '../../services/environment-manager';
import { extractDetail } from '../../services/layout/errors';
import SemanticLayerManager from '../../services/semantic-layer-manager';
import withCurrentProject from '../../services/with-current-project';
import readStdin from '../../utils/read-stdin';

type ElementFlags = { collection?: string; field?: string; action?: string; workflow?: string };

export type SemanticLayerElement = {
  type: 'collection' | 'field' | 'action' | 'workflow';
  collection: string | null;
  name: string;
  path: string;
  label: string;
};

export function toElement({
  collection,
  field,
  action,
  workflow,
}: ElementFlags): SemanticLayerElement {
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

export default class SemanticLayerPatchCommand extends AbstractAuthenticatedCommand {
  private readonly env: Record<string, unknown>;

  static override description =
    'Write the description of one collection, field, action or workflow in the production environment.';

  static override args = {
    text: Args.string({
      description: 'The description text. Use "-" to read it from stdin.',
      // Without this, oclif fills a missing positional from stdin, and `-` must stay ours to read.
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
      description: 'Workflow id.',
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

  constructor(argv: string[], config: Config, plan?) {
    super(argv, config, plan);
    const { assertPresent, env } = this.context;
    assertPresent({ env });
    this.env = env;
  }

  protected async runAuthenticated(): Promise<void> {
    const { args, flags } = await this.parse(SemanticLayerPatchCommand);
    const element = toElement(flags);

    const text = (await this.readText(args.text)).trim();
    if (!text) {
      this.logger.error('The description text is empty.');
      this.exit(1);
    }

    const config = await withCurrentProject({ ...this.env, projectId: flags.projectId });
    const environments = await new EnvironmentManager(config).listEnvironments();
    const production = environments.find(environment => environment.type === 'production');
    if (!production) {
      this.logger.error(
        `Project #${config.projectId} has no production environment: descriptions are written there.`,
      );
      this.exit(1);
    }

    const manager = new SemanticLayerManager(Number(config.projectId), Number(production.id));
    let before: SemanticLayerDescription;
    let after: SemanticLayerDescription;
    try {
      before = await manager.getDescription(element.path);
      after = await manager.writeDescription(element.path, {
        baseVersionId: before.versionId,
        text,
      });
    } catch (error) {
      this.failOnApiError(error, element);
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

    this.logger.success(`${element.label} described in ${this.chalk.bold(production.name)}.`);
    this.log(`Before: ${before.text ?? '(none)'}`);
    this.log(`After:  ${after.text}`);
  }

  private async readText(text: string): Promise<string> {
    if (text !== '-') return text;

    if (process.stdin.isTTY) {
      this.logger.error(
        'No text piped on stdin. Example: echo "Order state" | forest semantic-layer:patch -c orders --field status -',
      );
      this.exit(1);
    }

    return readStdin('Pipe the description text via stdin, or pass it as the last argument.');
  }

  private failOnApiError(error: unknown, element: SemanticLayerElement): never {
    const { status, response } = error as { status?: number; response?: { body?: unknown } };
    // 401 keeps flowing to the authenticated-command handler, which asks to log in again.
    if (!status || status === 401) throw error;

    if (status === 404) {
      this.logger.error(
        `${element.label} not found in the production environment, or your role cannot reach it.`,
      );
    } else if (status === 409) {
      this.logger.error(
        `${extractDetail(response?.body)}. Run the command again to write over the new version.`,
      );
    } else {
      this.logger.error(extractDetail(response?.body));
    }

    return this.exit(1);
  }
}
