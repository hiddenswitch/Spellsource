-- Grant RLS-protected Rogue Run read and resign surfaces to spellsource_authoring_app
-- so stitched PostGraphile RogueRun queries work under zero-trust PG_AUTHORING_ROLE (#1954).

GRANT USAGE ON TYPE spellsource.rogue_run_state TO PUBLIC, website, spellsource_authoring_app, admin;
GRANT USAGE ON TYPE spellsource.rogue_choice_type TO PUBLIC, website, spellsource_authoring_app, admin;

GRANT SELECT ON spellsource.rogue_run TO spellsource_authoring_app;
GRANT SELECT ON spellsource.rogue_choice TO spellsource_authoring_app;

GRANT EXECUTE ON FUNCTION
    spellsource.get_user_id(),
    spellsource.end_rogue_run(bigint),
    spellsource.current_rogue_choice(bigint),
    spellsource.rogue_run_current_choice(spellsource.rogue_run),
    spellsource.current_rogue_run(),
    spellsource.rogue_run_opponent_info(spellsource.rogue_run)
TO spellsource_authoring_app;
