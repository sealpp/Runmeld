import { Archive, BookOpen, Bot, Brain, Cpu, FolderCode, Globe2, Layers, LogIn, Network, Plug, Workflow, Wrench } from 'lucide-react';
import type { ExecutionResource } from '../../src/core/resources.ts';
import type { Module } from './architecture-layout.ts';

export const MODULES = {
  input: { icon: LogIn, description: '接收请求', kind: 'port' },
  planner: { icon: Workflow, description: '拆分任务', kind: 'module' },
  context: { icon: Archive, description: '', kind: 'state' },
  controller: { icon: Network, description: '派发与验收', kind: 'module' },
  assembler: { icon: Layers, description: '为票据组装执行配置', kind: 'module' },
} as const satisfies Record<Module, object>;

export const RESOURCES = {
  workspace: { icon: FolderCode, label: '项目工作区', available: true, kind: 'storage' },
  models: { icon: Cpu, label: '模型提供方', available: true, kind: 'service' },
  tools: { icon: Wrench, label: '工具库', available: true, kind: 'library' },
  mcp: { icon: Plug, label: 'MCP 库', available: false, kind: 'library' },
  skills: { icon: BookOpen, label: 'Skill 库', available: true, kind: 'library' },
  agents: { icon: Bot, label: 'Agent 配置', available: true, kind: 'library' },
  memory: { icon: Brain, label: '记忆库', available: true, kind: 'storage' },
  'web-guidance': { icon: Globe2, label: 'Web 指南', available: true, kind: 'library' },
} as const satisfies Record<ExecutionResource, object>;
