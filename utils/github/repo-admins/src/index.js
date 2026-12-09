import dotenv from 'dotenv';
import fs from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { createOctokit } from './octokit.js';
import { logger } from './logger.js';
import { findRepoAdmins } from './admin-service.js';
import { parseRepo, parseRepoList } from './repo-input.js';

dotenv.config({ quiet: true });

const USAGE = `Usage:
  npm start -- <org/repo-name> [--output <file>]
  npm start -- --file <repos.txt> [--output <file>]`;

function csvField(value = '') {
  const text = String(value);
  return /[",\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

/**
 * Converts results to CSV. Repos without non-owner admins get a single row with
 * an empty login so every requested repo appears in the output.
 */
export function toCsv(results) {
  const rows = [['repo', 'login', 'email', 'access', 'error']];
  for (const { repo, admins, error } of results) {
    if (error) {
      rows.push([repo, '', '', '', error]);
    } else if (admins.length === 0) {
      rows.push([repo, '', '', '', '']);
    } else {
      admins.forEach(({ login, email = '', access }) =>
        rows.push([repo, login, email, access, '']),
      );
    }
  }
  return `${rows.map((row) => row.map(csvField).join(',')).join('\n')}\n`;
}

async function loadRepos(repoArg, file) {
  if (repoArg && file) {
    throw new Error('Specify either a repo or --file, not both.');
  }
  if (repoArg) {
    return [parseRepo(repoArg)];
  }
  if (file) {
    const repos = parseRepoList(await fs.readFile(file, 'utf8'));
    if (repos.length === 0) {
      throw new Error(`No repos found in ${file}.`);
    }
    return repos;
  }
  throw new Error('A repo or --file must be specified.');
}

async function main() {
  let values;
  let positionals;
  try {
    ({ values, positionals } = parseArgs({
      options: {
        file: { type: 'string', short: 'f' },
        output: { type: 'string', short: 'o' },
        help: { type: 'boolean', short: 'h' },
      },
      strict: true,
      allowPositionals: true,
    }));
  } catch (error) {
    console.error(`Error: ${error.message}\n${USAGE}`);
    process.exitCode = 1;
    return;
  }

  if (values.help) {
    console.log(USAGE);
    return;
  }
  if (positionals.length > 1) {
    console.error(`Error: Only one repo can be specified on the command line. Use --file for multiple repos.\n${USAGE}`);
    process.exitCode = 1;
    return;
  }

  const token = process.env.GITHUB_TOKEN;
  if (!token) {
    console.error('Error: GITHUB_TOKEN environment variable is required.');
    process.exitCode = 1;
    return;
  }

  let repos;
  try {
    repos = await loadRepos(positionals[0], values.file);
  } catch (error) {
    console.error(`Error: ${error.message}\n${USAGE}`);
    process.exitCode = 1;
    return;
  }

  try {
    logger.info(`***** Starting: checking ${repos.length} repo(s) *****`);
    const results = await findRepoAdmins(createOctokit(token), repos);
    const csv = toCsv(results);

    if (values.output) {
      await fs.writeFile(values.output, csv, 'utf8');
      console.log(`Results written to ${values.output}.`);
    } else {
      process.stdout.write(csv);
    }

    const failures = results.filter((result) => result.error);
    if (failures.length > 0) {
      console.error(`Error: ${failures.length} repo(s) could not be processed. See repo-admins.log for details.`);
      process.exitCode = 1;
    }
    logger.info('***** Finished *****');
  } catch (error) {
    console.error(`Error: ${error.message}`);
    logger.error({ err: error }, `Error: ${error.message}`);
    process.exitCode = 1;
  }
}

if (import.meta.main) {
  await main();
}
