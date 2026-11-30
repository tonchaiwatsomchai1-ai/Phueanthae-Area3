
import { initializeApp, deleteApp } from 'https://www.gstatic.com/firebasejs/13.4.0/firebase-app.js';
import { getAuth, onAuthStateChanged, signInWithEmailAndPassword, createUserWithEmailAndPassword, signOut, updatePassword, deleteUser, setPersistence, inMemoryPersistence } from 'https://www.gstatic.com/firebasejs/13.4.0/firebase-auth.js';
import { initializeFirestore, persistentLocalCache, persistentMultipleTabManager, doc, collection, getDoc, getDocs, onSnapshot, writeBatch } from 'https://www.gstatic.com/firebasejs/13.4.0/firebase-firestore.js';

const config = {
  apiKey: 'AIzaSyC6DvVqr80tpq-iTv9k4zhx6KYcaVeIIJo',
  authDomain: 'phueanthae-area-3.firebaseapp.com',
  projectId: 'phueanthae-area-3',
  appId: '1:999914260638:web:be755a06b622e52737938f'
};
const app = initializeApp(config);
const auth = getAuth(app);
const db = initializeFirestore(app, { localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager() }) });
const branches = ['BKK01','BKK02','BKK03','CBI01','RYG01','PTE01','SKN01'];
const authReady = new Promise(resolve => {
  const unsubscribe = onAuthStateChanged(auth, () => { unsubscribe(); resolve(); });
});
const profileRef = id => doc(db, 'area3Users', id);
const branchRef = branch => doc(db, 'area3Branches', branch);
const email = username => {
  const normalized = String(username).trim().toLowerCase();
  if (!/^[a-z0-9][a-z0-9_.-]{0,63}$/.test(normalized)) fail(400);
  return normalized + '@phueanthae-area-3.example';
};
function fail(status) { throw Object.assign(new Error('Dashboard request unavailable'), {status}); }
let loaded = new Map();
let stopListening = () => {};

async function activeProfile() {
  await authReady;
  if (!auth.currentUser) fail(401);
  const p = await getDoc(profileRef(auth.currentUser.uid));
  if (!p.exists()) fail(403);
  if (p.data().username.toLowerCase() !== auth.currentUser.email.split('@')[0]) fail(403);
  return { ...p.data(), id:p.id };
}

function allowedBranches(user) {
  return user.role === 'ADMIN' ? branches : branches.filter(branch => user.allowedBranches.includes(branch));
}
function values(user) {
  const rows = allowedBranches(user).map(branch => [branch, loaded.get(branch) || {}]);
  return {
    records: rows.flatMap(([branch, data]) => (data.records || []).map(record => ({...record, branch}))),
    targets: Object.fromEntries(rows.map(([branch, data]) => [branch, data.target || 0]))
  };
}
async function state() {
  const user = await activeProfile();
  const allowed = allowedBranches(user);
  const snapshots = await Promise.all(allowed.map(branch => getDoc(branchRef(branch))));
  loaded = new Map(snapshots.map((snap, i) => [allowed[i], snap.data() || {}]));
  const users = user.role === 'ADMIN' ? (await getDocs(collection(db, 'area3Users'))).docs.map(p => ({...p.data(), id:p.id})) : [user];
  return { user, users, ...values(user), revision: 0 };
}
export async function watchDashboard(onData, onError) {
  stopListening();
  const user = await activeProfile();
  const allowed = allowedBranches(user);
  let active = true;
  const seen = new Map();
  const stops = allowed.map(branch => onSnapshot(branchRef(branch), { includeMetadataChanges:true }, snap => {
    if (!active || auth.currentUser?.uid !== user.id) return;
    seen.set(branch, snap.metadata);
    loaded.set(branch, snap.data() || {});
    if (seen.size === allowed.length) onData({
      ...values(user),
      pending: [...seen.values()].some(data => data.hasPendingWrites),
      cached: [...seen.values()].some(data => data.fromCache)
    });
  }, onError));
  stopListening = () => { active = false; stops.forEach(stop => stop()); };
  return stopListening;
}

async function writeBranchData(action, payload, user) {
  const allowed = allowedBranches(user);
  if (action !== 'records' && user.role !== 'ADMIN') fail(403);
  if (payload.records?.some(row => !allowed.includes(row.branch))) fail(403);
  const patch = new Map();
  for (const branch of allowed) {
    const previous = loaded.get(branch) || {};
    const records = action === 'targets' ? previous.records || [] : payload.records.filter(row => row.branch === branch);
    const target = action === 'records' ? previous.target || 0 : payload.targets[branch];
    if (!Number.isFinite(target) || new Blob([JSON.stringify(records)]).size > 500000 || records.length > 1500) fail(400);
    if (JSON.stringify(records) !== JSON.stringify(previous.records || []) || target !== (previous.target || 0)) {
      patch.set(branch, {records, target, revision:(previous.revision || 0) + 1});
    }
  }
  if (!patch.size) return {revision:0};
  const batch = writeBatch(db);
  for (const [branch, data] of patch) batch.set(branchRef(branch), data);
  for (const [branch, data] of patch) loaded.set(branch, data);
  const committed = batch.commit();
  return {revision:0, committed};
}

async function saveUser(payload, actor) {
  if (actor.role !== 'ADMIN') fail(403);
  const { id, password, fullName, role, allowedBranches } = payload;
  const username = payload.username.trim().toLowerCase();
  const accountEmail = email(username);
  if (!fullName || !['ADMIN','STAFF'].includes(role) || !Array.isArray(allowedBranches) ||
      allowedBranches.some(branch => !branches.includes(branch)) ||
      (role === 'STAFF' && !allowedBranches.length) ||
      typeof password !== 'string' || ((!id || password) && password.length < 6)) fail(400);
  const profile = {username, fullName, role, allowedBranches};
  if (id) {
    if (typeof id !== 'string' || id.includes('/')) fail(400);
    const previous = await getDoc(profileRef(id));
    if (!previous.exists() || previous.data().username.toLowerCase() !== username ||
        (password && id !== actor.id) || (id === actor.id && role !== 'ADMIN')) fail(400);
    if (password) await updatePassword(auth.currentUser, password);
    const batch = writeBatch(db);
    batch.set(profileRef(id), profile);
    await batch.commit();
  } else {
    const secondaryApp = initializeApp(config, 'account-creation');
    let created;
    try {
      const secondary = getAuth(secondaryApp);
      await setPersistence(secondary, inMemoryPersistence);
      created = (await createUserWithEmailAndPassword(secondary, accountEmail, password)).user;
      const batch = writeBatch(db);
      batch.set(profileRef(created.uid), profile);
      await batch.commit();
    } catch (error) {
      if (created) await deleteUser(created).catch(() => {});
      throw error;
    } finally {
      await deleteApp(secondaryApp).catch(() => {});
    }
  }
  return {revision:0};
}

export async function dashboard(action, payload) {
  if (action === 'login') {
    try {
      await signInWithEmailAndPassword(auth, email(payload.username), payload.password);
    } catch (error) {
      if (['auth/invalid-credential','auth/user-not-found','auth/wrong-password'].includes(error.code)) fail(401);
      throw error;
    }
    return {};
  }
  if (action === 'logout') { stopListening(); await signOut(auth); loaded.clear(); return {}; }
  if (action === 'state') return state();
  const user = await activeProfile();
  if (action === 'password') { await updatePassword(auth.currentUser, payload.password); return {revision:0}; }
  if (action === 'deleteUser') {
    const id = payload.userId;
    if (user.role !== 'ADMIN' || typeof id !== 'string' || !id || id.includes('/') || id === user.id || id === 'admin-default') fail(403);
    const batch = writeBatch(db);
    batch.delete(profileRef(id));
    await batch.commit();
    return {revision:0};
  }
  if (action === 'saveUser') return saveUser(payload, user);
  if (['records','targets','restore'].includes(action)) return writeBranchData(action,payload,user);
  fail(400);
}
