-- Membership rows inherit visibility from their own parent deck. Both Graphile
-- application roles can read a published premade or a deck available to their user.
alter policy public_view on spellsource.decks using (is_premade and not trashed);

alter policy website_view on spellsource.deck_shares
  to website, spellsource_authoring_app
  using (share_recipient_id = (select auth.subject()) and not trashed_by_recipient);

alter policy website_view on spellsource.decks
  to website, spellsource_authoring_app
  using (
    created_by = (select auth.subject())
    or (not trashed and exists (
      select 1 from spellsource.deck_shares s
      where s.deck_id = decks.id and s.share_recipient_id = (select auth.subject())
        and not s.trashed_by_recipient
    ))
  );

alter policy website_view on spellsource.cards_in_deck
  to website, spellsource_authoring_app
  using (exists (select 1 from spellsource.decks d where d.id = cards_in_deck.deck_id));
