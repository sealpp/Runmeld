import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { MockExecutor } from '../adapters/mock.ts';
import { Controller } from '../core/controller.ts';
import { errorMessage, RunmeldError } from '../core/errors.ts';
import { DEFAULT_PROFILES } from '../core/profiles.ts';
import { accountedTokens } from '../core/scheduler.ts';
import type { TaskRecord, TaskSnapshot } from '../core/types.ts';
import { RuleDecisionEngine } from '../decision/rule.ts';
import { SqliteStore } from '../store/sqlite.ts';
import { EvidenceVerifier } from '../verification/evidence.ts';

const HELP = `Usage: pnpm runmeld <command> [argument] [--db <path>] [--json]

  init                Create the local database
  create <spec.json>  Save a task without starting it
  run <spec.json>     Create a task and run it to an outcome
  resume <task-id>    Continue a saved task
  pause <task-id>     Pause a running task
  cancel <task-id>    Request cancellation
  tasks               List tasks
  inspect <task-id>   Show tickets, attempts and event history
  profiles [task-id]  List default or task-specific mock profiles
  stats <task-id>     Show attempt counts and simulated token usage

The default database is .runmeld/state.db. All execution is simulated.`;

const ARITY = new Map([
  ['init', 0], ['create', 1], ['run', 1], ['resume', 1], ['pause', 1], ['cancel', 1],
  ['tasks', 0], ['inspect', 1], ['profiles', 1], ['stats', 1],
]);

function readSpec(path: string): unknown {
  try {
    return JSON.parse(readFileSync(path, 'utf8').replace(/^\uFEFF/, '')) as unknown;
  } catch (error) {
    throw new RunmeldError(`cannot read task spec "${path}": ${errorMessage(error)}`);
  }
}

function print(json: boolean, data: unknown, text: string): void {
  console.log(json ? JSON.stringify(data, null, 2) : text);
}

function taskLine(task: TaskRecord): string {
  return `${task.id}\t${task.status}${task.statusReason ? ` (${task.statusReason})` : ''}\t${task.goal}`;
}

function printSnapshot(json: boolean, snapshot: TaskSnapshot, inspect = false): void {
  const { task, tickets, attempts, events } = snapshot;
  if (json) {
    print(true, {
      ...snapshot,
      attempts: attempts.map(({ leaseOwner: _owner, leaseToken: _token, ...attempt }) => attempt),
    }, '');
    return;
  }
  console.log(taskLine(task));
  if (snapshot.cancelRequested) console.log('Cancellation requested.');
  for (const ticket of tickets) {
    console.log(`  ${ticket.id}\t${ticket.status}${ticket.statusReason ? ` (${ticket.statusReason})` : ''}\t${ticket.spec.objective}`);
  }
  if (inspect) {
    console.log('\nAttempts');
    for (const attempt of attempts) {
      const tokens = attempt.usage?.totalTokens;
      const usage = typeof tokens === 'number' ? `${tokens} simulated tokens` : 'usage unknown';
      console.log(`  ${attempt.ticketId} #${attempt.attemptNo}\t${attempt.status}\t${attempt.profile.id}\t${usage}`);
    }
    console.log('\nEvents');
    for (const event of events) {
      console.log(`  ${event.seq}\t${event.type}\t${event.ticketId ?? '-'}\t${JSON.stringify(event.payload)}`);
    }
  }
}

async function runTask(controller: Controller, id: string, json: boolean): Promise<number> {
  const cancel = () => {
    try {
      controller.cancel(id);
    } catch (error) {
      console.error(`runmeld: ${errorMessage(error)}`);
    }
  };
  process.on('SIGINT', cancel);
  try {
    const snapshot = await controller.run(id);
    printSnapshot(json, snapshot);
    if (snapshot.task.status === 'CANCELLED') return 130;
    return snapshot.task.status === 'COMPLETED' ? 0 : 2;
  } finally {
    process.off('SIGINT', cancel);
  }
}

async function main(): Promise<number> {
  const { values, positionals } = parseArgs({
    options: {
      db: { type: 'string' },
      json: { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
    },
    allowPositionals: true,
  });
  const [command, argument, ...extra] = positionals;
  if (values.help || !command) {
    console.log(HELP);
    return 0;
  }
  const arity = ARITY.get(command);
  if (arity === undefined || extra.length > 0 || (arity === 0 && argument !== undefined)
    || (arity === 1 && !argument && command !== 'profiles')) {
    throw new RunmeldError('invalid command or arguments (see --help)');
  }
  const json = values.json ?? false;
  if (command === 'profiles' && !argument) {
    print(json, DEFAULT_PROFILES, DEFAULT_PROFILES.map(formatProfile).join('\n'));
    return 0;
  }

  const databasePath = resolve(values.db ?? '.runmeld/state.db');
  if (command === 'init' || command === 'run' || command === 'create') {
    mkdirSync(dirname(databasePath), { recursive: true });
  } else if (!existsSync(databasePath)) {
    throw new RunmeldError(`database "${databasePath}" does not exist (use init or run)`);
  }
  const store = new SqliteStore(databasePath);
  try {
    const controller = new Controller(store, new MockExecutor(), new RuleDecisionEngine(), new EvidenceVerifier());
    switch (command) {
      case 'init':
        print(json, { databasePath }, `Initialized ${databasePath}`);
        break;
      case 'create': {
        const task = controller.create(readSpec(argument!));
        print(json, task, taskLine(task));
        break;
      }
      case 'run':
        return await runTask(controller, controller.create(readSpec(argument!)).id, json);
      case 'resume':
        controller.resume(argument!);
        return await runTask(controller, argument!, json);
      case 'pause':
        printSnapshot(json, controller.pause(argument!));
        break;
      case 'cancel':
        printSnapshot(json, controller.cancel(argument!));
        break;
      case 'tasks': {
        const tasks = store.list();
        print(json, tasks, tasks.map(taskLine).join('\n') || 'No tasks.');
        break;
      }
      case 'inspect':
        printSnapshot(json, store.inspect(argument!), true);
        break;
      case 'profiles': {
        const { profiles } = store.read(argument!);
        print(json, profiles, profiles.map(formatProfile).join('\n'));
        break;
      }
      case 'stats': {
        const state = store.read(argument!);
        const dispatched = state.attempts.filter(({ startedAt }) => startedAt !== null);
        const reportedTokens = dispatched.reduce((total, { usage }) => total + (usage?.totalTokens ?? 0), 0);
        const unknownUsage = dispatched.filter(({ usage }) => usage?.totalTokens == null).length;
        const stats = {
          taskId: state.task.id, mode: 'mock', attempts: state.attempts.length, dispatched: dispatched.length,
          reportedTokens, accountedTokens: accountedTokens(state), unknownUsage,
        };
        print(json, stats, `${stats.taskId}\t${stats.attempts} attempts\t${reportedTokens} simulated tokens reported\t${stats.accountedTokens} accounted\t${unknownUsage} unknown`);
        break;
      }
    }
    return 0;
  } finally {
    store.close();
  }
}

function formatProfile(profile: { id: string; tier: string; capabilities: string[] }): string {
  return `${profile.id}\t${profile.tier}\t${profile.capabilities.join(', ') || '-'}`;
}

try {
  process.exitCode = await main();
} catch (error) {
  console.error(`runmeld: ${errorMessage(error)}`);
  process.exitCode = 1;
}
