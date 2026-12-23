const assert = require("node:assert/strict");
const {test} = require("node:test");
const {subscriptionToken} = require("../src/subscription-token");
test("WebGL passes authentication in connection_init and keeps the socket URL clean", () => {
  assert.equal(subscriptionToken({Authorization:"Bearer fresh"}, "/subscriptions"), "fresh");
  assert.equal(subscriptionToken({}, "/subscriptions"), undefined);
  assert.equal(subscriptionToken({Authorization:"bad"}, "/subscriptions?accessToken=old"), undefined);
  assert.equal(subscriptionToken(undefined, "/subscriptions?accessToken=old"), "old");
  assert.equal(subscriptionToken({}, "/subscriptions?accessToken=0"), undefined);
});
