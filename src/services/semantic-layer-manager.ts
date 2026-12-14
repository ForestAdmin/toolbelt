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

export type SemanticLayerCollection = {
  collection: SemanticLayerDescription;
  fields: Record<string, SemanticLayerDescription>;
  actions: Record<string, SemanticLayerDescription>;
  workflows: Array<{ id: string; name: string; description: SemanticLayerDescription }>;
};

type CoverageStatus = 'todo' | 'described';

type Count = { described: number; total: number };

export type LookAlike = { name: string; collectionName: string | null; workflowId: string | null };
export type PriorityReasons = { usedEveryDay?: boolean; lookAlikes?: LookAlike[]; usage?: number };

export type CollectionCoverage = PriorityReasons & {
  name: string;
  status: 'todo' | 'partial' | 'described';
  counts: { collection: Count; fields: Count; actions: Count; workflows: Count };
  fields: Array<{ name: string; status: CoverageStatus }>;
  actions: Array<PriorityReasons & { name: string; status: CoverageStatus }>;
  workflows: Array<PriorityReasons & { id: string; name: string; status: CoverageStatus }>;
};

export type Coverage = {
  canWriteDescriptions?: boolean;
  usageReady?: boolean;
  collections: CollectionCoverage[];
};

export type SemanticLayerElement = {
  type: 'collection' | 'field' | 'action' | 'workflow';
  collectionName: string | null;
  elementName: string | null;
};

export type SemanticLayerWrite = {
  element: SemanticLayerElement;
  baseVersionId: number | null;
  text: string;
  overwrite?: boolean;
};

export type SemanticLayerBatch = {
  batchId: string | null;
  descriptions: Array<SemanticLayerDescription & { element: SemanticLayerElement }>;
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

  async getCollection(collectionName: string): Promise<SemanticLayerCollection> {
    const response = await this.request(
      'get',
      `collections/${encodeURIComponent(collectionName)}`,
    ).send();

    return response.body;
  }

  async getCoverage(): Promise<Coverage> {
    const response = await this.request('get', 'coverage').send();

    return response.body;
  }

  async getDescription(elementPath: string): Promise<SemanticLayerDescription> {
    const response = await this.request('get', `descriptions/${elementPath}`).send();

    return response.body;
  }

  async writeDescription(
    elementPath: string,
    { baseVersionId, text }: { baseVersionId: number | null; text: string },
  ): Promise<SemanticLayerDescription> {
    const response = await this.request('put', `descriptions/${elementPath}`).send({
      baseVersionId,
      text,
      origin: 'cli',
    });

    return response.body;
  }

  async writeDescriptions(writes: SemanticLayerWrite[]): Promise<SemanticLayerBatch> {
    const response = await this.request('post', 'descriptions/batch').send({
      origin: 'cli',
      writes,
    });

    return response.body;
  }

  private request(method: 'get' | 'put' | 'post', path: string) {
    return agent[method](
      `${this.serverUrl}/api/environments/${this.environmentId}/semantic-layer/${path}`,
    )
      .set('Authorization', `Bearer ${this.authenticator.getAuthToken()}`)
      .set('forest-project-id', String(this.projectId))
      .set('forest-environment-id', String(this.environmentId));
  }
}
