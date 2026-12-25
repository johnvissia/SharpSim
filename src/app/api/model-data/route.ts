import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/firebase';
import { getRestCollectionDocs } from '@/lib/firestore-rest';
import { canSpendFirestore, recordFirestoreUsage } from '@/lib/firestore-quota';
import { readSnapshot } from '@/lib/snapshots';
import { checkRequestIsPro } from '@/lib/server-pro';
import type { DashboardPayload } from '@/lib/dashboard-cache';
import { DailyGame } from '@/lib/types';

export const dynamic = 'force-dynamic';

const CACHE_TTL_MS = 15 * 60 * 1000; // 15 minutes
let cachedModelData: { expiresAt: number; dailyGames: any[]; predictions: any[]; cachedAt: string; source: string } | null = null;
let inFlight: Promise<{ dailyGames: any[]; predictions: any[]; cachedAt: string; source: string }> | null = null;

async function loadModelData() {
    const now = Date.now();

    // 1. FAST PATH: Read single-document snapshots (2 Firestore reads vs ~1,100–2,451!)
    try {
        const [predsSnap, dashSnap] = await Promise.all([
            readSnapshot<any[]>('model_predictions'),
            readSnapshot<DashboardPayload>('dashboard'),
        ]);

        if (predsSnap && Array.isArray(predsSnap.data)) {
            const dashGames = Array.isArray(dashSnap?.data?.games) ? dashSnap!.data.games : [];
            const dailyGames = dashGames
                .filter(g => g.odds || (g.allOdds && g.allOdds.length > 0))
                .map(g => ({
                    id: g.oddsApiId || g.id,
                    sportKey: g.sport,
                    commenceTime: g.startTime,
                    homeTeam: g.homeTeam.name,
                    awayTeam: g.awayTeam.name,
                    odds: g.odds,
                    bookmakerOdds: [],
                }));

            return {
                dailyGames,
                predictions: predsSnap.data,
                cachedAt: predsSnap.updatedAt || new Date(now).toISOString(),
                source: 'snapshot',
            };
        }
    } catch {
        // Fall through to legacy collection queries if snapshots are not published yet
    }

    // 2. Fallback: Legacy bounded queries
    const minIso = new Date(now - 3 * 24 * 60 * 60 * 1000).toISOString();
    const maxIso = new Date(now + 7 * 24 * 60 * 60 * 1000).toISOString();

    let dailyGames: any[] = [];
    let predictions: any[] = [];

    try {
        if (db) {
            const [dailySnapshot, predictionsSnapshot] = await Promise.all([
                db
                    .collection('daily_games')
                    .where('commenceTime', '>=', minIso)
                    .where('commenceTime', '<=', maxIso)
                    .limit(400)
                    .get(),
                db.collection('model_predictions').limit(1000).get(),
            ]);
            dailyGames = dailySnapshot.docs.map(d => d.data() as DailyGame);
            predictions = predictionsSnapshot.docs.map(d => d.data());
            recordFirestoreUsage({
                reads: Math.max(1, dailySnapshot.size) + Math.max(1, predictionsSnapshot.size),
                source: 'model-data:fallback',
            });
        } else {
            throw new Error('Admin db not initialized');
        }
    } catch {
        console.warn('[model-data] Falling back to Firestore REST API');
        const [dg, pred] = await Promise.all([
            getRestCollectionDocs<DailyGame>('daily_games', 300).catch(() => []),
            getRestCollectionDocs('model_predictions', 600).catch(() => []),
        ]);
        dailyGames = dg;
        predictions = pred;
    }

    return { dailyGames, predictions, cachedAt: new Date(now).toISOString(), source: 'fallback' };
}

export async function GET(request: NextRequest) {
    try {
        const proStatus = await checkRequestIsPro(request);
        if (!proStatus.isPro) {
            return NextResponse.json(
                {
                    dailyGames: [],
                    predictions: [],
                    requiresPro: true,
                    error: 'Pro membership is required to access model data.',
                },
                { status: 403, headers: { 'Cache-Control': 'private, no-store' } }
            );
        }

        const now = Date.now();
        if (cachedModelData && cachedModelData.expiresAt > now) {
            return NextResponse.json(
                {
                    dailyGames: cachedModelData.dailyGames,
                    predictions: cachedModelData.predictions,
                    cachedAt: cachedModelData.cachedAt,
                    source: cachedModelData.source,
                    cached: true,
                },
                { headers: { 'Cache-Control': 'private, no-store' } }
            );
        }

        if (!canSpendFirestore({ reads: 2 }) && cachedModelData) {
            return NextResponse.json(
                {
                    dailyGames: cachedModelData.dailyGames,
                    predictions: cachedModelData.predictions,
                    cachedAt: cachedModelData.cachedAt,
                    source: cachedModelData.source,
                    stale: true,
                },
                { headers: { 'Cache-Control': 'private, no-store' } }
            );
        }

        if (!inFlight) {
            inFlight = loadModelData()
                .then(data => {
                    cachedModelData = { ...data, expiresAt: Date.now() + CACHE_TTL_MS };
                    return data;
                })
                .finally(() => {
                    inFlight = null;
                });
        }

        const data = await inFlight;
        return NextResponse.json(
            {
                dailyGames: data.dailyGames,
                predictions: data.predictions,
                cachedAt: data.cachedAt,
                source: data.source,
                cached: false,
            },
            { headers: { 'Cache-Control': 'private, no-store' } }
        );
    } catch (error: any) {
        console.error('Error fetching model data:', error);
        return NextResponse.json({ dailyGames: [], predictions: [], error: error.message }, { status: 200 });
    }
}
