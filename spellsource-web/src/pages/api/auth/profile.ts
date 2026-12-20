import type { NextApiRequest, NextApiResponse } from "next";
import { getServerConfig } from "../../../server/config";

export default (req: NextApiRequest, res: NextApiResponse) => {
  const { auth, baseUrl } = getServerConfig();
  const page = req.query.view === "linked" ? "account/account-security/linked-accounts" : "account/";
  const account = new URL(page, auth.issuer + "/");
  account.searchParams.set("referrer", auth.clientId);
  account.searchParams.set("referrer_uri", baseUrl);
  res.redirect(account.toString());
};
