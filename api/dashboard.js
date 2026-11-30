
const { initializeApp, cert, getApps } = require('firebase-admin/app');
const { getFirestore } = require('firebase-admin/firestore');
const { randomBytes, randomUUID, scryptSync, timingSafeEqual, createHmac } = require('node:crypto');
const branches = ['BKK01','BKK02','BKK03','CBI01','RYG01','PTE01','SKN01'];

function hash(password, salt = randomBytes(16).toString('hex')) {
  return salt + ':' + scryptSync(password, salt, 64).toString('hex');
}
function valid(password, stored) {
  return typeof password === 'string' && password.length <= 128 && Boolean(stored) &&
    timingSafeEqual(Buffer.from(hash(password, stored.split(':')[0])), Buffer.from(stored));
}
function sign(value) {
  return createHmac('sha256', process.env.SESSION_SECRET).update(value).digest('hex');
}
function publicUser({ passwordHash, sessionVersion, ...user }) { return user; }
function reject(status) { throw Object.assign(new Error('Request rejected'), { status }); }
function passwordHash(password) {
  if (typeof password !== 'string' || password.length < 14 || password.length > 128) reject(400);
  return hash(password);
}

module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') return res.status(405).end();
  const origin = req.headers.origin;
  if (origin !== 'https://' + req.headers.host || !req.headers['content-type']?.startsWith('application/json')) return res.status(403).end();
  try {
    if (!process.env.FIREBASE_SERVICE_ACCOUNT || (process.env.SESSION_SECRET || '').length < 32) reject(503);
    const body = req.body;
    if (!body || typeof body !== 'object') reject(400);
    const app = getApps()[0] || initializeApp({ credential: cert(JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT)) });
    const db = getFirestore(app);
    const ref = db.doc('dashboard/state');
    const result = await db.runTransaction(async tx => {
      const snapshot = await tx.get(ref);
      const state = snapshot.data() || { revision: 0, users: [], records: [], targets: {} };
      if (body.action === 'login') {
        if (!snapshot.exists) {
          const initial = process.env.INITIAL_ADMIN_PASSWORD;
          if (typeof initial !== 'string' || initial.length < 20 || initial.length > 128) reject(503);
          if (body.username !== 'admin' || body.password !== initial) reject(401);
          state.users.push({ id:'admin-default', username:'admin', fullName:'Area 3 Admin', role:'ADMIN', allowedBranches:branches, passwordHash:hash(initial), sessionVersion:randomUUID() });
          tx.create(ref, state);
        }
        const user = state.users.find(item => item.username.toLowerCase() === body.username);
        if (!valid(body.password, user?.passwordHash)) reject(401);
        const payload = Buffer.from(JSON.stringify([user.id, user.sessionVersion, Date.now() + 8 * 3600000])).toString('base64url');
        return { cookie: payload + '.' + sign(payload) };
      }
      const cookie = (req.headers.cookie || '').match(/(?:^|; *)area3_session=([^;]+)/)?.[1];
      if (body.action === 'logout') return { cookie: '' };
      const [payload, signature] = (cookie || '').split('.');
      if (!signature || !/^[a-f0-9]{64}$/.test(signature) ||
          !timingSafeEqual(Buffer.from(signature), Buffer.from(sign(payload)))) reject(401);
      const [id, version, expiration] = JSON.parse(Buffer.from(payload, 'base64url').toString());
      const user = state.users.find(entry => entry.id === id && entry.sessionVersion === version);
      if (!user || Date.now() >= expiration) reject(401);
      const admin = user.role === 'ADMIN';
      const allowed = admin ? branches : user.allowedBranches;
      if (body.action === 'state') return {
        revision: state.revision, user: publicUser(user), users: admin ? state.users.map(publicUser) : [publicUser(user)],
        records: state.records.filter(record => allowed.includes(record.branch)),
        targets: Object.fromEntries(Object.entries(state.targets).filter(([branch]) => allowed.includes(branch)))
      };
      if (body.action === 'password') {
        user.passwordHash = passwordHash(body.password);
        user.sessionVersion = randomUUID();
      } else {
        if (body.revision !== state.revision) reject(409);
        if (body.action === 'records' || (body.action === 'restore' && admin)) {
          if (!Array.isArray(body.records)) reject(400);
          const money = ['loanAmount','returnAmount','lppAmount','paAmount','carInsuranceAmount','collateralApprovedAmount'];
          const seen = new Set();
          const clean = body.records.map(record => {
            if (!record || !allowed.includes(record.branch) || !/^[\w-]{1,80}$/.test(record.id) || seen.has(record.id) ||
                !/^\d{4}-\d{2}-\d{2}$/.test(record.date) ||
                !['customerName','contractNo','channel','createdBy'].every(key => typeof record[key] === 'string' && record[key].length <= 300) ||
                !money.every(key => Number.isFinite(record[key]))) reject(400);
            seen.add(record.id);
            const prior = state.records.find(item => item.branch === record.branch && item.id === record.id);
            return {id:record.id, branch:record.branch, date:record.date, customerName:record.customerName, contractNo:record.contractNo,
              channel:record.channel, createdBy:prior?.createdBy || user.username, ...Object.fromEntries(money.map(key => [key, record[key]]))};
          });
          state.records = state.records.filter(record => !allowed.includes(record.branch)).concat(clean);
          if (body.action === 'restore') {
            if (!branches.every(branch => Number.isFinite(body.targets?.[branch]))) reject(400);
            state.targets = Object.fromEntries(branches.map(branch => [branch, body.targets[branch]]));
          }
        } else if (body.action === 'targets' && admin) {
          if (!branches.every(branch => Number.isFinite(body.targets?.[branch]))) reject(400);
          state.targets = Object.fromEntries(branches.map(branch => [branch, body.targets[branch]]));
        } else if (body.action === 'users' && admin) {
          if (!Array.isArray(body.users) || body.users.length > 300 || !body.users.some(entry => entry.id === user.id && entry.role === 'ADMIN')) reject(400);
          const names = new Set();
          const ids = new Set();
          state.users = body.users.map(entry => {
            if (!entry || !/^[\w-]{1,80}$/.test(entry.id) || ids.has(entry.id) ||
                !/^[\w.@-]{1,100}$/.test(entry.username) || names.has(entry.username.toLowerCase()) ||
                typeof entry.fullName !== 'string' || !entry.fullName || entry.fullName.length > 150 ||
                !['ADMIN','STAFF'].includes(entry.role) || !Array.isArray(entry.allowedBranches) ||
                !entry.allowedBranches.every(branch => branches.includes(branch)) ||
                (entry.role === 'STAFF' && !entry.allowedBranches.length)) reject(400);
            ids.add(entry.id);
            names.add(entry.username.toLowerCase());
            const previous = state.users.find(item => item.id === entry.id);
            return { id:entry.id, username:entry.username, fullName:entry.fullName, role:entry.role,
              allowedBranches: entry.role === 'ADMIN' ? branches : [...new Set(entry.allowedBranches)],
              passwordHash: entry.password || !previous ? passwordHash(entry.password) : previous.passwordHash,
              sessionVersion: entry.password || !previous ? randomUUID() : previous.sessionVersion };
          });
        } else reject(403);
      }
      state.revision += 1;
      if (Buffer.byteLength(JSON.stringify(state)) > 750000) reject(413);
      tx.set(ref, state);
      return { revision:state.revision };
    });
    if ('cookie' in result) {
      res.setHeader('Set-Cookie', 'area3_session=' + result.cookie + '; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=' + (result.cookie ? 28800 : 0));
      return res.json({});
    }
    return res.json(result);
  } catch (error) {
    if (!error.status) console.error('Dashboard operation failed', error.code || error.name);
    return res.status(error.status || 500).json({});
  }
};
