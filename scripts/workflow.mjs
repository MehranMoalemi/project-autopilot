
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

const action = process.argv[2];
const value = process.argv[3];

function run(command, args) {
  execFileSync(command, args, { stdio: "inherit" });
}

function output(command, args) {
  return execFileSync(command, args, {
    encoding: "utf8"
  }).trim();
}

function ensureClean() {
  if (output("git", ["status", "--porcelain"])) {
    throw new Error("Uncommitted changes exist.");
  }
}

function ensureReleaseBranch() {
  const branch = output("git", ["branch", "--show-current"]);
  if (!branch.startsWith("release/")) {
    throw new Error("Use a release/* branch for version changes.");
  }
}

function packageVersion() {
  return JSON.parse(readFileSync("package.json", "utf8")).version;
}

function prepareVersion(kind) {
  ensureClean();
  ensureReleaseBranch();

  if (kind === "beta") {
    run("npm", [
      "version", "prerelease",
      "--preid=beta",
      "--no-git-tag-version"
    ]);
  } else {
    const current = packageVersion();
    if (!current.includes("-")) {
      throw new Error("Current version is not a prerelease.");
    }

    run("npm", [
      "version", current.split("-")[0],
      "--no-git-tag-version"
    ]);
  }

  run("npm", ["run", "verify"]);
  console.log("Version prepared. Commit and open a PR.");
}

switch (action) {
  case "sync":
    ensureClean();
    run("git", ["switch", "main"]);
    run("git", ["pull", "--ff-only", "origin", "main"]);
    break;

  case "branch":
    if (!value) throw new Error("Provide a branch name.");
    ensureClean();
    run("git", ["switch", "main"]);
    run("git", ["pull", "--ff-only", "origin", "main"]);
    run("git", ["switch", "-c", value]);
    break;

  case "version-beta":
    prepareVersion("beta");
    break;

  case "version-stable":
    prepareVersion("stable");
    break;

  case "release-beta":
  case "release-stable":
    run("gh", [
      "workflow", "run", "publish.yml",
      "--ref", "main",
      "-f", `channel=${action === "release-beta" ? "beta" : "stable"}`
    ]);
    break;

  default:
    throw new Error(`Unknown operation: ${action}`);
}
