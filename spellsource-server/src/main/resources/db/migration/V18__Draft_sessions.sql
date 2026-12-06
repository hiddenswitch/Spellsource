create table spellsource.draft_sessions (
    user_id text primary key references keycloak.user_entity(id) on delete cascade,
    public_state jsonb,
    card_choices jsonb
);
alter table spellsource.draft_sessions enable row level security;
