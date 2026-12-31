import { AppProps } from "next/app";
import "../global.scss";
import "../blockly.scss";
import { ApolloClientProvider } from "../lib/apollo";
import { SessionProvider } from "next-auth/react";
import "bootstrap/dist/css/bootstrap.min.css";
import Head from "next/head";
import { GoogleAnalytics } from "../components/GoogleAnalytics";

import ConversationWorkspace from "../components/authoring/ConversationWorkspace";

export default ({ Component, pageProps, router }: AppProps) => {
  return (
    <SessionProvider
      refetchInterval={2 * 60}
      refetchOnWindowFocus={true}
      session={pageProps?.session}
    >
      <ApolloClientProvider>
        <Head>
          <link rel="shortcut icon" href="/static/assets/icon.png" />
        </Head>
        <GoogleAnalytics />
        {router.pathname === "/authoring" || router.pathname === "/authoring/[projectId]"
          ? <ConversationWorkspace><Component key={String(router.query.projectId ?? "")} {...pageProps} /></ConversationWorkspace>
          : <Component {...pageProps} />}
      </ApolloClientProvider>
    </SessionProvider>
  );
};
