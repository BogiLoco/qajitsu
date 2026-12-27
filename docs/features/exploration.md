# Exploration

Scripted cases check what someone thought of. Exploration looks for what nobody thought of: an agent uses the running
application, or a command-line tool, the way a tester would, and reports what it saw. The features on this page make
that useful without letting an agent's story count as a test result.

Commands: `qj explore`, `qj explore review`, `qj explore promote`, `qj explore bug`
([cli/commands.md](../cli/commands.md)). Console: Explore on a ticket and the session page ([console.md](console.md)).

## Exploratory sessions

**How it works.** `qj explore SHOP-482 --goal "the cart around the discount change" --check "apply a second code"`
starts a session against an allowlisted environment, or the one `qj env up` started. The agent chooses actions;
QAJitsu performs and records every one of them (screenshots, video, trace, network) and enforces the time box
(`--time-box`, 10 minutes by default) and the step budget (`--max-steps`, 40). The session ends with a review report:
observations, findings with steps to reproduce, and the checklist. Every checklist item (from `--check`, or the
explorer's own split of the goal) ends up done, with the actions that did it, or not done, with the reason.

Code checks what the agent says: a summary before any action is rejected, every finding must cite real action ids, and
an invented id is refused. Observations are proposals, never statuses: a session produces no PASSED or FAILED.

```mermaid
sequenceDiagram
    participant AG as Explorer agent
    participant Q as QAJitsu
    participant APP as Application
    AG->>Q: next action: click Add to cart
    Q->>Q: inside time box, step budget and allowlist?
    Q->>APP: perform the action
    APP-->>Q: page after the action
    Q->>Q: record action A7: screenshot, network, trace
    Q-->>AG: what the page shows now, as untrusted data
    AG->>Q: finding F1 cites actions A5 to A7
    Q->>Q: every cited action exists? summary only after actions?
    Q->>Q: session report: observations, findings, checklist
    Note over AG,Q: observations are proposals, a session sets no status
```

**Why.** A model is good at noticing that something looks wrong, and just as good at describing testing it never did.
Tying every claim to a recorded action keeps the first and removes the second.

**Use cases.**

- Before planning a vague ticket, a tester asks an agent to explore the area and learns what the application does
  today.
- After a large refactoring, a session per main flow looks for anything broken that no case covers.

## Exploring a mobile app

**How it works.** `qj explore SHOP-482 --mobile --goal "log in and pay without an address"` runs the same session on the
app of the project's `mobile` section: an emulator, a connected device or a farm. The agent reads the screen's texts
and controls, taps, types, swipes and goes back; QAJitsu performs and records each action, with the screen recording
and the device log. QAJitsu types account passwords itself, blacks the field out in screenshots, and brings the app
back when it closes, noting that on the action. Details: [guides/mobile.md](../guides/mobile.md).

**Why.** On the first real app most defects were found by exploring it by hand before any plan existed. A crash, an
unlabelled button or a dead end is easier to see by using the app than by reading its ticket.

**Use cases.** A tester gets a new build and lets an agent walk through the main tabs, then promotes what matters to
mobile cases.

## Watching and steering a session

**How it works.** `--headed` shows the browser or the emulator while the agent works, and `--slow-mo <ms>` slows every action down. In
the console the session page follows it live and can pause it, step one action at a time or slow it down. Time a
session spends paused is given back to its time box, up to 30 minutes in total; a session left paused ends as
cancelled.

**Why.** People trust a session more when they can see it, and a paused session is how a person checks a suspicious
moment before the agent moves on.

**Use cases.** A test lead watches a session in a demo, pauses it when it reaches the payment page, and steps through
the next actions one at a time.

## Reviewing, keeping and promoting findings

**How it works.** `qj explore review SHOP-482` asks a person to accept or reject each observation (`O1`), finding
(`F1`) and not-done item (`C3`); `--accept O1,C2 --reject F1` does it without prompts. Only accepted items reach the
planner, as untrusted data it can cite (`{kind: explore, session: S01, item: O1}`). A case whose expected result has no
other source becomes an open question, and accepted not-done items no case covers become open questions too.
Decisions are tied to the session file's SHA-256, so a changed session needs a new review. `--keep O1` keeps an
accepted item in the project's knowledge base for later tickets. `qj explore promote` turns an observation into a draft
plan case, and `qj explore bug` files it as a bug after searching for similar open ones.

**Why.** An agent's observation becomes a fact only when a person agrees with it. The review step is what makes it
safe to feed exploration into a plan that defines expected results.

**Use cases.** A session notices that a second discount code silently replaces the first. The tester accepts it,
promotes it to a case, and the next plan tests it on every build.

## Exploring command-line tools

**How it works.** `qj explore SHOP-482 --cli <tool> --goal "..."` lets the agent use a command-line tool described in
`explore.cli` like a tester in a terminal: it answers prompts, presses Ctrl+C, runs commands side by side and checks
what was left running. Every session runs in a throwaway sandbox with its own HOME, only the configured variables and
an allowlist proxy. QAJitsu runs only that program, with argument arrays, records every command's exit code, output and
changed files, and stops everything the session started. One line per command is shown by default, `--headed` shows
the whole terminal, and the terminal is recorded (`terminal.cast` for `asciinema play`, a transcript in
`report.html`).

**Why.** CLIs, installers and developer tools are products too, and their failure modes (a hung prompt, a leftover
process, a half-written file) are exactly what a scripted test misses.

**Use cases.** QAJitsu explores its own `qj` command in the demo; a platform team explores its deployment CLI before a
release.

## Exploration through MCP while writing specs

**How it works.** The author can look at the running application through MCP servers (for example Playwright MCP) to
find selectors: `mcp.servers` in the project config, only the listed tools, every call through the guard and the
journal, URLs checked against the environment allowlist, nothing stored as results or evidence.

**Why.** Specs written against the real page need fewer heals, and keeping MCP calls inside the guard means a tool
server cannot become a back door around it.

**Use cases.** A single-page application whose elements have no test ids: the author checks the accessible names on
the live page before writing selectors.
