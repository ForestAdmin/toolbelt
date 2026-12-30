import type { Problem, Report } from './services/semantic-layer-check';
import type { PullState } from './services/semantic-layer-files';
import type { SemanticLayerCollection } from './services/semantic-layer-manager';
import type { Config } from '@oclif/core';

import AbstractAuthenticatedCommand from './abstract-authenticated-command';
import EnvironmentManager from './services/environment-manager';
import { extractDetail } from './services/layout/errors';
import { compareWithForest, emptyReport, mergeReports } from './services/semantic-layer-check';
import {
  closestName,
  holdsCollectionKey,
  parseCollectionFile,
  readCollectionFiles,
  readPullState,
} from './services/semantic-layer-files';
import SemanticLayerManager from './services/semantic-layer-manager';
import withCurrentProject from './services/with-current-project';
import mapInBatches from './utils/map-in-batches';
import { toVisibleLine } from './utils/visible-text';

function describeApiError(status: number, response?: { body?: unknown; text?: string }): string {
  // A non-JSON error page (from a gateway) leaves `body` empty and only fills `text`.
  const hasJsonBody = response?.body && Object.keys(response.body).length > 0;
  const detail = extractDetail(hasJsonBody ? response.body : response?.text).replace(/\.$/, '');

  return `${toVisibleLine(detail)} (HTTP ${status})`;
}

export default abstract class AbstractSemanticLayerCommand extends AbstractAuthenticatedCommand {
  private readonly env: Record<string, unknown>;

  constructor(argv: string[], config: Config, plan?) {
    super(argv, config, plan);
    const { assertPresent, env } = this.context;
    assertPresent({ env });
    this.env = env;
  }

  protected async connectToProduction(
    projectId: number | undefined,
  ): Promise<{ manager: SemanticLayerManager; productionName: string; projectId: number }> {
    const config = await withCurrentProject({ ...this.env, projectId });
    let environments: Array<{ id: string; name: string; type: string }>;
    try {
      environments = await new EnvironmentManager(config).listEnvironments();
    } catch (error) {
      // A non-member gets 403 here: the authenticated-command handler names that case.
      if ((error as { status?: number }).status === 403) throw error;
      this.failOnApiError(
        error,
        `Project #${config.projectId} not found, or you are not a member of it.`,
      );
    }

    const production = environments.find(environment => environment.type === 'production');
    if (!production) {
      this.logger.error(
        `Project #${config.projectId} has no production environment: the semantic layer lives there.`,
      );
      this.exit(1);
    }

    return {
      manager: new SemanticLayerManager(Number(config.projectId), Number(production.id)),
      productionName: toVisibleLine(production.name),
      projectId: Number(config.projectId),
    };
  }

  protected failOnApiError(error: unknown, notFoundMessage: string): never {
    const { status, response } = error as {
      status?: number;
      response?: { body?: unknown; text?: string };
    };
    // 401 keeps flowing to the authenticated-command handler, which asks to log in again.
    if (!status || status === 401) throw error;

    const detail = describeApiError(status, response);
    if (status === 404) {
      this.logger.error(notFoundMessage);
    } else if (status === 409) {
      this.logger.error(`${detail}. Run the command again to write over the new version.`);
    } else {
      this.logger.error(detail);
    }

    return this.exit(1);
  }

  protected async checkPull(
    directory: string,
    projectId: number | undefined,
  ): Promise<{
    manager: SemanticLayerManager;
    productionName: string;
    state: PullState;
    report: Report;
  }> {
    let state: PullState | null;
    try {
      state = readPullState(directory);
    } catch (error) {
      this.logger.error(`${(error as Error).message} Run semantic-layer:pull to write it again.`);
      this.exit(1);
    }

    if (!state) {
      this.logger.error(`No pull found in ${directory}: run semantic-layer:pull first.`);
      this.exit(1);
    }

    this.exitIfAnotherProject(directory, state, projectId);

    const { manager, productionName } = await this.connectToProduction(state.projectId);
    const reports = await mapInBatches(readCollectionFiles(directory), ({ collection, raw }) =>
      this.checkFile(manager, state, collection, raw),
    );

    return { manager, productionName, state, report: mergeReports(reports) };
  }

  protected exitIfAnotherProject(
    directory: string,
    state: PullState | null,
    projectId: number | undefined,
  ): void {
    if (state && projectId !== undefined && projectId !== state.projectId) {
      this.logger.error(
        `${directory} holds a pull of project #${state.projectId}: pull project #${projectId} into another folder.`,
      );
      this.exit(1);
    }
  }

  protected logProblems(problems: Problem[]): void {
    this.logListSection(
      'Problems',
      problems.map(({ file, element, message }) => `${element?.label ?? file}: ${message}`),
    );
  }

  protected logListSection(title: string, lines: string[]): void {
    this.log('');
    this.log(this.chalk.bold(title));
    (lines.length ? lines : ['None.']).forEach(line => this.log(`  ${toVisibleLine(line)}`));
  }

  private async checkFile(
    manager: SemanticLayerManager,
    state: PullState,
    collection: string,
    raw: string,
  ): Promise<Report> {
    const fileName = `${collection}.json`;
    const report = emptyReport();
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

    return compareWithForest(
      fileName,
      file,
      layer,
      state.collections[collection] ?? {},
      state.omitted?.[collection] ?? {},
    );
  }
}
