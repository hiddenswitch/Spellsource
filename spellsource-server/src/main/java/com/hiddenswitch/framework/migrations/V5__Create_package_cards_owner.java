package com.hiddenswitch.framework.migrations;

import com.hiddenswitch.framework.Accounts;
import org.flywaydb.core.api.migration.BaseJavaMigration;
import org.flywaydb.core.api.migration.Context;

import java.util.UUID;

import static io.vertx.await.Async.await;

public class V5__Create_package_cards_owner extends BaseJavaMigration {
	@Override
	public Integer getChecksum() {
		return 1;
	}

	@Override
	public void migrate(Context context) throws Exception {
		var userEntity = await(Accounts.createUser("noreply@hiddenswitch.com", "Spellsource", UUID.randomUUID().toString()));
		await(Accounts.disableUser(userEntity.getId()));
	}
}
