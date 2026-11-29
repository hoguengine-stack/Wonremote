import { execFileSync } from "node:child_process";
import { setTimeout } from "node:timers/promises";

const repository = "hoguengine-stack/Wonremote";
const apiRoot = "repos/" + repository;
const workflow = "verify-windows.yml";
const workflowPath = ".github/workflows/" + workflow;
const requiredSteps = [
  "Verify requested main commit",
  "Install Windows test dependencies",
  "Verify source and previous-version update rules",
  "Verify protected Windows replacement and Viewer rollback",
  "Install test Chromium",
  "Verify first picture and legacy frames in Chromium",
];

function positiveId(value) {
  if (typeof value === "number" && Number.isSafeInteger(value)) value = String(value);
  return typeof value === "string" && /^[1-9][0-9]*$/.test(value) ? value : undefined;
}

function verifyJobs(response, runId, attempt, commit) {
  const jobs = response?.jobs;
  const job = jobs?.[0];
  if (!Array.isArray(jobs) || response.total_count !== 1 || jobs.length !== 1 ||
      job?.name !== "verify-windows" || positiveId(job.run_id) !== runId || job.head_sha !== commit ||
      (Object.hasOwn(job, "run_attempt") && positiveId(job.run_attempt) !== attempt) ||
      job.status !== "completed" || job.conclusion !== "success" ||
      !Array.isArray(job.labels) || !job.labels.includes("windows-2022") || job.labels.includes("self-hosted")) {
    throw new Error("요청한 실행의 Windows 작업 성공 기록이 없습니다.");
  }
  const steps = Array.isArray(job.steps) ? job.steps : [];
  for (const name of requiredSteps) {
    const matches = steps.filter(step => step?.name === name);
    if (matches.length !== 1 || matches[0].status !== "completed" || matches[0].conclusion !== "success") {
      throw new Error("필수 Windows 검사 성공 기록이 없습니다 · " + name);
    }
  }
}

export async function runWindowsCheck(args, {
  inspectGit,
  execFile = execFileSync,
  sleep = setTimeout,
  write = console.log,
}) {
  const resume = args.length === 2 && args[0] === "--run" && positiveId(args[1]);
  if (args.length && !resume) {
    throw new Error("사용법 npm run release:check -- windows [--run <실행 번호>]");
  }
  if (inspectGit("status", "--porcelain=v1", "--untracked-files=normal")) {
    throw new Error("작업 폴더에 커밋되지 않은 변경이 있습니다. 검사할 소스와 GitHub 커밋이 같아야 합니다.");
  }
  const commit = inspectGit("rev-parse", "HEAD");
  if (!/^[a-f0-9]{40}$/.test(commit)) throw new Error("검사할 작업 폴더의 커밋을 확인할 수 없습니다.");

  function request(endpoint, body) {
    const args = [
      "api", "--hostname", "github.com",
      "--header", "Accept: application/vnd.github+json",
      "--header", "X-GitHub-Api-Version: 2026-03-10", endpoint,
    ];
    if (body) args.push("--method", "POST", "--input", "-");
    let output;
    try {
      output = execFile("gh", args, {
        encoding: "utf8",
        windowsHide: true,
        timeout: 10000,
        stdio: [body ? "pipe" : "ignore", "pipe", "pipe"],
        env: { ...process.env, GH_PROMPT_DISABLED: "1", GH_DEBUG: "", GH_NO_UPDATE_NOTIFIER: "1" },
        ...(body ? { input: JSON.stringify(body) } : {}),
      });
    } catch (error) {
      if (error?.code === "ENOENT") throw new Error("이 PC에서 GitHub CLI(gh)를 찾을 수 없습니다.");
      throw new Error(body
        ? "GitHub Windows 검사 요청 결과를 확인할 수 없습니다. 새 요청 전에 Actions에서 실행 기록을 확인하세요."
        : "GitHub 검사 기록을 읽지 못했습니다. GitHub CLI 로그인과 저장소 권한을 확인하세요.");
    }
    try {
      return JSON.parse(output);
    } catch {
      throw new Error(body
        ? "GitHub가 Windows 검사 실행 번호를 반환하지 않았습니다. 새 요청 전에 Actions에서 실행 기록을 확인하세요."
        : "GitHub 검사 기록의 응답 형식이 올바르지 않습니다.");
    }
  }

  let runId = resume || undefined;
  if (!runId) {
    const main = request(apiRoot + "/git/ref/heads/main");
    if (main?.ref !== "refs/heads/main" || main.object?.sha !== commit) {
      throw new Error("이 PC의 커밋과 GitHub main 커밋이 다릅니다.");
    }
    const response = request(apiRoot + "/actions/workflows/" + workflow + "/dispatches", {
      ref: "main", inputs: { source_sha: commit },
    });
    runId = positiveId(response?.workflow_run_id);
    if (!runId) {
      throw new Error("GitHub가 Windows 검사 실행 번호를 반환하지 않았습니다. 새 요청 전에 Actions에서 실행 기록을 확인하세요.");
    }
  }

  const runEndpoint = apiRoot + "/actions/runs/" + runId;
  write("GitHub Windows 검사 실행 " + runId + " · https://github.com/" + repository + "/actions/runs/" + runId);
  let attempt = resume ? undefined : "1";
  for (let index = 0; index < 60; index++) {
    if (index) await sleep(20000);
    const run = request(runEndpoint);
    const recordedAttempt = positiveId(run?.run_attempt);
    if (positiveId(run?.id) !== runId || !recordedAttempt ||
        run.head_sha !== commit || run.head_branch !== "main" || run.event !== "workflow_dispatch" ||
        ![workflowPath, workflowPath + "@main", workflowPath + "@refs/heads/main"].includes(run.path)) {
      throw new Error("실행 번호가 요청한 GitHub Windows 검사 및 소스 커밋과 일치하지 않습니다.");
    }
    if (attempt && recordedAttempt !== attempt) {
      throw new Error("추적 중 GitHub Windows 검사의 재실행 번호가 변경되었습니다.");
    }
    attempt = recordedAttempt;
    if (run.status === "completed") {
      if (run.conclusion !== "success") throw new Error("GitHub Windows 검사가 성공하지 않았습니다.");
      verifyJobs(request(runEndpoint + "/attempts/" + attempt + "/jobs"), runId, attempt, commit);
      write("WINDOWS CHECK OK " + commit.slice(0, 8) + " · 실행 " + runId + " · 시도 " + attempt);
      return;
    }
    if (!["queued", "requested", "pending", "waiting", "in_progress"].includes(run.status)) {
      throw new Error("GitHub Windows 검사가 확인할 수 없는 상태입니다.");
    }
  }
  throw new Error("GitHub Windows 검사 대기 시간이 끝났습니다. npm run release:check -- windows --run " + runId);
}
