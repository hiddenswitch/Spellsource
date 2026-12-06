import type { NextApiRequest, NextApiResponse } from "next";
import { baseUrl, clientId, issuer } from "../../../lib/config";

export default (req: NextApiRequest, res: NextApiResponse) => {
  const page = req.query.view === "linked" ? "account/account-security/linked-accounts" : "account/";
  const account = new URL(page, issuer + "/");
  account.searchParams.set("referrer", clientId);
  account.searchParams.set("referrer_uri", baseUrl);
  res.redirect(account.toString());
};
