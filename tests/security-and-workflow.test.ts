import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, ChildProcess } from 'node:child_process';

const PORT = 5098;
const BASE = `http://127.0.0.1:${PORT}/api`;

let server: ChildProcess;

async function waitForServer() {
  for (let i = 0; i < 40; i++) {
    try {
      const res = await fetch(`${BASE}/health`);
      if (res.ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error('Test server failed to start');
}

test.before(async () => {
  server = spawn('node', ['dist/index.js'], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      PORT: String(PORT),
      NODE_ENV: 'development',
      SKIP_MONGO: 'true', // Isolated local dev store — never touches production MongoDB Atlas
      MONGODB_URI: '',
      AUTH_SECRET: 'integration-test-auth-secret-32-chars-min',
      ADMIN_USERNAME: 'admin',
      ADMIN_PASSWORD: 'TestAdminPassword!2026',
      MANAGEMENT_USERNAME: 'manager',
      MANAGEMENT_PASSWORD: 'TestMgmtPassword!2026',
      PRODUCTION_USERNAME: 'prod',
      PRODUCTION_PASSWORD: 'TestProdPassword!2026',
      QC_USERNAME: 'qcuser',
      QC_PASSWORD: 'TestQcPassword!2026'
    },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  await waitForServer();
});

test.after(() => {
  server?.kill();
});

async function loginAs(username: string, password: string): Promise<string> {
  const res = await fetch(`${BASE}/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, password })
  });
  assert.equal(res.status, 200);
  const json: any = await res.json();
  assert.ok(json.token);
  return json.token;
}

test('A. Authentication & Session Revocation', async () => {
  const badLogin = await fetch(`${BASE}/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password: 'wrong' })
  });
  assert.equal(badLogin.status, 401);

  const token = await loginAs('admin', 'TestAdminPassword!2026');
  const me = await fetch(`${BASE}/auth/me`, { headers: { Authorization: `Bearer ${token}` } });
  assert.equal(me.status, 200);

  // Logout revokes token
  await fetch(`${BASE}/auth/logout`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}` }
  });
  const meAfterLogout = await fetch(`${BASE}/auth/me`, { headers: { Authorization: `Bearer ${token}` } });
  assert.equal(meAfterLogout.status, 401);
});

test('B. RBAC Role Enforcement', async () => {
  const prodToken = await loginAs('prod', 'TestProdPassword!2026');
  const qcToken = await loginAs('qcuser', 'TestQcPassword!2026');
  const mgmtToken = await loginAs('manager', 'TestMgmtPassword!2026');

  // Production cannot delete products, clear-all, or download backups
  assert.equal((await fetch(`${BASE}/products/prod-active-air-1200`, { method: 'DELETE', headers: { Authorization: `Bearer ${prodToken}` } })).status, 403);
  assert.equal((await fetch(`${BASE}/clear-all`, { method: 'POST', headers: { Authorization: `Bearer ${prodToken}` } })).status, 403);
  assert.equal((await fetch(`${BASE}/backup`, { headers: { Authorization: `Bearer ${prodToken}` } })).status, 403);

  // QC cannot manufacture batches
  assert.equal((await fetch(`${BASE}/batches/manufacture`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${qcToken}` },
    body: JSON.stringify({ productId: 'prod-active-air-1200', quantity: 1 })
  })).status, 403);

  // Management can read analytics
  assert.equal((await fetch(`${BASE}/analytics`, { headers: { Authorization: `Bearer ${mgmtToken}` } })).status, 200);
});

test('C. Manufacturing, QC Lifecycle, Warranty & Cashback End-to-End', async () => {
  const adminToken = await loginAs('admin', 'TestAdminPassword!2026');
  const prodToken = await loginAs('prod', 'TestProdPassword!2026');
  const qcToken = await loginAs('qcuser', 'TestQcPassword!2026');

  // 1. Reject invalid manufacturing inputs
  assert.equal((await fetch(`${BASE}/batches/manufacture`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${prodToken}` },
    body: JSON.stringify({ productId: 'nonexistent', quantity: 2 })
  })).status, 500);

  assert.equal((await fetch(`${BASE}/batches/manufacture`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${prodToken}` },
    body: JSON.stringify({ productId: 'prod-active-air-1200', quantity: 0 })
  })).status, 400);

  // 2. Manufacture 2 valid units
  const mfgRes = await fetch(`${BASE}/batches/manufacture`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${prodToken}` },
    body: JSON.stringify({ productId: 'prod-active-air-1200', quantity: 2 })
  });
  assert.equal(mfgRes.status, 201);
  const mfgJson: any = await mfgRes.json();
  const unit1 = mfgJson.data.units[0];
  assert.equal(unit1.qcPassed, false);
  assert.equal(unit1.status, 'manufactured');

  // 3. Production cannot mark qc_passed; QC can
  assert.equal((await fetch(`${BASE}/units/${unit1.serialNumber}/status`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${prodToken}` },
    body: JSON.stringify({ status: 'qc_passed' })
  })).status, 403);

  assert.equal((await fetch(`${BASE}/units/${unit1.serialNumber}/status`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${qcToken}` },
    body: JSON.stringify({ status: 'qc_passed' })
  })).status, 200);

  // 4. Reject unknown serial warranty registration & cashback claim
  assert.equal((await fetch(`${BASE}/units/GA-CF-202612-B99-9999/register-warranty`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ customerName: 'Test User', customerPhone: '9876543210', customerAddress: '123 Street' })
  })).status, 404);

  assert.equal((await fetch(`${BASE}/units/GA-CF-202612-B99-9999/claim-cashback`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ electricianName: 'Tech', electricianPhone: '9876543210', electricianUpiId: 'tech@upi' })
  })).status, 404);

  // 5. Register warranty on real unit & verify duplicate blocked
  const regRes = await fetch(`${BASE}/units/${unit1.serialNumber}/register-warranty`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      customerName: 'Arun Kumar',
      customerPhone: '9876543210',
      customerAddress: '42 Anna Nagar, Coimbatore'
    })
  });
  assert.equal(regRes.status, 200);
  const regJson: any = await regRes.json();
  assert.equal(regJson.data.registration.customerAddress, '42 Anna Nagar, Coimbatore');

  assert.equal((await fetch(`${BASE}/units/${unit1.serialNumber}/register-warranty`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ customerName: 'Duplicate', customerPhone: '9999999999' })
  })).status, 409);

  // 6. Public /verify masks PII
  const verifyRes = await fetch(`${BASE}/verify/${unit1.serialNumber}`);
  assert.equal(verifyRes.status, 200);
  const verifyJson: any = await verifyRes.json();
  assert.equal(verifyJson.certificate.isWarrantyRegistered, true);
  assert.equal(verifyJson.certificate.warrantyRegistration?.customerPhone, undefined);

  // 7. Electrician cashback claim -> approve (no fake UTR) -> mark-paid (real UTR) -> duplicate blocked
  const claimRes = await fetch(`${BASE}/units/${unit1.serialNumber}/claim-cashback`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      electricianName: 'Ravi',
      electricianPhone: '9123456789',
      electricianUpiId: 'ravi@okaxis'
    })
  });
  assert.equal(claimRes.status, 200);

  const approveRes = await fetch(`${BASE}/units/${unit1.serialNumber}/approve-cashback`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${adminToken}` }
  });
  assert.equal(approveRes.status, 200);
  const approveJson: any = await approveRes.json();
  assert.equal(approveJson.data.electricianClaim.status, 'approved');
  assert.equal(approveJson.data.electricianClaim.utrNumber, undefined);

  const paidRes = await fetch(`${BASE}/units/${unit1.serialNumber}/mark-paid`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
    body: JSON.stringify({ utrNumber: 'UTR42991008821' })
  });
  assert.equal(paidRes.status, 200);
  assert.equal((await paidRes.json() as any).data.electricianClaim.status, 'paid');

  // Duplicate payout blocked
  assert.equal((await fetch(`${BASE}/units/${unit1.serialNumber}/mark-paid`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
    body: JSON.stringify({ utrNumber: 'UTR99999999999' })
  })).status, 409);
});
