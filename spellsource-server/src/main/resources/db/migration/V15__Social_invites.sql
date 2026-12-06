create table spellsource.friend_codes (
    id text primary key references keycloak.user_entity(id) on delete cascade,
    privacy_token text not null default substr(replace(gen_random_uuid()::text,'-',''),1,8),
    last_seen_at timestamptz not null default now()
);
alter table spellsource.friend_codes enable row level security;
comment on table spellsource.friend_codes is E'@omit';

create table spellsource.social_invites (
    id uuid primary key default gen_random_uuid(),
    sender text not null references keycloak.user_entity(id) on delete cascade,
    recipient text references keycloak.user_entity(id) on delete cascade,
    friend_request boolean not null,
    sender_deck text references spellsource.decks(id) on delete cascade,
    message text,
    created_at timestamptz not null default now(),
    status text not null default 'PENDING' check (status in ('PENDING','ACCEPTED','REJECTED','CANCELLED')),
    expires_at timestamptz not null,
    check (sender <> recipient),
    check ((friend_request and recipient is not null and sender_deck is null) or
           (not friend_request and sender_deck is not null)),
    check (length(message) <= 500)
);
create index social_invites_sender on spellsource.social_invites(sender, expires_at);
create index social_invites_recipient on spellsource.social_invites(recipient, expires_at);
-- The Java GraphQL service owns participant authorization. Keep direct PostGraphile
-- reads/writes closed, including for users who can otherwise read the game schema.
alter table spellsource.social_invites enable row level security;
comment on table spellsource.social_invites is E'@omit';

-- Matchmaking removes tickets on completion and when a matchFound subscription
-- is cancelled. Reclaim the per-invitation queue after its last player leaves.
create function spellsource.cleanup_constructed_invite_queue() returns trigger
language plpgsql as $$
begin
    if old.queue_id like 'invite-%' then
        perform 1 from spellsource.matchmaking_queues where id=old.queue_id for update;
        delete from spellsource.matchmaking_queues q
        where q.id=old.queue_id and q.private_lobby and q.once
          and not exists(select 1 from spellsource.matchmaking_tickets t where t.queue_id=q.id);
    end if;
    return null;
end;
$$;
create trigger cleanup_constructed_invite_queue after delete on spellsource.matchmaking_tickets
for each row execute function spellsource.cleanup_constructed_invite_queue();
