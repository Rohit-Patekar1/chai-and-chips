export const SCHEMA = `
create table if not exists users (
  id bigserial primary key,
  username text not null,
  username_lower text not null unique,
  password_hash text not null,
  chips bigint not null default 0 check (chips >= 0),
  avatar int not null default 0,
  created_at timestamptz not null default now(),
  last_bonus_at timestamptz
);
create table if not exists seats (
  user_id bigint primary key references users(id),
  table_id text not null,
  stack bigint not null check (stack >= 0),
  updated_at timestamptz not null default now()
);
create table if not exists ledger (
  id bigserial primary key,
  user_id bigint not null references users(id),
  delta bigint not null,
  reason text not null,
  ref text,
  wallet_after bigint not null,
  created_at timestamptz not null default now()
);
create index if not exists ledger_user_idx on ledger(user_id, id desc);
create table if not exists hands (
  id bigserial primary key,
  table_id text not null,
  table_name text not null,
  game text not null,
  started_at timestamptz not null,
  ended_at timestamptz not null default now(),
  summary jsonb not null
);
create table if not exists hand_players (
  hand_id bigint not null references hands(id),
  user_id bigint not null references users(id),
  game text not null,
  net bigint not null,
  won boolean not null,
  pot bigint not null,
  primary key (hand_id, user_id)
);
create table if not exists table_state (
  table_id text primary key,
  version bigint not null,
  state jsonb not null,
  updated_at timestamptz not null default now()
);
create index if not exists hand_players_user_idx on hand_players(user_id, hand_id desc);
`;
