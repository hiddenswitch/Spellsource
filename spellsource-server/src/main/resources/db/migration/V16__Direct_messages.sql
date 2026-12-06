-- Access is mediated by the authenticated Java GraphQL resolvers.
create table spellsource.direct_messages (
    id bigint generated always as identity primary key,
    sender text not null references keycloak.user_entity(id) on delete cascade,
    recipient text not null references keycloak.user_entity(id) on delete cascade,
    client_message_id uuid not null,
    message text not null check (length(btrim(message)) between 1 and 2000),
    check (sender <> recipient),
    unique (sender, client_message_id)
);
create index direct_messages_conversation on spellsource.direct_messages
    (least(sender, recipient), greatest(sender, recipient), id desc);
alter table spellsource.direct_messages enable row level security;
