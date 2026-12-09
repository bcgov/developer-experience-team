const REPO_PATTERN = /^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/;

/**
 * Parses an `org/repo-name` string.
 * @param {string} value
 * @returns {{ owner: string, repo: string, fullName: string }}
 */
export function parseRepo(value) {
  const trimmed = value.trim();
  if (!REPO_PATTERN.test(trimmed)) {
    throw new Error(`Invalid repo "${value}". Expected format org/repo-name.`);
  }
  const [owner, repo] = trimmed.split('/');
  return { owner, repo, fullName: trimmed };
}

/**
 * Parses file contents with one `org/repo-name` per line.
 * Blank lines and lines starting with `#` are ignored; duplicates are removed.
 * All invalid lines are reported together.
 * @param {string} contents
 * @returns {{ owner: string, repo: string, fullName: string }[]}
 */
export function parseRepoList(contents) {
  const repos = new Map();
  const errors = [];

  contents.split(/\r?\n/).forEach((line, index) => {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) {
      return;
    }
    try {
      const parsed = parseRepo(trimmed);
      const key = parsed.fullName.toLowerCase();
      if (!repos.has(key)) {
        repos.set(key, parsed);
      }
    } catch (error) {
      errors.push(`Line ${index + 1}: ${error.message}`);
    }
  });

  if (errors.length > 0) {
    throw new Error(`Invalid repo file:\n${errors.join('\n')}`);
  }
  return [...repos.values()];
}
