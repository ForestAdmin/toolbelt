import type { Config } from '@oclif/core';

import AbstractAuthenticatedCommand from './abstract-authenticated-command';
import EnvironmentManager from './services/environment-manager';
import { extractDetail } from './services/layout/errors';
import SemanticLayerManager from './services/semantic-layer-manager';
import withCurrentProject from './services/with-current-project';

function describeApiError(status: number, response?: { body?: unknown; text?: string }): string {
  // A non-JSON error page (from a gateway) leaves `body` empty and only fills `text`.
  const hasJsonBody = response?.body && Object.keys(response.body).length > 0;
  const detail = extractDetail(hasJsonBody ? response.body : response?.text).replace(/\.$/, '');

  return `${detail} (HTTP ${status})`;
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
      productionName: production.name,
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
}
