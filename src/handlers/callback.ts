import {
  APIGatewayProxyEvent,
  APIGatewayProxyResult,
  Handler,
} from "aws-lambda";
import {
  discovery,
  enableNonRepudiationChecks,
  fetchUserInfo,
  TokenEndpointResponse,
  TokenEndpointResponseHelpers,
  UserInfoResponse,
} from "openid-client";
import { getClientConfiguration, isStubbedEnvironment } from "../config.js";
import { getClientSessionId, parseCookies, renderResponse } from "../utils.js";
import { logger } from "../logger.js";
import { makeTokenRequest } from "../services/callback-service.js";
import { createPage, errorPage, errorPageNoSession } from "../pages/utils.js";
import { createHash } from "crypto";
import { saveResult } from "../services/result-service.js";
import {
  CoreIdentity,
  verifyCoreIdentity,
} from "../services/core-identity-service.js";

const CORE_IDENTITY_CLAIM = "https://vocab.account.gov.uk/v1/coreIdentityJWT";

export const handler: Handler = async (
  event: APIGatewayProxyEvent
): Promise<APIGatewayProxyResult> => {
  if (event.httpMethod === "GET") {
    try {
      return get(event);
    } catch (e) {
      logger.error(`Error while calling GET: ${(e as Error).message}`);
      const clientSessionId = getClientSessionId(parseCookies(event));
      if (clientSessionId) {
        return renderResponse(500, errorPage(clientSessionId));
      } else {
        return renderResponse(500, errorPageNoSession());
      }
    }
  }
  return renderResponse(405, "Method not allowed");
};

const get = async (
  event: APIGatewayProxyEvent
): Promise<APIGatewayProxyResult> => {
  const cookies = parseCookies(event);
  const state = cookies["state"];
  const nonce = cookies["nonce"];
  const codeVerifier = cookies["code_verifier"];
  const clientSessionIdFromCookie = getClientSessionId(cookies);
  if (!clientSessionIdFromCookie) {
    return renderResponse(400, errorPageNoSession());
  }

  const error = event.queryStringParameters?.error;
  if (error) {
    logger.error(`Error from OneLogin: ${error}`);
    return renderResponse(400, errorPage(clientSessionIdFromCookie));
  }

  const stateFromRequest = event.queryStringParameters?.state;
  logger.info("Checking state against state in cookie");
  if (!state || state !== stateFromRequest) {
    return renderResponse(400, errorPage(clientSessionIdFromCookie));
  }

  logger.info("Calling discovery endpoint");
  const oidcConfig = await discovery(
    new URL(`${process.env.OIDC_BASE_URL}`),
    getClientConfiguration().clientId,
    {},
    undefined,
    { execute: [enableNonRepudiationChecks] }
  );

  logger.info("Calling token endpoint");
  let tokenResponse: TokenEndpointResponse & TokenEndpointResponseHelpers;
  try {
    tokenResponse = await makeTokenRequest(
      oidcConfig,
      event,
      state,
      nonce,
      codeVerifier
    );
  } catch (e) {
    logger.error(`Failed to make token request: ${(e as Error).message}`);
    return renderResponse(400, errorPage(clientSessionIdFromCookie));
  }

  const claims = tokenResponse?.claims();
  if (!claims?.sid) {
    logger.error("Client session ID not present in token response");
    return renderResponse(400, errorPage(clientSessionIdFromCookie));
  }
  const clientSessionId = claims?.sid as string;
  if (!claims?.sub) {
    logger.error("Subject not present in token response");
    return renderResponse(400, errorPage(clientSessionId));
  }

  logger.info("Calling userinfo endpoint");
  let userInfo: UserInfoResponse;
  try {
    userInfo = await fetchUserInfo(
      oidcConfig,
      tokenResponse.access_token,
      claims.sub
    );
  } catch (e) {
    logger.error(`Failed to fetch user info: ${(e as Error).message}`);
    return renderResponse(400, errorPage(clientSessionId));
  }

  logger.info("Success");
  const referenceId = createHash("sha256")
    .update(clientSessionId, "utf8")
    .digest("base64");
  logger.info(
    `Generated referenceId ${referenceId} from clientSessionId ${clientSessionId}`
  );

  if (!userInfo.email) {
    logger.info("Missing email in userInfo");
    return renderResponse(400, errorPage(clientSessionId));
  }

  let coreIdentity: CoreIdentity;
  if (isStubbedEnvironment()) {
    coreIdentity = {
      name: "Test User",
      dob: "1970-01-01",
    };
  } else {
    const coreIdentityJwt = userInfo[CORE_IDENTITY_CLAIM];
    if (!coreIdentityJwt) {
      logger.info("Missing coreIdentityJWT in userInfo");
      return renderResponse(400, errorPage(clientSessionId));
    }
    try {
      coreIdentity = await verifyCoreIdentity(
        coreIdentityJwt as string,
        claims.sub,
        getClientConfiguration().clientId
      );
    } catch (e) {
      logger.warn(`Failed to verify core identity: ${(e as Error).message}`);
      return renderResponse(400, errorPage(clientSessionId));
    }
  }

  await saveResult({
    referenceId,
    subjectId: userInfo.sub,
    email: userInfo.email,
    name: coreIdentity.name,
    dob: coreIdentity.dob,
  });

  return renderResponse(
    200,
    createPage(`
      <div class="govuk-panel govuk-panel--confirmation">
        <h1 class="govuk-panel__title">
          Verification complete
        </h1>
        <div class="govuk-panel__body">
          Your reference ID<br><strong style="word-break: break-all">${referenceId}</strong>
        </div>
      </div>

      <h2 class="govuk-heading-m">What happens next</h2>
      <p class="govuk-body">Please share your test result reference ID through your DVS Hub case to continue with onboarding</p>`)
  );
};
