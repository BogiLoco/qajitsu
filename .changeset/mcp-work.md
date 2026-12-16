---
"@qajitsu/core": minor
"@qajitsu/cli": minor
"@qajitsu/agents": minor
---

Work started by an external agent (REQ-GEN-16/AC4–AC7): console jobs record whether a person (`console`) or an agent
through the QAJitsu MCP server (`mcp`) started them, and the job page says so. `startAgentWork`, `cancelAgentWork`,
`agentJobs` and `approvalRequest` let the in-repo MCP server start fetch, plan, run, resume and explore with the
console's limits, after the environment allowlist and the production ban and, for a run, an approved plan whose hash
matches; it cancels only the agent's own jobs and never approves.
An explore goal set by an agent reaches the explorer as untrusted data (`QAJITSU_JOB_VIA=mcp`, set by the console only).
