// Runs before every deploy. The live site must match the production branch on
// GitHub, so this stops a deploy from another branch or with unpushed work.
import { execFileSync } from "node:child_process";

const PROD = "prod";
const git = (...args) => execFileSync("git", args, { encoding: "utf8" }).trim();
const stop = (why) => {
  console.error(`Not deploying: ${why}`);
  process.exit(1);
};

// Cloudflare's own builds check out a pushed commit, so only the branch matters.
const ciBranch = process.env.WORKERS_CI_BRANCH;
if (ciBranch) {
  if (ciBranch !== PROD) stop(`this build is for "${ciBranch}", and only "${PROD}" goes live.`);
} else {
  const branch = git("branch", "--show-current") || "no branch";
  if (branch !== PROD) stop(`you're on "${branch}", and only "${PROD}" goes live.`);
  if (git("status", "--porcelain")) stop("there are uncommitted changes. Commit or stash them first.");
  try {
    git("fetch", "--quiet", "origin", PROD);
  } catch {
    stop("couldn't reach GitHub to compare with the production branch.");
  }
  if (git("rev-parse", "HEAD") !== git("rev-parse", "FETCH_HEAD"))
    stop(`your "${PROD}" and GitHub's differ. Pull or push first.`);
}
console.log(`Deploying ${PROD} at ${git("rev-parse", "--short", "HEAD")}`);
