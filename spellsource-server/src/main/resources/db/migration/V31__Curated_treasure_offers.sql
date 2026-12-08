ALTER TABLE spellsource.rogue_treasure_submissions
  ADD COLUMN reward_card_id text GENERATED ALWAYS AS ('community_treasure_' || id::text) STORED UNIQUE,
  ADD COLUMN offers bigint NOT NULL DEFAULT 0 CHECK (offers >= 0),
  ADD COLUMN picks bigint NOT NULL DEFAULT 0 CHECK (picks BETWEEN 0 AND offers);

-- Keep published cards available to decks that already won them, even after withdrawal.
CREATE FUNCTION spellsource.publish_reviewed_treasure() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
BEGIN
  IF NOT EXISTS (SELECT FROM spellsource.published_cards WHERE id = NEW.reward_card_id) THEN
    INSERT INTO spellsource.cards(id, created_by, card_script, is_published)
    VALUES (NEW.reward_card_id, NEW.submitted_by, NEW.card_desc || jsonb_build_object(
      'id', NEW.reward_card_id, 'collectible', false, 'set', 'ROGUE',
      'heroClass', coalesce(nullif(NEW.card_desc->>'heroClass', ''), 'ANY')), true);
  END IF;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION spellsource.publish_reviewed_treasure() FROM PUBLIC;
CREATE TRIGGER publish_reviewed_treasure AFTER UPDATE OF review_status ON spellsource.rogue_treasure_submissions
  FOR EACH ROW WHEN (NEW.review_status = 'APPROVED') EXECUTE FUNCTION spellsource.publish_reviewed_treasure();
UPDATE spellsource.rogue_treasure_submissions SET review_status = 'APPROVED' WHERE review_status = 'APPROVED';

-- Count offers when they are issued or rerolled. Reading a choice repeatedly contributes nothing.
CREATE FUNCTION spellsource.count_treasure_offers() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
BEGIN
  UPDATE spellsource.rogue_treasure_submissions SET offers = offers + 1
  WHERE reward_card_id = ANY(NEW.cards);
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION spellsource.count_treasure_offers() FROM PUBLIC;
CREATE TRIGGER count_treasure_offers AFTER INSERT OR UPDATE OF cards ON spellsource.rogue_choice
  FOR EACH ROW WHEN (NEW.type = 'EQUIPMENT') EXECUTE FUNCTION spellsource.count_treasure_offers();
GRANT UPDATE (picks) ON spellsource.rogue_treasure_submissions TO admin;
