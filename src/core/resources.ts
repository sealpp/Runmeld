export const EXECUTION_RESOURCES = ['workspace', 'models', 'tools', 'mcp', 'skills', 'agents', 'memory', 'web-guidance'] as const;
export type ExecutionResource = (typeof EXECUTION_RESOURCES)[number];
