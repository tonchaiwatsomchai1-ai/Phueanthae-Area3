
import { initializeApp } from 'https://www.gstatic.com/firebasejs/13.4.0/firebase-app.js';
import { getAuth, signInAnonymously } from 'https://www.gstatic.com/firebasejs/13.4.0/firebase-auth.js';
import { getFirestore, doc, getDocFromServer, runTransaction } from 'https://www.gstatic.com/firebasejs/13.4.0/firebase-firestore.js';
const app = initializeApp({
 apiKey: 'AIzaSyC6DvVqr80tpq-iTv9k4zhx6KYcaVeIIJo',
 authDomain: 'phueanthae-area-3.firebaseapp.com',
 projectId: 'phueanthae-area-3',
 appId: '1:999914260638:web:be755a06b622e52737938f'
});
const auth = getAuth(app);
const db = getFirestore(app);
const ref = doc(db, 'area3Sync', 'sales');
export async function connect() {
 await auth.authStateReady();
 return (auth.currentUser || (await signInAnonymously(auth)).user).uid;
}
export async function read() {
 const snap = await getDocFromServer(ref);
 return snap.exists() ? snap.data() : null;
}
export async function write(data, revision) {
 return runTransaction(db, async tx => {
  const snap = await tx.get(ref);
  const current = snap.data()?.revision || 0;
  if (current !== revision) throw Object.assign(new Error('Cloud data changed'), {code:'area3/conflict'});
  tx.set(ref, {...data, revision: current + 1});
  return current + 1;
 });
}
