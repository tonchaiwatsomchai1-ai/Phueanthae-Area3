
import { initializeApp } from 'https://www.gstatic.com/firebasejs/13.4.0/firebase-app.js';
import { getAuth, onAuthStateChanged, signInWithEmailAndPassword, createUserWithEmailAndPassword, signOut, updatePassword, setPersistence, inMemoryPersistence } from 'https://www.gstatic.com/firebasejs/13.4.0/firebase-auth.js';
import { getFirestore, doc, collection, getDoc, getDocs, runTransaction, writeBatch } from 'https://www.gstatic.com/firebasejs/13.4.0/firebase-firestore.js';

const config = {
  apiKey: 'AIzaSyC6DvVqr80tpq-iTv9k4zhx6KYcaVeIIJo',
  authDomain: 'phueanthae-area-3.firebaseapp.com',
  projectId: 'phueanthae-area-3',
  appId: '1:999914260638:web:be755a06b622e52737938f'
};
const app = initializeApp(config);
const auth = getAuth(app);
const db = getFirestore(app);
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

async function activeProfile() {
  await authReady;
  if (!auth.currentUser) fail(401);
  const p = await getDoc(profileRef(auth.currentUser.uid));
  if (!p.exists()) fail(403);
  if (p.data().username.toLowerCase() !== auth.currentUser.email.split('@')[0]) fail(403);
  return { ...p.data(), id:p.id };
}

async function state() {
  const user = await activeProfile();
  const allowed = user.role === 'ADMIN' ? branches : branches.filter(branch => user.allowedBranches.includes(branch));
  const snapshots = await Promise.all(allowed.map(branch => getDoc(branchRef(branch))));
  loaded = new Map(snapshots.map((snap, i) => [allowed[i], snap.data() || {}]));
  const records = [...loaded].flatMap(([branch, data]) => (data.records || []).map(record => ({...record, branch})));
  const targets = Object.fromEntries([...loaded].map(([branch, data]) => [branch, data.target || 0]));
  const users = user.role === 'ADMIN' ? (await getDocs(collection(db, 'area3Users'))).docs.map(p => ({...p.data(), id:p.id})) : [user];
  return { user, users, records, targets, revision: 0 };
}

async function writeBranchData(action, payload, user) {
  const allowed = user.role === 'ADMIN' ? branches : user.allowedBranches;
  if (action !== 'records' && user.role !== 'ADMIN') fail(403);
  if (payload.records?.some(row => !allowed.includes(row.branch))) fail(403);
  const patch = new Map();
  for (const branch of allowed) {
    const previous = loaded.get(branch) || {};
    const records = action === 'targets' ? previous.records || [] :
      payload.records.filter(row => row.branch === branch);
    const target = action === 'records' ? previous.target || 0 : payload.targets[branch];
    if (!Number.isFinite(target) || JSON.stringify(records).length > 180000) fail(400);
    if (JSON.stringify(records) !== JSON.stringify(previous.records || []) || target !== (previous.target || 0)) {
      patch.set(branch, {records, target, revision:(previous.revision || 0) + 1});
    }
  }
  await runTransaction(db, async tx => {
    const current = await Promise.all([...patch.keys()].map(branch => tx.get(branchRef(branch))));
    for (const snap of current) if ((snap.data()?.revision || 0) !== (loaded.get(snap.id)?.revision || 0)) fail(409);
    for (const [branch, next] of patch) tx.set(branchRef(branch), next);
  });
  for (const [branch, next] of patch) loaded.set(branch, next);
  return {revision:0};
}

async function saveUsers(requested, actor) {
  if (actor.role !== 'ADMIN') fail(403);
  const current = new Map((await getDocs(collection(db, 'area3Users'))).docs.map(profile => [profile.id, profile.data()]));
  const keep = new Set();
  const batch = writeBatch(db);
  for (const user of requested) {
    let id = user.id;
    const previous = current.get(id);
    const username = user.username.trim().toLowerCase();
    if (previous && (previous.username !== username || (user.password && id !== actor.id))) fail(400);
    if (!previous) {
      const secondary = getAuth(initializeApp(config, 'account-creation'));
      await setPersistence(secondary, inMemoryPersistence);
      try {
        id = (await createUserWithEmailAndPassword(secondary, email(username), user.password)).user.uid;
        await signOut(secondary);
      } finally {
        const { deleteApp } = await import('https://www.gstatic.com/firebasejs/13.4.0/firebase-app.js');
        await deleteApp(secondary.app);
      }
    } else if (user.password) await updatePassword(auth.currentUser, user.password);
    keep.add(id);
    const profile = {username,fullName:user.fullName,role:user.role,allowedBranches:user.allowedBranches};
    if (JSON.stringify(previous) !== JSON.stringify(profile)) batch.set(profileRef(id), profile);
  }
  if (!keep.has(actor.id)) fail(403);
  for (const id of current.keys()) if (!keep.has(id)) batch.delete(profileRef(id));
  await batch.commit();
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
  if (action === 'logout') { await signOut(auth); loaded.clear(); return {}; }
  if (action === 'state') return state();
  const user = await activeProfile();
  if (action === 'password') { await updatePassword(auth.currentUser, payload.password); return {revision:0}; }
  if (action === 'users') return saveUsers(payload.users, user);
  if (['records','targets','restore'].includes(action)) return writeBranchData(action,payload,user);
  fail(400);
}
