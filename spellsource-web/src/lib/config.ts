import {
  defaultPublicBaseUrl,
  GA_MEASUREMENT_ID_PATTERN,
  normalizeGaMeasurementId,
  publicGaMeasurementId,
  resolvePublicGaMeasurementId,
  resolvePublicGraphqlHost,
  websiteVersion,
} from "./public-config";

export {
  defaultPublicBaseUrl,
  GA_MEASUREMENT_ID_PATTERN,
  normalizeGaMeasurementId,
  publicGaMeasurementId,
  resolvePublicGaMeasurementId,
  resolvePublicGraphqlHost,
  websiteVersion,
};

export const baseUrl = defaultPublicBaseUrl;
export const gaMeasurementId = publicGaMeasurementId;
export const graphqlHost = resolvePublicGraphqlHost();
