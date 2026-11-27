interface DependencyNode {
  id: string;
  dependencies: readonly string[];
}

export function findDependencyIssues(nodes: readonly DependencyNode[]): string[] {
  const issues: string[] = [];
  const byId = new Map(nodes.map((node) => [node.id, node]));

  for (const node of nodes) {
    for (const dependency of node.dependencies) {
      if (dependency === node.id) {
        issues.push(`ticket "${node.id}" depends on itself`);
      } else if (!byId.has(dependency)) {
        issues.push(`ticket "${node.id}" depends on unknown ticket "${dependency}"`);
      }
    }
  }

  const state = new Map<string, 'visiting' | 'done'>();
  const path: string[] = [];
  const visit = (id: string): void => {
    const current = state.get(id);
    if (current === 'done') return;
    if (current === 'visiting') {
      issues.push(`dependency cycle: ${[...path.slice(path.indexOf(id)), id].join(' -> ')}`);
      return;
    }
    state.set(id, 'visiting');
    path.push(id);
    for (const dependency of byId.get(id)?.dependencies ?? []) {
      if (dependency !== id && byId.has(dependency)) visit(dependency);
    }
    path.pop();
    state.set(id, 'done');
  };
  for (const node of nodes) visit(node.id);

  return issues;
}
