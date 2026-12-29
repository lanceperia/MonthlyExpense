// Firebase Config
const firebaseConfig = {
    apiKey: "AIzaSyAie1-uoDBkjhL-uJn1ZSQPBpNGBz5rUQc",
    authDomain: "tradingjournal-42927.firebaseapp.com",
    projectId: "tradingjournal-42927",
    storageBucket: "tradingjournal-42927.firebasestorage.app",
    messagingSenderId: "825476972330",
    appId: "1:825476972330:web:b2fd27f195c95ba940a853",
    measurementId: "G-2M17JDFQHJ"
};

firebase.initializeApp(firebaseConfig);
const auth = firebase.auth();
const db = firebase.firestore();

let currentUser = null;
let viewerMode = false;
let currentMonth = new Date().getMonth();
let currentYear = new Date().getFullYear();
let purchases = [];
let categories = [];
let banks = [];
let settings = { defaultBudget: 0, monthOverrides: {} };
let groceryReleaseTimer = null;
let recurringTemplates = [];
let recurringLog = [];
let bankMonthlyData = {};
let pieChart = null;
let sortColumn = 'total';
let sortDirection = 'desc';

// Loans state
let loans = [];
let loanPayments = {};
let loanMonth = new Date().getMonth();
let loanYear = new Date().getFullYear();

const DEFAULT_CATEGORIES = ['Medicine', 'Online Shop', 'Food Delivery', 'Gas', 'Toll', 'Dine In', 'Haircut', 'Grocery', 'Insurance', 'Entertainment', 'PMS', 'Payment', 'Others'];
const DEFAULT_BANKS = [
    { name: 'BPI', soaDate: 15 },
    { name: 'BDO', soaDate: 9 },
    { name: 'RCBC', soaDate: 9 },
    { name: 'UB', soaDate: 9 },
    { name: 'Cash', soaDate: 0 }
];

const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

// Auth
auth.onAuthStateChanged(user => routeAccount(user));

function signIn() {
    const provider = new firebase.auth.GoogleAuthProvider();
    auth.signInWithPopup(provider);
}

function signOut() {
    auth.signOut();
}

// Firestore helpers
function trackerDocument() {
    return db.collection('users').doc(viewerMode ? sharingOwner : currentUser.uid);
}

function userDoc(collection) {
    return trackerDocument().collection(collection);
}

let trackerReady = false;

async function loadData() {
    trackerReady = false;
    const [needsCategories, needsBanks] = await Promise.all([loadCategories(), loadBanks(), loadSettings(), loadPurchases(), loadRecurring(), loadRecurringLog(), loadBankMonthly(), loadLoans(), loadLoanPayments()]);
    // Don't seed defaults if any collection failed to load.
    if (!viewerMode && (needsCategories || needsBanks)) {
        const batch = db.batch();
        if (needsCategories) {
            for (const name of DEFAULT_CATEGORIES) batch.set(userDoc('categories').doc(), { name });
        }
        if (needsBanks) {
            for (const bank of DEFAULT_BANKS) batch.set(userDoc('banks').doc(), bank);
        }
        await batch.commit();
    }
    updateRecurringTabVisibility();
    updateLoansTabVisibility();
    if (!viewerMode && settings.recurringEnabled) {
        await generateRecurringPurchases();
    }
    // Check if all banks are paid for current month — if so, advance to next month
    autoAdvanceIfAllPaid();
    renderMonthly();
    trackerReady = true;
}

function autoAdvanceIfAllPaid() {
    const billableBanks = banks.filter(b => b.soaDate && b.soaDate > 0);
    if (billableBanks.length === 0) return;

    const allPaid = billableBanks.every(bank => {
        const key = getBankMonthlyKey(bank.name, currentMonth, currentYear);
        const data = bankMonthlyData[key] || {};
        return data.paid === true;
    });

    if (allPaid) {
        currentMonth += 1;
        if (currentMonth > 11) {
            currentMonth = 0;
            currentYear += 1;
        }
    }
}

async function loadCategories() {
    const snap = await userDoc('categories').orderBy('name').get({ source: 'server' });
    if (snap.empty && !viewerMode) {
        categories = [...DEFAULT_CATEGORIES];
    } else {
        categories = snap.docs.map(d => d.data().name);
    }
    categories = [...new Set([...categories, ...Object.keys(HOUSEHOLD_BUDGETS)])];
    categories.sort((a, b) => {
        if (a === 'Others') return 1;
        if (b === 'Others') return -1;
        return a.localeCompare(b);
    });
    return snap.empty;
}

async function loadBanks() {
    const snap = await userDoc('banks').orderBy('name').get({ source: 'server' });
    if (snap.empty && !viewerMode) {
        banks = [...DEFAULT_BANKS];
    } else {
        banks = snap.docs.map(d => ({ id: d.id, ...d.data() }));
    }
    return snap.empty;
}

let savedSettings = {};
async function loadSettings() {
    const doc = await trackerDocument().get({ source: 'server' });
    savedSettings = doc.data()?.settings || {};
    settings = { defaultBudget: 0, monthOverrides: {}, ...savedSettings };
}

async function loadPurchases() {
    const snap = await userDoc('purchases').get({ source: 'server' });
    purchases = snap.docs.map(d => ({ id: d.id, ...d.data() }));
}

async function loadRecurring() {
    const snap = await userDoc('recurring').get({ source: 'server' });
    recurringTemplates = snap.docs.map(d => ({ id: d.id, ...d.data() }));
}

async function loadRecurringLog() {
    const snap = await userDoc('recurringLog').get({ source: 'server' });
    recurringLog = snap.docs.map(d => ({ id: d.id, ...d.data() }));
}

async function loadBankMonthly() {
    const snap = await userDoc('bankMonthly').get({ source: 'server' });
    bankMonthlyData = {};
    snap.docs.forEach(d => { bankMonthlyData[d.id] = d.data(); });
}

function getBankMonthlyKey(bankName, month, year) {
    return `${bankName}-${year}-${String(month).padStart(2, '0')}`;
}

// Compare only the fields being edited and preserve all other server fields.
async function saveTrackerFields(ref, previous, changes, section = null) {
    if (!trackerReady || viewerMode || currentUser?.uid !== auth.currentUser?.uid) return false;
    const conflict = new Error('Record changed');
    try {
        await db.runTransaction(async tx => {
            const snap = await tx.get(ref);
            const record = snap.data() || {};
            const latest = section ? record[section] || {} : record;
            for (const key of Object.keys(changes)) {
                if (key === 'monthOverrides') {
                    for (const month of Object.keys(changes[key])) {
                        if (latest[key]?.[month] !== previous[key]?.[month]) throw conflict;
                    }
                } else if (latest[key] !== previous[key]) {
                    throw conflict;
                }
            }
            tx.set(ref, section ? { [section]: changes } : changes, { merge: true });
        });
        return true;
    } catch (error) {
        console.error(error);
        alert(error === conflict
            ? 'Not saved. This record changed elsewhere. Reload the tracker before editing it again.'
            : 'Save failed. Check your connection and access, then retry.');
        return false;
    }
}

let bsSortColumn = 'bank';
let bsSortDirection = 'asc';

function sortBankSummary(column) {
    if (bsSortColumn === column) {
        bsSortDirection = bsSortDirection === 'asc' ? 'desc' : 'asc';
    } else {
        bsSortColumn = column;
        bsSortDirection = column === 'total' || column === 'soa' ? 'desc' : 'asc';
    }
    updateBsSortIcons();
    renderMonthly();
}

function updateBsSortIcons() {
    ['bank', 'total', 'soa', 'paid'].forEach(col => {
        const el = document.getElementById(`sort-icon-bs-${col}`);
        if (col === bsSortColumn) {
            el.textContent = bsSortDirection === 'asc' ? '▲' : '▼';
        } else {
            el.textContent = '';
        }
    });
}

function renderBankSummary(monthPurchases) {
    const container = document.getElementById('bank-summary-container');
    const tbody = document.getElementById('bank-summary-body');
    const billableBanks = banks.filter(b => b.soaDate && b.soaDate > 0);

    if (billableBanks.length === 0) {
        container.classList.add('hidden');
        return;
    }

    container.classList.remove('hidden');

    const bankTotals = {};
    monthPurchases.forEach(p => {
        if (p.category === 'Payment') return;
        bankTotals[p.bank] = (bankTotals[p.bank] || 0) + parseFloat(p.amount);
    });

    const editIcon = `<svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M11 5H6a2 2 0 00-2 2v11a2 2 0 002 2h11a2 2 0 002-2v-5m-1.414-9.414a2 2 0 112.828 2.828L11.828 15H9v-2.828l8.586-8.586z"/></svg>`;

    const sortedBanks = [...billableBanks].sort((a, b) => {
        const keyA = getBankMonthlyKey(a.name, currentMonth, currentYear);
        const keyB = getBankMonthlyKey(b.name, currentMonth, currentYear);
        const dataA = bankMonthlyData[keyA] || {};
        const dataB = bankMonthlyData[keyB] || {};
        const totalA = bankTotals[a.name] || 0;
        const totalB = bankTotals[b.name] || 0;
        let cmp = 0;
        if (bsSortColumn === 'bank') cmp = a.name.localeCompare(b.name);
        else if (bsSortColumn === 'total') cmp = totalA - totalB;
        else if (bsSortColumn === 'soa') cmp = (dataA.soaAmount || 0) - (dataB.soaAmount || 0);
        else if (bsSortColumn === 'paid') cmp = (dataA.paid ? 1 : 0) - (dataB.paid ? 1 : 0);
        return bsSortDirection === 'asc' ? cmp : -cmp;
    });

    // Calculate totals for footer
    let grandTotal = 0;
    let grandSoa = 0;
    let allHaveSoa = true;

    sortedBanks.forEach(bank => {
        const key = getBankMonthlyKey(bank.name, currentMonth, currentYear);
        const data = bankMonthlyData[key] || {};
        grandTotal += (bankTotals[bank.name] || 0);
        if (!data.paid) {
            if (data.soaAmount != null) {
                grandSoa += data.soaAmount;
            } else {
                allHaveSoa = false;
            }
        }
    });

    let rowsHtml = sortedBanks.map(bank => {
        const key = getBankMonthlyKey(bank.name, currentMonth, currentYear);
        const data = bankMonthlyData[key] || {};
        const total = bankTotals[bank.name] || 0;
        const paid = data.paid || false;
        const soaAmount = data.soaAmount != null ? `₱${formatNumber(data.soaAmount)}` : '—';
        const paidLabel = paid ? '<span class="text-green-400">Yes</span>' : '<span class="text-gray-500">No</span>';

        return `<tr class="border-b border-gray-700/30 whitespace-nowrap">
            <td class="px-4 py-3 w-10">
                <button data-admin-only onclick="openSoaModal('${bank.name}')" class="text-accent hover:text-accent-light p-1">${editIcon}</button>
            </td>
            <td class="px-4 py-3 text-sm font-medium">${bank.name}</td>
            <td class="px-4 py-3 text-sm font-semibold">₱${formatNumber(total)}</td>
            <td class="px-4 py-3 text-sm">${soaAmount}</td>
            <td class="px-4 py-3 text-sm">${paidLabel}</td>
        </tr>`;
    }).join('');

    // Add total footer row
    const soaDisplay = allHaveSoa ? `₱${formatNumber(grandSoa)}` : `₱${formatNumber(grandSoa)}*`;
    rowsHtml += `<tr class="border-t border-gray-600 whitespace-nowrap bg-dark-800/50">
        <td class="px-4 py-3"></td>
        <td class="px-4 py-3 text-sm font-bold text-gray-300">Total</td>
        <td class="px-4 py-3 text-sm font-bold">₱${formatNumber(grandTotal)}</td>
        <td class="px-4 py-3 text-sm font-bold">
            <span class="relative group cursor-help" onclick="this.classList.toggle('active')">
                ${soaDisplay}
                <span class="absolute bottom-full left-1/2 -translate-x-1/2 mb-2 w-max max-w-[180px] rounded bg-gray-800 px-2 py-1 text-xs text-gray-200 shadow-lg opacity-0 group-hover:opacity-100 group-[.active]:opacity-100 transition-opacity pointer-events-none z-10 whitespace-normal text-center">Unpaid SOA total only</span>
            </span>
        </td>
        <td class="px-4 py-3 text-sm"></td>
    </tr>`;

    tbody.innerHTML = rowsHtml;

    updateBsSortIcons();
}

function openSoaModal(bankName) {
    document.getElementById('soa-bank-name').value = bankName;
    document.getElementById('soa-bank-label').textContent = `${bankName} — ${MONTH_NAMES[currentMonth]} ${currentYear}`;
    const key = getBankMonthlyKey(bankName, currentMonth, currentYear);
    const data = bankMonthlyData[key] || {};
    document.getElementById('soa-amount-input').value = data.soaAmount != null ? data.soaAmount : '';
    document.getElementById('soa-paid-input').checked = data.paid || false;
    openModal('modal-soa');
}

async function saveSoaAmount() {
    const bankName = document.getElementById('soa-bank-name').value;
    const val = document.getElementById('soa-amount-input').value;
    const amount = val ? parseFloat(val) : null;
    const paid = document.getElementById('soa-paid-input').checked;
    const key = getBankMonthlyKey(bankName, currentMonth, currentYear);
    const changes = { soaAmount: amount, paid };
    const previous = bankMonthlyData[key] || {};
    if (!await saveTrackerFields(userDoc('bankMonthly').doc(key), previous, changes)) return;
    bankMonthlyData[key] = { ...previous, ...changes };
    closeModal('modal-soa');
    renderMonthly();
}

async function generateRecurringPurchases() {
    const today = new Date();
    for (const template of recurringTemplates) {
        if (!template.active) continue;

        const billingMonth = getBillingMonthForRecurring(template);
        const billingKey = `${billingMonth.year}-${String(billingMonth.month).padStart(2, '0')}`;

        if (template.endDate && billingKey > template.endDate) continue;

        const alreadyGenerated = recurringLog.some(
            log => log.recurringId === template.id && log.billingMonth === billingKey
        );
        if (alreadyGenerated) continue;

        const purchaseDate = buildPurchaseDate(template.dayOfMonth, today);
        const purchaseData = {
            bank: template.bank,
            category: template.category,
            date: purchaseDate,
            amount: template.amount,
            othersText: ''
        };

        const ref = await userDoc('purchases').add(purchaseData);
        purchases.push({ id: ref.id, ...purchaseData });

        const logData = { recurringId: template.id, billingMonth: billingKey };
        const logRef = await userDoc('recurringLog').add(logData);
        recurringLog.push({ id: logRef.id, ...logData });
    }
}

function getBillingMonthForRecurring(template) {
    const today = new Date();
    const day = template.dayOfMonth;
    const month = today.getMonth();
    const year = today.getFullYear();
    const bank = banks.find(b => b.name === template.bank);
    const soaDate = bank ? bank.soaDate : 0;

    if (!soaDate) return { month, year };

    if (day >= soaDate) {
        if (month === 11) return { month: 0, year: year + 1 };
        return { month: month + 1, year: year };
    }
    return { month, year };
}

function buildPurchaseDate(dayOfMonth, refDate) {
    const year = refDate.getFullYear();
    const month = refDate.getMonth();
    const lastDay = new Date(year, month + 1, 0).getDate();
    const day = Math.min(dayOfMonth, lastDay);
    return `${year}-${String(month + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

// SOA Logic: determine billing month for a purchase
function getBillingMonth(purchaseDate, bankName, billingBanks = banks) {
    const date = new Date(purchaseDate + 'T12:00:00');
    const day = date.getDate();
    const month = date.getMonth();
    const year = date.getFullYear();
    const bank = billingBanks.find(b => b.name === bankName);
    const soaDate = bank ? bank.soaDate : 0;

    if (!soaDate) return { month, year };

    if (day >= soaDate) {
        if (month === 11) return { month: 0, year: year + 1 };
        return { month: month + 1, year: year };
    }
    return { month, year };
}

// Get purchases for a billing month
function getPurchasesForMonth(month, year) {
    return purchases.filter(p => {
        const billing = getBillingMonth(p.date, p.bank);
        return billing.month === month && billing.year === year;
    });
}

const HOUSEHOLD_BUDGETS = Object.freeze({ Grocery: 15000, PLDT: 1500, 'Water Bill': 500, Meralco: 6000 });

function isHouseholdPurchase(purchase) {
    return Object.hasOwn(HOUSEHOLD_BUDGETS, purchase.category);
}


function getHouseholdForMonth(month, year, today = new Date()) {
    const monthPurchases = getPurchasesForMonth(month, year);
    // Grocery is one shared allocation across cards and cash for the billing month.
    const groceryCycleClosed = today >= new Date(year, month, 15);

    return Object.entries(HOUSEHOLD_BUDGETS).map(
        ([category, budget]) => {
            const items = monthPurchases
                .filter(p => p.category === category)
                .sort((a, b) => a.date.localeCompare(b.date));

            const spent = items.reduce(
                (total, p) => total + Number(p.amount),
                0
            );

            // Hold unused grocery money until the billing month's 15th; overspending always counts.
            // Utilities reserve their budget until a bill is recorded.
            const commitment = category === 'Grocery'
                ? (groceryCycleClosed ? spent : Math.max(budget, spent))
                : (items.length ? spent : budget);

            return {
                category,
                budget,
                spent,
                commitment,
                groceryCycleClosed,
                items
            };
        }
    );
}


function getMonthlyCommitment(otherPurchases, household) {
    const purchaseTotal = otherPurchases
        .filter(p => p.category !== 'Payment' || Number(p.amount) < 0)
        .reduce((sum, p) => sum + Number(p.amount), 0);
    return purchaseTotal + household.reduce((sum, item) => sum + item.commitment, 0);
}

function householdActions(item) {
    if (viewerMode) return document.createDocumentFragment();
    const edit = document.createElement('button');
    edit.type = 'button';
    edit.className = 'text-accent hover:text-accent-light p-1';
    edit.setAttribute('aria-label', 'Edit ' + item.category + ' expense');
    edit.innerHTML = '<svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M11 5H6a2 2 0 00-2 2v11a2 2 0 002 2h11a2 2 0 002-2v-5m-1.414-9.414a2 2 0 112.828 2.828L11.828 15H9v-2.828l8.586-8.586z"/></svg>';
    edit.onclick = () => editPurchase(item.id);
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'text-red-400 hover:text-red-300 p-1';
    remove.setAttribute('aria-label', 'Delete ' + item.category + ' expense');
    remove.innerHTML = '<svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16"/></svg>';
    remove.onclick = () => deletePurchase(item.id);
    const actions = document.createElement('div');
    actions.className = 'flex items-center gap-1';
    actions.append(edit, remove);
    return actions;
}

function renderHousehold(groups) {
    const month = currentMonth;
    const year = currentYear;
    const body = document.getElementById('household-table-body');
    body.replaceChildren();
    const cell = (row, text = '') => {
        const td = document.createElement('td');
        td.className = 'px-4 py-3 text-sm';
        td.textContent = text;
        row.append(td);
        return td;
    };
    groups.forEach(group => {
        const row = document.createElement('tr');
        row.className = 'border-b border-gray-700/30 whitespace-nowrap';
        const actionCell = cell(row);
        actionCell.classList.add('w-10');
        const paymentBanks = [...new Set(group.items.map(item => item.bank))];
        cell(row, paymentBanks.length > 1 ? 'Multiple banks' : (paymentBanks[0] || '—'));
        cell(row, group.category);
        cell(row, '₱' + formatNumber(group.budget));
        cell(row, group.items.length ? '₱' + formatNumber(group.spent) : '—');
        const status = cell(row);
        if (group.category !== 'Grocery') {
            const badge = document.createElement('span');
            badge.className = 'household-status ' + (group.items.length ? 'paid' : 'unpaid');
            badge.textContent = group.items.length ? 'Paid' : 'Unpaid';
            status.append(badge);
        } else {
            const unused = Math.max(0, group.budget - group.spent);
            status.classList.add('text-gray-400');
            status.textContent = 'Available to spend: ₱' + formatNumber(unused);
            const reservation = document.createElement('div');
            reservation.className = 'text-xs text-gray-400 mt-1';
            reservation.textContent = group.groceryCycleClosed
                ? 'Cycle finished · unused money released'
                : 'Auto-release: ' + MONTH_NAMES[month] + ' 15, ' + year;
            status.append(reservation);
        }
        if (group.spent > group.budget) {
            const over = document.createElement('div');
            over.className = 'text-xs text-red-400 mt-1';
            over.textContent = '₱' + formatNumber(group.spent - group.budget) + ' over budget';
            status.append(over);
        }
        body.append(row);
        if (group.items.length === 1) actionCell.append(householdActions(group.items[0]));
        if (group.items.length > 1) {
            const toggle = document.createElement('button');
            toggle.type = 'button';
            toggle.className = 'text-gray-500 p-1';
            toggle.innerHTML = '<svg class="w-4 h-4 transition-transform" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M19 9l-7 7-7-7"/></svg>';
            toggle.setAttribute('aria-label', 'Expand ' + group.category + ' purchases');
            toggle.setAttribute('aria-expanded', 'false');
            actionCell.append(toggle);
            row.classList.add('expandable-row');
            const details = [];
            group.items.forEach(item => {
                const child = document.createElement('tr');
                child.className = 'bg-dark-800/50 border-b border-gray-700/20 text-sm';
                child.hidden = true;
                cell(child).append(householdActions(item));
                cell(child, item.bank).className = 'px-4 py-2 text-gray-400';
                cell(child, group.category).className = 'px-4 py-2 text-gray-400';
                cell(child, formatDate(item.date)).className = 'px-4 py-2 text-gray-400';
                cell(child, '₱' + formatNumber(Number(item.amount))).className = 'px-4 py-2 font-medium';
                cell(child);
                body.append(child);
                details.push(child);
            });
            const toggleDetails = () => {
                const expanded = toggle.getAttribute('aria-expanded') !== 'true';
                details.forEach(detail => { detail.hidden = !expanded; });
                toggle.firstElementChild.style.transform = expanded ? 'rotate(180deg)' : '';
                toggle.setAttribute('aria-expanded', String(expanded));
            };
            row.onclick = toggleDetails;
            toggle.onclick = event => { event.stopPropagation(); toggleDetails(); };
        }
    });
}

// Render Monthly View
function renderMonthly() {
    clearTimeout(groceryReleaseTimer);
    groceryReleaseTimer = null;
    const untilRelease = new Date(currentYear, currentMonth, 15).getTime() - Date.now();
    if (currentUser && untilRelease > 0) {
        // Refresh an open view at the cutoff; long waits are rechecked within timer limits.
        groceryReleaseTimer = setTimeout(() => renderMonthly(), Math.min(untilRelease, 2147483647));
    }
    document.getElementById('current-month-label').textContent = `${MONTH_NAMES[currentMonth]} ${currentYear}`;

    const billingPurchases = getPurchasesForMonth(currentMonth, currentYear);
    const monthPurchases = billingPurchases.filter(p => !isHouseholdPurchase(p));
    const household = getHouseholdForMonth(currentMonth, currentYear);
    const monthKey = currentYear + '-' + currentMonth;
    const budget = Number(settings.monthOverrides?.[monthKey] ?? settings.defaultBudget ?? 0);
    const totalCommitted = getMonthlyCommitment(
        monthPurchases,
        household
    );
    const available = budget - totalCommitted;
    document.getElementById('budget-amount').textContent = '₱' + formatNumber(budget);
    document.getElementById('spent-amount').textContent = '₱' + formatNumber(totalCommitted);
    document.getElementById('remaining-label').textContent = available < 0 ? 'Overspent:' : 'Remaining:';
    document.getElementById('remaining-amount').textContent = '₱' + formatNumber(Math.abs(available));
    document.getElementById('remaining-amount').className = available < 0 ? 'font-semibold text-red-400' : 'font-semibold text-green-400';
    renderBankSummary(billingPurchases);
    renderHousehold(household);

    // Group by bank then category
    const grouped = {};
    monthPurchases.forEach(p => {
        const groupCategory = p.category === 'Others' ? (p.othersText || 'Others') : p.category;
        const key = `${p.bank}|||${groupCategory}`;
        if (!grouped[key]) grouped[key] = { bank: p.bank, category: groupCategory, total: 0, items: [] };
        grouped[key].total += parseFloat(p.amount);
        grouped[key].items.push(p);
    });

    const sorted = Object.values(grouped).sort((a, b) => {
        let cmp = 0;
        if (sortColumn === 'total') cmp = a.total - b.total;
        else if (sortColumn === 'bank') cmp = a.bank.localeCompare(b.bank);
        else if (sortColumn === 'category') cmp = a.category.localeCompare(b.category);
        return sortDirection === 'asc' ? cmp : -cmp;
    });

    const tbody = document.getElementById('monthly-table-body');
    const emptyMsg = document.getElementById('monthly-empty');

    if (sorted.length === 0) {
        tbody.innerHTML = '';
        emptyMsg.classList.remove('hidden');
        return;
    }

    emptyMsg.classList.add('hidden');
    let html = '';

    const editIcon = `<svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M11 5H6a2 2 0 00-2 2v11a2 2 0 002 2h11a2 2 0 002-2v-5m-1.414-9.414a2 2 0 112.828 2.828L11.828 15H9v-2.828l8.586-8.586z"/></svg>`;
    const delIcon = `<svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16"/></svg>`;

    sorted.forEach((group, idx) => {
        const categoryLabel = group.category;
        const isPayment = group.items[0].category === 'Payment';
        const amountDisplay = isPayment ? `<span class="text-red-400">₱${formatNumber(group.total)}</span>` : `₱${formatNumber(group.total)}`;

        const hasMultiple = group.items.length > 1;
        html += `<tr class="${hasMultiple ? 'expandable-row' : ''} border-b border-gray-700/30 whitespace-nowrap" ${hasMultiple ? `onclick="toggleExpand(${idx})"` : ''}>
            <td class="px-4 py-3 w-10">
                ${!hasMultiple ? `
                    <div class="flex items-center gap-1">
                        <button data-admin-only onclick="event.stopPropagation(); editPurchase('${group.items[0].id}')" class="text-accent hover:text-accent-light p-1">${editIcon}</button>
                        <button data-admin-only onclick="event.stopPropagation(); deletePurchase('${group.items[0].id}')" class="text-red-400 hover:text-red-300 p-1">${delIcon}</button>
                    </div>
                ` : `<svg class="w-4 h-4 text-gray-500 transition-transform expand-icon-${idx}" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M19 9l-7 7-7-7"/></svg>`}
            </td>
            <td class="px-4 py-3 text-sm font-medium">${group.bank}</td>
            <td class="px-4 py-3 text-sm">${categoryLabel}</td>
            <td class="px-4 py-3 text-sm text-gray-400">${hasMultiple ? 'Multiple dates' : formatDate(group.items[0].date)}</td>
            <td class="px-4 py-3 text-sm font-semibold">${amountDisplay}</td>
        </tr>`;
        if (hasMultiple) {
            html += group.items.sort((a, b) => parseFloat(b.amount) - parseFloat(a.amount)).map(item => {
                const itemIsPayment = item.category === 'Payment';
                const itemAmount = itemIsPayment ? `<span class="text-red-400">(₱${formatNumber(parseFloat(item.amount))})</span>` : `₱${formatNumber(parseFloat(item.amount))}`;
                return `
                <tr class="transaction-details details-${idx} bg-dark-800/50 border-b border-gray-700/20 text-sm">
                    <td class="px-4 py-2">
                        <div class="flex items-center gap-1">
                            <button data-admin-only onclick="event.stopPropagation(); editPurchase('${item.id}')" class="text-accent hover:text-accent-light p-1">${editIcon}</button>
                            <button data-admin-only onclick="event.stopPropagation(); deletePurchase('${item.id}')" class="text-red-400 hover:text-red-300 p-1">${delIcon}</button>
                        </div>
                    </td>
                    <td class="px-4 py-2 pl-8 text-gray-400">${item.bank}</td>
                    <td class="px-4 py-2 text-gray-400">${item.othersText || item.category}</td>
                    <td class="px-4 py-2 text-gray-400">${formatDate(item.date)}</td>
                    <td class="px-4 py-2 font-medium">${itemAmount}</td>
                </tr>`;
            }).join('');
        }
    });

    tbody.innerHTML = html;
}

function toggleExpand(idx) {
    const rows = document.querySelectorAll(`.details-${idx}`);
    const isOpen = rows[0]?.classList.contains('open');
    rows.forEach(r => r.classList.toggle('open', !isOpen));
    const icon = document.querySelector(`.expand-icon-${idx}`);
    if (icon) icon.style.transform = !isOpen ? 'rotate(180deg)' : '';
}

function sortTable(column) {
    if (sortColumn === column) {
        sortDirection = sortDirection === 'asc' ? 'desc' : 'asc';
    } else {
        sortColumn = column;
        sortDirection = column === 'total' ? 'desc' : 'asc';
    }
    updateSortIcons();
    renderMonthly();
}

function updateSortIcons() {
    ['bank', 'category', 'total'].forEach(col => {
        const el = document.getElementById(`sort-icon-${col}`);
        if (col === sortColumn) {
            el.textContent = sortDirection === 'asc' ? '▲' : '▼';
        } else {
            el.textContent = '';
        }
    });
}

// Render Summary View
function getPurchasesForYear(year) {
    return purchases.filter(p => {
        if (p.category === 'Payment') return false;
        const expenseYear = getBillingMonth(p.date, p.bank).year;
        return expenseYear === year;
    });
}

function renderSummary() {
    const year = Number(document.getElementById('summary-year').value);
    const yearPurchases = getPurchasesForYear(year);

    // Pie chart by category
    const catTotals = {};
    yearPurchases.forEach(p => {
        const cat = p.category === 'Others' ? (p.othersText || 'Others') : p.category;
        catTotals[cat] = (catTotals[cat] || 0) + parseFloat(p.amount);
    });

    const catLabels = Object.keys(catTotals).sort((a, b) => catTotals[b] - catTotals[a]);
    const catData = catLabels.map(c => catTotals[c]);
    const colors = generateColors(catLabels.length);

    if (pieChart) pieChart.destroy();
    const ctx = document.getElementById('pie-chart').getContext('2d');
    pieChart = new Chart(ctx, {
        type: 'pie',
        data: {
            labels: catLabels,
            datasets: [{ data: catData, backgroundColor: colors, borderWidth: 0 }]
        },
        options: {
            responsive: true,
            plugins: {
                legend: { position: 'bottom', labels: { color: '#9ca3af', padding: 12 } },
                tooltip: {
                    callbacks: {
                        label: ctx => `${ctx.label}: ₱${formatNumber(ctx.raw)}`
                    }
                }
            }
        }
    });

    // Bank totals table
    const bankTotals = {};
    yearPurchases.forEach(p => { bankTotals[p.bank] = (bankTotals[p.bank] || 0) + parseFloat(p.amount); });
    const bankSorted = Object.entries(bankTotals).sort((a, b) => b[1] - a[1]);
    document.getElementById('summary-bank-table').innerHTML = bankSorted.map(([bank, total]) =>
        `<tr class="border-b border-gray-700/30"><td class="py-2">${bank}</td><td class="py-2 text-right font-semibold">₱${formatNumber(total)}</td></tr>`
    ).join('') || '<tr><td colspan="2" class="py-4 text-center text-gray-500">No data</td></tr>';

    // Category totals table
    document.getElementById('summary-category-table').innerHTML = catLabels.map(cat =>
        `<tr class="border-b border-gray-700/30"><td class="py-2">${cat}</td><td class="py-2 text-right font-semibold">₱${formatNumber(catTotals[cat])}</td></tr>`
    ).join('') || '<tr><td colspan="2" class="py-4 text-center text-gray-500">No data</td></tr>';
}

// Quote CSV fields and keep user-entered text from being treated as formulas.
function escapeCsvCell(value) {
    let text = String(value ?? '');
    if (typeof value === 'string' && /^[\s\uFEFF]*[=+@-]/.test(text) && !/^-\d+(\.\d+)?$/.test(text)) text = "'" + text;
    return '"' + text.replace(/"/g, '""') + '"';
}

function buildYearlyReportCsv(year) {
    const items = getPurchasesForYear(year).map(purchase => ({
        purchase,
        billing: getBillingMonth(purchase.date, purchase.bank)
    })).sort((a, b) => a.billing.month - b.billing.month
        || a.purchase.date.localeCompare(b.purchase.date)
        || a.purchase.bank.localeCompare(b.purchase.bank));
    const monthlyTotals = Array(12).fill(0);
    const bankTotals = new Map();
    const categoryTotals = new Map();
    let total = 0;

    items.forEach(({ purchase, billing }) => {
        const amount = Number(purchase.amount);
        const category = purchase.category === 'Others' ? (purchase.othersText || 'Others') : purchase.category;
        monthlyTotals[billing.month] += amount;
        bankTotals.set(purchase.bank, (bankTotals.get(purchase.bank) || 0) + amount);
        categoryTotals.set(category, (categoryTotals.get(category) || 0) + amount);
        total += amount;
    });

    const totalsRows = totals => [...totals].sort((a, b) => b[1] - a[1])
        .map(([label, amount]) => [label, amount.toFixed(2)]);
    const rows = [
        ['Yearly Expense Report', year],
        ['Period', 'Billing year (SOA rules apply)'],
        ['Currency', 'PHP'],
        ['Excluded', 'Payment (card repayments)'],
        ['Total Expenses (PHP)', total.toFixed(2)],
        ['Transaction Count', items.length],
        [],
        ['Monthly Totals'],
        ['Billing Month', 'Amount (PHP)'],
        ...monthlyTotals.map((amount, month) => [MONTH_NAMES[month], amount.toFixed(2)]),
        [],
        ['Total by Bank'],
        ['Bank', 'Amount (PHP)'],
        ...totalsRows(bankTotals),
        [],
        ['Total by Category'],
        ['Category', 'Amount (PHP)'],
        ...totalsRows(categoryTotals),
        [],
        ['Transactions'],
        ['Purchase Date', 'Billing Year', 'Billing Month', 'Bank', 'Category', 'Description', 'Amount (PHP)'],
        ...items.map(({ purchase, billing }) => [
            purchase.date, billing.year, MONTH_NAMES[billing.month], purchase.bank,
            purchase.category, purchase.othersText || '', Number(purchase.amount).toFixed(2)
        ])
    ];
    return '\uFEFF' + rows.map(row => row.map(escapeCsvCell).join(',')).join('\r\n') + '\r\n';
}

function downloadYearlyReport() {
    const year = Number(document.getElementById('summary-year').value);
    if (!Number.isInteger(year) || year < 1) return;
    const blob = new Blob([buildYearlyReportCsv(year)], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `expense-report-${year}.csv`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    // Allow the browser to start the download before releasing its URL.
    setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function populateYearDropdown() {
    const years = new Set();
    purchases.forEach(p => {
        const billing = getBillingMonth(p.date, p.bank);
        years.add(billing.year);
    });
    years.add(currentYear);
    const sorted = [...years].sort((a, b) => b - a);
    const select = document.getElementById('summary-year');
    select.innerHTML = sorted.map(y => `<option value="${y}"${y === currentYear ? ' selected' : ''}>${y}</option>`).join('');
}

function updateRecurringTabVisibility() {
    const tabBtn = document.getElementById('tab-recurring');
    if (settings.recurringEnabled) {
        tabBtn.classList.remove('hidden');
    } else {
        tabBtn.classList.add('hidden');
        if (!document.getElementById('view-recurring').classList.contains('hidden')) {
            switchTab('monthly');
        }
    }
}

function updateLoansTabVisibility() {
    const tabBtn = document.getElementById('tab-loans');
    if (settings.loansEnabled) {
        tabBtn.classList.remove('hidden');
    } else {
        tabBtn.classList.add('hidden');
        if (!document.getElementById('view-loans').classList.contains('hidden')) {
            switchTab('monthly');
        }
    }
}

// Tab switching
function switchTab(tab) {
    ['monthly', 'summary', 'recurring', 'loans'].forEach(t => {
        document.getElementById(`view-${t}`).classList.toggle('hidden', tab !== t);
        const btn = document.getElementById(`tab-${t}`);
        if (!btn) return;
        btn.classList.toggle('border-accent', tab === t);
        btn.classList.toggle('text-accent', tab === t);
        btn.classList.toggle('border-transparent', tab !== t);
        btn.classList.toggle('text-gray-400', tab !== t);
    });

    if (tab === 'summary') { populateYearDropdown(); renderSummary(); }
    if (tab === 'recurring') { renderRecurring(); }
    if (tab === 'loans') { renderLoans(); }
}

// Month navigation
function changeMonth(delta) {
    currentMonth += delta;
    if (currentMonth > 11) { currentMonth = 0; currentYear++; }
    if (currentMonth < 0) { currentMonth = 11; currentYear--; }
    renderMonthly();
}

function goToToday() {
    currentMonth = new Date().getMonth();
    currentYear = new Date().getFullYear();
    renderMonthly();
}

// Add Purchase Modal
function openAddPurchase() {
    document.getElementById('modal-purchase-title').textContent = 'Add Purchase';
    document.getElementById('purchase-id').value = '';
    document.getElementById('purchase-form').reset();
    document.getElementById('purchase-date').value = buildPurchaseDate(new Date().getDate(), new Date());
    populatePurchaseDropdowns();
    document.getElementById('others-input-wrapper').classList.add('hidden');
    openModal('modal-purchase');
}

function populatePurchaseDropdowns() {
    const bankSelect = document.getElementById('purchase-bank');
    const catSelect = document.getElementById('purchase-category');
    const bankList = Array.isArray(banks[0]) ? banks : banks.map(b => typeof b === 'string' ? b : b.name);
    bankSelect.innerHTML = bankList.map(b => `<option value="${typeof b === 'object' ? b.name : b}">${typeof b === 'object' ? b.name : b}</option>`).join('');
    const sortedCats = categories.filter(c => c !== 'Others').concat(['Others']);
    catSelect.innerHTML = sortedCats.map(c => `<option value="${c}">${c}</option>`).join('');
}

function toggleOthersInput() {
    const val = document.getElementById('purchase-category').value;
    document.getElementById('others-input-wrapper').classList.toggle('hidden', val !== 'Others');
    if (val === 'Others') document.getElementById('purchase-others').required = true;
    else document.getElementById('purchase-others').required = false;
}

async function savePurchase(e) {
    e.preventDefault();
    const id = document.getElementById('purchase-id').value;
    const data = {
        bank: document.getElementById('purchase-bank').value,
        category: document.getElementById('purchase-category').value,
        date: document.getElementById('purchase-date').value,
        amount: parseFloat(document.getElementById('purchase-amount').value),
        othersText: document.getElementById('purchase-category').value === 'Others' ? document.getElementById('purchase-others').value : ''
    };

    if (id) {
        await userDoc('purchases').doc(id).update(data);
        const idx = purchases.findIndex(p => p.id === id);
        if (idx !== -1) purchases[idx] = { id, ...data };
    } else {
        const ref = await userDoc('purchases').add(data);
        purchases.push({ id: ref.id, ...data });
    }

    if (isHouseholdPurchase(data)) {
        const { year, month } = getBillingMonth(data.date, data.bank);
        currentYear = year;
        currentMonth = month;
    }
    closeModal('modal-purchase');
    renderMonthly();
}

function editPurchase(id) {
    const purchase = purchases.find(p => p.id === id);
    if (!purchase) return;
    document.getElementById('modal-purchase-title').textContent = 'Edit Purchase';
    document.getElementById('purchase-id').value = id;
    populatePurchaseDropdowns();
    document.getElementById('purchase-bank').value = purchase.bank;
    document.getElementById('purchase-category').value = purchase.category;
    document.getElementById('purchase-date').value = purchase.date;
    document.getElementById('purchase-amount').value = purchase.amount;
    if (purchase.category === 'Others') {
        document.getElementById('others-input-wrapper').classList.remove('hidden');
        document.getElementById('purchase-others').value = purchase.othersText || '';
    } else {
        document.getElementById('others-input-wrapper').classList.add('hidden');
    }
    openModal('modal-purchase');
}

function deletePurchase(id) {
    document.getElementById('delete-purchase-id').value = id;
    openModal('modal-delete');
}

async function confirmDelete() {
    const id = document.getElementById('delete-purchase-id').value;
    await userDoc('purchases').doc(id).delete();
    purchases = purchases.filter(p => p.id !== id);
    closeModal('modal-delete');
    renderMonthly();
}

// Settings
let activeSettingsTab = 'features';

function switchSettingsTab(tab) {
    activeSettingsTab = tab;
    ['features', 'budget', 'categories', 'banks'].forEach(t => {
        document.getElementById(`stab-content-${t}`).classList.toggle('hidden', t !== tab);
        const btn = document.getElementById(`stab-${t}`);
        btn.classList.toggle('border-accent', t === tab);
        btn.classList.toggle('text-accent', t === tab);
        btn.classList.toggle('border-transparent', t !== tab);
        btn.classList.toggle('text-gray-400', t !== tab);
    });
}

function openSettings(tab) {
    document.getElementById('settings-recurring-enabled').checked = settings.recurringEnabled || false;
    document.getElementById('settings-loans-enabled').checked = settings.loansEnabled || false;
    document.getElementById('settings-default-budget').value = settings.defaultBudget || '';
    const monthKey = `${currentYear}-${currentMonth}`;
    document.getElementById('settings-override-month-label').textContent = `${MONTH_NAMES[currentMonth]} ${currentYear}`;
    document.getElementById('settings-month-override').value = settings.monthOverrides && settings.monthOverrides[monthKey] != null ? settings.monthOverrides[monthKey] : '';

    // Render categories
    const catList = document.getElementById('categories-list');
    catList.innerHTML = categories.filter(c => c !== 'Others').map(c =>
        `<div class="flex items-center justify-between bg-dark-800 rounded-lg px-3 py-2">
            <span class="text-sm">${c}</span>
            <button onclick="removeCategory('${c}')" class="text-red-400 hover:text-red-300 text-xs">Remove</button>
        </div>`
    ).join('');

    // Render banks
    const bankList = document.getElementById('banks-list');
    bankList.innerHTML = banks.map(b => {
        const name = typeof b === 'string' ? b : b.name;
        const soa = typeof b === 'object' ? b.soaDate : 1;
        return `<div class="flex items-center justify-between bg-dark-800 rounded-lg px-3 py-2">
            <span class="text-sm">${name} <span class="text-gray-500">(SOA: ${soa})</span></span>
            <button onclick="removeBank('${name}')" class="text-red-400 hover:text-red-300 text-xs">Remove</button>
        </div>`;
    }).join('');

    switchSettingsTab(tab || activeSettingsTab);
    openModal('modal-settings');
}

async function saveSettings() {
    const defaultBudget = parseFloat(document.getElementById('settings-default-budget').value) || 0;
    const recurringEnabled = document.getElementById('settings-recurring-enabled').checked;
    const monthKey = `${currentYear}-${currentMonth}`;
    const overrideVal = document.getElementById('settings-month-override').value;

    const changes = {
        defaultBudget, recurringEnabled,
        loansEnabled: document.getElementById('settings-loans-enabled').checked
    };
    const overrides = { ...settings.monthOverrides };
    if (overrideVal !== '') {
        overrides[monthKey] = parseFloat(overrideVal);
        changes.monthOverrides = { [monthKey]: overrides[monthKey] };
    } else if (monthKey in overrides) {
        delete overrides[monthKey];
        changes.monthOverrides = { [monthKey]: firebase.firestore.FieldValue.delete() };
    }
    if (!await saveTrackerFields(trackerDocument(), savedSettings, changes, 'settings')) return;
    settings = { ...settings, ...changes, monthOverrides: overrides };
    savedSettings = settings;
    closeModal('modal-settings');
    updateRecurringTabVisibility();
    updateLoansTabVisibility();
    renderMonthly();
}

async function addCategory() {
    const input = document.getElementById('new-category-input');
    const name = input.value.trim();
    if (!name || categories.includes(name)) return;
    await userDoc('categories').add({ name });
    categories.push(name);
    categories.sort((a, b) => {
        if (a === 'Others') return 1;
        if (b === 'Others') return -1;
        return a.localeCompare(b);
    });
    input.value = '';
    openSettings('categories');
}

async function removeCategory(name) {
    const snap = await userDoc('categories').where('name', '==', name).get({ source: 'server' });
    snap.forEach(doc => doc.ref.delete());
    categories = categories.filter(c => c !== name);
    openSettings('categories');
}

async function addBank() {
    const nameInput = document.getElementById('new-bank-name');
    const soaInput = document.getElementById('new-bank-soa');
    const name = nameInput.value.trim();
    const soa = soaInput.value !== '' ? parseInt(soaInput.value) : 0;
    if (!name || banks.find(b => (typeof b === 'object' ? b.name : b) === name)) return;
    const ref = await userDoc('banks').add({ name, soaDate: soa });
    banks.push({ id: ref.id, name, soaDate: soa });
    banks.sort((a, b) => a.name.localeCompare(b.name));
    nameInput.value = '';
    soaInput.value = '';
    openSettings('banks');
}

async function removeBank(name) {
    const snap = await userDoc('banks').where('name', '==', name).get({ source: 'server' });
    snap.forEach(doc => doc.ref.delete());
    banks = banks.filter(b => (typeof b === 'object' ? b.name : b) !== name);
    openSettings('banks');
}

// Recurring Templates
function openAddRecurring() {
    document.getElementById('modal-recurring-title').textContent = 'Add Recurring Expense';
    document.getElementById('recurring-id').value = '';
    document.getElementById('recurring-form').reset();
    document.getElementById('recurring-active').checked = true;
    populateRecurringDropdowns();
    openModal('modal-recurring');
}

function editRecurring(id) {
    const template = recurringTemplates.find(t => t.id === id);
    if (!template) return;
    document.getElementById('modal-recurring-title').textContent = 'Edit Recurring Expense';
    document.getElementById('recurring-id').value = id;
    populateRecurringDropdowns();
    document.getElementById('recurring-bank').value = template.bank;
    document.getElementById('recurring-category').value = template.category;
    document.getElementById('recurring-amount').value = template.amount;
    document.getElementById('recurring-day').value = template.dayOfMonth;
    document.getElementById('recurring-end-date').value = template.endDate || '';
    document.getElementById('recurring-active').checked = template.active;
    openModal('modal-recurring');
}

function populateRecurringDropdowns() {
    const bankSelect = document.getElementById('recurring-bank');
    const catSelect = document.getElementById('recurring-category');
    bankSelect.innerHTML = banks.map(b => `<option value="${b.name}">${b.name}</option>`).join('');
    catSelect.innerHTML = categories.map(c => `<option value="${c}">${c}</option>`).join('');
}

async function saveRecurringTemplate(e) {
    e.preventDefault();
    const id = document.getElementById('recurring-id').value;
    const endDateVal = document.getElementById('recurring-end-date').value;
    const data = {
        bank: document.getElementById('recurring-bank').value,
        category: document.getElementById('recurring-category').value,
        amount: parseFloat(document.getElementById('recurring-amount').value),
        dayOfMonth: parseInt(document.getElementById('recurring-day').value),
        active: document.getElementById('recurring-active').checked,
        endDate: endDateVal || null
    };

    if (id) {
        await userDoc('recurring').doc(id).update(data);
        const idx = recurringTemplates.findIndex(t => t.id === id);
        if (idx !== -1) recurringTemplates[idx] = { id, ...data };
    } else {
        const ref = await userDoc('recurring').add(data);
        const newTemplate = { id: ref.id, ...data };
        recurringTemplates.push(newTemplate);
        if (data.active) {
            await generateForTemplate(newTemplate);
        }
    }

    closeModal('modal-recurring');
    renderRecurring();
}

async function generateForTemplate(template) {
    const billingMonth = getBillingMonthForRecurring(template);
    const billingKey = `${billingMonth.year}-${String(billingMonth.month).padStart(2, '0')}`;

    if (template.endDate && billingKey > template.endDate) return;

    const alreadyGenerated = recurringLog.some(
        log => log.recurringId === template.id && log.billingMonth === billingKey
    );
    if (alreadyGenerated) return;

    const purchaseDate = buildPurchaseDate(template.dayOfMonth, new Date());
    const purchaseData = {
        bank: template.bank,
        category: template.category,
        date: purchaseDate,
        amount: template.amount,
        othersText: ''
    };

    const ref = await userDoc('purchases').add(purchaseData);
    purchases.push({ id: ref.id, ...purchaseData });

    const logData = { recurringId: template.id, billingMonth: billingKey };
    const logRef = await userDoc('recurringLog').add(logData);
    recurringLog.push({ id: logRef.id, ...logData });
}

function deleteRecurring(id) {
    document.getElementById('delete-recurring-id').value = id;
    openModal('modal-delete-recurring');
}

async function confirmDeleteRecurring() {
    const id = document.getElementById('delete-recurring-id').value;
    await userDoc('recurring').doc(id).delete();
    recurringTemplates = recurringTemplates.filter(t => t.id !== id);
    closeModal('modal-delete-recurring');
    renderRecurring();
}

async function toggleRecurringActive(id) {
    const template = recurringTemplates.find(t => t.id === id);
    if (!template) return;
    template.active = !template.active;
    await userDoc('recurring').doc(id).update({ active: template.active });
    renderRecurring();
}

let recurringSortColumn = 'bank';
let recurringSortDirection = 'asc';

function sortRecurringTable(column) {
    if (recurringSortColumn === column) {
        recurringSortDirection = recurringSortDirection === 'asc' ? 'desc' : 'asc';
    } else {
        recurringSortColumn = column;
        recurringSortDirection = column === 'amount' ? 'desc' : 'asc';
    }
    updateRecurringSortIcons();
    renderRecurring();
}

function updateRecurringSortIcons() {
    ['bank', 'category', 'amount', 'day', 'endDate', 'active'].forEach(col => {
        const el = document.getElementById(`sort-icon-r-${col}`);
        if (col === recurringSortColumn) {
            el.textContent = recurringSortDirection === 'asc' ? '▲' : '▼';
        } else {
            el.textContent = '';
        }
    });
}

function renderRecurring() {
    const tbody = document.getElementById('recurring-table-body');
    const emptyMsg = document.getElementById('recurring-empty');

    if (recurringTemplates.length === 0) {
        tbody.innerHTML = '';
        emptyMsg.classList.remove('hidden');
        return;
    }

    emptyMsg.classList.add('hidden');

    const sorted = [...recurringTemplates].sort((a, b) => {
        let cmp = 0;
        if (recurringSortColumn === 'bank') cmp = a.bank.localeCompare(b.bank);
        else if (recurringSortColumn === 'category') cmp = a.category.localeCompare(b.category);
        else if (recurringSortColumn === 'amount') cmp = a.amount - b.amount;
        else if (recurringSortColumn === 'day') cmp = a.dayOfMonth - b.dayOfMonth;
        else if (recurringSortColumn === 'endDate') cmp = (a.endDate || '9999-99').localeCompare(b.endDate || '9999-99');
        else if (recurringSortColumn === 'active') cmp = (a.active === b.active) ? 0 : a.active ? -1 : 1;
        return recurringSortDirection === 'asc' ? cmp : -cmp;
    });

    const editIcon = `<svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M11 5H6a2 2 0 00-2 2v11a2 2 0 002 2h11a2 2 0 002-2v-5m-1.414-9.414a2 2 0 112.828 2.828L11.828 15H9v-2.828l8.586-8.586z"/></svg>`;
    const delIcon = `<svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16"/></svg>`;

    tbody.innerHTML = sorted.map(t => `
        <tr class="border-b border-gray-700/30 whitespace-nowrap">
            <td class="px-4 py-3">
                <div class="flex items-center gap-1">
                    <button data-admin-only onclick="editRecurring('${t.id}')" class="text-accent hover:text-accent-light p-1">${editIcon}</button>
                    <button data-admin-only onclick="deleteRecurring('${t.id}')" class="text-red-400 hover:text-red-300 p-1">${delIcon}</button>
                </div>
            </td>
            <td class="px-4 py-3 text-sm font-medium">${t.bank}</td>
            <td class="px-4 py-3 text-sm">${t.category}</td>
            <td class="px-4 py-3 text-sm font-semibold">₱${formatNumber(t.amount)}</td>
            <td class="px-4 py-3 text-sm">${t.dayOfMonth}</td>
            <td class="px-4 py-3 text-sm">${t.endDate || '—'}</td>
            <td class="px-4 py-3">
                <button ${viewerMode ? 'disabled' : ''} onclick="toggleRecurringActive('${t.id}')" class="text-sm ${t.active ? 'text-green-400' : 'text-gray-500'}">${t.active ? 'Active' : 'Paused'}</button>
            </td>
        </tr>
    `).join('');
}

// Modal helpers
function openModal(id) { if (viewerMode) return; document.getElementById(id).classList.remove('hidden'); }
function closeModal(id) { document.getElementById(id).classList.add('hidden'); }

// Utility
function formatNumber(n) {
    return n.toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function formatDate(dateStr) {
    const d = new Date(dateStr + 'T12:00:00');
    return d.toLocaleDateString('en-PH', { month: 'short', day: 'numeric', year: 'numeric' });
}

function generateColors(count) {
    const palette = [
        '#0ea5e9', '#8b5cf6', '#ec4899', '#f59e0b', '#10b981',
        '#ef4444', '#6366f1', '#14b8a6', '#f97316', '#84cc16',
        '#06b6d4', '#a855f7', '#e11d48', '#eab308', '#22c55e'
    ];
    const colors = [];
    for (let i = 0; i < count; i++) colors.push(palette[i % palette.length]);
    return colors;
}

// ─── Loans ───────────────────────────────────────────────────────────────────

async function loadLoans() {
    const snap = await userDoc('loans').get({ source: 'server' });
    loans = snap.docs.map(d => ({ id: d.id, ...d.data() }));
}

async function loadLoanPayments() {
    const snap = await userDoc('loanPayments').get({ source: 'server' });
    loanPayments = {};
    snap.docs.forEach(d => { loanPayments[d.id] = d.data(); });
}

function getLoanPaymentKey(loanId, month, year) {
    return `${loanId}-${year}-${String(month).padStart(2, '0')}`;
}

function loanActiveInMonth(loan, month, year) {
    const ym = year * 12 + month;
    const [sy, sm] = loan.startMonth.split('-').map(Number);
    const start = sy * 12 + (sm - 1);
    const end = start + loan.duration - 1;
    return ym >= start && ym <= end;
}

function loansForMonth(month, year) {
    return loans.filter(l => loanActiveInMonth(l, month, year));
}

function renderLoanSummaryBar() {
    const bar = document.getElementById('loan-summary-bar');
    const today = new Date();
    const nowYM = today.getFullYear() * 12 + today.getMonth();

    const active = loans.filter(l => {
        const [sy, sm] = l.startMonth.split('-').map(Number);
        const start = sy * 12 + (sm - 1);
        const end = start + l.duration - 1;
        return nowYM <= end;
    });

    if (active.length === 0) {
        bar.innerHTML = '';
        return;
    }

    const cards = active.map(l => {
        const paidCount = Object.keys(loanPayments).filter(k => k.startsWith(`${l.id}-`) && loanPayments[k]?.paid).length;
        const monthsLeft = Math.max(0, l.duration - paidCount);
        const remaining = monthsLeft * parseFloat(l.amount);
        return `<div class="bg-dark-700 rounded-xl px-4 py-3 flex flex-col gap-1 flex-shrink-0 w-[72vw] sm:w-auto snap-start">
            <div class="text-xs text-gray-400 truncate">${l.bank} — ${l.name}</div>
            <div class="text-sm font-semibold">₱${formatNumber(parseFloat(l.amount))}<span class="text-gray-500 font-normal">/mo</span></div>
            <div class="text-xs text-gray-400">${monthsLeft} month${monthsLeft !== 1 ? 's' : ''} left &nbsp;·&nbsp; <span class="text-gray-200">₱${formatNumber(remaining)}</span> remaining</div>
        </div>`;
    }).join('');

    bar.innerHTML = `<h2 class="text-sm font-semibold text-gray-300 mb-2 uppercase tracking-wide">Active Loans</h2>
        <div class="flex gap-3 mb-2 overflow-x-auto snap-x snap-mandatory pb-1 scrollbar-hide sm:flex-wrap sm:overflow-visible">${cards}</div>`;
}

function renderLoans() {
    document.getElementById('loan-month-label').textContent = `${MONTH_NAMES[loanMonth]} ${loanYear}`;
    renderLoanSummaryBar();

    const monthLoans = loansForMonth(loanMonth, loanYear);
    const tbody = document.getElementById('loans-table-body');
    const emptyMsg = document.getElementById('loans-empty');

    if (monthLoans.length === 0) {
        tbody.innerHTML = '';
        emptyMsg.classList.remove('hidden');
        return;
    }
    emptyMsg.classList.add('hidden');

    const editIcon = `<svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M11 5H6a2 2 0 00-2 2v11a2 2 0 002 2h11a2 2 0 002-2v-5m-1.414-9.414a2 2 0 112.828 2.828L11.828 15H9v-2.828l8.586-8.586z"/></svg>`;
    const delIcon = `<svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16"/></svg>`;

    tbody.innerHTML = monthLoans.map(l => {
        const key = getLoanPaymentKey(l.id, loanMonth, loanYear);
        const paid = loanPayments[key]?.paid || false;
        const paidBtn = paid
            ? `<button ${viewerMode ? 'disabled' : ''} onclick="toggleLoanPaid('${l.id}')" class="px-3 py-1 rounded-lg text-xs font-medium bg-green-900/40 text-green-400 hover:bg-green-900/60 transition-colors">Paid</button>`
            : `<button ${viewerMode ? 'disabled' : ''} onclick="toggleLoanPaid('${l.id}')" class="px-3 py-1 rounded-lg text-xs font-medium bg-gray-700 text-gray-400 hover:bg-gray-600 transition-colors">Unpaid</button>`;
        return `<tr class="border-b border-gray-700/30 whitespace-nowrap">
            <td class="px-4 py-3">
                ${!paid ? `<div class="flex items-center gap-1">
                    <button data-admin-only onclick="editLoan('${l.id}')" class="text-accent hover:text-accent-light p-1">${editIcon}</button>
                    <button data-admin-only onclick="deleteLoan('${l.id}')" class="text-red-400 hover:text-red-300 p-1">${delIcon}</button>
                </div>` : ''}
            </td>
            <td class="px-4 py-3 text-sm font-medium">${l.bank}</td>
            <td class="px-4 py-3 text-sm">${l.name}</td>
            <td class="px-4 py-3 text-sm font-semibold">₱${formatNumber(parseFloat(l.amount))}</td>
            <td class="px-4 py-3">${paidBtn}</td>
        </tr>`;
    }).join('');
}

function changeLoanMonth(delta) {
    loanMonth += delta;
    if (loanMonth > 11) { loanMonth = 0; loanYear++; }
    if (loanMonth < 0) { loanMonth = 11; loanYear--; }
    renderLoans();
}

function goToLoanToday() {
    loanMonth = new Date().getMonth();
    loanYear = new Date().getFullYear();
    renderLoans();
}

async function toggleLoanPaid(loanId) {
    const key = getLoanPaymentKey(loanId, loanMonth, loanYear);
    const current = loanPayments[key]?.paid || false;
    const previous = loanPayments[key] || {};
    const changes = { paid: !current };
    if (!await saveTrackerFields(userDoc('loanPayments').doc(key), previous, changes)) return;
    loanPayments[key] = { ...previous, ...changes };
    renderLoans();
}

function updateLoanEndPreview() {
    const start = document.getElementById('loan-start').value;
    const duration = parseInt(document.getElementById('loan-duration').value);
    const preview = document.getElementById('loan-end-preview');
    if (!start || !duration || duration < 1) { preview.textContent = '—'; return; }
    const [y, m] = start.split('-').map(Number);
    const endYM = y * 12 + (m - 1) + duration - 1;
    const endYear = Math.floor(endYM / 12);
    const endMonth = endYM % 12;
    preview.textContent = `${MONTH_NAMES[endMonth]} ${endYear}`;
}

function openAddLoan() {
    document.getElementById('modal-loan-title').textContent = 'Add Loan';
    document.getElementById('loan-id').value = '';
    document.getElementById('loan-form').reset();
    document.getElementById('loan-end-preview').textContent = '—';
    const today = new Date();
    document.getElementById('loan-start').value = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}`;
    openModal('modal-loan');
}

function editLoan(id) {
    const loan = loans.find(l => l.id === id);
    if (!loan) return;
    document.getElementById('modal-loan-title').textContent = 'Edit Loan';
    document.getElementById('loan-id').value = id;
    document.getElementById('loan-bank').value = loan.bank;
    document.getElementById('loan-name').value = loan.name;
    document.getElementById('loan-amount').value = loan.amount;
    document.getElementById('loan-start').value = loan.startMonth;
    document.getElementById('loan-duration').value = loan.duration;
    updateLoanEndPreview();
    openModal('modal-loan');
}

async function saveLoan(e) {
    e.preventDefault();
    const id = document.getElementById('loan-id').value;
    const data = {
        bank: document.getElementById('loan-bank').value.trim(),
        name: document.getElementById('loan-name').value.trim(),
        amount: parseFloat(document.getElementById('loan-amount').value),
        startMonth: document.getElementById('loan-start').value,
        duration: parseInt(document.getElementById('loan-duration').value)
    };
    if (id) {
        await userDoc('loans').doc(id).update(data);
        const idx = loans.findIndex(l => l.id === id);
        if (idx !== -1) loans[idx] = { id, ...data };
    } else {
        const ref = await userDoc('loans').add(data);
        loans.push({ id: ref.id, ...data });
    }
    closeModal('modal-loan');
    renderLoans();
}

function deleteLoan(id) {
    document.getElementById('delete-loan-id').value = id;
    openModal('modal-delete-loan');
}

async function confirmDeleteLoan() {
    const id = document.getElementById('delete-loan-id').value;
    await userDoc('loans').doc(id).delete();
    loans = loans.filter(l => l.id !== id);
    // clean up payment records for this loan
    const keysToDelete = Object.keys(loanPayments).filter(k => k.startsWith(`${id}-`));
    await Promise.all(keysToDelete.map(k => userDoc('loanPayments').doc(k).delete()));
    keysToDelete.forEach(k => delete loanPayments[k]);
    closeModal('modal-delete-loan');
    renderLoans();
}

// Close modals on backdrop click
document.querySelectorAll('.modal-backdrop').forEach(modal => {
    modal.addEventListener('click', e => {
        if (e.target === modal) closeModal(modal.id);
    });
});
