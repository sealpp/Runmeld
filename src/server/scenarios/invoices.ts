import { handoff } from './step.ts';
import type { ScenarioStep } from './step.ts';

const PURCHASES = [
  { order: 'PO-31', item: '展位灯架', quantity: 4, unitCents: 25_000 },
  { order: 'PO-32', item: '展板支架', quantity: 6, unitCents: 8_000 },
];
const BILLS = [
  { invoice: 'INV-81', order: 'PO-31', quantity: 4, totalCents: 100_000 },
  { invoice: 'INV-82', order: 'PO-32', quantity: 6, totalCents: 48_000 },
];
const RECEIPTS = [
  { receipt: 'GR-51', order: 'PO-31', quantity: 4 },
  { receipt: 'GR-52', order: 'PO-32', quantity: 6 },
];

export const invoiceSteps: ScenarioStep[] = [
  {
    id: 'invoice-register', objective: '按采购单号索引发票和收货记录', criterion: '每张发票都能找到原始采购行。',
    reads: { workspace: '打开本批展会物料的采购单、发票和收货单。' },
    run(spec) {
      const receipts = spec.ticket.mock?.fixture?.variant === 'complete' ? RECEIPTS : RECEIPTS.slice(0, 1);
      const data = { purchases: PURCHASES, bills: BILLS, receipts };
      return { summary: `已登记 2 张采购单、2 张发票和 ${receipts.length} 张收货单。`, output: JSON.stringify(data, null, 2),
        check: { passed: BILLS.every((bill) => PURCHASES.some(({ order }) => bill.order === order)), detail: 'INV-81 和 INV-82 均有对应采购单。' } };
    },
  },
  {
    id: 'invoice-match', objective: '逐笔核对数量、单价和收货凭据', criterion: '每行都具备收货凭据，且发票数量与金额一致。',
    dependencies: ['invoice-register'], waitForEvidence: true,
    run(spec) {
      const data: { purchases: typeof PURCHASES; bills: typeof BILLS; receipts: typeof RECEIPTS } = JSON.parse(handoff(spec, 'invoice-register').output);
      const issues: string[] = [];
      let reconciled = 0;
      let missing = false;
      const rows = data.bills.map((bill) => {
        const purchase = data.purchases.find(({ order }) => bill.order === order)!;
        const receipt = data.receipts.find(({ order }) => bill.order === order);
        const amount = (bill.totalCents / 100).toFixed(2);
        const matches = receipt?.quantity === bill.quantity && purchase.quantity === bill.quantity && purchase.unitCents * bill.quantity === bill.totalCents;
        if (matches) reconciled++;
        else if (!receipt) { missing = true; issues.push(`${bill.invoice} 缺少 ${purchase.item}的收货单，${amount} 元待核实。`); }
        else issues.push(`${bill.invoice} 的数量或票面金额与采购记录有差异。`);
        return `| ${purchase.item} | ${bill.order} | ${bill.invoice} | ${receipt?.receipt ?? '待补'} | ${bill.quantity} | ${amount} | ${matches ? '相符' : '待核实'} |`;
      });
      const summary = `${reconciled} / ${data.bills.length} 笔已核实。${issues.join('')}`;
      const output = `| 物料 | 采购单 | 发票 | 收货单 | 数量 | 票面金额（元） | 结果 |\n|---|---|---|---:|---:|---:|---|\n${rows.join('\n')}`;
      return { summary, output, issues, check: missing ? null : { passed: issues.length === 0, detail: summary } };
    },
  },
  {
    id: 'invoice-statement', objective: '汇总已核实的款项供财务复核', criterion: '复核清单列出两张发票、各自的收货凭据和总金额。',
    dependencies: ['invoice-register', 'invoice-match'], review: true,
    run(spec) {
      const { bills }: { bills: typeof BILLS } = JSON.parse(handoff(spec, 'invoice-register').output);
      const table = handoff(spec, 'invoice-match').output;
      const total = bills.reduce((sum, bill) => sum + bill.totalCents, 0) / 100;
      const output = `# 展会物料采购复核清单\n\n${table}\n\n本批合计 ${total.toFixed(2)} 元，已核对 ${bills.length} 笔。请财务依据原始单据复核。`;
      return { summary: `两笔物料共 ${total.toFixed(2)} 元，清单已备好。`, output,
        check: { passed: bills.every(({ invoice }) => table.includes(invoice)) && RECEIPTS.every(({ receipt }) => table.includes(receipt)), detail: '可逐行追溯到采购单、发票和收货单。' } };
    },
  },
];
