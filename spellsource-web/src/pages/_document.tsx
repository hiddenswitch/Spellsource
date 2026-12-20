import Document, { Html, Head, Main, NextScript } from "next/document";
import { getServerConfig } from "../server/config";

export default class SpellsourceDocument extends Document {
  render() {
    const { gaMeasurementId } = getServerConfig();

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
