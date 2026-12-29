"""Report GitHub Actions CI/Release failures and job timeouts on main as deduplicated issues.

Uses only the Python standard library. Groups repeated failures by a deterministic
fingerprint stored in an HTML comment marker inside each open issue:
- Test failures (pytest / bun test) fingerprint on (workflow, job, sorted tests).
- Non-test failures or unavailable logs fingerprint on (workflow, job, failed steps).
- Annotated job timeouts in cancelled runs fingerprint on (workflow, job, timeout).
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import sys
import urllib.error
import urllib.parse
import urllib.request
from dataclasses import dataclass
from pathlib import Path
from typing import Any

LABEL_NAME = "ci-failure"
LABEL_COLOR = "d73a4a"
LABEL_DESCRIPTION = "Automated report for failed CI/Release runs on main"
MAX_TITLE_LEN = 200
MAX_LOG_LINES = 80
MAX_LOG_CHARS = 8000
MAX_LISTED_TESTS = 25

FINGERPRINT_RE = re.compile(r"<!--\s*ci-failure-fingerprint:\s*([0-9a-f]{16})\s*-->")
_ANSI_RE = re.compile(r"\x1b\[[0-?]*[ -/]*[@-~]")
_TIMESTAMP_RE = re.compile(r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z ?", re.MULTILINE)
_PYTEST_FAILED_RE = re.compile(r"^FAILED\s+(\S+\.py(?:::.+?)?)(?:\s+-\s+.*)?$")
_PYTEST_ERROR_RE = re.compile(r"^ERROR\s+(?:collecting\s+)?(\S+\.py(?:::.+?)?)(?:\s+-\s+.*)?$")
_BUN_FAIL_RE = re.compile(r"^\(fail\)\s+(.+?)(?:\s+\[\d+(?:\.\d+)?m?s\])?$")
_BUN_FAIL_REASON_RE = re.compile(r"^\s+\^ ")
_NEXT_LINK_RE = re.compile(r'<([^>]+)>;\s*rel="next"')
_BACKTICK_RUN_RE = re.compile(r"`+")
_ALLOWED_EVENTS = frozenset({"push", "workflow_dispatch"})
_DEFAULT_API_URL = "https://api.github.com"


@dataclass(frozen=True)
class RunContext:
    """Metadata of the failed workflow run, shared by every reported job."""

    repo: str
    workflow_name: str
    run_id: int | str
    run_attempt: int | str
    run_url: str
    head_sha: str
    commit_message: str
    actor: str

    @property
    def marker(self) -> str:
        return _run_marker(self.run_id, self.run_attempt)


@dataclass(frozen=True)
class JobFailure:
    """One failed job and the evidence from its log or timeout annotation."""

    job_name: str
    job_url: str
    failed_steps: list[str]
    failing_tests: list[str]
    log_excerpt: str
    fingerprint: str
    log_unavailable: bool = False
    timed_out: bool = False


def should_report_event(event: dict[str, Any]) -> tuple[bool, str]:
    """Return whether to inspect a workflow_run event for failures or timeouts."""
    workflow_run = event.get("workflow_run")
    if not isinstance(workflow_run, dict):
        return False, "Missing workflow_run payload."

    conclusion = workflow_run.get("conclusion")
    if conclusion not in ("failure", "cancelled"):
        return False, f"Ignoring conclusion {conclusion!r}."

    event_name = workflow_run.get("event")
    if event_name not in _ALLOWED_EVENTS:
        return False, f"Ignoring triggering event {event_name!r}."

    head_branch = workflow_run.get("head_branch")
    if head_branch != "main":
        return False, f"Ignoring branch {head_branch!r}."

    repo_name = (event.get("repository") or {}).get("full_name")
    head_repo_name = (workflow_run.get("head_repository") or {}).get("full_name")
    if not repo_name or not head_repo_name or head_repo_name != repo_name:
        return False, f"Ignoring run from repository {head_repo_name!r}."

    return True, f"Inspecting {workflow_run.get('name', 'workflow')} run on main."


def strip_log_noise(raw_log: str) -> str:
    """Remove UTF-8 BOM, CRLF endings, ANSI color codes, and Actions timestamps."""
    text = raw_log.lstrip("\ufeff").replace("\r\n", "\n").replace("\r", "\n")
    text = _ANSI_RE.sub("", text)
    text = _TIMESTAMP_RE.sub("", text)
    return text


def extract_failing_tests(clean_log: str) -> list[str]:
    """Extract sorted, deduplicated failing pytest and bun test identifiers."""
    found: set[str] = set()
    for raw_line in clean_log.splitlines():
        line = raw_line.strip()
        if not line:
            continue
        match = (
            _PYTEST_FAILED_RE.match(line)
            or _PYTEST_ERROR_RE.match(line)
            or _BUN_FAIL_RE.match(line)
        )
        if match:
            found.add(match.group(1).strip())
    return sorted(found)


def extract_error_excerpt(
    clean_log: str,
    *,
    max_lines: int = MAX_LOG_LINES,
    max_chars: int = MAX_LOG_CHARS,
) -> str:
    """Return an excerpt ending at bun's first failing test (with reason) or the failure marker."""
    lines = clean_log.splitlines()
    if not lines:
        return ""

    bun_fail_indices = [idx for idx, line in enumerate(lines) if _BUN_FAIL_RE.match(line.strip())]
    exit_code_indices = [
        idx for idx, line in enumerate(lines) if "##[error]Process completed with exit code" in line
    ]
    if bun_fail_indices:
        # bun keeps running the other tests after the first failure, so the assertion output
        # sits right before the first "(fail)" line, far from the final summary. Timeouts
        # print their reason on "^" lines right after it instead.
        end = bun_fail_indices[0] + 1
        while end < len(lines) and _BUN_FAIL_REASON_RE.match(lines[end]):
            end += 1
        lines = lines[:end]
    elif exit_code_indices:
        lines = lines[: exit_code_indices[-1] + 1]
    else:
        error_indices = [idx for idx, line in enumerate(lines) if "##[error]" in line]
        if error_indices:
            lines = lines[: error_indices[-1] + 1]

    selected = lines[-max_lines:] if max_lines > 0 else []
    excerpt = "\n".join(selected)
    if len(excerpt) > max_chars:
        excerpt = "... (truncated)\n" + excerpt[-max_chars:]
    return excerpt


def compute_fingerprint(
    workflow_name: str,
    job_name: str,
    failed_steps: list[str],
    failing_tests: list[str],
    *,
    timed_out: bool = False,
) -> str:
    """Compute a stable 16-hex SHA-256 fingerprint for a failure signature."""
    if timed_out:
        kind = "timeout"
        items = []
    elif failing_tests:
        kind = "tests"
        items = sorted(set(failing_tests))
    else:
        kind = "steps"
        items = sorted(set(failed_steps))

    payload = {
        "workflow": workflow_name,
        "job": job_name,
        "kind": kind,
        "items": items,
    }
    digest = hashlib.sha256(
        json.dumps(payload, sort_keys=True, separators=(",", ":")).encode("utf-8")
    ).hexdigest()
    return digest[:16]


def _longest_backtick_run(text: str) -> int:
    return max((len(match.group(0)) for match in _BACKTICK_RUN_RE.finditer(text)), default=0)


def markdown_code_block(text: str, language: str = "text") -> str:
    """Wrap text in a fenced code block safe against embedded backtick runs."""
    fence = "`" * max(3, _longest_backtick_run(text) + 1)
    return f"{fence}{language}\n{text}\n{fence}"


def markdown_inline_code(text: str) -> str:
    """Wrap single-line text in a code span safe against embedded backtick runs."""
    fence = "`" * (_longest_backtick_run(text) + 1)
    if text.startswith("`") or text.endswith("`"):
        # CommonMark strips one space from each side, so the content renders unchanged.
        text = f" {text} "
    return f"{fence}{text}{fence}"


def _run_marker(run_id: int | str, run_attempt: int | str) -> str:
    return f"<!-- ci-failure-run: {run_id}:{run_attempt} -->"


def _fingerprint_marker(fingerprint: str) -> str:
    return f"<!-- ci-failure-fingerprint: {fingerprint} -->"


def _format_commit_subject(commit_message: str) -> str:
    first_line = commit_message.splitlines()[0].strip() if commit_message else ""
    return first_line or "(no message)"


def _format_tests_section(failing_tests: list[str]) -> list[str]:
    if not failing_tests:
        return []
    lines = ["### Failing tests"]
    for test_id in failing_tests[:MAX_LISTED_TESTS]:
        lines.append(f"- {markdown_inline_code(test_id)}")
    remaining = len(failing_tests) - MAX_LISTED_TESTS
    if remaining > 0:
        lines.append(f"- ... and {remaining} more")
    lines.append("")
    return lines


def _format_excerpt_section(log_excerpt: str, log_unavailable: bool) -> list[str]:
    lines = ["### Error excerpt"]
    if log_unavailable:
        lines.append("_Job log unavailable; check the run link above._")
    elif log_excerpt:
        lines.append(markdown_code_block(log_excerpt, language="text"))
    else:
        lines.append("_No log output captured._")
    lines.append("")
    return lines


def build_issue_title(
    workflow_name: str,
    job_name: str,
    failing_tests: list[str],
    failed_steps: list[str],
    *,
    timed_out: bool = False,
) -> str:
    """Build a concise issue title capped at MAX_TITLE_LEN characters."""
    prefix = f"[{workflow_name}] {job_name}: "
    if timed_out:
        suffix = "job timeout"
    elif len(failing_tests) == 1:
        suffix = failing_tests[0]
    elif len(failing_tests) > 1:
        suffix = f"{len(failing_tests)} tests failed or errored ({failing_tests[0]}, ...)"
    elif failed_steps:
        suffix = f"step failed ({', '.join(failed_steps)})"
    else:
        suffix = "workflow failed"

    title = prefix + suffix
    if len(title) > MAX_TITLE_LEN:
        return title[: MAX_TITLE_LEN - 3] + "..."
    return title


def _format_details_lines(run: RunContext, failure: JobFailure) -> list[str]:
    short_sha = (run.head_sha or "")[:7]
    subject = markdown_inline_code(_format_commit_subject(run.commit_message))
    steps = failure.failed_steps
    steps_text = ", ".join(map(markdown_inline_code, steps)) if steps else "_none reported_"

    lines = [f"- **Run**: {run.run_url} (attempt {run.run_attempt})"]
    if failure.job_url and failure.job_url != run.run_url:
        lines.append(f"- **Job**: {failure.job_url}")
    lines.extend(
        [
            f"- **Commit**: `{short_sha}` — {subject}",
            f"- **Actor**: `{run.actor or 'unknown'}`",
            f"- **Failed steps**: {steps_text}",
        ]
    )
    return lines


def _format_evidence_lines(failure: JobFailure) -> list[str]:
    return [
        *_format_tests_section(failure.failing_tests),
        *_format_excerpt_section(failure.log_excerpt, failure.log_unavailable),
    ]


def build_issue_body(run: RunContext, failure: JobFailure) -> str:
    """Build the Markdown body for a newly created CI failure issue."""
    outcome = "timed out" if failure.timed_out else "failed"
    lines = [
        _fingerprint_marker(failure.fingerprint),
        run.marker,
        "",
        f"Workflow **{run.workflow_name}** {outcome} on `main` in job "
        f"**{markdown_inline_code(failure.job_name)}**.",
        "",
        *_format_details_lines(run, failure),
        f"- **Fingerprint**: `{failure.fingerprint}`",
        "",
        *_format_evidence_lines(failure),
        "_Subsequent failures on `main` with the same fingerprint will be added as comments "
        "until this issue is closed._",
    ]
    return "\n".join(lines)


def build_comment_body(run: RunContext, failure: JobFailure) -> str:
    """Build the Markdown comment body for a repeated failure matching an open issue."""
    kind = "timeout" if failure.timed_out else "failure"
    lines = [
        run.marker,
        "",
        f"This {kind} occurred again in **{run.workflow_name}** / "
        f"**{markdown_inline_code(failure.job_name)}** on `main`.",
        "",
        *_format_details_lines(run, failure),
        "",
        *_format_evidence_lines(failure),
    ]
    return "\n".join(lines).rstrip()


class _StripCrossHostAuthRedirectHandler(urllib.request.HTTPRedirectHandler):
    """Strip Authorization headers when following redirects to a different host."""

    def redirect_request(
        self,
        req: urllib.request.Request,
        fp: Any,
        code: int,
        msg: str,
        headers: Any,
        newurl: str,
    ) -> urllib.request.Request | None:
        redirected = super().redirect_request(req, fp, code, msg, headers, newurl)
        if redirected is None:
            return None
        original_host = urllib.parse.urlparse(req.full_url).netloc.lower()
        target_host = urllib.parse.urlparse(newurl).netloc.lower()
        if target_host != original_host:
            redirected.headers = {
                k: v for k, v in redirected.headers.items() if k.lower() != "authorization"
            }
            redirected.unredirected_hdrs = {
                k: v
                for k, v in redirected.unredirected_hdrs.items()
                if k.lower() != "authorization"
            }
        return redirected


class GitHubClient:
    """Minimal GitHub REST API client backed by urllib."""

    def __init__(self, token: str, *, api_url: str = _DEFAULT_API_URL) -> None:
        self._token = token
        self._api_url = api_url.rstrip("/")
        self._opener = urllib.request.build_opener(_StripCrossHostAuthRedirectHandler())

    def _headers(self, *, accept: str = "application/vnd.github+json") -> dict[str, str]:
        return {
            "Authorization": f"Bearer {self._token}",
            "Accept": accept,
            "X-GitHub-Api-Version": "2022-11-28",
            "User-Agent": "my-firefly-ci-failure-reporter",
        }

    def _request(
        self,
        method: str,
        url: str,
        *,
        payload: dict[str, Any] | None = None,
        accept: str = "application/vnd.github+json",
    ) -> tuple[bytes, dict[str, str]]:
        headers = self._headers(accept=accept)
        data = None
        if payload is not None:
            data = json.dumps(payload).encode("utf-8")
            headers["Content-Type"] = "application/json"
        req = urllib.request.Request(url, data=data, headers=headers, method=method)
        with self._opener.open(req, timeout=30) as response:
            body = response.read()
            resp_headers = {k.lower(): v for k, v in response.headers.items()}
            return body, resp_headers

    def _get_paginated(self, url: str, items_key: str | None = None) -> list[dict[str, Any]]:
        results: list[dict[str, Any]] = []
        next_url: str | None = url
        while next_url:
            body, headers = self._request("GET", next_url)
            data = json.loads(body.decode("utf-8"))
            if items_key is not None:
                results.extend(data.get(items_key, []))
            else:
                results.extend(data)
            match = _NEXT_LINK_RE.search(headers.get("link", ""))
            next_url = match.group(1) if match else None
        return results

    def list_run_jobs(
        self, repo: str, run_id: int | str, run_attempt: int | str | None
    ) -> list[dict[str, Any]]:
        if run_attempt:
            url = (
                f"{self._api_url}/repos/{repo}/actions/runs/{run_id}"
                f"/attempts/{run_attempt}/jobs?per_page=100"
            )
        else:
            url = f"{self._api_url}/repos/{repo}/actions/runs/{run_id}/jobs?per_page=100"
        return self._get_paginated(url, items_key="jobs")

    def list_check_run_annotations(self, repo: str, check_run_id: int) -> list[dict[str, Any]]:
        url = f"{self._api_url}/repos/{repo}/check-runs/{check_run_id}/annotations?per_page=100"
        return self._get_paginated(url)

    def get_job_log(self, repo: str, job_id: int | str) -> str | None:
        url = f"{self._api_url}/repos/{repo}/actions/jobs/{job_id}/logs"
        try:
            body, _ = self._request("GET", url, accept="application/vnd.github+json")
        except urllib.error.HTTPError as exc:
            if exc.code in (404, 410):
                return None
            raise
        return body.decode("utf-8", errors="replace")

    def list_open_issues(self, repo: str, label: str | None = None) -> list[dict[str, Any]]:
        query: dict[str, str] = {"state": "open", "per_page": "100"}
        if label:
            query["labels"] = label
        url = f"{self._api_url}/repos/{repo}/issues?{urllib.parse.urlencode(query)}"
        items = self._get_paginated(url)
        return [item for item in items if "pull_request" not in item]

    def list_issue_comments(self, repo: str, issue_number: int) -> list[dict[str, Any]]:
        url = f"{self._api_url}/repos/{repo}/issues/{issue_number}/comments?per_page=100"
        return self._get_paginated(url)

    def ensure_label(self, repo: str, name: str, color: str, description: str) -> None:
        """Make sure the label exists, raising if it cannot be read or created.

        Issues are looked up by this label, so an unlabeled issue would be invisible to the
        next run and every repeat failure would open a duplicate instead of a comment.
        """
        encoded = urllib.parse.quote(name, safe="")
        get_url = f"{self._api_url}/repos/{repo}/labels/{encoded}"
        try:
            self._request("GET", get_url)
            return
        except urllib.error.HTTPError as exc:
            if exc.code != 404:
                raise

        create_url = f"{self._api_url}/repos/{repo}/labels"
        try:
            self._request(
                "POST",
                create_url,
                payload={"name": name, "color": color, "description": description},
            )
        except urllib.error.HTTPError as exc:
            if exc.code == 422 and "already_exists" in exc.read().decode("utf-8", errors="replace"):
                return
            raise

    def create_issue(
        self, repo: str, title: str, body: str, labels: list[str]
    ) -> dict[str, Any]:
        url = f"{self._api_url}/repos/{repo}/issues"
        payload: dict[str, Any] = {"title": title, "body": body}
        if labels:
            payload["labels"] = labels
        raw, _ = self._request("POST", url, payload=payload)
        return json.loads(raw.decode("utf-8"))

    def create_comment(self, repo: str, issue_number: int, body: str) -> dict[str, Any]:
        url = f"{self._api_url}/repos/{repo}/issues/{issue_number}/comments"
        raw, _ = self._request("POST", url, payload={"body": body})
        return json.loads(raw.decode("utf-8"))


def _index_open_issues(issues: list[dict[str, Any]]) -> dict[str, dict[str, Any]]:
    indexed: dict[str, dict[str, Any]] = {}
    for issue in issues:
        match = FINGERPRINT_RE.search(issue.get("body") or "")
        if match and match.group(1) not in indexed:
            indexed[match.group(1)] = issue
    return indexed


def _issue_has_run_marker(client: Any, repo: str, issue: dict[str, Any], marker: str) -> bool:
    if marker in (issue.get("body") or ""):
        return True
    comments = client.list_issue_comments(repo, issue["number"])
    return any(marker in (comment.get("body") or "") for comment in comments)


def _run_context(event: dict[str, Any]) -> RunContext:
    repo = event["repository"]["full_name"]
    workflow_run = event["workflow_run"]
    run_id = workflow_run["id"]
    return RunContext(
        repo=repo,
        workflow_name=workflow_run.get("name") or "Workflow",
        run_id=run_id,
        run_attempt=workflow_run.get("run_attempt") or 1,
        run_url=workflow_run.get("html_url") or f"https://github.com/{repo}/actions/runs/{run_id}",
        head_sha=workflow_run.get("head_sha") or "",
        commit_message=(workflow_run.get("head_commit") or {}).get("message") or "",
        actor=(workflow_run.get("actor") or {}).get("login") or "unknown",
    )


def _analyze_job(client: Any, run: RunContext, job: dict[str, Any]) -> JobFailure:
    job_name = job.get("name") or "(unknown)"
    failed_steps = [
        step["name"]
        for step in (job.get("steps") or [])
        if step.get("conclusion") == "failure" and step.get("name")
    ]

    raw_log = client.get_job_log(run.repo, job["id"]) if job.get("id") is not None else None
    failing_tests: list[str] = []
    log_excerpt = ""
    if raw_log is not None:
        clean_log = strip_log_noise(raw_log)
        failing_tests = extract_failing_tests(clean_log)
        log_excerpt = extract_error_excerpt(clean_log)

    return JobFailure(
        job_name=job_name,
        job_url=job.get("html_url") or run.run_url,
        failed_steps=failed_steps,
        failing_tests=failing_tests,
        log_excerpt=log_excerpt,
        fingerprint=compute_fingerprint(run.workflow_name, job_name, failed_steps, failing_tests),
        log_unavailable=raw_log is None,
    )


def _timeout_failures(
    client: Any, run: RunContext, jobs: list[dict[str, Any]]
) -> list[JobFailure]:
    failures: list[JobFailure] = []
    for job in jobs:
        if job.get("conclusion") not in ("cancelled", "timed_out"):
            continue
        # Keep authenticated requests on the configured API host, not the supplied URL.
        check_run_id = int(job["check_run_url"].rsplit("/", 1)[-1])
        for annotation in client.list_check_run_annotations(run.repo, check_run_id):
            message = annotation.get("message") or ""
            if not message.startswith("The job has exceeded the maximum execution time"):
                continue
            job_name = job.get("name") or "(unknown)"
            failures.append(
                JobFailure(
                    job_name=job_name,
                    job_url=job.get("html_url") or run.run_url,
                    failed_steps=[],
                    failing_tests=[],
                    log_excerpt=message[:MAX_LOG_CHARS],
                    fingerprint=compute_fingerprint(
                        run.workflow_name, job_name, [], [], timed_out=True
                    ),
                    timed_out=True,
                )
            )
            break
    return failures


def _action(kind: str, failure: JobFailure, **details: Any) -> dict[str, Any]:
    return {"action": kind, "job": failure.job_name, "fingerprint": failure.fingerprint, **details}


def report_workflow_failure(
    event: dict[str, Any],
    client: Any,
    *,
    dry_run: bool = False,
) -> list[dict[str, Any]]:
    """Inspect a main workflow_run event and create or update issues for failures or timeouts."""
    should_report, reason = should_report_event(event)
    if not should_report:
        print(reason)
        return []

    run = _run_context(event)
    jobs = client.list_run_jobs(run.repo, run.run_id, run.run_attempt)
    if event["workflow_run"]["conclusion"] == "cancelled":
        failures = _timeout_failures(client, run, jobs)
        if not failures:
            print("Ignoring cancelled run without a job timeout annotation.")
            return []
    else:
        failed_jobs = [job for job in jobs if job.get("conclusion") == "failure"]
        if not failed_jobs:
            failed_jobs = [{"name": "(workflow)"}]
        failures = (_analyze_job(client, run, job) for job in failed_jobs)

    issues_by_fp = _index_open_issues(client.list_open_issues(run.repo, label=LABEL_NAME))
    label_ensured = False
    actions: list[dict[str, Any]] = []

    for failure in failures:
        existing_issue = issues_by_fp.get(failure.fingerprint)

        if existing_issue is not None:
            issue_number = existing_issue["number"]
            if _issue_has_run_marker(client, run.repo, existing_issue, run.marker):
                actions.append(_action("skipped", failure, issue_number=issue_number))
                continue

            if dry_run:
                actions.append(_action("dry-run-comment", failure, issue_number=issue_number))
                continue

            comment = client.create_comment(
                run.repo, issue_number, build_comment_body(run, failure)
            )
            actions.append(
                _action(
                    "commented",
                    failure,
                    issue_number=issue_number,
                    url=comment.get("html_url", ""),
                )
            )
            continue

        title = build_issue_title(
            run.workflow_name,
            failure.job_name,
            failure.failing_tests,
            failure.failed_steps,
            timed_out=failure.timed_out,
        )
        if dry_run:
            actions.append(_action("dry-run-create", failure, title=title))
            continue

        if not label_ensured:
            client.ensure_label(run.repo, LABEL_NAME, LABEL_COLOR, LABEL_DESCRIPTION)
            label_ensured = True
        issue = client.create_issue(
            run.repo, title, build_issue_body(run, failure), [LABEL_NAME]
        )
        issues_by_fp[failure.fingerprint] = issue
        actions.append(
            _action(
                "created",
                failure,
                issue_number=issue["number"],
                url=issue.get("html_url", ""),
            )
        )

    return actions


def main(argv: list[str] | None = None, *, client: Any = None) -> int:
    """CLI entrypoint for reporting workflow failures and job timeouts."""
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--event", required=True, help="Path to the GitHub event JSON payload.")
    parser.add_argument(
        "--dry-run",
        action="store_true",
        help="Compute actions without creating labels, issues, or comments.",
    )
    args = parser.parse_args(argv)

    event_path = Path(args.event)
    event = json.loads(event_path.read_text(encoding="utf-8"))

    if client is None:
        token = os.environ.get("GH_TOKEN") or os.environ.get("GITHUB_TOKEN")
        if not token:
            print("ERROR: GH_TOKEN or GITHUB_TOKEN must be set.", file=sys.stderr)
            return 1
        api_url = os.environ.get("GITHUB_API_URL", _DEFAULT_API_URL)
        client = GitHubClient(token, api_url=api_url)

    actions = report_workflow_failure(event, client, dry_run=args.dry_run)
    for item in actions:
        print(
            f"{item['action']}: job={item['job']} fingerprint={item['fingerprint']}"
            + (f" issue=#{item['issue_number']}" if "issue_number" in item else "")
            + (f" url={item['url']}" if item.get("url") else "")
            + (f" title={item['title']!r}" if item.get("title") else "")
        )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
