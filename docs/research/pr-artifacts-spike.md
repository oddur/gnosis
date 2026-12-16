# Pull request artifacts: spike findings

GitHub released pull request artifacts as a public preview on 2026-12-15. This page records what the API did when I tried it on 2026-12-16, on the testbench draft PR oddur/gnosis#841. Gnosis uses these findings to show artifacts in Checks (read-only).

Docs: [REST endpoints](https://docs.github.com/en/rest/pulls/artifacts) and [reference](https://docs.github.com/en/pull-requests/reference/pull-request-artifacts).

## Summary

- The API works with the signed-in user's classic token (`repo` scope). The preview was on for this account.
- An artifact is Markdown (`generic`) or HTML (`embedded_html`). Its body is a string in the JSON.
- The list endpoint returns the full body of each artifact. Gnosis does not need the detail endpoint to show them.
- Each write adds a version. The detail endpoint returns the versions, newest first.
- By default, the list returns only artifacts for the current head commit, plus artifacts with no commit. Use `commit_oid=all` to get every artifact.
- GitHub does not check `commit_oid`. A SHA that is not in the repository is accepted.
- I found no hard size limit up to 5 MB. Bodies of about 3.5 MB and more gave `503 Artifact storage is temporarily unavailable`, but GitHub stored them.

## Endpoints

All requests send `X-GitHub-Api-Version: 2026-03-10`. Requests without the header (version `2022-11-28` selected) also worked.

| Request | Path identifier | Result |
| --- | --- | --- |
| `GET …/pulls/{n}/artifacts` | – | 200, a JSON array. Paged with `page` and `per_page` (max 100) and a `Link` header. |
| `GET …/pulls/{n}/artifacts/{number}` | number only | 200, `{ artifact, versions, has_next_page }`. A name gives 404. |
| `PUT …/pulls/{n}/artifacts/{name}` | name only | 201 when created, 200 when updated. A number gives 422. |
| `PATCH …/pulls/{n}/artifacts/{number or name}` | both | 200. Adds a version. Omitted fields keep their old value. |
| `DELETE …/pulls/{n}/artifacts/{number or name}` | both | 204. |

### The `commit_oid` query on the list

| Value | Result |
| --- | --- |
| omitted or `current` | The newest version for the head commit, else the newest version with no commit. Artifacts with neither are left out. |
| a full SHA | The same rule for that commit. |
| `all` | The newest version of every artifact, whatever its commit. |
| anything else | 422, with the pattern `^(current|all|[0-9a-f]{40}(?:[0-9a-f]{24})?)$`. |

### Response shapes

A list item, and the `artifact` field of the detail response:

```json
{
  "id": 429436,
  "number": 1,
  "type": "generic",
  "name": "spike-markdown-pinned",
  "body": "# Spike artifact one\n…",
  "commit_oid": "7dad9f07a9de34f2e678569bebe11c0adde14aee",
  "creator": { "login": "oddur", "id": 1440846 },
  "updated_by_actor": { "login": "oddur", "id": 1440846 },
  "created_at": "2026-12-16T11:23:19Z",
  "updated_at": "2026-12-16T11:24:15Z"
}
```

- `commit_oid` is `null` for an artifact with no commit.
- In the list, both timestamps describe the selected version, not the artifact. After a PATCH, `created_at` was the time of the PATCH.
- There is no `html_url`. The PR's Artifacts tab is `https://github.com/{o}/{r}/pull/{n}/artifacts`. Each artifact has its own page at `…/pull/{n}/artifacts/{number}`. Numbers can have gaps. Without a session, github.com redirects these URLs to the PR page.
- The creator can be a bot, for example `Copilot` or `github-actions[bot]`.
- A detail `versions` item is `{ version, name, body, commit_oid, actor, created_at }`.

A real list response is in `tests/fixtures/pr-artifacts-list.json`.

### Errors

| Case | Status and message |
| --- | --- |
| No token, public repository | 401 |
| PR does not exist | 404 |
| Unknown `type` | 422 `` `pdf` is not a possible value `` |
| Empty `body` | 422 `At least 1 character is allowed` |
| PUT with a number as the name | 422 `Artifacts can only be created or replaced by name` |
| PUT to an HTML artifact without `type` | 409 `artifact type cannot change` |
| Large body or large read | 503 `Artifact storage is temporarily unavailable` |

I could not test a user without the preview. I expect 404, as the brief said. Gnosis treats 404 as "hide the feature".

## Behaviour

### Names

- A name can contain spaces (`spike with space` worked). The docs allow letters, numbers, combining marks, spaces, periods, hyphens and underscores, up to 231 characters.
- Names belong to their creator. Two users can each have an artifact with the same name on one PR. Then PATCH or DELETE by name returns 409. By number is always safe.

### Versioning

I sent PUT twice with the same name. The second call returned 200, with the same `number` and a new `updated_at`. The detail response then had versions 2 and 1, newest first. Each PATCH also added a version.

### Commit pinning after a push

1. I pinned two artifacts to the first commit (`b9ac4f8`) and left one with no commit.
2. I pushed a second commit (`7dad9f0`).
3. The default list then returned only the artifact with no commit. The pinned artifacts were hidden, not marked.
4. `commit_oid=all` and `commit_oid=b9ac4f8…` returned all three.
5. A PATCH with only `commit_oid: 7dad9f0…` moved one artifact to the new head. The default list then returned it again.

So a reader that wants to show stale artifacts must ask for `commit_oid=all` and compare each `commit_oid` with the head itself. Gnosis does that.

GitHub accepted a PUT with `commit_oid` of forty zeros. It does not check that the commit exists or is in the PR.

## Size

The brief said to try 1 MB, 5 MB and 20 MB, and to stop at the first failure.

| Body | Status |
| --- | --- |
| 1 MB | 201 |
| 5 MB | 503 (stop) |

Then I tried sizes between them to find where the failure starts:

| Body | Status |
| --- | --- |
| 2 MB | 200 |
| 3 MB | 200 |
| 3.5 MB, 3.9 MB, 4 MB | 503 |

The 503 did not mean that the write failed. The version history had all eight versions, including the 5 MB one. Reads of large artifacts also failed with 503 about half the time: a detail read with two large versions on a page failed every time. A read with `per_page=1` worked after one to three tries.

I did not try 20 MB. I deleted the size artifact after the test.

Lessons for a writer (later steps):

- Keep each body well under 3 MB.
- After a 503 on a write, read the artifact before you write again. The write may have been stored.
- Read versions one per page when the bodies are large.

## Not tested, open questions

- **Other users.** I have one account. I could not check if a user without the preview, or a reader without write access, can see artifacts.
- **The HTML sandbox on github.com.** The API does not say how GitHub shows HTML. See the checklist below.
- **Retention.** The docs say "newest retained version". I did not find how long versions are kept.
- **Rate limits for writes.** The docs list 429 for throttled writes. I did not hit it.
- **Webhooks or events.** I did not find an event for a new artifact. Gnosis reads again after a push or a refresh.
- **GraphQL.** There is no GraphQL field. Each PR needs one REST call (or more pages).

## What the GitHub UI does

The user checked #841 in the browser on 2026-12-16:

- Each artifact has a commit chip: **Current commit**, **Outdated** (with "N commits behind" in the detail header) or **No associated commit**. Gnosis uses the same three labels. It does not count the commits behind yet.
- Outdated artifacts are marked, not hidden.
- Markdown artifacts render Mermaid diagrams.
- The HTML preview shows the static page only. Scripts do not run, so the WebCrypto lines never appeared.

Gnosis differs on the last point: its preview runs scripts, in a frame with no network or app access. It opens HTML on Source, as GitHub does.

## The HTML frame in Gnosis

- The frame is `sandbox="allow-scripts"` from `srcdoc`, with an opaque origin, and a CSP that blocks every fetch.
- CSP does not cover WebRTC. Chromium 146 ignores the CSP `webrtc` directive ("Unrecognized"). A probe showed a page could gather ICE candidates under the CSP alone.
- A first script removes the WebRTC constructors. A frame nested in the page gets a fresh window with them back, and Electron fires no `will-frame-navigate` for `srcdoc` frames, so the main process cannot stop it. The script removes any inner frame before it loads. If it cannot find the frame (a closed shadow root), it clears the page.
- Session `webRequest` hooks never see WebRTC traffic. As a backstop, the main window uses `setWebRTCIPHandlingPolicy('disable_non_proxied_udp')`. With it, a probe page gathered no ICE candidates. Gnosis uses no WebRTC itself.

## Check in the GitHub UI

The checklist I gave for the UI check: Open https://github.com/oddur/gnosis/pull/841 and the **Artifacts** tab.

1. Are there three artifacts: `spike-markdown-pinned`, `spike-markdown-unpinned` and `spike-html`?
2. Does `spike-markdown-pinned` show the heading, the list, the code block and a drawn Mermaid diagram (not Mermaid source)?
3. Does the tab show which commit each artifact belongs to? Is the pinned artifact marked as old or hidden for the new head?
4. Open `spike-html`. Does the page show "SCRIPT RAN at …"? If it shows only "Static text", scripts do not run.
5. Does it show "crypto.subtle: present" and "AES-GCM: round trip ok"?
6. What do the lines "origin: …", "localStorage: …" and "fetch to api.github.com: …" say? They show how strict the sandbox is.
7. Does each artifact have its own URL? If so, what is its form?
8. Optional: does a second account without the preview see the tab?
