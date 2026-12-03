import { Flags } from '@oclif/core';

import AbstractSemanticLayerCommand from '../../abstract-semantic-layer-command';
import { describeChange, toJsonElement } from '../../services/semantic-layer-check';
import { DEFAULT_DIRECTORY } from '../../services/semantic-layer-files';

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
    const { report } = await this.checkPull(flags.dir, flags.projectId);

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
    }

    if (report.problems.length) this.exit(1);
  }
}
