---
name: bundle-repos-per-admin
description: Given a csv file containing repository and admin information, bundle the repositories per admin.
disable-model-invocation: true
argument-hint: Provide the path to the CSV file containing repository and admin information.
---
Create an Excel workbook that gives a repository-contact recipient one row and lists all repositories for that recipient.

## Inputs

- Required: the path to a CSV containing at least `repo`, `login`, and `email`.
- Optional: the output `.xlsx` path.
- The CSV may also contain `access` and `error`, as emitted by `utils/github/repo-admins`.

If the output path is omitted, write `<csv-directory>/<csv-basename>-per-admin.xlsx` (for example, `admins2.csv` becomes `admins2-per-admin.xlsx`). Do not overwrite an existing workbook without confirmation.

## Workbook format

Use the `Recipients` worksheet and these columns:

| Column | Contents |
|---|---|
| Email | Recipient email address |
| RepositoryURLs | Repository URLs, one URL per line |
| Status | Pending |


## Processing rules

- Read CSV values as UTF-8.
- Strip surrounding whitespace from `repo`, `login`, and `email`.
- Group by email address, ignoring case.
- Preserve the first email spelling used for a recipient, but perform grouping case-insensitively.
- Exclude rows whose `repo` or `email` is blank.
- Convert each repo name into `https://github.com/<repo>`.
- Remove duplicate repository URLs within a recipient.
- Sort recipient emails alphabetically and repository URLs alphabetically.
- Leave a missing or blank `email` out of `Recipients`; do not invent an email address.
- Report blank-email, missing-repo, or unreadable-repo rows in the terminal. If a CSV row has an `error`, include that error in the report.
- Do not perform GitHub API calls or modify GitHub resources.

## Implementation

Use spreadsheet or workbook capabilities when available. Read the CSV, perform the grouping logically, and write the resulting `.xlsx` file directly.

Do not default to returning CSV, a Markdown table, or instructions for manual spreadsheet creation. A script or programming language is only a fallback when no workbook creation capability is available. If a script is necessary, ask the user if they want to proceed; do not perform GitHub API calls.

## Validation

Before reporting success:

1. Reopen or inspect the generated workbook and verify the sheet name and headers.
2. Verify each recipient appears once, repository URLs contain no duplicates, and sorting is deterministic.
3. Reconcile counts: total recipient-repository assignments in the workbook should equal the unique `(email, repo)` pairs in valid CSV rows.
4. Report the output path, recipient count, repository-assignment count, and number of skipped rows.
