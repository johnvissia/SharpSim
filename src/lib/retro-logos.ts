/**
 * 1990s throwback logo resolver for NBA, MLB, and NFL.
 * Local assets live in public/retro-logos/{nba,mlb,nfl}/ so they never break from hotlink blocking.
 */

const RETRO_SPORTS = new Set(['NBA', 'MLB', 'NFL']);

function normalizeLogoLookupKey(name: string): string {
  return (name || '').toLowerCase().replace(/[^a-z0-9]/g, '');
}

const RETRO_LOGO_BY_SPORT: Record<string, Record<string, string>> = {
  NBA: {
    "atlantahawks": "/retro-logos/nba/atl.webp",
    "bostonceltics": "/retro-logos/nba/bos.webp",
    "brooklynnets": "/retro-logos/nba/bkn.webp",
    "charlottehornets": "/retro-logos/nba/cha.webp",
    "chicagobulls": "/retro-logos/nba/chi.webp",
    "clevelandcavaliers": "/retro-logos/nba/cle.webp",
    "dallasmavericks": "/retro-logos/nba/dal.webp",
    "denvernuggets": "/retro-logos/nba/den.webp",
    "detroitpistons": "/retro-logos/nba/det.webp",
    "goldenstatewarriors": "/retro-logos/nba/gs.webp",
    "houstonrockets": "/retro-logos/nba/hou.webp",
    "indianapacers": "/retro-logos/nba/ind.webp",
    "laclippers": "/retro-logos/nba/lac.webp",
    "lalakers": "/retro-logos/nba/lal.webp",
    "losangelesclippers": "/retro-logos/nba/lac.webp",
    "losangeleslakers": "/retro-logos/nba/lal.webp",
    "memphisgrizzlies": "/retro-logos/nba/mem.webp",
    "miamiheat": "/retro-logos/nba/mia.webp",
    "milwaukeebucks": "/retro-logos/nba/mil.svg",
    "minnesotatimberwolves": "/retro-logos/nba/min.webp",
    "newjerseynets": "/retro-logos/nba/bkn.webp",
    "neworleanspelicans": "/retro-logos/nba/no.webp",
    "newyorkknicks": "/retro-logos/nba/ny.webp",
    "oklahomacitythunder": "/retro-logos/nba/okc.webp",
    "orlandomagic": "/retro-logos/nba/orl.webp",
    "philadelphia76ers": "/retro-logos/nba/phi.webp",
    "phoenixsuns": "/retro-logos/nba/phx.webp",
    "portlandtrailblazers": "/retro-logos/nba/por.svg",
    "sacramentokings": "/retro-logos/nba/sac.webp",
    "sanantoniospurs": "/retro-logos/nba/sa.webp",
    "seattlesupersonics": "/retro-logos/nba/okc.webp",
    "torontoraptors": "/retro-logos/nba/tor.svg",
    "utahjazz": "/retro-logos/nba/uta.webp",
    "vancouvergrizzlies": "/retro-logos/nba/mem.webp",
    "washingtonbullets": "/retro-logos/nba/wsh.webp",
    "washingtonwizards": "/retro-logos/nba/wsh.webp",
  },
  MLB: {
    "anaheimangels": "/retro-logos/mlb/laa.webp",
    "arizonadiamondbacks": "/retro-logos/mlb/ari.webp",
    "athletics": "/retro-logos/mlb/oak.webp",
    "atlantabraves": "/retro-logos/mlb/atl.svg",
    "baltimoreorioles": "/retro-logos/mlb/bal.webp",
    "bostonredsox": "/retro-logos/mlb/bos.webp",
    "californiaangels": "/retro-logos/mlb/laa.webp",
    "chicagocubs": "/retro-logos/mlb/chc.webp",
    "chicagowhitesox": "/retro-logos/mlb/cws.webp",
    "cincinnatireds": "/retro-logos/mlb/cin.webp",
    "clevelandguardians": "/retro-logos/mlb/cle.svg",
    "clevelandindians": "/retro-logos/mlb/cle.svg",
    "coloradorockies": "/retro-logos/mlb/col.webp",
    "detroittigers": "/retro-logos/mlb/det.webp",
    "floridamarlins": "/retro-logos/mlb/mia.webp",
    "houstonastros": "/retro-logos/mlb/hou.webp",
    "kansascityroyals": "/retro-logos/mlb/kc.webp",
    "laangels": "/retro-logos/mlb/laa.webp",
    "ladodgers": "/retro-logos/mlb/lad.webp",
    "losangelesangels": "/retro-logos/mlb/laa.webp",
    "losangelesdodgers": "/retro-logos/mlb/lad.webp",
    "miamimarlins": "/retro-logos/mlb/mia.webp",
    "milwaukeebrewers": "/retro-logos/mlb/mil.webp",
    "minnesotatwins": "/retro-logos/mlb/min.webp",
    "montrealexpos": "/retro-logos/mlb/wsh.svg",
    "newyorkmets": "/retro-logos/mlb/nym.webp",
    "newyorkyankees": "/retro-logos/mlb/nyy.webp",
    "oaklandathletics": "/retro-logos/mlb/oak.webp",
    "philadelphiaphillies": "/retro-logos/mlb/phi.webp",
    "pittsburghpirates": "/retro-logos/mlb/pit.webp",
    "sandiegopadres": "/retro-logos/mlb/sd.webp",
    "sanfranciscogiants": "/retro-logos/mlb/sf.webp",
    "seattlemariners": "/retro-logos/mlb/sea.webp",
    "stlouiscardinals": "/retro-logos/mlb/stl.webp",
    "tampabaydevilrays": "/retro-logos/mlb/tb.webp",
    "tampabayrays": "/retro-logos/mlb/tb.webp",
    "texasrangers": "/retro-logos/mlb/tex.webp",
    "torontobluejays": "/retro-logos/mlb/tor.webp",
    "washingtonnationals": "/retro-logos/mlb/wsh.svg",
  },
  NFL: {
    "arizonacardinals": "/retro-logos/nfl/ari.webp",
    "atlantafalcons": "/retro-logos/nfl/atl.webp",
    "baltimoreravens": "/retro-logos/nfl/bal.webp",
    "buffalobills": "/retro-logos/nfl/buf.svg",
    "carolinapanthers": "/retro-logos/nfl/car.webp",
    "chicagobears": "/retro-logos/nfl/chi.webp",
    "cincinnatibengals": "/retro-logos/nfl/cin.webp",
    "clevelandbrowns": "/retro-logos/nfl/cle.webp",
    "dallascowboys": "/retro-logos/nfl/dal.webp",
    "denverbroncos": "/retro-logos/nfl/den.webp",
    "detroitlions": "/retro-logos/nfl/det.webp",
    "greenbaypackers": "/retro-logos/nfl/gb.webp",
    "houstonoilers": "/retro-logos/nfl/ten.webp",
    "houstontexans": "/retro-logos/nfl/hou.webp",
    "indianapoliscolts": "/retro-logos/nfl/ind.webp",
    "jacksonvillejaguars": "/retro-logos/nfl/jax.webp",
    "kansascitychiefs": "/retro-logos/nfl/kc.webp",
    "lachargers": "/retro-logos/nfl/lac.webp",
    "larams": "/retro-logos/nfl/lar.svg",
    "lasvegasraiders": "/retro-logos/nfl/lv.webp",
    "losangeleschargers": "/retro-logos/nfl/lac.webp",
    "losangelesrams": "/retro-logos/nfl/lar.svg",
    "miamidolphins": "/retro-logos/nfl/mia.webp",
    "minnesotavikings": "/retro-logos/nfl/min.webp",
    "newenglandpatriots": "/retro-logos/nfl/ne.webp",
    "neworleanssaints": "/retro-logos/nfl/no.webp",
    "newyorkgiants": "/retro-logos/nfl/nyg.webp",
    "newyorkjets": "/retro-logos/nfl/nyj.svg",
    "nygiants": "/retro-logos/nfl/nyg.webp",
    "nyjets": "/retro-logos/nfl/nyj.svg",
    "oaklandraiders": "/retro-logos/nfl/lv.webp",
    "philadelphiaeagles": "/retro-logos/nfl/phi.webp",
    "pittsburghsteelers": "/retro-logos/nfl/pit.webp",
    "sandiegochargers": "/retro-logos/nfl/lac.webp",
    "sanfrancisco49ers": "/retro-logos/nfl/sf.webp",
    "seattleseahawks": "/retro-logos/nfl/sea.svg",
    "stlouisrams": "/retro-logos/nfl/lar.svg",
    "tampabaybuccaneers": "/retro-logos/nfl/tb.webp",
    "tennesseetitans": "/retro-logos/nfl/ten.webp",
    "washingtoncommanders": "/retro-logos/nfl/wsh.webp",
    "washingtonfootballteam": "/retro-logos/nfl/wsh.webp",
    "washingtonredskins": "/retro-logos/nfl/wsh.webp",
  },
};

const RETRO_LOGO_FALLBACK: Record<string, string> = {};
for (const sportMap of Object.values(RETRO_LOGO_BY_SPORT)) {
  for (const [k, v] of Object.entries(sportMap)) {
    if (!(k in RETRO_LOGO_FALLBACK)) RETRO_LOGO_FALLBACK[k] = v;
  }
}

export function getRetroLogoPath(teamName?: string | null, sport?: string | null): string | null {
  if (!teamName) return null;
  const key = normalizeLogoLookupKey(teamName);
  if (!key) return null;
  const upperSport = (sport || '').toUpperCase();
  if (upperSport) {
    if (!RETRO_SPORTS.has(upperSport)) return null;
    return RETRO_LOGO_BY_SPORT[upperSport]?.[key] ?? null;
  }
  return RETRO_LOGO_FALLBACK[key] ?? null;
}

export function resolveTeamLogo(
  teamName?: string | null,
  sport?: string | null,
  fallbackUrl?: string | null,
  useRetro = false
): string {
  if (useRetro) {
    const retro = getRetroLogoPath(teamName, sport);
    if (retro) return retro;
  }
  return fallbackUrl || '';
}
