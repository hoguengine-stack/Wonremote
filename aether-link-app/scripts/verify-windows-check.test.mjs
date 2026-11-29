import assert from "node:assert/strict";
import test from "node:test";
import { runWindowsCheck } from "./verify-windows-check.mjs";

const commit = "a".repeat(40);
const repo = "repos/hoguengine-stack/Wonremote";
const main = repo + "/git/ref/heads/main";
const dispatch = repo + "/actions/workflows/verify-windows.yml/dispatches";
const run = repo + "/actions/runs/1234";
const ready = {
  id: 1234, run_attempt: 1, head_sha: commit, head_branch: "main", event: "workflow_dispatch",
  path: ".github/workflows/verify-windows.yml", status: "completed", conclusion: "success",
};
const job = {
  name: "verify-windows", run_id: 1234, head_sha: commit, status: "completed", conclusion: "success",
  labels: ["windows-2022"],
  steps: [
    "Verify requested main commit", "Install Windows test dependencies",
    "Verify source and previous-version update rules", "Verify protected Windows replacement and Viewer rollback",
    "Install test Chromium", "Verify first picture and legacy frames in Chromium",
  ].map(name => ({ name, status: "completed", conclusion: "success" })),
};
const jobs = { total_count: 1, jobs: [job] };

function fixture(overrides = {}, { dirty = "", head = commit } = {}) {
  const replies = {
    [main]: { ref: "refs/heads/main", object: { sha: commit } },
    [dispatch]: { workflow_run_id: 1234, html_url: "https://untrusted.example/" },
    [run]: ready,
    [run + "/attempts/1/jobs"]: jobs,
    ...overrides,
  };
  const calls = [];
  const output = [];
  const delays = [];
  const dependencies = {
    inspectGit: (...args) => {
      if (args[0] === "rev-parse") {
        assert.deepEqual(args, ["rev-parse", "HEAD"]);
        return head;
      }
      assert.deepEqual(args, ["status", "--porcelain=v1", "--untracked-files=normal"]);
      return dirty;
    },
    execFile: (executable, args, options) => {
      assert.equal(executable, "gh");
      assert.deepEqual(args.slice(0, 7), [
        "api", "--hostname", "github.com", "--header", "Accept: application/vnd.github+json",
        "--header", "X-GitHub-Api-Version: 2026-03-10",
      ]);
      assert.equal(options.env.GH_PROMPT_DISABLED, "1");
      assert.equal(options.env.GH_DEBUG, "");
      assert.equal(options.timeout, 10000);
      const endpoint = args[7];
      calls.push(endpoint);
      if (endpoint === dispatch) {
        assert.deepEqual(args.slice(8), ["--method", "POST", "--input", "-"]);
        assert.deepEqual(JSON.parse(options.input), { ref: "main", inputs: { source_sha: commit } });
      } else {
        assert.equal(args.length, 8);
        assert.equal(options.input, undefined);
      }
      assert.ok(Object.hasOwn(replies, endpoint), "unexpected API call: " + endpoint);
      const response = replies[endpoint];
      if (response instanceof Error) throw response;
      return typeof response === "string" ? response
        : JSON.stringify(Array.isArray(response) ? response.shift() : response);
    },
    sleep: async delay => { delays.push(delay); },
    write: line => output.push(line),
  };
  return { calls, output, delays, check: (args = []) => runWindowsCheck(args, dependencies) };
}

test("dispatches exactly once and confirms only the returned run and its required steps", async () => {
  const trial = fixture({ [run]: [{ ...ready, status: "queued" }, ready] });
  await trial.check();
  assert.deepEqual(trial.calls, [main, dispatch, run, run, run + "/attempts/1/jobs"]);
  assert.deepEqual(trial.delays, [20000]);
  assert.match(trial.output[0], /https:\/\/github\.com\/hoguengine-stack\/Wonremote\/actions\/runs\/1234$/);
  assert.match(trial.output.at(-1), /^WINDOWS CHECK OK aaaaaaaa · 실행 1234 · 시도 1$/);
});

test("resumes a named attempt without dispatching or looking up the current main tip", async () => {
  const trial = fixture({
    [run]: { ...ready, run_attempt: 2, path: ready.path + "@refs/heads/main" },
    [run + "/attempts/2/jobs"]: { total_count: 1, jobs: [{ ...job, run_attempt: 2 }] },
  });
  await trial.check(["--run", "1234"]);
  assert.deepEqual(trial.calls, [run, run + "/attempts/2/jobs"]);
  assert.match(trial.output.at(-1), /시도 2$/);
});

test("blocks checkout or main mismatches before dispatch", async () => {
  for (const options of [{ dirty: " M tracked.js" }, { dirty: "?? untracked.js" }, { head: "invalid" }]) {
    const trial = fixture({}, options);
    await assert.rejects(trial.check(), /커밋/);
    assert.deepEqual(trial.calls, []);
  }
  const invalidArgs = fixture();
  await assert.rejects(invalidArgs.check(["--run", "latest"]), /사용법/);
  assert.deepEqual(invalidArgs.calls, []);
  const moved = fixture({ [main]: { ref: "refs/heads/main", object: { sha: "b".repeat(40) } } });
  await assert.rejects(moved.check(), /GitHub main 커밋/);
  assert.deepEqual(moved.calls, [main]);
});

test("a missing or ambiguous dispatch response stops without sending another request", async () => {
  for (const response of ["", {}, { workflow_run_id: -1 }, new Error("sensitive gh error fixture")]) {
    const trial = fixture({ [dispatch]: response });
    await assert.rejects(trial.check(), error => {
      assert.match(error.message, /새 요청 전에 Actions/);
      assert.doesNotMatch(error.message, /sensitive/);
      return true;
    });
    assert.deepEqual(trial.calls, [main, dispatch]);
    assert.deepEqual(trial.output, []);
  }
});

test("rejects a different run, workflow, triggering event, branch or commit", async () => {
  for (const mismatch of [
    { id: 1235 }, { path: ".github/workflows/publish-release.yml" }, { event: "push" },
    { head_branch: "other" }, { head_sha: "b".repeat(40) },
  ]) {
    const trial = fixture({ [run]: { ...ready, ...mismatch } });
    await assert.rejects(trial.check(), /일치하지 않습니다/);
    assert.deepEqual(trial.calls, [main, dispatch, run]);
    assert.doesNotMatch(trial.output.join("\n"), /CHECK OK/);
  }
});

test("rejects a new attempt during polling and a failed or cancelled run", async () => {
  const trial = fixture({ [run]: [{ ...ready, status: "in_progress" }, { ...ready, run_attempt: 2 }] });
  await assert.rejects(trial.check(), /재실행 번호/);
  assert.deepEqual(trial.calls, [main, dispatch, run, run]);
  for (const conclusion of ["failure", "cancelled"]) {
    const failed = fixture({ [run]: { ...ready, conclusion } });
    await assert.rejects(failed.check(), /성공하지 않았습니다/);
    assert.deepEqual(failed.calls, [main, dispatch, run]);
  }
});

test("blocks skipped steps, duplicate steps, and job evidence from a different run or runner", async () => {
  for (const candidate of [
    { ...job, steps: job.steps.slice(1) },
    { ...job, steps: job.steps.map(step => ({ ...step, conclusion: "skipped" })) },
    { ...job, steps: [...job.steps, job.steps[0]] },
    { ...job, run_id: 27 },
    { ...job, run_attempt: 2 },
    { ...job, labels: ["windows-2022", "self-hosted"] },
  ]) {
    const trial = fixture({ [run + "/attempts/1/jobs"]: { total_count: 1, jobs: [candidate] } });
    await assert.rejects(trial.check(), /성공 기록이 없습니다/);
    assert.doesNotMatch(trial.output.join("\n"), /CHECK OK/);
  }
});

test("bounds waiting to sixty status reads and returns the original run number for resume", async () => {
  const trial = fixture({ [run]: { ...ready, status: "in_progress" } });
  await assert.rejects(trial.check(), /windows --run 1234/);
  assert.deepEqual(trial.calls, [main, dispatch, ...Array(60).fill(run)]);
  assert.deepEqual(trial.delays, Array(59).fill(20000));
  assert.doesNotMatch(trial.output.join("\n"), /CHECK OK/);
});
