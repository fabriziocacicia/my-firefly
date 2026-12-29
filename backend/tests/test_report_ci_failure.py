from __future__ import annotations

import io
import json
import sys
import urllib.error
import urllib.request
from pathlib import Path

import pytest

SCRIPTS = Path(__file__).resolve().parents[2] / "scripts"
if str(SCRIPTS) not in sys.path:
    sys.path.insert(0, str(SCRIPTS))

import report_ci_failure as rcf  # noqa: E402


def make_event(
    *,
    workflow: str = "CI",
    event_name: str = "push",
    conclusion: str = "failure",
    head_branch: str = "main",
    repo: str = "owner/my-firefly",
    head_repo: str | None = "owner/my-firefly",
    run_id: int = 101,
    run_attempt: int = 1,
    head_sha: str = "abc1234567890def",
    commit_message: str = "fix(api): handle empty payload",
    actor: str = "octocat",
) -> dict:
    head_repository = {"full_name": head_repo} if head_repo is not None else None
    return {
        "action": "completed",
        "repository": {"full_name": repo},
        "workflow_run": {
            "id": run_id,
            "run_attempt": run_attempt,
            "name": workflow,
            "event": event_name,
            "conclusion": conclusion,
            "head_branch": head_branch,
            "head_sha": head_sha,
            "html_url": f"https://github.com/{repo}/actions/runs/{run_id}",
            "head_repository": head_repository,
            "head_commit": {"message": commit_message},
            "actor": {"login": actor},
        },
    }


def make_job(
    *,
    job_id: int = 1,
    name: str = "backend",
    conclusion: str = "failure",
    failed_steps: list[str] | None = None,
) -> dict:
    steps = [
        {"name": "Checkout", "conclusion": "success"},
        *[
            {"name": step_name, "conclusion": "failure"}
            for step_name in (failed_steps if failed_steps is not None else ["Run uv run pytest"])
        ],
    ]
    return {
        "id": job_id,
        "name": name,
        "conclusion": conclusion,
        "check_run_url": f"https://api.github.com/repos/owner/my-firefly/check-runs/{job_id}",
        "html_url": f"https://github.com/owner/my-firefly/actions/runs/101/job/{job_id}",
        "steps": steps,
    }


class FakeGitHubClient:
    def __init__(
        self,
        *,
        jobs_by_run: dict[tuple[int, int], list[dict]] | None = None,
        logs_by_job: dict[int, str | None] | None = None,
        annotations_by_check: dict[int, list[dict]] | None = None,
        open_issues: list[dict] | None = None,
        comments_by_issue: dict[int, list[dict]] | None = None,
        label_error: Exception | None = None,
    ) -> None:
        self.jobs_by_run = jobs_by_run or {}
        self.logs_by_job = logs_by_job or {}
        self.annotations_by_check = annotations_by_check or {}
        self.open_issues = list(open_issues or [])
        self.comments_by_issue = {k: list(v) for k, v in (comments_by_issue or {}).items()}
        self.label_error = label_error
        self.ensured_labels: list[tuple[str, str, str, str]] = []
        self.created_issues: list[dict] = []
        self.created_comments: list[dict] = []
        self._next_issue_number = max((i["number"] for i in self.open_issues), default=0) + 1

    def list_run_jobs(self, repo: str, run_id: int, run_attempt: int | None) -> list[dict]:
        return list(self.jobs_by_run.get((run_id, run_attempt or 1), []))

    def get_job_log(self, repo: str, job_id: int) -> str | None:
        return self.logs_by_job.get(job_id)

    def list_check_run_annotations(self, repo: str, check_run_id: int) -> list[dict]:
        return self.annotations_by_check[check_run_id]

    def list_open_issues(self, repo: str, label: str | None = None) -> list[dict]:
        if label is None:
            return list(self.open_issues)
        return [
            issue
            for issue in self.open_issues
            if any(
                (lbl["name"] if isinstance(lbl, dict) else lbl) == label
                for lbl in issue.get("labels", [])
            )
        ]

    def list_issue_comments(self, repo: str, issue_number: int) -> list[dict]:
        return list(self.comments_by_issue.get(issue_number, []))

    def ensure_label(self, repo: str, name: str, color: str, description: str) -> None:
        self.ensured_labels.append((repo, name, color, description))
        if self.label_error is not None:
            raise self.label_error

    def create_issue(self, repo: str, title: str, body: str, labels: list[str]) -> dict:
        issue = {
            "number": self._next_issue_number,
            "title": title,
            "body": body,
            "labels": list(labels),
            "html_url": f"https://github.com/{repo}/issues/{self._next_issue_number}",
        }
        self._next_issue_number += 1
        self.open_issues.append(issue)
        self.created_issues.append(issue)
        return issue

    def create_comment(self, repo: str, issue_number: int, body: str) -> dict:
        comment = {
            "id": len(self.created_comments) + 1,
            "body": body,
            "html_url": f"https://github.com/{repo}/issues/{issue_number}#issuecomment-1",
        }
        self.comments_by_issue.setdefault(issue_number, []).append(comment)
        self.created_comments.append({"issue_number": issue_number, **comment})
        return comment


# ---------------------------------------------------------------------------
# Event filtering
# ---------------------------------------------------------------------------


def test_should_report_event_accepts_ci_push_failure_on_main() -> None:
    ok, reason = rcf.should_report_event(make_event(workflow="CI", event_name="push"))
    assert ok is True
    assert reason


def test_should_report_event_accepts_release_dispatch_failure_on_main() -> None:
    ok, _ = rcf.should_report_event(make_event(workflow="Release", event_name="workflow_dispatch"))
    assert ok is True


@pytest.mark.parametrize("conclusion", ["success", "skipped", "neutral", None])
def test_should_report_event_rejects_unrelated_conclusions(conclusion: str | None) -> None:
    event = make_event()
    event["workflow_run"]["conclusion"] = conclusion
    ok, _ = rcf.should_report_event(event)
    assert ok is False


@pytest.mark.parametrize("conclusion", ["failure", "cancelled"])
def test_should_report_event_rejects_pull_request_even_targeting_main(conclusion: str) -> None:
    ok, _ = rcf.should_report_event(make_event(event_name="pull_request", conclusion=conclusion))
    assert ok is False


@pytest.mark.parametrize("conclusion", ["failure", "cancelled"])
def test_should_report_event_rejects_fork_repository(conclusion: str) -> None:
    event = make_event(head_repo="fork-owner/my-firefly", conclusion=conclusion)
    ok, _ = rcf.should_report_event(event)
    assert ok is False


def test_should_report_event_rejects_missing_head_repository() -> None:
    ok, _ = rcf.should_report_event(make_event(head_repo=None))
    assert ok is False


@pytest.mark.parametrize("conclusion", ["failure", "cancelled"])
def test_should_report_event_rejects_non_main_branch(conclusion: str) -> None:
    ok, _ = rcf.should_report_event(make_event(head_branch="feat/something", conclusion=conclusion))
    assert ok is False


# ---------------------------------------------------------------------------
# Log cleaning, failing test extraction, and excerpts
# ---------------------------------------------------------------------------


def test_strip_log_noise_removes_bom_timestamps_and_ansi() -> None:
    raw = (
        "\ufeff2026-12-28T22:00:00.1234567Z \x1b[31mFAILED tests/test_a.py::test_one\x1b[0m\n"
        "2026-12-28T22:00:01.0000000Z plain line\n"
    )
    cleaned = rcf.strip_log_noise(raw)
    assert cleaned == "FAILED tests/test_a.py::test_one\nplain line\n"


def test_extract_failing_tests_handles_pytest_and_bun_and_deduplicates() -> None:
    clean = "\n".join(
        [
            "ERROR: app.service: failed to connect to db",
            "ERROR collecting tests/test_broken.py - ImportError: missing dep",
            "ERROR tests/test_setup.py::test_db - RuntimeError: boom",
            "FAILED tests/test_a.py::test_fn[a b] - AssertionError: 1 != 2",
            "FAILED tests/test_a.py::test_fn[a b]",
            "FAILED tests/test_b.py::test_other - ValueError: bad",
            "(fail) PortalSelect > handles Enter key [12.34ms]",
            "(fail) PortalSelect > handles Enter key [45.00ms]",
            "(fail) Navbar > renders links [1.2s]",
        ]
    )
    assert rcf.extract_failing_tests(clean) == sorted(
        [
            "PortalSelect > handles Enter key",
            "Navbar > renders links",
            "tests/test_a.py::test_fn[a b]",
            "tests/test_b.py::test_other",
            "tests/test_broken.py",
            "tests/test_setup.py::test_db",
        ]
    )


def test_extract_error_excerpt_excludes_post_steps_after_exit_code_error() -> None:
    lines = [
        "step start",
        "AssertionError: expected 2 to equal 1",
        "##[error]Process completed with exit code 1.",
        "Post job cleanup.",
        "Post Run actions/checkout@v7",
        "Complete job",
    ]
    excerpt = rcf.extract_error_excerpt("\n".join(lines))
    assert "AssertionError: expected 2 to equal 1" in excerpt
    assert "##[error]Process completed with exit code 1." in excerpt
    assert "Post Run actions/checkout" not in excerpt
    assert "Complete job" not in excerpt


def test_extract_error_excerpt_uses_last_generic_error_marker_when_no_exit_code() -> None:
    lines = [
        "build starting",
        "##[error]Version mismatch detected",
        "Cleaning up orphan processes",
    ]
    excerpt = rcf.extract_error_excerpt("\n".join(lines))
    assert "##[error]Version mismatch detected" in excerpt
    assert "Cleaning up orphan processes" not in excerpt


def test_extract_error_excerpt_falls_back_to_tail_and_respects_limits() -> None:
    lines = [f"line-{i:03d}" for i in range(100)]
    excerpt = rcf.extract_error_excerpt("\n".join(lines), max_lines=5, max_chars=8000)
    assert excerpt.splitlines() == [f"line-{i:03d}" for i in range(95, 100)]

    long_excerpt = rcf.extract_error_excerpt("x" * 200, max_lines=10, max_chars=50)
    assert long_excerpt.startswith("... (truncated)\n")
    assert len(long_excerpt) <= 50 + len("... (truncated)\n")


def test_extract_error_excerpt_for_bun_ends_at_first_failing_test() -> None:
    # bun prints the assertion right before the inline "(fail)" line, then keeps running the
    # remaining tests and only repeats the "(fail)" names in its final summary.
    lines = [
        "bun test v1.3.0",
        "error: expect(received).toContain(expected)",
        'Expected to contain: "valueOf"',
        "(fail) Suite > broken [5.27ms]",
        *[f"(pass) Suite > ok {i} [1.00ms]" for i in range(50)],
        "1 tests failed:",
        "(fail) Suite > broken [5.27ms]",
        " 50 pass",
        " 1 fail",
        "##[error]Process completed with exit code 1.",
    ]
    excerpt = rcf.extract_error_excerpt("\n".join(lines), max_lines=10)
    assert 'Expected to contain: "valueOf"' in excerpt
    assert excerpt.splitlines()[-1] == "(fail) Suite > broken [5.27ms]"
    assert "(pass)" not in excerpt


def test_extract_error_excerpt_for_bun_keeps_reason_printed_after_failing_test() -> None:
    # Timeouts and unexpectedly passing test.failing tests explain themselves on "^" lines
    # printed right after the "(fail)" line.
    lines = [
        "(fail) Suite > slow [5001.00ms]",
        "  ^ this test timed out after 5000ms.",
        "(pass) Suite > ok [1.00ms]",
        "##[error]Process completed with exit code 1.",
    ]
    excerpt = rcf.extract_error_excerpt("\n".join(lines))
    assert excerpt.splitlines()[-2:] == lines[:2]


# ---------------------------------------------------------------------------
# Fingerprinting
# ---------------------------------------------------------------------------


def test_compute_fingerprint_is_order_independent_and_16_hex() -> None:
    fp1 = rcf.compute_fingerprint(
        "CI",
        "backend",
        ["Run pytest"],
        ["tests/test_b.py::test_2", "tests/test_a.py::test_1"],
    )
    fp2 = rcf.compute_fingerprint(
        "CI",
        "backend",
        ["Run pytest"],
        ["tests/test_a.py::test_1", "tests/test_b.py::test_2"],
    )
    assert len(fp1) == 16
    assert all(ch in "0123456789abcdef" for ch in fp1)
    assert fp1 == fp2


def test_compute_fingerprint_distinguishes_different_tests_and_steps() -> None:
    fp_test_a = rcf.compute_fingerprint("CI", "backend", ["pytest"], ["tests/test_a.py::test_1"])
    fp_test_b = rcf.compute_fingerprint("CI", "backend", ["pytest"], ["tests/test_b.py::test_2"])
    assert fp_test_a != fp_test_b

    fp_step_a = rcf.compute_fingerprint("CI", "docker-build", ["Build backend"], [])
    fp_step_b = rcf.compute_fingerprint("CI", "docker-build", ["Build frontend"], [])
    assert fp_step_a != fp_step_b


def test_bun_test_timing_changes_do_not_change_fingerprint() -> None:
    tests_run_1 = rcf.extract_failing_tests("(fail) App > renders home [10.5ms]\n")
    tests_run_2 = rcf.extract_failing_tests("(fail) App > renders home [99.1ms]\n")
    assert rcf.compute_fingerprint("CI", "frontend", ["bun test"], tests_run_1) == (
        rcf.compute_fingerprint("CI", "frontend", ["bun test"], tests_run_2)
    )


# ---------------------------------------------------------------------------
# Markdown safety and formatting
# ---------------------------------------------------------------------------


def test_markdown_code_block_expands_fence_for_embedded_backticks() -> None:
    text = "before\n```python\nprint(1)\n```\nafter"
    block = rcf.markdown_code_block(text, language="text")
    assert block.startswith("````text\n")
    assert block.endswith("\n````")
    assert text in block


def test_build_issue_title_and_body_markers_and_length_cap() -> None:
    long_test = "tests/test_very_long.py::" + "x" * 250
    title_one = rcf.build_issue_title("CI", "backend", [long_test], ["pytest"])
    assert len(title_one) <= rcf.MAX_TITLE_LEN

    title_many = rcf.build_issue_title(
        "CI", "backend", ["tests/a.py::t1", "tests/b.py::t2", "tests/c.py::t3"], ["pytest"]
    )
    # pytest ERROR entries (collection or fixture errors) are counted too, not only failures.
    assert title_many == "[CI] backend: 3 tests failed or errored (tests/a.py::t1, ...)"

    title_step = rcf.build_issue_title("CI", "docker-build", [], ["Build backend image"])
    assert "Build backend image" in title_step

    run = rcf.RunContext(
        repo="owner/my-firefly",
        workflow_name="CI",
        run_id=101,
        run_attempt=2,
        run_url="https://github.com/owner/my-firefly/actions/runs/101",
        head_sha="abc1234567890",
        commit_message="fix: something\n\nmore detail",
        actor="octocat",
    )
    failure = rcf.JobFailure(
        job_name="backend",
        job_url="https://github.com/owner/my-firefly/actions/runs/101/job/1",
        failed_steps=["Run pytest"],
        failing_tests=["tests/test_a.py::test_1"],
        log_excerpt="FAILED tests/test_a.py::test_1",
        fingerprint="0123456789abcdef",
    )
    body = rcf.build_issue_body(run, failure)
    assert "<!-- ci-failure-fingerprint: 0123456789abcdef -->" in body
    assert "<!-- ci-failure-run: 101:2 -->" in body
    assert "fix: something" in body


def test_report_bodies_keep_untrusted_text_inside_code_spans() -> None:
    # Commit subjects, step names and test names are untrusted: outside a code span an
    # @mention would ping someone, and a stray backtick would break the surrounding markup.
    client = FakeGitHubClient(
        jobs_by_run={
            (101, 1): [make_job(job_id=10, name="frontend", failed_steps=["Run `bun test`"])],
            (102, 1): [make_job(job_id=20, name="frontend", failed_steps=["Run `bun test`"])],
        },
        logs_by_job={
            job_id: "(fail) App > `loads` [5.00ms]\n##[error]Process completed with exit code 1."
            for job_id in (10, 20)
        },
    )
    rcf.report_workflow_failure(make_event(run_id=101, commit_message="fix: thanks @someone"), client)
    rcf.report_workflow_failure(make_event(run_id=102, commit_message="fix: thanks @someone"), client)

    for body in (client.created_issues[0]["body"], client.created_comments[0]["body"]):
        assert "— `fix: thanks @someone`" in body
        assert "**Failed steps**: `` Run `bun test` ``" in body
        assert "- `` App > `loads` ``" in body


# ---------------------------------------------------------------------------
# Orchestration
# ---------------------------------------------------------------------------


def test_report_creates_issue_with_label_on_first_failure() -> None:
    client = FakeGitHubClient(
        jobs_by_run={(101, 1): [make_job(job_id=10, name="backend")]},
        logs_by_job={
            10: "FAILED tests/test_a.py::test_one - AssertionError\n##[error]Process completed with exit code 1."
        },
    )
    actions = rcf.report_workflow_failure(make_event(run_id=101, run_attempt=1), client)
    assert len(actions) == 1
    assert actions[0]["action"] == "created"
    assert len(client.ensured_labels) == 1
    assert len(client.created_issues) == 1
    assert client.created_issues[0]["labels"] == [rcf.LABEL_NAME]


def test_report_comments_on_existing_open_issue_for_same_fingerprint() -> None:
    log = "FAILED tests/test_a.py::test_one - AssertionError\n##[error]Process completed with exit code 1."
    client = FakeGitHubClient(
        jobs_by_run={
            (101, 1): [make_job(job_id=10, name="backend")],
            (102, 1): [make_job(job_id=20, name="backend")],
        },
        logs_by_job={10: log, 20: log},
    )
    rcf.report_workflow_failure(make_event(run_id=101, head_sha="1111111111"), client)
    actions = rcf.report_workflow_failure(make_event(run_id=102, head_sha="2222222222"), client)

    assert len(client.created_issues) == 1
    assert len(client.created_comments) == 1
    assert actions[0]["action"] == "commented"
    assert "<!-- ci-failure-run: 102:1 -->" in client.created_comments[0]["body"]


def test_report_creates_separate_issue_for_different_failing_test() -> None:
    client = FakeGitHubClient(
        jobs_by_run={
            (101, 1): [make_job(job_id=10, name="backend")],
            (102, 1): [make_job(job_id=20, name="backend")],
        },
        logs_by_job={
            10: "FAILED tests/test_a.py::test_one\n##[error]Process completed with exit code 1.",
            20: "FAILED tests/test_b.py::test_two\n##[error]Process completed with exit code 1.",
        },
    )
    rcf.report_workflow_failure(make_event(run_id=101), client)
    rcf.report_workflow_failure(make_event(run_id=102), client)

    assert len(client.created_issues) == 2
    assert len(client.created_comments) == 0


def test_report_handles_multiple_failed_jobs_in_same_run() -> None:
    client = FakeGitHubClient(
        jobs_by_run={
            (101, 1): [
                make_job(job_id=10, name="backend", failed_steps=["uv run pytest"]),
                make_job(job_id=11, name="frontend", failed_steps=["bun test"]),
                make_job(job_id=12, name="version-sync", conclusion="success", failed_steps=[]),
            ]
        },
        logs_by_job={
            10: "FAILED tests/test_a.py::test_one\n##[error]Process completed with exit code 1.",
            11: "(fail) App > loads [5ms]\n##[error]Process completed with exit code 1.",
        },
    )
    actions = rcf.report_workflow_failure(make_event(run_id=101), client)
    assert len(actions) == 2
    assert len(client.created_issues) == 2


def test_report_is_idempotent_for_same_run_id_and_attempt() -> None:
    log = "FAILED tests/test_a.py::test_one\n##[error]Process completed with exit code 1."
    client = FakeGitHubClient(
        jobs_by_run={
            (101, 1): [make_job(job_id=10, name="backend")],
            (102, 1): [make_job(job_id=20, name="backend")],
        },
        logs_by_job={10: log, 20: log},
    )
    # Re-run matching issue body marker
    rcf.report_workflow_failure(make_event(run_id=101, run_attempt=1), client)
    again_body = rcf.report_workflow_failure(make_event(run_id=101, run_attempt=1), client)
    assert again_body[0]["action"] == "skipped"
    assert len(client.created_issues) == 1
    assert len(client.created_comments) == 0

    # New run comments, re-run matching comment marker is skipped
    rcf.report_workflow_failure(make_event(run_id=102, run_attempt=1), client)
    again_comment = rcf.report_workflow_failure(make_event(run_id=102, run_attempt=1), client)
    assert again_comment[0]["action"] == "skipped"
    assert len(client.created_comments) == 1


def test_report_creates_synthetic_issue_when_zero_failed_jobs() -> None:
    client = FakeGitHubClient(jobs_by_run={(101, 1): []})
    actions = rcf.report_workflow_failure(make_event(run_id=101, workflow="Release"), client)
    assert len(actions) == 1
    assert actions[0]["action"] == "created"
    assert "(workflow)" in client.created_issues[0]["title"]


@pytest.mark.parametrize("workflow, event_name", [("CI", "push"), ("Release", "workflow_dispatch")])
def test_report_groups_only_annotated_job_timeouts(workflow: str, event_name: str) -> None:
    timeout = "The job has exceeded the maximum execution time of 10m0s"
    client = FakeGitHubClient(
        jobs_by_run={
            (101, 1): [
                make_job(job_id=10, name="frontend", conclusion="cancelled", failed_steps=[]),
                make_job(job_id=11, name="backend", conclusion="cancelled", failed_steps=[]),
                make_job(job_id=12, name="version-sync", conclusion="success", failed_steps=[]),
            ],
            (101, 2): [
                make_job(job_id=20, name="frontend", conclusion="cancelled", failed_steps=[]),
            ],
        },
        annotations_by_check={
            10: [{"message": "Process completed with exit code 1."}, {"message": timeout}],
            11: [{"message": "The operation was canceled."}],
            20: [{"message": timeout}],
        },
    )
    event = make_event(workflow=workflow, event_name=event_name, conclusion="cancelled")
    rcf.report_workflow_failure(event, client)
    event["workflow_run"]["run_attempt"] = 2
    rcf.report_workflow_failure(event, client)
    rcf.report_workflow_failure(event, client)

    assert len(client.created_issues) == 1
    issue = client.created_issues[0]
    assert issue["labels"] == [rcf.LABEL_NAME]
    assert "frontend" in issue["title"] and "timeout" in issue["title"].lower()
    assert "timed out" in issue["body"]
    assert timeout in issue["body"]
    assert len(client.created_comments) == 1
    assert client.created_comments[0]["issue_number"] == issue["number"]
    assert "timeout" in client.created_comments[0]["body"]
    assert timeout in client.created_comments[0]["body"]


def test_report_timeout_does_not_match_an_ordinary_failure_without_steps() -> None:
    client = FakeGitHubClient(
        jobs_by_run={
            (101, 1): [make_job(job_id=10, failed_steps=[])],
            (102, 1): [make_job(job_id=20, conclusion="timed_out", failed_steps=[])],
        },
        annotations_by_check={
            20: [{"message": "The job has exceeded the maximum execution time of 15m0s"}],
        },
    )
    rcf.report_workflow_failure(make_event(), client)
    rcf.report_workflow_failure(make_event(run_id=102, conclusion="cancelled"), client)
    assert len(client.created_issues) == 2
    assert client.created_comments == []


@pytest.mark.parametrize(
    "annotations",
    [
        [{"message": "Canceling since a higher priority waiting request for CI exists"}],
        [{"message": "The run was canceled by octocat."}],
        [],
    ],
    ids=["concurrency", "manual", "no-annotations"],
)
def test_report_ignores_cancellations_without_timeout(annotations: list[dict]) -> None:
    client = FakeGitHubClient(
        jobs_by_run={(101, 1): [make_job(conclusion="cancelled", failed_steps=[])]},
        annotations_by_check={1: annotations},
    )
    assert rcf.report_workflow_failure(make_event(conclusion="cancelled"), client) == []
    assert client.ensured_labels == []
    assert client.created_issues == []
    assert client.created_comments == []


def test_report_falls_back_gracefully_when_job_log_unavailable() -> None:
    client = FakeGitHubClient(
        jobs_by_run={(101, 1): [make_job(job_id=10, name="docker-build", failed_steps=["Build image"])]},
        logs_by_job={10: None},
    )
    actions = rcf.report_workflow_failure(make_event(run_id=101), client)
    assert actions[0]["action"] == "created"
    assert "Job log unavailable" in client.created_issues[0]["body"]


def test_report_dry_run_makes_no_mutations() -> None:
    client = FakeGitHubClient(
        jobs_by_run={(101, 1): [make_job(job_id=10, name="backend")]},
        logs_by_job={10: "FAILED tests/test_a.py::test_one"},
    )
    actions = rcf.report_workflow_failure(make_event(run_id=101), client, dry_run=True)
    assert len(actions) == 1
    assert actions[0]["action"] == "dry-run-create"
    assert client.ensured_labels == []
    assert client.created_issues == []
    assert client.created_comments == []


def test_report_does_not_create_unlabeled_issue_when_label_cannot_be_ensured() -> None:
    # An issue without the label is invisible to the next run's lookup, which would then
    # open a duplicate instead of commenting, so the run must fail instead.
    client = FakeGitHubClient(
        jobs_by_run={(101, 1): [make_job(job_id=10, name="backend")]},
        logs_by_job={10: "FAILED tests/test_a.py::test_one"},
        label_error=http_error(403),
    )
    with pytest.raises(urllib.error.HTTPError):
        rcf.report_workflow_failure(make_event(run_id=101), client)
    assert client.created_issues == []


def test_report_skips_filtered_event_without_calling_client() -> None:
    client = FakeGitHubClient()
    actions = rcf.report_workflow_failure(make_event(conclusion="success"), client)
    assert actions == []
    assert client.created_issues == []


def test_main_reads_event_file_and_supports_dry_run(tmp_path: Path) -> None:
    event_path = tmp_path / "event.json"
    event_path.write_text(json.dumps(make_event(run_id=101)), encoding="utf-8")
    client = FakeGitHubClient(
        jobs_by_run={(101, 1): [make_job(job_id=10, name="backend")]},
        logs_by_job={10: "FAILED tests/test_a.py::test_one"},
    )
    code = rcf.main(["--event", str(event_path), "--dry-run"], client=client)
    assert code == 0
    assert client.created_issues == []


# ---------------------------------------------------------------------------
# Redirect auth stripping
# ---------------------------------------------------------------------------


def test_redirect_handler_strips_authorization_on_cross_host_redirect() -> None:
    handler = rcf._StripCrossHostAuthRedirectHandler()
    req = urllib.request.Request(
        "https://api.github.com/repos/owner/repo/actions/jobs/1/logs",
        headers={"Authorization": "Bearer secret-token", "Accept": "application/vnd.github+json"},
    )
    req.add_unredirected_header("authorization", "Bearer secret-token-2")

    redirected_cross = handler.redirect_request(
        req,
        None,
        302,
        "Found",
        {},
        "https://pipelines.actions.githubusercontent.com/logs/abc?sig=xyz",
    )
    assert redirected_cross is not None
    assert not any(k.lower() == "authorization" for k in redirected_cross.headers)
    assert not any(k.lower() == "authorization" for k in redirected_cross.unredirected_hdrs)
    assert redirected_cross.get_header("Accept") == "application/vnd.github+json"

    redirected_same = handler.redirect_request(
        req,
        None,
        302,
        "Found",
        {},
        "https://api.github.com/repos/owner/repo/actions/jobs/1/logs-v2",
    )
    assert redirected_same is not None
    assert any(k.lower() == "authorization" for k in redirected_same.headers)


# ---------------------------------------------------------------------------
# GitHubClient HTTP layer
# ---------------------------------------------------------------------------

API = "https://api.test"


class StubTransport:
    """Stands in for GitHubClient._request with canned (method, url) responses."""

    def __init__(self, responses: dict[tuple[str, str], object]) -> None:
        self.responses = responses
        self.calls: list[tuple[str, str, dict | None]] = []

    def __call__(
        self, method: str, url: str, *, payload: dict | None = None, accept: str = ""
    ) -> tuple[bytes, dict[str, str]]:
        self.calls.append((method, url, payload))
        response = self.responses[(method, url)]
        if isinstance(response, Exception):
            raise response
        body, headers = response
        return json.dumps(body).encode("utf-8"), headers


def stub_client(responses: dict[tuple[str, str], object]) -> tuple[rcf.GitHubClient, StubTransport]:
    client = rcf.GitHubClient("test-token", api_url=API)
    transport = StubTransport(responses)
    client._request = transport  # type: ignore[method-assign]
    return client, transport


def http_error(status: int, body: bytes = b"") -> urllib.error.HTTPError:
    return urllib.error.HTTPError(API, status, "error", None, io.BytesIO(body))  # type: ignore[arg-type]


def test_client_follows_link_header_pagination() -> None:
    page_1 = f"{API}/repos/o/r/issues/7/comments?per_page=100"
    page_2 = f"{page_1}&page=2"
    client, _ = stub_client(
        {
            ("GET", page_1): ([{"id": 1}], {"link": f'<{page_2}>; rel="next", <{page_2}>; rel="last"'}),
            ("GET", page_2): ([{"id": 2}], {"link": f'<{page_1}>; rel="prev", <{page_1}>; rel="first"'}),
        }
    )
    assert [comment["id"] for comment in client.list_issue_comments("o/r", 7)] == [1, 2]


def test_cancelled_run_follows_annotation_pages_using_the_check_run_id() -> None:
    repo = f"{API}/repos/owner/my-firefly"
    job = make_job(job_id=10, conclusion="cancelled", failed_steps=[])
    job["check_run_url"] = "https://api.github.com/repos/owner/my-firefly/check-runs/42"
    page_1 = f"{repo}/check-runs/42/annotations?per_page=100"
    page_2 = f"{page_1}&page=2"
    timeout = {"message": "The job has exceeded the maximum execution time of 5m0s"}
    client, _ = stub_client(
        {
            ("GET", f"{repo}/actions/runs/101/attempts/1/jobs?per_page=100"): ({"jobs": [job]}, {}),
            ("GET", page_1): ([{"message": "Other error"}], {"link": f'<{page_2}>; rel="next"'}),
            ("GET", page_2): ([timeout], {}),
            ("GET", f"{repo}/issues?state=open&per_page=100&labels=ci-failure"): ([], {}),
        }
    )
    actions = rcf.report_workflow_failure(make_event(conclusion="cancelled"), client, dry_run=True)
    assert [action["action"] for action in actions] == ["dry-run-create"]


def test_client_list_open_issues_excludes_pull_requests() -> None:
    url = f"{API}/repos/o/r/issues?state=open&per_page=100&labels=ci-failure"
    client, _ = stub_client({("GET", url): ([{"number": 1}, {"number": 2, "pull_request": {}}], {})})
    assert [issue["number"] for issue in client.list_open_issues("o/r", label="ci-failure")] == [1]


@pytest.mark.parametrize("status", [404, 410])
def test_client_get_job_log_returns_none_when_log_is_gone(status: int) -> None:
    client, _ = stub_client({("GET", f"{API}/repos/o/r/actions/jobs/9/logs"): http_error(status)})
    assert client.get_job_log("o/r", 9) is None


LABEL_URL = f"{API}/repos/o/r/labels/ci-failure"
LABELS_URL = f"{API}/repos/o/r/labels"


@pytest.mark.parametrize(
    "responses",
    [
        {("GET", LABEL_URL): http_error(403)},
        {("GET", LABEL_URL): http_error(404), ("POST", LABELS_URL): http_error(403)},
        {("GET", LABEL_URL): http_error(404), ("POST", LABELS_URL): http_error(404)},
    ],
    ids=["read-forbidden", "create-forbidden", "create-not-found"],
)
def test_client_ensure_label_raises_when_label_cannot_be_ensured(responses: dict) -> None:
    client, _ = stub_client(responses)
    with pytest.raises(urllib.error.HTTPError):
        client.ensure_label("o/r", "ci-failure", "d73a4a", "desc")


def test_client_ensure_label_accepts_label_created_concurrently() -> None:
    already_exists = b'{"errors": [{"resource": "Label", "code": "already_exists"}]}'
    client, transport = stub_client(
        {
            ("GET", LABEL_URL): http_error(404),
            ("POST", LABELS_URL): http_error(422, already_exists),
        }
    )
    client.ensure_label("o/r", "ci-failure", "d73a4a", "desc")
    assert [call[:2] for call in transport.calls] == [("GET", LABEL_URL), ("POST", LABELS_URL)]
