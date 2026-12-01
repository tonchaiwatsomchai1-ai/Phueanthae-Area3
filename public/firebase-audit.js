
import { getApp } from 'https://www.gstatic.com/firebasejs/13.4.0/firebase-app.js';
import { getAuth } from 'https://www.gstatic.com/firebasejs/13.4.0/firebase-auth.js';
import { getFirestore, collection, doc, getDocFromServer, setDoc, serverTimestamp, query, orderBy, limit, onSnapshot } from 'https://www.gstatic.com/firebasejs/13.4.0/firebase-firestore.js';

const app = getApp();
const auth = getAuth(app);
const db = getFirestore(app);
const logs = collection(db, 'area3AuditLogs');
const pending = new Set();
const prefix = 'area3-audit-pending:';

export function queueAudit(uid, entry) {
    if (auth.currentUser?.uid !== uid) return;
    const key = prefix + uid + ':' + entry.id;
    const data = {
        actorUid: uid,
        username: entry.username,
        occurredAt: entry.timestamp,
        category: entry.category,
        action: entry.action.slice(0, 200),
        device: entry.device.slice(0, 160)
    };
    try { localStorage.setItem(key, JSON.stringify(data)); } catch {}
    sendAudit(key, data);
}

async function sendAudit(key, data) {
    if (pending.has(key) || auth.currentUser?.uid !== data.actorUid) return;
    const id = key.slice((prefix + data.actorUid + ':').length);
    const ref = doc(logs, id);
    pending.add(key);
    try {
        await setDoc(ref, { ...data, syncedAt: serverTimestamp() });
        localStorage.removeItem(key);
    } catch (error) {
        // A retry may encounter an event already committed by another tab.
        if (error.code === 'permission-denied' && auth.currentUser?.uid === data.actorUid) {
            try {
                if ((await getDocFromServer(ref)).data()?.actorUid === data.actorUid) localStorage.removeItem(key);
            } catch {}
        }
    } finally {
        pending.delete(key);
    }
}

export function retryAudit(uid) {
    if (auth.currentUser?.uid !== uid) return;
    const ownPrefix = prefix + uid + ':';
    for (const key of Object.keys(localStorage)) {
        if (!key.startsWith(ownPrefix)) continue;
        try {
            const data = JSON.parse(localStorage.getItem(key));
            if (data?.actorUid === uid) sendAudit(key, data);
        } catch {}
    }
}

export function watchAudit(uid, onData, onError) {
    return onSnapshot(query(logs, orderBy('syncedAt', 'desc'), limit(1000)),
        { includeMetadataChanges: true }, snapshot => {
            if (auth.currentUser?.uid !== uid) return;
            if (snapshot.metadata.fromCache) {
                onData(null, 'กำลังตรวจสิทธิ์และโหลดประวัติกลาง');
                return;
            }
            const entries = snapshot.docs.filter(doc => !doc.metadata.hasPendingWrites).map(doc => {
                const data = doc.data();
                return {
                    id: doc.id,
                    actorUid: data.actorUid,
                    username: data.username,
                    timestamp: data.syncedAt.toDate().toISOString(),
                    category: data.category,
                    action: data.action,
                    device: data.device,
                    detail: data.occurredAt ? 'เวลาบนเครื่อง: ' + data.occurredAt : '',
                    ip: ''
                };
            });
            onData(entries, 'ประวัติกลางล่าสุด (สูงสุด 1,000 รายการ) และประวัติเดิมในเครื่องนี้');
        }, onError);
}
