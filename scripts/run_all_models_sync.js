/**
 * scripts/run_all_models_sync.js
 * ------------------------------
 * Master runner script to:
 * 1. Ingest games from ESPN scoreboard across all 7 sports: NFL, NBA, MLB, NCAAM, EPL, UCL, NHL.
 * 2. Match with consensus market lines from `daily_games`.
 * 3. Run predictions through each sport's mathematical engine.
 * 4. Write full prediction documents to Firestore `model_predictions`.
 * 5. Report a summary of active +EV signals and projections.
 */

const API_KEY = process.env.NEXT_PUBLIC_FIREBASE_API_KEY || 'AIzaSyCsZFIQYt7yAUpRKM1-KZB0dg36_0WBSQE';
const PROJECT_ID = process.env.FIREBASE_PROJECT_ID || 'studio-5044041186-4b498';
const BASE_URL = process.env.BASE_URL || 'http://localhost:9002';

async function getAuthToken() {
  const authRes = await fetch(`https://identitytoolkit.googleapis.com/v1/accounts:signUp?key=${API_KEY}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'User-Agent': 'Mozilla/5.0' },
    body: JSON.stringify({ returnSecureToken: true })
  });
  const data = await authRes.json();
  if (!data.idToken) {
    throw new Error('Failed to get Firebase auth token: ' + JSON.stringify(data));
  }
  return data.idToken;
}

function toFirestoreValue(val) {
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
    const fields = {};
    for (const [k, v] of Object.entries(val)) {
      if (v !== undefined) fields[k] = toFirestoreValue(v);
    }
    return { mapValue: { fields } };
  }
  return { stringValue: String(val) };
}

async function savePredictionToFirestore(token, docId, data) {
  const fields = {};
  for (const [k, v] of Object.entries(data)) {
    fields[k] = toFirestoreValue(v);
  }

  const url = `https://firestore.googleapis.com/v1/projects/${PROJECT_ID}/databases/(default)/documents/model_predictions/${encodeURIComponent(docId)}?key=${API_KEY}`;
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
    const errText = await res.text();
    throw new Error(`Failed to save ${docId}: ${res.status} ${errText}`);
  }
}

async function fetchDailyGames() {
  try {
    const res = await fetch(`${BASE_URL}/api/model-data`);
    const data = await res.json();
    return data.dailyGames || [];
  } catch (e) {
    console.warn('Failed to load dailyGames via model-data:', e.message);
    return [];
  }
}

function normalize(str) {
  return (str || '').toLowerCase().replace(/[^a-z0-9]/g, '');
}

const SPORTS = [
  { sport: 'NFL', path: 'football/nfl', endpoint: '/api/predict-nfl' },
  { sport: 'NBA', path: 'basketball/nba', endpoint: '/api/predict-game' },
  { sport: 'MLB', path: 'baseball/mlb', endpoint: '/api/predict-mlb' },
  { sport: 'NCAAM', path: 'basketball/mens-college-basketball', endpoint: '/api/predict-ncaam' },
  { sport: 'EPL', path: 'soccer/eng.1', endpoint: '/api/predict-soccer?league=EPL' },
  { sport: 'UCL', path: 'soccer/uefa.champions', endpoint: '/api/predict-soccer?league=UCL' },
  { sport: 'NHL', path: 'hockey/nhl', endpoint: '/api/predict-game' },
];

async function run() {
  console.log('=====================================================');
  console.log('🔥 SHARPSIM MASTER MODEL ENGINE & RUNNER');
  console.log('=====================================================\n');

  const token = await getAuthToken();
  console.log('🔑 Authenticated with Firestore REST API successfully.\n');

  console.log('📥 Loading betting lines from daily_games...');
  const dailyGames = await fetchDailyGames();
  console.log(`✅ Loaded ${dailyGames.length} lines from daily_games.\n`);

  const summary = {
    totalEventsIngested: 0,
    predictionsSaved: 0,
    signalsByTier: { 'ELITE VALUE': 0, 'STRONG VALUE': 0, 'PLAYABLE': 0, 'No Play': 0 },
    bySport: {}
  };

  for (const item of SPORTS) {
    console.log(`\n─────────────────────────────────────────────────────`);
    console.log(`🏆 Sport: ${item.sport} (ESPN Scoreboard: ${item.path})`);
    console.log(`─────────────────────────────────────────────────────`);

    summary.bySport[item.sport] = { events: 0, predictions: 0, signals: [] };

    let events = [];
    try {
      const res = await fetch(`https://site.api.espn.com/apis/site/v2/sports/${item.path}/scoreboard`);
      if (res.ok) {
        const data = await res.json();
        events = data.events || [];
      }
    } catch (e) {
      console.error(`Error fetching ESPN scoreboard for ${item.sport}:`, e.message);
    }

    console.log(`Found ${events.length} scheduled/active event(s) for ${item.sport}.`);
    summary.totalEventsIngested += events.length;
    summary.bySport[item.sport].events = events.length;

    for (const event of events) {
      const comp = event.competitions?.[0];
      if (!comp) continue;
      const homeComp = comp.competitors?.find(c => c.homeAway === 'home');
      const awayComp = comp.competitors?.find(c => c.homeAway === 'away');
      if (!homeComp || !awayComp) continue;

      const gameId = event.id;
      const homeTeam = homeComp.team.displayName || homeComp.team.name;
      const awayTeam = awayComp.team.displayName || awayComp.team.name;
      const startTime = event.date;

      const hNorm = normalize(homeTeam);
      const aNorm = normalize(awayTeam);

      // Match with dailyGames for market spread
      let spreadPoints = 0;
      let spreadSource = 'Pick\'em / Model Fair Value';

      const dg = dailyGames.find(d => {
        const dh = normalize(d.homeTeam || '');
        const da = normalize(d.awayTeam || '');
        return (dh.includes(hNorm) || hNorm.includes(dh)) && (da.includes(aNorm) || aNorm.includes(da));
      });

      if (dg?.bookmakerOdds) {
        for (const bkStr of dg.bookmakerOdds) {
          try {
            const bookmaker = typeof bkStr === 'string' ? JSON.parse(bkStr) : bkStr;
            const sm = bookmaker.markets?.find(m => m.key === 'spreads');
            if (sm) {
              const outcome = sm.outcomes?.find(o => normalize(o.name).includes(hNorm) || hNorm.includes(normalize(o.name)));
              if (outcome && outcome.point !== undefined) {
                spreadPoints = outcome.point;
                spreadSource = bookmaker.title || 'The Odds API';
                break;
              }
            }
          } catch (e) { }
        }
      }

      // Query the prediction endpoint
      const paramChar = item.endpoint.includes('?') ? '&' : '?';
      const predictUrl = `${BASE_URL}${item.endpoint}${paramChar}home=${encodeURIComponent(homeTeam)}&away=${encodeURIComponent(awayTeam)}&marketSpread=${spreadPoints}`;

      try {
        const predRes = await fetch(predictUrl);
        if (!predRes.ok) {
          console.warn(`  ⚠️ Prediction failed for ${awayTeam} @ ${homeTeam}: HTTP ${predRes.status}`);
          continue;
        }

        const predJson = await predRes.json();
        const pred = predJson.prediction || (predJson.modelPick ? {
          projectedSpread: -(predJson.predictedMargin ?? 0),
          zScore: predJson.zScore ?? 0,
          betSignal: predJson.betSignal ?? 'No Play',
          recommendedSide: predJson.modelPick,
          confidence: predJson.confidence || 'Medium'
        } : null);

        if (!pred) continue;

        const betSignal = pred.betSignal || 'No Play';
        const projectedSpread = Number(pred.projectedSpread ?? 0);
        const zScore = Number(pred.zScore ?? 0);
        const recommendedSide = pred.recommendedSide || null;

        const docData = {
          gameId,
          sport: item.sport,
          homeTeam,
          awayTeam,
          startTime,
          snapshotTime: new Date().toISOString(),
          marketSpread: spreadPoints,
          spreadSource,
          projectedSpread,
          zScore,
          betSignal,
          recommendedSide,
          status: 'pending',
          isFrozen: false,
          actualScore: null,
          correct: null,
          confidence: pred.confidence || 'Medium',
          winProbHome: pred.homeWinProb ?? predJson.winProbHome ?? null,
          winProbAway: pred.awayWinProb ?? predJson.winProbAway ?? null,
          drawProb: predJson.drawProb ?? null,
          projectedTotal: pred.projectedTotal ?? null,
          marketTotal: pred.marketTotal ?? null,
        };

        await savePredictionToFirestore(token, gameId, docData);
        summary.predictionsSaved++;
        summary.bySport[item.sport].predictions++;
        summary.signalsByTier[betSignal] = (summary.signalsByTier[betSignal] || 0) + 1;

        if (betSignal !== 'No Play') {
          summary.bySport[item.sport].signals.push({
            matchup: `${awayTeam} @ ${homeTeam}`,
            signal: betSignal,
            pick: recommendedSide,
            line: spreadPoints,
            proj: projectedSpread
          });
        }

        console.log(`  ✅ [${item.sport}] ${awayTeam} @ ${homeTeam} | Line: ${spreadPoints} | Proj: ${projectedSpread.toFixed(1)} | Signal: ${betSignal} ${recommendedSide ? `(${recommendedSide})` : ''}`);
      } catch (err) {
        console.error(`  ❌ Error processing ${awayTeam} @ ${homeTeam}:`, err.message);
      }
    }
  }

  console.log('\n=====================================================');
  console.log('📊 FINAL RUN SUMMARY');
  console.log('=====================================================');
  console.log(`Total Events Ingested: ${summary.totalEventsIngested}`);
  console.log(`Predictions Written:   ${summary.predictionsSaved}`);
  console.log(`Signals Generated:`);
  console.log(`  🌟 ELITE VALUE:  ${summary.signalsByTier['ELITE VALUE']}`);
  console.log(`  ⚡ STRONG VALUE: ${summary.signalsByTier['STRONG VALUE']}`);
  console.log(`  🎯 PLAYABLE:     ${summary.signalsByTier['PLAYABLE']}`);
  console.log(`  ⚪ No Play:      ${summary.signalsByTier['No Play']}`);
  console.log('\nActionable Best Bets by Sport:');
  for (const [sport, data] of Object.entries(summary.bySport)) {
    if (data.signals.length > 0) {
      console.log(`\n[${sport}] (${data.signals.length} play(s)):`);
      data.signals.forEach(s => {
        console.log(`  • ${s.matchup} => ${s.signal}: Pick ${s.pick} (Market: ${s.line}, Model: ${s.proj})`);
      });
    }
  }
  console.log('\n=====================================================');
}

run().catch(console.error);
