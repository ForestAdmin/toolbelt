const agent = require('superagent');
const Context = require('@forestadmin/context');

class UnexpectedPermissionLabelsError extends Error {}

/**
 * Read access to the names a team's layout shows for an environment's collections
 * and smart actions.
 * @param {{ projectId: number | string }} config
 */
function PermissionLabelsManager(config) {
  const { assertPresent, authenticator, env } = Context.inject();
  assertPresent({ authenticator, env });

  /**
   * @param {string|number} environmentId
   * @param {string|number} teamId
   * @returns {Promise<{ collections: Array<{ name: string, displayName: string,
   *   actions: Array<{ name: string, displayName: string }> }> }>}
   * @throws {UnexpectedPermissionLabelsError} when the body carries no collection list.
   */
  this.getForTeam = async (environmentId, teamId) => {
    const authToken = authenticator.getAuthToken();

    const response = await agent
      .get(`${env.FOREST_SERVER_URL}/api/environments/${environmentId}/permission-labels`)
      .query({ teamId })
      .set('Authorization', `Bearer ${authToken}`)
      .set('forest-project-id', config.projectId)
      .send();

    const collections = response.body?.collections;
    if (!Array.isArray(collections)) {
      throw new UnexpectedPermissionLabelsError(
        'Unexpected response from the server while reading the team display names.',
      );
    }
    return { collections };
  };
}

PermissionLabelsManager.UnexpectedPermissionLabelsError = UnexpectedPermissionLabelsError;

module.exports = PermissionLabelsManager;
