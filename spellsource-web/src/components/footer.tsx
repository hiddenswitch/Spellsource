import Link from "next/link";
import React from "react";
import * as styles from "./creative-layout.module.scss";
import { Col, Container, Row } from "react-bootstrap";
import cx from "classnames";

function Footer({ pages }: { pages?: any }) {
  const year = new Date().getFullYear();

  return (
    <footer className={styles.navbarFooter}>
      <Container className={styles.footer}>
        <Row className={cx("justify-content-around", "w-100", "mx-0", "text-center")}>
          <Col xs={"auto"}>
            <a href="https://hiddenswitch.com/">© {year} Hidden Switch, Inc.</a>{" "}
            <span className="text-nowrap">Version {process.env.NEXT_PUBLIC_WEBSITE_VERSION}</span>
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
