---
"@qajitsu/cli": minor
"@qajitsu/core": minor
---

`qj console` adds a project (REQ-WEB-13/AC2): a name and the repository folder, what `qj init` finds there with its
questions as a form, then `qj init --yes` in that folder as a job whose page offers the project's checks. Console jobs
accept the `init` command.

`qj init` installs the plugins a project needs from the registry this machine's toolchain settings name, never from
one the repository's own `.qa/toolchain.yaml` names (a repository nobody has reviewed yet could serve its own
"official" plugins). Looking at a repository reads only regular files under 1 MB.
