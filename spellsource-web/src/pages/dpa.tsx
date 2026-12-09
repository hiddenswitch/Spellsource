import Link from "next/link";
import React from "react";
import PublicSiteLayout, { ContentPanel, PublicPageHeader } from "../components/public-site-layout";

export default function DataProtectionAgreementPage() {
  return (
    <PublicSiteLayout
      title="Data Protection Agreement (DPA) | Spellsource"
      description="Hidden Switch, Inc. Data Protection Agreement for Spellsource, including GDPR Article 28 processor terms, security measures, subprocessors, and Standard Contractual Clauses."
    >
      <PublicPageHeader eyebrow="Legal & Compliance" title="Data Protection Agreement">
        <p>Last updated: December 8, 2026</p>
      </PublicPageHeader>

      <ContentPanel variant="document" className="markdown">
        <p>
          This Data Protection Agreement (&quot;<strong>DPA</strong>&quot;) forms part of any commercial agreement,
          enterprise workspace subscription, tournament or educational hosting agreement, or Terms of Service (the
          &quot;<strong>Principal Agreement</strong>&quot;) between <strong>Hidden Switch, Inc.</strong>, a Delaware
          corporation with principal studio offices at 1890 Bryant Street, San Francisco, CA 94110, United States
          (&quot;<strong>Hidden Switch</strong>&quot; or &quot;<strong>Processor</strong>&quot;), and the organization
          or customer agreeing to the Principal Agreement (&quot;<strong>Customer</strong>&quot; or &quot;
          <strong>Controller</strong>&quot;), to the extent Hidden Switch processes Customer Personal Data on behalf of
          Customer in operating <strong>Spellsource</strong> (<code>https://spellsource.com</code>).
        </p>
        <p>
          Where Hidden Switch processes Personal Data of individual players, creators, and visitors as an independent
          Controller, that processing is governed by the <Link href="/privacy">Spellsource Privacy Policy</Link>.
        </p>

        <h2>1. Definitions</h2>
        <ul>
          <li>
            <strong>&quot;Applicable Data Protection Law&quot;</strong> means all privacy and data protection statutes
            and regulations applicable to the processing of Customer Personal Data under the Principal Agreement,
            including Regulation (EU) 2016/679 (&quot;<strong>GDPR</strong>&quot;), the UK Data Protection Act 2018 and
            UK GDPR, the Swiss Federal Act on Data Protection (&quot;<strong>Swiss FADP</strong>&quot;), and United
            States state privacy laws including the California Consumer Privacy Act as amended by the California
            Privacy Rights Act (&quot;<strong>CCPA/CPRA</strong>&quot;).
          </li>
          <li>
            <strong>&quot;Customer Personal Data&quot;</strong> means Personal Data submitted to Spellsource by or on
            behalf of Customer (such as managed team accounts, educational/event rosters, or private workspace content)
            and processed by Hidden Switch strictly on Customer&apos;s documented instructions.
          </li>
          <li>
            <strong>&quot;Personal Data Breach&quot;</strong> means a confirmed breach of security leading to the
            accidental or unlawful destruction, loss, alteration, unauthorized disclosure of, or access to Customer
            Personal Data processed by Hidden Switch or its Subprocessors.
          </li>
          <li>
            <strong>&quot;Standard Contractual Clauses&quot;</strong> or <strong>&quot;SCCs&quot;</strong> means the
            European Commission Standard Contractual Clauses annexed to Implementing Decision (EU) 2021/914 of 4 June
            2021, together with the UK International Data Transfer Addendum where UK GDPR applies.
          </li>
          <li>
            <strong>&quot;Subprocessor&quot;</strong> means any third-party service provider engaged by Hidden Switch
            to process Customer Personal Data in delivering the Spellsource Service.
          </li>
        </ul>

        <h2>2. Scope, Roles, and Processing Instructions</h2>
        <ul>
          <li>
            <strong>2.1 Controller and Processor Roles.</strong> Customer acts as Controller (or Business, or Processor
            on behalf of an upstream Controller) of Customer Personal Data, and Hidden Switch acts as Processor (or
            Service Provider) processing Customer Personal Data solely to provide, secure, and support the Spellsource
            Service in accordance with Customer&apos;s documented instructions.
          </li>
          <li>
            <strong>2.2 CCPA/CPRA Service Provider Commitments.</strong> Hidden Switch certifies that it will not: (a)
            sell or share (as defined by CCPA/CPRA) Customer Personal Data; (b) retain, use, or disclose Customer
            Personal Data for any commercial purpose outside the direct business relationship between Customer and
            Hidden Switch; or (c) combine Customer Personal Data with personal information received from other sources
            except as expressly permitted by CCPA/CPRA to maintain security, prevent abuse, and perform the contracted
            Services.
          </li>
          <li>
            <strong>2.3 Confidentiality of Personnel.</strong> Hidden Switch ensures that all personnel authorized to
            access infrastructure processing Customer Personal Data are bound by written confidentiality obligations
            and follow least-privilege access policies enforced with multi-factor authentication.
          </li>
        </ul>

        <h2 id="security-measures">3. Technical and Organizational Security Measures (Annex II)</h2>
        <p>
          In accordance with GDPR Article 32, Hidden Switch maintains technical and organizational safeguards tailored
          to Spellsource&apos;s multiplayer and Authoring Studio architecture:
        </p>
        <ul>
          <li>
            <strong>Encryption in Transit and at Rest:</strong> All web, OIDC (<code>login.spellsource.com</code>),
            GraphQL, and real-time match/sync endpoints enforce HTTPS / WSS with TLS 1.2+ / TLS 1.3. Persistent
            databases, Redis caches, and S3 art/build buckets use AES-256 encryption at rest.
          </li>
          <li>
            <strong>Identity and Row-Level Tenant Isolation:</strong> Authentication uses OpenID Connect with PKCE and
            cryptographically verified JWTs. Authoring Studio projects, revisions, and chat threads enforce PostgreSQL
            Row-Level Security (RLS) so authenticated users can read or mutate only records owned by their verified
            subject identifier unless explicitly shared.
          </li>
          <li>
            <strong>Sandboxed Code Execution:</strong> Custom card validation and JUnit/Groovy gameplay tests run inside
            ephemeral, network-isolated Kubernetes sandbox pods with strict CPU, memory, and execution timeouts.
          </li>
          <li>
            <strong>Server-Side Credential Isolation:</strong> Database secrets, signing keys, and third-party AI API
            keys are mounted exclusively server-side from encrypted Kubernetes Secrets and are blocked by automated
            runtime guards from client bundles.
          </li>
          <li>
            <strong>Backups and Resilience:</strong> Automated rolling backups with a 30-day retention window, liveness
            probes, and rate-limiting protect service continuity and data integrity.
          </li>
        </ul>

        <h2 id="subprocessors">4. Authorized Subprocessors (Annex III)</h2>
        <p>
          Customer grants general written authorization for Hidden Switch to engage the Subprocessors below under
          written data protection agreements equivalent to this DPA. Hidden Switch posts updates to this list at least
          thirty (30) days before engaging a new Subprocessor to process Customer Personal Data; Customer may submit
          reasonable data protection objections within fifteen (15) days to{" "}
          <a href="mailto:support@hiddenswitch.com">support@hiddenswitch.com</a>.
        </p>
        <table>
          <thead>
            <tr>
              <th>Subprocessor</th>
              <th>Purpose of Processing</th>
              <th>Location</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>AppMana, Inc.</td>
              <td>Managed Kubernetes application hosting, PostgreSQL/Keycloak infrastructure, and self-hosted GPU pixel-art / LLM inference</td>
              <td>United States</td>
            </tr>
            <tr>
              <td>Amazon Web Services, Inc. (AWS)</td>
              <td>Encrypted object storage (Amazon S3) and content delivery (CloudFront) for card artwork and client builds</td>
              <td>United States &amp; Global Edge</td>
            </tr>
            <tr>
              <td>OpenAI, L.L.C.</td>
              <td>Server-side conversational card authoring API when an OpenAI model is selected in the Authoring Studio</td>
              <td>United States</td>
            </tr>
            <tr>
              <td>Google LLC</td>
              <td>Aggregate web analytics (Google Analytics 4, where enabled) and support email infrastructure</td>
              <td>United States</td>
            </tr>
          </tbody>
        </table>

        <h2>5. Data Subject Rights, Incident Response, Audits, and Deletion</h2>
        <ul>
          <li>
            <strong>5.1 Assistance with Data Subject Requests and DPIAs:</strong> Hidden Switch assists Customer in
            fulfilling Data Subject requests (access, rectification, erasure, restriction, portability, and objection)
            and provides technical documentation reasonably required for Data Protection Impact Assessments under GDPR
            Articles 35 and 36.
          </li>
          <li>
            <strong>5.2 Personal Data Breach Notification:</strong> Hidden Switch notifies Customer without undue
            delay, and within seventy-two (72) hours of confirming a Personal Data Breach affecting Customer Personal
            Data, providing root-cause details, affected record categories, and remediation steps.
          </li>
          <li>
            <strong>5.3 Compliance Verification and Audits:</strong> Upon written request (up to once annually, or
            following a confirmed Personal Data Breach), Hidden Switch provides security compliance documentation and
            permits reasonable confidential audits upon thirty (30) days&apos; prior written notice.
          </li>
          <li>
            <strong>5.4 Return and Deletion:</strong> Within thirty (30) days of termination of the Principal Agreement
            or Customer&apos;s written deletion request, Hidden Switch deletes or exports Customer Personal Data from
            live databases, with encrypted rolling backups expiring automatically within thirty (30) days.
          </li>
        </ul>

        <h2 id="standard-contractual-clauses">6. International Transfers and Standard Contractual Clauses (Annex I)</h2>
        <p>
          Where processing involves a restricted transfer of Customer Personal Data from the EEA, the United Kingdom,
          or Switzerland to Hidden Switch in the United States, the <strong>Standard Contractual Clauses</strong>{" "}
          (Decision (EU) 2021/914) are incorporated by reference into this DPA:
        </p>
        <ul>
          <li>
            <strong>Modules:</strong> Module Two (Controller-to-Processor) applies when Customer is a Controller;
            Module Three (Processor-to-Processor) applies when Customer acts as a Processor.
          </li>
          <li>
            <strong>Options and Governing Law:</strong> Clause 7 (Docking Clause) applies; Clause 9(a) Option 2
            (General written authorization, 30 days&apos; notice) applies; Clause 11(a) optional language does not
            apply; Clause 17 Option 1 and Clause 18(b) designate the laws and courts of Ireland.
          </li>
          <li>
            <strong>UK and Swiss Addenda:</strong> For UK GDPR transfers, the UK ICO International Data Transfer
            Addendum (Version B1.0) applies, populated by this DPA. For Swiss FADP transfers, references to GDPR and EU
            Member States include the Swiss FADP and Switzerland, with the Swiss FDPIC as competent authority.
          </li>
          <li>
            <strong>Annex I Processing Details:</strong> Data Exporter is Customer; Data Importer is Hidden Switch,
            Inc. (1890 Bryant Street, San Francisco, CA 94110, USA,{" "}
            <a href="mailto:support@hiddenswitch.com">support@hiddenswitch.com</a>); Data Subjects are authorized
            players, students, or team members of Customer; Categories of Data are account identifiers, gameplay state,
            and Authoring Content; Duration is the term of the Principal Agreement plus the 30-day deletion period.
          </li>
        </ul>

        <h2>7. Contact</h2>
        <p>
          For DPA execution copies, Subprocessor notifications, or data protection inquiries regarding Spellsource,
          contact Hidden Switch, Inc. at{" "}
          <a href="mailto:support@hiddenswitch.com?subject=Spellsource%20DPA%20Inquiry">support@hiddenswitch.com</a> or
          by mail at Hidden Switch, Inc., 1890 Bryant Street, San Francisco, CA 94110, United States.
        </p>
      </ContentPanel>
    </PublicSiteLayout>
  );
}
