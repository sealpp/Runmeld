import { handoff } from './step.ts';
import type { ScenarioStep } from './step.ts';

const SOURCES = [
  { product: 'SQLite', topic: '部署', title: 'Appropriate Uses For SQLite', url: 'https://sqlite.org/whentouse.html', finding: 'SQLite 适合设备本地存储，应用可以直接访问本地数据库文件。' },
  { product: 'SQLite', topic: '并发', title: 'Write-Ahead Logging', url: 'https://sqlite.org/wal.html', finding: 'WAL 允许读写并行，同一数据库在同一时刻仍只有一个写入者。' },
  { product: 'PostgreSQL', topic: '部署', title: 'Architectural Fundamentals', url: 'https://www.postgresql.org/docs/current/tutorial-arch.html', finding: 'PostgreSQL 使用客户端和服务端架构，可为多个客户端建立连接。' },
  { product: 'PostgreSQL', topic: '并发', title: 'Introduction to MVCC', url: 'https://www.postgresql.org/docs/current/mvcc-intro.html', finding: '多版本并发控制给语句提供一致的数据视图，适用于多个会话并发访问。' },
];

function collectSources(id: string, product: string, delayMs: number): ScenarioStep {
  return {
    id, objective: `检索 ${product} 的部署和并发依据`, criterion: '两个研究问题都有对应的官方文档。', dependencies: ['research-brief'],
    parallelReadOnly: true, delayMs,
    reads: { mcp: `检索本地保存的 ${product} 官方资料卡。` },
    run(spec) {
      const topics: string[] = JSON.parse(handoff(spec, 'research-brief').output).topics;
      const hits = SOURCES.filter((source) => source.product === product && topics.includes(source.topic));
      return { summary: `${product} 的 ${hits.length} 张资料卡已附原文链接。`, output: JSON.stringify(hits, null, 2),
        check: { passed: topics.every((topic) => hits.some((source) => source.topic === topic)), detail: hits.map(({ title }) => title).join('、') } };
    },
  };
}

export const researchSteps: ScenarioStep[] = [
  {
    id: 'research-brief', objective: '界定现场和总部各自的研究问题', criterion: '研究范围覆盖离线部署和多人写入。',
    run(spec) {
      const request = spec.context.request ?? '';
      const topics = ['部署', '并发'];
      return { summary: '将选型问题分为现场断网登记和总部多人更正两部分。', output: JSON.stringify({ request, topics }, null, 2),
        check: { passed: request.includes('离线') && request.includes('同时'), detail: '委托同时给出了离线环境和并发写入条件。' } };
    },
  },
  collectSources('research-sqlite', 'SQLite', 1200),
  collectSources('research-postgres', 'PostgreSQL', 1800),
  {
    id: 'research-compare', objective: '按部署与并发交叉核对两组来源', criterion: '两个产品与两个维度的每个组合都有独立出处。',
    dependencies: ['research-sqlite', 'research-postgres'], review: true,
    writes: { memory: '将核对过的结论和出处写入本次调研的证据表。' },
    run(spec) {
      const sources = spec.ticket.dependencies.flatMap((id): typeof SOURCES => JSON.parse(handoff(spec, id).output));
      const rows = sources.map(({ product, topic, finding, title, url }) => `| ${product} | ${topic} | ${finding} [${title}](${url}) |`);
      const covered = ['SQLite', 'PostgreSQL'].every((product) => ['部署', '并发'].every((topic) => sources.some((card) => card.product === product && card.topic === topic)));
      const output = `| 产品 | 维度 | 依据 |\n|---|---|---|\n${rows.join('\n')}`;
      return { summary: '把两组检索结果汇成四格对照表，每格保留对应原文。', output,
        check: { passed: covered && new Set(sources.map(({ url }) => url)).size === 4, detail: '已核对四个组合及四个来源地址。' } };
    },
  },
  {
    id: 'research-report', objective: '撰写选型建议并列出待验证问题', criterion: '建议对应两种使用环境，保留引用并明确验证范围。', dependencies: ['research-brief', 'research-compare'],
    run(spec) {
      const brief: { request: string } = JSON.parse(handoff(spec, 'research-brief').output);
      const matrix = handoff(spec, 'research-compare').output;
      const output = `# 巡展登记系统的数据库选型\n\n${brief.request}\n\n## 建议\n\n现场笔记本采用 SQLite，把登记保存在本地。总部用 PostgreSQL 集中接收各站点的数据，供多位同事同时更正。为每次登记分配稳定编号，并约定重复上传和同一条记录冲突时的处理规则。\n\n## 官方资料对照\n\n${matrix}\n\n## 试点要验证什么\n\n先用一场巡展演练断网、恢复和重复上传，再用两名总部操作员同时更正同一条记录。记录冲突数量和人工处理时间。本文引用本地资料快照，吞吐量与同步成本仍待实测。`;
      const links = SOURCES.filter(({ url }) => output.includes(`](${url})`)).length;
      return { summary: '选型报告已写明现场方案、总部方案以及断网恢复试点。', output,
        check: { passed: links === SOURCES.length && output.includes('仍待实测'), detail: `报告保留 ${links} 个官方来源，并标明尚待实测的问题。` } };
    },
  },
];
