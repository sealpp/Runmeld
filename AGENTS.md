# AGENTS.md

Guidance for AI coding agents working in this repository.

## Project Overview

Runmeld is an open-source project in early development.

## Repository Layout

- `.agents/` — agent-facing configuration and resources
- `me_Runmeld/` — a private, independently versioned workspace for the maintainer's non-public working materials; it is not part of this repository. All private content of that kind must live inside that directory only — never place, reference, or disclose any of it in this repository's directories, files, or documentation.
- `refs/` — reference materials and third-party source code, ignored by git and never committed

## Commit Convention

- Use Conventional Commits (`feat`, `fix`, `docs`, `ci`, `chore`, and so on), with concise English messages.
- For complex tasks, group related changes into focused commits that can each be reviewed and verified independently.

## Working Rules

- Prioritize core MVP functionality and desktop layouts. Defer narrow-screen adaptation during this phase.
- Keep the public repository free of private or personal content.
- Do not commit anything under `refs/`; it is for local reference only.
