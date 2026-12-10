import React from "react";
import * as styles from "../creative-layout.module.scss";
import spellsourceLogo from "../../../public/static/assets/spellsource.png";
import worldMap from "../../../public/static/game-ui/spellsource-world-map.png";
import Image from "next/image";

function HeroLogoSection() {
  return (
    <div className={styles.heroSpellsourceLogo} data-testid="hero-world-map-section">
      <Image
        alt="Spellsource World Map"
        src={worldMap}
        priority
        unoptimized
        className={styles.heroWorldMap}
      />
      <div className={styles.heroWorldMapVignette} aria-hidden="true" />
      <Image
        alt="Spellsource"
        src={spellsourceLogo}
        priority
        unoptimized
        className={styles.spellsourceLogo}
      />
    </div>
  );
}

export default HeroLogoSection;
