// The public view reads a dedicated aggregate document. All private reads and
// writes stay on the owner branch of the sign-in flow.
const sharingEl = id => document.getElementById(id);
let accessSession = null;
let sharingOwner = null;
let stopInvitation = () => {};
let stopSummary = () => {};

function sharingRoot() {
    return db.collection('expenseSharing').doc('config').collection('owners').doc(sharingOwner);
}

async function routeAccount(user) {
    if (accessSession && accessSession.uid !== user?.uid) {
        // Discard all owner DOM, open dialogs, pending handlers and cached state.
        document.body.hidden = true;
        location.reload();
        return;
    }
    accessSession = user;
    clearArchiveView();
    if (!user) return;
    sharingEl('login-screen').classList.add('hidden');
    sharingEl('shared-access').classList.remove('hidden');
    const message = sharingEl('access-message');
    message.textContent = 'Checking access…';
    try {
        const config = await db.collection('expenseSharing').doc('config').get({ source: 'server' });
        sharingOwner = config.data()?.ownerUid;
        if (!sharingOwner) throw new Error('The project owner must configure the admin account in Firebase.');
        if (sharingOwner === user.uid) {
            currentUser = user;
            await loadData();
            sharingEl('shared-access').classList.add('hidden');
            sharingEl('app').classList.remove('hidden');
            return;
        }
        const email = user.email?.toLowerCase();
        if (!email || !user.emailVerified || email.includes('/')) throw new Error('Sign in with your invited Google account.');
        const invitation = sharingRoot().collection('invites').doc(email);
        function closeView(text) {
            stopSummary();
            sharingEl('shared-totals').replaceChildren();
            message.textContent = text;
        }
        stopInvitation = invitation.onSnapshot({ includeMetadataChanges: true }, snap => {
            closeView('Checking invitation…');
            if (snap.metadata.fromCache) return;
            if (!snap.exists) { message.textContent = 'This account has no invitation.'; return; }
            stopSummary = sharingRoot().collection('summaries').doc('current').onSnapshot({ includeMetadataChanges: true }, report => {
                if (report.metadata.fromCache) { sharingEl('shared-totals').replaceChildren(); message.textContent = 'Waiting for connection…'; return; }
                if (!report.exists) { message.textContent = 'Waiting for the first summary.'; return; }
                message.textContent = 'Updated ' + report.data().publishedAt.toDate().toLocaleString();
                displaySharedTotals(report.data().years);
            }, () => closeView('Shared summaries are unavailable.'));
        }, () => closeView('Invitation access is unavailable.'));
    } catch (error) { message.textContent = error.message; }
}

function aggregateSummaries(records, billingBanks) {
    const years = new Map();
    for (const purchase of records) {
        if (purchase.category === 'Payment') continue;
        const { year, month } = getBillingMonth(purchase.date, purchase.bank, billingBanks);
        const cents = Math.round(Number(purchase.amount) * 100);
        if (!Number.isSafeInteger(cents) || !Number.isInteger(month)) throw new Error('A purchase has an invalid date or amount.');
        if (!years.has(year)) years.set(year, { year, months: Array(12).fill(0), total: 0 });
        const summary = years.get(year);
        summary.months[month] += cents;
        summary.total += cents;
    }
    return [...years.values()].sort((a, b) => b.year - a.year);
}

function displaySharedTotals(years) {
    const view = sharingEl('shared-totals');
    view.replaceChildren();
    if (!years.length) view.textContent = 'No recorded expenses.';
    for (const year of years) {
        const details = document.createElement('details');
        details.open = year === years[0];
        const title = document.createElement('summary');
        title.className = 'cursor-pointer font-semibold py-3';
        title.textContent = year.year + ' · ₱' + formatNumber(year.total / 100);
        const table = document.createElement('table');
        table.className = 'w-full text-sm';
        year.months.forEach((amount, index) => {
            const row = table.insertRow();
            row.insertCell().textContent = MONTH_NAMES[index];
            const cell = row.insertCell();
            cell.className = 'text-right';
            cell.textContent = '₱' + formatNumber(amount / 100);
        });
        details.append(title, table);
        view.append(details);
    }
}

async function publishSharedTotals() {
    const [items, bankDocs] = await Promise.all(['purchases', 'banks'].map(name => userDoc(name).get({ source: 'server' })));
    const years = aggregateSummaries(items.docs.map(doc => doc.data()), bankDocs.docs.map(doc => doc.data()));
    await sharingRoot().collection('summaries').doc('current').set({ years, publishedAt: firebase.firestore.FieldValue.serverTimestamp() });
}

async function manageSharing(action) {
    if (currentUser?.uid !== sharingOwner || !currentUser) return;
    const status = sharingEl('sharing-status');
    try {
        await action();
    } catch (error) { status.textContent = error.message; }
}

async function listInvites() {
    const invites = await sharingRoot().collection('invites').get({ source: 'server' });
    const list = sharingEl('invite-list');
    list.replaceChildren();
    for (const invite of invites.docs) {
        const row = document.createElement('div');
        row.className = 'flex justify-between gap-3 py-1';
        const remove = document.createElement('button');
        remove.type = 'button';
        remove.textContent = 'Revoke';
        remove.setAttribute('aria-label', 'Revoke access for ' + invite.id);
        remove.onclick = () => manageSharing(async () => {
            await invite.ref.delete();
            await listInvites();
            sharingEl('sharing-status').textContent = 'Access revoked for ' + invite.id;
        });
        row.append(invite.id, remove);
        list.append(row);
    }
}

async function inviteViewer() {
    const input = sharingEl('invite-email');
    if (!input.reportValidity()) return;
    const email = input.value.trim().toLowerCase();
    if (email.includes('/') || email === currentUser.email.toLowerCase()) throw new Error('Enter another Google account email.');
    await publishSharedTotals();
    await sharingRoot().collection('invites').doc(email).set({ viewer: true });
    await listInvites();
    input.value = '';
    sharingEl('sharing-status').textContent = 'Access granted to ' + email + '. Send them the tracker link.';
}
