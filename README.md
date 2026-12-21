<h1>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="icon/logos/dark/gnosis-horizontal-dark.svg">
    <img src="icon/logos/light/gnosis-horizontal-light.svg" alt="Gnosis" width="230">
  </picture>
</h1>

Gnosis is a desktop app for reviewing GitHub pull requests. I built it because I couldn't keep up with the PRs coming my way: we write code much faster than we used to, and reviewing it hasn't sped up. Gnosis collects the PRs that need me in one place and tells me what to do next. When a PR is big or unfamiliar, it explains the change in a sensible reading order, with the prose right next to the code it describes.

The name is Greek for knowledge that comes from understanding, not from looking. That's what I want from a review: to finish it knowing what changed and why.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="site/public/docs/screenshots/overview-dark.webp">
  <img src="site/public/docs/screenshots/overview-light.webp" alt="The Gnosis Overview. A briefing sentence says who is waiting on your replies and how many PRs wait on your review, can merge, or have conflicts. Below it, Next up lists five PRs with a Review or Reply button each, then a Waiting on you section grouped by author.">
</picture>

The full documentation is at [gnosis.to/docs](https://gnosis.to/docs/).

## What it does

Gnosis follows the order I review in: decide what needs me, understand the change, read the code, then act on it. Features marked (beta) are in the pre-releases so far; switch the update channel in Settings › Updates to get them.

### Triage

- **Overview and Review Queue.** The Overview opens with what needs you now: replies you owe, PRs waiting on your review, merges that are ready, failing checks and conflicts. The queue lists every PR you watch, with filters, sorting, grouping, saved views, stars, snooze and mute. Optional AI briefings summarize each PR, within daily limits you set. [Queue & Overview](https://gnosis.to/docs/queue-and-overview/)
- **Triage** (beta). Select **Triage** at the top of the sidebar, or press `g t`, to go through what needs you one PR at a time. The list of steps is beside the card for the selected one. Each card shows the briefing, the checks, what's new since you last looked and what blocks the merge. You can approve, request changes, reply, merge, snooze or skip from the keyboard. What you did stays marked until the next morning. [Queue & Overview](https://gnosis.to/docs/queue-and-overview/#work-through-your-prs-in-triage)
- **Stacks.** Gnosis finds chains of dependent PRs and treats each stack as one review, with its own overview, changes and merge plan. You can switch to a single PR of the stack at any time. [Stacks](https://gnosis.to/docs/stacks/)
- **Notifications and the menu bar.** Gnosis notifies you when a PR needs you. On macOS you can reply to a comment from the notification, and the menu bar icon shows your queue. [Notifications & menu bar](https://gnosis.to/docs/notifications-and-menu-bar/)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/readme/guided-session-dark.webp">
  <img src="docs/images/readme/guided-session-light.webp" alt="A guided session on the Overview, step 1 of 11. The card for PR #321 shows its briefing, a facts row with checks, waiting time and the changed file, a New to you section, a Blocking the merge section, and buttons for Approve, Request changes, Summary, Deep review, Snooze, Mute and Skip with their keys.">
</picture>

### Understand

- **Explanations.** When you ask for one, Claude Code or Codex writes a walkthrough of the PR: an overview with a section outline, then one section per idea, each with its prose beside the diff it explains. Sections can include diagrams and interactive explanations you step through. You choose the style, the model and the reasoning effort. [Explanations](https://gnosis.to/docs/explanations/)
- **Chat.** Ask about the whole PR, an explanation section, a file, or lines you select. The chat panel docks beside what you're reading. [Chat](https://gnosis.to/docs/chat/)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/readme/explanation-dark.webp">
  <img src="docs/images/readme/explanation-light.webp" alt="The Explanation tab of a three-PR stack. The Change overview paragraph sits beside an outline of three sections. Below it, the first section's prose is on the left and the diff of src/command-queue.ts is on the right, with an inline note under the changed lines.">
</picture>

### Inspect

- **Changes with code intelligence.** The file tree can show the functions and classes each file changes, and <kbd>v</kbd> walks you through the PR one symbol at a time. Breadcrumbs show where you are in the code, **Show whole function** expands a hunk to its function, moved code is found and counted once, and **Quiet** hides changes that only touch whitespace, formatting, comments or imports. [Code intelligence](https://gnosis.to/docs/code-intelligence/)
- **Conversation, Commits and Checks.** The Conversation tab has the PR description and one timeline of pushes, reviews and comments. Commits shows each commit's diff, and Checks shows CI runs with their logs. [Reviewing a PR](https://gnosis.to/docs/reviewing-a-pr/)
- **Open in your editor** (beta). Open a PR file at a line in VS Code, Cursor, Zed, a JetBrains IDE or a custom command, from a linked local clone.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="site/public/docs/screenshots/review-with-v-dark.webp">
  <img src="site/public/docs/screenshots/review-with-v-light.webp" alt="The Changes tab with Symbols on. The file tree lists each changed file with its changed functions nested under it and a viewed count such as 2/4. The diff shows each file as a card with Viewed and Viewed and next buttons.">
</picture>

### Act

- **Comments and reviews.** Comment on lines, reply to and resolve threads, keep drafts, and submit an approval, a change request or a comment to GitHub. Private local notes can be copied for your coding agent. [Comments & reviews](https://gnosis.to/docs/comments-and-reviews/)
- **Suggestions and quick edits** (beta). Write suggested changes and see them as diffs, or let chat draft one. If you can push to the branch, you can apply one suggestion or a batch as a single commit, or edit a file yourself and commit it after a confirmation.
- **Merge and PR actions.** Merge, update the branch, toggle draft and auto-merge, and edit reviewers, assignees, labels and the milestone. [Merging & PR actions](https://gnosis.to/docs/merging-and-pr-actions/)
- **Resolve conflicts.** Gnosis merges a conflict for you only when it can prove the result. Everything else waits for your decision, and nothing is pushed until you confirm. [Resolving conflicts](https://gnosis.to/docs/resolving-conflicts/)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="site/public/docs/screenshots/conflicts-dark.webp">
  <img src="site/public/docs/screenshots/conflicts-light.webp" alt="The Conflicts tab for src/retry.ts. Two conflicts are marked Decide, each showing the PR line and the main line, with Keep PR change, Keep main's change, Keep both and Edit buttons.">
</picture>

### Get around

Gnosis has tabs, back and forward, a command palette (<kbd>⌘K</kbd>) and keyboard shortcuts for most actions. `gnosis://` links and the **Open in Gnosis** browser extension for Chrome, Edge and Firefox open a PR from GitHub, a terminal or a script. See [Tabs & navigation](https://gnosis.to/docs/tabs-and-navigation/), [Keyboard shortcuts](https://gnosis.to/docs/keyboard-shortcuts/) and [Browser extension](https://gnosis.to/docs/browser-extension/).

## Install

On macOS, install with Homebrew:

```sh
brew tap oddur/gnosis
brew install --cask gnosis
```

Or download it from [GitHub Releases](https://github.com/oddur/gnosis/releases). The macOS build is for Apple silicon, and it's signed and notarized. Each release also has a Windows installer and Linux `.deb` and `.rpm` packages. Gnosis updates itself. To get pre-releases, change the update channel in Settings › Updates.

## Requirements

- **GitHub.** You can open a public PR or compare local Git revisions without a GitHub sign-in. To see a PR's changes and checks, private PRs and your review queue, sign in in the browser, with a device code, or with a personal access token.
- **Claude Code or Codex (optional).** Explanations, briefings and chat run through the [Claude Code](https://code.claude.com/docs/en/setup) or [Codex](https://developers.openai.com/codex/cli/) CLI on your computer, with that tool's own sign-in. Gnosis doesn't need an API key, and everything else works without these tools. Use Claude Code 2.1.293 or later (`claude update`) or Codex CLI 0.163.0 or later. The code and text an AI feature reads go to Anthropic or OpenAI. [What Gnosis sends](https://gnosis.to/docs/explanations/#what-gnosis-sends) lists what is sent. With Codex, Gnosis runs a read-only session: shell tools, apps, plugins, hooks and web search are off, and your CLI settings and project instructions aren't loaded. Web research, GitHub MCP and local project tools need Claude.

## Build from source

You need Node.js 24 or later (`engines` in package.json). The repository's devbox config provides it; see [CONTRIBUTING.md](CONTRIBUTING.md).

```sh
git clone https://github.com/oddur/gnosis.git
cd gnosis
npm ci
npm start                  # runs the app in development (downloads Mergiraf for the conflict resolver first)
npm run make               # builds a distributable in out/
```

## Contributing

[CONTRIBUTING.md](CONTRIBUTING.md) covers the development setup and the pre-commit hooks. [AGENTS.md](AGENTS.md) explains how tests run: the type check, lint and unit tests run locally, and the browser and performance suites run in CI.

## License

[MIT](LICENSE)
