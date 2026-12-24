// projets.js — ventes par projet, chrono et gain par heure (tables : projets.sql)
// Un encaissement cree une ligne dans `revenus`, pour que le solde du dashboard reste juste.

const N = v => Number(v) || 0;
const arr = v => Math.round(v * 100) / 100;

// Bornes [debut, fin] incluses au format AAAA-MM-JJ
function bornes(periode, mois, auj) {
  if (periode === 'tout') return ['0000-00-00', '9999-99-99'];
  if (periode === 'semaine') {
    const d = new Date(auj + 'T12:00:00Z');
    d.setUTCDate(d.getUTCDate() - (d.getUTCDay() + 6) % 7);
    const a = d.toISOString().slice(0, 10);
    d.setUTCDate(d.getUTCDate() + 6);
    return [a, d.toISOString().slice(0, 10)];
  }
  return [`${mois}-01`, `${mois}-31`];
}

// Fonction pure : chiffres d'un projet sur une periode
function calculer(p, d, [a, b], maintenant = Date.now()) {
  const dans = x => x >= a && x <= b;
  const temps = d.temps.filter(t => t.projet_id === p.id)
    .map(t => ({ ...t, min: t.minutes == null ? Math.max(0, (maintenant - new Date(t.debut)) / 60000) : N(t.minutes) }));
  // Le gain par heure ne compte que les gains a partir du premier temps note
  const premier = temps.reduce((m, t) => (t.date_travail < m ? t.date_travail : m), '9999-99-99');
  const r = { n: 0, ca: 0, gain: 0, attente: 0 };
  let gainTemps = 0;
  const ajoute = (date, ca, gain, du) => {
    if (!dans(date)) return;
    r.ca += ca; r.gain += gain; r.attente += du;
    if (date >= premier) gainTemps += gain;
  };
  if (p.type === 'eleves') {
    const el = d.eleves.filter(e => e.projet_id === p.id);
    r.n = el.filter(e => dans(e.date_signature)).length;
    el.forEach(e => d.heures.filter(h => h.eleve_id === e.id).forEach(h => {
      const marge = N(h.heures) * (N(e.tarif) - N(e.cout_prof));
      ajoute(h.date_cours, marge, marge * N(e.part) / 100, 0);
    }));
  } else if (p.type === 'formation') {
    d.sessions.filter(s => s.entite === 'perso').forEach(s => {
      const m = N(s.montant);
      if (dans(s.date_session)) r.n += s.nb_jours == null ? 1 : N(s.nb_jours);
      ajoute(s.date_session, m, m, s.statut === 'payee' ? 0 : m);
    });
  } else {
    d.ventes.filter(v => v.projet_id === p.id).forEach(v => {
      if (dans(v.date_vente)) r.n += N(v.quantite);
      ajoute(v.date_vente, N(v.prix), N(v.gain), v.encaisse ? 0 : N(v.gain));
    });
  }
  const minutes = temps.filter(t => dans(t.date_travail)).reduce((s, t) => s + t.min, 0);
  return {
    n: arr(r.n), ca: arr(r.ca), gain: arr(r.gain), attente: arr(r.attente), minutes: arr(minutes),
    par_heure: minutes >= 15 ? arr(gainTemps / (minutes / 60)) : null,
  };
}

function creerProjets({ supabase, send, sendBtns, chatIdAutorise, moisEstFige, MSG_MOIS_FIGE }) {
  const aujourdhui = () => new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Paris' });
  const eur = n => `${N(n).toLocaleString('fr-FR', { maximumFractionDigits: 2 })}€`;
  const duree = m => { m = Math.round(m); return m < 60 ? `${m} min` : `${Math.floor(m / 60)}h${String(m % 60).padStart(2, '0')}`; };
  const ok = ({ data, error }) => { if (error) throw new Error(error.message); return data; };

  // PostgREST limite a 1000 lignes par requete
  async function tout(table, ordre) {
    const out = [];
    for (let i = 0; ; i += 1000) {
      const l = ok(await supabase.from(table).select('*').order(ordre, { ascending: false }).order('id', { ascending: false }).range(i, i + 999));
      out.push(...l);
      if (l.length < 1000) return out;
    }
  }

  async function lire() {
    const [projets, ventes, eleves, heures, temps, sessions] = await Promise.all([
      supabase.from('projets').select('*').eq('actif', true).order('ordre').then(ok),
      tout('projet_ventes', 'date_vente'), tout('projet_eleves', 'date_signature'),
      tout('projet_heures', 'date_cours'), tout('projet_temps', 'debut'),
      tout('sessions_formation', 'date_session'),
    ]);
    return { projets, ventes, eleves, heures, temps, sessions };
  }

  async function donnees(periode, mois) {
    const d = await lire();
    const g = bornes(periode, mois, aujourdhui());
    const c = d.temps.find(t => t.minutes == null);
    return {
      projets: d.projets.map(p => ({
        ...p, stats: calculer(p, d, g),
        ventes: d.ventes.filter(v => v.projet_id === p.id),
        eleves: d.eleves.filter(e => e.projet_id === p.id).map(e => ({ ...e, heures: d.heures.filter(h => h.eleve_id === e.id) })),
        sessions: p.type === 'formation' ? d.sessions.filter(s => s.entite === 'perso') : [],
        temps: d.temps.filter(t => t.projet_id === p.id && t.minutes != null).slice(0, 60),
      })),
      chrono: c ? { id: c.id, projet_id: c.projet_id, debut: c.debut } : null,
      maintenant: new Date().toISOString(),
    };
  }

  // ---- Chrono ----
  const enCours = async () => ok(await supabase.from('projet_temps').select('*').is('minutes', null).maybeSingle());
  async function arreter() {
    const c = await enCours();
    if (!c) return null;
    const minutes = arr((Date.now() - new Date(c.debut)) / 60000);
    if (minutes < 0.5) ok(await supabase.from('projet_temps').delete().eq('id', c.id));
    else ok(await supabase.from('projet_temps').update({ minutes }).eq('id', c.id).is('minutes', null));
    return { ...c, minutes, garde: minutes >= 0.5 };
  }
  async function demarrer(projet_id) {
    const c = await enCours();
    if (c?.projet_id === projet_id) return { deja: true, arrete: null };
    const arrete = await arreter();
    ok(await supabase.from('projet_temps').insert({ projet_id, debut: new Date().toISOString(), date_travail: aujourdhui() }));
    return { deja: false, arrete };
  }

  // ---- Encaissement : cree, met a jour ou retire la ligne de `revenus` ----
  async function reglerRevenu(v, p, apres) {
    const veut = apres.encaisse && N(apres.gain) > 0;
    if (v?.revenu_id) {
      const change = !veut || N(apres.gain) !== N(v.gain) || apres.nom !== v.nom;
      if (!change) return { revenu_id: v.revenu_id, date_encaissement: v.date_encaissement };
      if (moisEstFige(v.date_encaissement)) throw new Error(MSG_MOIS_FIGE);
    }
    const libelle = `${p.type === 'commission' ? "Apport d'affaires — " : ''}${p.nom} : ${apres.nom}`;
    if (veut && v?.revenu_id) {
      ok(await supabase.from('revenus').update({ montant: N(apres.gain), libelle }).eq('id', v.revenu_id));
      return { revenu_id: v.revenu_id, date_encaissement: v.date_encaissement };
    }
    if (veut) {
      const date = aujourdhui();
      const r = ok(await supabase.from('revenus')
        .insert({ montant: N(apres.gain), libelle, chat_id: String(chatIdAutorise), created_at: `${date}T12:00:00Z` }).select('id').single());
      return { revenu_id: r.id, date_encaissement: date };
    }
    if (v?.revenu_id) ok(await supabase.from('revenus').delete().eq('id', v.revenu_id));
    return { revenu_id: null, date_encaissement: apres.encaisse ? (v?.date_encaissement || aujourdhui()) : null };
  }

  async function projet(id, types) {
    const p = ok(await supabase.from('projets').select('*').eq('id', String(id || '')).maybeSingle());
    if (!p) throw new Error('Projet introuvable');
    if (types && !types.includes(p.type)) throw new Error('Saisie impossible pour ce projet');
    return p;
  }
  async function ligne(table, id) {
    if (!/^\d+$/.test(String(id))) throw new Error('Identifiant invalide');
    const l = ok(await supabase.from(table).select('*').eq('id', id).maybeSingle());
    if (!l) throw new Error('Ligne introuvable');
    return l;
  }
  const VENTES = ['commission', 'vente'];

  async function enregistrerVente(corps, id) {
    const v = id ? await ligne('projet_ventes', id) : null;
    const p = await projet(v ? v.projet_id : corps.projet_id, VENTES);
    const l = {
      nom: texte(corps.nom, 'Nom', true), date_vente: jour(corps.date), quantite: 1,
      prix: nombre(corps.prix, 'Prix', { def: nombre(corps.gain, 'Gain') }), gain: nombre(corps.gain, 'Gain'), encaisse: !!corps.encaisse,
    };
    const rev = await reglerRevenu(v, p, l);
    const { data, error } = v
      ? await supabase.from('projet_ventes').update({ ...l, ...rev }).eq('id', v.id).select().single()
      : await supabase.from('projet_ventes').insert({ ...l, ...rev, projet_id: p.id }).select().single();
    if (error) { // pas de revenu orphelin
      if (rev.revenu_id && rev.revenu_id !== v?.revenu_id) await supabase.from('revenus').delete().eq('id', rev.revenu_id);
      throw new Error(error.message);
    }
    return data;
  }

  // ---- Validation ----
  function nombre(v, nom, { def, max = 1e7, min = 0 } = {}) {
    if (v === undefined || v === null || v === '') { if (def !== undefined) return def; throw new Error(`${nom} manquant`); }
    const n = typeof v === 'number' ? v : Number(String(v).replace(/[\s€]/g, '').replace(',', '.'));
    if (!Number.isFinite(n) || n < min || n > max) throw new Error(`${nom} invalide`);
    return n;
  }
  function jour(v) {
    if (!v) return aujourdhui();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(v) || Number.isNaN(Date.parse(v))) throw new Error('Date invalide');
    return v;
  }
  function texte(v, nom, requis) {
    const t = String(v || '').trim().slice(0, 120);
    if (requis && !t) throw new Error(`${nom} manquant`);
    return t || null;
  }

  // ---- Routes du dashboard (derriere requireAuth, comme tout /api) ----
  function routes(app, moisCourant) {
    const r = f => async (req, res) => {
      try { res.json({ ok: true, ...((await f(req)) || {}) }); }
      catch (e) { res.json({ ok: false, error: e.message }); }
    };
    app.get('/api/projets', r(req => donnees(
      ['semaine', 'tout'].includes(req.query.periode) ? req.query.periode : 'mois',
      /^\d{4}-\d{2}$/.test(req.query.mois || '') ? req.query.mois : moisCourant())));
    app.post('/api/projets/chrono', r(async req => {
      if (!req.body.projet_id) return { arrete: await arreter() };
      return demarrer((await projet(req.body.projet_id)).id);
    }));

    app.post('/api/projets/vente', r(async req => ({ vente: await enregistrerVente(req.body) })));
    app.patch('/api/projets/vente/:id', r(async req => ({ vente: await enregistrerVente(req.body, req.params.id) })));
    app.delete('/api/projets/vente/:id', r(async req => {
      const v = await ligne('projet_ventes', req.params.id);
      if (v.revenu_id && moisEstFige(v.date_encaissement)) throw new Error(MSG_MOIS_FIGE);
      ok(await supabase.from('projet_ventes').delete().eq('id', v.id));
      if (v.revenu_id) ok(await supabase.from('revenus').delete().eq('id', v.revenu_id));
    }));

    const corpsEleve = b => {
      const l = {
        eleve: texte(b.eleve, 'Élève', true), professeur: texte(b.professeur), date_signature: jour(b.date),
        tarif: nombre(b.tarif, 'Tarif', { max: 1000 }), cout_prof: nombre(b.cout_prof, 'Part du professeur', { max: 1000 }),
        part: nombre(b.part, 'Ma part', { def: 50, max: 100 }), heures_mois: nombre(b.heures_mois, 'Heures par mois', { def: null, max: 300 }),
      };
      if (l.cout_prof > l.tarif) throw new Error('La part du professeur dépasse le tarif');
      return l;
    };
    app.post('/api/projets/eleve', r(async req => {
      const p = await projet(req.body.projet_id, ['eleves']);
      ok(await supabase.from('projet_eleves').insert({ ...corpsEleve(req.body), projet_id: p.id }));
    }));
    app.patch('/api/projets/eleve/:id', r(async req => {
      const e = await ligne('projet_eleves', req.params.id);
      ok(await supabase.from('projet_eleves').update(corpsEleve(req.body)).eq('id', e.id));
    }));
    app.delete('/api/projets/eleve/:id', r(async req => {
      ok(await supabase.from('projet_eleves').delete().eq('id', (await ligne('projet_eleves', req.params.id)).id));
    }));
    app.post('/api/projets/eleve/:id/heures', r(async req => {
      const e = await ligne('projet_eleves', req.params.id);
      ok(await supabase.from('projet_heures').insert({ eleve_id: e.id, date_cours: jour(req.body.date), heures: nombre(req.body.heures, 'Heures', { min: 0.01, max: 200 }) }));
    }));
    app.delete('/api/projets/heures/:id', r(async req => {
      ok(await supabase.from('projet_heures').delete().eq('id', (await ligne('projet_heures', req.params.id)).id));
    }));

    const corpsTemps = b => {
      const minutes = nombre(b.heures, 'Heures', { def: 0, max: 1000 }) * 60 + nombre(b.minutes, 'Minutes', { def: 0, max: 6000 });
      if (minutes <= 0) throw new Error('Durée manquante');
      return { minutes, date_travail: jour(b.date), note: texte(b.note) };
    };
    app.post('/api/projets/temps', r(async req => {
      const p = await projet(req.body.projet_id);
      ok(await supabase.from('projet_temps').insert({ ...corpsTemps(req.body), projet_id: p.id }));
    }));
    app.patch('/api/projets/temps/:id', r(async req => {
      const t = await ligne('projet_temps', req.params.id);
      if (t.minutes == null) throw new Error("Arrête d'abord le chrono");
      ok(await supabase.from('projet_temps').update(corpsTemps(req.body)).eq('id', t.id));
    }));
    app.delete('/api/projets/temps/:id', r(async req => {
      ok(await supabase.from('projet_temps').delete().eq('id', (await ligne('projet_temps', req.params.id)).id));
    }));

    app.patch('/api/projets/session/:id', r(async req => {
      const s = await ligne('sessions_formation', req.params.id);
      ok(await supabase.from('sessions_formation').update({ nb_jours: nombre(req.body.nb_jours, 'Nombre de jours', { max: 100 }) }).eq('id', s.id));
    }));
  }

  // ---- Telegram : /chrono, /stop, /projets, /vente ----
  const autorise = chatId => String(chatId) === String(chatIdAutorise);
  const sansAccent = s => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]/g, '');
  async function trouver(mot) {
    const k = sansAccent(mot || '');
    const l = ok(await supabase.from('projets').select('*').eq('actif', true).order('ordre'));
    return { liste: l, p: k ? l.find(p => p.id === k || sansAccent(p.nom) === k) || l.find(p => sansAccent(p.nom).startsWith(k)) : null };
  }
  async function direArret(chatId, a) {
    if (!a) return send(chatId, 'Aucun chrono en cours.');
    const { data: p } = await supabase.from('projets').select('nom').eq('id', a.projet_id).maybeSingle();
    return send(chatId, a.garde ? `Chrono arrete : *${duree(a.minutes)}* sur ${p?.nom || a.projet_id}` : 'Chrono annule (moins de 30 secondes).');
  }
  async function lancer(chatId, p) {
    const r = await demarrer(p.id);
    if (r.arrete) await direArret(chatId, r.arrete);
    await sendBtns(chatId, r.deja ? `Le chrono tourne deja sur *${p.nom}*.` : `Chrono lance sur *${p.nom}*.`, [[{ t: 'Arreter', d: 'prj_stop' }]]);
  }
  async function handle(txt, chatId) {
    const m = txt.match(/^\/(chrono|stop|projets|vente)(?:@\w+)?(?:\s+([\s\S]+))?$/i);
    if (!m) return false;
    if (!autorise(chatId)) return true;
    const cmd = m[1].toLowerCase(), arg = (m[2] || '').trim();
    try {
      if (cmd === 'stop') await direArret(chatId, await arreter());
      if (cmd === 'chrono') {
        const { liste, p } = await trouver(arg);
        if (p) await lancer(chatId, p);
        else {
          const b = liste.map(x => ({ t: x.nom, d: `prj_go_${x.id}` })), rangs = [];
          while (b.length) rangs.push(b.splice(0, 2));
          await sendBtns(chatId, 'Sur quel projet tu travailles ?', [...rangs, [{ t: 'Arreter le chrono', d: 'prj_stop' }]]);
        }
      }
      if (cmd === 'vente') {
        const v = arg.match(/^(\S+)\s+(\d+(?:[.,]\d{1,2})?)\s*€?\s+(.+)$/);
        const { p } = v ? await trouver(v[1]) : {};
        if (!p || !VENTES.includes(p.type)) await send(chatId, 'Ex : /vente dyneos 350 Garage Martin\n(projet, ce que ca te rapporte, nom). Projets : dyneos, raillab, linkerys, tozera.');
        else {
          const l = await enregistrerVente({ projet_id: p.id, nom: v[3], gain: v[2] });
          await sendBtns(chatId, `${p.nom} : ${p.unite}\n${l.nom} — *${eur(l.gain)}* a encaisser`, [[{ t: 'Encaisse', d: `prj_pay_${l.id}` }]]);
        }
      }
      if (cmd === 'projets') {
        const { projets: L } = await donnees('mois', aujourdhui().slice(0, 7));
        await send(chatId, `*Projets, ce mois-ci*\n` + L.map(p => {
          const s = p.stats;
          return `*${p.nom}* : ${s.n} ${s.n > 1 ? p.unite_pl : p.unite}, ${eur(s.gain)}${s.minutes ? `, ${duree(s.minutes)}` : ''}${s.par_heure == null ? '' : `, *${eur(s.par_heure)}/h*`}`;
        }).join('\n'));
      }
    } catch (e) { await send(chatId, `Echec : ${e.message}`); }
    return true;
  }
  async function handleCallback(data, chatId) {
    if (!data.startsWith('prj_')) return false;
    if (!autorise(chatId)) return true;
    try {
      let m;
      if (data === 'prj_stop') await direArret(chatId, await arreter());
      else if ((m = data.match(/^prj_go_([a-z0-9]+)$/))) await lancer(chatId, await projet(m[1]));
      else if ((m = data.match(/^prj_pay_(\d+)$/))) {
        const v = await ligne('projet_ventes', m[1]);
        if (v.encaisse) await send(chatId, 'Deja encaisse.');
        else {
          await enregistrerVente({ nom: v.nom, date: v.date_vente, prix: v.prix, gain: v.gain, encaisse: true }, v.id);
          await send(chatId, `${v.nom} encaisse : *+${eur(v.gain)}*\nRevenu ajoute au dashboard.`);
        }
      }
    } catch (e) { await send(chatId, `Echec : ${e.message}`); }
    return true;
  }

  return { routes, handle, handleCallback, donnees, demarrer, arreter };
}

module.exports = creerProjets;
module.exports.calculer = calculer;
module.exports.bornes = bornes;
