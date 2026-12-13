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
  closingAccount?: string;
  opening: Posting[];
  entries: { id: string; memo: string; lines: Posting[]; isAdjustment?: boolean }[];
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

interface WorksheetRow {
  account: string;
  trialDebit: string;
  trialCredit: string;
  adjustmentDebit: string;
  adjustmentCredit: string;
  incomeDebit: string;
  incomeCredit: string;
  positionDebit: string;
  positionCredit: string;
}

type ProfitLine = Record<'incomeDebit' | 'incomeCredit' | 'positionDebit' | 'positionCredit', string>;

interface WorksheetView {
  unit: string;
  rows: WorksheetRow[];
  profit: string;
  profitLine: ProfitLine;
  totals: Record<Exclude<keyof WorksheetRow, 'account'>, string>;
  trialBalance: Record<'opening' | 'debit' | 'credit' | 'closing', string>;
  liabilitiesAndEquity: string;
}

interface AccountLedger {
  account: string;
  unit: string;
  opening: string;
  lines: { entry: string; debit: string; credit: string; balance: string }[];
  closing: string;
}

interface EntryTotal {
  entry: string;
  unit: string;
  debit: string;
  credit: string;
  balanced: boolean;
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
  worksheet: WorksheetView;
  accountLedgers: AccountLedger[];
  entryTotals: EntryTotal[];
}

const signed = (line: Posting) => BigInt(line.amount) * (line.side === 'debit' ? 1n : -1n);

function total<T>(rows: T[], amount: (row: T) => bigint): bigint {
  return rows.reduce((sum, row) => sum + amount(row), 0n);
}

// A balance as a debit column and a credit column; the other column is "0".
const columns = (balance: bigint): [debit: string, credit: string] =>
  balance >= 0n ? [String(balance), '0'] : ['0', String(-balance)];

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

  // Worksheet: the unadjusted balance is the opening plus the entries that are not adjusting entries; the adjustment
  // columns are the gross turnover of the adjusting entries; the adjusted balance is the closing balance.
  const adjusting = lesson.entries.filter(entry => entry.isAdjustment).flatMap(entry => entry.lines);
  const unadjusting = lesson.entries.filter(entry => !entry.isAdjustment).flatMap(entry => entry.lines);
  const sheetRows = rows.map(row => {
    const unadjusted = total(lesson.opening.filter(line => line.account === row.account), signed) +
      total(unadjusting.filter(line => line.account === row.account), signed);
    const mine = adjusting.filter(line => line.account === row.account);
    const temporary = row.kind === 'revenue' || row.kind === 'expense';
    const [trialDebit, trialCredit] = columns(unadjusted);
    const [adjusted, adjustedOther] = columns(row.closing);
    return {
      account: row.account, trialDebit, trialCredit,
      adjustmentDebit: String(total(mine.filter(line => line.side === 'debit'), line => BigInt(line.amount))),
      adjustmentCredit: String(total(mine.filter(line => line.side === 'credit'), line => BigInt(line.amount))),
      incomeDebit: temporary ? adjusted : '0', incomeCredit: temporary ? adjustedOther : '0',
      positionDebit: temporary ? '0' : adjusted, positionCredit: temporary ? '0' : adjustedOther,
    };
  });
  const profit = -total(rows.filter(row => row.kind === 'revenue' || row.kind === 'expense'), row => row.closing);
  const profitLine: ProfitLine = profit >= 0n
    ? { incomeDebit: String(profit), incomeCredit: '0', positionDebit: '0', positionCredit: String(profit) }
    : { incomeDebit: '0', incomeCredit: String(-profit), positionDebit: String(-profit), positionCredit: '0' };
  const column = (name: keyof WorksheetRow) => total(sheetRows, row => BigInt(row[name]));
  const withProfit = (name: keyof ProfitLine) => String(column(name) + BigInt(profitLine[name]));
  const worksheet: WorksheetView = {
    unit: 'JPY',
    rows: sheetRows,
    profit: String(profit),
    profitLine,
    totals: {
      trialDebit: String(column('trialDebit')), trialCredit: String(column('trialCredit')),
      adjustmentDebit: String(column('adjustmentDebit')), adjustmentCredit: String(column('adjustmentCredit')),
      incomeDebit: withProfit('incomeDebit'), incomeCredit: withProfit('incomeCredit'),
      positionDebit: withProfit('positionDebit'), positionCredit: withProfit('positionCredit'),
    },
    trialBalance: {
      opening: String(total(rows, row => row.opening)), debit: String(total(rows, row => row.debit)),
      credit: String(total(rows, row => row.credit)), closing: String(total(rows, row => row.closing)),
    },
    liabilitiesAndEquity: String(BigInt(liabilities.total) + totalEquity),
  };

  // Account ledgers: one line per entry that posts to the account, with a running balance.
  const accountLedgers = rows.map(row => {
    let balance = row.opening;
    const lines = lesson.entries.filter(entry => entry.lines.some(line => line.account === row.account)).map(entry => {
      const mine = entry.lines.filter(line => line.account === row.account);
      balance += total(mine, signed);
      return {
        entry: entry.id,
        debit: String(total(mine.filter(line => line.side === 'debit'), line => BigInt(line.amount))),
        credit: String(total(mine.filter(line => line.side === 'credit'), line => BigInt(line.amount))),
        balance: String(balance),
      };
    });
    return { account: row.account, unit: 'JPY', opening: String(row.opening), lines, closing: String(row.closing) };
  });
  const entryTotals = lesson.entries.map(entry => {
    const debit = total(entry.lines.filter(line => line.side === 'debit'), line => BigInt(line.amount));
    const credit = total(entry.lines.filter(line => line.side === 'credit'), line => BigInt(line.amount));
    return { entry: entry.id, unit: 'JPY', debit: String(debit), credit: String(credit), balanced: debit === credit };
  });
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
    matchesExample: lesson.accounts.length > 0,
    worksheet,
    accountLedgers,
    entryTotals,
  };
}

export function sortedReport(report: WebReport): WebReport {
  const byAccount = (left: { account: string }, right: { account: string }) =>
    left.account < right.account ? -1 : left.account === right.account ? 0 : 1;
  const { profitAndLoss: pl, balanceSheet: bs, ledger } = report;
  const section = ({ lines, total }: StatementSection) => ({ lines: [...lines].sort(byAccount), total });
  // Core's output order is not a guarantee, so keyed lists are sorted by account. Entry lists keep the entry order,
  // which is the order of the submitted journal.
  return {
    unit: report.unit,
    worksheet: { ...report.worksheet, rows: [...report.worksheet.rows].sort(byAccount) },
    accountLedgers: [...report.accountLedgers].sort(byAccount),
    entryTotals: report.entryTotals,
    cashFlow: report.cashFlow,
    matchesExample: report.matchesExample,
    profitAndLoss: { ...pl, revenue: section(pl.revenue), expenses: section(pl.expenses) },
    balanceSheet: { ...bs, assets: section(bs.assets), liabilities: section(bs.liabilities), equity: section(bs.equity) },
    ledger: { rows: [...ledger.rows].sort(byAccount), carryForward: [...ledger.carryForward].sort(byAccount) },
  };
}
