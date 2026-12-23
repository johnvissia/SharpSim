// src/app/api/fetch-game-props/route.ts
import { NextRequest, NextResponse } from 'next/server';
import { batchSetRestDocs } from '@/lib/firestore-rest';
import { canSpendFirestore } from '@/lib/firestore-quota';
import { verifyApiAuth } from '@/lib/api-auth';
import {
  getCachedUpcomingPlayerProps,
  invalidatePlayerPropsCache,
} from '@/lib/player-props-cache';
import { readGamePropsSnapshot } from '@/lib/snapshots';

export const dynamic = 'force-dynamic';

const PROPS_SPORT_CONFIG: Record<string, { sportKey: string; markets: string[] }> = {
  NBA: {
    sportKey: 'basketball_nba',
    markets: [
      'player_points',
      'player_points_alternate',
      'player_rebounds',
      'player_rebounds_alternate',
      'player_assists',
      'player_assists_alternate',
      'player_threes',
      'player_threes_alternate',
    ],
  },
  NFL: {
    sportKey: 'americanfootball_nfl',
    markets: [
      'player_pass_yds',
      'player_pass_yds_alternate',
      'player_rush_yds',
      'player_rush_yds_alternate',
      'player_reception_yds',
      'player_reception_yds_alternate',
      'player_pass_tds',
      'player_receptions',
      'player_anytime_td',
      'player_tds_over',
    ],
  },
  EPL: {
    sportKey: 'soccer_epl',
    markets: [
      'player_goal_scorer_anytime',
      'player_shots_on_target',
      'player_shots',
      'player_assists',
    ],
  },
};

const ONE_SIDED_MARKETS = new Set([
  'player_anytime_td',
  'player_tds_over',
  'player_goal_scorer_anytime',
]);

const ALT_MARKET_BASE: Record<string, string> = {
  // NBA
  player_points_alternate: 'points',
  player_rebounds_alternate: 'rebounds',
  player_assists_alternate: 'assists',
  player_threes_alternate: 'threes',
  // NFL
  player_pass_yds_alternate: 'pass_yds',
  player_rush_yds_alternate: 'rush_yds',
  player_reception_yds_alternate: 'reception_yds',
  player_tds_over: 'anytime_td',
};

function getBaseMarketKey(rawMarketKey: string): string {
  if (ALT_MARKET_BASE[rawMarketKey]) return ALT_MARKET_BASE[rawMarketKey];
  return rawMarketKey.replace(/^player_/, '');
}

function isAlternateMarket(rawMarketKey: string): boolean {
  return rawMarketKey in ALT_MARKET_BASE;
}

function normalizeTeam(name: string): string {
  return (name || '').toLowerCase().replace(/[^a-z0-9]/g, '');
}

export async function GET(request: NextRequest) {
  try {
    const searchParams = request.nextUrl.searchParams;
    let eventId = searchParams.get('eventId') || '';
    const sport = (searchParams.get('sport') || 'NBA').toUpperCase();
    const homeTeam = (searchParams.get('homeTeam') || '').toLowerCase();
    const awayTeam = (searchParams.get('awayTeam') || '').toLowerCase();
    const forceRefresh = searchParams.get('force') === 'true';

    const sportCfg = PROPS_SPORT_CONFIG[sport];
    if (!sportCfg) {
      return NextResponse.json({
        success: true,
        tbd: true,
        props: [],
        message: `${sport} player props are paused. Active props sports: NBA, NFL, EPL.`
      });
    }

    // 1. Check Admin / CRON authorization before ever allowing a forced live Odds API call
    let isAuthorizedForLive = false;
    if (forceRefresh) {
      const authCheck = await verifyApiAuth(request);
      if (!authCheck.authorized) {
        return NextResponse.json(
          {
            success: false,
            error: 'Live force refresh is restricted to admins and scheduled syncs.',
            source: 'restricted',
            props: [],
          },
          { status: 403 }
        );
      }
      isAuthorizedForLive = true;
    }

    // 2. FAST SHARED CACHE CHECK:
    //    (a) Match gameId from eventId or global `snapshots/player_props`
    //    (b) Prefer per-game snapshot `snapshots/props_<gameId>` (full main + curated alt ladders, 1 read!)
    //    (c) Fall back to matching props inside `snapshots/player_props`
    const nowMs = Date.now();
    const hasStarted = (commenceTime?: string | null): boolean => {
      if (!commenceTime) return false;
      const ms = new Date(commenceTime).getTime();
      return !Number.isFinite(ms) || ms <= nowMs;
    };
    const isUpcomingProp = (p: any): boolean => !hasStarted(p?.commenceTime);
    const buildStartedResponse = () =>
      NextResponse.json(
        {
          success: true,
          started: true,
          props: [],
          count: 0,
          source: 'game_started',
          message: 'This game has already started. Player props are closed.',
        },
        {
          headers: {
            'Cache-Control': 'no-store',
          },
        }
      );

    if (!forceRefresh) {
      try {
        const cachedPayload = await getCachedUpcomingPlayerProps();
        const cachedProps = cachedPayload.props;
        const hNorm = normalizeTeam(homeTeam);
        const aNorm = normalizeTeam(awayTeam);
        const allMatched = cachedProps.filter(p => {
          if (p.sport && p.sport.toUpperCase() !== sport) return false;
          if (eventId && p.gameId === eventId) return true;
          if (p.matchup && hNorm && aNorm) {
            const mNorm = normalizeTeam(p.matchup);
            if (mNorm.includes(hNorm) && mNorm.includes(aNorm)) return true;
            const homePart = homeTeam.split(' ').pop() || '';
            const awayPart = awayTeam.split(' ').pop() || '';
            const mLower = p.matchup.toLowerCase();
            return Boolean(homePart && awayPart && mLower.includes(homePart) && mLower.includes(awayPart));
          }
          return false;
        });

        const matched = allMatched.filter(isUpcomingProp);
        if (allMatched.length > 0 && matched.length === 0) {
          return buildStartedResponse();
        }

        const resolvedGameId = matched[0]?.gameId || allMatched[0]?.gameId || eventId;
        if (resolvedGameId) {
          try {
            const perGameSnap = await readGamePropsSnapshot<any[]>(resolvedGameId);
            if (perGameSnap && Array.isArray(perGameSnap.data) && perGameSnap.data.length > 0) {
              const upcomingSnapProps = perGameSnap.data.filter(isUpcomingProp);
              if (upcomingSnapProps.length === 0) {
                return buildStartedResponse();
              }
              console.log(`Serving ${upcomingSnapProps.length} ${sport} player props (with alt ladders) from snapshots/props_${resolvedGameId}`);
              return NextResponse.json(
                {
                  success: true,
                  props: upcomingSnapProps,
                  count: upcomingSnapProps.length,
                  source: 'game_snapshot',
                },
                {
                  headers: {
                    'Cache-Control': 'public, s-maxage=60, stale-while-revalidate=60',
                  },
                }
              );
            }
          } catch (gsErr: any) {
            console.warn('Per-game props snapshot read skipped:', gsErr?.message);
          }
        }

        if (matched.length > 0) {
          console.log(`Serving ${matched.length} ${sport} player props from shared snapshot cache (0 API quota used)`);
          return NextResponse.json(
            {
              success: true,
              props: matched,
              count: matched.length,
              source: 'cache',
            },
            {
              headers: {
                'Cache-Control': 'public, s-maxage=60, stale-while-revalidate=60',
              },
            }
          );
        }
      } catch (cacheErr: any) {
        console.warn('Shared player_props cache check skipped:', cacheErr.message);
      }

      // 3. Cache miss: only admins / scheduled cron may fall through to The Odds API
      const authCheck = await verifyApiAuth(request);
      if (!authCheck.authorized) {
        return NextResponse.json(
          {
            success: true,
            props: [],
            count: 0,
            source: 'cache_miss',
            message: 'Props for this matchup are not cached yet. Scheduled syncs load props automatically.',
          },
          {
            headers: {
              'Cache-Control': 'public, s-maxage=300, stale-while-revalidate=600',
            },
          }
        );
      }
      isAuthorizedForLive = true;
    }

    if (!isAuthorizedForLive) {
      return NextResponse.json({ success: false, props: [], error: 'Unauthorized' }, { status: 401 });
    }
    
    const API_KEY = process.env.ODDS_API_KEY || process.env.NEXT_PUBLIC_ODDS_API_KEY;
    if (!API_KEY) {
      return NextResponse.json({ error: 'Missing Odds API Key' }, { status: 500 });
    }

    const sportKey = sportCfg.sportKey;

    // If eventId is missing, empty, or numeric (e.g. ESPN ID 401909977), resolve to Odds API event ID
    if (!eventId || /^\d+$/.test(eventId)) {
      if (homeTeam || awayTeam) {
        try {
          const eventsRes = await fetch(`https://api.the-odds-api.com/v4/sports/${sportKey}/events?apiKey=${API_KEY}`, { cache: 'no-store' });
          if (eventsRes.ok) {
            const events = await eventsRes.json();
            const matched = events.find((e: any) => {
              const eHome = (e.home_team || '').toLowerCase();
              const eAway = (e.away_team || '').toLowerCase();
              const homeMatch = homeTeam && (eHome.includes(homeTeam) || homeTeam.includes(eHome) || eHome.split(' ').pop() === homeTeam.split(' ').pop());
              const awayMatch = awayTeam && (eAway.includes(awayTeam) || awayTeam.includes(eAway) || eAway.split(' ').pop() === awayTeam.split(' ').pop());
              return homeMatch && awayMatch;
            });
            if (matched) {
              eventId = matched.id;
              console.log(`Matched ESPN/Name query to Odds API event: ${eventId} (${matched.away_team} @ ${matched.home_team})`);
            }
          }
        } catch (matchErr: any) {
          console.warn('Failed to resolve event by team name:', matchErr.message);
        }
      }
    }

    if (!eventId || /^\d+$/.test(eventId)) {
      return NextResponse.json({ 
        success: true, 
        props: [], 
        message: 'Player props are not currently listed or have not been released for this matchup.' 
      });
    }

    console.log(`🎯 Fetching ${sport} player props from Odds API for event: ${eventId} (${sportKey})`);

    const markets = sportCfg.markets.join(',');

    const url = `https://api.the-odds-api.com/v4/sports/${sportKey}/events/${eventId}/odds?apiKey=${API_KEY}&regions=us&markets=${markets}&oddsFormat=american`;

    console.log('📡 Calling Odds API for props...');

    const response = await fetch(url, {
      cache: 'no-store'
    });

    if (response.status === 404) {
      return NextResponse.json({
        success: true,
        props: [],
        message: 'No player props available for this event.'
      });
    }

    if (!response.ok) {
      const errText = await response.text().catch(() => '');
      throw new Error(`Odds API error: ${response.status} ${errText}`);
    }

    const data = await response.json();

    if (data?.commence_time && hasStarted(data.commence_time)) {
      return buildStartedResponse();
    }
    
    // Check remaining requests in response headers
    const remaining = response.headers.get('x-requests-remaining');
    const used = response.headers.get('x-requests-used');
    console.log(`📊 API Usage: ${used} used, ${remaining} remaining`);

    if (!data.bookmakers || data.bookmakers.length === 0) {
      return NextResponse.json({
        success: false,
        message: 'No bookmakers found for this game',
        props: [],
        apiUsage: { used, remaining }
      });
    }

    // Parse player props from bookmakers:
    // - Prefer DraftKings first for deeper NFL alternate yardage/TD ladders, then FanDuel, then Pinnacle.
    // - Take ONLY the first preferred bookmaker's MAIN line per (player, baseMarket) so
    //   slightly different main lines across books (e.g. 302.5, 305.5, 306.5) NEVER turn into fake alts.
    // - Pull real alternate markets (*_alternate, player_tds_over) cleanly as isAlt: true.
    const bkPriority = sport === 'EPL' ? ['fanduel', 'draftkings', 'pinnacle'] : ['draftkings', 'fanduel', 'pinnacle'];
    const sortedBooks = [...data.bookmakers].sort((a: any, b: any) => {
      const ia = bkPriority.indexOf(a.key);
      const ib = bkPriority.indexOf(b.key);
      return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
    });

    const mainPropsByPlayer = new Map<string, any>(); // `${playerNorm}_${baseMarket}` -> single main prop
    const altPropsMap = new Map<string, any>(); // `${playerNorm}_${baseMarket}_${line}` -> alt milestone prop

    for (const bookmaker of sortedBooks) {
      if (!bookmaker.markets) continue;

      for (const market of bookmaker.markets) {
        const marketType = market.key;
        const baseMarket = getBaseMarketKey(marketType);
        const isAlt = isAlternateMarket(marketType);
        const isOneSided = ONE_SIDED_MARKETS.has(marketType);
        const isEplMilestoneMarket =
          sport === 'EPL' &&
          (marketType === 'player_shots_on_target' ||
            marketType === 'player_shots' ||
            marketType === 'player_assists');

        if (isAlt) {
          for (const outcome of market.outcomes || []) {
            const playerName = outcome.description;
            const price = outcome.price;
            const line = outcome.point;
            if (!playerName || line === undefined || outcome.name !== 'Over') continue;

            const pNorm = normalizeTeam(playerName);
            const altKey = `${pNorm}_${baseMarket}_${line}`;
            if (altPropsMap.has(altKey)) continue; // keep first preferred bookmaker

            altPropsMap.set(altKey, {
              id: `${eventId}_${playerName.replace(/\s+/g, '_')}_${marketType}_${String(line).replace('.', 'p')}`,
              playerId: playerName.replace(/\s+/g, '_'),
              playerName,
              market: baseMarket,
              marketKey: marketType,
              line,
              overOdds: price,
              underOdds: null,
              isAlt: true,
            });
          }
          continue;
        }

        // Standard main line (or EPL milestone Over/Yes line)
        const bookMainBuffer = new Map<string, any>();
        for (const outcome of market.outcomes || []) {
          const playerName = outcome.description;
          const price = outcome.price;
          const line = marketType === 'player_anytime_td' || marketType === 'player_goal_scorer_anytime' ? 0.5 : outcome.point;
          if (!playerName || line === undefined) continue;

          const pNorm = normalizeTeam(playerName);
          const bufKey = `${pNorm}_${baseMarket}_${line}`;
          if (!bookMainBuffer.has(bufKey)) {
            bookMainBuffer.set(bufKey, {
              id: `${eventId}_${playerName.replace(/\s+/g, '_')}_${marketType}_${String(line).replace('.', 'p')}`,
              playerId: playerName.replace(/\s+/g, '_'),
              playerName,
              market: baseMarket,
              marketKey: marketType,
              line,
              overOdds: null,
              underOdds: null,
              isAlt: false,
            });
          }

          const prop = bookMainBuffer.get(bufKey)!;
          if (outcome.name === 'Over' && prop.overOdds === null) {
            prop.overOdds = price;
          } else if (outcome.name === 'Under' && prop.underOdds === null) {
            prop.underOdds = price;
          } else if (outcome.name === 'Yes' && isOneSided && prop.overOdds === null) {
            prop.overOdds = price;
          }
        }

        for (const prop of bookMainBuffer.values()) {
          const valid =
            isOneSided || isEplMilestoneMarket
              ? prop.overOdds !== null
              : prop.overOdds !== null && prop.underOdds !== null;
          if (!valid) continue;

          const pNorm = normalizeTeam(prop.playerName);
          const mainKey = `${pNorm}_${baseMarket}`;

          if (isEplMilestoneMarket && prop.underOdds === null) {
            // Treat EPL Over-only shots/assists milestones as alt tiles on the same row
            const altKey = `${pNorm}_${baseMarket}_${prop.line}`;
            if (!altPropsMap.has(altKey)) {
              altPropsMap.set(altKey, { ...prop, isAlt: true });
            }
          } else if (!mainPropsByPlayer.has(mainKey)) {
            mainPropsByPlayer.set(mainKey, prop);
          }
        }
      }
    }

    const props = [
      ...Array.from(mainPropsByPlayer.values()),
      ...Array.from(altPropsMap.values()),
    ];

    console.log(`✅ Parsed ${props.length} ${sport} player props (${mainPropsByPlayer.size} main, ${altPropsMap.size} alt)`);

    // Cache newly fetched props into Firestore player_props for instant 0-cost retrieval (if within daily write budget)
    if (props.length > 0 && canSpendFirestore({ writes: props.length })) {
      const matchupStr = data.away_team && data.home_team
        ? `${data.away_team} @ ${data.home_team}`
        : (awayTeam && homeTeam) ? `${awayTeam} @ ${homeTeam}` : '';
      const docsToSave = props.map(p => ({
        id: p.id,
        data: {
          ...p,
          gameId: eventId,
          sport: sport,
          matchup: matchupStr,
          commenceTime: data.commence_time || new Date().toISOString(),
          updatedAt: new Date().toISOString()
        }
      }));
      batchSetRestDocs('player_props', docsToSave)
        .then(() => invalidatePlayerPropsCache())
        .catch(e => console.warn('Cache write to player_props failed:', e.message));
    } else if (props.length > 0) {
      console.warn(`[fetch-game-props] Skipped Firestore cache write of ${props.length} props to protect daily write quota.`);
    }

    return NextResponse.json({
      success: true,
      props,
      count: props.length,
      apiUsage: {
        used: used,
        remaining: remaining
      }
    });

  } catch (error: any) {
    console.error("❌ Error fetching props:", error);
    return NextResponse.json({ 
      error: error.message 
    }, { status: 500 });
  }
}