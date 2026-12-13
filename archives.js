// Annual report CSVs are snapshots. Their billing months come from the export.
function parseArchive(csv) {
    const input = csv.replace(/^\uFEFF/, '');
    const token = /"((?:[^"]|"")*)"|(,)|(\r\n|\n)/gy;
    const rows = [];
    let row = [], expectCell = true, offset = 0;
    function check(condition) {
        if (!condition) throw new Error('Invalid annual report. Select a CSV downloaded from Summary.');
    }
    while (offset < input.length) {
        const match = token.exec(input);
        check(match);
        offset = token.lastIndex;
        if (match[1] !== undefined) {
            check(expectCell);
            row.push(match[1].replace(/""/g, '"'));
            expectCell = false;
        } else if (match[2]) {
            check(!expectCell);
            expectCell = true;
        } else {
            check(!expectCell || !row.length);
            rows.push(row);
            row = [];
            expectCell = true;
        }
    }
    if (row.length) { check(!expectCell); rows.push(row); }
    let cursor = 0;
    function header(...cells) {
        const actual = rows[cursor++];
        check(actual?.length === cells.length && cells.every((cell, i) => actual[i] === cell));
    }
    const year = rows[0]?.[1];
    check(/^\d{4}$/.test(year));
    header('Yearly Expense Report', year);
    header('Period', 'Billing year (SOA rules apply)');
    header('Currency', 'PHP');
    header('Excluded', 'Payment (card repayments)');
    const total = rows[cursor]?.[1];
    header('Total Expenses (PHP)', total);
    const count = rows[cursor]?.[1];
    header('Transaction Count', count);
    function cents(value) {
        check(/^-?\d+\.\d{2}$/.test(value));
        const result = Number(value.replace('.', ''));
        check(Number.isSafeInteger(result));
        return result;
    }
    function section(name, ...columns) {
        header();
        header(name);
        header(...columns);
        const start = cursor;
        while (rows[cursor]?.length) cursor++;
        return rows.slice(start, cursor);
    }
    const months = section('Monthly Totals', 'Billing Month', 'Amount (PHP)');
    const banks = section('Total by Bank', 'Bank', 'Amount (PHP)');
    const categories = section('Total by Category', 'Category', 'Amount (PHP)');
    const transactions = section('Transactions', 'Purchase Date', 'Billing Year', 'Billing Month', 'Bank', 'Category', 'Description', 'Amount (PHP)');
    check(cursor === rows.length && count === String(transactions.length));
    check(months.length === 12 && months.every(([month], i) => month === MONTH_NAMES[i]));
    const sums = [new Map(MONTH_NAMES.map(m => [m, 0])), new Map(), new Map()];
    let sum = 0;
    for (const entry of transactions) {
        const [date, billingYear, month, bank, category, description, amount] = entry;
        check(entry.length === 7 && /^\d{4}-\d\d-\d\d$/.test(date) && billingYear === year && MONTH_NAMES.includes(month) && category !== 'Payment');
        const value = cents(amount);
        sum += value;
        [month, bank, category === 'Others' && description ? description : category].forEach((key, i) => {
            sums[i].set(key, (sums[i].get(key) || 0) + value);
        });
    }
    check(sum === cents(total));
    [months, banks, categories].forEach((group, i) => {
        const expected = sums[i];
        for (const entry of group) {
            check(entry.length === 2 && expected.get(entry[0]) === cents(entry[1]));
            expected.delete(entry[0]);
        }
        check(!expected.size);
    });
    return { year, total, count, months, banks, categories, transactions };
}

const archiveElement = id => document.getElementById(id);
let pendingArchive;
function clearArchiveView() {
    pendingArchive = null;
    for (const id of ['archive-status', 'archive-list', 'archive-report', 'reset-preview']) archiveElement(id).replaceChildren();
    archiveElement('archive-file').value = '';
    archiveElement('archive-save').hidden = true;
    archiveElement('archive-list').closest('details').open = false;
    archiveElement('reset-preview').closest('details').open = false;
}

function showArchive(report) {
    const output = archiveElement('archive-report');
    output.replaceChildren();
    const title = document.createElement('h3');
    title.className = 'font-semibold text-lg my-3';
    title.textContent = report.year + ' · ₱' + formatNumber(Number(report.total)) + ' · ' + report.count + ' transactions';
    output.append(title);
    for (const [name, columns, rows] of [
        ['Monthly totals', ['Billing month', 'PHP'], report.months],
        ['Bank totals', ['Bank', 'PHP'], report.banks],
        ['Category totals', ['Category', 'PHP'], report.categories],
        ['Transactions', ['Date', 'Billing year', 'Month', 'Bank', 'Category', 'Description', 'PHP'], report.transactions]
    ]) {
        const details = document.createElement('details');
        const summary = document.createElement('summary');
        summary.className = 'cursor-pointer py-2';
        summary.textContent = name;
        const table = document.createElement('table');
        table.className = 'w-full text-sm text-left';
        for (const [i, values] of [columns, ...rows].entries()) {
            const tr = table.insertRow();
            for (const value of values) {
                const cell = document.createElement(i ? 'td' : 'th');
                cell.className = 'px-2 py-1';
                cell.textContent = value;
                tr.append(cell);
            }
        }
        details.append(summary, table);
        output.append(details);
    }
}

async function previewArchive(input) {
    const user = currentUser, file = input.files[0];
    pendingArchive = null;
    archiveElement('archive-report').replaceChildren();
    archiveElement('archive-save').hidden = true;
    archiveElement('archive-status').textContent = '';
    if (!file) return;
    try {
        if (file.size > 1000000) throw new Error('The archive limit is 1 MB per annual report.');
        const csv = await file.text();
        if (currentUser !== user || input.files[0] !== file) return;
        const report = parseArchive(csv);
        pendingArchive = { csv, year: report.year };
        showArchive(report);
        archiveElement('archive-status').textContent = 'Upload preview';
        archiveElement('archive-save').hidden = false;
    } catch (err) { archiveElement('archive-status').textContent = err.message; }
}

async function saveArchive() {
    const draft = pendingArchive, user = currentUser;
    if (!draft || !user) return;
    const ref = userDoc('annualReports').doc(draft.year);
    const save = archiveElement('archive-save');
    save.disabled = true;
    try {
        const snapshot = await ref.get({ source: 'server' });
        if (user !== currentUser || draft !== pendingArchive) return;
        const previous = snapshot.data()?.csv;
        if (snapshot.exists && previous !== draft.csv && !confirm('Replace the saved report for ' + draft.year + '?')) return;
        await db.runTransaction(async transaction => {
            const latest = await transaction.get(ref);
            if (latest.data()?.csv === draft.csv) return;
            if (latest.data()?.csv !== previous) throw new Error('The archive changed. Review it before saving again.');
            transaction.set(ref, { csv: draft.csv });
        });
        if (user !== currentUser || draft !== pendingArchive) return;
        pendingArchive = null;
        save.hidden = true;
        archiveElement('archive-status').textContent = 'Saved annual report for ' + draft.year + '.';
        await listArchives();
    } catch (err) { if (user === currentUser) archiveElement('archive-status').textContent = err.message; }
    finally { save.disabled = false; }
}

async function listArchives() {
    const user = currentUser, list = archiveElement('archive-list');
    if (!user) return;
    try {
        const snapshot = await userDoc('annualReports').get({ source: 'server' });
        if (user !== currentUser) return;
        list.replaceChildren();
        if (snapshot.empty) list.textContent = 'No saved reports.';
        for (const doc of snapshot.docs.slice().reverse()) {
            const button = document.createElement('button');
            button.textContent = 'View ' + doc.id;
            button.className = 'underline text-accent';
            button.onclick = () => {
                pendingArchive = null;
                archiveElement('archive-save').hidden = true;
                archiveElement('archive-file').value = '';
                archiveElement('archive-status').textContent = 'Saved report';
                try { showArchive(parseArchive(doc.data().csv)); }
                catch (err) { archiveElement('archive-status').textContent = err.message; }
            };
            list.append(button);
        }
    } catch (err) { if (user === currentUser) list.textContent = 'Could not load archives. ' + err.message; }
}

async function previewReset() {
    const user = currentUser, output = archiveElement('reset-preview');
    if (!user) return;
    output.textContent = 'Reading current records…';
    try {
        const [items, statements, bankDocs] = await Promise.all(['purchases', 'bankMonthly', 'banks'].map(name => userDoc(name).get({ source: 'server' })));
        if (currentUser !== user) return;
        const byYear = new Map();
        const billingBanks = bankDocs.docs.map(doc => doc.data());
        let repayments = 0;
        for (const doc of items.docs) {
            const purchase = doc.data();
            const year = getBillingMonth(purchase.date, purchase.bank, billingBanks).year;
            byYear.set(year, (byYear.get(year) || 0) + 1);
            if (purchase.category === 'Payment') repayments++;
        }
        output.textContent = [
            'Proposed removal: ' + items.size + ' purchase records, including ' + repayments + ' card repayments.',
            ...Array.from(byYear).sort().map(([year, count]) => year + ' billing year · ' + count + ' records'),
            'Optional removal: ' + statements.size + ' bank statement records (amounts and paid flags).',
            'Keep: categories, banks, budgets, recurring templates and generation history, loans and loan payment history, and archived reports.'
        ].join('\n');
    } catch (err) { if (currentUser === user) output.textContent = 'Could not load deletion preview. ' + err.message; }
}
