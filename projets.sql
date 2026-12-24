-- Projets : ventes, eleves, temps passe et gain par heure — voir projets.js
create table if not exists public.projets (
  id         text primary key check (id ~ '^[a-z0-9]{2,24}$'),
  created_at timestamptz not null default now(),
  nom        text not null,
  -- commission | vente : lignes dans projet_ventes ; eleves : projet_eleves + projet_heures ; formation : sessions_formation
  type       text not null default 'vente' check (type in ('commission','vente','eleves','formation')),
  unite      text not null,
  unite_pl   text not null,
  ordre      integer not null default 99,
  actif      boolean not null default true
);
create table if not exists public.projet_ventes (
  id                bigint generated always as identity primary key,
  created_at        timestamptz not null default now(),
  projet_id         text not null references public.projets(id),
  date_vente        date not null default current_date,
  nom               text not null,
  quantite          numeric not null default 1 check (quantite > 0),
  prix              numeric not null default 0 check (prix >= 0),   -- chiffre d'affaires total de la ligne
  gain              numeric not null default 0 check (gain >= 0),   -- ce que ca me rapporte, avant charges
  encaisse          boolean not null default false,
  date_encaissement date,
  revenu_id         bigint                                          -- ligne creee dans `revenus` a l'encaissement
);
create index if not exists projet_ventes_projet_idx on public.projet_ventes (projet_id, date_vente);
create table if not exists public.projet_eleves (
  id             bigint generated always as identity primary key,
  created_at     timestamptz not null default now(),
  projet_id      text not null references public.projets(id),
  date_signature date not null default current_date,
  eleve          text not null,
  professeur     text,
  tarif          numeric not null check (tarif >= 0),               -- paye par la famille, EUR/h
  cout_prof      numeric not null check (cout_prof >= 0 and cout_prof <= tarif),
  part           numeric not null default 50 check (part between 0 and 100), -- ma part de la marge, %
  heures_mois    numeric check (heures_mois >= 0)
);
create table if not exists public.projet_heures (
  id         bigint generated always as identity primary key,
  created_at timestamptz not null default now(),
  eleve_id   bigint not null references public.projet_eleves(id) on delete cascade,
  date_cours date not null default current_date,
  heures     numeric not null check (heures > 0 and heures <= 200)
);
create index if not exists projet_heures_eleve_idx on public.projet_heures (eleve_id, date_cours);
create table if not exists public.projet_temps (
  id           bigint generated always as identity primary key,
  projet_id    text not null references public.projets(id),
  date_travail date not null default current_date,
  minutes      numeric not null check (minutes > 0),
  note         text,
  source       text not null default 'manuel' check (source in ('manuel','claude','chatgpt'))  -- claude/chatgpt : deduit des exports
);
create index if not exists projet_temps_projet_idx on public.projet_temps (projet_id, date_travail);
create unique index if not exists projet_temps_import_idx on public.projet_temps (projet_id, date_travail, source) where source <> 'manuel';

alter table public.projets       enable row level security;
alter table public.projet_ventes enable row level security;
alter table public.projet_eleves enable row level security;
alter table public.projet_heures enable row level security;
alter table public.projet_temps  enable row level security;

-- Objectif d'eleves / de ventes au total (objectif_haut : palier suivant, facultatif)
alter table public.projets add column if not exists objectif integer check (objectif > 0);
alter table public.projets add column if not exists objectif_haut integer check (objectif_haut > objectif);
-- CA attendu par eleve / vente, pour le CA theorique (null = moyenne des ventes)
alter table public.projets add column if not exists ca_unite numeric check (ca_unite >= 0);

-- Nombre de jours d'une session de formation (null = 1 jour par defaut)
alter table public.sessions_formation add column if not exists nb_jours numeric check (nb_jours >= 0);

insert into public.projets (id, nom, type, unite, unite_pl, ordre) values
  ('dyneos',    'Dyneos',      'commission', 'contrat signé',               'contrats signés',               1),
  ('profideal', 'Prof Idéal',  'eleves',     'élève signé',                 'élèves signés',                 2),
  ('formation', 'Formation',   'formation',  'jour réalisé',                'jours réalisés',                3),
  ('raillab',   'RailLab',     'vente',      'logiciel vendu',              'logiciels vendus',              4),
  ('linkerys',  'Linkerys',    'commission', 'ingénieur mis en relation',   'ingénieurs mis en relation',    5),
  ('tozera',    'Tozera',      'commission', 'chantier fait',               'chantiers faits',               6)
on conflict (id) do nothing;
