const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

test('published summaries contain billing totals only', () => {
    const context = vm.createContext({
        firebase: { initializeApp() {}, auth: () => ({ onAuthStateChanged() {} }), firestore: () => ({}) },
        document: { querySelectorAll: () => [] }
    });
    for (const file of ['sharing.js', 'app.js']) {
        vm.runInContext(fs.readFileSync(path.join(__dirname, '..', file), 'utf8'), context);
    }
    const years = context.aggregateSummaries([
        { date: '2026-12-15', bank: 'BPI', amount: 12.34, category: 'Others', othersText: 'Private' },
        { date: '2026-12-14', bank: 'BPI', amount: -2.22 },
        { date: '2026-12-14', bank: 'BPI', amount: 100, category: 'Payment' }
    ], [{ name: 'BPI', soaDate: 15 }]);
    assert.deepEqual(JSON.parse(JSON.stringify(years)), [
        { year: 2027, months: [1234, ...Array(11).fill(0)], total: 1234 },
        { year: 2026, months: [...Array(11).fill(0), -222], total: -222 }
    ]);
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
        await access(viewer, 'GET', doc, undefined, 403);
        await access(viewer, 'PATCH', doc, {}, 403);
    }
    for (const token of [identity('outside'), identity('viewer', 'password'), identity('viewer', 'google.com', false), null]) {
        await access(token, 'GET', summary, undefined, 403);
    }
    await access(owner, 'DELETE', invite);
    await access(viewer, 'GET', summary, undefined, 403);
});
