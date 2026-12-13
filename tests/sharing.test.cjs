const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

test('viewer loads owner settings and records without generating defaults or recurring purchases', async () => {
    const snapshot = { empty: true, docs: [], exists: true, data: () => ({ settings: { recurringEnabled: true, defaultBudget: 20000 } }) };
    const query = { get: async () => snapshot, orderBy() { return this; } };
    const firestore = { collection: () => ({ doc(uid) {
        assert.equal(uid, 'admin');
        return { get: query.get, collection: () => query };
    } }) };
    const context = vm.createContext({
        firebase: { initializeApp() {}, auth: () => ({ onAuthStateChanged() {} }), firestore: () => firestore },
        document: { querySelectorAll: () => [] }
    });
    for (const file of ['sharing.js', 'app.js']) {
        vm.runInContext(fs.readFileSync(path.join(__dirname, '..', file), 'utf8'), context);
    }
    await vm.runInContext(`
        currentUser = { uid: 'viewer' }; sharingOwner = 'admin'; viewerMode = true;
        updateRecurringTabVisibility = updateLoansTabVisibility = renderMonthly = () => {};
        generateRecurringPurchases = () => { throw Error('Viewer triggered generation'); };
        loadData();
    `, context);
    assert.equal(vm.runInContext('settings.defaultBudget', context), 20000);
});

// This integration test only targets a loopback emulator with a demo project.
test('Firestore enforces owner, viewer, uninvited and revoked access', {
    skip: process.env.FIRESTORE_EMULATOR_HOST !== '127.0.0.1:18769'
}, async () => {
    const project = 'demo-monthly-expense';
    const base = 'http://127.0.0.1:18769/v1/projects/' + project + '/databases/(default)/documents/';
    const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url');
    function identity(uid, provider = 'google.com', verified = true) {
        const now = Math.floor(Date.now() / 1000);
        const claims = { sub: uid, user_id: uid, aud: project, iss: 'https://securetoken.google.com/' + project,
            iat: now, exp: now + 3600, auth_time: now, email: uid + '@example.org', email_verified: verified,
            firebase: { sign_in_provider: provider } };
        return encode({ alg: 'none', typ: 'JWT' }) + '.' + encode(claims) + '.';
    }
    async function access(token, method, doc, fields, expected = 200) {
        const response = await fetch(base + doc, { method, headers: { 'Content-Type': 'application/json',
            ...(token ? { Authorization: 'Bearer ' + token } : {}) }, body: fields && JSON.stringify({ fields }) });
        const result = await response.text();
        assert.equal(response.status, expected, method + ' ' + doc + ': ' + result);
    }
    const owner = identity('admin'), viewer = identity('viewer');
    const config = 'expenseSharing/config', root = config + '/owners/admin';
    const invite = root + '/invites/viewer@example.org', summary = root + '/summaries/current';
    const fields = { viewer: { booleanValue: true } };
    await access('owner', 'PATCH', config, { ownerUid: { stringValue: 'admin' } });
    await access(owner, 'PATCH', invite, fields);
    await access(owner, 'PATCH', summary, {});
    await access(viewer, 'GET', summary);
    await access(viewer, 'GET', invite);
    await access(viewer, 'GET', root + '/invites', undefined, 403);
    await access(viewer, 'PATCH', summary, {}, 403);
    await access(viewer, 'PATCH', invite, fields, 403);
    await access(viewer, 'PATCH', config, { ownerUid: { stringValue: 'viewer' } }, 403);
    for (const collection of ['purchases','banks','categories','loans','loanPayments','annualReports','bankMonthly','recurring','recurringLog']) {
        const doc = 'users/admin/' + collection + '/sample';
        await access(owner, 'PATCH', doc, {});
        await access(viewer, 'GET', doc);
        await access(viewer, 'GET', 'users/admin/' + collection);
        await access(viewer, 'DELETE', doc, undefined, 403);
        await access(viewer, 'PATCH', doc, {}, 403);
    }
    await access(owner, 'PATCH', 'users/admin', {});
    await access(viewer, 'GET', 'users/admin');
    await access(viewer, 'PATCH', 'users/admin', {}, 403);
    await access(viewer, 'GET', 'users/other/purchases/item', undefined, 403);
    for (const token of [identity('outside'), identity('viewer', 'password'), identity('viewer', 'google.com', false), null]) {
        await access(token, 'GET', 'users/admin/purchases/sample', undefined, 403);
        await access(token, 'GET', summary, undefined, 403);
    }
    await access(owner, 'DELETE', invite);
    await access(viewer, 'GET', 'users/admin/purchases/sample', undefined, 403);
    await access(viewer, 'GET', summary, undefined, 403);
});
