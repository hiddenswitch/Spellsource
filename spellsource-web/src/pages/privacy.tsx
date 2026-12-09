import Link from "next/link";
import React from "react";
import PublicSiteLayout, { ContentPanel, PublicPageHeader } from "../components/public-site-layout";

export default function PrivacyPolicyPage() {
  return (
    <PublicSiteLayout
      title="Privacy Policy | Spellsource"
      description="Read how Hidden Switch, Inc. collects, uses, retains, and protects player and creator personal data on Spellsource and how to exercise your privacy rights."
    >
      <PublicPageHeader eyebrow="Legal & Privacy" title="Privacy Policy">
        <p>Last updated: December 8, 2026</p>
      </PublicPageHeader>

      <ContentPanel variant="document" className="markdown">
        <p>
          <strong>Hidden Switch, Inc.</strong> (&quot;Hidden Switch&quot;, &quot;the Company&quot;, &quot;We&quot;,
          &quot;Us&quot;, or &quot;Our&quot;) operates <strong>Spellsource</strong> (accessible at{" "}
          <a href="https://spellsource.com">https://spellsource.com</a> and through our desktop and mobile game
          clients). This Privacy Policy describes Our policies and procedures on the collection, use, retention, and
          disclosure of Your information when You play Spellsource, create content in the Spellsource Authoring Studio
          or Card Editor, or browse Our Website, and explains Your privacy rights and how the law protects You.
        </p>
        <p>
          We use Your Personal Data solely to provide, secure, and improve Spellsource. We do not sell player data and
          We do not share Personal Data for cross-context behavioral advertising. For organizations, partners, or
          tournament/community operators for whom We process Personal Data under contract, please also review our{" "}
          <Link href="/dpa">Data Protection Agreement (DPA)</Link>.
        </p>

        <h2>Interpretation and Definitions</h2>
        <h3>Definitions</h3>
        <p>For the purposes of this Privacy Policy:</p>
        <ul>
          <li>
            <strong>Account</strong> means a registered Spellsource account authenticated via Our sign-in service (
            <code>login.spellsource.com</code>) or a guest player profile created automatically when You play without
            registering.
          </li>
          <li>
            <strong>Authoring Content</strong> means custom card definitions (<code>CardDesc</code> JSON and Blockly
            workspaces), pixel-art sprites, <code>.aseprite</code> files, style sheets, particle visual effects, Rogue
            Run encounters, conversational prompts, and Groovy/Java test scripts created in the Spellsource Authoring
            Studio or Visual Card Editor.
          </li>
          <li>
            <strong>Company</strong> refers to Hidden Switch, Inc., a Delaware corporation with principal studio
            offices at 1890 Bryant Street, San Francisco, CA 94110, United States.
          </li>
          <li>
            <strong>Cookies</strong> are small files placed on Your Device by a website, alongside browser storage
            mechanisms such as <code>localStorage</code>, <code>sessionStorage</code>, and <code>IndexedDB</code>.
          </li>
          <li>
            <strong>Device</strong> means any device that can access the Service, such as a computer, smartphone, or
            digital tablet.
          </li>
          <li>
            <strong>Personal Data</strong> is any information that relates to an identified or identifiable individual.
          </li>
          <li>
            <strong>Service</strong> refers to the Spellsource Website (<code>https://spellsource.com</code>), Our
            authentication portal (<code>https://login.spellsource.com</code>), GraphQL and real-time game servers (
            <code>graphql.spellsource.com</code>), the Authoring Studio, and Official Spellsource Unity clients on Web
            Browser (WebGL), Windows, macOS (Steam), iOS (TestFlight / App Store), and Android (Google Play).
          </li>
          <li>
            <strong>Service Provider</strong> (or <strong>Subprocessor</strong>) means any natural or legal person that
            processes data on behalf of Hidden Switch under written data protection obligations to host, deliver,
            secure, or analyze the Service.
          </li>
          <li>
            <strong>Usage Data</strong> refers to technical and diagnostic data collected automatically from Your use
            of the Service or its network infrastructure.
          </li>
          <li>
            <strong>You</strong> means the player, creator, visitor, or legal entity accessing or using the Service.
          </li>
        </ul>

        <h2>Collecting and Using Your Personal Data</h2>

        <h3 id="account-and-login-data">1. Guest Play, Account Registration, and OIDC Sign-In</h3>
        <ul>
          <li>
            <strong>Guest Play:</strong> You can play Spellsource in Your browser or game client without registering an
            email address. Guest play generates a persistent pseudonymous player identifier stored on Your Device (for
            example, inside Unity WebGL&apos;s IndexedDB <code>Application.persistentDataPath</code>) and on Our game
            servers so Your decks, cards, and Rogue Run progress persist across sessions.
          </li>
          <li>
            <strong>Registered Accounts (<code>login.spellsource.com</code>):</strong> If You register an Account, Our
            OpenID Connect (OIDC) authentication service processes Your username, email address, password hash, and
            cryptographic session tokens (using OAuth 2.0 Authorization Code Flow with PKCE) to sign You in across
            web, desktop, and mobile clients, verify Your account, and help You recover access.
          </li>
          <li>
            <strong>Linked External Identity Providers:</strong> If You choose to sign in or link an external account
            (such as Discord, Google, Apple, Steam, or another supported OAuth/OIDC provider), We receive the unique
            account identifier and, where authorized by You in that provider&apos;s consent dialog, Your display name
            and email address. You can review or unlink external sign-in providers at any time via{" "}
            <a href="/api/auth/profile?view=linked">Linked accounts</a>. Your interaction with an external identity
            provider is governed by that provider&apos;s own privacy policy.
          </li>
        </ul>

        <h3 id="gameplay-and-social-data">2. Gameplay, Matchmaking, Friends, and Chat Data</h3>
        <ul>
          <li>
            <strong>Game Progress and Collections:</strong> Spellsource stores Your card collection, custom and premade
            decks, single-player and Rogue Run progress, match history, turn actions, and matchmaking ratings so You
            can resume play on any supported device.
          </li>
          <li>
            <strong>Social Features and Player Chat:</strong> When You use friend codes, friend lists, match
            invitations, or player-to-player chat, We process those invitations, social graph links, and chat messages
            to deliver them to the players You select. Other players in a match or social interaction can see Your
            Spellsource username and the messages or shared decks/cards You send them.
          </li>
        </ul>

        <h3 id="authoring-studio-data">3. Authoring Studio, Custom Cards, and Pixel-Art Generation</h3>
        <ul>
          <li>
            <strong>Private-by-Default Workspace Isolation:</strong> When You use the{" "}
            <Link href="/authoring">Spellsource Authoring Studio</Link> or <Link href="/card-editor">Card Editor</Link>
            , We store Your project revisions, conversational authoring threads, custom <code>CardDesc</code> scripts,
            Blockly workspaces, uploaded or generated pixel-art sprites, <code>.aseprite</code> layers, particle VFX
            configurations, and sandbox JUnit test suites. Authoring projects are isolated to Your Account via
            database Row-Level Security (RLS) and remain private unless You explicitly turn on public card sharing (
            <code>/try/[cardId]</code>) or submit a card for community Rogue Run treasure review.
          </li>
          <li>
            <strong>AI-Assisted Card and Art Tools:</strong> Prompts and revision context You submit in the Authoring
            Studio chat pane or sprite generator are processed strictly server-side by Hidden Switch&apos;s self-hosted
            GPU inference services and, when an OpenAI model is selected, by OpenAI&apos;s API solely to generate the
            card scripts, tests, and pixel-art variations You request. We do not expose provider API keys to Your
            browser and We do not sell Your Authoring Content.
          </li>
        </ul>

        <h3 id="diagnostics-and-cookies">4. Usage Data, Unity Runtime Diagnostics, Cookies, and Analytics</h3>
        <p>
          We collect connection and diagnostic Usage Data automatically when You access the Service, including IP
          address, browser and operating system version, WebGL build revision, request timings, WebSocket reconnection
          events, graphics context recovery events, and crash or error logs to investigate failed sign-ins, interrupted
          matches, and client bugs.
        </p>
        <p>
          Spellsource game clients are built with the <strong>Unity</strong> engine. Depending on client version and
          platform, Unity runtime components may process hardware and diagnostic metadata as described in{" "}
          <a
            href="https://unity.com/legal/game-player-and-app-user-privacy-faq"
            rel="external nofollow noopener"
            target="_blank"
          >
            Unity&apos;s Game Player and App User Privacy FAQ
          </a>
          .
        </p>
        <p>We use the following Cookies and local browser storage technologies on <code>spellsource.com</code>:</p>
        <ul>
          <li>
            <strong>Necessary / Essential Cookies and Storage (Administered by Us):</strong> HTTP-only session and
            OAuth PKCE cookies (such as <code>next-auth.session-token</code>, <code>next-auth.csrf-token</code>, and{" "}
            <code>next-auth.pkce.code_verifier</code>) authenticate Your Account and protect against cross-site request
            forgery. Browser <code>IndexedDB</code>, <code>localStorage</code>, and <code>sessionStorage</code> persist
            Your WebGL guest/signed-in game data and UI scroll/workspace state. Without these technologies, account
            sign-in and browser gameplay cannot function.
          </li>
          <li>
            <strong>Analytics Cookies (Google Analytics 4, Administered by Google LLC):</strong> Where configured,{" "}
            <code>spellsource.com</code> loads Google Analytics 4 (<code>googletagmanager.com/gtag/js</code>) to
            measure aggregate page views and high-level session lifecycle milestones (such as{" "}
            <code>game_session_phase</code> start and completion). Google Analytics uses first-party cookies (such as{" "}
            <code>_ga</code>) to distinguish sessions in aggregate. You can block analytics cookies in Your browser
            settings or install the{" "}
            <a href="https://tools.google.com/dlpage/gaoptout" rel="external nofollow noopener" target="_blank">
              Google Analytics Opt-out Browser Add-on
            </a>
            .
          </li>
        </ul>

        <h2>Purposes and Legal Bases for Processing</h2>
        <p>Hidden Switch processes Personal Data for the following purposes:</p>
        <ul>
          <li>
            <strong>Providing and operating Spellsource:</strong> Authenticating Accounts, running live matches,
            saving collections, decks, and Authoring Studio projects, and delivering social features (GDPR Art.
            6(1)(b), performance of a contract / service requested by You).
          </li>
          <li>
            <strong>Security, fraud prevention, and abuse moderation:</strong> Enforcing per-user authoring and sandbox
            quotas, preventing unauthorized access, investigating crashes, and maintaining fair multiplayer play (GDPR
            Art. 6(1)(f), legitimate interests).
          </li>
          <li>
            <strong>Product analytics and improvement:</strong> Measuring aggregate feature adoption, WebGL load
            reliability, and page performance (GDPR Art. 6(1)(f), legitimate interests, or Art. 6(1)(a) consent where
            required).
          </li>
          <li>
            <strong>Player support and legal compliance:</strong> Responding to support tickets, fulfilling privacy and
            account deletion requests, and complying with applicable laws (GDPR Art. 6(1)(b) and Art. 6(1)(c)).
          </li>
        </ul>

        <h2>Who Receives Your Information</h2>
        <p>
          <strong>We do not sell Personal Data</strong> and We do not provide player data to third parties for their
          own marketing or cross-context behavioral advertising. Information is disclosed only as follows:
        </p>
        <ul>
          <li>
            <strong>Service Providers (Subprocessors):</strong> Vetted cloud hosting, storage, container execution,
            analytics, AI inference, and email providers operating under written data protection obligations on Our
            behalf. Current Subprocessors are listed in Annex III of our{" "}
            <Link href="/dpa">Data Protection Agreement</Link>.
          </li>
          <li>
            <strong>Other Players and Public Shares:</strong> Your username is visible to opponents and friends in
            multiplayer games. Custom cards or decks are visible to others only when You share them publicly (for
            example via a <code>/try/</code> share link) or submit them for community inclusion.
          </li>
          <li>
            <strong>Affiliates and Business Transfers:</strong> Entities under common control with Hidden Switch, Inc.
            (such as AppMana, Inc. for Kubernetes and GPU cluster infrastructure) bound by equivalent privacy
            safeguards, or in connection with a merger, acquisition, or asset sale with prior notice to users.
          </li>
          <li>
            <strong>Legal Requirements:</strong> When required by law or valid legal process, or when necessary in good
            faith to protect the security, rights, or safety of players, the public, or Hidden Switch.
          </li>
        </ul>

        <h2>Retention of Your Personal Data</h2>
        <p>
          Your Account, card collection, saved decks, Rogue Run progress, and Authoring Studio projects persist between
          play sessions for as long as Your Account remains active so You can return to the game at any time. Server
          diagnostic logs and rate-limit counters are retained for short operational windows (typically 7 to 90 days).
          When You request account deletion, live database records are deleted promptly, while encrypted rolling
          database backups expire automatically within <strong>thirty (30) days</strong>.
        </p>

        <h2>International Data Transfers</h2>
        <p>
          Hidden Switch operates primarily in the United States. When Personal Data originating in the European
          Economic Area (EEA), the United Kingdom, or Switzerland is transferred to the United States, We rely on the
          European Commission&apos;s <strong>Standard Contractual Clauses (SCCs)</strong> (Decision (EU) 2021/914) and
          the UK International Data Transfer Addendum, as detailed in our{" "}
          <Link href="/dpa">Data Protection Agreement</Link>.
        </p>

        <h2>Your Privacy Rights (GDPR, UK GDPR, and CCPA / CPRA)</h2>
        <ul>
          <li>
            <strong>EEA, UK, and Swiss Players:</strong> You have the right to access, rectify, erase, restrict, or
            export (port) Your Personal Data, to object to processing based on legitimate interests, to withdraw
            consent at any time, and to lodge a complaint with Your national data protection supervisory authority.
          </li>
          <li>
            <strong>California and US State Privacy Rights:</strong> Under the CCPA/CPRA and applicable US state
            privacy laws, You have the right to know and access the personal information We collect, the right to
            request deletion, the right to correct inaccurate information, and the right to non-discrimination. Hidden
            Switch does not sell or share personal information as defined by the CCPA/CPRA.
          </li>
        </ul>

        <h2 id="data-deletion">Deleting Your Account and Personal Data</h2>
        <p>
          You can disconnect linked accounts or request complete deletion of Your Spellsource Account and Personal Data
          at any time without reinstalling the game. Detailed instructions are also published at{" "}
          <Link href="/delete-account">Delete your Spellsource account</Link>:
        </p>
        <ol>
          <li>
            <strong>Unlink External Sign-In Providers (Optional):</strong> Visit{" "}
            <a href="/api/auth/profile?view=linked">Linked accounts</a> while signed in to disconnect any external
            identity provider token while keeping Your Spellsource Account.
          </li>
          <li>
            <strong>Make Private or Delete Authoring Projects (Optional):</strong> Open the{" "}
            <Link href="/authoring">Authoring Studio</Link> and toggle <strong>Make Private</strong> on any shared card
            to immediately revoke public <code>/try/</code> access.
          </li>
          <li>
            <strong>Request Full Account and Data Deletion:</strong> Email{" "}
            <a href="mailto:support@hiddenswitch.com?subject=Delete%20my%20Spellsource%20account">
              support@hiddenswitch.com
            </a>{" "}
            with the subject <strong>&quot;Delete my Spellsource account&quot;</strong> from Your registered email
            address (or include Your Spellsource username / friend code if You played as a guest). Never include
            passwords or private tokens in Your email.
          </li>
          <li>
            <strong>Verification and Completion:</strong> Support verifies ownership of the Account, permanently
            deletes Your sign-in record, linked provider identifiers, saved decks, Authoring Studio projects, run
            progress, and social connections from the live database, and confirms completion by email. Residual copies
            in encrypted rolling backups expire within 30 days.
          </li>
        </ol>

        <h2>Security of Your Personal Data</h2>
        <p>
          We protect Your Personal Data using TLS encryption in transit, encryption at rest, OAuth 2.0 PKCE
          authentication, PostgreSQL Row-Level Security isolating per-user authoring workspaces, and isolated sandbox
          execution for custom card tests. While We apply industry-standard safeguards, no Internet transmission or
          electronic storage method can be guaranteed 100% secure.
        </p>

        <h2>Children&apos;s Privacy</h2>
        <p>
          Spellsource does not knowingly collect personally identifiable information from children under the age of 13
          (or the applicable age of digital consent in Your country). If You are a parent or guardian and believe Your
          child has provided Personal Data to Us without consent, please contact{" "}
          <a href="mailto:support@hiddenswitch.com">support@hiddenswitch.com</a> so We can promptly delete the account
          and associated information.
        </p>

        <h2>Changes to This Privacy Policy</h2>
        <p>
          We may update this Privacy Policy from time to time to reflect new game features, Authoring Studio
          capabilities, or legal requirements. We will post any updated Privacy Policy at{" "}
          <code>https://spellsource.com/privacy</code> and update the &quot;Last updated&quot; date above.
        </p>

        <h2>Contact Us</h2>
        <p>
          If You have any questions about this Privacy Policy or wish to exercise Your privacy rights, please contact
          Hidden Switch, Inc.:
        </p>
        <ul>
          <li>
            By email: <a href="mailto:support@hiddenswitch.com">support@hiddenswitch.com</a>
          </li>
          <li>By mail: Hidden Switch, Inc., 1890 Bryant Street, San Francisco, CA 94110, United States</li>
          <li>
            Company website: <a href="https://hiddenswitch.com/privacy/">https://hiddenswitch.com/privacy/</a>
          </li>
        </ul>
      </ContentPanel>
    </PublicSiteLayout>
  );
}
