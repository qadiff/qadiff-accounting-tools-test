export type AccountKind = 'cash' | 'asset' | 'liability' | 'equity' | 'revenue' | 'expense';
export type Activity = 'operating' | 'investing' | 'financing' | 'transfer';

interface Posting {
  account: string;
  side: 'debit' | 'credit';
  amount: string;
  activity?: Activity;
}

export interface Lesson {
  id: string;
  title: string;
  description?: string;
  grade: number;
  category: string;
  topicIds?: string[];
  accounts: { id: string; name: string; kind: AccountKind }[];
  opening: Posting[];
  entries: { id: string; memo: string; lines: Posting[] }[];
  guide?: { profitAndLoss: string; balanceSheet: string; cashFlow: string; tryIt: string };
  questions?: { id: string; prompt: string; unit?: string; options?: string[] }[];
  sourceTables?: { title: string; headers: string[]; rows: string[][] }[];
  source: { label: string; url: string };
}

interface StatementSection {
  lines: { account: string; amount: string }[];
  total: string;
}

interface LedgerRow {
  account: string;
  unit: string;
  opening: string;
  debit: string;
  credit: string;
  closing: string;
}

export interface WebReport {
  unit: string;
  profitAndLoss: { revenue: StatementSection; expenses: StatementSection; netIncome: string };
  balanceSheet: {
    assets: StatementSection;
    liabilities: StatementSection;
    equity: StatementSection;
    openingUnclosedIncome: string;
    periodNetIncome: string;
    totalEquity: string;
    cashAndEquivalents: string;
  };
  cashFlow: Record<'openingCash' | 'operating' | 'investing' | 'financing' | 'netChange' | 'closingCash', string>;
  ledger: { rows: LedgerRow[]; carryForward: { account: string; unit: string; amount: string }[] };
  matchesExample: boolean;
}

const signed = (line: Posting) => BigInt(line.amount) * (line.side === 'debit' ? 1n : -1n);

function total<T>(rows: T[], amount: (row: T) => bigint): bigint {
  return rows.reduce((sum, row) => sum + amount(row), 0n);
}

// Independent, deliberately scan-based integer reference for these modest classroom ledgers.
export function reference(lesson: Lesson): WebReport {
  const postings = lesson.entries.flatMap(entry => entry.lines);
  const accounts = [...new Set([...lesson.opening, ...postings].map(line => line.account))].sort();
  const kinds = new Map(lesson.accounts.map(account => [account.id, account.kind]));
  const rows = accounts.map(account => {
    const opening = total(lesson.opening.filter(line => line.account === account), signed);
    const current = postings.filter(line => line.account === account);
    const debit = total(current.filter(line => line.side === 'debit'), line => BigInt(line.amount));
    const credit = total(current.filter(line => line.side === 'credit'), line => BigInt(line.amount));
    return { account, kind: kinds.get(account), opening, debit, credit, closing: opening + debit - credit };
  });
  const section = (kindsToInclude: AccountKind[], amount: (row: typeof rows[number]) => bigint) => {
    const members = rows.filter(row => row.kind && kindsToInclude.includes(row.kind));
    return {
      lines: members.map(row => ({ account: row.account, amount: String(amount(row)) })),
      total: String(total(members, amount)),
    };
  };
  const revenue = section(['revenue'], row => row.credit - row.debit);
  const expenses = section(['expense'], row => row.debit - row.credit);
  const netIncome = BigInt(revenue.total) - BigInt(expenses.total);
  const assets = section(['asset', 'cash'], row => row.closing);
  const liabilities = section(['liability'], row => -row.closing);
  const equity = section(['equity'], row => -row.closing);
  const openingUnclosedIncome = -total(rows.filter(row => row.kind === 'revenue' || row.kind === 'expense'), row => row.opening);
  const cash = rows.filter(row => row.kind === 'cash');
  const openingCash = total(cash, row => row.opening);
  const closingCash = total(cash, row => row.closing);
  const activity = (name: Activity) => total(postings.filter(line => line.activity === name), signed);
  const operating = activity('operating');
  const investing = activity('investing');
  const financing = activity('financing');
  const totalEquity = BigInt(equity.total) + openingUnclosedIncome + netIncome;
  return {
    unit: 'JPY',
    profitAndLoss: { revenue, expenses, netIncome: String(netIncome) },
    balanceSheet: {
      assets, liabilities, equity, openingUnclosedIncome: String(openingUnclosedIncome),
      periodNetIncome: String(netIncome), totalEquity: String(totalEquity), cashAndEquivalents: String(closingCash),
    },
    cashFlow: {
      openingCash: String(openingCash), closingCash: String(closingCash),
      operating: String(operating), investing: String(investing), financing: String(financing),
      netChange: String(operating + investing + financing),
    },
    ledger: {
      rows: rows.map(row => ({
        account: row.account, unit: 'JPY', opening: String(row.opening),
        debit: String(row.debit), credit: String(row.credit), closing: String(row.closing),
      })),
      carryForward: rows.filter(row => row.closing !== 0n).map(row =>
        ({ account: row.account, unit: 'JPY', amount: String(row.closing) })),
    },
    matchesExample: true,
  };
}

export function sortedReport(report: WebReport): WebReport {
  const byAccount = (left: { account: string }, right: { account: string }) =>
    left.account < right.account ? -1 : left.account === right.account ? 0 : 1;
  const { profitAndLoss: pl, balanceSheet: bs, ledger } = report;
  const section = ({ lines, total }: StatementSection) => ({ lines: [...lines].sort(byAccount), total });
  // Only the fields of WebReport are compared; the response also carries worksheet, accountLedgers and entryTotals.
  return {
    unit: report.unit,
    cashFlow: report.cashFlow,
    matchesExample: report.matchesExample,
    profitAndLoss: { ...pl, revenue: section(pl.revenue), expenses: section(pl.expenses) },
    balanceSheet: { ...bs, assets: section(bs.assets), liabilities: section(bs.liabilities), equity: section(bs.equity) },
    ledger: { rows: [...ledger.rows].sort(byAccount), carryForward: [...ledger.carryForward].sort(byAccount) },
  };
}
