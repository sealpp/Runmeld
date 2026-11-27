<p align="center">
  <img src="assets/logo.svg" alt="Runmeld logo" width="180">
</p>

<h1 align="center">Runmeld</h1>

<p align="center"><em>Compose intelligence. Execute intent.</em></p>

A task-centric runtime for composing, scheduling, and executing heterogeneous AI capabilities with isolated context and verifiable outcomes.

Describe a project task in the local workspace. Runmeld accepts the request through a project channel, decides whether it starts a new task or continues an existing one, plans the work, assigns each ticket to a configured model, and returns publishable text or a downloadable Codex project. Open the run record to inspect ticket dependencies, execution profiles, route context, and event replay.

## Quick Start

Use Node.js 24 and pnpm 12.6. From the repository root, start the local workspace.

```sh
pnpm install --frozen-lockfile
pnpm build
pnpm start
```

Open the [local workspace](http://127.0.0.1:4173) and choose **服务商设置**. Add an upstream using its API base URL (including `/v1` or the provider's API prefix) and a key if required. Use **获取模型** to load its catalog. Choose an upstream and model for each role, or enter an exact model ID directly. Use **测试** to check a role's current selection, then **保存配置** to use it for new requests. The main entry is scoped to a project channel. The MVP creates one local member and one channel per local project, with monorepo subdirectories handled by individual Tickets.

- **Theme content** uses `/chat/completions` for planning, writing, and review. Set a planner model and optionally choose separate writing and review models. Writing and review requests default to a 300-second timeout per attempt, adjustable per upstream in **服务商设置**. Set it to `0` for no local timeout. The finished text can be downloaded as Markdown.
- **Code projects** use the Codex SDK and a model that supports streamed `/responses` with tool calls. Agent execution has no local time limit by default. Set **Agent 执行超时（秒）** to a positive value when a finite limit is needed, or leave it empty/`0` for no local timeout. Use the stop control to cancel a running agent. Enter a separate Codex URL and key if your gateway publishes different routes. Choose **新建隔离项目** or select an existing project from `data/projects/`. To make a local project selectable, put a copy of its files in a subfolder such as `data/projects/room-game/`. A follow-up request in the same project channel can continue from an accepted delivery through a new Task relation. The finished workspace can be downloaded as a ZIP.

For a local Magpie gateway, choose **添加本机 Magpie** to fill in its default base URL. You can select any model ID or route the gateway exposes. Open **查看架构回放** to see the project-channel input, route decision, Controller dispatch a ticket to the `ExecutionAssembler`, receive the resolved configuration, and start an executor. Complex plans also have a separate dependency graph.

Open **场景演示** to run a workshop website build, a database selection study, or an invoice reconciliation with local fixtures. In the research and workshop examples, **并行片段** jumps to the recorded overlap between two read-only executors. **关键片段** also shows when a downstream ticket receives both accepted results. Change the research allowance or receipt set to compare outcomes, or download the accepted deliverable. These examples run offline without an API key.

`data/` holds local conversations and events in SQLite, service settings in `settings.json`, and per-attempt Codex workspaces. Keys saved through the settings page are stored in that local file. To reset the workspace, stop the server and remove `data/`. The app recreates the directory when it starts.

Use `pnpm dev` for live reload and `pnpm check` for type checking and tests. The Codex integration test runs against a local Responses fixture when `RUNMELD_TEST_CODEX=1` is set.

## License

To be determined.
