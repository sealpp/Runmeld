import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileReferences } from '../artifacts.ts';
import { handoff } from './step.ts';
import type { ScenarioStep } from './step.ts';

const BOOKINGS = [
  { title: '版画入门', time: '周六 10:00', capacity: 12, booked: 9, expected: 3 },
  { title: '植物拓印', time: '周六 14:00', capacity: 8, booked: 8, expected: 0 },
  { title: '旧物装订', time: '周日 10:00', capacity: 6, booked: 8, expected: 0 },
];

function workshopPage(cards: string[]): string {
  return `<!doctype html>
<html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>周末工作坊</title><style>
body{max-width:46rem;margin:3rem auto;padding:0 1.5rem;color:#19392e;background:#f5f8f5;font:1rem/1.6 system-ui,sans-serif}
ul{display:grid;gap:1rem;padding:0;list-style:none}li{padding:1rem 1.5rem;border:1px solid #b6cdc0;border-radius:.7rem;background:white}
h2,p{margin:.25rem 0}strong{color:#116246}#available:checked~ul li[data-remaining="0"]{display:none}</style>
<main><h1>社区周末工作坊</h1><p>场次与剩余名额来自本周的预约表。</p>
<input type="checkbox" id="available"> <label for="available">只看有名额的场次</label>
<ul>${cards.join('\n')}</ul></main></html>`;
}

export const workshopSteps: ScenarioStep[] = [
  {
    id: 'workshop-brief', objective: '把报名需求写成页面验收规则', criterion: '规则覆盖剩余名额和场次筛选。', parallelReadOnly: true, delayMs: 1100,
    run(spec) {
      const output = `# 工作坊页面设计\n\n${spec.context.request}\n\n- 每张卡片显示场次、时间和剩余名额。\n- 剩余名额的下限为零。\n- 开启筛选后仅保留剩余名额大于零的场次。`;
      return { summary: '确定卡片字段、名额下限和筛选规则。', output,
        check: { passed: output.includes('下限为零') && output.includes('开启筛选'), detail: '设计稿记录了名额边界和筛选条件。' } };
    },
  },
  {
    id: 'workshop-bookings', objective: '从预约表提取三种名额边界', criterion: '样本分别覆盖有余位、刚满和超额预约。', parallelReadOnly: true, delayMs: 750,
    reads: { workspace: '读取工作坊的三条预约记录。' },
    run() {
      const differences = BOOKINGS.map(({ capacity, booked }) => Math.sign(capacity - booked));
      return { summary: '整理三场活动，旧物装订有 6 个席位、8 个预约。', output: JSON.stringify(BOOKINGS, null, 2),
        check: { passed: new Set(differences).size === 3, detail: '三个测试样本的预期剩余名额依次为 3、0、0。' } };
    },
  },
  {
    id: 'workshop-page', objective: '实现活动页并用预约数据验收', criterion: '页面显示三个预期名额，筛选后只保留有余位的场次。',
    dependencies: ['workshop-brief', 'workshop-bookings'], maxAttempts: 2,
    reads: { workspace: '加载已验收的页面规则和预约样本。' }, writes: { workspace: '保存本次页面和名额验收记录。' },
    run(spec, files) {
      const design = handoff(spec, 'workshop-brief').output;
      const bookings: typeof BOOKINGS = JSON.parse(handoff(spec, 'workshop-bookings').output);
      const cards = bookings.map(({ title, time, capacity, booked }) => {
        const difference = capacity - booked;
        const remaining = spec.attemptNo === 1 ? difference : Math.max(0, difference);
        return `<li data-remaining="${remaining}"><h2>${title}</h2><p>${time}</p><strong>${remaining === 0 ? '已满员' : `剩余 ${remaining} 席`}</strong></li>`;
      });
      const folder = files.create(spec, undefined).workspace;
      writeFileSync(join(folder, 'index.html'), workshopPage(cards));
      const html = Buffer.from(files.list(spec)[0]!.content).toString('utf8');
      const rendered = Array.from(html.matchAll(/<li data-remaining="(-?\d+)"/g), ([, count]) => Number(count));
      const rows = bookings.map(({ title, expected }, index) => `| ${title} | ${expected} | ${rendered[index]} |`);
      const issues = bookings.flatMap(({ title, expected }, index) => expected === rendered[index] ? [] : [`${title}应显示 ${expected} 席，页面显示 ${rendered[index]} 席。`]);
      const passed = issues.length === 0 && rendered.length === bookings.length && html.includes('#available:checked~ul li[data-remaining="0"]');
      const summary = passed ? '三场活动的名额均正确，筛选后只显示版画入门。' : issues.join(' ');
      const output = `# 工作坊页面验收\n\n${summary}\n\n| 场次 | 预期剩余 | 页面剩余 |\n|---|---:|---:|\n${rows.join('\n')}`;
      writeFileSync(join(folder, 'design.md'), design);
      writeFileSync(join(folder, 'acceptance.md'), output);
      return { summary, output, issues, check: { passed, detail: `从本次 index.html 提取名额：${rendered.join('、')}。` }, artifacts: fileReferences(files.list(spec)) };
    },
  },
  {
    id: 'workshop-release', objective: '打包验收通过的页面和回归样本', criterion: '交付包保留已验收页面的哈希，并附可复用的边界样本。',
    dependencies: ['workshop-page', 'workshop-bookings'], reads: { workspace: '读取验收通过的页面和预约表。' },
    writes: { tools: '将三个名额边界收录为可复用的回归样本。' },
    run(spec, files) {
      const page = handoff(spec, 'workshop-page');
      const from = { taskId: spec.taskId, attemptId: page.attemptId };
      const approved = files.listApproved(from, page.artifacts);
      const folder = files.create(spec, from).workspace;
      writeFileSync(join(folder, 'booking-cases.json'), handoff(spec, 'workshop-bookings').output);
      const artifacts = fileReferences(files.list(spec));
      const passed = approved.every(({ path, sha256 }) => artifacts.some(({ uri, hash }) => path === uri && sha256 === hash));
      return { summary: '活动页、设计说明、验收记录和回归样本已打包。', output: page.output, artifacts,
        check: { passed, detail: '打包时重新比对已验收文件的 SHA-256。' } };
    },
  },
];
