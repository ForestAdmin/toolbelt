import type {
  SemanticLayerCollection,
  SemanticLayerDescription,
} from '../../services/semantic-layer-manager';

import { Flags } from '@oclif/core';

import AbstractSemanticLayerCommand from '../../abstract-semantic-layer-command';
import { toVisibleLine, toVisibleText } from '../../utils/visible-text';

function describedLine(name: string, description: SemanticLayerDescription): string {
  return `  ${toVisibleLine(name)}: ${toVisibleText(description.text ?? '(no description)', 4)}`;
}

export default class SemanticLayerGetCommand extends AbstractSemanticLayerCommand {
  static override description =
    'Show the descriptions of one collection, its fields, actions and workflows in the production environment.';

  static override flags = {
    collection: Flags.string({
      char: 'c',
      description: 'Collection name.',
      required: true,
    }),
    projectId: Flags.integer({
      char: 'p',
      description: 'Forest project ID.',
    }),
    json: Flags.boolean({
      description: "Print the server's response as JSON.",
    }),
  };

  protected async runAuthenticated(): Promise<void> {
    const { flags } = await this.parse(SemanticLayerGetCommand);

    // `new URL` resolves "." and ".." as path segments, which would target another route.
    if (['', '.', '..'].includes(flags.collection)) {
      this.logger.error('A collection name cannot be empty, "." or "..".');
      this.exit(1);
    }

    const { manager, productionName } = await this.connectToProduction(flags.projectId);
    let collection: SemanticLayerCollection;
    try {
      collection = await manager.getCollection(flags.collection);
    } catch (error) {
      this.failOnApiError(
        error,
        `Collection "${toVisibleLine(
          flags.collection,
        )}" not found in the production environment, or your role cannot reach it.`,
      );
    }

    if (flags.json) {
      this.log(JSON.stringify(collection, null, 2));
      return;
    }

    this.log(
      `Semantic layer of ${this.chalk.bold(toVisibleLine(flags.collection))} in ${productionName}`,
    );
    this.logSection('Collection', [describedLine(flags.collection, collection.collection)], '');
    this.logSection(
      'Fields',
      Object.entries(collection.fields).map(([name, description]) =>
        describedLine(name, description),
      ),
      '  No field.',
    );
    this.logSection(
      'Actions',
      Object.entries(collection.actions).map(([name, description]) =>
        describedLine(name, description),
      ),
      '  No action reachable with your role.',
    );
    this.logSection(
      'Workflows',
      collection.workflows.map(({ id, name, description }) =>
        describedLine(`${id} (${name})`, description),
      ),
      '  No workflow reachable with your role.',
    );
  }

  private logSection(title: string, lines: string[], emptyLine: string): void {
    this.log('');
    this.log(this.chalk.bold(title));
    (lines.length ? lines : [emptyLine]).forEach(line => this.log(line));
  }
}
