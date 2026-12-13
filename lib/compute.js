const { db } = require('./db');

const MONTHS_PT = ['janeiro','fevereiro','março','abril','maio','junho','julho','agosto','setembro','outubro','novembro','dezembro'];
const EFFORT = { r1: '1k', r5: '5k', r10: '10k', r15: '15k', r21: 'Half-Marathon', r42: 'Marathon' };
const BADGE_DAYS = 2;  // por quantos dias o selo fica visível
const RETURN_GAP = 20; // dias sem correr para ganhar "Voltou a correr"
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);

const todayBRT = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(new Date());
const daysInMonth = (key) => { const [y, m] = key.split('-').map(Number); return new Date(y, m, 0).getDate(); };
const monthLabel = (key) => { const [y, m] = key.split('-').map(Number); return { name: MONTHS_PT[m - 1], label: `${cap(MONTHS_PT[m - 1])} de ${y}`, title: `${MONTHS_PT[m - 1].toUpperCase()} ${y}` }; };
const dayDiff = (a, b) => Math.round((new Date(b + 'T12:00:00Z') - new Date(a + 'T12:00:00Z')) / 864e5);

function monthKeys(start, today) {
  const out = [];
  let [y, m] = start.slice(0, 7).split('-').map(Number);
  const [ty, tm] = today.slice(0, 7).split('-').map(Number);
  while (y < ty || (y === ty && m <= tm)) { out.push(`${y}-${String(m).padStart(2, '0')}`); m++; if (m > 12) { m = 1; y++; } }
  return out;
}


// Conquistas por mês: cada medalha vale dentro do mês em que foi conquistada e recomeça no mês seguinte.
// Devolve { out: {medalha: data}, days: dias com corrida, streak: maior sequência de dias seguidos, km }.
function monthStats(monthActs, day) {
  const out = {};
  const mark = (k, d) => { if (!out[k]) out[k] = d; };
  const sorted = monthActs.slice().sort((a, b) => a.start_local.localeCompare(b.start_local));
  let cum = 0;
  const days = [];
  const blocks = new Set();
  for (const a of sorted) {
    const km = Number(a.distance_m) / 1000, d = day(a);
    if (km >= 5) mark('k5', d);
    if (km >= 10) mark('k10', d);
    if (km >= 21.0975) mark('k21', d);
    cum += km;
    if (cum >= 50) mark('m50', d);
    if (cum >= 100) mark('m100', d);
    if (!days.includes(d)) {
      days.push(d);
      if (days.length >= 15) mark('d15', d);
    }
    const blk = Math.min(3, Math.floor((Number(d.slice(8, 10)) - 1) / 7)); // dias 1-7, 8-14, 15-21, 22 em diante
    if (!blocks.has(blk)) { blocks.add(blk); if (blocks.size === 4) mark('w4', d); }
  }
  let run = 0, best = 0;
  days.forEach((d, i) => {
    run = i > 0 && dayDiff(days[i - 1], d) === 1 ? run + 1 : 1;
    best = Math.max(best, run);
    if (run >= 3) mark('s3', d);
    if (run >= 7) mark('s7', d);
  });
  return { out, days: days.length, streak: best, km: cum };
}

// Função pura: recebe linhas do banco e devolve o que o site precisa.
// Regras do grupo: só contam corridas de 3 km ou mais e com pace médio de até 8:30 min/km.
const MIN_KM = 3;
const MAX_PACE_S = 510; // 8:30 por km
const counts = (a) => Number(a.distance_m) >= MIN_KM * 1000 && Number(a.moving_s) / (Number(a.distance_m) / 1000) <= MAX_PACE_S;
function build({ athletes, acts, settings, monthParam, today }) {
  acts = acts.filter(counts);
  const start = settings.groupStart;
  const months = monthKeys(start, today);
  const cur = months[months.length - 1];
  const sel = monthParam === 'acc' ? 'acc' : months.includes(monthParam) ? monthParam : cur;
  const inRange = (a) => sel === 'acc' || a.start_local.slice(0, 7) === sel;
  const day = (a) => a.start_local.slice(0, 10);

  const byAth = new Map(athletes.map((a) => [a.id, []]));
  acts.forEach((a) => { if (byAth.has(a.athlete_id)) byAth.get(a.athlete_id).push(a); });

  const achByMonth = (all) => {
    const r = {};
    months.forEach((m) => {
      const st = monthStats(all.filter((a) => a.start_local.slice(0, 7) === m), day);
      if (Object.keys(st.out).length) r[m] = st.out;
    });
    return r;
  };

  const list = athletes.map((ath) => {
    const all = byAth.get(ath.id);
    const mine = all.filter(inRange);
    const km = mine.reduce((s, a) => s + Number(a.distance_m), 0) / 1000;
    const mov = mine.reduce((s, a) => s + a.moving_s, 0);
    const recent = mine.slice().sort((x, y) => y.start_local.localeCompare(x.start_local)).slice(0, 3)
      .map((a) => ({ date: day(a), km: +(Number(a.distance_m) / 1000).toFixed(2), sec: a.moving_s }));
    const records = {};
    for (const [k, name] of Object.entries(EFFORT)) {
      let best = null;
      all.forEach((a) => { const t = a.best_efforts && a.best_efforts[name]; if (t && (!best || t < best[0])) best = [t, day(a)]; });
      if (best) records[k] = best;
    }
    const flags = [];
    if (all.length) {
      // Selos duram BADGE_DAYS dias a partir da corrida que os gerou.
      // "Começou agora": primeira corrida de quem não tinha corridas antes do grupo.
      // "Voltou a correr": corrida depois de pelo menos RETURN_GAP dias sem correr (inclui a pausa anterior ao grupo).
      const days = [...new Set(all.map(day))].sort();
      let prev = ath.baseline_last_run || null;
      let ev = null;
      if (!prev) ev = { d: days[0], t: 'comecou', note: 'Começou a correr com o grupo' };
      for (const d of days) {
        if (prev) {
          const off = dayDiff(prev, d) - 1; // dias sem correr
          if (off >= RETURN_GAP) {
            const note = off >= 60 ? `Voltou depois de ${Math.round(off / 30)} meses sem correr` : `Voltou depois de ${off} dias sem correr`;
            ev = { d, t: 'voltou', note };
          }
        }
        prev = d;
      }
      if (ev && dayDiff(ev.d, today) <= BADGE_DAYS) flags.push({ t: ev.t, note: ev.note });
    }
    return {
      id: ath.id, name: ath.name, hasPhoto: !!ath.photo_url, url: `https://www.strava.com/athletes/${ath.id}`,
      km: +km.toFixed(2), n: mine.length, paceSec: km > 0 ? Math.round(mov / km) : null,
      longKm: mine.length ? +(Math.max(...mine.map((a) => Number(a.distance_m))) / 1000).toFixed(2) : 0,
      days: new Set(mine.map(day)).size, flags, records, recent, ach: achByMonth(all)
    };
  });

  // "Mais constante": mais dias com corrida no período, mínimo de 5 dias.
  const top = list.filter((a) => a.days >= 5).sort((x, y) => y.days - x.days || y.km - x.km)[0];
  if (top) top.flags.push({ t: 'const', note: `${top.days} dias com corrida no período` });

  const feed = acts.filter((a) => byAth.has(a.athlete_id) && inRange(a))
    .sort((x, y) => y.start_local.localeCompare(x.start_local)).slice(0, 8)
    .map((a) => ({ athleteId: a.athlete_id, date: day(a), km: +(Number(a.distance_m) / 1000).toFixed(2), sec: a.moving_s }));

  const sumBy = (key) => {
    const m = new Map();
    acts.filter((a) => byAth.has(a.athlete_id) && a.start_local.slice(0, 7) === key).forEach((a) => m.set(a.athlete_id, (m.get(a.athlete_id) || 0) + Number(a.distance_m) / 1000));
    return [...m.entries()].sort((x, y) => y[1] - x[1]);
  };
  const champions = months.filter((k) => k !== cur).reverse().map((k) => {
    const s = sumBy(k)[0];
    return s ? { month: k, ...monthLabel(k), athleteId: s[0], km: +s[1].toFixed(2) } : null;
  }).filter(Boolean);

  const liveSum = sumBy(cur);
  const dleft = daysInMonth(cur) - Number(today.slice(8, 10));
  const live = { month: cur, label: monthLabel(cur).label, daysLeft: dleft,
    leader: liveSum[0] ? { athleteId: liveSum[0][0], km: +liveSum[0][1].toFixed(2), gapKm: liveSum[1] ? +(liveSum[0][1] - liveSum[1][1]).toFixed(2) : null } : null };


  // Destaques de cada mês: mais constante (dias com corrida, depois maior sequência) e mais medalhas.
  const awards = {};
  months.forEach((m) => {
    const rows = [];
    byAth.forEach((all, id) => {
      const st = monthStats(all.filter((a) => a.start_local.slice(0, 7) === m), day);
      if (st.days > 0) rows.push({ id, days: st.days, streak: st.streak, n: Object.keys(st.out).length });
    });
    const top = (arr, keys) => {
      if (!arr.length) return [];
      const cmp = (x, y) => { for (const k of keys) if (x[k] !== y[k]) return y[k] - x[k]; return 0; };
      const sorted = arr.slice().sort(cmp);
      return sorted.filter((r) => cmp(r, sorted[0]) === 0);
    };
    const cons = top(rows, ['days', 'streak']).map((r) => ({ id: r.id, days: r.days, streak: r.streak }));
    const med = top(rows.filter((r) => r.n > 0), ['n', 'days']).map((r) => ({ id: r.id, n: r.n, days: r.days }));
    if (cons.length || med.length) awards[m] = { constant: cons, medals: med };
  });

  // Hall dos campeões: um campeão por categoria em cada mês (empates mantêm todos).
  const kmOf = (m) => new Map(sumBy(m));
  const topBy = (arr, key) => { if (!arr.length) return []; const mx = Math.max(...arr.map((r) => r[key])); return arr.filter((r) => r[key] === mx); };
  const hall = {};
  months.forEach((m, i) => {
    const kms = kmOf(m), prevKm = i > 0 ? kmOf(months[i - 1]) : new Map();
    const km = topBy([...kms.entries()].filter(([, v]) => v > 0).map(([id, v]) => ({ id, km: +v.toFixed(2), n: acts.filter((a) => a.athlete_id === id && a.start_local.slice(0, 7) === m).length })), 'km');
    // Mais evoluiu: crescimento % da média de km por dia sobre o mês anterior (mês em andamento usa os dias já corridos).
    const dim = (k) => new Date(Number(k.slice(0, 4)), Number(k.slice(5, 7)), 0).getDate();
    const dNow = m === cur ? Math.max(1, Number(today.slice(8, 10))) : dim(m);
    const pm = i > 0 ? months[i - 1] : null;
    const evo = !pm ? [] : topBy([...kms.entries()].filter(([id, v]) => v > 0 && (prevKm.get(id) || 0) > 0)
      .map(([id, v]) => {
        const rate = v / dNow, prevRate = prevKm.get(id) / dim(pm);
        return { id, pct: +((rate / prevRate - 1) * 100).toFixed(2), km: +v.toFixed(2), rate: +rate.toFixed(2), prevRate: +prevRate.toFixed(2) };
      }).filter((r) => r.pct > 0), 'pct');
    const aw = awards[m] || { constant: [], medals: [] };
    // Velocista (melhor 1 km) e Queniano (corrida mais longa) do mês.
    const spd = [], lng = [];
    byAth.forEach((all, id) => {
      let bs = null, bl = null;
      all.filter((a) => a.start_local.slice(0, 7) === m).forEach((a) => {
        const t = a.best_efforts && a.best_efforts[EFFORT.r1];
        if (t && (!bs || t < bs.sec)) bs = { id, sec: Math.round(t), date: day(a) };
        const d = Number(a.distance_m) / 1000;
        if (d > 0 && (!bl || d > bl.km)) bl = { id, km: +d.toFixed(2), date: day(a) };
      });
      if (bs) spd.push(bs);
      if (bl) lng.push(bl);
    });
    const speed = spd.length ? spd.filter((r) => r.sec === Math.min(...spd.map((x) => x.sec))) : [];
    hall[m] = { km, medals: aw.medals, constant: aw.constant, evolve: evo, speed, longest: topBy(lng, 'km') };
  });

  // Série diária acumulada do mês (para a projeção da meta).
  let series = null;
  if (sel !== 'acc') {
    const dim = daysInMonth(sel), elapsed = sel === cur ? Number(today.slice(8, 10)) : dim;
    const per = new Array(elapsed).fill(0);
    acts.filter((a) => byAth.has(a.athlete_id) && a.start_local.slice(0, 7) === sel).forEach((a) => {
      const di = Number(day(a).slice(8, 10)) - 1;
      if (di >= 0 && di < elapsed) per[di] += Number(a.distance_m) / 1000;
    });
    let c = 0;
    series = { dim, elapsed, cum: per.map((v) => +(c += v).toFixed(2)) };
  }

  // Últimos 7 dias (usado no resumo semanal).
  const wkFrom = new Date(new Date(today + 'T12:00:00Z') - 6 * 864e5).toISOString().slice(0, 10);
  const wk = acts.filter((a) => byAth.has(a.athlete_id) && day(a) >= wkFrom && day(a) <= today);
  const wkBy = new Map();
  wk.forEach((a) => wkBy.set(a.athlete_id, (wkBy.get(a.athlete_id) || 0) + Number(a.distance_m) / 1000));
  const nameOf = new Map(athletes.map((a) => [a.id, a.name]));
  const week = {
    from: wkFrom, to: today, n: wk.length,
    km: +wk.reduce((s, a) => s + Number(a.distance_m) / 1000, 0).toFixed(1),
    top: [...wkBy.entries()].sort((x, y) => y[1] - x[1]).map(([id, km]) => ({ name: nameOf.get(id), km: +km.toFixed(1) }))
  };

  const ml = sel === 'acc' ? { name: 'acumulado', label: 'Acumulado', title: 'ACUMULADO' } : monthLabel(sel);
  return {
    today, groupStart: start,
    meta_km: settings.metaKm * (sel === 'acc' ? months.length : 1),
    months: months.map((k) => ({ key: k, label: monthLabel(k).label, short: `${cap(monthLabel(k).name).slice(0, 3)} · ${k.slice(0, 4)}` })),
    month: { key: sel, ...ml, isCurrent: sel === cur, closed: sel !== 'acc' && sel !== cur, daysLeft: sel === cur ? dleft : null },
    athletes: list, feed, champions, live, series, week, awards, hall
  };
}

async function fetchAll(q) {
  let out = [], from = 0;
  for (;;) {
    const { data, error } = await q().range(from, from + 999);
    if (error) throw error;
    out = out.concat(data);
    if (data.length < 1000) break;
    from += 1000;
  }
  return out;
}

async function load(monthParam) {
  const { data: st } = await db().from('settings').select('key,value');
  const o = {}; (st || []).forEach((r) => (o[r.key] = r.value));
  const settings = { groupStart: o.group_start || '2026-12-01', metaKm: Number(o.meta_km || 600) };
  const { data: athletes, error } = await db().from('athletes').select('id,name,photo_url,baseline_last_run').eq('status', 'active');
  if (error) throw error;
  const ids = athletes.map((a) => a.id);
  const acts = ids.length
    ? await fetchAll(() => db().from('activities').select('id,athlete_id,start_local,distance_m,moving_s,best_efforts').eq('valid', true).gte('start_local', settings.groupStart).in('athlete_id', ids).order('start_local'))
    : [];
  return build({ athletes, acts, settings, monthParam, today: todayBRT() });
}

module.exports = { build, load, todayBRT, MIN_KM, MAX_PACE_S, counts };
