<p align="center">
  <img src="assets/logo.svg" alt="Runmeld logo" width="180">
</p>

<h1 align="center">Runmeld</h1>

<p align="center"><em>Compose intelligence. Execute intent.</em></p>

A task-centric runtime for composing, scheduling, and executing heterogeneous AI capabilities with isolated context and verifiable outcomes.

The workspace opens on your most recently used **project channel**. If no channel exists, describe the work you want to organize and Runmeld suggests a channel name and description for confirmation. A channel is the project context for its requests, tasks, resources, and accepted results. Submit work in **频道动态**, answer clarification requests there, and inspect tickets from **任务队列**. The experimental scenarios remain in a separate demo area.

## Quick Start

Use Node.js 24 and pnpm 12.6. From the repository root, start the local workspace.

```sh
pnpm install --frozen-lockfile
pnpm build
pnpm start
```

Open the [local workspace](http://127.0.0.1:4181) and choose **服务商设置**. Runmeld keeps the local workspace on port `4181`. `pnpm dev` uses the same strict port for live reload, while `pnpm start` serves the built dashboard and watches backend source changes. Add an upstream using its API base URL (including `/v1` or the provider's API prefix) and a key if required. Use **获取模型** to load its catalog. Choose an upstream and model for each role, or enter an exact model ID directly. Use **测试** to check a role's current selection, then **保存配置** to use it for new requests. The main entry is scoped to a project channel. The MVP creates one local member and one channel per local project, with monorepo subdirectories handled by individual Tickets.

- **Automatic delivery** lets Planner choose writing, research, or code execution from the request and its attachments. Configure a Planner model and any models or Agent resources you want it to use. Writing and review requests default to a 300-second timeout per attempt, adjustable per upstream in **服务商设置**. Set it to `0` for no local timeout. The finished text can be downloaded as Markdown.
- **Code execution** uses the Codex SDK and a model that supports streamed `/responses` with tool calls. Agent execution has no local time limit by default. Set **Agent 执行超时（秒）** to a positive value when a finite limit is needed, or leave it empty/`0` for no local timeout. Use the stop control to cancel a running agent. Enter a separate Codex URL and key if your gateway publishes different routes. Project files and uploaded attachments are assembled into the isolated Attempt workspace. The finished workspace can be downloaded as a ZIP.

For a local Magpie gateway, choose **添加本机 Magpie** to fill in its default base URL. You can select any model ID or route the gateway exposes. Open **查看架构回放** to see the project-channel input, route decision, Controller dispatch a ticket to the `ExecutionAssembler`, receive the resolved configuration, and start an executor. Complex plans also have a separate dependency graph.

Open **场景演示** to run a workshop website build, a database selection study, or an invoice reconciliation with local fixtures. **启动并行演示** opens the dedicated demo monitor with the workshop and research tasks running together. Each scenario also has a replay and a downloadable result. These examples run offline without an API key.

`data/` holds local conversations and events in SQLite, service settings in `settings.json`, and per-attempt Codex workspaces. Keys saved through the settings page are stored in that local file. To reset the workspace, stop the server and remove `data/`. The app recreates the directory when it starts.

Use `pnpm dev` for live reload and `pnpm check` for type checking and tests. The Codex integration test runs against a local Responses fixture when `RUNMELD_TEST_CODEX=1` is set.

## License

To be determined.
