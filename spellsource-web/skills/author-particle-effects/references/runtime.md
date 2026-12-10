# Event and entity bindings

| Intent | Runtime behavior to inspect |
| --- | --- |
| Caster flashes without flight | A source-local Cast plays on SpellCasted. A subsequent MissileFired can add flight to specific targets. Verify one source cue for the cast. |
| Projectile + impact | MissileFiredHandler resolves source and targets, classifies Cast/Missile/Hit children, and plays each target’s travel and Hit at the endpoint. MissileView derives duration from distance/speed and follows a cubic Bézier trajectory. Orient the sprite by its tangent. World-space wake particles should stay behind as the head moves. |
| Target burst, area nova | Start from IMPACT or AOE_NOVA. Inspect the burst at its intended target or board anchor. A self, area or untargeted cast can have no missile event. Test empty and crowded lanes. |
| Persistent enchantment | BUFF_AURA builds an OngoingStatus hierarchy. Match the active enchantment or actor state to the owning entity. Built-in effects use EnchantmentVisualRegistry identifiers and native actor bindings. Saving a loop in a card’s art does not itself implement an arbitrary new gameplay status. For a new binding, carry the published effect identity through the actual entity state and update the native consumer. |

For an attached effect, track one instance per host and effect identity. Reconcile reapplications with authoritative state. Use the host’s sprite pivot, dimensions and current transform, including a replacement sprite. When the state clears, the host dies, changes zone, or its view is recycled, disable the old effect, stop emission, clear living particles and release transient textures/instances. Test removal, immediate view reuse by another actor, and a reconnect to a snapshot that already contains the status.

AGY session e6be0db2-311d-4126-b0ca-34a1a95b08f5 approved a character-shaped ice shell and an outline around the creature that leaves the pedestal clear. The archive frame is bundled with this skill; the matching production fixture used a 734×412 CSS-pixel battlefield at device pixel ratio 2. Frozen fits the host's source pixels, uses its pivot plus shell padding, and sits at local zero. Gold Divine Shield and green playable outlines remain independently visible. Enchanted Shield immunity uses the actor’s immune state and its own pixel effect. Preserve the distinction when choosing a reference.

### Reviewing cast scale and placement

Use the Unity/Effects battlefield story for the attached spell and the icon story for its small standalone appearance. Cycle legal targets or select a particular actor. The recorded game action supplies the caster and target choices. Check the launch anchor, a mid-flight frame and the impact on arrival. Let all three phases finish before replaying. A repeat preview should leave the recorded hand, mana, target health and board intact.

The six AGY sprites are Floating Eye (15 × 15), Bogling (22 × 23), Cat (21 × 32), Dryad (28 × 40), Dreadnaught (43 × 59) and Tank Demon (54 × 75). Check a short and tall sprite at the same screen size before changing particle size. Check the friendly and opposing rows for Frozen or Taunt. Watch the effect as the host moves between slots and while the opposing hand and adjacent minions overlap it.

### Source revisions and paths

- [Missile event binding](https://github.com/hiddenswitch/Spellsource-Client/blob/14d24d65/Assets/Scripts/Battlefield/MissileFiredHandler.cs) and [MissileView](https://github.com/hiddenswitch/Spellsource-Client/blob/14d24d65/Assets/Scripts/Battlefield/MissileView.cs)
- [Status registry](https://github.com/hiddenswitch/Spellsource-Client/blob/14d24d65/Assets/Scripts/Battlefield/EnchantmentVisualRegistry.cs), [entity visuals](https://github.com/hiddenswitch/Spellsource-Client/blob/14d24d65/Assets/Scripts/Battlefield/EntityModelView.cs), [Frozen silhouette](https://github.com/hiddenswitch/Spellsource-Client/blob/14d24d65/Assets/Scripts/Battlefield/MinionHorizontalTrayController.cs), [outline](https://github.com/hiddenswitch/Spellsource-Client/blob/14d24d65/Assets/Scripts/Battlefield/EntityOutlineController.cs)
- [Approved status restoration and live proof](https://github.com/hiddenswitch/Spellsource/issues/2153)
