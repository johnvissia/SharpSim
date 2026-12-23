import { db } from '@/lib/firebase';
import { assertFirestoreBudget, recordFirestoreUsage } from '@/lib/firestore-quota';

const PROJECT_ID = process.env.FIREBASE_PROJECT_ID || 'studio-5044041186-4b498';
const API_KEY = process.env.NEXT_PUBLIC_FIREBASE_API_KEY || 'AIzaSyCsZFIQYt7yAUpRKM1-KZB0dg36_0WBSQE';

export function parseFirestoreValue(val: any): any {
    if (!val) return null;
    if ('stringValue' in val) return val.stringValue;
    if ('integerValue' in val) return parseInt(val.integerValue, 10);
    if ('doubleValue' in val) return parseFloat(val.doubleValue);
    if ('booleanValue' in val) return val.booleanValue;
    if ('nullValue' in val) return null;
    if ('timestampValue' in val) return val.timestampValue;
    if ('mapValue' in val) {
        const res: Record<string, any> = {};
        for (const [k, v] of Object.entries(val.mapValue.fields || {})) {
            res[k] = parseFirestoreValue(v);
        }
        return res;
    }
    if ('arrayValue' in val) {
        return (val.arrayValue.values || []).map(parseFirestoreValue);
    }
    return null;
}

export function toFirestoreValue(val: any): any {
    if (val === null || val === undefined) return { nullValue: null };
    if (typeof val === 'string') return { stringValue: val };
    if (typeof val === 'boolean') return { booleanValue: val };
    if (typeof val === 'number') {
        if (Number.isInteger(val)) return { integerValue: val.toString() };
        return { doubleValue: val };
    }
    if (Array.isArray(val)) {
        return { arrayValue: { values: val.map(toFirestoreValue) } };
    }
    if (typeof val === 'object') {
        const fields: Record<string, any> = {};
        for (const [k, v] of Object.entries(val)) {
            if (v !== undefined) fields[k] = toFirestoreValue(v);
        }
        return { mapValue: { fields } };
    }
    return { stringValue: String(val) };
}

let cachedAuthToken: string | null = null;
let authTokenExpiresAt = 0;

export async function getFirebaseAuthToken(): Promise<string> {
    if (cachedAuthToken && Date.now() < authTokenExpiresAt - 60000) {
        return cachedAuthToken;
    }
    try {
        const res = await fetch(`https://identitytoolkit.googleapis.com/v1/accounts:signUp?key=${API_KEY}`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'User-Agent': 'Mozilla/5.0'
            },
            body: JSON.stringify({ returnSecureToken: true })
        });
        if (!res.ok) {
            const errText = await res.text();
            throw new Error(`Auth sign-up failed: ${res.status} ${errText}`);
        }
        const data = await res.json();
        cachedAuthToken = data.idToken;
        authTokenExpiresAt = Date.now() + parseInt(data.expiresIn || '3600', 10) * 1000;
        return cachedAuthToken!;
    } catch (e: any) {
        console.error('[firestore-rest] getFirebaseAuthToken error:', e.message);
        throw e;
    }
}

export async function getRestDoc<T = any>(collectionName: string, docId: string, authToken?: string): Promise<T | null> {
    assertFirestoreBudget({ reads: 1 }, `rest:get:${collectionName}`);
    const url = `https://firestore.googleapis.com/v1/projects/${PROJECT_ID}/databases/(default)/documents/${collectionName}/${encodeURIComponent(docId)}?key=${API_KEY}`;
    const headers: Record<string, string> = {};
    if (authToken) {
        headers['Authorization'] = `Bearer ${authToken}`;
    }
    const res = await fetch(url, { headers, cache: 'no-store' });
    recordFirestoreUsage({ reads: 1, source: `rest:get:${collectionName}` });
    if (res.status === 404) return null;
    if (!res.ok) {
        throw new Error(`getRestDoc failed: ${res.statusText}`);
    }
    const d = await res.json();
    const obj: any = { id: docId };
    for (const [k, v] of Object.entries(d.fields || {})) {
        obj[k] = parseFirestoreValue(v);
    }
    return obj as T;
}

export async function getRestCollectionDocs<T = any>(collectionName: string, limit = 300): Promise<T[]> {
    let headers: Record<string, string> = { 'User-Agent': 'Mozilla/5.0' };
    try {
        const token = await getFirebaseAuthToken();
        if (token) {
            headers['Authorization'] = `Bearer ${token}`;
        }
    } catch (e) {
        // Continue without auth header if token fetch fails
    }

    const pageSize = Math.min(Math.max(limit, 1), 300);
    const results: T[] = [];
    let pageToken = '';

    while (results.length < limit) {
        const remaining = limit - results.length;
        const thisPageSize = Math.min(pageSize, remaining);
        assertFirestoreBudget({ reads: thisPageSize }, `rest:list:${collectionName}`);
        const tokenParam = pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : '';
        const url = `https://firestore.googleapis.com/v1/projects/${PROJECT_ID}/databases/(default)/documents/${collectionName}?key=${API_KEY}&pageSize=${thisPageSize}${tokenParam}`;
        const res = await fetch(url, {
            cache: 'no-store',
            headers
        });
        if (!res.ok) {
            throw new Error(`getRestCollectionDocs failed: ${res.statusText}`);
        }
        const data = await res.json();
        const docs = data.documents || [];
        recordFirestoreUsage({ reads: Math.max(1, docs.length), source: `rest:list:${collectionName}` });
        for (const d of docs) {
            const id = d.name.split('/').pop();
            const obj: any = { id };
            for (const [k, v] of Object.entries(d.fields || {})) {
                obj[k] = parseFirestoreValue(v);
            }
            results.push(obj as T);
        }
        if (!data.nextPageToken || docs.length === 0) break;
        pageToken = data.nextPageToken;
    }

    return results;
}

export async function updateRestDoc(collectionName: string, docId: string, data: Record<string, any>, authToken?: string): Promise<any> {
    assertFirestoreBudget({ writes: 1 }, `rest:update:${collectionName}`);
    if (!authToken && adminSdkAvailable !== false) {
        try {
            await db.collection(collectionName).doc(docId).set(data, { merge: true });
            recordFirestoreUsage({ writes: 1, source: `admin:update:${collectionName}` });
            adminSdkAvailable = true;
            return { ok: true, admin: true };
        } catch (err: any) {
            if (err?.name === 'FirestoreQuotaBudgetError') throw err;
            checkAdminSdkFailure(err);
            console.warn(`[firestore-rest] Admin SDK updateRestDoc failed on ${collectionName}/${docId}, falling back to REST:`, err.message);
        }
    }
    const token = authToken || await getFirebaseAuthToken();
    const fields: Record<string, any> = {};
    const fieldPaths: string[] = [];

    for (const [k, v] of Object.entries(data)) {
        fields[k] = toFirestoreValue(v);
        fieldPaths.push(`updateMask.fieldPaths=${encodeURIComponent(k)}`);
    }

    const docPath = `projects/${PROJECT_ID}/databases/(default)/documents/${collectionName}/${encodeURIComponent(docId)}`;
    const url = `https://firestore.googleapis.com/v1/${docPath}?${fieldPaths.join('&')}`;

    const res = await fetch(url, {
        method: 'PATCH',
        headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${token}`,
            'User-Agent': 'Mozilla/5.0'
        },
        body: JSON.stringify({ fields })
    });

    if (!res.ok) {
        const err = await res.text();
        throw new Error(`updateRestDoc error on ${docId}: ${res.status} ${err}`);
    }
    recordFirestoreUsage({ writes: 1, source: `rest:update:${collectionName}` });
    return await res.json();
}

export async function batchSetRestDocs(
    collectionName: string,
    docs: Array<{ id: string; data: Record<string, any> }>
): Promise<void> {
    if (!docs || docs.length === 0) return;
    assertFirestoreBudget({ writes: docs.length }, `rest:batchSet:${collectionName}`);
    const CHUNK_SIZE = 400;

    // Prefer Firebase Admin SDK so writes succeed under strict admin-only firestore.rules
    if (adminSdkAvailable !== false) {
        try {
            for (let i = 0; i < docs.length; i += CHUNK_SIZE) {
                const chunk = docs.slice(i, i + CHUNK_SIZE);
                const batch = db.batch();
                for (const { id, data } of chunk) {
                    const sanitized: Record<string, any> = {};
                    for (const [k, v] of Object.entries(data)) {
                        if (v !== undefined) sanitized[k] = v;
                    }
                    batch.set(db.collection(collectionName).doc(id), sanitized);
                }
                await batch.commit();
                recordFirestoreUsage({ writes: chunk.length, source: `admin:batchSet:${collectionName}` });
            }
            adminSdkAvailable = true;
            return;
        } catch (err: any) {
            if (err?.name === 'FirestoreQuotaBudgetError') throw err;
            checkAdminSdkFailure(err);
            console.warn(`[firestore-rest] Admin SDK batchSetRestDocs failed on ${collectionName}, falling back to REST:`, err.message);
        }
    }

    const token = await getFirebaseAuthToken();

    for (let i = 0; i < docs.length; i += CHUNK_SIZE) {
        const chunk = docs.slice(i, i + CHUNK_SIZE);
        const writes = chunk.map(({ id, data }) => {
            const fields: Record<string, any> = {};
            for (const [k, v] of Object.entries(data)) {
                if (v !== undefined) {
                    fields[k] = toFirestoreValue(v);
                }
            }
            return {
                update: {
                    name: `projects/${PROJECT_ID}/databases/(default)/documents/${collectionName}/${encodeURIComponent(id)}`,
                    fields
                }
            };
        });

        const url = `https://firestore.googleapis.com/v1/projects/${PROJECT_ID}/databases/(default)/documents:commit`;
        const res = await fetch(url, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'Authorization': `Bearer ${token}`
            },
            body: JSON.stringify({ writes })
        });

        if (!res.ok) {
            const errText = await res.text();
            throw new Error(`batchSetRestDocs error on ${collectionName}: ${res.status} ${errText}`);
        }
        recordFirestoreUsage({ writes: chunk.length, source: `rest:batchSet:${collectionName}` });
    }
}

export async function setRestDoc(collectionName: string, docId: string, data: Record<string, any>, authToken?: string): Promise<any> {
    assertFirestoreBudget({ writes: 1 }, `rest:set:${collectionName}`);
    if (!authToken && adminSdkAvailable !== false) {
        try {
            await db.collection(collectionName).doc(docId).set(data);
            recordFirestoreUsage({ writes: 1, source: `admin:set:${collectionName}` });
            adminSdkAvailable = true;
            return { ok: true, admin: true };
        } catch (err: any) {
            if (err?.name === 'FirestoreQuotaBudgetError') throw err;
            checkAdminSdkFailure(err);
            console.warn(`[firestore-rest] Admin SDK setRestDoc failed on ${collectionName}/${docId}, falling back to REST:`, err.message);
        }
    }
    const token = authToken || await getFirebaseAuthToken();
    const fields: Record<string, any> = {};

    for (const [k, v] of Object.entries(data)) {
        fields[k] = toFirestoreValue(v);
    }

    const docPath = `projects/${PROJECT_ID}/databases/(default)/documents/${collectionName}/${encodeURIComponent(docId)}`;
    const url = `https://firestore.googleapis.com/v1/${docPath}`;

    const res = await fetch(url, {
        method: 'PATCH',
        headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${token}`,
            'User-Agent': 'Mozilla/5.0'
        },
        body: JSON.stringify({ fields })
    });

    if (!res.ok) {
        const err = await res.text();
        throw new Error(`setRestDoc error on ${docId}: ${res.status} ${err}`);
    }
    recordFirestoreUsage({ writes: 1, source: `rest:set:${collectionName}` });
    return await res.json();
}

export async function deleteRestDoc(collectionName: string, docId: string): Promise<boolean> {
    assertFirestoreBudget({ deletes: 1 }, `rest:delete:${collectionName}`);
    if (adminSdkAvailable !== false) {
        try {
            await db.collection(collectionName).doc(docId).delete();
            recordFirestoreUsage({ deletes: 1, source: `admin:delete:${collectionName}` });
            adminSdkAvailable = true;
            return true;
        } catch (err: any) {
            if (err?.name === 'FirestoreQuotaBudgetError') throw err;
            checkAdminSdkFailure(err);
            console.warn(`[firestore-rest] Admin SDK deleteRestDoc failed on ${collectionName}/${docId}, falling back to REST:`, err.message);
        }
    }
    const token = await getFirebaseAuthToken();
    const docPath = `projects/${PROJECT_ID}/databases/(default)/documents/${collectionName}/${encodeURIComponent(docId)}`;
    const url = `https://firestore.googleapis.com/v1/${docPath}?key=${API_KEY}`;

    const res = await fetch(url, {
        method: 'DELETE',
        headers: {
            'Authorization': `Bearer ${token}`,
            'User-Agent': 'Mozilla/5.0'
        }
    });

    if (!res.ok && res.status !== 404) {
        const err = await res.text();
        throw new Error(`deleteRestDoc error on ${docId}: ${res.status} ${err}`);
    }
    recordFirestoreUsage({ deletes: 1, source: `rest:delete:${collectionName}` });
    return true;
}

let adminSdkAvailable: boolean | null = null;

function checkAdminSdkFailure(err: any) {
    if (err?.message?.includes('16 UNAUTHENTICATED') || err?.code === 16) {
        adminSdkAvailable = false;
    }
}

/**
 * Resilient helper to fetch a single document: tries Admin SDK first, falls back to REST
 */
export async function resilientGetDoc<T = any>(collectionName: string, docId: string, authToken?: string): Promise<T | null> {
    if (adminSdkAvailable !== false) {
        try {
            assertFirestoreBudget({ reads: 1 }, `admin:get:${collectionName}`);
            const doc = await db.collection(collectionName).doc(docId).get();
            recordFirestoreUsage({ reads: 1, source: `admin:get:${collectionName}` });
            adminSdkAvailable = true;
            if (doc.exists) return { id: doc.id, ...doc.data() } as T;
            return null;
        } catch (err: any) {
            if (err?.name === 'FirestoreQuotaBudgetError') throw err;
            checkAdminSdkFailure(err);
            console.warn(`[firestore-rest] Admin SDK failed on ${collectionName}/${docId}, falling back to REST:`, err.message);
        }
    }
    return await getRestDoc<T>(collectionName, docId, authToken);
}

/**
 * Resilient helper to fetch a collection: tries Admin SDK first, falls back to REST
 */
export async function resilientGetCollection<T = any>(collectionName: string, limit = 500): Promise<T[]> {
    if (adminSdkAvailable !== false) {
        try {
            assertFirestoreBudget({ reads: Math.min(limit, 50) }, `admin:list:${collectionName}`);
            const snap = await db.collection(collectionName).limit(limit).get();
            recordFirestoreUsage({ reads: Math.max(1, snap.size), source: `admin:list:${collectionName}` });
            adminSdkAvailable = true;
            return snap.docs.map(doc => ({
                id: doc.id,
                ...doc.data()
            })) as T[];
        } catch (err: any) {
            if (err?.name === 'FirestoreQuotaBudgetError') throw err;
            checkAdminSdkFailure(err);
            console.warn(`[firestore-rest] Admin SDK failed on ${collectionName}, falling back to REST:`, err.message);
        }
    }
    return await getRestCollectionDocs<T>(collectionName, limit);
}

/**
 * Resilient helper to update a document: tries Admin SDK first, falls back to REST
 */
export async function resilientUpdateDoc(collectionName: string, docId: string, data: Record<string, any>): Promise<void> {
    if (adminSdkAvailable !== false) {
        try {
            assertFirestoreBudget({ writes: 1 }, `admin:update:${collectionName}`);
            await db.collection(collectionName).doc(docId).update(data);
            recordFirestoreUsage({ writes: 1, source: `admin:update:${collectionName}` });
            adminSdkAvailable = true;
            return;
        } catch (err: any) {
            if (err?.name === 'FirestoreQuotaBudgetError') throw err;
            checkAdminSdkFailure(err);
            console.warn(`[firestore-rest] Admin SDK update failed on ${docId}, falling back to REST:`, err.message);
        }
    }
    await updateRestDoc(collectionName, docId, data);
}

/**
 * Resilient helper to set a document: tries Admin SDK first, falls back to REST
 */
export async function resilientSetDoc(collectionName: string, docId: string, data: Record<string, any>): Promise<void> {
    if (adminSdkAvailable !== false) {
        try {
            assertFirestoreBudget({ writes: 1 }, `admin:set:${collectionName}`);
            await db.collection(collectionName).doc(docId).set(data);
            recordFirestoreUsage({ writes: 1, source: `admin:set:${collectionName}` });
            adminSdkAvailable = true;
            return;
        } catch (err: any) {
            if (err?.name === 'FirestoreQuotaBudgetError') throw err;
            checkAdminSdkFailure(err);
            console.warn(`[firestore-rest] Admin SDK set failed on ${docId}, falling back to REST:`, err.message);
        }
    }
    await setRestDoc(collectionName, docId, data);
}

/**
 * Resilient helper to delete a document: tries Admin SDK first, falls back to REST
 */
export async function resilientDeleteDoc(collectionName: string, docId: string): Promise<void> {
    if (adminSdkAvailable !== false) {
        try {
            assertFirestoreBudget({ deletes: 1 }, `admin:delete:${collectionName}`);
            await db.collection(collectionName).doc(docId).delete();
            recordFirestoreUsage({ deletes: 1, source: `admin:delete:${collectionName}` });
            adminSdkAvailable = true;
            return;
        } catch (err: any) {
            if (err?.name === 'FirestoreQuotaBudgetError') throw err;
            checkAdminSdkFailure(err);
            console.warn(`[firestore-rest] Admin SDK delete failed on ${docId}, falling back to REST:`, err.message);
        }
    }
    await deleteRestDoc(collectionName, docId);
}
