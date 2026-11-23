import assert from 'node:assert/strict';
import { test } from 'node:test';
import { findRepoAdmins } from '../src/admin-service.js';
import { parseRepoList } from '../src/repo-input.js';
import { toCsv } from '../src/index.js';

function createMockOctokit({ owners = {}, admins = {}, direct = {}, failRepos = [] }) {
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
  };
}

const repo = (fullName) => {
  const [owner, name] = fullName.split('/');
  return { owner, repo: name, fullName };
};

test('excludes org owners and labels direct vs inherited admins', async () => {
  const octokit = createMockOctokit({
    owners: { org1: ['Owner'] },
    admins: { 'org1/a': ['owner', 'zed', 'alice'] },
    direct: { 'org1/a': ['alice'] },
  });

  const results = await findRepoAdmins(octokit, [repo('org1/a')]);

  assert.deepEqual(results, [{
    repo: 'org1/a',
    admins: [
      { login: 'alice', access: 'direct' },
      { login: 'zed', access: 'inherited' },
    ],
  }]);
  assert.ok(octokit.calls.every(({ params }) => params.role === 'admin' || params.permission === 'admin'));
});

test('loads owners once per org and continues after a repo failure', async () => {
  const octokit = createMockOctokit({
    owners: { org1: ['boss'], org2: ['chief'] },
    admins: { 'org1/b': ['boss', 'bob'], 'org2/c': ['boss', 'chief'] },
    failRepos: ['org1/a'],
  });

  const results = await findRepoAdmins(octokit, [repo('org1/a'), repo('org1/b'), repo('org2/c')]);

  assert.deepEqual(results, [
    { repo: 'org1/a', error: 'Not found or token lacks access' },
    { repo: 'org1/b', admins: [{ login: 'bob', access: 'inherited' }] },
    { repo: 'org2/c', admins: [{ login: 'boss', access: 'inherited' }] },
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

test('toCsv includes repos without admins and errors', () => {
  const csv = toCsv([
    { repo: 'o/a', admins: [{ login: 'x', access: 'direct' }] },
    { repo: 'o/b', admins: [] },
    { repo: 'o/c', error: 'bad, "thing"' },
  ]);
  assert.equal(csv, 'repo,login,access,error\no/a,x,direct,\no/b,,,\no/c,,,"bad, ""thing"""\n');
});
