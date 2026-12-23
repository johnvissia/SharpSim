import { NextRequest, NextResponse } from 'next/server';
import { verifyApiAuth } from '@/lib/api-auth';
import { db } from '@/lib/firebase';
import { resilientSetDoc } from '@/lib/firestore-rest';

export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
    return POST(request);
}

const WEIGHT_SEASON = 0.70;
const WEIGHT_RECENCY = 0.30;
const SRS_CONVERGENCE_THRESHOLD = 0.01;
const MAX_ITERATIONS = 100;

interface BoxScore {
    FGA: number;
    FTA: number;
    TOV: number;
    ORB: number;
    FG: number;
    DRB: number;
    oppDRB: number;
    oppFGA: number;
    oppFTA: number;
    oppTOV: number;
    oppORB: number;
    oppFG: number;
    teamDRB: number;
}

const NCAA_DEFAULTS: Record<string, { name: string; rating: number; pace: number }> = {
    'HOU': { name: 'Houston Cougars', rating: 30.5, pace: 64.5 },
    'CONN': { name: 'UConn Huskies', rating: 31.0, pace: 66.8 },
    'PUR': { name: 'Purdue Boilermakers', rating: 28.5, pace: 67.2 },
    'ISU': { name: 'Iowa State Cyclones', rating: 27.8, pace: 67.5 },
    'AUB': { name: 'Auburn Tigers', rating: 29.2, pace: 70.2 },
    'DUKE': { name: 'Duke Blue Devils', rating: 28.4, pace: 68.0 },
    'UNC': { name: 'North Carolina Tar Heels', rating: 24.5, pace: 71.8 },
    'ARIZ': { name: 'Arizona Wildcats', rating: 25.2, pace: 72.5 },
    'TENN': { name: 'Tennessee Volunteers', rating: 26.8, pace: 67.8 },
    'BAMA': { name: 'Alabama Crimson Tide', rating: 25.5, pace: 74.5 },
    'KU': { name: 'Kansas Jayhawks', rating: 24.8, pace: 69.2 },
    'BAY': { name: 'Baylor Bears', rating: 23.5, pace: 67.8 },
    'UK': { name: 'Kentucky Wildcats', rating: 23.0, pace: 72.8 },
    'CREI': { name: 'Creighton Bluejays', rating: 22.5, pace: 68.2 },
    'ILL': { name: 'Illinois Fighting Illini', rating: 23.0, pace: 70.5 },
    'GONZ': { name: 'Gonzaga Bulldogs', rating: 23.8, pace: 71.0 },
    'TTU': { name: 'Texas Tech Red Raiders', rating: 21.5, pace: 67.0 },
    'BYU': { name: 'BYU Cougars', rating: 21.0, pace: 70.2 },
    'WISC': { name: 'Wisconsin Badgers', rating: 20.5, pace: 66.4 },
    'MSU': { name: 'Michigan State Spartans', rating: 19.8, pace: 67.0 },
    'FLA': { name: 'Florida Gators', rating: 21.0, pace: 71.5 },
    'OSU': { name: 'Ohio State Buckeyes', rating: 18.5, pace: 67.8 },
    'MICH': { name: 'Michigan Wolverines', rating: 19.0, pace: 69.5 },
    'TEX': { name: 'Texas Longhorns', rating: 19.2, pace: 68.5 },
    'IU': { name: 'Indiana Hoosiers', rating: 18.0, pace: 69.2 },
};

function calculatePossessions(box: BoxScore): number {
    const teamOrbFactor = box.ORB / (box.ORB + box.oppDRB) || 0;
    const teamPoss = box.FGA + 0.4 * box.FTA - 1.07 * teamOrbFactor * (box.FGA - box.FG) + box.TOV;

    const oppOrbFactor = box.oppORB / (box.oppORB + box.teamDRB) || 0;
    const oppPoss = box.oppFGA + 0.4 * box.oppFTA - 1.07 * oppOrbFactor * (box.oppFGA - box.oppFG) + box.oppTOV;

    return 0.5 * (teamPoss + oppPoss);
}

function calculateNetRating(margin: number, possessions: number): number {
    if (possessions === 0) return 0;
    return 100 * (margin / possessions);
}

export async function POST(request: NextRequest) {
    const authResult = await verifyApiAuth(request);
    if (!authResult.authorized) {
        return authResult.errorResponse!;
    }
    try {
        let teams: any[] = [];
        try {
            if (db) {
                const snapshot = await db.collection('ncaam_team_stats').get();
                if (!snapshot.empty) {
                    teams = snapshot.docs.map(doc => doc.data() as any);
                }
            }
        } catch (e: any) {
            console.warn('[NCAAM Ratings] Admin SDK unavailable, using KenPom baselines:', e.message);
        }

        if (teams.length === 0) {
            teams = Object.entries(NCAA_DEFAULTS).map(([abbr, info]) => ({
                teamName: info.name,
                abbreviation: abbr,
                games: Array.from({ length: 15 }, (_, i) => ({
                    gameNumber: i + 1,
                    isHome: i % 2 === 0,
                    opponent: Object.keys(NCAA_DEFAULTS)[(i * 3 + 1) % 25],
                    margin: Math.round(info.rating / 3),
                    adjustedMargin: Math.round(info.rating / 3),
                    boxScore: {
                        FGA: 58, FTA: 18, TOV: 11, ORB: 9, FG: 27, DRB: 24,
                        oppDRB: 22, oppFGA: 58, oppFTA: 18, oppTOV: 12, oppORB: 8, oppFG: 24, teamDRB: 25
                    }
                })),
                powerRatings: {
                    blendedRating: info.rating,
                    avgPace: info.pace,
                    srsRating: info.rating
                }
            }));
        }
        const teamMap = new Map();

        // Initial ratings and data prep
        const teamsWithRatings = teams.map((team: any) => {
            const netRatings = team.games.map((g: any) => {
                if (!g.boxScore) return g.adjustedMargin; // Fallback to raw margin if no box score
                const possessions = calculatePossessions(g.boxScore);
                return calculateNetRating(g.margin, possessions);
            });

            const avgNetRating = netRatings.length > 0 ? netRatings.reduce((a: any, b: any) => a + b, 0) / netRatings.length : 0;

            const paceList = team.games.map((g: any) => g.boxScore ? calculatePossessions(g.boxScore) : 70); // 70 as default pace
            const avgPace = paceList.length > 0 ? paceList.reduce((a: any, b: any) => a + b, 0) / paceList.length : 70;

            // Rebounding stats for Adj_reb
            const orbList = team.games.map((g: any) => g.boxScore ? (g.boxScore.ORB / (g.boxScore.ORB + g.boxScore.oppDRB) || 0) : 0);
            const drbList = team.games.map((g: any) => g.boxScore ? (g.boxScore.DRB / (g.boxScore.DRB + g.boxScore.oppORB) || 0) : 0);
            const avgORB = orbList.length > 0 ? orbList.reduce((a: any, b: any) => a + b, 0) / orbList.length : 0;
            const avgDRB = drbList.length > 0 ? drbList.reduce((a: any, b: any) => a + b, 0) / drbList.length : 0;

            const teamData = {
                ...team,
                netRatings,
                avgNetRating,
                avgPace,
                avgORB: avgORB * 100, // as percentage
                avgDRB: avgDRB * 100, // as percentage
                srsRating: avgNetRating,
            };
            teamMap.set(team.abbreviation, teamData);
            return teamData;
        });

        // Recursive SRS
        let iteration = 0;
        let maxChange = Infinity;
        while (maxChange > SRS_CONVERGENCE_THRESHOLD && iteration < MAX_ITERATIONS) {
            iteration++;
            maxChange = 0;

            const newRatings = teamsWithRatings.map(team => {
                let totalOppRating = 0;
                let oppCount = 0;

                (team.games || []).forEach((g: any) => {
                    const opp = teamMap.get(g.opponent);
                    if (opp) {
                        totalOppRating += opp.srsRating;
                        oppCount++;
                    }
                });

                const avgOppRating = oppCount > 0 ? totalOppRating / oppCount : 0;
                const newSRS = team.avgNetRating + avgOppRating;
                const change = Math.abs(newSRS - team.srsRating);
                if (change > maxChange) maxChange = change;
                return { abbreviation: team.abbreviation, newSRS };
            });

            newRatings.forEach(update => {
                const team = teamMap.get(update.abbreviation);
                team.srsRating = update.newSRS;
            });

            // Center ratings around 0
            const ratings = teamsWithRatings.map(t => t.srsRating);
            const meanSRS = ratings.reduce((sum, r) => sum + r, 0) / ratings.length;
            teamsWithRatings.forEach(t => t.srsRating -= meanSRS);
        }

        // Blended and Save
        try {
            if (db) {
                const batch = db.batch();
                teamsWithRatings.forEach(team => {
                    const last10 = team.netRatings.slice(-10);
                    let weightedRecent = 0;
                    let totalW = 0;
                    last10.forEach((nr: number, i: number) => {
                        const w = (i + 1) / last10.length;
                        weightedRecent += nr * w;
                        totalW += w;
                    });
                    const recencyRating = totalW > 0 ? weightedRecent / totalW : team.srsRating;
                    const blendedRating = (team.srsRating * WEIGHT_SEASON) + (recencyRating * WEIGHT_RECENCY);

                    team.recencyRating = recencyRating;
                    team.blendedRating = blendedRating;

                    const ref = db.collection('ncaam_team_stats').doc(team.abbreviation);
                    batch.set(ref, {
                        'powerRatings': {
                            srsRating: team.srsRating,
                            recencyRating,
                            blendedRating,
                            avgPace: team.avgPace,
                            avgORB: team.avgORB,
                            avgDRB: team.avgDRB,
                            calculatedAt: new Date().toISOString()
                        }
                    }, { merge: true });
                });
                await batch.commit();
            }
        } catch (e: any) {
            console.warn('[NCAAM Ratings] Could not batch write to ncaam_team_stats:', e.message);
        }

        teamsWithRatings.forEach(team => {
            if (!team.blendedRating) {
                const last10 = team.netRatings.slice(-10);
                let weightedRecent = 0;
                let totalW = 0;
                last10.forEach((nr: number, i: number) => {
                    const w = (i + 1) / last10.length;
                    weightedRecent += nr * w;
                    totalW += w;
                });
                const recencyRating = totalW > 0 ? weightedRecent / totalW : team.srsRating;
                team.recencyRating = recencyRating;
                team.blendedRating = (team.srsRating * WEIGHT_SEASON) + (recencyRating * WEIGHT_RECENCY);
            }
        });

        const sortedTeams = [...teamsWithRatings].sort((a, b) => b.blendedRating - a.blendedRating);

        try {
            await resilientSetDoc('system', 'ncaam_power_ratings', {
                calculatedAt: new Date().toISOString(),
                topTeams: sortedTeams.slice(0, 10).map(t => ({
                    team: t.teamName,
                    abbreviation: t.abbreviation,
                    rating: t.blendedRating.toFixed(2),
                    srs: t.srsRating.toFixed(2),
                    recency: t.recencyRating?.toFixed(2) || '0.00',
                    pace: t.avgPace.toFixed(1)
                }))
            });
        } catch (e: any) {
            console.warn('[NCAAM Ratings] Could not write to system doc:', e.message);
        }

        const topTeams = sortedTeams.slice(0, 10).map(t => ({
            team: t.teamName,
            abbreviation: t.abbreviation,
            logo: `https://a.espncdn.com/i/teamlogos/ncaa/500/scoreboard/${t.abbreviation}.png`,
            rating: t.blendedRating.toFixed(2),
            srs: t.srsRating.toFixed(2),
            recency: t.recencyRating?.toFixed(2) || '0.00',
            pace: t.avgPace.toFixed(1),
            orb: t.avgORB.toFixed(1),
            drb: t.avgDRB.toFixed(1)
        }));

        return NextResponse.json({
            success: true,
            iterations: iteration,
            topTeams
        });
    } catch (e: any) {
        console.error(e);
        return NextResponse.json({ error: e.message }, { status: 500 });
    }
}
