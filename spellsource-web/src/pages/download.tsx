import React from "react";
import PublicSiteLayout, { ContentPanel, PublicHero } from "../components/public-site-layout";

import android from "../../public/static/assets/android-logo.png";
import iOS from "../../public/static/assets/iOS-logo.png";
import playNow from "../../public/static/assets/play-now.gif";
import Link from "next/link";
import Image from "next/image";
import * as styles from "../components/public-site-layout.module.scss";

const Download = () => {
  return (
    <PublicSiteLayout title="Play Spellsource">
      <PublicHero eyebrow="Play Spellsource" title="Choose your next adventure." image="/static/assets/gradient-section-2.png">
        <p>Play in your browser, install the Steam beta on Windows or macOS, or join the mobile beta.</p>
      </PublicHero>
      <ContentPanel variant="document">
        <h2>Play Now</h2>
        <p><Link href="/game">Play Spellsource in your browser</Link> — no download required. The client takes a moment to load the first time.</p>
        <h2 id="steam">Steam beta for Windows and macOS</h2>
        <p>
          If you need a beta key, <a href="https://discord.gg/HmbESh2">request one on the Spellsource Discord</a>.
          Then <a href="https://store.steampowered.com/account/registerkey">redeem your key on Steam</a> using the account
          you play with.
        </p>
        <p>
          Already have Spellsource in your library? <a href="steam://install/987160">Install Spellsource in Steam</a>,
          or open the Steam desktop app, select Spellsource in your Library, and choose Install.
        </p>
        <p>
          To play the preview build, select Spellsource in your Steam Library, open the gear menu,
          choose Properties, then Betas, and select <strong>preview</strong>. Once Steam finishes updating,
          launch Spellsource and sign in.
        </p>
        <h2>Mobile beta</h2>
        <section className={`${styles.platforms} text-center`}>
          <figure>
            <Link href="/download#ios-users">
              <Image src={iOS} alt="iOS" width={75} />
            </Link>
            <figcaption>iPhone</figcaption>
          </figure>

          <figure>
            <Link href="/download#android-users">
              <Image src={android} alt="Android" width={75} />
            </Link>
            <figcaption>Android</figcaption>
          </figure>

          {/*<figure>*/}
          {/*  <a href="/game"><img src={firefox} alt="Firefox" className={styles.smallLogo}  /></a>*/}
          {/*  <figcaption>Firefox</figcaption>*/}
          {/*</figure>*/}

          {/*<figure>*/}
          {/*  <a href="/game"><img src={chrome} alt="Chrome" className={styles.smallLogo}/></a>*/}
          {/*  <figcaption>Chrome</figcaption>*/}
          {/*</figure>*/}
        </section>
        <section className="mt-4">
          <h4 id="ios-users">iOS Users</h4>
          <p>
            You can find the iOS Beta <a href="https://testflight.apple.com/join/pkMfO2qa">here</a>. You will be prompted to join our TestFlight group, which is Apple's testing service. You will remain anonymous when you join Testflight this way.
          </p>
          <h4 id="android-users">Android Users</h4>
          <p>
            Join the <a href="https://groups.google.com/forum/#!forum/spellsource-alpha-testers">Spellsource Google Group</a>, then follow the instructions in the welcome message to participate in testing. You must be logged into Google Play to join the testing program. Your e-mail will be shared with the developers.
          </p>
          <br />
          <div className="text-center">
            <Image src={playNow} className={styles.emphasisGif} alt="in-game gif" />
          </div>
        </section>
      </ContentPanel>
    </PublicSiteLayout>
  );
};

export default Download;
