import { useQuery } from "@apollo/client/react";
import { GetBackendVersionDocument } from "../__generated__/client";
import Link from "next/link";
import React from "react";
import * as styles from "./creative-layout.module.scss";
import { Col, Container, Row } from "react-bootstrap";
import cx from "classnames";

function Footer({ pages }: { pages?: any }) {
  const { data, error } = useQuery(GetBackendVersionDocument, {
    ssr: false,
    fetchPolicy: "no-cache",
    pollInterval: 60_000,
    skipPollAttempt: () => document.hidden,
  });
  const year = new Date().getFullYear();

  return (
    <footer className={styles.navbarFooter}>
      <Container className={styles.footer}>
        <Row className={cx("justify-content-around", "w-100", "mx-0", "text-center")}>
          <Col xs={"auto"}>
            <a href="https://hiddenswitch.com/">© {year} Hidden Switch, Inc.</a>{" "}
            <span className="text-nowrap">Website {process.env.NEXT_PUBLIC_WEBSITE_VERSION}</span>{" "}
            <span className="text-nowrap">Backend {error ? "unavailable" : data?.backendVersion ?? "…"}</span>
          </Col>
          <Col xs={"auto"}>
            <a href="/javadoc">Developer API</a>
          </Col>
          <Col xs={"auto"}>
            <Link href="https://discord.gg/HmbESh2">Discord</Link>
          </Col>
          <Col xs={"auto"}>
            <Link href="/privacy">Privacy Policy</Link>
          </Col>
          <Col xs={"auto"}>
            <Link href="/dpa">Data Protection Agreement</Link>
          </Col>
          <Col xs={"auto"}>
            <Link href="/contribute">Contribute</Link>
          </Col>
        </Row>
      </Container>
    </footer>
  );
}

export default Footer;
