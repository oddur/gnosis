#!/usr/bin/env node
// Whether a commit already has a full Checks run: one that ran every browser shard on Linux, macOS and Windows and
// passed them all. A docs-only run passes with those jobs skipped, so it does not count.
//
//   node scripts/full-checks-run.mjs nightly <owner/repo> <sha> [<this run's id>]   # prints "skip" or "run"
//   node scripts/full-checks-run.mjs release <owner/repo> <sha>                      # exit 0 if a nightly run covers it
//
// The nightly Checks run (`changes` in .github/workflows/checks.yml) skips when main's head has a full passing push or
// nightly run, or a push or nightly run still in flight; anything it cannot read runs it. The release guard
// (.github/workflows/release.yml) accepts a passing nightly run on the tagged commit when it ran the full matrix.
import { execFileSync } from 'node:child_process';
import console from 'node:console';
import fs from 'node:fs';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

/** The events whose Checks runs run the full matrix on main. */
export const FULL_EVENTS = ['push', 'schedule'];
const IN_FLIGHT = ['queued', 'in_progress', 'waiting', 'pending', 'requested'];

/**
 * Whether a run's jobs ran the full matrix and passed it: at least one Linux, one macOS and one Windows browser job,
 * none of them limited to the OS-sensitive suites, and every browser job a success (not skipped, cancelled or failed).
 *
 * @param {{ name: string, conclusion: string | null }[]} jobs
 */
export function ranFullMatrix(jobs) {
  const browser = jobs.filter((job) => job.name.startsWith('Browser ('));
  const has = (prefix) => browser.some((job) => job.name.startsWith(prefix));
  return (
    has('Browser (shard ') &&
    has('Browser (macos-latest ') &&
    has('Browser (windows-latest ') &&
    browser.every((job) => job.conclusion === 'success' && !job.name.includes('OS-sensitive'))
  );
}

/**
 * The nightly run's verdict for main's head: 'skip' when a push or nightly run on it is in flight, or one passed with
 * the full matrix; otherwise 'run'.
 *
 * @param {{ id: number, event: string, status: string, conclusion: string | null }[]} runs the head's Checks runs
 * @param {(id: number) => { name: string, conclusion: string | null }[]} jobsOf a run's jobs, latest attempt
 * @param {number} [self] this run's id, which never counts
 * @returns {{ verdict: 'skip' | 'run', reason: string }}
 */
export function nightlyVerdict(runs, jobsOf, self) {
  const full = runs.filter((run) => FULL_EVENTS.includes(run.event) && run.id !== self);
  const flying = full.find((run) => IN_FLIGHT.includes(run.status));
  if (flying) return { verdict: 'skip', reason: `the ${flying.event} run ${flying.id} on main's head is still running` };
  const covering = full.find((run) => run.conclusion === 'success' && ranFullMatrix(jobsOf(run.id)));
  if (covering) return { verdict: 'skip', reason: `the ${covering.event} run ${covering.id} on main's head passed the full matrix` };
  return { verdict: 'run', reason: "main's head has no full passing push or nightly run" };
}

/** A GitHub API response through the gh CLI. */
function api(path) {
  return JSON.parse(execFileSync('gh', ['api', path], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] }));
}

function headRuns(repo, sha) {
  return /** @type {{ workflow_runs: { id: number, event: string, status: string, conclusion: string | null }[] }} */ (
    api(`repos/${repo}/actions/workflows/checks.yml/runs?head_sha=${sha}&per_page=50`)
  ).workflow_runs;
}

function jobsOf(repo) {
  return (id) =>
    /** @type {{ jobs: { name: string, conclusion: string | null }[] }} */ (
      api(`repos/${repo}/actions/runs/${id}/jobs?filter=latest&per_page=100`)
    ).jobs;
}

function main() {
  const [mode, repo, sha, self] = process.argv.slice(2);
  if (!repo || !sha) throw new Error('Usage: full-checks-run.mjs nightly|release <owner/repo> <sha> [<run id>]');
  if (mode === 'nightly') {
    try {
      const { verdict, reason } = nightlyVerdict(headRuns(repo, sha), jobsOf(repo), Number(self) || undefined);
      console.error(`Nightly: ${verdict}: ${reason}.`);
      console.log(verdict);
    } catch (error) {
      // Fail closed: what cannot be read runs the nightly.
      console.error(`Nightly: could not read main's head runs, so it runs: ${String(error)}`);
      console.log('run');
    }
    return;
  }
  if (mode === 'release') {
    const runs = headRuns(repo, sha).filter((run) => run.event === 'schedule' && run.conclusion === 'success');
    const covering = runs.find((run) => ranFullMatrix(jobsOf(repo)(run.id)));
    if (covering) console.log(`The nightly run ${covering.id} passed the full matrix on ${sha}.`);
    process.exitCode = covering ? 0 : 1;
    return;
  }
  throw new Error(`Unknown mode ${mode}`);
}

/** Whether node was asked to run this file, also through a symlinked path. */
function isMain() {
  try {
    return Boolean(process.argv[1]) && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isMain()) main();
