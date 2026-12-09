# Repo Admins

Lists the users who have admin access to one or more GitHub repositories,
excluding users whose admin access comes from being an organization owner.

This utility only reads data; it does not change any GitHub resources.

## Requirements

- Node.js 26 or later
- A GitHub token for an organization owner, stored in the `GITHUB_TOKEN`
  environment variable (or in a `.env` file in this directory)

### Token permissions

Use the least privilege needed:

- **Fine-grained token** (resource owner = the organization; repeat per org if
  checking repos in more than one org):
  - Repository permissions: **Metadata** – read
  - Organization permissions: **Members** – read
- **Classic token**: `repo` and `read:org` scopes

The token must also have access to the organization's SAML
identity provider through GraphQL. Users without a linked SAML name ID have an
empty `email` column.

## Setup

```bash
npm install
```

## Usage

Repos must use the format `org/repo-name`.

Check a single repo:

```bash
npm start -- bcgov/my-repo
```

Check a list of repos from a file:

```bash
npm start -- --file repos.txt
```

The file contains one repo per line. Blank lines and lines starting with `#` are
ignored, and duplicate repos are only checked once:

```text
bcgov/my-repo
bcgov-c/another-repo
```

By default results are written to stdout. Use `--output` (`-o`) to write them to
a file instead:

```bash
npm start -- --file repos.txt --output admins.csv
```

## Output

CSV with the columns `repo,login,email,access,error`:

- `access` is `direct` when the user was added to the repo directly (including
  outside collaborators), or `inherited` when admin comes from a team or the
  organization's base permission.
- Repos with no non-owner admins have a single row with an empty `login`.
- Repos that could not be read (e.g. not found or no token access) have the
  reason in `error`. Other repos are still processed, and the script exits with
  a non-zero code.

Example:

```csv
repo,login,email,access,error
bcgov/my-repo,alice,alice@example.gov,direct,
bcgov/my-repo,bob,bob@example.gov,inherited,
bcgov-c/another-repo,,,,
bcgov/missing-repo,,,,Not found or token lacks access
```

## How it works

For each repo, the script lists collaborators with `admin` permission
(`GET /repos/{owner}/{repo}/collaborators?permission=admin`) and removes the
organization owners (`GET /orgs/{org}/members?role=admin`, fetched once per org).
All REST API calls are paginated. SSO identities are retrieved by GitHub login
through `organization.samlIdentityProvider.externalIdentities(first: 1,
login: $login)`. Results are cached per lowercase organization and login,
including concurrent lookups and users without a linked SAML name ID. Failed
lookups are logged and can be retried.

## Logging

Details are logged to `repo-admins.log`. Set `LOG_LEVEL` to change the log level.

## Tests

```bash
npm test
```
