import { useQuery } from "@apollo/client/react";
import { GetBackendVersionDocument } from "../__generated__/client";
import Link from "next/link";
import React from "react";
import * as styles from "./creative-layout.module.scss";
import { Col, Container, Dropdown, Row } from "react-bootstrap";
import cx from "classnames";
import studio from "./authoring/Studio.module.css";
import { resolveWebsiteVersion } from "../lib/public-config";

const links = [
  ["/javadoc", "Developer API"],
  ["https://discord.gg/HmbESh2", "Discord"],
  ["/privacy", "Privacy Policy"],
  ["/dpa", "Data Protection Agreement"],
  ["/contribute", "Contribute"],
];

function Footer({ compact = false }: { pages?: unknown; compact?: boolean }) {
  const { data, error } = useQuery(GetBackendVersionDocument, {
    ssr: false,
    fetchPolicy: "no-cache",
    pollInterval: 60_000,
    skipPollAttempt: () => document.hidden,
  });
  const year = new Date().getFullYear();

  const copyright = <a href="https://hiddenswitch.com/">© {year} Hidden Switch, Inc.</a>;
  const versions = <>
    <span className="text-nowrap">Website {resolveWebsiteVersion()}</span>{" "}
    <span className="text-nowrap">Backend {error ? "unavailable" : data?.backendVersion ?? "…"}</span>
  </>;

  if (compact) {
    return (
      <footer className={studio.chatFooter} data-site-footer="true">
        <span className="d-none d-md-inline">{copyright}</span>
        {versions}
        <Dropdown drop="up">
          <Dropdown.Toggle variant="link">Site links</Dropdown.Toggle>
          <Dropdown.Menu align="end">
            {links.map(([href, label]) => <Dropdown.Item key={href} href={href}>{label}</Dropdown.Item>)}
          </Dropdown.Menu>
        </Dropdown>
      </footer>
    );
  }

  return (
    <footer className={styles.navbarFooter} data-site-footer="true">
      <Container className={styles.footer}>
        <Row className={cx("justify-content-around", "w-100", "mx-0", "text-center")}>
          <Col xs="auto">{copyright} {versions}</Col>
          {links.map(([href, label]) => (
            <Col xs="auto" key={href}>
              {href === "/javadoc" ? <a href={href}>{label}</a> : <Link href={href}>{label}</Link>}
            </Col>
          ))}
        </Row>
      </Container>
    </footer>
  );
}

export default Footer;
