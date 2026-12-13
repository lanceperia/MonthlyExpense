const sharingEl = id => document.getElementById(id);
let accessSession = null;
let sharingOwner = null;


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
        let loading = false;
        function closeView(text) {
            if (loading) {
                document.body.hidden = true;
                location.reload();
                return;
            }
            message.textContent = text;
        }
        invitation.onSnapshot({ includeMetadataChanges: true }, async snap => {
            if (snap.metadata.fromCache) { closeView('Checking invitation…'); return; }
            if (!snap.exists) { closeView('No invitation found for ' + email + '.'); return; }
            if (loading) return;
            loading = true;
            currentUser = user;
            viewerMode = true;
            document.body.classList.add('read-only');
            try {
                await loadData();
                sharingEl('shared-access').classList.add('hidden');
                sharingEl('app').classList.remove('hidden');
            } catch (error) {
                loading = false;
                message.textContent = 'Could not load the shared tracker. ' + error.message;
            }
        }, () => closeView('Invitation access is unavailable.'));
    } catch (error) { message.textContent = error.message; }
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
    await sharingRoot().collection('invites').doc(email).set({ viewer: true });
    await listInvites();
    input.value = '';
    sharingEl('sharing-status').textContent = 'Access granted to ' + email + '. Send them the tracker link.';
}
