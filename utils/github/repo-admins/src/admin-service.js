import { GH_API_HEADER } from '@bcgov/github-common';
import { logger } from './logger.js';

const samlIdentityEmailCache = new Map();

/**
 * Gets the SSO name ID for a GitHub login through organization GraphQL.
 * Results and in-flight requests are cached by lowercase organization and login.
 * @param {import('octokit').Octokit} octokit
 * @param {string} login
 * @param {string} org
 * @returns {Promise<Map<string, string>>} lowercase login to SSO name ID
 */
export async function getSamlIdentityEmails(octokit, login, org) {
  const loginKey = login.toLowerCase();
  const cacheKey = `${org.toLowerCase()}/${loginKey}`;
  if (samlIdentityEmailCache.has(cacheKey)) {
    return samlIdentityEmailCache.get(cacheKey);
  }

  const lookup = (async () => {
    const query = `query($login: String!, $org: String!) {
        organization(login: $org) {
          samlIdentityProvider {
            externalIdentities(first: 1, login: $login) {
              edges {
                node {
                  user {
                    login
                  }
                  samlIdentity {
                    nameId
                  }
                }
              }
            }
          }
        }
      }`;

    const response = await octokit.graphql(query, { org, login });
    const identities =
      response.organization?.samlIdentityProvider?.externalIdentities;
    if (!identities) {
      throw new Error(`SAML identities are unavailable for org "${org}" or the token lacks access.`);
    }

    const emails = new Map();
    for (const { node } of identities.edges) {
      const identityLogin = node?.user?.login;
      const nameId = node?.samlIdentity?.nameId;
      if (identityLogin?.toLowerCase() === loginKey && nameId) {
        emails.set(loginKey, nameId);
      }
    }
    return emails;
  })();

  lookup.catch(() => samlIdentityEmailCache.delete(cacheKey));
  samlIdentityEmailCache.set(cacheKey, lookup);
  return lookup;
}

/**
 * Gets the SSO name ID for one GitHub login.
 * @param {import('octokit').Octokit} octokit
 * @param {string} login
 * @param {string} org
 * @returns {Promise<string>}
 */
export async function getSamlIdentityEmail(octokit, login, org) {
  const emails = await getSamlIdentityEmails(octokit, login, org);
  return emails.get(login.toLowerCase()) ?? '';
}

/** Clears cached SAML identity mappings. Primarily useful for tests. */
export function clearSamlIdentityEmailCache() {
  samlIdentityEmailCache.clear();
}

/**
 * Returns the lowercase logins of all owners of an organization.
 * @param {import('octokit').Octokit} octokit
 * @param {string} org
 * @returns {Promise<Set<string>>}
 */
export async function getOrgOwners(octokit, org) {
  const owners = await octokit.paginate('GET /orgs/{org}/members', {
    org,
    role: 'admin',
    per_page: 100,
    headers: GH_API_HEADER,
  });
  return new Set(owners.map((owner) => owner.login.toLowerCase()));
}

/**
 * Lists collaborators with admin permission on a repo, excluding org owners.
 * `access` is `direct` when the user was added to the repo directly (including
 * outside collaborators) and `inherited` when admin comes from a team or the
 * organization's base permission.
 * @param {import('octokit').Octokit} octokit
 * @param {string} owner
 * @param {string} repo
 * @param {Set<string>} orgOwners lowercase logins
 * @returns {Promise<{ login: string, access: 'direct' | 'inherited' }[]>}
 */
export async function getRepoAdmins(octokit, owner, repo, orgOwners) {
  const listAdmins = (affiliation) =>
    octokit.paginate('GET /repos/{owner}/{repo}/collaborators', {
      owner,
      repo,
      affiliation,
      permission: 'admin',
      per_page: 100,
      headers: GH_API_HEADER,
    });

  const [allAdmins, directAdmins] = await Promise.all([
    listAdmins('all'),
    listAdmins('direct'),
  ]);
  const directLogins = new Set(directAdmins.map((user) => user.login.toLowerCase()));

  return allAdmins
    .filter((user) => !orgOwners.has(user.login.toLowerCase()))
    .map((user) => ({
      login: user.login,
      access: directLogins.has(user.login.toLowerCase()) ? 'direct' : 'inherited',
    }))
    .sort((a, b) => a.login.localeCompare(b.login));
}

/**
 * Looks up non-owner admins for each repo. Failures for individual repos are
 * logged and reported without stopping the remaining repos.
 * @param {import('octokit').Octokit} octokit
 * @param {{ owner: string, repo: string, fullName: string }[]} repos
 * @returns {Promise<{ repo: string, admins?: { login: string, access: string }[], error?: string }[]>}
 */
export async function findRepoAdmins(octokit, repos) {
  const ownersByOrg = new Map();
  const results = [];

  for (const { owner, repo, fullName } of repos) {
    try {
      const orgKey = owner.toLowerCase();
      if (!ownersByOrg.has(orgKey)) {
        logger.info(`Loading owners for organization ${owner}`);
        ownersByOrg.set(orgKey, getOrgOwners(octokit, owner));
      }
      const orgOwners = await ownersByOrg.get(orgKey);

      logger.info(`Loading admins for ${fullName}`);
      const admins = await getRepoAdmins(octokit, owner, repo, orgOwners);

      for (const admin of admins) {
        logger.info(`Loading SSO email address for ${admin.login}`);
        admin.email = await getSamlIdentityEmail(octokit, admin.login, owner)
          .catch((error) => {
            logger.error(
              { err: error, org: owner, login: admin.login },
              `Error loading SSO email address for ${admin.login}: ${error.message}`,
            );
            return '';
          });
      }

      logger.info({ repo: fullName, admins }, `Found ${admins.length} non-owner admin(s) for ${fullName}`);
      results.push({ repo: fullName, admins });
    } catch (error) {
      const message = error.status === 404
        ? 'Not found or token lacks access'
        : error.message;
      logger.error({ err: error, repo: fullName }, `Error processing ${fullName}: ${message}`);
      results.push({ repo: fullName, error: message });
    }
  }

  return results;
}
