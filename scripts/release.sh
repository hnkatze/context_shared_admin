#!/usr/bin/env bash
# Ships what is on `development` to `main`, which is the branch Vercel deploys.
#
# Written because the same mistake happened twice: a fix committed on `development` and
# pushed with `git push origin main`, which answers "Everything up-to-date" and leaves
# production on the previous commit while the terminal says nothing is wrong. A fix that
# looks published and is not is worse than one that fails to publish.
#
# Needs a GitHub account with write access to this repository. If the active `gh` account
# is not the owner, switch first (`gh auth switch --user <owner>`) and switch back after.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."

git fetch origin

git checkout main
git merge --ff-only origin/main   # refuse to rewind main by accident
git merge --ff-only development   # production only ever moves forward

git push origin main

# And bring development along, so the next commit starts from what was shipped instead of
# from what was not. Two branches drifting apart is how main ends up behind without anybody
# noticing, which is the mistake this script exists for.
git checkout development
git merge --ff-only main
git push origin development

echo "main and development are both $(git rev-parse --short main) — Vercel deploys on push."
