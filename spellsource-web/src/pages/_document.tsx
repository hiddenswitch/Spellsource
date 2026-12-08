import Document, { Html, Head, Main, NextScript } from "next/document";
import { normalizeGaMeasurementId } from "../components/GoogleAnalytics";

export default class SpellsourceDocument extends Document {
  render() {
    const gaMeasurementId = normalizeGaMeasurementId(
      process.env.GA_MEASUREMENT_ID || process.env.NEXT_PUBLIC_GA_MEASUREMENT_ID
    );

    return (
      <Html lang="en">
        <Head>
          {gaMeasurementId ? (
            <meta name="spellsource-ga-id" content={gaMeasurementId} />
          ) : null}
        </Head>
        <body>
          <Main />
          <NextScript />
        </body>
      </Html>
    );
  }
}
