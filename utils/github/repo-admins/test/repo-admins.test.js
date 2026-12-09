import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  clearSamlIdentityEmailCache,
  findRepoAdmins,
  getSamlIdentityEmail,
  getSamlIdentityEmails,
} from '../src/admin-service.js';
import { parseRepoList } from '../src/repo-input.js';
import { toCsv } from '../src/index.js';

function createMockOctokit({
  owners = {},
  admins = {},
  direct = {},
  emails = {},
  failRepos = [],
}) {
  const calls = [];
  return {
    calls,
    paginate: async (route, params) => {
      calls.push({ route, params });
      if (route === 'GET /orgs/{org}/members') {
        return (owners[params.org] ?? []).map((login) => ({ login }));
      }
      const fullName = `${params.owner}/${params.repo}`;
      if (failRepos.includes(fullName)) {
        throw Object.assign(new Error('Not Found'), { status: 404 });
      }
      const source = params.affiliation === 'direct' ? direct : admins;
      return (source[fullName] ?? []).map((login) => ({ login }));
    },
    graphql: async (query, params) => {
      calls.push({ route: 'graphql', params });
      assert.equal(typeof params.org, 'string');
      assert.match(query, /organization\(login: \$org\)/);
      assert.match(query, /externalIdentities\(first: 1, login: \$login\)/);
      const identities = (emails[params.org] ?? [])
        .filter(({ login }) => login.toLowerCase() === params.login.toLowerCase())
        .map(({ login, email }) => ({
          node: {
            samlIdentity: { nameId: email },
            user: { login },
          },
        }));
      return {
        organization: {
          samlIdentityProvider: {
            externalIdentities: {
              edges: identities,
            },
          },
        },
      };
    },
  };
}

const repo = (fullName) => {
  const [owner, name] = fullName.split('/');
  return { owner, repo: name, fullName };
};

test('excludes org owners and labels direct vs inherited admins', async () => {
  clearSamlIdentityEmailCache();
  const octokit = createMockOctokit({
    owners: { org1: ['Owner'] },
    admins: { 'org1/a': ['owner', 'zed', 'alice'] },
    direct: { 'org1/a': ['alice'] },
    emails: { org1: [
      { login: 'zed', email: 'zed@example.gov' },
      { login: 'alice', email: 'alice@example.gov' },
    ] },
  });

  const results = await findRepoAdmins(octokit, [repo('org1/a')]);

  assert.deepEqual(results, [{
    repo: 'org1/a',
    admins: [
      { login: 'alice', access: 'direct', email: 'alice@example.gov' },
      { login: 'zed', access: 'inherited', email: 'zed@example.gov' },
    ],
  }]);
  assert.ok(octokit.calls.every(({ route, params }) =>
    route === 'graphql'
    || params.role === 'admin'
    || params.permission === 'admin'
  ));
});

test('loads owners once per org and continues after a repo failure', async () => {
  clearSamlIdentityEmailCache();
  const octokit = createMockOctokit({
    owners: { org1: ['boss'], org2: ['chief'] },
    admins: { 'org1/b': ['boss', 'bob'], 'org2/c': ['boss', 'chief'] },
    emails: { org1: [{ login: 'bob', email: 'bob@example.gov' }] },
    failRepos: ['org1/a'],
  });

  const results = await findRepoAdmins(octokit, [repo('org1/a'), repo('org1/b'), repo('org2/c')]);

  assert.deepEqual(results, [
    { repo: 'org1/a', error: 'Not found or token lacks access' },
    { repo: 'org1/b', admins: [{ login: 'bob', access: 'inherited', email: 'bob@example.gov' }] },
    { repo: 'org2/c', admins: [{ login: 'boss', access: 'inherited', email: '' }] },
  ]);
  const ownerCalls = octokit.calls.filter(({ route }) => route === 'GET /orgs/{org}/members');
  assert.deepEqual(ownerCalls.map(({ params }) => params.org), ['org1', 'org2']);
});

test('parseRepoList skips blanks/comments, dedupes, and reports invalid lines', () => {
  assert.deepEqual(
    parseRepoList('org/a\n\n# comment\n  org/b  \nORG/A\r\n').map((r) => r.fullName),
    ['org/a', 'org/b'],
  );
  assert.throws(() => parseRepoList('org/a\nnot-a-repo\norg/b/c'), /Line 2.*\n.*Line 3/);
});

test('getSamlIdentityEmail caches repeated lookups', async () => {
  clearSamlIdentityEmailCache();
  let queryCount = 0;
  const octokit = {
    graphql: async (query, params) => {
      queryCount++;
      assert.equal(params.login, 'CachedUser');
      assert.equal(params.org, 'Cache-Org');
      assert.match(query, /externalIdentities/);
      return {
        organization: {
          samlIdentityProvider: {
            externalIdentities: {
              edges: [{
                node: {
                  samlIdentity: { nameId: 'cached@example.gov' },
                  user: { login: 'CachedUser' },
                },
              }],
            },
          },
        },
      };
    },
  };

  const [first, second] = await Promise.all([
    getSamlIdentityEmail(octokit, 'CachedUser', 'Cache-Org'),
    getSamlIdentityEmail(octokit, 'cacheduser', 'cache-org'),
  ]);
  const cached = await getSamlIdentityEmails(octokit, 'CACHEDUSER', 'CACHE-ORG');

  assert.deepEqual(cached, new Map([['cacheduser', 'cached@example.gov']]));
  assert.equal(first, 'cached@example.gov');
  assert.equal(second, 'cached@example.gov');
  assert.equal(queryCount, 1);
});

test('caches missing SAML emails without using unlinked or unrelated identities', async () => {
  clearSamlIdentityEmailCache();
  for (const node of [
    { user: { login: 'missing' }, samlIdentity: null },
    { user: null, samlIdentity: { nameId: 'unlinked@example.gov' } },
    { user: { login: 'other' }, samlIdentity: { nameId: 'other@example.gov' } },
    null,
  ]) {
    clearSamlIdentityEmailCache();
    let queryCount = 0;
    const octokit = {
      graphql: async () => {
        queryCount++;
        return {
          organization: {
            samlIdentityProvider: {
              externalIdentities: {
                edges: [{ node }],
              },
            },
          },
        };
      },
    };
    assert.equal(await getSamlIdentityEmail(octokit, 'missing', 'org1'), '');
    assert.equal(await getSamlIdentityEmail(octokit, 'MISSING', 'ORG1'), '');
    assert.equal(queryCount, 1);
  }
});

test('propagates failed lookups and retries instead of caching failures', async () => {
  clearSamlIdentityEmailCache();
  let queryCount = 0;
  const octokit = {
    graphql: async () => {
      queryCount++;
      if (queryCount === 1) {
        throw new Error('GraphQL access denied');
      }
      return { organization: { samlIdentityProvider: null } };
    },
  };
  await assert.rejects(getSamlIdentityEmail(octokit, 'retry', 'org1'), /GraphQL access denied/);
  await assert.rejects(
    getSamlIdentityEmail(octokit, 'retry', 'org1'),
    /SAML identities are unavailable for org "org1"/,
  );
  assert.equal(queryCount, 2);
});

test('keeps SAML email caches separate for the same login in different organizations', async () => {
  clearSamlIdentityEmailCache();
  const octokit = createMockOctokit({
    emails: {
      org1: [{ login: 'alice', email: 'alice@one.example' }],
      org2: [{ login: 'alice', email: 'alice@two.example' }],
    },
  });
  assert.equal(await getSamlIdentityEmail(octokit, 'alice', 'org1'), 'alice@one.example');
  assert.equal(await getSamlIdentityEmail(octokit, 'alice', 'org2'), 'alice@two.example');
  assert.equal(await getSamlIdentityEmail(octokit, 'ALICE', 'ORG1'), 'alice@one.example');
  assert.equal(octokit.calls.length, 2);
});

test('toCsv includes repos without admins and errors', () => {
  const csv = toCsv([
    { repo: 'o/a', admins: [{ login: 'x', email: 'x@example.gov', access: 'direct' }] },
    { repo: 'o/b', admins: [] },
    { repo: 'o/c', error: 'bad, "thing"' },
  ]);
  assert.equal(
    csv,
    'repo,login,email,access,error\no/a,x,x@example.gov,direct,\no/b,,,,\no/c,,,,"bad, ""thing"""\n',
  );
});
