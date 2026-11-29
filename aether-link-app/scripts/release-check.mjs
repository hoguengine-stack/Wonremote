import { execFileSync } from "node:child_process";
import { runWindowsCheck } from "./verify-windows-check.mjs";

try {
  const [phase, ...args] = process.argv.slice(2);
  if (phase !== "windows") {
    throw new Error("사용법 npm run release:check -- windows [--run <실행 번호>]");
  }
  await runWindowsCheck(args, {
    inspectGit: (...args) => execFileSync("git", args, { encoding: "utf8", windowsHide: true }).trim(),
  });
} catch (error) {
  console.error("BLOCKED · " + error.message);
  process.exitCode = 1;
}
