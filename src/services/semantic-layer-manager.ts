import Context from '@forestadmin/context';
import agent from 'superagent';

export type SemanticLayerDescription = {
  hasVersion: boolean;
  text: string | null;
  versionId: number | null;
  origin: string | null;
  author: { id: number; firstName: string; lastName: string; isServiceAccount: boolean } | null;
  updatedAt: string | null;
};

export default class SemanticLayerManager {
  private readonly authenticator: { getAuthToken(): string };

  private readonly serverUrl: string;

  constructor(private readonly projectId: number, private readonly environmentId: number) {
    const { assertPresent, authenticator, env } = Context.inject() as {
      assertPresent: (dependencies: Record<string, unknown>) => void;
      authenticator: { getAuthToken(): string };
      env: { FOREST_SERVER_URL: string };
    };
    assertPresent({ authenticator, env });

    this.authenticator = authenticator;
    this.serverUrl = env.FOREST_SERVER_URL;
  }

  async getDescription(elementPath: string): Promise<SemanticLayerDescription> {
    const response = await this.request('get', elementPath).send();

    return response.body;
  }

  async writeDescription(
    elementPath: string,
    { baseVersionId, text }: { baseVersionId: number | null; text: string },
  ): Promise<SemanticLayerDescription> {
    const response = await this.request('put', elementPath).send({
      baseVersionId,
      text,
      origin: 'cli',
    });

    return response.body;
  }

  private request(method: 'get' | 'put', elementPath: string) {
    return agent[method](
      `${this.serverUrl}/api/environments/${this.environmentId}/semantic-layer/descriptions/${elementPath}`,
    )
      .set('Authorization', `Bearer ${this.authenticator.getAuthToken()}`)
      .set('forest-project-id', String(this.projectId))
      .set('forest-environment-id', String(this.environmentId));
  }
}
