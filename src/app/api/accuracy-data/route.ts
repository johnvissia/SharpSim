import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/firebase';
import { assertFirestoreBudget, canSpendFirestore, recordFirestoreUsage } from '@/lib/firestore-quota';
import { readSnapshot } from '@/lib/snapshots';
import { checkRequestIsPro } from '@/lib/server-pro';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const CACHE_TTL_MS = 15 * 60 * 1000; // 15 minutes
const cachedByLimit = new Map<number, { expiresAt: number; predictions: any[]; cachedAt: string }>();

function parseFirestoreValue(val: any): any {
    if (!val) return null;
    if ('stringValue' in val) return val.stringValue;
    if ('integerValue' in val) return parseInt(val.integerValue, 10);
    if ('doubleValue' in val) return parseFloat(val.doubleValue);
    if ('booleanValue' in val) return val.booleanValue;
    if ('nullValue' in val) return null;
    if ('mapValue' in val) {
        const res: any = {};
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

async function fetchFromRestApi(limit: number): Promise<any[]> {
    assertFirestoreBudget({ reads: limit }, 'accuracy-data:rest');
    const projectId = process.env.FIREBASE_PROJECT_ID || 'studio-5044041186-4b498';
    const apiKey = process.env.NEXT_PUBLIC_FIREBASE_API_KEY || 'AIzaSyCsZFIQYt7yAUpRKM1-KZB0dg36_0WBSQE';
    const url = `https://firestore.googleapis.com/v1/projects/${projectId}/databases/(default)/documents/model_predictions?key=${apiKey}&pageSize=${limit}`;
    const res = await fetch(url);
    if (!res.ok) throw new Error(`REST API fetch failed: ${res.statusText}`);
    const data = await res.json();
    const docs = data.documents || [];
    recordFirestoreUsage({ reads: Math.max(1, docs.length), source: 'accuracy-data:rest' });
    return docs.map((d: any) => {
        const id = d.name.split('/').pop();
        const obj: any = { id };
        for (const [k, v] of Object.entries(d.fields || {})) {
            obj[k] = parseFirestoreValue(v);
        }
        return obj;
    });
}

export async function GET(request: NextRequest) {
    try {
        const { searchParams } = new URL(request.url);
        const sportParam = searchParams.get('sport');
        const limitParam = Math.min(Math.max(parseInt(searchParams.get('limit') || '500', 10) || 500, 1), 1000);
        const now = Date.now();

        let allPredictions: any[] = [];
        const existingCache = cachedByLimit.get(limitParam);

        if (existingCache && existingCache.expiresAt > now) {
            allPredictions = existingCache.predictions;
        } else if (!canSpendFirestore({ reads: 1 }) && existingCache) {
            allPredictions = existingCache.predictions;
        } else {
            // 1. FAST PATH: Read single-document `snapshots/model_predictions` (1 Firestore read vs 500!)
            try {
                const snap = await readSnapshot<any[]>('model_predictions');
                if (snap && Array.isArray(snap.data)) {
                    allPredictions = snap.data.slice(0, limitParam);
                }
            } catch {
                // Fall through to legacy query if snapshot unavailable
            }

            if (allPredictions.length === 0) {
                try {
                    assertFirestoreBudget({ reads: limitParam }, 'accuracy-data');
                    const snapshot = await db
                        .collection('model_predictions')
                        .orderBy('startTime', 'desc')
                        .limit(limitParam)
                        .get();
                    recordFirestoreUsage({ reads: Math.max(1, snapshot.size), source: 'accuracy-data' });

                    allPredictions = snapshot.docs.map(doc => ({
                        id: doc.id,
                        ...doc.data()
                    }));
                } catch (dbErr) {
                    console.warn('[accuracy-data] Admin SDK query failed, using Firestore REST fallback:', dbErr);
                    allPredictions = await fetchFromRestApi(limitParam);
                    allPredictions.sort((a, b) => new Date(b.startTime || 0).getTime() - new Date(a.startTime || 0).getTime());
                }
            }
            cachedByLimit.set(limitParam, {
                expiresAt: now + CACHE_TTL_MS,
                predictions: allPredictions,
                cachedAt: new Date(now).toISOString(),
            });
        }

        const hasAuth = Boolean(request.headers.get('Authorization'));
        const proStatus = hasAuth ? await checkRequestIsPro(request) : { isPro: false };

        let predictions = allPredictions;
        if (sportParam && sportParam !== 'ALL') {
            predictions = predictions.filter((p: any) => p.sport?.toUpperCase() === sportParam.toUpperCase());
        }

        // Never expose pending/upcoming model picks to non-Pro callers on the public Track Record API
        predictions = predictions.filter((p: any) => {
            if (p.status === 'pending') {
                if (!proStatus.isPro) return false;
                if (p.startTime) {
                    const timeUntilStart = new Date(p.startTime).getTime() - now;
                    if (timeUntilStart > 36 * 3600 * 1000) {
                        return false;
                    }
                }
            }
            return true;
        });

        return NextResponse.json(
            { predictions },
            {
                headers: {
                    'Cache-Control': hasAuth
                        ? 'private, no-store'
                        : 'public, s-maxage=900, stale-while-revalidate=1800',
                },
            }
        );
    } catch (error: any) {
        console.error('[accuracy-data] Error:', error);
        return NextResponse.json({ error: error.message }, { status: 500 });
    }
}
