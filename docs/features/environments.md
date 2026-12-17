# Environments

A test result says something only about the environment it ran in. The features on this page decide where tests run,
make sure that place actually runs the ticket's change, and keep tests away from where they must never run.

Commands: `qj run --env | --build`, `qj env up`, `qj env check`, `qj env render`
([cli/build-and-runs.md](../cli/build-and-runs.md)). Console: the project's Environments page
([console.md](console.md)).

## Environment profiles and the allowlist

**How it works.** A profile in `.qa/envs/<name>.yaml` gives the base URL, the health and version paths, test accounts
as aliases (`user:standard`) with `secret://` passwords, and how to log in. `qj run SHOP-482 --env staging` uses it;
`--env https://...` uses a URL directly. Every URL an agent, runner, MCP server or plugin reaches must be in
`environments.allowlist`, and production hosts are refused unless `allow_production` says otherwise (invariant 10).
`qj env check` lists every missing or invalid variable without starting anything, and refuses committed files that
hold a literal value for a variable named like a secret.

**Why.** An agent that can browse can be steered by the page it reads. An allowlist enforced in code, for agents and
runners alike, is what makes it safe to let one near a real environment. Accounts as aliases mean no password ever
appears in a plan, a spec or a prompt (invariant 8).

**Use cases.** A team runs against `staging.example.com` and `qa2.example.com`; a plan that tries to call
`api.example.com` is refused before any request leaves the machine.

## Built environments (`--build`)

**How it works.** `qj run SHOP-482 --build` starts the application from the change's worktree with Docker Compose and a
generated overlay: every port published on a free 127.0.0.1 port, labels on every container, network and volume,
variables from templates and secrets in `.env` files that are deleted right after start. Services can also be managed
processes or WireMock/Mockoon stubs, listed in the report as not real. Health checks gate the tests; a seed hook loads
data. The change's compose file is checked first: no privileged containers, host mounts or public ports. A start
failure makes every case BLOCKED with the masked service logs as evidence. Cleanup follows the policy
(`always`, `never`, `on_success`), and `qj clean` and `qj gc` find resources only by their labels.

```mermaid
flowchart TD
    A["qj run SHOP-482 --build"] --> V{"Configuration valid?<br/>worktree, secrets, templates"}
    V -- "no" --> X3["Exit 3, nothing started"]
    V -- "yes" --> CF{"Compose file safe?<br/>no privileged, host mounts, public ports"}
    CF -- "no" --> BL["Every case BLOCKED with the reason"]
    CF -- "yes" --> UP["docker compose up with the generated overlay<br/>127.0.0.1 ports, labels, .env files removed after start"]
    UP --> H{"Health checks pass in time?"}
    H -- "no" --> BL2["Every case BLOCKED,<br/>masked service logs as evidence"]
    H -- "yes" --> SD["Seed hook"] --> T["Tests run against the built URL"]
    T --> CL["Cleanup by policy: always, never, on_success"]
    BL2 --> CL
```

**Why.** A shared staging environment rarely runs the exact commit under review, and other people's data changes it
during a run. Building the change itself removes both doubts and makes the run reproducible.

**Use cases.** A pull request changes a database migration: `--build` starts the API, database and worker from that
branch, and the run tests exactly what will be merged.

## Readiness for the ticket

**How it works.** Before the first case, QAJitsu checks that the environment runs the change. Each repository's
deployed commit is read (a version endpoint, the GitHub or GitLab deployments API, Argo CD, or a script for image
labels) and must be the change or contain it. Then health, migrations, the feature flags the ticket needs, test
account logins and dependencies (`environments.readiness`). Not ready: no case runs, every case is BLOCKED with the
reason, optionally after waiting for the deployment. `qj run --env-not-confirmed "<reason>"` runs anyway; its results
are marked "environment not confirmed" everywhere and never count as verified for a release.

```mermaid
flowchart TD
    A["Before the first case"] --> H{"Environment healthy?"}
    H -- "no" --> B["Every case BLOCKED: environment not healthy"]
    H -- "yes" --> V{"Deployed commit is the change<br/>or contains it?"}
    V -- "not yet" --> W{"Configured to wait<br/>for the deployment?"}
    W -- "yes" --> V
    W -- "no" --> B2["Every case BLOCKED: environment not ready"]
    V -- "yes" --> R{"Migrations, feature flags,<br/>test logins, dependencies ok?"}
    R -- "no" --> B2
    R -- "yes" --> RUN["Cases run"]
    O["qj run --env-not-confirmed reason"] -.-> RUN2["Cases run, marked environment not confirmed,<br/>never verified for a release"]
```

**Why.** The most expensive false result is a PASSED on an environment that does not run the fix yet: the ticket moves
to Done and the bug ships. A run that cannot prove the version says so instead.

**Use cases.**

- The deployment pipeline is still running when the ticket moves to QA: the run waits for the deployed commit, then
  starts.
- An urgent check on an environment without a version endpoint: run with `--env-not-confirmed "hotfix, verified by
hand"`, and the release report will not count it.

## Local environments

**How it works.** `qj env up SHOP-482` starts the application from a fetched run's worktree exactly as `run --build`
would, without agents or tests, and prints the service URLs; `--detach` leaves it running, and a later `qj run` without
`--env` uses it while it answers. In the console, the Environments page starts it as a job for a ticket, shows its
address or, when the start is BLOCKED, the reason with the start-up output and service logs, and stops or restarts it.
The page also checks or watches every profile's health and deployed version and compares the version with a ticket's
change.

**Why.** Exploring, debugging a failed case or showing a developer a bug all need the change running, without
starting a test run each time.

**Use cases.** Before planning, a tester starts the change locally and runs an exploratory session against it.

## OpenAPI contract validation

**How it works.** When a repository names its OpenAPI document (`repos.<alias>.openapi`), every recorded API response
is checked against that document as it is in the analysed commit. Each violation is a failed assertion of its step,
saying what did not match.

**Why.** A response can contain the expected total and still break every client that relies on a field the change
renamed. Checking the contract catches what no planned expectation mentions.

**Use cases.** A change drops `currency` from the order response; the plan never mentioned it, but the contract check
fails every case that reads an order.
